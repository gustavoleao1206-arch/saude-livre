import {
  CATALOG_IMAGE_MAX_BYTES,
  CatalogClinicalSchema,
  CatalogClinicalSheetSchema,
  type CatalogClinicalSheet,
  CatalogImageSchema,
  CatalogIntegrationsSchema,
  CatalogLeafletSchema,
  CatalogVaccineDetailSchema,
  ApplicationOptionsSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { criarApresentacao, criarVacina } from '../support/catalog.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient, dbError } from '../support/db.js';
import { fakeJpeg, fakePng } from '../support/images.js';
import { chave, cnsValido, semearFamilia } from '../support/patients.js';
import { semearSuprimentos } from '../support/supplies.js';

/**
 * ADR-0060 §2.8 a §2.10: o que a ficha do catálogo grava (nomes alternativos, foto, bula e informação clínica), a
 * edição concorrente, as guardas do banco e o que NÃO pode acontecer: movimentar estoque ou enviar ao DataSUS.
 */
describe('ADR-0060: gravações da ficha do catálogo (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let vacina: string;
  let produto: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    vacina = await criarVacina(admin, 'Vacina fictícia');
    produto = await criarApresentacao(admin, vacina, 'Produto fictício');
  });
  afterEach(() => t.close());
  afterAll(() => owner.$disconnect());

  const unidade = () => net.reception.unitId;
  const detalhe = async (nav = admin) =>
    CatalogVaccineDetailSchema.parse(
      (await nav.get(`/catalog/vaccines/${vacina}?unitId=${unidade()}&mode=management`)).body,
    );
  const auditoria = (action: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action }, orderBy: { occurredAt: 'asc' }, select: { changes: true } }),
    ).then((rows) => rows.map((r) => r.changes));

  it('nomes alternativos: troca a lista com a versão, guarda quem já estava e recusa repetido ou o nome oficial', async () => {
    const trocar = (version: number, aliases: object[]) =>
      admin.put(`/catalog/vaccines/${vacina}/aliases`, { version, aliases });
    const popular = { alias: 'Nome do povo', kind: 'popular' };
    let res = await trocar(1, [popular, { alias: 'VFX', kind: 'abbreviation' }]);
    expectStatus(res, 200);
    expect(VaccineSchema.parse(res.body).version).toBe(2);
    // Outra pessoa com a versão antiga não apaga o que entrou.
    expectProblem(await trocar(1, []), 409, 'resource.version_conflict');
    const antes = (await detalhe()).aliases.find((a) => a.alias === 'Nome do povo')!;
    res = await trocar(2, [popular]);
    expectStatus(res, 200);
    expect((await detalhe()).aliases).toEqual([antes]);
    expectProblem(await trocar(3, [popular]), 400, 'validation_failed');
    for (const aliases of [
      [popular, { alias: 'nome do POVO', kind: 'technical' }],
      [{ alias: 'VACINA FICTICIA', kind: 'popular' }],
    ])
      expectProblem(await trocar(3, aliases), 400, 'validation_failed');
    expect((await auditoria('vaccine.aliases_updated')).at(-1)).toEqual({
      before: { aliases: ['Nome do povo (nome popular)', 'VFX (sigla)'] },
      after: { aliases: ['Nome do povo (nome popular)'] },
    });
    // Só trocar o tipo também é alteração, e o histórico diz qual.
    expectStatus(await trocar(3, [{ ...popular, kind: 'commercial' }]), 200);
    expect((await auditoria('vaccine.aliases_updated')).at(-1)).toMatchObject({
      after: { aliases: ['Nome do povo (nome comercial)'] },
    });
    // No Atendimento, o nome sem quem o cadastrou.
    const atendimento = await admin.get(`/catalog/vaccines/${vacina}?unitId=${unidade()}`);
    expect(CatalogVaccineDetailSchema.parse(atendimento.body).aliases).toEqual([
      { alias: 'Nome do povo', kind: 'commercial', created: null },
    ]);
    // O nome oficial não muda.
    expect((await detalhe()).row.name).toBe('Vacina fictícia');
  });

  it('foto: confere os bytes, guarda a autorização e serve só a quem vê o catálogo', async () => {
    const enviar = (corpo: Buffer, tipo: string, direito = 'own', visto?: string) =>
      admin.put(`/catalog/products/${produto}/image?rights=${direito}${visto ? `&seen=${visto}` : ''}`, corpo, {
        headers: { 'Content-Type': tipo },
      });
    const png = fakePng(200, 100);
    for (const [corpo, tipo] of [
      [png, 'image/jpeg'],
      [fakePng(32, 32), 'image/png'],
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'],
      [Buffer.from('não é imagem'), 'image/png'],
    ] as const)
      expectProblem(await enviar(corpo, tipo), 422, 'catalog.image_invalid');
    expectProblem(await enviar(png, 'image/png', 'achei_na_internet'), 400, 'validation_failed');
    expect((await enviar(Buffer.alloc(CATALOG_IMAGE_MAX_BYTES + 1), 'image/png')).status).toBe(413);

    let res = await enviar(png, 'image/png');
    expectStatus(res, 200);
    const foto = CatalogImageSchema.parse(res.body);
    expect((await detalhe()).products[0]!.image).toMatchObject({ url: foto.url, rights: 'own' });
    const caminho = foto.url.replace('/api/v1', '');
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    res = await recepcao.get(caminho, { binary: true });
    expectStatus(res, 200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(res.body as Buffer, png)).toBe(0);
    expect((await fetchSemSessao(caminho)).status).toBe(401);

    // Quem não viu a foto que já está lá não passa por cima dela.
    t.clock.advance(1000);
    expectProblem(await enviar(fakeJpeg(300, 300), 'image/jpeg'), 409, 'resource.version_conflict');

    // Trocar muda o endereço, e o que o celular grava junto (lugar, hora, aparelho) não é guardado.
    const jpeg = fakeJpeg(300, 300);
    const lugar = Buffer.from('\xff\xfe\x00\x12GPS -9.66 -35.73', 'latin1');
    const doCelular = Buffer.concat([jpeg.subarray(0, 20), lugar, jpeg.subarray(20)]);
    res = await enviar(doCelular, 'image/jpeg', 'manufacturer', foto.updated.at);
    expectStatus(res, 200);
    const nova = CatalogImageSchema.parse(res.body);
    expect(nova.url).not.toBe(foto.url);
    const guardada = await recepcao.get(nova.url.replace('/api/v1', ''), { binary: true });
    expect(Buffer.compare(guardada.body as Buffer, jpeg)).toBe(0);
    // O endereço antigo entrega a foto atual, mas não deixa o navegador guardá-la com o resumo errado.
    for (const antigo of [caminho, `/catalog/products/${produto}/image`]) {
      const velho = await recepcao.get(antigo, { binary: true });
      expectStatus(velho, 200);
      expect(velho.headers['cache-control']).toBe('private, no-store');
    }

    const tirar = (nav: TestBrowser, visto: string) =>
      nav.delete(`/catalog/products/${produto}/image?seen=${encodeURIComponent(visto)}`);
    expectProblem(
      await recepcao.delete(`/catalog/products/${produto}/image?seen=${nova.updated.at}`),
      403,
      'access.forbidden',
    );
    expectProblem(await tirar(admin, foto.updated.at), 409, 'resource.version_conflict');
    expectStatus(await tirar(admin, nova.updated.at), 204);
    expectProblem(await admin.get(caminho), 404, 'resource.not_found');
    expect(await auditoria('vaccine_product.image_updated')).toHaveLength(2);
  });
  const fetchSemSessao = (caminho: string) => admin.clone([]).get(caminho);

  it('bula: só link https conferido, com quem conferiu e quando', async () => {
    const salvar = (body: object) => admin.put(`/catalog/products/${produto}/leaflet`, body);
    const bom = { url: 'https://bula.exemplo.test/documento.pdf', edition: 'v3', documentDate: '2026-05-01' };
    for (const body of [
      bom,
      { ...bom, confirmed: false },
      { ...bom, confirmed: true, url: 'http://bula.exemplo.test' },
      { ...bom, confirmed: true, url: 'javascript:alert(1)' },
      { ...bom, confirmed: true, url: 'https://usuario:senha@exemplo.test/' },
      { ...bom, confirmed: true, url: 'https://bula.exemplo.test/\u0000' },
      { ...bom, confirmed: true, documentDate: '0000-01-01' },
      { ...bom, confirmed: true, documentDate: '2099-01-01' },
    ])
      expectProblem(await salvar(body), 400, 'validation_failed');
    let res = await salvar({ ...bom, confirmed: true });
    expectStatus(res, 200);
    const bula = CatalogLeafletSchema.parse(res.body);
    expect(bula).toMatchObject({ ...bom, verified: { userId: net.admin.id } });
    expect((await detalhe()).products[0]!.leaflet).toMatchObject(bom);
    // Trocar ou tirar vale só sobre a bula que a pessoa viu.
    t.clock.advance(1000);
    const troca = { ...bom, confirmed: true, edition: 'v4' };
    expectProblem(await salvar(troca), 409, 'resource.version_conflict');
    res = await salvar({ ...troca, seen: bula.verified.at });
    expectStatus(res, 200);
    const tirar = (visto: string) => admin.delete(`/catalog/products/${produto}/leaflet?seen=${visto}`);
    expectProblem(await tirar(bula.verified.at), 409, 'resource.version_conflict');
    const { verified } = CatalogLeafletSchema.parse(res.body);
    expectStatus(await tirar(verified.at), 204);
    expectProblem(await tirar(verified.at), 404, 'resource.not_found');
  });

  describe('ficha clínica', () => {
    const texto = { indications: 'Texto sintético de teste.', sourceTitle: 'Fonte fictícia', sourceDate: '2026-01-10' };
    const criar = async (body: object = {}, nav = admin) => {
      const res = await nav.post(`/catalog/vaccines/${vacina}/clinical-sheets`, body, chave());
      expectStatus(res, 201);
      return CatalogClinicalSheetSchema.parse(res.body);
    };
    const passo = (nav: TestBrowser, ficha: CatalogClinicalSheet, acao: string, extra: object = {}) =>
      nav.post(`/catalog/clinical-sheets/${ficha.id}/${acao}`, { version: ficha.version, ...extra });
    const feito = async (nav: TestBrowser, ficha: CatalogClinicalSheet, acao: string, extra: object = {}) => {
      const res = await passo(nav, ficha, acao, extra);
      expectStatus(res, 200);
      return CatalogClinicalSheetSchema.parse(res.body);
    };
    // Ninguém cadastra o próprio registro pela API: aqui ele é do cenário.
    const registrar = (userId: string) =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.professionalRegistry.create({
          data: {
            tenantId: net.tenantId,
            userId,
            council: 'COREN',
            number: '123456',
            uf: 'AL',
            updatedBy: net.admin.id,
          },
        }),
      );
    const ler = async (nav: TestBrowser, modo = 'management') =>
      CatalogClinicalSchema.parse(
        (await nav.get(`/catalog/vaccines/${vacina}/clinical?unitId=${unidade()}&mode=${modo}`)).body,
      );
    const pessoa = async (nome: string, permissions: string[]) => {
      const papel = await admin.post('/roles', { name: nome, scope: 'network', permissions });
      expectStatus(papel, 201);
      const { created, browser } = await createUser(
        t,
        admin,
        { memberships: [{ roleId: (papel.body as { id: string }).id, unitId: null }] },
        { login: true },
      );
      return { id: created.user.id, nav: browser! };
    };

    it('rascunho → revisão → devolução → publicação com o registro; a nova revisão substitui a anterior', async () => {
      const redator = await pessoa('Escreve a ficha', ['stock.read', 'stock.catalog.manage']);
      const tecnico = await pessoa('Responsável técnico', ['stock.read', 'stock.clinical.publish']);

      let ficha = await criar({}, redator.nav);
      expect(ficha).toMatchObject({ revision: 1, status: 'draft', productId: null });
      expectProblem(
        await redator.nav.post(`/catalog/vaccines/${vacina}/clinical-sheets`, {}, chave()),
        409,
        'catalog.sheet_open',
      );
      // Sem conteúdo e sem fonte não vai à revisão.
      const incompleta = expectProblem(await passo(redator.nav, ficha, 'submit'), 422, 'catalog.sheet_incomplete');
      expect(incompleta.errors?.map((e) => e.path)).toEqual(['content', 'sourceTitle', 'sourceDate']);
      let res = await redator.nav.patch(`/catalog/clinical-sheets/${ficha.id}`, { version: ficha.version, ...texto });
      expectStatus(res, 200);
      const antiga = ficha;
      ficha = CatalogClinicalSheetSchema.parse(res.body);
      // Duas pessoas no mesmo rascunho: a segunda recebe o conflito.
      expectProblem(
        await redator.nav.patch(`/catalog/clinical-sheets/${ficha.id}`, { version: antiga.version, ...texto }),
        409,
        'resource.version_conflict',
      );
      // Antes de publicar, quem atende não vê nada, nem que existe um rascunho.
      const recepcao = await signInWith(t, net.reception.email, net.reception.password);
      expect(await ler(recepcao, 'attendance')).toEqual({ published: [], open: null, previous: null });

      ficha = await feito(redator.nav, ficha, 'submit');
      expect(ficha.status).toBe('in_review');
      // Em revisão, o texto não muda; e quem escreve não publica nem devolve.
      expectProblem(
        await redator.nav.patch(`/catalog/clinical-sheets/${ficha.id}`, { version: ficha.version, ...texto }),
        409,
        'catalog.sheet_transition',
      );
      for (const acao of ['publish', 'return'])
        expectProblem(await passo(redator.nav, ficha, acao, { reason: 'Motivo' }), 403, 'access.forbidden');

      ficha = await feito(tecnico.nav, ficha, 'return', { reason: 'Falta citar a página' });
      expect(ficha).toMatchObject({ status: 'draft', submitted: null, returned: { reason: 'Falta citar a página' } });
      ficha = await feito(redator.nav, ficha, 'submit');
      expect(ficha.returned).toBeNull();

      // Sem registro profissional, não publica.
      expectProblem(await passo(tecnico.nav, ficha, 'publish'), 422, 'catalog.registry_required');
      await registrar(tecnico.id);
      const primeira = await feito(tecnico.nav, ficha, 'publish');
      expect(primeira).toMatchObject({
        status: 'published',
        published: { userId: tecnico.id, registry: { council: 'COREN', number: '123456', uf: 'AL' } },
      });
      expect((await ler(recepcao, 'attendance')).published).toEqual([primeira]);

      let segunda = await criar({ ...texto, indications: 'Texto sintético revisto.' }, redator.nav);
      expect(segunda.revision).toBe(2);
      segunda = await feito(redator.nav, segunda, 'submit');
      // Enquanto a nova não sai, vale a publicada.
      expect((await ler(recepcao, 'attendance')).published.map((s) => s.revision)).toEqual([1]);
      segunda = await feito(tecnico.nav, segunda, 'publish');
      const agora = await ler(tecnico.nav);
      expect(agora.published).toEqual([segunda]);
      expect(agora.previous!.map((s) => [s.revision, s.status, s.published?.userId])).toEqual([
        [1, 'superseded', tecnico.id],
      ]);
      expect((await auditoria('vaccine_sheet.published')).at(-1)).toMatchObject({
        revision: 2,
        replacedRevision: 1,
        council: 'COREN',
        sourceTitle: 'Fonte fictícia',
      });
      // O texto clínico não vai para a auditoria.
      res = await admin.get(`/catalog/vaccines/${vacina}/history?limit=50`);
      expect(JSON.stringify(res.body)).not.toContain('Texto sintético');
    });

    it('a ficha da apresentação é separada da ficha da vacina, e descartar não derruba a publicada', async () => {
      await registrar(net.admin.id);
      let daVacina = await feito(admin, await criar(texto), 'submit');
      daVacina = await feito(admin, daVacina, 'publish');
      let daApresentacao = await criar({ ...texto, productId: produto });
      expect(daApresentacao).toMatchObject({ revision: 1, productName: 'Produto fictício' });
      daApresentacao = await feito(admin, daApresentacao, 'discard');
      expect(daApresentacao.status).toBe('discarded');
      expectProblem(await passo(admin, daApresentacao, 'submit'), 409, 'catalog.sheet_transition');
      expectProblem(await passo(admin, daVacina, 'discard'), 409, 'catalog.sheet_transition');
      expect(await ler(admin)).toMatchObject({ published: [{ id: daVacina.id }], open: [] });
      // Apresentação de outra vacina é recusada.
      const outra = await criarApresentacao(admin, await criarVacina(admin, 'Outra fictícia'), 'De outra');
      expectProblem(
        await admin.post(`/catalog/vaccines/${vacina}/clinical-sheets`, { ...texto, productId: outra }, chave()),
        400,
        'validation_failed',
      );
      // Repetir o envio com a mesma chave não cria outra.
      const mesma = chave();
      const a = await admin.post(`/catalog/vaccines/${vacina}/clinical-sheets`, texto, mesma);
      const b = await admin.post(`/catalog/vaccines/${vacina}/clinical-sheets`, texto, mesma);
      expectStatus(a, 201);
      expect(b.body).toEqual(a.body);
    });

    it('o banco também recusa: nascer publicada, trocar o texto publicado, voltar atrás e apagar', async () => {
      await registrar(net.admin.id);
      const ficha = await feito(admin, await feito(admin, await criar(texto), 'submit'), 'publish');
      const tentar = (data: object) =>
        dbError(
          inTenant(owner, net.tenantId, (tx) =>
            tx.vaccineClinicalSheet.update({
              where: { id: ficha.id },
              data: { version: { increment: 1 }, ...data },
            }),
          ),
        );
      expect(await tentar({ indications: 'Outro texto' })).toContain('só muda no rascunho');
      expect(await tentar({ status: 'draft' })).toContain('não é permitido');
      expect(await tentar({ status: 'superseded', publishedNumber: '999' })).toContain('de quem a grava');
      expect(await tentar({ status: 'superseded', submittedAt: new Date(0) })).toContain('da publicada não mudam');
      expect(
        await dbError(
          inTenant(owner, net.tenantId, (tx) => tx.vaccineClinicalSheet.deleteMany({ where: { id: ficha.id } })),
        ),
      ).toContain('não é excluída');
      expect(
        await dbError(
          inTenant(owner, net.tenantId, (tx) =>
            tx.vaccineClinicalSheet.create({
              data: {
                tenantId: net.tenantId,
                vaccineId: vacina,
                revision: 9,
                status: 'published',
                createdBy: net.admin.id,
                updatedBy: net.admin.id,
              },
            }),
          ),
        ),
      ).toContain('nasce como rascunho');
    });
  });

  it('usar o catálogo inteiro não movimenta estoque nem envia nada; um envio com erro vira pendência', async () => {
    const mcz = net.manager.unitIds[0]!;
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    const legalEntityId = (
      await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: mcz } }))
    ).legalEntityId;
    const familia = await semearFamilia(admin, 'A', t.clock.now());
    const sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
    const com = await semearComercial(admin, 'A', mcz, legalEntityId, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'AL', cns: cnsValido() },
      }),
      200,
    );
    const opcoes = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${mcz}&entitlementId=${com.direitoId}`)).body,
    );
    expectStatus(
      await gerente.post(
        '/applications',
        {
          unitId: mcz,
          entitlementId: com.direitoId,
          lotId: opcoes.lots[0]!.lotId,
          dose: 'D1',
          route: 'intramuscular',
          site: 'left_vastus_lateralis',
          screeningVersion: opcoes.screening.version,
          screening: opcoes.screening.questions.map((q) => ({
            questionId: q.id,
            answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
          })),
          guardianId: familia.maeId,
          ria: { group: '000210', maternal: '1' },
        },
        chave(),
      ),
      201,
    );
    const retrato = () =>
      inTenant(owner, net.tenantId, async (tx) => ({
        movimentos: await tx.stockMovement.count(),
        saldos: await tx.stockBalance.findMany({ orderBy: [{ unitId: 'asc' }, { lotId: 'asc' }] }),
        envios: await tx.rndsOutbox.findMany({ select: { id: true, status: true, attempts: true } }),
        precos: await tx.salePrice.count(),
      }));
    const antes = await retrato();
    const ler = (aba: string) => gerente.get(`/catalog/vaccines/${sup.vacinaId}${aba}?unitId=${mcz}&mode=management`);
    for (const aba of ['', '/stock', '/commercial', '/integrations', '/clinical']) expectStatus(await ler(aba), 200);
    const versao = VaccineSchema.parse((await admin.get(`/vaccines/${sup.vacinaId}`)).body).version;
    expectStatus(
      await admin.put(`/catalog/vaccines/${sup.vacinaId}/aliases`, {
        version: versao,
        aliases: [{ alias: 'Apelido', kind: 'popular' }],
      }),
      200,
    );
    expect(await retrato()).toEqual(antes);

    const integracoes = async () => CatalogIntegrationsSchema.parse((await ler('/integrations')).body);
    expect((await integracoes()).deliveries!.counts).toMatchObject({ pending: 1, error: 0 });
    await inTenant(owner, net.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE rnds_outbox SET status = 'processing', attempts = attempts + 1`;
      await tx.$executeRaw`UPDATE rnds_outbox SET status = 'error', last_error_code = 'ERRO-1',
                                  last_error_message = 'Mensagem com dado sensível'`;
    });
    const comErro = await integracoes();
    expect(comErro.deliveries).toMatchObject({ counts: { error: 1, pending: 0 }, lastError: { code: 'ERRO-1' } });
    expect(comErro.issues).toContainEqual(
      expect.objectContaining({ code: 'delivery_failed', productId: sup.apresentacaoId, count: 1 }),
    );
    expect(JSON.stringify(comErro)).not.toContain('sensível');
  });
});
