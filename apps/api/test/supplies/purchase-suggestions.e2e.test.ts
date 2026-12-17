import { PurchaseOrderSchema, PurchaseSuggestionListSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/**
 * M14b (decisão M14-2): a sugestão de compra mostra a conta (mínimo, disponível, pedidos em aberto) e não cria pedido.
 * Na semente, o lote tem 20 doses na MCZ e 11 bloqueadas pela perda pendente: 9 disponíveis.
 */
describe('Sugestão de compra (M14b)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let sup: Suprimentos;
  let mcz: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    mcz = net.units.find((u) => u.code === 'MCZ-01')!.id;
    sup = await semearSuprimentos(admin, 'A', mcz, t.clock.now());
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const sugestao = async (extra = '') => {
    const res = await admin.get(`/purchase-suggestions?unitId=${mcz}${extra}`, { headers: { 'X-Unit-Id': mcz } });
    expectStatus(res, 200);
    return PurchaseSuggestionListSchema.parse(res.body).items.find((i) => i.vaccineId === sup.vacinaId)!;
  };

  it('G · distingue unidade nova e estoque 100% bloqueado, sem consumo presumido', async () => {
    const nova = net.units.find((u) => u.code === 'REC-01')!.id;
    const consulta = await admin.get(`/purchase-suggestions?unitId=${nova}`, { headers: { 'X-Unit-Id': nova } });
    expectStatus(consulta, 200);
    const item = PurchaseSuggestionListSchema.parse(consulta.body).items.find((i) => i.vaccineId === sup.vacinaId)!;
    expect(item).toMatchObject({ history: 'none', historyDays: 0, ruptureOn: null, coverageAfterDays: null });
    expect(item.planning?.units.find((u) => u.unitId === nova)).toMatchObject({ physical: 0, coverageDays: null });
    expectStatus(
      await admin.post(
        '/stock/blocks',
        {
          unitId: mcz,
          lotId: sup.loteId,
          doses: 9,
          reason: 'Revisão do lote antes de liberar o uso',
        },
        { headers: { ...chave().headers, 'X-Unit-Id': mcz } },
      ),
      201,
    );
    const blocked = await sugestao();
    expect(blocked).toMatchObject({ available: 0, usable: 0, history: 'none' });
    expect(blocked.planning?.units.find((u) => u.unitId === mcz)).toMatchObject({
      physical: 20,
      free: 0,
      blocked: 20,
      expired: 0,
      reserved: 0,
      transferable: 0,
    });
  });

  it('mínimo menos o disponível, e o pedido submetido entra como em aberto', async () => {
    expectStatus(
      await admin.put(
        '/stock/minimums',
        { unitId: mcz, minimums: [{ vaccineId: sup.vacinaId, minDoses: 15 }] },
        { headers: { 'X-Unit-Id': mcz } },
      ),
      200,
    );
    const antes = await sugestao();
    expect(antes).toMatchObject({ minimum: 15, available: 9, openOrders: 0, scheduled: 0, pendingDoses: 0 });
    expect(antes.suggestedDoses).toBe(6);
    const produto = antes.products.find((p) => p.id === sup.apresentacaoId)!;
    expect(produto.suggestedPacks).toBe(Math.ceil(6 / produto.dosesPerPack));

    // O pedido em rascunho da semente não conta; submetido, as doses dele entram como em aberto.
    const pedido = PurchaseOrderSchema.parse(
      (await admin.get(`/purchase-orders/${sup.pedidoId}`, { headers: { 'X-Unit-Id': mcz } })).body,
    );
    expectStatus(
      await admin.post(
        `/purchase-orders/${sup.pedidoId}/submit`,
        { version: pedido.version },
        { headers: { ...chave().headers, 'X-Unit-Id': mcz } },
      ),
      200,
    );
    const depois = await sugestao();
    const doses = pedido.items.reduce((n, i) => n + i.doses, 0);
    expect(depois.openOrders).toBe(doses);
    expect(depois.suggestedDoses).toBe(Math.max(0, 6 - doses));
  });

  it('(ADR-0045 etapa 4) a perda por vencimento dos últimos 90 dias aparece como informação; outras perdas não contam', async () => {
    const antes = await sugestao();
    expect(antes.expiryLoss).toMatchObject({ doses: 0, warning: false });
    const perda = async (reason: string, doses: number) =>
      expectStatus(
        await admin.post(
          '/stock/losses',
          { unitId: mcz, lotId: sup.loteId, doses, reason },
          { headers: { ...chave().headers, 'X-Unit-Id': mcz } },
        ),
        201,
      );
    await perda('expired', 2);
    await perda('broken', 1);
    const depois = await sugestao();
    const usado = depois.outflow.d90;
    const percent = Math.round((2 / (2 + usado)) * 1000) / 10;
    expect(depois.expiryLoss).toEqual({ doses: 2, percent, warning: percent > 10 });
  });

  it('cobertura fora da faixa e quem não faz pedidos são recusados', async () => {
    expectProblem(
      await admin.get(`/purchase-suggestions?unitId=${mcz}&coverageDays=5`, { headers: { 'X-Unit-Id': mcz } }),
      400,
      'validation_failed',
    );
    const roles = await systemRoleIds(owner, net.tenantId);
    const apl = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: mcz }] }, { login: true })
    ).browser!;
    expectProblem(
      await apl.get(`/purchase-suggestions?unitId=${mcz}`, { headers: { 'X-Unit-Id': mcz } }),
      403,
      'access.forbidden',
    );
  });
});
