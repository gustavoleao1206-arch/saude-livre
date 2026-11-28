import {
  PackageTermListSchema,
  PackageTermSchema,
  VaccinePackageDetailSchema,
  VaccinePackagePageSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createOwnerClient, dbError } from '../support/db.js';
import { chave } from '../support/patients.js';

/** M09 Pacotes, C-18 (ADR-0016): catálogo da rede com a composição versionada e o termo do pacote (sl_test). */
describe('Pacotes: catálogo, versões e termo (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gripe: string;
  let hpv: string;
  let semLinha: string;

  const vacina = async (name: string, cardGroup: string | null) => {
    const res = await admin.post('/vaccines', { name, route: 'intramuscular', cardGroup }, chave());
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const criar = (nav: TestBrowser, corpo: object) => nav.post('/vaccine-packages', corpo, chave());

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gripe = await vacina('Influenza tetravalente', 'influenza');
    hpv = await vacina('HPV nonavalente', 'hpv');
    semLinha = await vacina('Vacina sem linha', null);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('cadastra, altera, versiona a composição, desativa e audita', async () => {
    // Vacina sem linha do cartão é recusada (a troca da C-19 é pela linha).
    const semCartao = await criar(admin, { name: 'Pacote inválido', items: [{ vaccineId: semLinha, doses: 1 }] });
    expect(expectProblem(semCartao, 400, 'validation_failed').errors).toEqual([
      { path: 'items.0.vaccineId', message: 'Esta vacina ainda não tem linha do cartão; defina-a no catálogo' },
    ]);

    const res = await criar(admin, {
      name: 'Pacote 1º ano',
      description: 'Gripe e HPV',
      ageFromMonths: 6,
      ageToMonths: 24,
      items: [
        { vaccineId: gripe, doses: 2, intervalDays: 30 },
        { vaccineId: hpv, doses: 1 },
      ],
    });
    expectStatus(res, 201);
    const criado = VaccinePackageDetailSchema.parse(res.body);
    expect(criado).toMatchObject({
      name: 'Pacote 1º ano',
      ageFromMonths: 6,
      ageToMonths: 24,
      status: 'active',
      version: 1,
      current: {
        number: 1,
        totalDoses: 3,
        items: [
          {
            position: 1,
            vaccineId: gripe,
            vaccineName: 'Influenza tetravalente',
            cardGroup: 'influenza',
            doses: 2,
            intervalDays: 30,
          },
          {
            position: 2,
            vaccineId: hpv,
            vaccineName: 'HPV nonavalente',
            cardGroup: 'hpv',
            doses: 1,
            intervalDays: null,
          },
        ],
        created: { userId: net.admin.id },
      },
    });
    expect(criado.versions.map((v) => v.number)).toEqual([1]);

    // O nome é único na rede, sem diferença de acento e de maiúsculas.
    expectProblem(
      await criar(admin, { name: 'PACOTE 1º ANO', items: [{ vaccineId: hpv, doses: 1 }] }),
      409,
      'package.name_duplicate',
    );

    // Alteração do cadastro (nome e faixa), com a trava otimista.
    const alterado = await admin.patch(`/vaccine-packages/${criado.id}`, {
      version: 1,
      name: 'Pacote primeiro ano',
      description: 'Gripe e HPV',
      ageFromMonths: 6,
      ageToMonths: null,
    });
    expectStatus(alterado, 200);
    expect(VaccinePackageDetailSchema.parse(alterado.body)).toMatchObject({ version: 2, ageToMonths: null });
    expectProblem(
      await admin.patch(`/vaccine-packages/${criado.id}`, { version: 1, name: 'Outro' }),
      409,
      'resource.version_conflict',
    );

    // Composição igual à atual não vira versão nova.
    const igual = await admin.post(`/vaccine-packages/${criado.id}/versions`, {
      version: 2,
      items: [
        { vaccineId: gripe, doses: 2, intervalDays: 30 },
        { vaccineId: hpv, doses: 1 },
      ],
    });
    expect(expectProblem(igual, 400, 'validation_failed').errors).toEqual([
      { path: 'items', message: 'A composição e as condições são iguais às da versão atual' },
    ]);

    // Versão 2: a versão 1 continua no histórico (é a das vendas antigas).
    const v2 = await admin.post(`/vaccine-packages/${criado.id}/versions`, {
      version: 2,
      items: [
        { vaccineId: hpv, doses: 2, intervalDays: 180 },
        { vaccineId: gripe, doses: 1 },
      ],
    });
    expectStatus(v2, 200);
    const comV2 = VaccinePackageDetailSchema.parse(v2.body);
    expect(comV2.version).toBe(3);
    expect(comV2.current.number).toBe(2);
    expect(comV2.current.items.map((i) => [i.vaccineId, i.doses])).toEqual([
      [hpv, 2],
      [gripe, 1],
    ]);
    expect(comV2.versions.map((v) => [v.number, v.totalDoses])).toEqual([
      [2, 3],
      [1, 3],
    ]);

    // Desativar: não entra em venda nova (C-19); a lista filtra pela situação.
    const inativo = await admin.post(`/vaccine-packages/${criado.id}/deactivate`, { version: 3 });
    expectStatus(inativo, 200);
    expect(VaccinePackageDetailSchema.parse(inativo.body)).toMatchObject({ status: 'inactive', version: 4 });
    const ativos = VaccinePackagePageSchema.parse((await admin.get('/vaccine-packages?status=active')).body);
    expect(ativos.items).toEqual([]);
    const reativado = await admin.post(`/vaccine-packages/${criado.id}/reactivate`, { version: 4 });
    expect(VaccinePackageDetailSchema.parse(reativado.body)).toMatchObject({ status: 'active', version: 5 });

    // Auditoria: a composição no cadastro e na versão nova; só os campos que mudaram na alteração.
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: { startsWith: 'package.' } }, orderBy: { id: 'asc' } }),
    );
    expect(eventos.map((e) => e.action)).toEqual([
      'package.created',
      'package.updated',
      'package.version_created',
      'package.deactivated',
      'package.reactivated',
    ]);
    expect(eventos[0]!.changes).toEqual({
      name: 'Pacote 1º ano',
      ageFromMonths: 6,
      ageToMonths: 24,
      items: [
        { vaccineId: gripe, vaccineName: 'Influenza tetravalente', doses: 2, intervalDays: 30 },
        { vaccineId: hpv, vaccineName: 'HPV nonavalente', doses: 1, intervalDays: null },
      ],
      // (0.19.0) As condições comerciais da versão: sem prazo e só a unidade da venda.
      usageMonths: null,
      unitIds: [],
    });
    expect(eventos[1]!.changes).toEqual({
      before: { name: 'Pacote 1º ano', ageToMonths: 24 },
      after: { name: 'Pacote primeiro ano', ageToMonths: null },
    });
    expect(eventos[2]!.changes).toMatchObject({ number: 2, usageMonths: null, unitIds: [] });
  });

  it('lista com busca e cursor; a Recepção consulta e não gere', async () => {
    for (const name of ['Pacote adolescente', 'Pacote bebê', 'Pacote gestante']) {
      expectStatus(await criar(admin, { name, items: [{ vaccineId: gripe, doses: 1 }] }), 201);
    }
    const p1 = VaccinePackagePageSchema.parse((await admin.get('/vaccine-packages?limit=2')).body);
    expect(p1.items.map((p) => p.name)).toEqual(['Pacote adolescente', 'Pacote bebê']);
    const p2 = VaccinePackagePageSchema.parse(
      (await admin.get(`/vaccine-packages?limit=2&cursor=${encodeURIComponent(p1.nextCursor!)}`)).body,
    );
    expect(p2.items.map((p) => p.name)).toEqual(['Pacote gestante']);
    expect(p2.nextCursor).toBeNull();
    const busca = VaccinePackagePageSchema.parse((await admin.get('/vaccine-packages?q=bebe')).body);
    expect(busca.items.map((p) => p.name)).toEqual(['Pacote bebê']);

    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const lidos = VaccinePackagePageSchema.parse((await recepcao.get('/vaccine-packages')).body);
    expect(lidos.items).toHaveLength(3);
    expectStatus(await recepcao.get(`/vaccine-packages/${lidos.items[0]!.id}`), 200);
    expectProblem(
      await criar(recepcao, { name: 'Pacote da recepção', items: [{ vaccineId: gripe, doses: 1 }] }),
      403,
      'access.forbidden',
    );
    expectNoInternalFields(recepcao.responses);
  });

  it('termo do pacote: rascunho, publicação e versão atual', async () => {
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const rascunho = await admin.post('/package-terms', { body: 'Termo de adesão ao pacote, versão 1 (teste).' });
    expectStatus(rascunho, 201);
    const v1 = PackageTermSchema.parse(rascunho.body);
    expect(v1).toMatchObject({ version: 1, status: 'draft', current: false, published: null });

    // Rascunho só aparece para quem gere o catálogo.
    expect(PackageTermListSchema.parse((await recepcao.get('/package-terms')).body).items).toEqual([]);
    expect(PackageTermListSchema.parse((await admin.get('/package-terms')).body).items).toHaveLength(1);

    const publicado = await admin.post(`/package-terms/${v1.id}/publish`);
    expectStatus(publicado, 200);
    expect(PackageTermSchema.parse(publicado.body)).toMatchObject({
      status: 'published',
      current: true,
      published: { userId: net.admin.id },
    });
    // Publicar de novo devolve o termo como está.
    expectStatus(await admin.post(`/package-terms/${v1.id}/publish`), 200);

    const v2 = PackageTermSchema.parse(
      (await admin.post('/package-terms', { body: 'Termo de adesão ao pacote, versão 2 (teste).' })).body,
    );
    expectStatus(await admin.post(`/package-terms/${v2.id}/publish`), 200);
    const vistos = PackageTermListSchema.parse((await recepcao.get('/package-terms')).body).items;
    expect(vistos.map((x) => [x.version, x.current])).toEqual([
      [2, true],
      [1, false],
    ]);
    expectProblem(
      await recepcao.post('/package-terms', { body: 'Termo escrito pela recepção.' }),
      403,
      'access.forbidden',
    );

    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: { startsWith: 'package_term.' } }, orderBy: { id: 'asc' } }),
    );
    expect(eventos.map((e) => [e.action, e.changes])).toEqual([
      ['package_term.drafted', { version: 1 }],
      ['package_term.published', { version: 1 }],
      ['package_term.drafted', { version: 2 }],
      ['package_term.published', { version: 2 }],
    ]);
    expectNoInternalFields(recepcao.responses);
  });

  it('banco: versões e itens só de inclusão, item só com a própria versão, pacote sempre com composição', async () => {
    const pacote = VaccinePackageDetailSchema.parse(
      (await criar(admin, { name: 'Pacote do banco', items: [{ vaccineId: gripe, doses: 2 }] })).body,
    );
    const versao = pacote.current.id;
    const comoApp = <T>(fn: (tx: PrismaClient) => Promise<T>) =>
      inTenant(owner, net.tenantId, (tx) => fn(tx as unknown as PrismaClient));

    expect(
      await dbError(
        comoApp((tx) => tx.$executeRaw`UPDATE vaccine_package_items SET doses = 3 WHERE version_id = ${versao}::uuid`),
      ),
    ).toMatch(/somente inclusão/);
    expect(
      await dbError(comoApp((tx) => tx.$executeRaw`DELETE FROM vaccine_package_versions WHERE id = ${versao}::uuid`)),
    ).toMatch(/somente inclusão/);
    // A versão 1, já existente, não ganha item depois.
    expect(
      await dbError(
        comoApp(
          (tx) => tx.$executeRaw`INSERT INTO vaccine_package_items (tenant_id, version_id, position, vaccine_id, doses)
            VALUES (${net.tenantId}::uuid, ${versao}::uuid, 2, ${hpv}::uuid, 1)`,
        ),
      ),
    ).toMatch(/package_items_with_version/);
    // A versão nova é a seguinte (2), e só com item.
    expect(
      await dbError(
        comoApp(
          (tx) => tx.$executeRaw`INSERT INTO vaccine_package_versions (tenant_id, package_id, number, created_by)
            VALUES (${net.tenantId}::uuid, ${pacote.id}::uuid, 3, ${net.admin.id}::uuid)`,
        ),
      ),
    ).toMatch(/package_version_sequence/);
    expect(
      await dbError(
        comoApp(
          (tx) => tx.$executeRaw`INSERT INTO vaccine_package_versions (tenant_id, package_id, number, created_by)
            VALUES (${net.tenantId}::uuid, ${pacote.id}::uuid, 2, ${net.admin.id}::uuid)`,
        ),
      ),
    ).toMatch(/package_version_without_items/);
    // O pacote nasce com a composição.
    expect(
      await dbError(
        comoApp(
          (tx) => tx.$executeRaw`INSERT INTO vaccine_packages (tenant_id, name, name_key, created_by, updated_by)
            VALUES (${net.tenantId}::uuid, 'Pacote vazio', 'pacote vazio', ${net.admin.id}::uuid, ${net.admin.id}::uuid)`,
        ),
      ),
    ).toMatch(/package_without_version/);
    // O pacote não se apaga; o termo publicado não muda.
    expect(
      await dbError(comoApp((tx) => tx.$executeRaw`DELETE FROM vaccine_packages WHERE id = ${pacote.id}::uuid`)),
    ).toMatch(/não é excluído/);
    const termo = PackageTermSchema.parse(
      (await admin.post('/package-terms', { body: 'Termo de adesão ao pacote para o teste do banco.' })).body,
    );
    expectStatus(await admin.post(`/package-terms/${termo.id}/publish`), 200);
    expect(
      await dbError(comoApp((tx) => tx.$executeRaw`UPDATE package_terms SET body = 'Outro texto do termo, alterado.'`)),
    ).toMatch(/só muda de rascunho para publicado/);
  });
});
