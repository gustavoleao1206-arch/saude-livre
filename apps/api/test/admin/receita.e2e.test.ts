import { LegalEntitySchema, ReportTableSchema, UnitSchema } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { cnpjFrom, expectNoInternalFields, signInAdmin, signInWith, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

/**
 * ADR-0022 (pedido do proprietário de 28/11/2026): a consulta do cartão CNPJ na Receita (simulada nos testes), o
 * endereço da unidade e o relatório cadastral de Gestão › Relatórios (sl_test).
 */
describe('cartão CNPJ, endereço da unidade e o relatório cadastral (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let mcz: string;
  let cnpjId: string;

  const audits = (action: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action }, orderBy: { occurredAt: 'asc' } }),
    );

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    mcz = unitId(net, 'MCZ-01');
    cnpjId = UnitSchema.parse((await admin.get(`/units/${mcz}`)).body).legalEntityId;
  });
  afterAll(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses]);
    await t.close();
    await owner.$disconnect();
  });

  it('atualiza o cartão pela Receita (simulado): grava os dados da empresa, a fonte e a data, sem trocar a razão social', async () => {
    const antes = LegalEntitySchema.parse((await admin.get(`/legal-entities/${cnpjId}`)).body);
    expect(antes.receita).toBeNull();
    const res = await admin.post(`/legal-entities/${cnpjId}/receita-refresh`);
    expectStatus(res, 200);
    const depois = LegalEntitySchema.parse(res.body);
    expect(depois.corporateName).toBe(antes.corporateName);
    expect(depois.receita).toMatchObject({
      source: 'simulated',
      status: 'ATIVA',
      mainCnae: { code: '8630506' },
      address: { city: 'MACEIO', uf: 'AL', postalCode: '57000000' },
    });
    expect(depois.receita!.checkedAt).toBe(t.clock.now().toISOString());

    // Uma segunda consulta igual não muda nenhum campo (só a data).
    expectStatus(await admin.post(`/legal-entities/${cnpjId}/receita-refresh`), 200);
    // O relógio dos testes não anda: os dois eventos têm o mesmo instante, então a ordem não conta.
    const eventos = (await audits('legal_entity.receita_refreshed')).map((e) => e.changes as { changed: string[] });
    expect(eventos).toHaveLength(2);
    expect(eventos.some((c) => c.changed.includes('receitaMainCnaeCode'))).toBe(true);
    expect(eventos).toContainEqual({ source: 'simulated', receitaStatus: 'ATIVA', changed: [] });
  });

  it('CNPJ que a Receita não tem e provedor fora do ar não mudam o cadastro; só a administração da rede consulta', async () => {
    const criar = async (base: string, nome: string) => {
      const res = await admin.post('/legal-entities', { cnpj: cnpjFrom(base), corporateName: nome });
      expectStatus(res, 201);
      return LegalEntitySchema.parse(res.body).id;
    };
    const inexistente = await criar('001234560001', 'Inexistente Ltda');
    expectProblem(
      await admin.post(`/legal-entities/${inexistente}/receita-refresh`),
      422,
      'legal_entity.receita_not_found',
    );
    const foraDoAr = await criar('991234560001', 'Fora do Ar Ltda');
    expectProblem(
      await admin.post(`/legal-entities/${foraDoAr}/receita-refresh`),
      503,
      'legal_entity.receita_unavailable',
    );
    for (const id of [inexistente, foraDoAr]) {
      expect(LegalEntitySchema.parse((await admin.get(`/legal-entities/${id}`)).body).receita).toBeNull();
    }
    expectProblem(await gerente.post(`/legal-entities/${cnpjId}/receita-refresh`), 403, 'access.forbidden');
  });

  it('o endereço da unidade, preenchido à mão e auditado', async () => {
    const atual = UnitSchema.parse((await admin.get(`/units/${mcz}`)).body);
    expect(atual.address).toEqual({ postalCode: null, street: null, number: null, complement: null, district: null });
    const res = await admin.patch(`/units/${mcz}`, {
      postalCode: '57073-470',
      street: 'R Menino Marcelo',
      number: '9350',
      complement: 'Loja 27 Quadra 0761 Lote 1625',
      district: 'Serraria',
    });
    expectStatus(res, 200);
    expect(UnitSchema.parse(res.body).address).toEqual({
      postalCode: '57073470',
      street: 'R Menino Marcelo',
      number: '9350',
      complement: 'Loja 27 Quadra 0761 Lote 1625',
      district: 'Serraria',
    });
    const evento = (await audits('unit.updated')).at(-1)!;
    expect(evento.changes).toMatchObject({ after: { street: 'R Menino Marcelo', postalCode: '57073470' } });
  });

  it('o relatório cadastral: o CNPJ com o cartão e cada unidade com o seu endereço; o Gerente só nas dele', async () => {
    const porCnpj = ReportTableSchema.parse((await admin.get(`/reports/registry?unitIds=${mcz}`)).body);
    expect(porCnpj.rows).toHaveLength(1);
    expect(porCnpj.rows[0]!.values).toMatchObject({
      mainCnae: '8630-5/06 · Serviços de vacinação e imunização humana',
      receitaStatus: 'ATIVA',
      units: 1,
    });
    expect(String(porCnpj.rows[0]!.values.cnpj)).toMatch(/^\w{2}\.\w{3}\.\w{3}\/\w{4}-\d{2}$/);
    expect(porCnpj.notes).toContain('Há dados de consulta simulada (sem valor oficial).');
    expect(porCnpj.totals).toMatchObject({ units: 1, address: null });

    const porUnidade = ReportTableSchema.parse((await admin.get(`/reports/registry?unitIds=${mcz}&groupBy=unit`)).body);
    expect(porUnidade.rows[0]!.values).toMatchObject({
      code: 'MCZ-01',
      address: 'R Menino Marcelo, 9350, Loja 27 Quadra 0761 Lote 1625, Serraria, Maceió/AL, CEP 57073-470',
      status: 'Ativa',
    });

    const doGerente = ReportTableSchema.parse(
      (await gerente.get('/reports/registry?groupBy=unit', { headers: { 'X-Unit-Id': mcz } })).body,
    );
    expect(doGerente.rows.map((row) => row.key).sort()).toEqual([...net.manager.unitIds].sort());
  });
});
