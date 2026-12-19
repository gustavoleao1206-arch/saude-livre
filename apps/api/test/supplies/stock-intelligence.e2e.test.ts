import {
  nfeAccessKeyCheckDigit,
  PurchaseSuggestionListSchema,
  StockAbcSchema,
  StockBalancePageSchema,
  StockMarginSettingsListSchema,
  StockMarginSettingsSchema,
  StockMinimumListSchema,
  StockMinimumSuggestionListSchema,
  StockProfitabilitySchema,
  StockSupplierComparisonSchema,
  StockTransferSuggestionListSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { postStock } from '../support/stock.js';

const DAY = 86_400_000;
// A data comercial da unidade ainda não virou quando já é meia-noite UTC.
const localDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Maceio',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const isoDay = (date: Date, plusDays: number) => localDay.format(new Date(date.getTime() + plusDays * DAY));
const CNPJ_1 = '11444777000161';
const CNPJ_2 = '45723174000110';
const nfeKey = (cnpj: string, number: number) => {
  const first43 = `272611${cnpj}55001${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

/**
 * ADR-0045, etapa 3: a inteligência comercial e financeira do estoque. Cenário sintético (MCZ-01 e REC-01 são do
 * mesmo CNPJ):
 * - MCZ: recebe do Fornecedor 1 a R$ 10,00 a dose L-CURTO (10 doses, vence em 12 dias) e L-LONGO (60, 400 dias); 20
 *   doses aplicadas, uma por dia em 20 dias distintos (as datas recuadas no livro-razão só neste teste); mínimo 80;
 * - REC: recebe do Fornecedor 2 a R$ 16,00 a dose L-REC (40 doses, 300 dias) e não aplica nada;
 * - preço de venda da rede R$ 25,00.
 */
describe('ADR-0045 etapa 3: inteligência comercial e financeira do estoque (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let mcz: string;
  let rec: string;
  let supplier1: string;
  let supplier2: string;
  let productId: string;
  let vaccineId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    mcz = net.manager.unitIds[0]!;
    rec = net.manager.unitIds[1]!;
    const supplier = async (cnpj: string, name: string) =>
      ((await admin.post('/suppliers', { cnpj, corporateName: name }, chave())).body as { id: string }).id;
    supplier1 = await supplier(CNPJ_1, 'Distribuidora Fictícia Um Ltda');
    supplier2 = await supplier(CNPJ_2, 'Distribuidora Fictícia Dois Ltda');
    vaccineId = (
      (await admin.post('/vaccines', { name: 'Hepatite B', route: 'intramuscular' }, chave())).body as { id: string }
    ).id;
    productId = (
      (
        await admin.post(
          '/vaccine-products',
          {
            vaccineId,
            manufacturer: 'Fabricante Fictício',
            tradeName: 'Hepatite B dose única',
            anvisaRegistration: '1234567890123',
            dosesPerVial: 1,
            vialsPerPack: 10,
          },
          chave(),
        )
      ).body as { id: string }
    ).id;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const cnpjOf = (id: string) =>
    inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id }, select: { legalEntityId: true } });
      return tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { id: true, cnpj: true } });
    });

  const receive = async (
    unitId: string,
    supplierId: string,
    cnpj: string,
    number: number,
    product: string,
    lots: { lotNumber: string; days: number; doses: number }[],
  ) => {
    const doses = lots.reduce((s, l) => s + l.doses, 0);
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId,
        supplierId,
        invoice: {
          accessKey: nfeKey(cnpj, number),
          number,
          series: 1,
          issuedOn: isoDay(start, -1),
          issuerCnpj: cnpj,
          recipientCnpj: (await cnpjOf(unitId)).cnpj,
          total: product,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Cenário sintético',
        items: [
          {
            productId,
            commercialUnit: 'dose',
            quantity: doses,
            costs: { product },
            confirmShortExpiry: true,
            lots: lots.map((l) => ({ lotNumber: l.lotNumber, expiresOn: isoDay(start, l.days), doses: l.doses })),
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
  };

  const lotIdOf = async (unitId: string, lotNumber: string) => {
    const page = StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}`)).body);
    return page.items.find((b) => b.lot.lotNumber === lotNumber)!.lot.id;
  };

  /**
   * Recuo de datas no livro-razão, só no teste (o gatilho de só-inclusão fica desligado nesta transação). Meio dia a
   * menos para a conta dos dias não depender dos segundos que o relógio do teste andou no login.
   */
  const backdate = (moves: { id: string; days: number }[]) =>
    inTenant(owner, net.tenantId, async (tx) => {
      await tx.$executeRaw`ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_append_only`;
      for (const m of moves) {
        await tx.$executeRaw`
          UPDATE stock_movements
             SET recorded_at = recorded_at - make_interval(days => ${m.days}::int) + interval '12 hours'
           WHERE id = ${m.id}::uuid`;
      }
      await tx.$executeRaw`ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_append_only`;
    });

  const scenario = async () => {
    await receive(mcz, supplier1, CNPJ_1, 1001, '700.00', [
      { lotNumber: 'L-CURTO', days: 12, doses: 10 },
      { lotNumber: 'L-LONGO', days: 400, doses: 60 },
    ]);
    await receive(rec, supplier2, CNPJ_2, 2001, '640.00', [{ lotNumber: 'L-REC', days: 300, doses: 40 }]);
    const longo = await lotIdOf(mcz, 'L-LONGO');
    const moves: { id: string; days: number }[] = [];
    await inTenant(owner, net.tenantId, async (tx) => {
      // Uma dose por dia, nos dias 1, 3, 5, …, 39 para trás.
      for (let k = 1; k <= 39; k += 2) {
        moves.push({ id: await postStock(tx, { unitId: mcz, lotId: longo, kind: 'consume', onHand: -1 }), days: k });
      }
    });
    await backdate(moves);
    expectStatus(
      await admin.put(
        '/stock/minimums',
        { unitId: mcz, minimums: [{ vaccineId, minDoses: 80 }] },
        { headers: { 'X-Unit-Id': mcz } },
      ),
      200,
    );
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: vaccineId, unitId: null, price: '25.00' },
        chave(),
      ),
      201,
    );
  };

  const transfersCount = () => inTenant(owner, net.tenantId, (tx) => tx.stockTransfer.count());

  it('sugestão de compra (erro 7): saída líquida, histórico curto, o que vence antes do uso e o que outra unidade manda', async () => {
    await scenario();
    const res = await admin.get(`/purchase-suggestions?unitId=${mcz}&coverageDays=30`, {
      headers: { 'X-Unit-Id': mcz },
    });
    expectStatus(res, 200);
    const list = PurchaseSuggestionListSchema.parse(res.body);
    expect(list.financial).toBe(true);
    const s = list.items.find((i) => i.vaccineId === vaccineId)!;
    expect(s.outflow).toEqual({ d30: 15, d60: 20, d90: 20, d365: 20 });
    expect(s.usedLast90Days).toBe(20);
    expect(s.historyDays).toBe(39);
    expect(s.history).toBe('short');
    expect(s.dailyAverage).toBe(0.51);
    expect(s.lastYearSamePeriod).toBeNull();
    expect(s.available).toBe(50);
    // Parte do L-CURTO vence antes de ser usada no ritmo da unidade: não conta como disponível para a compra.
    expect(s.expiringBeforeUse).toBeGreaterThan(0);
    expect(s.expiringBeforeUse).toBeLessThanOrEqual(10);
    expect(s.usable).toBe(s.available - s.expiringBeforeUse);
    expect(s.demand).toBe(Math.max(Math.ceil(s.dailyAverage * 30 - 1e-9), s.scheduled + s.pendingDoses));
    expect(s.suggestedBeforeTransfers).toBe(
      Math.max(0, s.demand + s.minimum - s.usable - s.openOrders - s.incomingTransfers),
    );
    expect(s.suggestedBeforeTransfers).toBeGreaterThan(40);
    // A REC (mesmo CNPJ) tem 40 doses sem uso: entram como transferência possível e saem da compra.
    expect(s.transferable).toBe(40);
    expect(s.planning?.units.find((u) => u.unitId === rec)).toMatchObject({ physical: 40, free: 40, transferable: 40 });
    expect(s.planning?.units.find((u) => u.unitId === mcz)).toMatchObject({
      physical: 50,
      usable: s.usable,
      minimum: 80,
      coverageDays: Math.floor(s.usable / s.dailyAverage),
    });
    expect(s.suggestedDoses).toBe(s.suggestedBeforeTransfers - 40);
    expect(s.ruptureOn).not.toBeNull();
    expect(s.leadTime).toBeNull();
    expect(s.ruptureRisk).toBe(false);
    // O último recebimento da rede é o do Fornecedor 2, a R$ 16,00 a dose.
    expect(s.supplier).toEqual({ id: supplier2, name: 'Distribuidora Fictícia Dois Ltda' });
    expect(s.lastCostPerDose).toBe('16.0000');
    expect(s.estimatedCost).toBe((s.suggestedDoses * 16).toFixed(2));
    expect(s.products[0]!.suggestedPacks).toBe(Math.ceil(s.suggestedDoses / 10));
    // Só leitura: nenhuma transferência nem pedido criado.
    expect(await transfersCount()).toBe(0);
  });

  it('G · sugere somente o residual depois de preservar o mínimo da origem', async () => {
    await receive(rec, supplier2, CNPJ_2, 2001, '640.00', [{ lotNumber: 'L-REC', days: 300, doses: 40 }]);
    const minimo = async (unitId: string, minDoses: number) => {
      expectStatus(
        await admin.put(
          '/stock/minimums',
          { unitId, minimums: [{ vaccineId, minDoses }] },
          { headers: { 'X-Unit-Id': unitId } },
        ),
        200,
      );
    };
    const consulta = async () => {
      const res = await admin.get(`/purchase-suggestions?unitId=${mcz}&coverageDays=120`, {
        headers: { 'X-Unit-Id': mcz },
      });
      expectStatus(res, 200);
      return PurchaseSuggestionListSchema.parse(res.body).items.find((i) => i.vaccineId === vaccineId)!;
    };
    await minimo(mcz, 20);
    await minimo(rec, 12);
    expect(await consulta()).toMatchObject({ suggestedBeforeTransfers: 20, transferable: 20, suggestedDoses: 0 });
    await minimo(rec, 35);
    expect(await consulta()).toMatchObject({ suggestedBeforeTransfers: 20, transferable: 5, suggestedDoses: 15 });
    const detalhe = await admin.get(
      `/stock/transfer-suggestions?toUnitId=${mcz}&vaccineId=${vaccineId}&horizonDays=120`,
    );
    expectStatus(detalhe, 200);
    expect(StockTransferSuggestionListSchema.parse(detalhe.body).items).toMatchObject([
      { doses: 5, from: { unitId: rec, minimum: 35 } },
    ]);
    expect(await transfersCount()).toBe(0);
  });

  it('G · restringe prazo, último fornecedor, custo e unidades ao acesso do gerente', async () => {
    await scenario();
    const roles = await systemRoleIds(owner, net.tenantId);
    const manager = (
      await createUser(t, admin, { memberships: [{ roleId: roles.unit_manager, unitId: mcz }] }, { login: true })
    ).browser!;
    const res = await manager.get(`/purchase-suggestions?unitId=${mcz}`, { headers: { 'X-Unit-Id': mcz } });
    expectStatus(res, 200);
    const list = PurchaseSuggestionListSchema.parse(res.body);
    const item = list.items.find((i) => i.vaccineId === vaccineId)!;
    expect(item.planning?.units.map((u) => u.unitId)).toEqual([mcz]);
    expect(item.transferable).toBe(0);
    expect(item.supplier?.id).toBe(supplier1);
    expect(item.lastCostPerDose).toBe(list.financial ? '10.0000' : null);
    expect(JSON.stringify(res.body)).not.toContain(supplier2);
    if (list.financial) {
      const margins = await manager.get(`/stock/profitability?unitId=${mcz}&periodDays=30`, {
        headers: { 'X-Unit-Id': mcz },
      });
      expectStatus(margins, 200);
      expect(StockProfitabilitySchema.parse(margins.body).rows.find((r) => r.vaccineId === vaccineId)?.lastCost).toBe(
        '10.0000',
      );
    }
  });

  it('mínimo sugerido: a conta com o prazo informado, sem prazo, e nada muda no mínimo gravado', async () => {
    await scenario();
    const get = async (query: string) => {
      const res = await admin.get(`/stock/minimums/suggestions?unitId=${mcz}${query}`, {
        headers: { 'X-Unit-Id': mcz },
      });
      expectStatus(res, 200);
      return StockMinimumSuggestionListSchema.parse(res.body);
    };
    const sem = await get('');
    const semPrazo = sem.items.find((i) => i.vaccineId === vaccineId)!;
    expect(sem).toMatchObject({ serviceLevel: '95', z: 1.65, cycleDays: 30, capacityKnown: false, canApply: true });
    expect(semPrazo.state).toBe('lead_time_unknown');
    expect(semPrazo.suggested).toBeNull();
    expect(semPrazo.current).toEqual({ minimum: 80, ideal: null, maximum: null });

    const com = await get('&leadTimeDays=7&serviceLevel=99');
    const item = com.items.find((i) => i.vaccineId === vaccineId)!;
    expect(com.z).toBe(2.33);
    expect(item.state).toBe('ok');
    expect(item.inputs).toMatchObject({
      historyDays: 39,
      outflow: 20,
      leadTime: null,
      leadTimeUsed: 7,
      leadTimeSource: 'informed',
      scheduledNextCycle: 0,
    });
    expect(item.inputs.outflowDays).toBeGreaterThanOrEqual(19);
    expect(item.inputs.dailyMean).toBe(0.51);
    expect(item.inputs.shelfLifeDays).toBeGreaterThan(300);
    const sug = item.suggested!;
    expect(sug.safety).toBeGreaterThan(0);
    // Ponto de pedido = consumo no prazo + segurança; ideal e máximo somam o ciclo.
    expect(sug.minimum).toBe(Math.ceil((20 / 39) * 7 - 1e-9) + sug.safety);
    expect(sug.maximum).toBe(sug.minimum + Math.ceil((20 / 39) * 30 - 1e-9));
    expect(sug.ideal).toBeGreaterThanOrEqual(sug.minimum);
    expect(sug.ideal).toBeLessThanOrEqual(sug.maximum);
    expect(sug.cappedByShelfLife).toBe(false);

    // Sem uso, a vacina não ganha sugestão (sem número inventado).
    const minimos = StockMinimumListSchema.parse(
      (await admin.get(`/stock/minimums?unitId=${mcz}`, { headers: { 'X-Unit-Id': mcz } })).body,
    );
    expect(minimos.items.find((m) => m.vaccineId === vaccineId)?.minDoses).toBe(80);

    expectProblem(
      await admin.get(`/stock/minimums/suggestions?unitId=${mcz}&cycleDays=200`, { headers: { 'X-Unit-Id': mcz } }),
      400,
      'validation_failed',
    );
  });

  it('sugestão de transferência: a sobra da REC cobre a falta da MCZ pelo FEFO, sem solicitar nada', async () => {
    await scenario();
    const res = await admin.get('/stock/transfer-suggestions?horizonDays=30');
    expectStatus(res, 200);
    const list = StockTransferSuggestionListSchema.parse(res.body);
    expect(list).toMatchObject({ horizonDays: 30, crossEntityEnabled: false, financial: true });
    const item = list.items.find((i) => i.vaccineId === vaccineId)!;
    expect(item.from).toMatchObject({ unitId: rec, usable: 40, demand: 0, minimum: 0, surplus: 40 });
    expect(item.to).toMatchObject({ unitId: mcz, minimum: 80 });
    expect(item.to.shortage).toBeGreaterThan(40);
    expect(item.doses).toBe(40);
    expect(item.lots).toEqual([expect.objectContaining({ lotNumber: 'L-REC', doses: 40, atRiskAtOrigin: 0 })]);
    expect(item.reasons.length).toBeGreaterThan(0);
    expect(item.crossEntity).toBe(false);
    expect(item.avoidedPurchase).toBe('640.00');
    expect(item).toMatchObject({ canRequest: true, canDispatch: true });
    // Filtro pelo destino.
    const soRec = StockTransferSuggestionListSchema.parse(
      (await admin.get(`/stock/transfer-suggestions?toUnitId=${rec}`)).body,
    );
    expect(soRec.items).toEqual([]);
    expect(await transfersCount()).toBe(0);

    // Quem só lê o estoque não vê o valor evitado.
    const roles = await systemRoleIds(owner, net.tenantId);
    const apl = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: mcz }] }, { login: true })
    ).browser!;
    const semCusto = StockTransferSuggestionListSchema.parse(
      (await apl.get('/stock/transfer-suggestions', { headers: { 'X-Unit-Id': mcz } })).body,
    );
    expect(semCusto.financial).toBe(false);
    expect(semCusto.items.every((i) => i.avoidedPurchase === null)).toBe(true);
  });

  it('comparativo de fornecedores: custo, validade na chegada e o melhor em cada critério', async () => {
    await scenario();
    const res = await admin.get(`/stock/supplier-comparison?vaccineId=${vaccineId}&months=6`);
    expectStatus(res, 200);
    const cmp = StockSupplierComparisonSchema.parse(res.body);
    const v = cmp.vaccines.find((x) => x.vaccineId === vaccineId)!;
    const [um, dois] = [supplier1, supplier2].map((id) => v.suppliers.find((s) => s.supplierId === id)!);
    expect(um).toMatchObject({
      receipts: 1,
      doses: 70,
      bonusDoses: 0,
      lastCost: '10.0000',
      averageCost: '10.0000',
      minCost: '10.0000',
      maxCost: '10.0000',
      freightPct: 0,
      leadTime: null,
      refusals: 0,
      returns: 0,
    });
    expect(dois).toMatchObject({ receipts: 1, doses: 40, averageCost: '16.0000', shelfLifeDays: 300 });
    // (10 × 12 + 60 × 400) / 70 = 344,6 → 345 dias de validade na chegada.
    expect(um!.shelfLifeDays).toBe(345);
    expect(um!.bestIn).toEqual(expect.arrayContaining(['last_cost', 'average_cost', 'shelf_life', 'issues']));
    expect(dois!.bestIn).not.toContain('average_cost');
    expect(um!.monthly).toHaveLength(1);

    const roles = await systemRoleIds(owner, net.tenantId);
    const apl = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: mcz }] }, { login: true })
    ).browser!;
    expectProblem(
      await apl.get('/stock/supplier-comparison', { headers: { 'X-Unit-Id': mcz } }),
      403,
      'access.forbidden',
    );
  });

  it('parâmetros do CNPJ, rentabilidade e curva ABC: margens do estoque, sem alterar preço', async () => {
    await scenario();
    const entity = await cnpjOf(mcz);
    let res = await admin.get('/stock/margin-settings');
    expectStatus(res, 200);
    const antes = StockMarginSettingsListSchema.parse(res.body);
    expect(antes.canManage).toBe(true);
    expect(antes.items.find((i) => i.legalEntityId === entity.id)?.settings).toBeNull();

    const corpo = { taxPct: '10', commissionPct: '5', targetMarginPct: '40', minimumMarginPct: '30' };
    res = await admin.put(`/stock/margin-settings/${entity.id}`, corpo);
    expectStatus(res, 200);
    expect(StockMarginSettingsSchema.parse(res.body).settings).toMatchObject({
      taxPct: '10.00',
      commissionPct: '5.00',
      otherVariablePct: '0.00',
      targetMarginPct: '40.00',
      minimumMarginPct: '30.00',
      version: 1,
    });
    expectProblem(await admin.put(`/stock/margin-settings/${entity.id}`, corpo), 409, 'resource.version_conflict');
    expectProblem(
      await admin.put(`/stock/margin-settings/${entity.id}`, { ...corpo, minimumMarginPct: '50' }),
      400,
      'validation_failed',
    );
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'stock.margin_settings_changed' }, select: { changes: true } }),
    );
    expect(eventos).toHaveLength(1);
    // O gerente da unidade não muda os parâmetros (gestão de preços é de rede).
    const roles = await systemRoleIds(owner, net.tenantId);
    const gerente = (
      await createUser(t, admin, { memberships: [{ roleId: roles.unit_manager, unitId: mcz }] }, { login: true })
    ).browser!;
    expectProblem(
      await gerente.put(
        `/stock/margin-settings/${entity.id}`,
        { ...corpo, version: 1 },
        { headers: { 'X-Unit-Id': mcz } },
      ),
      403,
      'access.forbidden',
    );

    res = await admin.get(`/stock/profitability?unitId=${mcz}&periodDays=30`);
    expectStatus(res, 200);
    const p = StockProfitabilitySchema.parse(res.body);
    expect(p.consolidated).toBe(false);
    const row = p.rows.find((r) => r.vaccineId === vaccineId)!;
    expect(row).toMatchObject({
      price: '25.00',
      // (ADR-0053) A média do CNPJ, que tem as duas unidades: (70 × 10,00 + 40 × 16,00) ÷ 110.
      averageCost: '12.1818',
      lastCost: '16.0000',
      usableDoses: 50,
      capital: '609.09',
      stockSaleValue: '1250.00',
      grossMarginPct: 51.3,
      markupPct: 105.2,
      // 25 − 12,18 − 15 % de 25 = 9,07 → 36,3 %; com o último custo (16): 5,25 → 21 % (abaixo da mínima de 30 %).
      contributionMarginPct: 36.3,
      lastCostContributionPct: 21,
      // 12,1818 ÷ (1 − 15 % − 40 %) = 27,08.
      targetPrice: '27.08',
      status: 'below_target',
    });
    expect(row.alerts).toEqual(['last_cost_drops_margin']);
    expect(row.realized).toMatchObject({ doses: 0, revenue: '0.00', grossMarginPct: null });
    expect(p.summary.revenue).toBe('0.00');

    // Consolidado: há CNPJ sem parâmetros (a margem de contribuição fica vazia e a nota diz qual).
    const todas = StockProfitabilitySchema.parse((await admin.get('/stock/profitability')).body);
    expect(todas.consolidated).toBe(true);
    expect(todas.notes.some((n) => n.includes('Sem tributos'))).toBe(true);

    // Curva ABC pelo capital parado (90 doses pela média do CNPJ).
    const abc = StockAbcSchema.parse((await admin.get('/stock/abc?criterion=capital')).body);
    expect(abc).toMatchObject({ criterion: 'capital', money: true, total: '1096.36' });
    expect(abc.rows).toEqual([expect.objectContaining({ vaccineId, abcClass: 'A', share: 100, rank: 1 })]);
    // Pela margem de contribuição, todos os CNPJs precisam dos parâmetros.
    expectProblem(await admin.get('/stock/abc?criterion=contribution'), 400, 'validation_failed');
    const qtd = StockAbcSchema.parse((await admin.get(`/stock/abc?unitId=${mcz}&criterion=quantity`)).body);
    expect(qtd).toMatchObject({ money: false, total: '0', rows: [] });

    // Quem só lê o estoque: curva por doses aplicadas sim; por dinheiro, não.
    const apl = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId: mcz }] }, { login: true })
    ).browser!;
    expectStatus(await apl.get(`/stock/abc?unitId=${mcz}&criterion=applied`, { headers: { 'X-Unit-Id': mcz } }), 200);
    expectProblem(
      await apl.get(`/stock/abc?unitId=${mcz}&criterion=capital`, { headers: { 'X-Unit-Id': mcz } }),
      403,
      'access.forbidden',
    );

    // Nada mudou no preço de venda.
    const precos = await inTenant(owner, net.tenantId, (tx) => tx.salePrice.count());
    expect(precos).toBe(1);
  });
});
