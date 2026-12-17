import {
  nfeAccessKeyCheckDigit,
  STOCK_ALERT_KINDS,
  STOCK_ROUTINES,
  StockAlertListSchema,
  StockAlertRuleListSchema,
  StockAlertRuleSchema,
  StockAuditMovementPageSchema,
  StockBalancePageSchema,
  StockDailySummarySchema,
  StockRoutineListSchema,
  StockRequestSchema,
  StockRoutineRunPageSchema,
  StockRoutineRunSchema,
  StockScheduledReportPageSchema,
  StockScheduledReportSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { StockIntelligenceService } from '../../src/modules/stock/stock-intelligence.service.js';
import { StockManagementService } from '../../src/modules/stock/stock-management.service.js';
import { isoWeekOf, routinePeriodOf } from '../../src/modules/stock/stock-routine-work.js';
import { createUser, expectNoInternalFields, signInAdmin, systemRoleIds } from '../support/admin.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  FakeClock,
  type TestApp,
  type TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { seedStockManagement } from '../support/stock-management.js';

const DAY = 86_400_000;
const isoDay = (date: Date, plusDays: number) => new Date(date.getTime() + plusDays * DAY).toISOString().slice(0, 10);
const CNPJ = '11444777000161';
const nfeKey = (number: number) => {
  const first43 = `272611${CNPJ}55001${String(number).padStart(9, '0')}1${'12345678'}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
};
/** Terça-feira, 15/12/2026, 10h em Maceió (UTC−3): as rotinas do dia, da semana (2026-W51) e do mês (11/2026) devidas. */
const NOW = new Date('2026-12-15T13:00:00Z');

describe('rotinas: períodos (sem banco)', () => {
  it('dia, semana ISO e mês anterior, a partir das 6h no fuso da rede', () => {
    expect(isoWeekOf('2026-12-15')).toEqual({ key: '2026-W51', monday: '2026-12-14', sunday: '2026-12-20' });
    expect(isoWeekOf('2027-01-01').key).toBe('2026-W53');
    expect(isoWeekOf('2026-01-01').key).toBe('2026-W01');
    expect(routinePeriodOf('daily_expiry', NOW, 'America/Maceio')).toEqual({
      key: '2026-12-15',
      from: '2026-12-15',
      to: '2026-12-15',
      due: true,
    });
    expect(routinePeriodOf('monthly_losses_report', NOW, 'America/Maceio')).toEqual({
      key: '2026-11',
      from: '2026-11-01',
      to: '2026-11-30',
      due: true,
    });
    // Segunda, 05h: nem o dia nem a semana começaram; terça 05h, a semana já (começou na segunda).
    const mondayEarly = new Date('2026-12-14T08:00:00Z');
    expect(routinePeriodOf('daily_expiry', mondayEarly, 'America/Maceio').due).toBe(false);
    expect(routinePeriodOf('weekly_stock_report', mondayEarly, 'America/Maceio')).toMatchObject({
      key: '2026-W51',
      due: false,
    });
    expect(routinePeriodOf('weekly_stock_report', new Date('2026-12-15T08:00:00Z'), 'America/Maceio').due).toBe(true);
    // Dia 1º, 05h: o relatório do mês anterior ainda não; janeiro fecha dezembro do ano anterior.
    const firstEarly = new Date('2027-01-01T08:00:00Z');
    expect(routinePeriodOf('monthly_suppliers_report', firstEarly, 'America/Maceio')).toEqual({
      key: '2026-12',
      from: '2026-12-01',
      to: '2026-12-31',
      due: false,
    });
  });
});

/**
 * ADR-0045, etapa 5: alertas com prioridade e regra da rede, rotinas automáticas (execução, falha, nova tentativa e
 * reprocessamento), relatórios programados, resumo do dia e o histórico das movimentações. Dados sintéticos; o relógio
 * do teste é fixo (NOW) e o do banco é o real.
 */
describe('ADR-0045 etapa 5: inteligência gerencial do estoque (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let mcz: string;
  let rec: string;
  let supplierId: string;
  let vaccineId: string;
  let productId: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp({ clock: new FakeClock(NOW) });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    mcz = net.manager.unitIds[0]!;
    rec = net.manager.unitIds[1]!;
    supplierId = (
      (await admin.post('/suppliers', { cnpj: CNPJ, corporateName: 'Distribuidora Fictícia Ltda' }, chave())).body as {
        id: string;
      }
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
    vi.restoreAllMocks();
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
  /** Recebe `doses` doses a R$ 10,00 cada, em lotes de 10 (`<prefixo>1`, `<prefixo>2`…), vencendo em `days` dias. */
  const receive = async (unitId: string, number: number, doses: number, prefix: string, days = 365) => {
    const lots = Array.from({ length: doses / 10 }, (_, i) => ({
      lotNumber: `${prefix}${String(i + 1)}`,
      expiresOn: isoDay(NOW, days),
      doses: 10,
    }));
    const res = await admin.post(
      '/stock/receipts',
      {
        unitId,
        supplierId,
        invoice: {
          accessKey: nfeKey(number),
          number,
          series: 1,
          issuedOn: isoDay(NOW, -1),
          issuerCnpj: CNPJ,
          recipientCnpj: await cnpjOf(unitId),
          total: `${String(doses * 10)}.00`,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Cenário sintético',
        items: [
          {
            productId,
            commercialUnit: 'dose',
            quantity: doses,
            costs: { product: `${String(doses * 10)}.00` },
            confirmShortExpiry: true,
            lots,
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
  const minimums = async (unitId: string, minDoses: number, maxDoses?: number) =>
    expectStatus(
      await admin.put('/stock/minimums', {
        unitId,
        minimums: [{ vaccineId, minDoses, ...(maxDoses ? { idealDoses: minDoses, maxDoses } : {}) }],
      }),
      200,
    );
  const alerts = async (unitId: string, nav = admin) =>
    StockAlertListSchema.parse(
      (await nav.get(`/stock/alerts?unitId=${unitId}`, { headers: { 'X-Unit-Id': unitId } })).body,
    ).items;
  const audits = (action: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action },
        select: { actorUserId: true, entityId: true, changes: true },
        orderBy: { occurredAt: 'asc' },
      }),
    );
  const movementCount = () => inTenant(owner, net.tenantId, (tx) => tx.stockMovement.count());
  const divergences = () =>
    inTenant(owner, net.tenantId, (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM stock_ledger_divergences()`);
  const user = async (role: 'vaccinator' | 'unit_manager', unitIds: string[]) => {
    const roles = await systemRoleIds(owner, net.tenantId);
    return (
      await createUser(
        t,
        admin,
        { memberships: unitIds.map((unitId) => ({ roleId: roles[role], unitId })) },
        {
          login: true,
        },
      )
    ).browser!;
  };
  const job = () => t.app.get(StockManagementService);
  const runs = async (routine?: string) =>
    StockRoutineRunPageSchema.parse(
      (await admin.get(`/stock/routines/runs?limit=100${routine ? `&routine=${routine}` : ''}`)).body,
    ).items;

  describe('alertas e regras', () => {
    it('zerado e acima do máximo com prioridade e chave; a regra da rede muda a prioridade e desliga', async () => {
      await minimums(mcz, 5);
      await receive(rec, 1001, 40, 'R');
      await minimums(rec, 5, 20);

      const naMcz = await alerts(mcz);
      const zerado = naMcz.find((a) => a.kind === 'out_of_stock');
      expect(zerado).toMatchObject({
        priority: 'critical',
        severity: 'critical',
        entityType: 'vaccine',
        entityId: vaccineId,
        vaccineId,
        key: `out_of_stock:${mcz}:${vaccineId}`,
      });
      // Zerado já diz tudo: sem o "abaixo do mínimo" repetido da mesma vacina.
      expect(naMcz.filter((a) => a.kind === 'below_minimum' && a.entityId === vaccineId)).toEqual([]);
      expect(new Set(naMcz.map((a) => a.key)).size).toBe(naMcz.length);
      expect(naMcz.find((a) => a.kind === 'appointment_doses_unreserved')).toBeUndefined();

      expect((await alerts(rec)).find((a) => a.kind === 'above_maximum')).toMatchObject({
        priority: 'medium',
        severity: 'warning',
        vaccineId,
      });

      const rules = StockAlertRuleListSchema.parse((await admin.get('/stock/alert-rules')).body);
      expect(rules.canManage).toBe(true);
      expect(rules.items.map((r) => r.kind)).toEqual([...STOCK_ALERT_KINDS]);
      expect(rules.items.find((r) => r.kind === 'ledger_divergence')).toMatchObject({ locked: true, enabled: true });

      const alto = await admin.put('/stock/alert-rules/above_maximum', {
        enabled: true,
        priority: 'high',
        threshold: null,
      });
      expect(StockAlertRuleSchema.parse(alto.body)).toMatchObject({
        priority: 'high',
        customPriority: true,
        defaultPriority: 'medium',
        updatedBy: expect.any(String) as unknown,
      });
      expect((await alerts(rec)).find((a) => a.kind === 'above_maximum')?.priority).toBe('high');
      expectStatus(
        await admin.put('/stock/alert-rules/above_maximum', { enabled: false, priority: null, threshold: null }),
        200,
      );
      expect((await alerts(rec)).find((a) => a.kind === 'above_maximum')).toBeUndefined();

      // Segurança fica ligada; a rotina dos avisos liga e desliga em outro lugar; o limite segue o catálogo.
      expectProblem(
        await admin.put('/stock/alert-rules/ledger_divergence', { enabled: false, priority: null, threshold: null }),
        409,
        'stock.alert_rule_locked',
      );
      const fora = expectProblem(
        await admin.put('/stock/alert-rules/no_movement', { enabled: true, priority: null, threshold: 10 }),
        400,
        'validation_failed',
      );
      expect(fora.errors?.[0]?.path).toBe('threshold');
      const avisos = expectProblem(
        await admin.put('/stock/alert-rules/daily_check_pending', { enabled: false, priority: null, threshold: null }),
        400,
        'validation_failed',
      );
      expect(avisos.errors?.[0]?.path).toBe('enabled');

      const changed = await audits('stock.alert_rule_changed');
      expect(changed).toEqual([
        {
          actorUserId: net.admin.id,
          entityId: 'above_maximum',
          changes: {
            kind: 'above_maximum',
            before: { enabled: true, priority: null, threshold: null },
            after: { enabled: true, priority: 'high', threshold: null },
          },
        },
        {
          actorUserId: net.admin.id,
          entityId: 'above_maximum',
          changes: {
            kind: 'above_maximum',
            before: { enabled: true, priority: 'high', threshold: null },
            after: { enabled: false, priority: null, threshold: null },
          },
        },
      ]);
    });

    it('a regra é do gestor da rede; sem custos, os tipos de custo não aparecem', async () => {
      const gerente = await user('unit_manager', [mcz]);
      expectProblem(
        await gerente.put(
          '/stock/alert-rules/above_maximum',
          { enabled: true, priority: 'high', threshold: null },
          { headers: { 'X-Unit-Id': mcz } },
        ),
        403,
        'access.forbidden',
      );
      const apl = await user('vaccinator', [mcz]);
      const list = StockAlertRuleListSchema.parse(
        (await apl.get('/stock/alert-rules', { headers: { 'X-Unit-Id': mcz } })).body,
      );
      expect(list.canManage).toBe(false);
      expect(list.items.map((r) => r.kind)).not.toContain('acquisition_cost_increase');
      expect(list.items.map((r) => r.kind)).not.toContain('margin_below_target');
    });
  });

  describe('rotinas', () => {
    it('uma passada roda as 12, grava os relatórios e o resumo, não movimenta nada e não repete', async () => {
      await receive(mcz, 1001, 20, 'M', 20);
      await minimums(mcz, 50);
      const before = await movementCount();

      expect(await job().runOnce()).toEqual({ tenants: 1, runs: STOCK_ROUTINES.length, failed: 0 });
      expect(await movementCount()).toBe(before);
      expect(await divergences()).toEqual([]);
      expect(await job().runOnce()).toEqual({ tenants: 1, runs: 0, failed: 0 });

      const list = StockRoutineListSchema.parse((await admin.get('/stock/routines')).body);
      expect(list.items.map((r) => r.routine)).toEqual([...STOCK_ROUTINES]);
      expect(list.items.every((r) => r.lastRun?.status === 'succeeded' && !r.canReprocess && r.due)).toBe(true);
      const of = (routine: string) => list.items.find((r) => r.routine === routine)!;
      expect(of('daily_expiry').lastRun?.totals).toMatchObject({ expiring30Doses: 20, expiring30Lots: 2 });
      expect(of('daily_critical_stock').lastRun?.totals).toMatchObject({ belowMinimum: 1, outOfStock: 0 });
      expect(of('daily_purchase_suggestions').lastRun?.totals?.purchaseRecommended).toBe(1);
      expect(of('daily_integrity').lastRun?.totals).toEqual({
        ledgerDivergences: 0,
        reservationDivergences: 0,
        blockedMismatches: 0,
        expiredFreeLots: 0,
        pendingRegistrationDoses: 0,
        pendingLedgerDivergences: 0,
      });
      expect(of('weekly_stock_report').currentPeriodKey).toBe('2026-W51');
      expect(of('monthly_losses_report').currentPeriodKey).toBe('2026-11');
      expect(of('weekly_stock_report').lastRun?.reportId).toEqual(expect.any(String));

      // Histórico paginado: 12 execuções.
      const first = StockRoutineRunPageSchema.parse((await admin.get('/stock/routines/runs?limit=5')).body);
      expect(first.items).toHaveLength(5);
      const rest = StockRoutineRunPageSchema.parse(
        (await admin.get(`/stock/routines/runs?limit=100&cursor=${first.nextCursor!}`)).body,
      );
      expect(new Set([...first.items, ...rest.items].map((r) => r.id)).size).toBe(STOCK_ROUTINES.length);

      const reports = StockScheduledReportPageSchema.parse((await admin.get('/stock/scheduled-reports')).body);
      expect(reports.items.map((r) => r.kind).sort()).toEqual([
        'monthly_losses',
        'monthly_profitability',
        'monthly_suppliers',
        'weekly_stock',
      ]);
      const weeklyId = reports.items.find((r) => r.kind === 'weekly_stock')!.id;
      const weekly = StockScheduledReportSchema.parse((await admin.get(`/stock/scheduled-reports/${weeklyId}`)).body);
      expect(weekly).toMatchObject({ periodKey: '2026-W51', costsHidden: false, unitsHidden: false, rowCount: 1 });
      expect(weekly.rows).toEqual([
        expect.objectContaining({
          vaccine: 'Hepatite B',
          onHand: 20,
          available: 20,
          expiring30: 20,
          minimum: 50,
          status: 'Abaixo do mínimo',
          stockValue: '200.00',
        }),
      ]);
      expect(weekly.totals).toMatchObject({ onHand: 20, stockValue: '200.00' });

      const summary = StockDailySummarySchema.parse((await admin.get('/stock/daily-summary')).body);
      expect(summary.date).toBe('2026-12-15');
      expect(summary.missing).toEqual([]);
      expect(Object.fromEntries(summary.items.map((i) => [i.key, i.value]))).toEqual({
        criticalStock: 1,
        expiring30Doses: 20,
        purchaseRecommended: 1,
        pendingTransfers: 0,
        rupture7d: 0,
        integrityIssues: 0,
        registrationPending: 0,
      });
      expect(summary.text).toContain('1 vacina com estoque crítico');
      expect(summary.text).toContain('20 doses vencendo em 30 dias');
      // A unidade sem nada: tudo zero.
      const vazio = StockDailySummarySchema.parse((await admin.get(`/stock/daily-summary?unitId=${rec}`)).body);
      expect(vazio.items.find((i) => i.key === 'criticalStock')?.value).toBe(0);
    });

    it('falha e novas tentativas depois de 15, 60 e 240 minutos; depois da quarta, só manual', async () => {
      vi.spyOn(t.app.get(StockIntelligenceService), 'realizedRows').mockRejectedValue(new Error('falha sintética'));
      // Pelo banco: o relógio avança horas, e a sessão do navegador do teste não sobreviveria.
      const attempts = () =>
        inTenant(owner, net.tenantId, (tx) =>
          tx.stockRoutineRun.findMany({
            where: { routine: 'monthly_profitability_report' },
            orderBy: { attempt: 'desc' },
            select: { attempt: true, status: true, errorCode: true, finishedAt: true, nextAttemptAt: true },
          }),
        );
      expect(await job().runOnce()).toMatchObject({ runs: STOCK_ROUTINES.length, failed: 1 });
      const [first] = await attempts();
      expect(first).toMatchObject({ attempt: 1, status: 'failed', errorCode: 'stock.routine_error' });
      expect(first!.nextAttemptAt!.getTime() - first!.finishedAt!.getTime()).toBe(15 * 60_000);
      expect((await job().runOnce()).runs).toBe(0);
      for (const minutes of [15, 60, 240]) {
        t.clock.advance(minutes * 60_000);
        expect(await job().runOnce()).toMatchObject({ runs: 1, failed: 1 });
      }
      expect((await attempts()).map((r) => [r.attempt, r.status, r.nextAttemptAt === null])).toEqual([
        [4, 'failed', true],
        [3, 'failed', false],
        [2, 'failed', false],
        [1, 'failed', false],
      ]);
      t.clock.advance(600 * 60_000);
      expect((await job().runOnce()).runs).toBe(0);
    });

    it('reprocessar é do gestor da rede e auditado; a concluída não reprocessa', async () => {
      vi.spyOn(t.app.get(StockIntelligenceService), 'realizedRows').mockRejectedValueOnce(new Error('falha sintética'));
      expect(await job().runOnce()).toMatchObject({ failed: 1 });
      const gerente = await user('unit_manager', [mcz]);
      expectProblem(
        await gerente.post('/stock/routines/monthly_profitability_report/run', {}, { headers: { 'X-Unit-Id': mcz } }),
        403,
        'access.forbidden',
      );
      const ok = StockRoutineRunSchema.parse(
        (await admin.post('/stock/routines/monthly_profitability_report/run', {})).body,
      );
      expect(ok).toMatchObject({
        attempt: 2,
        status: 'succeeded',
        periodKey: '2026-11',
        reportId: expect.any(String) as unknown,
      });
      expect(ok.requestedBy).toEqual(expect.any(String));
      expect((await runs('monthly_profitability_report')).map((r) => [r.attempt, r.status])).toEqual([
        [2, 'succeeded'],
        [1, 'failed'],
      ]);
      expect(await audits('stock.routine_reprocessed')).toEqual([
        {
          actorUserId: net.admin.id,
          entityId: 'monthly_profitability_report',
          changes: { routine: 'monthly_profitability_report', periodKey: '2026-11', attempt: 2 },
        },
      ]);
      expectProblem(
        await admin.post('/stock/routines/monthly_profitability_report/run', {}),
        409,
        'stock.routine_done',
      );
      expectProblem(await admin.post('/stock/routines/nao_existe/run', {}), 400, 'validation_failed');
    });

    it('execução presa de um processo que caiu vira falha e roda de novo; a que roda agora bloqueia o reprocessamento', async () => {
      const add = (routine: string, startedAt: Date) =>
        inTenant(owner, net.tenantId, (tx) =>
          tx.stockRoutineRun.create({
            data: {
              tenantId: net.tenantId,
              routine,
              periodKey: '2026-12-15',
              periodFrom: new Date('2026-12-15'),
              periodTo: new Date('2026-12-15'),
              attempt: 1,
              startedAt,
            },
          }),
        );
      await add('daily_rupture', new Date(NOW.getTime() - 2 * 3_600_000));
      await add('daily_reservations', new Date(NOW.getTime() - 10 * 60_000));
      expect(await job().runOnce()).toMatchObject({ runs: STOCK_ROUTINES.length - 1, failed: 0 });
      expect((await runs('daily_rupture')).map((r) => [r.attempt, r.status, r.errorCode])).toEqual([
        [2, 'succeeded', null],
        [1, 'failed', 'stock.routine_interrupted'],
      ]);
      expect((await runs('daily_reservations')).map((r) => r.status)).toEqual(['running']);
      expectProblem(await admin.post('/stock/routines/daily_reservations/run', {}), 409, 'stock.routine_running');
    });
  });

  describe('relatórios programados', () => {
    it('a posição semanal soma o pendente uma vez, distingue o custo parcial e preserva as colunas antigas', async () => {
      const legacy = await seedStockManagement(owner, { tenantId: net.tenantId, userId: net.admin.id, unitId: mcz });
      const other = (await admin.post('/vaccines', { name: 'Vacina sem custo', route: 'intramuscular' }, chave()))
        .body as { id: string };
      const opening = await admin.post(
        '/stock/openings',
        {
          unitId: mcz,
          reason: 'Conferência de implantação',
          lines: [{ productId, lotNumber: 'NOVO-1', expiresOn: isoDay(NOW, 180), doses: 5, unitCostPerDose: '2.00' }],
          pendingLines: [
            { vaccineId, sourceDescription: 'Origem 1', doses: 1, unitCostPerDose: '1.0050' },
            { vaccineId, sourceDescription: 'Origem 2', doses: 1, unitCostPerDose: '1.0050' },
            { vaccineId, sourceDescription: 'Origem 3', doses: 2 },
            { vaccineId: other.id, sourceDescription: 'Sem preço', doses: 4 },
          ],
        },
        chave(),
      );
      expectStatus(opening, 201);
      const id = StockRequestSchema.parse(opening.body).id;
      const manager = await user('unit_manager', [mcz]);
      const h = { headers: { 'X-Unit-Id': mcz } };
      expectStatus(await manager.post(`/stock/requests/${id}/approve`, { reason: null }, h), 200);
      const before = await movementCount();
      expect(await job().runOnce()).toMatchObject({ failed: 0 });
      expect(await job().runOnce()).toMatchObject({ runs: 0 });
      expect(await movementCount()).toBe(before);
      const reports = StockScheduledReportPageSchema.parse(
        (await admin.get('/stock/scheduled-reports?kind=weekly_stock')).body,
      );
      const current = reports.items.find((r) => r.periodKey === '2026-W51')!;
      const path = `/stock/scheduled-reports/${current.id}`;
      const weekly = StockScheduledReportSchema.parse((await admin.get(path)).body);
      expect(weekly.rows).toEqual([
        expect.objectContaining({
          vaccine: 'Hepatite B',
          onHand: 9,
          available: 5,
          pendingRegistration: 4,
          unknownCostDoses: 2,
          stockValue: '12.01',
        }),
        expect.objectContaining({
          vaccine: 'Vacina sem custo',
          onHand: 4,
          available: 0,
          pendingRegistration: 4,
          unknownCostDoses: 4,
          stockValue: null,
          status: 'Cadastro pendente',
        }),
      ]);
      expect(weekly.totals).toMatchObject({
        onHand: 13,
        available: 5,
        pendingRegistration: 8,
        unknownCostDoses: 6,
        stockValue: '12.01',
      });
      const apl = await user('vaccinator', [mcz]);
      const limited = StockScheduledReportSchema.parse((await apl.get(path, h)).body);
      expect(limited.rows[0]).toMatchObject({ pendingRegistration: 4 });
      expect(JSON.stringify(limited)).not.toMatch(/unknownCostDoses|stockValue|12\.01/);
      const old = StockScheduledReportSchema.parse(
        (await admin.get(`/stock/scheduled-reports/${legacy.scheduledReportId}`)).body,
      );
      expect(old.columns.map((c) => c.key)).toEqual(['onHand']);
      expect(old.totals).toEqual({ onHand: 1 });
    });

    it('CSV por unidade · gestor em uma unidade e leitor na outra só exporta a primeira', async () => {
      await receive(mcz, 1001, 20, 'M');
      await receive(rec, 1002, 10, 'R');
      await job().runOnce();
      const roles = await systemRoleIds(owner, net.tenantId);
      const mixed = (
        await createUser(
          t,
          admin,
          {
            memberships: [
              { roleId: roles.unit_manager, unitId: mcz },
              { roleId: roles.vaccinator, unitId: rec },
            ],
          },
          { login: true },
        )
      ).browser!;
      const h = { headers: { 'X-Unit-Id': mcz } };
      const list = StockScheduledReportPageSchema.parse((await mixed.get('/stock/scheduled-reports', h)).body);
      const report = list.items.find((r) => r.kind === 'weekly_stock')!;
      expect(report.rowCount).toBe(2);
      const path = `/stock/scheduled-reports/${report.id}`;
      const preview = StockScheduledReportSchema.parse((await mixed.get(path, h)).body);
      expect(preview).toMatchObject({ costsHidden: true, rowCount: 2 });
      const csv = await mixed.get(path + '/export', h);
      expectStatus(csv, 200);
      const text = Buffer.isBuffer(csv.body) ? csv.body.toString('utf8') : String(csv.text);
      expect(text).toContain(net.units.find((u) => u.id === mcz)!.name);
      expect(text).not.toContain(net.units.find((u) => u.id === rec)!.name);
      expect(await audits('report.exported')).toEqual([
        expect.objectContaining({ changes: expect.objectContaining({ format: 'csv', rows: 1 }) as unknown }),
      ]);
    });

    it('sem custos, sem as colunas de custo; a unidade de fora some; o CSV é auditado', async () => {
      await receive(mcz, 1001, 20, 'M');
      await receive(rec, 1002, 10, 'R');
      await job().runOnce();
      const apl = await user('vaccinator', [mcz]);
      const h = { headers: { 'X-Unit-Id': mcz } };
      const list = StockScheduledReportPageSchema.parse((await apl.get('/stock/scheduled-reports', h)).body);
      expect(list.items.map((r) => r.kind).sort()).toEqual(['monthly_losses', 'weekly_stock']);
      expect(list.items.find((r) => r.kind === 'weekly_stock')?.rowCount).toBe(1);
      const weeklyId = list.items.find((r) => r.kind === 'weekly_stock')!.id;
      const weekly = StockScheduledReportSchema.parse((await apl.get(`/stock/scheduled-reports/${weeklyId}`, h)).body);
      expect(weekly).toMatchObject({ costsHidden: true, unitsHidden: true, rowCount: 1 });
      expect(weekly.columns.map((c) => c.key)).not.toContain('stockValue');
      expect(weekly.rows).toEqual([
        expect.not.objectContaining({ stockValue: expect.anything() as unknown }) as unknown,
      ]);
      expect(weekly.rows[0]).toMatchObject({ onHand: 20 });
      expect(weekly.totals).toEqual(expect.not.objectContaining({ stockValue: expect.anything() as unknown }));
      expectProblem(await apl.get(`/stock/scheduled-reports/${weeklyId}/export`, h), 403, 'access.forbidden');
      const all = StockScheduledReportPageSchema.parse((await admin.get('/stock/scheduled-reports')).body);
      const profitability = all.items.find((r) => r.kind === 'monthly_profitability')!.id;
      expectProblem(await apl.get(`/stock/scheduled-reports/${profitability}`, h), 404, 'resource.not_found');

      const csv = await admin.get(`/stock/scheduled-reports/${weeklyId}/export`);
      expectStatus(csv, 200);
      expect(String(csv.headers['content-type'])).toContain('text/csv');
      expect(String(csv.headers['cache-control'])).toBe('no-store');
      const text = Buffer.isBuffer(csv.body) ? csv.body.toString('utf8') : String(csv.text);
      expect(text).toContain('Valor em estoque (custo)');
      expect(text).toContain('Hepatite B');
      expect(await audits('report.exported')).toEqual([
        expect.objectContaining({
          entityId: 'stock-scheduled:weekly_stock',
          changes: expect.objectContaining({ format: 'csv', rows: 2 }) as unknown,
        }),
      ]);
    });
  });

  describe('histórico das movimentações', () => {
    it('saldo antes e depois, documento, filtros, páginas e CSV auditado', async () => {
      // O relógio do app está fixo em NOW, mas o banco grava a movimentação na data real: sem período explícito, o
      // padrão (até "hoje" pelo relógio do app) deixaria de fora a movimentação de um dia depois de NOW. O período cobre
      // a data real (um dia antes e um depois, por causa do fuso).
      const periodo = `from=${isoDay(new Date(), -1)}&to=${isoDay(new Date(), 1)}`;
      await receive(mcz, 1001, 20, 'M');
      const m1 = await lotIdOf(mcz, 'M1');
      expectStatus(
        await admin.post('/stock/losses', { unitId: mcz, lotId: m1, doses: 2, reason: 'broken' }, chave()),
        201,
      );

      const page = StockAuditMovementPageSchema.parse(
        (await admin.get(`/stock/audit/movements?unitId=${mcz}&${periodo}`)).body,
      );
      expect(page.items.map((m) => [m.kind, m.lotNumber, m.before.onHand, m.after.onHand])).toEqual([
        ['loss', 'M1', 10, 8],
        expect.arrayContaining(['entry']),
        expect.arrayContaining(['entry']),
      ]);
      const [loss, ...receipts] = page.items;
      expect(loss).toMatchObject({
        reason: 'broken',
        onHandDelta: -2,
        before: { available: 10 },
        after: { available: 8 },
        recordedBy: { id: net.admin.id },
      });
      for (const r of receipts) {
        expect(r).toMatchObject({
          before: { onHand: 0 },
          after: { onHand: 10 },
          document: { type: 'receipt', label: 'NF 1001' },
        });
      }

      const losses = StockAuditMovementPageSchema.parse(
        (await admin.get(`/stock/audit/movements?kind=loss&${periodo}`)).body,
      );
      expect(losses.items.map((m) => m.id)).toEqual([loss!.id]);
      const lot = StockAuditMovementPageSchema.parse(
        (await admin.get(`/stock/audit/movements?lotId=${m1}&${periodo}`)).body,
      );
      expect(lot.items).toHaveLength(2);
      const one = StockAuditMovementPageSchema.parse(
        (await admin.get(`/stock/audit/movements?limit=1&${periodo}`)).body,
      );
      const next = StockAuditMovementPageSchema.parse(
        (await admin.get(`/stock/audit/movements?limit=5&cursor=${one.nextCursor!}&${periodo}`)).body,
      );
      expect([...one.items, ...next.items].map((m) => m.id)).toEqual(page.items.map((m) => m.id));

      const backwards = expectProblem(
        await admin.get('/stock/audit/movements?from=2026-12-10&to=2026-12-01'),
        400,
        'validation_failed',
      );
      expect(backwards.errors?.[0]?.path).toBe('from');
      expectProblem(await admin.get('/stock/audit/movements?from=2025-01-01&to=2026-12-15'), 400, 'validation_failed');

      const apl = await user('vaccinator', [mcz]);
      const h = { headers: { 'X-Unit-Id': mcz } };
      expectStatus(await apl.get('/stock/audit/movements', h), 200);
      expectProblem(await apl.get('/stock/audit/movements/export', h), 403, 'access.forbidden');

      const csv = await admin.get(`/stock/audit/movements/export?unitId=${mcz}&${periodo}`);
      expectStatus(csv, 200);
      const text = Buffer.isBuffer(csv.body) ? csv.body.toString('utf8') : String(csv.text);
      expect(text).toContain('Físico antes');
      expect(text).toContain('NF 1001');
      expect(await audits('report.exported')).toEqual([
        expect.objectContaining({
          entityId: 'stock-audit-movements',
          changes: expect.objectContaining({ format: 'csv', rows: 3, truncated: false, unitIds: [mcz] }) as unknown,
        }),
      ]);
    });
  });

  describe('testes obrigatórios (seção 51)', () => {
    it('a mesma nota reenviada (outra chave ou a mesma) não duplica o recebimento nem as contas a pagar', async () => {
      const body = {
        unitId: mcz,
        supplierId,
        invoice: {
          accessKey: nfeKey(5101),
          number: 5101,
          series: 1,
          issuedOn: isoDay(NOW, -1),
          issuerCnpj: CNPJ,
          recipientCnpj: await cnpjOf(mcz),
          total: '100.00',
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Cenário sintético',
        items: [
          {
            productId,
            commercialUnit: 'dose',
            quantity: 10,
            costs: { product: '100.00' },
            confirmShortExpiry: true,
            lots: [{ lotNumber: 'DUP1', expiresOn: isoDay(NOW, 365), doses: 10 }],
          },
        ],
      };
      const key = chave();
      const first = await admin.post('/stock/receipts', body, key);
      expectStatus(first, 201);
      const receiptId = (first.body as { id: string }).id;
      const titles = () =>
        inTenant(owner, net.tenantId, (tx) =>
          tx.financeTitle.count({ where: { origin: 'stock_receipt', supplierId, documentNumber: '5101' } }),
        );
      expect(await titles()).toBe(1);

      // Outra chave: a nota já existe (409, com o id da que entrou).
      const again = await admin.post('/stock/receipts', body, chave());
      expect(expectProblem(again, 409, 'stock.receipt_duplicate').existingId).toBe(receiptId);
      // A mesma chave (o navegador repetiu o envio): a mesma resposta, sem lançar de novo.
      const replay = await admin.post('/stock/receipts', body, key);
      expectStatus(replay, 201);
      expect((replay.body as { id: string }).id).toBe(receiptId);

      expect(await titles()).toBe(1);
      expect(
        await inTenant(owner, net.tenantId, (tx) => tx.stockReceipt.count({ where: { invoiceNumber: 5101 } })),
      ).toBe(1);
      expect(await divergences()).toEqual([]);
    });
  });
});
