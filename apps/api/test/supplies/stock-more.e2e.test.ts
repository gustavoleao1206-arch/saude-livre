import {
  nfeAccessKeyCheckDigit,
  ColdEquipmentListSchema,
  ColdEquipmentSchema,
  StockAlertListSchema,
  StockBalancePageSchema,
  StockInventorySchema,
  StockMinimumListSchema,
  TemperatureReadingSchema,
  StockReceiptSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields, signInAdmin } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { StockReconciliationService } from '../../src/modules/stock/stock-reconciliation.service.js';
import { chave } from '../support/patients.js';

const DAY = 86_400_000;
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);
const SUPPLIER_CNPJ = '11444777000161';
/** Chave de NF-e válida do fornecedor (dígito verificador calculado). */
const nfeKey = (number: number) => {
  const first43 = `272611${SUPPLIER_CNPJ}55001${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

describe('M04: estoque — inventário cego, mínimos, alertas e cadeia de frio (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unitId: string;
  let legalCnpj: string;
  let supplierId: string;
  let productId: string;
  let vaccineId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    // Data base fixa do teste: cada login com MFA avança o relógio, e perto da meia-noite UTC a data
    // mudaria no meio do teste (o mesmo lote com duas validades).
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unitId = net.manager.unitIds[0]!;
    legalCnpj = await inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { legalEntityId: true } });
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId }, select: { cnpj: true } }))
        .cnpj;
    });
    supplierId = (
      (
        await admin.post(
          '/suppliers',
          {
            cnpj: SUPPLIER_CNPJ,
            corporateName: 'Distribuidora Fictícia Ltda',
          },
          chave(),
        )
      ).body as { id: string }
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

  const lot = (lotNumber: string, doses: number, days = 365) => ({
    lotNumber,
    expiresOn: isoDay(start, days),
    doses,
  });
  const receiptBody = (extra: Record<string, unknown> = {}, number = 1001) => ({
    unitId,
    supplierId,
    invoice: {
      accessKey: nfeKey(number),
      number,
      series: 1,
      issuedOn: isoDay(start, -1),
      issuerCnpj: SUPPLIER_CNPJ,
      recipientCnpj: legalCnpj,
      total: '200.00',
    },
    arrivalTemperatureC: 5,
    withoutOrderReason: 'Urgência sintética',
    items: [
      {
        productId,
        commercialUnit: 'vial',
        quantity: 2,
        costs: { product: '200.00' },
        lots: [lot('AB1', 10), lot('AB2', 10)],
      },
    ],
    ...extra,
  });
  const receive = async (extra: Record<string, unknown> = {}, number = 1001) => {
    const res = await admin.post('/stock/receipts', receiptBody(extra, number), chave());
    expectStatus(res, 201);
    return StockReceiptSchema.parse(res.body);
  };
  const balances = async () =>
    StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}`)).body).items;
  const divergences = () =>
    inTenant(owner, net.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_ledger_divergences()`);
  const manager = async () => {
    const nav = new TestBrowser(t);
    await signIn(nav, t.clock, { email: net.manager.email, password: net.manager.password });
    return nav;
  };

  describe('inventário cego', () => {
    it('ninguém vê o esperado enquanto aberto; a contagem grava o esperado no instante; aprova quem não contou', async () => {
      await receive();
      const [ab1, ab2] = await balances();
      const boss = await manager();
      let inv = StockInventorySchema.parse((await boss.post('/stock/inventories', { unitId }, chave())).body);
      expectProblem(await admin.post('/stock/inventories', { unitId }, chave()), 409, 'stock.inventory_open');
      inv = StockInventorySchema.parse(
        (
          await boss.put(`/stock/inventories/${inv.id}/counts`, {
            version: inv.version,
            counts: [{ lotId: ab1!.lot.id, countedDoses: 8 }],
          })
        ).body,
      );
      expect(inv.counts[0]).toMatchObject({ countedDoses: 8, expectedDoses: null, difference: null });
      expect(inv.uncountedLots).toBe(1);
      // Movimento depois da contagem não conta duas vezes: o esperado ficou em 10.
      await admin.post('/stock/losses', { unitId, lotId: ab1!.lot.id, doses: 1, reason: 'broken' }, chave());
      inv = StockInventorySchema.parse(
        (
          await boss.put(`/stock/inventories/${inv.id}/counts`, {
            version: inv.version,
            counts: [{ lotId: ab2!.lot.id, countedDoses: 11 }],
          })
        ).body,
      );
      inv = StockInventorySchema.parse(
        (await boss.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version })).body,
      );
      expectProblem(
        await boss.post(`/stock/inventories/${inv.id}/approve`, { version: inv.version }),
        403,
        'stock.self_approval',
      );
      const seen = StockInventorySchema.parse((await admin.get(`/stock/inventories/${inv.id}`)).body);
      expect(seen.counts.map((c) => [c.lot.lotNumber, c.expectedDoses, c.difference])).toEqual([
        ['AB1', 10, -2],
        ['AB2', 10, 1],
      ]);
      expect(seen.canApprove).toBe(true);
      // AB2 entra em recolhimento antes da aprovação: a sobra de 1 dose não pode ficar disponível.
      expectStatus(
        await admin.post(
          '/stock/recalls',
          { manufacturer: 'Fabricante Fictício', lotNumber: 'AB2', reason: 'Alerta sintético do fabricante' },
          chave(),
        ),
        201,
      );
      expectStatus(await admin.post(`/stock/inventories/${inv.id}/approve`, { version: seen.version }), 200);
      const after = await balances();
      expect(after.map((b) => [b.lot.lotNumber, b.onHand, b.available])).toEqual([
        ['AB1', 7, 7],
        ['AB2', 11, 0],
      ]);
      expect(await divergences()).toEqual([]);
    });
  });

  describe('inventário: quem contou não aprova nem vê o esperado (C-11)', () => {
    it('quem teve a contagem substituída continua sem aprovar e sem ver o esperado', async () => {
      await receive();
      const [ab1, ab2] = await balances();
      const boss = await manager();
      let inv = StockInventorySchema.parse((await admin.post('/stock/inventories', { unitId }, chave())).body);
      // O administrador conta AB1; o Gerente refaz AB1 e conta AB2 (a linha de AB1 passa a ser dele).
      inv = StockInventorySchema.parse(
        (
          await admin.put(`/stock/inventories/${inv.id}/counts`, {
            version: inv.version,
            counts: [{ lotId: ab1!.lot.id, countedDoses: 7 }],
          })
        ).body,
      );
      inv = StockInventorySchema.parse(
        (
          await boss.put(`/stock/inventories/${inv.id}/counts`, {
            version: inv.version,
            counts: [
              { lotId: ab1!.lot.id, countedDoses: 10 },
              { lotId: ab2!.lot.id, countedDoses: 10 },
            ],
          })
        ).body,
      );
      inv = StockInventorySchema.parse(
        (await boss.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version })).body,
      );
      const seen = StockInventorySchema.parse((await admin.get(`/stock/inventories/${inv.id}`)).body);
      expect(seen.counts.map((c) => c.counted.userId)).toEqual([net.manager.id, net.manager.id]);
      expect(seen.counts.map((c) => [c.expectedDoses, c.difference])).toEqual([
        [null, null],
        [null, null],
      ]);
      expect(seen.canApprove).toBe(false);
      expectProblem(
        await admin.post(`/stock/inventories/${inv.id}/approve`, { version: seen.version }),
        403,
        'stock.self_approval',
      );
      // O banco também recusa (gatilho), mesmo sem passar pela API.
      await expect(
        inTenant(owner, net.tenantId, (tx) =>
          tx.stockInventory.update({
            where: { id: inv.id },
            data: { status: 'approved', approvedAt: new Date(), approvedBy: net.admin.id, version: { increment: 1 } },
          }),
        ),
      ).rejects.toThrow(/stock_inventories_approver_not_counter/);
    });
  });

  describe('conferência diária do razão (C-11)', () => {
    it('grava a divergência na auditoria uma vez por dia, sem dado pessoal, e o alerta aparece na hora', async () => {
      await receive();
      const [ab1] = await balances();
      const job = t.app.get(StockReconciliationService);
      expect(await job.runOnce()).toEqual({
        tenants: 1,
        unitsWithDivergence: 0,
        entitiesWithCostDivergence: 0,
        recorded: 0,
      });
      // Divergência provocada pelo dono da tabela (a aplicação não altera saldo fora da stock_post).
      await inTenant(
        owner,
        net.tenantId,
        (tx) => tx.$executeRaw`UPDATE stock_balances SET on_hand = on_hand + 1 WHERE lot_id = ${ab1!.lot.id}::uuid`,
      );
      // O físico a mais também desencontra a posição de custo do CNPJ (ADR-0053): um registro de cada.
      expect(await job.runOnce()).toEqual({
        tenants: 1,
        unitsWithDivergence: 1,
        entitiesWithCostDivergence: 1,
        recorded: 2,
      });
      const events = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({
          where: { action: 'stock.ledger_divergence' },
          select: { outcome: true, actorUserId: true, unitId: true, changes: true },
        }),
      );
      expect(events).toEqual([{ outcome: 'failure', actorUserId: null, unitId, changes: { count: 1 } }]);
      const alerts = StockAlertListSchema.parse((await admin.get(`/stock/alerts?unitId=${unitId}`)).body);
      expect(alerts.items.filter((a) => a.kind === 'ledger_divergence')).toEqual([
        expect.objectContaining({ severity: 'critical', entityId: ab1!.lot.id }),
      ]);
      // API reiniciada no mesmo dia: não grava de novo; no dia seguinte, grava.
      expect((await job.runOnce()).recorded).toBe(0);
      t.clock.advance(21 * 3_600_000);
      expect((await job.runOnce()).recorded).toBe(2);
    });
  });

  describe('mínimos e alertas', () => {
    it('abaixo do mínimo, validade próxima e pedido pendente aparecem nos alertas', async () => {
      await receive({
        items: [{ ...receiptBody().items[0], lots: [lot('AB1', 10), lot('AB2', 10, 20)], confirmShortExpiry: true }],
      });
      const put = await admin.put('/stock/minimums', { unitId, minimums: [{ vaccineId, minDoses: 50 }] });
      expect(StockMinimumListSchema.parse(put.body).items.find((m) => m.vaccineId === vaccineId)?.minDoses).toBe(50);
      const alerts = StockAlertListSchema.parse((await admin.get(`/stock/alerts?unitId=${unitId}`)).body).items;
      const kinds = alerts.map((a) => a.kind);
      expect(kinds).toEqual(expect.arrayContaining(['below_minimum', 'lot_expiring', 'receipt_without_order']));
      expect(alerts.find((a) => a.kind === 'lot_expiring')).toMatchObject({ severity: 'warning', entityType: 'lot' });
    });
  });

  describe('cadeia de frio', () => {
    it('leitura fora da faixa é calculada pelo banco; a faixa trava; a correção aponta a errada; janela de 24 h', async () => {
      let eq = ColdEquipmentSchema.parse(
        (await admin.post('/cold-equipments', { unitId, name: 'Câmara 1', kind: 'refrigerator' }, chave())).body,
      );
      expect(eq).toMatchObject({ minC: 2, maxC: 8, locked: false, readingLate: true });
      const now = t.clock.now();
      const reading = TemperatureReadingSchema.parse(
        (
          await admin.post(
            `/cold-equipments/${eq.id}/readings`,
            { currentC: 9.5, measuredAt: new Date(now.getTime() - 60_000).toISOString() },
            chave(),
          )
        ).body,
      );
      expect(reading).toMatchObject({ outOfRange: true, rangeMinC: 2, rangeMaxC: 8 });
      expectProblem(
        await admin.post(
          `/cold-equipments/${eq.id}/readings`,
          { currentC: 5, measuredAt: new Date(now.getTime() - 25 * 3_600_000).toISOString() },
          chave(),
        ),
        422,
        'stock.reading_out_of_window',
      );
      eq = ColdEquipmentListSchema.parse((await admin.get(`/cold-equipments?unitId=${unitId}`)).body).items[0]!;
      expect(eq).toMatchObject({ locked: true, readingLate: false });
      expectProblem(
        await admin.patch(`/cold-equipments/${eq.id}`, { version: eq.version, maxC: 9 }),
        409,
        'stock.equipment_locked',
      );
      const fix = TemperatureReadingSchema.parse(
        (
          await admin.post(
            `/cold-equipments/${eq.id}/readings/${reading.id}/correction`,
            { currentC: 5.5, measuredAt: new Date(now.getTime() - 60_000).toISOString(), reason: 'Digitado errado' },
            chave(),
          )
        ).body,
      );
      expect(fix).toMatchObject({ correctsId: reading.id, outOfRange: false });
      // Decisão 18: a correção de leitura fora da faixa mantém o alerta até outra pessoa confirmar
      // (a confirmação está em stock-review.e2e.test.ts).
      expect(fix.awaitingConfirmation).toBe(true);
      const alerts = StockAlertListSchema.parse((await admin.get(`/stock/alerts?unitId=${unitId}`)).body).items;
      expect(alerts.filter((a) => a.kind === 'temperature_out_of_range').map((a) => a.message)).toEqual([
        expect.stringContaining('aguardando a confirmação'),
      ]);
    });
  });
});
