import { randomUUIDv7 } from 'node:crypto';
import { type PatientPage, PatientPageSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { nameColumns } from '../../src/modules/patients/patient-rules.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

/** Lista completa de pacientes (ADR-0036): permissão, ordem, páginas, filtros, limite e auditoria (sl_test). */
describe('pacientes: lista completa da rede (ADR-0036, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  const navegadores: TestBrowser[] = [];

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    navegadores.splice(0, navegadores.length, admin);
  });
  afterEach(async () => {
    const respostas = navegadores.flatMap((n) => n.responses);
    expectNoInternalFields(respostas);
    for (const { route, res } of respostas) {
      // Só as CHAVES do JSON: um valor aleatório (o segredo do MFA, em base32) pode conter "INDEX" por acaso.
      expect(JSON.stringify(res.body ?? null), route).not.toMatch(
        /"[^"]*(?:ciphertext|Index|cpf_index|search_name|name_key)[^"]*":/i,
      );
    }
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const entrar = async (email: string, senha: string) => {
    const nav = await signInWith(t, email, senha);
    navegadores.push(nav);
    return nav;
  };
  const pagina = async (nav: TestBrowser, query = ''): Promise<PatientPage> => {
    const res = await nav.get(`/patients${query}`);
    expectStatus(res, 200);
    return PatientPageSchema.parse(res.body);
  };
  const nomes = (p: PatientPage) => p.items.map((i) => i.displayName);
  const auditoria = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));
  const limites = (data: Record<string, number>) =>
    inTenant(owner, net.tenantId, (tx) => tx.tenant.update({ where: { id: net.tenantId }, data }));

  /** Cadastros sintéticos direto no banco, com as colunas derivadas do nome calculadas pela regra da API. */
  const pessoas = (
    lista: { fullName: string; socialName?: string; unidade?: string; status?: 'active' | 'inactive' }[],
  ) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.patient.createMany({
        data: lista.map((p) => {
          const { nameKey, searchName } = nameColumns({
            fullName: p.fullName,
            socialName: p.socialName ?? null,
            motherName: null,
          });
          return {
            tenantId: net.tenantId,
            id: randomUUIDv7(),
            fullName: p.fullName,
            socialName: p.socialName ?? null,
            nameKey,
            searchName,
            registeredUnitId: unitId(net, p.unidade ?? 'MCZ-01'),
            status: p.status ?? 'active',
            ...(p.status === 'inactive' ? { inactivationReason: 'other', inactivatedAt: t.clock.now() } : {}),
          };
        }),
      }),
    );

  it('só o Administrador da rede tem a lista por padrão; a Recepção e o Gerente continuam com a busca', async () => {
    const recepcao = await entrar(net.reception.email, net.reception.password);
    const gerente = await entrar(net.manager.email, net.manager.password);
    expectProblem(await recepcao.get('/patients'), 403, 'access.forbidden');
    expectProblem(await gerente.get('/patients'), 403, 'access.forbidden');
    expectStatus(await recepcao.post('/patients/search', { query: 'Maria' }), 200);
    const vazia = await pagina(admin);
    expect(vazia).toEqual({ items: [], total: 0, page: 1, pageSize: 50 });
  });

  it('ordem pelo nome exibido sem acento, páginas com o total e filtros de unidade, letra e situação', async () => {
    await pessoas([
      { fullName: 'Ângela Prado' },
      { fullName: 'Bruno Lima', unidade: 'REC-01' },
      { fullName: 'Carlos Souza', socialName: 'Ana Clara' },
      { fullName: 'Érica Melo' },
      { fullName: 'Zélia Ramos', status: 'inactive' },
      ...Array.from({ length: 26 }, (_, i) => ({
        fullName: `Pessoa Sintética ${String.fromCharCode(65 + i)}`,
        unidade: 'SSA-01',
      })),
    ]);

    // Ativos: 30. O nome social decide a posição ("Ana Clara" antes de "Ângela"); o acento não joga "Érica" para o fim.
    const primeira = await pagina(admin, '?pageSize=25');
    expect(primeira.total).toBe(30);
    expect(primeira.items).toHaveLength(25);
    expect(nomes(primeira).slice(0, 5)).toEqual([
      'Ana Clara',
      'Ângela Prado',
      'Bruno Lima',
      'Érica Melo',
      'Pessoa Sintética A',
    ]);
    const segunda = await pagina(admin, '?pageSize=25&page=2');
    expect(nomes(segunda)).toEqual(['V', 'W', 'X', 'Y', 'Z'].map((l) => `Pessoa Sintética ${l}`));
    expect(segunda).toMatchObject({ total: 30, page: 2, pageSize: 25 });
    // Além da última página: vazia, com o total.
    expect(await pagina(admin, '?pageSize=25&page=3')).toEqual({ items: [], total: 30, page: 3, pageSize: 25 });
    // Padrão: 50 por página, só ativos.
    expect((await pagina(admin)).items).toHaveLength(30);

    // O item é o da busca: nunca o nome civil de quem tem nome social.
    const ana = primeira.items[0]!;
    expect(ana).toMatchObject({
      displayName: 'Ana Clara',
      status: 'active',
      registeredUnitName: net.units.find((u) => u.code === 'MCZ-01')!.name,
    });
    expect(JSON.stringify(primeira)).not.toContain('Carlos');

    expect(nomes(await pagina(admin, `?registeredUnitId=${unitId(net, 'REC-01')}`))).toEqual(['Bruno Lima']);
    expect(nomes(await pagina(admin, '?initial=A'))).toEqual(['Ana Clara', 'Ângela Prado']);
    expect(nomes(await pagina(admin, '?initial=E'))).toEqual(['Érica Melo']);
    expect(nomes(await pagina(admin, '?status=inactive'))).toEqual(['Zélia Ramos']);
    const todos = await pagina(admin, '?status=all&pageSize=100');
    expect(todos.total).toBe(31);
    expect(nomes(todos).at(-1)).toBe('Zélia Ramos');
    // Unidade inexistente (a de outra rede é igual, na prova de isolamento): recusada no campo, sem contar no limite.
    expect(
      expectProblem(await admin.get(`/patients?registeredUnitId=${randomUUIDv7()}`), 400, 'validation_failed').errors,
    ).toEqual([{ path: 'registeredUnitId', message: 'Unidade não encontrada' }]);

    for (const query of ['?pageSize=10', '?page=0', '?initial=%C3%81', '?status=merged', '?registeredUnitId=x']) {
      expectProblem(await admin.get(`/patients${query}`), 400, 'validation_failed');
    }

    // Auditoria: uma por página, sem nomes, sem a unidade e sem a letra (só "houve filtro").
    const eventos = await auditoria('patient.listed');
    expect(eventos).toHaveLength(9);
    expect(eventos[0]).toMatchObject({
      entityType: 'patient',
      entityLabel: null,
      changes: {
        page: 1,
        pageSize: 25,
        results: 25,
        total: 30,
        status: 'active',
        unitFilter: false,
        initialFilter: false,
      },
    });
    expect(eventos[4]!.changes).toMatchObject({ unitFilter: true, results: 1 });
    expect(eventos[5]!.changes).toMatchObject({ initialFilter: true, results: 2 });
    const texto = JSON.stringify(eventos.map((e) => [e.changes, e.entityLabel, e.entityId]));
    for (const proibido of ['Ana', 'Bruno', 'Carlos', 'Érica', unitId(net, 'REC-01'), '"A"']) {
      expect(texto).not.toContain(proibido);
    }
  });

  it('o administrador dá a permissão à Recepção; cada página conta uma busca no limite por hora', async () => {
    await pessoas([{ fullName: 'Bruno Lima' }]);
    await inTenant(owner, net.tenantId, async (tx) => {
      const recepcao = await tx.role.findFirstOrThrow({ where: { systemKey: 'reception' }, select: { id: true } });
      await tx.rolePermission.create({
        data: { tenantId: net.tenantId, roleId: recepcao.id, permissionCode: 'patients.list' },
      });
    });
    // O menor limite aceito é 10 por hora.
    await limites({ patientSearchesPerHour: 10 });
    const recepcao = await entrar(net.reception.email, net.reception.password);
    expect(nomes(await pagina(recepcao))).toEqual(['Bruno Lima']);
    expectStatus(await recepcao.post('/patients/search', { query: 'Bruno' }), 200);
    expect((await pagina(recepcao, '?page=2')).items).toEqual([]);
    for (let i = 0; i < 7; i += 1) await pagina(recepcao);
    const recusa = expectProblem(await recepcao.get('/patients'), 429, 'patient.usage_limit_reached');
    expect(recusa.retryAfterSeconds).toBeGreaterThan(0);
    // A busca divide o mesmo limite.
    expectProblem(await recepcao.post('/patients/search', { query: 'Bruno' }), 429, 'patient.usage_limit_reached');
    // Outro usuário tem os próprios contadores.
    expectStatus(await admin.get('/patients'), 200);
  });
});
