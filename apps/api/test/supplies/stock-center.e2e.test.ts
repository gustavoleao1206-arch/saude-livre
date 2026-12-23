import {
  DashboardManagementSchema,
  nfeAccessKeyCheckDigit,
  ReportTableSchema,
  StockAlertListSchema,
  StockBalancePageSchema,
  StockMovementPageSchema,
  StockSummaryListSchema,
  StockCenterLotListSchema,
  StockCenterSchema,
  StockMinimumListSchema,
  StockReceiptSchema,
  StockRequestSchema,
  type StockCenter,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { postStock } from '../support/stock.js';

const DAY = 86_400_000;
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const SUPPLIER_CNPJ = '11444777000161';
const nfeKey = (number: number) => {
  const first43 = `272611${SUPPLIER_CNPJ}55001${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

/**
 * ADR-0045, etapa 1: a central do estoque. Cenário sintético numa unidade (MCZ-01):
 * - recebimento de 30 doses a R$ 10,00 a dose: L-CURTO (20 doses, vence em ~20 dias) e L-LONGO (10 doses, ~200 dias);
 * - 6 doses aplicadas (consumo) e 1 perda no L-CURTO; 2 doses reservadas e 3 em quarentena no L-LONGO;
 * - preço de venda da rede R$ 25,00; mínimo 20, ideal 30, máximo 60.
 */
describe('ADR-0045: central do estoque (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unitId: string;
  let otherUnitId: string;
  let supplierId: string;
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
    unitId = net.manager.unitIds[0]!;
    otherUnitId = net.manager.unitIds[1]!;
    supplierId = (
      (await admin.post('/suppliers', { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia Ltda' }, chave()))
        .body as { id: string }
    ).id;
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
            tradeName: 'Hepatite B 10 doses',
            anvisaRegistration: '1234567890123',
            dosesPerVial: 10,
            vialsPerPack: 1,
            openVialHours: 6,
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
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { cnpj: true } }))
        .cnpj;
    });

  const receive = async (
    target: string,
    number: number,
    vials: number,
    product: string,
    lots: { lotNumber: string; days: number; doses: number }[],
  ) => {
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId: target,
        supplierId,
        invoice: {
          accessKey: nfeKey(number),
          number,
          series: 1,
          issuedOn: isoDay(start, -1),
          issuerCnpj: SUPPLIER_CNPJ,
          recipientCnpj: await cnpjOf(target),
          total: product,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Urgência sintética',
        items: [
          {
            productId,
            commercialUnit: 'vial',
            quantity: vials,
            costs: { product },
            confirmShortExpiry: true,
            lots: lots.map((l) => ({ lotNumber: l.lotNumber, expiresOn: isoDay(start, l.days), doses: l.doses })),
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
    return StockReceiptSchema.parse(res.body);
  };

  const lotIdOf = async (target: string, lotNumber: string) => {
    const page = StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${target}`)).body);
    return page.items.find((b) => b.lot.lotNumber === lotNumber)!.lot.id;
  };

  /** Monta o cenário da unidade MCZ-01 (ver o cabeçalho). */
  const scenario = async () => {
    await receive(unitId, 1001, 3, '300.00', [
      { lotNumber: 'L-CURTO', days: 20, doses: 20 },
      { lotNumber: 'L-LONGO', days: 200, doses: 10 },
    ]);
    const curto = await lotIdOf(unitId, 'L-CURTO');
    const longo = await lotIdOf(unitId, 'L-LONGO');
    await inTenant(owner, net.tenantId, async (tx) => {
      await postStock(tx, { unitId, lotId: curto, kind: 'consume', onHand: -6 });
      await postStock(tx, { unitId, lotId: longo, kind: 'reserve', reserved: 2 });
    });
    expectStatus(await admin.post('/stock/losses', { unitId, lotId: curto, doses: 1, reason: 'broken' }, chave()), 201);
    expectStatus(
      await admin.post(
        '/stock/blocks',
        { unitId, lotId: longo, doses: 3, origin: 'manual', reason: 'Embalagem a conferir' },
        chave(),
      ),
      201,
    );
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: vaccineId, unitId: null, price: '25.00' },
        chave(),
      ),
      201,
    );
    expectStatus(
      await admin.put('/stock/minimums', {
        unitId,
        minimums: [{ vaccineId, minDoses: 20, idealDoses: 30, maxDoses: 60 }],
      }),
      200,
    );
    return { curto, longo };
  };

  const center = async (nav: TestBrowser, query: string) => {
    const res = await nav.get(`/stock/center${query}`);
    expectStatus(res, 200);
    return StockCenterSchema.parse(res.body);
  };
  const lots = async (nav: TestBrowser, query: string) => {
    const res = await nav.get(`/stock/center/lots${query}`);
    expectStatus(res, 200);
    return StockCenterLotListSchema.parse(res.body);
  };
  const quantities = (c: StockCenter) => c.kpis.quantity;

  it('preço abaixo do custo: o lucro previsto vem negativo e a central continua respondendo', async () => {
    await scenario();
    t.clock.advance(60_000);
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'vaccine', itemId: vaccineId, unitId, price: '8.00' }, chave()),
      201,
    );
    const c = await center(admin, `?unitId=${unitId}&periodDays=30`);
    // 20 doses usáveis: 20 × 8,00 de venda menos 20 × 10,00 de custo.
    expect(c.kpis.money).toMatchObject({ saleValue: '160.00', grossProfit: '-40.00', weightedMarginPct: -25 });
  });

  it('uma unidade: cada dose numa só situação, nível, cobertura, ruptura, custos, margem e validade', async () => {
    await scenario();
    const c = await center(admin, `?unitId=${unitId}&periodDays=30`);

    expect(c.scope).toMatchObject({ consolidated: false, periodDays: 30, financial: true });
    expect(c.scope.units.map((u) => u.id)).toEqual([unitId]);
    expect(c.scope.from).toBe(addDays(c.scope.to, -30));
    // 23 físicas = 18 disponíveis + 2 reservadas + 3 em quarentena (nenhuma contada duas vezes).
    expect(quantities(c)).toMatchObject({
      physical: 23,
      available: 18,
      reserved: 2,
      quarantine: 3,
      inTransit: 0,
      expired: 0,
      expiringSoon: 13,
      out: 0,
      critical: 0,
      low: 1,
      excess: 0,
    });
    const q = quantities(c);
    expect(q.available + q.reserved + q.quarantine + q.expired).toBe(q.physical);

    expect(c.rows).toHaveLength(1);
    const row = c.rows[0]!;
    expect(row).toMatchObject({
      unitId,
      vaccineId,
      vaccineName: 'Hepatite B',
      manufacturers: ['Fabricante Fictício'],
      suppliers: [{ id: supplierId, name: 'Distribuidora Fictícia Ltda' }],
      physical: 23,
      available: 18,
      reserved: 2,
      quarantine: 3,
      expired: 0,
      minimum: 20,
      ideal: 30,
      maximum: 60,
      outflowDoses: 6,
      monthlyOutflow: 6,
      // 18 disponíveis ÷ (6 doses ÷ 30 dias) = 90 dias.
      coverageDays: 90,
      ruptureOn: addDays(c.scope.to, 90),
      level: 'low',
      flags: ['expiring', 'quarantine'],
      money: {
        averageCost: '10.0000',
        lastCost: '10.0000',
        salePrice: '25.00',
        grossMarginPct: 60,
        costValue: '230.00',
        saleValue: '500.00',
        unknownCostDoses: 0,
      },
    });
    expect(row.nextExpiry).toMatchObject({ lotNumber: 'L-CURTO', doses: 13 });
    expect(row.lastOutflowAt).not.toBeNull();
    expect(row.lastEntryAt).not.toBeNull();

    expect(c.kpis.money).toEqual({
      costValue: '230.00',
      // Venda só das doses usáveis (disponíveis + reservadas): 20 × 25,00.
      saleValue: '500.00',
      // Quarentena (3 × 10,00); a vacina teve saída, então o usável não conta como parado.
      immobilizedValue: '30.00',
      grossProfit: '300.00',
      weightedMarginPct: 60,
      contributionMarginPct: null,
      reservedValue: '20.00',
      expiringValue: '130.00',
      quarantineValue: '30.00',
      expiredValue: '0.00',
      lossValue: '10.00',
      unknownCostDoses: 0,
      unpricedDoses: 0,
    });
    expect(c.kpis.management).toMatchObject({
      // 6 aplicadas ÷ estoque médio (0 no início, 23 hoje) = 0,52.
      turnover: 0.5,
      coverageDays: 90,
      ruptureSoon: 0,
      topOutflow: [{ vaccineId, vaccineName: 'Hepatite B', doses: 6 }],
      noMovement: 0,
      pendingPurchaseOrders: 0,
      pendingPurchaseDoses: 0,
      pendingTransfers: 0,
      lossDoses: 1,
      // 1 perda ÷ (6 aplicadas + 1 perda).
      lossIndexPct: 14.3,
    });

    const band = (name: string) => c.expiryBands.find((b) => b.band === name)!;
    expect(c.expiryBands.map((b) => b.band)).toEqual([
      'expired',
      'd0_7',
      'd8_15',
      'd16_30',
      'd31_60',
      'd61_90',
      'd91_180',
      'd181_plus',
    ]);
    expect(band('d16_30')).toEqual({ band: 'd16_30', doses: 13, lots: 1, costValue: '130.00', saleValue: '325.00' });
    expect(band('d181_plus')).toEqual({
      band: 'd181_plus',
      doses: 10,
      lots: 1,
      costValue: '100.00',
      saleValue: '175.00',
    });
    expect(c.expiryBands.reduce((s, b) => s + b.doses, 0)).toBe(23);

    expect(c.units).toEqual([
      expect.objectContaining({
        unitId,
        physical: 23,
        available: 18,
        outflowDoses: 6,
        lossDoses: 1,
        turnover: 0.5,
        needsRestock: 1,
        costValue: '230.00',
        saleValue: '500.00',
      }),
    ]);
    expect(c.vaccines).toEqual([]);
  });

  it('cenário F · faixas, lotes bloqueados, validade desconhecida, resolução e histórico', async () => {
    const manager = new TestBrowser(t);
    await signIn(manager, t.clock, { email: net.manager.email, password: net.manager.password });
    const opening = await admin.post(
      '/stock/openings',
      {
        unitId,
        reason: 'Implantação sem validade documentada',
        lines: [],
        pendingLines: [{ vaccineId, sourceDescription: 'Registro de origem sem lote', doses: 3 }],
      },
      chave(),
    );
    expectStatus(opening, 201);
    const id = StockRequestSchema.parse(opening.body).id;
    expectStatus(await manager.post(`/stock/requests/${id}/approve`, { reason: null }), 200);
    const query = `?unitId=${unitId}`;
    const initial = await center(admin, query + '&detail=workspace');
    expect(initial.workspace?.pending).toMatchObject([{ daysToExpiry: null, expiresOn: null, doses: 3 }]);
    expect(initial.expiryBands.reduce((n, b) => n + b.doses, 0)).toBe(0);

    const limits = {
      expired: [],
      d0_7: [0, 1, 7],
      d8_15: [8, 15],
      d16_30: [16, 30],
      d31_60: [31, 60],
      d61_90: [61, 90],
      d91_180: [91, 180],
      d181_plus: [181],
    };
    const days = Object.values(limits).flat();
    // Validade é uma data civil da unidade. A rotina de semente recebe deslocamentos a partir do dia UTC.
    const adjust = (Date.parse(initial.scope.to) - Date.parse(isoDay(start, 0))) / DAY;
    await receive(
      unitId,
      3101,
      days.length,
      '140.00',
      days.map((n) => ({
        lotNumber: `F-${String(n)}`,
        days: adjust + n,
        doses: 10,
      })),
    );
    const today = await lotIdOf(unitId, 'F-0');
    const tomorrow = await lotIdOf(unitId, 'F-1');
    const summary = async () =>
      StockSummaryListSchema.parse((await admin.get('/stock/summary' + query)).body).items.find(
        (i) => i.vaccineId === vaccineId,
      )!;
    expect((await summary()).nextFefoLot?.id).toBe(today);
    expectStatus(
      await admin.post(
        '/stock/blocks',
        { unitId, lotId: today, doses: 10, origin: 'manual', reason: 'Conferência sintética' },
        chave(),
      ),
      201,
    );
    expect((await summary()).nextFefoLot?.id).toBe(tomorrow);
    const c = await center(admin, query + '&detail=workspace');
    expect(c.kpis.quantity).toMatchObject({ physical: 143, available: 130, quarantine: 10, pendingRegistration: 3 });
    expect(c.workspace?.pending).toMatchObject([{ daysToExpiry: null, expiresOn: null, doses: 3 }]);
    expect(c.expiryBands.reduce((n, b) => n + b.doses, 0)).toBe(140);
    const ids = new Set<string>();
    for (const [band, expected] of Object.entries(limits)) {
      const filtered = await lots(admin, query + `&band=${band}`);
      expect(filtered.items.map((l) => l.daysToExpiry)).toEqual(expected);
      expect(c.expiryBands.find((b) => b.band === band)).toMatchObject({
        lots: expected.length,
        doses: 10 * expected.length,
      });
      for (const l of filtered.items) ids.add(l.lot.id);
    }
    expect(ids.size).toBe(days.length);
    const alerts = async () =>
      StockAlertListSchema.parse((await admin.get('/stock/alerts' + query)).body).items.filter(
        (a) => a.kind === 'lot_expiring',
      );
    const first = await alerts();
    expect(first).toHaveLength(days.filter((n) => n <= 90).length);
    expect(new Set(first.map((a) => a.key)).size).toBe(first.length);
    expect((await alerts()).map((a) => a.key).sort()).toEqual(first.map((a) => a.key).sort());
    expect(first.find((a) => a.entityId === today)).toMatchObject({ priority: 'high', dueOn: initial.scope.to });
    expect(first.filter((a) => a.priority === 'high')).toHaveLength(days.filter((n) => n <= 30).length);
    // O bloqueio de hoje não apaga o risco de vencimento. A perda autorizada de amanhã zera apenas o seu lote.
    expectStatus(
      await admin.post('/stock/losses', { unitId, lotId: tomorrow, doses: 10, reason: 'broken' }, chave()),
      201,
    );
    const after = await alerts();
    expect(after).toHaveLength(first.length - 1);
    expect(after.some((a) => a.entityId === tomorrow)).toBe(false);
    expect(after.some((a) => a.entityId === today)).toBe(true);
    expect((await summary()).nextFefoLot?.lotNumber).toBe('F-7');
    const history = StockMovementPageSchema.parse((await admin.get(`/stock/movements${query}&lotId=${tomorrow}`)).body);
    expect(history.items.map((m) => m.onHandDelta)).toEqual([-10, 10]);
    expect(history.items.every((m) => m.unitId === unitId && m.lot.id === tomorrow)).toBe(true);
  });

  it('lotes: risco de vencer pelo FEFO, origem pela nota, razão do lote e filtros', async () => {
    const { curto, longo } = await scenario();
    const list = await lots(admin, `?unitId=${unitId}&periodDays=30`);
    expect(list.financial).toBe(true);
    expect(list.items.map((l) => l.lot.id)).toEqual([curto, longo]);
    const [a, b] = list.items;
    expect(a!.band).toBe('d16_30');
    expect(a).toMatchObject({
      physical: 13,
      available: 13,
      reserved: 0,
      quarantine: 0,
      blockOrigins: [],
      origin: {
        kind: 'receipt',
        supplierId,
        supplierName: 'Distribuidora Fictícia Ltda',
        invoiceNumber: '1001',
        accessKey: nfeKey(1001),
      },
      ledger: { received: 20, applied: 6, transferredOut: 0, transferredIn: 0, lost: 1, adjusted: 0, returned: 0 },
      monthlyOutflow: 6,
      // A 0,2 dose por dia, só 4 das 13 saem até vencer: 9 em risco.
      riskDoses: 9,
      money: { unitCost: '10.0000', costValue: '130.00', saleValue: '325.00', riskValue: '90.00' },
    });
    expect(a!.origin.receivedBy).toBeTruthy();
    expect(a!.origin.receivedBy).not.toBe('Usuário');
    expect(b).toMatchObject({
      band: 'd181_plus',
      physical: 10,
      available: 5,
      reserved: 2,
      quarantine: 3,
      blockOrigins: ['manual'],
      ledger: { received: 10, applied: 0, lost: 0 },
      riskDoses: 0,
      money: { unitCost: '10.0000', costValue: '100.00', saleValue: '175.00', riskValue: '0.00' },
    });

    const longOnly = await lots(admin, `?unitId=${unitId}&band=d181_plus`);
    expect(longOnly.items.map((l) => l.lot.id)).toEqual([longo]);
    const byVaccine = await lots(admin, `?unitId=${unitId}&vaccineId=${vaccineId}`);
    expect(byVaccine.items).toHaveLength(2);
    expectProblem(await admin.get(`/stock/center/lots?unitId=${unitId}&band=d999`), 400, 'validation_failed');
    expectProblem(await admin.get(`/stock/center?unitId=${unitId}&periodDays=7`), 400, 'validation_failed');
  });

  it('várias unidades: linhas por unidade e consolidado por vacina; preços diferentes não viram um preço só', async () => {
    await scenario();
    t.clock.advance(60_000);
    await receive(otherUnitId, 2002, 1, '120.00', [{ lotNumber: 'R-1', days: 100, doses: 10 }]);
    expectStatus(
      await admin.post(
        '/sale-prices',
        { itemKind: 'vaccine', itemId: vaccineId, unitId: otherUnitId, price: '40.00' },
        chave(),
      ),
      201,
    );

    const c = await center(admin, '?periodDays=30');
    expect(c.scope.consolidated).toBe(true);
    expect(c.scope.units).toHaveLength(net.units.length);
    expect(c.units).toHaveLength(net.units.length);
    expect(c.rows.map((r) => r.unitId).sort()).toEqual([unitId, otherUnitId].sort());
    const other = c.rows.find((r) => r.unitId === otherUnitId)!;
    expect(other).toMatchObject({
      physical: 10,
      available: 10,
      minimum: null,
      outflowDoses: 0,
      coverageDays: null,
      ruptureOn: null,
      level: 'healthy',
      flags: ['no_movement'],
      // (ADR-0053) As duas unidades são do mesmo CNPJ: a média é uma só, (230,00 + 120,00) ÷ 33 doses.
      money: { averageCost: '10.6061', lastCost: '12.0000', salePrice: '40.00', grossMarginPct: 73.5 },
    });
    // O último custo é o do recebimento mais recente da vacina na rede.
    expect(c.rows.find((r) => r.unitId === unitId)!.money!.lastCost).toBe('12.0000');

    expect(c.vaccines).toHaveLength(1);
    expect(c.vaccines[0]).toMatchObject({
      unitId: null,
      unitName: 'Todas as unidades',
      physical: 33,
      available: 28,
      reserved: 2,
      quarantine: 3,
      minimum: 20,
      outflowDoses: 6,
      money: {
        // (230,00 + 120,00) ÷ 33 doses.
        averageCost: '10.6061',
        salePrice: null,
        grossMarginPct: null,
        costValue: '350.00',
        saleValue: '900.00',
      },
    });
    expect(c.kpis.money).toMatchObject({
      costValue: '350.00',
      saleValue: '900.00',
      // 3 doses em quarentena (31,82) + 10 paradas na unidade sem saída (106,06), pela média de 10,6061.
      immobilizedValue: '137.88',
      // (500 − 212,12) + (400 − 106,06) = 581,82 sobre 900.
      grossProfit: '581.82',
      weightedMarginPct: 64.6,
    });
    expect(c.kpis.management.noMovement).toBe(1);

    const all = await lots(admin, '?periodDays=30');
    expect(all.items).toHaveLength(3);
    expect(all.items.find((l) => l.lot.lotNumber === 'R-1')).toMatchObject({
      unitId: otherUnitId,
      band: 'd91_180',
      origin: { kind: 'receipt', invoiceNumber: '2002' },
      money: { unitCost: '10.6061', costValue: '106.06', saleValue: '400.00', unknownCostDoses: 0 },
    });
  });

  it('sem stock.costs.read os valores somem e as quantidades ficam; sem stock.read, nada', async () => {
    await scenario();
    const roles = await systemRoleIds(owner, net.tenantId);
    const vaccinator = (
      await createUser(t, admin, { memberships: [{ roleId: roles.vaccinator, unitId }] }, { login: true })
    ).browser!;
    const full = await center(admin, `?unitId=${unitId}`);
    const c = await center(vaccinator, `?unitId=${unitId}`);
    expect(c.scope.financial).toBe(false);
    expect(c.kpis.money).toBeNull();
    expect(c.kpis.quantity).toEqual(full.kpis.quantity);
    expect(c.rows[0]!.money).toBeNull();
    expect(c.rows[0]!.physical).toBe(23);
    expect(c.expiryBands.every((b) => b.costValue === null && b.saleValue === null)).toBe(true);
    expect(c.units.every((u) => u.costValue === null && u.saleValue === null)).toBe(true);
    expect(JSON.stringify(c)).not.toContain('10.0000');
    // Sem unidade: só as unidades em que ele lê o estoque.
    const mine = await center(vaccinator, '');
    expect(mine.scope.units.map((u) => u.id)).toEqual([unitId]);
    expect(mine.scope.consolidated).toBe(false);
    const vLots = await lots(vaccinator, `?unitId=${unitId}`);
    expect(vLots.financial).toBe(false);
    expect(vLots.items.every((l) => l.money === null)).toBe(true);
    expect(vLots.items[0]!.riskDoses).toBeGreaterThan(0);
    // Unidade em que não lê o estoque: recusada pela unidade.
    expect(
      expectProblem(await vaccinator.get(`/stock/center?unitId=${otherUnitId}`), 400, 'validation_failed').errors?.[0]
        ?.path,
    ).toBe('unitId');

    // O Gerente das duas unidades vê o consolidado delas, com valores.
    const manager = new TestBrowser(t);
    await signIn(manager, t.clock, { email: net.manager.email, password: net.manager.password });
    const m = await center(manager, '');
    expect(m.scope.units.map((u) => u.id).sort()).toEqual([unitId, otherUnitId].sort());
    expect(m.scope.financial).toBe(true);

    const reception = (
      await createUser(t, admin, { memberships: [{ roleId: roles.reception, unitId }] }, { login: true })
    ).browser!;
    expectProblem(await reception.get(`/stock/center?unitId=${unitId}`), 403, 'access.forbidden');
    expectProblem(await reception.get('/stock/center/lots'), 403, 'access.forbidden');
  });

  it('mínimo, ideal e máximo: a ordem é conferida no contrato e no banco', async () => {
    const put = (item: Record<string, unknown>) =>
      admin.put('/stock/minimums', { unitId, minimums: [{ vaccineId, minDoses: 20, ...item }] });
    expect(expectProblem(await put({ idealDoses: 10 }), 400, 'validation_failed').errors?.[0]?.path).toBe(
      'minimums.0.idealDoses',
    );
    expect(expectProblem(await put({ idealDoses: 30, maxDoses: 25 }), 400, 'validation_failed').errors?.[0]?.path).toBe(
      'minimums.0.maxDoses',
    );
    expectStatus(await put({ idealDoses: 30, maxDoses: 60 }), 200);
    const list = StockMinimumListSchema.parse((await admin.get(`/stock/minimums?unitId=${unitId}`)).body);
    expect(list.items.find((m) => m.vaccineId === vaccineId)).toMatchObject({
      minDoses: 20,
      idealDoses: 30,
      maxDoses: 60,
    });
    // Sem ideal e máximo continua valendo (campos opcionais).
    expectStatus(await put({}), 200);
    const cleared = StockMinimumListSchema.parse((await admin.get(`/stock/minimums?unitId=${unitId}`)).body);
    expect(cleared.items.find((m) => m.vaccineId === vaccineId)).toMatchObject({ idealDoses: null, maxDoses: null });
    // O banco recusa a ordem errada mesmo fora da API.
    await expect(
      inTenant(
        owner,
        net.tenantId,
        (tx) => tx.$executeRaw`UPDATE stock_minimums SET ideal_doses = 5 WHERE unit_id = ${unitId}::uuid`,
      ),
    ).rejects.toThrow(/stock_minimums_ideal_check/);
    await expect(
      inTenant(
        owner,
        net.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE stock_minimums SET ideal_doses = 30, max_doses = 25 WHERE unit_id = ${unitId}::uuid`,
      ),
    ).rejects.toThrow(/stock_minimums_max_check/);
  });

  it('(erro 4, ADR-0053) o custo é um só na central, nos relatórios e no painel: a média do CNPJ, sem o estornado', async () => {
    const manager = new TestBrowser(t);
    await signIn(manager, t.clock, { email: net.manager.email, password: net.manager.password });
    // Saldo inicial com custo na outra unidade (antes de qualquer outro movimento dela).
    const opening = StockRequestSchema.parse(
      (
        await admin.post(
          '/stock/openings',
          {
            unitId: otherUnitId,
            reason: 'Implantação do estoque',
            lines: [
              { productId, lotNumber: 'IMP-1', expiresOn: isoDay(start, 40), doses: 10, unitCostPerDose: '8.00' },
            ],
          },
          chave(),
        )
      ).body,
    );
    expectStatus(await manager.post(`/stock/requests/${opening.id}/approve`, { reason: null }), 200);
    // Dois recebimentos do mesmo lote (R$ 10,00 e R$ 20,00 a dose); o segundo é estornado.
    await receive(unitId, 1101, 1, '100.00', [{ lotNumber: 'REV-1', days: 40, doses: 10 }]);
    const second = await receive(unitId, 1102, 1, '200.00', [{ lotNumber: 'REV-1', days: 40, doses: 10 }]);
    const reversal = await admin.post(
      `/stock/receipts/${second.id}/reversal`,
      { reason: 'Nota lançada em dobro' },
      chave(),
    );
    expectStatus(reversal, 201);
    const reversalId = StockRequestSchema.parse(reversal.body).id;
    expectStatus(await manager.post(`/stock/requests/${reversalId}/approve`, { reason: null }), 200);
    const rev = await lotIdOf(unitId, 'REV-1');
    const imp = await lotIdOf(otherUnitId, 'IMP-1');

    // Central.
    const lotOf = async (unit: string, lotId: string) =>
      (await lots(admin, `?unitId=${unit}`)).items.find((l) => l.lot.id === lotId)!;
    expect(await lotOf(unitId, rev)).toMatchObject({
      physical: 10,
      // O mesmo CNPJ nas duas unidades: (10 × 8,00 + 10 × 10,00) ÷ 20; o recebimento estornado saiu inteiro da conta.
      money: { unitCost: '9.0000', costValue: '90.00' },
    });
    expect(await lotOf(otherUnitId, imp)).toMatchObject({
      physical: 10,
      origin: { kind: 'opening' },
      money: { unitCost: '9.0000', costValue: '90.00' },
    });
    // Relatório de validade, por lote.
    const report = await admin.get(`/reports/expiry?unitIds=${unitId},${otherUnitId}&groupBy=lot`, {
      headers: { 'X-Unit-Id': unitId },
    });
    expectStatus(report, 200);
    const rows = ReportTableSchema.parse(report.body).rows;
    expect(rows.find((r) => r.key === `${unitId}:${rev}`)?.values).toMatchObject({ onHand: 10, cost: '90.00' });
    expect(rows.find((r) => r.key === `${otherUnitId}:${imp}`)?.values).toMatchObject({ onHand: 10, cost: '90.00' });
    // Painel gerencial: o valor das doses que vencem em 60 dias.
    const period = `from=${isoDay(start, -30)}&to=${isoDay(start, 0)}&groupBy=month&compare=last_year`;
    for (const unit of [unitId, otherUnitId]) {
      const res = await admin.get(`/dashboard/management?unitId=${unit}&${period}`);
      expectStatus(res, 200);
      expect(DashboardManagementSchema.parse(res.body).stock.expiring60).toEqual({ doses: 10, cost: '90.00' });
    }
  });
});
