import {
  nfeAccessKeyCheckDigit,
  NotificationSettingListSchema,
  StockAlertListSchema,
  StockBalancePageSchema,
  StockInventorySchema,
  StockReceiptSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, signIn, type TestApp, TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const DAY = 86_400_000;
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);
const brDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const SUPPLIER_CNPJ = '11444777000161';
const nfeKey = (number: number) => {
  const first43 = `272611${SUPPLIER_CNPJ}55001${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};

/** ADR-0038, parte 1: a conferência do dia, quem cancela a contagem enviada e os avisos ao gerente (sl_test). */
describe('M04: conferência do estoque físico — a conferência do dia e os avisos (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let start: Date;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let adminSecret: string;
  let unitId: string;
  let legalCnpj: string;
  let timezone: string;
  let supplierId: string;
  let productId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    start = t.clock.now();
    net = await seedNetwork(owner, t.clock.now());
    // O administrador troca a senha provisória e cadastra o MFA; o segredo serve ao login depois do salto do relógio.
    admin = new TestBrowser(t);
    adminSecret = (
      await signIn(admin, t.clock, {
        email: net.admin.email,
        password: net.admin.temporaryPassword,
        newPassword: PASSWORDS.adminNew,
      })
    ).secret!;
    unitId = net.manager.unitIds[0]!;
    [legalCnpj, timezone] = await inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({
        where: { id: unitId },
        select: { legalEntityId: true, timezone: true },
      });
      const legal = await tx.legalEntity.findUniqueOrThrow({
        where: { id: unit.legalEntityId },
        select: { cnpj: true },
      });
      return [legal.cnpj, unit.timezone] as const;
    });
    supplierId = (
      (await admin.post('/suppliers', { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia Ltda' }, chave()))
        .body as { id: string }
    ).id;
    const vaccineId = (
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

  /** Recebimento de hoje: dois lotes de 10 doses (os dois movimentam o estoque hoje). */
  const receive = async () => {
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId,
        supplierId,
        invoice: {
          accessKey: nfeKey(1001),
          number: 1001,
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
            lots: [
              { lotNumber: 'AB1', expiresOn: isoDay(start, 365), doses: 10 },
              { lotNumber: 'AB2', expiresOn: isoDay(start, 365), doses: 10 },
            ],
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
    StockReceiptSchema.parse(res.body);
    const items = StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}`)).body).items;
    return { ab1: items.find((b) => b.lot.lotNumber === 'AB1')!, ab2: items.find((b) => b.lot.lotNumber === 'AB2')! };
  };
  const manager = async () => {
    const nav = new TestBrowser(t);
    await signIn(nav, t.clock, { email: net.manager.email, password: net.manager.password });
    return nav;
  };
  /** O dia na unidade (o fuso dela), como o estoque conta o dia. */
  const localDay = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(date);
  const alerts = async (nav: TestBrowser) =>
    StockAlertListSchema.parse((await nav.get(`/stock/alerts?unitId=${unitId}`)).body).items;
  const openDaily = async (nav: TestBrowser) => {
    const res = await nav.post('/stock/inventories', { unitId, scope: 'daily' }, chave());
    expectStatus(res, 201);
    return StockInventorySchema.parse(res.body);
  };
  const count = async (nav: TestBrowser, id: string, version: number, counts: object[]) => {
    const res = await nav.put(`/stock/inventories/${id}/counts`, { version, counts });
    expectStatus(res, 200);
    return StockInventorySchema.parse(res.body);
  };
  const routine = async (name: string, change: { enabled?: boolean; days?: number }) => {
    const now = NotificationSettingListSchema.parse((await admin.get('/notification-settings')).body).items;
    const items = now.map((s) => ({
      routine: s.routine,
      enabled: s.routine === name && change.enabled !== undefined ? change.enabled : s.enabled,
      days: s.routine === name && change.days !== undefined ? change.days : s.days,
    }));
    expectStatus(await admin.put('/notification-settings', { items }), 200);
  };

  it('exige os lotes que movimentaram no dia e fecha sozinha quando tudo bate, sem mostrar o esperado a quem contou', async () => {
    const { ab1, ab2 } = await receive();
    const boss = await manager();
    let inv = await openDaily(boss);
    expect(inv).toMatchObject({ scope: 'daily', status: 'open', day: localDay(t.clock.now()) });
    expect(inv.dayLots).toEqual([ab1.lot.id, ab2.lot.id].sort());
    // Uma conferência ativa por unidade: nem outra do dia nem o inventário completo.
    expectProblem(
      await admin.post('/stock/inventories', { unitId, scope: 'daily' }, chave()),
      409,
      'stock.inventory_open',
    );
    expectProblem(await admin.post('/stock/inventories', { unitId }, chave()), 409, 'stock.inventory_open');

    expect(
      expectProblem(
        await boss.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version }),
        422,
        'stock.daily_check_incomplete',
      ).detail,
    ).toBe('Falta contar 2 lotes do dia.');
    inv = await count(boss, inv.id, inv.version, [{ lotId: ab1.lot.id, countedDoses: 10 }]);
    expect(
      expectProblem(
        await boss.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version }),
        422,
        'stock.daily_check_incomplete',
      ).detail,
    ).toBe('Falta contar 1 lote do dia.');
    inv = await count(boss, inv.id, inv.version, [{ lotId: ab2.lot.id, countedDoses: 10 }]);
    const fechada = await boss.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version });
    expectStatus(fechada, 200);
    inv = StockInventorySchema.parse(fechada.body);
    expect(inv.status).toBe('closed');
    // Quem contou sabe que bateu (a situação), não quanto deveria haver.
    expect(inv.counts.map((c) => [c.expectedDoses, c.difference, c.dayApplications])).toEqual([
      [null, null, null],
      [null, null, null],
    ]);
    // Nada a aprovar nem a cancelar.
    expectProblem(
      await admin.post(`/stock/inventories/${inv.id}/approve`, { version: inv.version }),
      409,
      'stock.request_decided',
    );
    expect((await alerts(admin)).filter((a) => a.kind === 'inventory_awaiting_approval')).toEqual([]);
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { entityId: inv.id, action: { startsWith: 'stock.inventory_' } },
        orderBy: { id: 'asc' },
        select: { action: true, changes: true },
      }),
    );
    expect(eventos.map((e) => e.action)).toEqual([
      'stock.inventory_opened',
      'stock.inventory_counted',
      'stock.inventory_counted',
      'stock.inventory_closed',
    ]);
    expect(eventos[0]!.changes).toEqual({ scope: 'daily' });
    // A próxima abre na hora.
    expectStatus(await admin.post('/stock/inventories', { unitId, scope: 'daily' }, chave()), 201);
  });

  it('com diferença, espera quem não contou: aviso crítico, só quem aprova cancela, e o banco recusa o atalho', async () => {
    const { ab1, ab2 } = await receive();
    const boss = await manager();
    let inv = await openDaily(boss);
    inv = await count(boss, inv.id, inv.version, [
      { lotId: ab1.lot.id, countedDoses: 9 },
      { lotId: ab2.lot.id, countedDoses: 10 },
    ]);
    // O banco não fecha a conferência com diferença, mesmo sem passar pela API.
    await expect(
      inTenant(owner, net.tenantId, (tx) =>
        tx.stockInventory.update({
          where: { id: inv.id },
          data: { status: 'closed', submittedAt: new Date(), submittedBy: net.manager.id, version: { increment: 1 } },
        }),
      ),
    ).rejects.toThrow(/stock_inventories_close_with_difference/);
    inv = StockInventorySchema.parse(
      (await boss.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version })).body,
    );
    expect(inv.status).toBe('submitted');

    // O aviso vai para quem aprova e não contou; quem contou não o recebe.
    expect((await alerts(boss)).filter((a) => a.kind === 'inventory_awaiting_approval')).toEqual([]);
    expect((await alerts(admin)).filter((a) => a.kind === 'inventory_awaiting_approval')).toEqual([
      expect.objectContaining({
        severity: 'critical',
        message: 'Conferência do dia com diferença em 1 lote, aguardando sua aprovação',
        entityType: 'stock_inventory',
        entityId: inv.id,
      }),
    ]);
    // Quem contou não cancela a contagem enviada (a diferença não some), nem pela API nem pelo banco.
    expectProblem(
      await boss.post(`/stock/inventories/${inv.id}/cancel`, { version: inv.version, reason: 'Contei errado' }),
      403,
      'stock.self_approval',
    );
    await expect(
      inTenant(owner, net.tenantId, (tx) =>
        tx.stockInventory.update({
          where: { id: inv.id },
          data: {
            status: 'cancelled',
            cancelledAt: new Date(),
            cancelledBy: net.manager.id,
            cancelReason: 'Atalho',
            version: { increment: 1 },
          },
        }),
      ),
    ).rejects.toThrow(/stock_inventories_approver_not_counter/);
    expectProblem(
      await boss.post('/stock/inventories', { unitId, scope: 'daily' }, chave()),
      409,
      'stock.inventory_open',
    );

    const seen = StockInventorySchema.parse((await admin.get(`/stock/inventories/${inv.id}`)).body);
    expect(seen.counts.map((c) => [c.lot.lotNumber, c.expectedDoses, c.difference, c.dayApplications])).toEqual([
      ['AB1', 10, -1, 0],
      ['AB2', 10, 0, 0],
    ]);
    expectStatus(await admin.post(`/stock/inventories/${inv.id}/approve`, { version: seen.version }), 200);
    const saldos = StockBalancePageSchema.parse((await admin.get(`/stock/balances?unitId=${unitId}`)).body).items;
    expect(saldos.map((b) => [b.lot.lotNumber, b.onHand])).toEqual([
      ['AB1', 9],
      ['AB2', 10],
    ]);
    expect((await alerts(admin)).filter((a) => a.kind === 'inventory_awaiting_approval')).toEqual([]);
  });

  it('quem aprova cancela a contagem enviada de outra pessoa, com motivo', async () => {
    const { ab1, ab2 } = await receive();
    const boss = await manager();
    let inv = await openDaily(boss);
    inv = await count(boss, inv.id, inv.version, [
      { lotId: ab1.lot.id, countedDoses: 8 },
      { lotId: ab2.lot.id, countedDoses: 10 },
    ]);
    inv = StockInventorySchema.parse(
      (await boss.post(`/stock/inventories/${inv.id}/submit`, { version: inv.version })).body,
    );
    const cancelado = await admin.post(`/stock/inventories/${inv.id}/cancel`, {
      version: inv.version,
      reason: 'Contagem refeita no fim do turno',
    });
    expectStatus(cancelado, 200);
    expect(StockInventorySchema.parse(cancelado.body).status).toBe('cancelled');
  });

  it('o inventário completo atrasa no prazo da rotina, e a rotina desligada some também do estoque', async () => {
    await receive();
    const firstDay = localDay(t.clock.now());
    await routine('inventory_overdue', { days: 2 });
    expect((await alerts(admin)).filter((a) => a.kind === 'inventory_overdue')).toEqual([]);
    t.clock.advance(2 * DAY + 60_000);
    admin = new TestBrowser(t);
    await signIn(admin, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret: adminSecret });
    const atrasado = (await alerts(admin)).filter((a) => a.kind === 'inventory_overdue');
    expect(atrasado).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: `Nenhum inventário completo aprovado desde ${brDay(firstDay)}`,
        entityType: 'unit',
      }),
    ]);
    // O identificador muda com o prazo (o "visto" da central de avisos vale para aquele atraso).
    expect(atrasado[0]!.entityId).not.toBe(unitId);
    await routine('inventory_overdue', { enabled: false });
    expect((await alerts(admin)).filter((a) => a.kind === 'inventory_overdue')).toEqual([]);
  });
});
