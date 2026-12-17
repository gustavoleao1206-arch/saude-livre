import {
  APPOINTMENT_RESERVATION_DAYS,
  addDays,
  centsToMoney,
  moneyToCents,
  instantOf,
  localDateTimeOf,
  STOCK_LOSS_REASON_LABELS,
  STOCK_ROUTINE_CATALOG,
  STOCK_ROUTINE_START_HOUR,
  STOCK_SCHEDULED_REPORT_CATALOG,
  STOCK_TRANSFER_OPEN_STATUSES,
  type StockLossReason,
  type StockRoutine,
  type StockRoutineCountKey,
  type StockRoutineCounts,
  type StockScheduledReportColumn,
  type StockScheduledReportKind,
} from '@sl/contracts';
import type { AccessibleUnit } from '../../core/auth/request-auth.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { intercompanyConfig } from '../finance/intercompany-ledger.js';
import { pendingByUnitVaccine } from './stock-center.service.js';
import { LOT_COST_SQL } from './lot-cost.js';
import type { StockIntelligenceService } from './stock-intelligence.service.js';
import { transferPlan, type UnitVaccinePlan } from './stock-planning.js';
import { expiryCounts, loadPlans, reservationDivergences, stockLevelOf } from './stock-signals.js';
import { pendingDosesByVaccine, pendingLedgerDivergences } from './stock-pending-rules.js';

/*
 * O trabalho de cada rotina do estoque (ADR-0045, etapa 5, seção 41): contagens por unidade e, nas rotinas de
 * relatório, as linhas do relatório programado. Só leitura: nada movimenta estoque, compra, muda preço ou descarta.
 * Nenhuma contagem ou linha tem dado de pessoa (só unidade, vacina, lote, fornecedor e números).
 */

// ---------------------------------------------------------------- períodos

export interface RoutinePeriod {
  key: string;
  from: string;
  to: string;
  /** O período já pode rodar (a partir das 06h do dia, da segunda ou do dia 1, no fuso da rede). */
  due: boolean;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const DAY_MS = 86_400_000;
const dayIndex = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/** Semana ISO (`2026-W50`) da data. */
export function isoWeekOf(date: string): { key: string; monday: string; sunday: string } {
  const dow = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(date, -dow);
  const thursday = addDays(monday, 3);
  const year = Number(thursday.slice(0, 4));
  const week = Math.floor((dayIndex(thursday) - dayIndex(`${String(year)}-01-01`)) / 7) + 1;
  return { key: `${String(year)}-W${pad2(week)}`, monday, sunday: addDays(monday, 6) };
}

/** O período que a rotina cobre agora, no fuso da rede. */
export function routinePeriodOf(routine: StockRoutine, now: Date, timezone: string): RoutinePeriod {
  const local = localDateTimeOf(now, timezone);
  const afterStart = Number(local.time.slice(0, 2)) >= STOCK_ROUTINE_START_HOUR;
  const cadence = STOCK_ROUTINE_CATALOG[routine].cadence;
  if (cadence === 'daily') return { key: local.date, from: local.date, to: local.date, due: afterStart };
  if (cadence === 'weekly') {
    const w = isoWeekOf(local.date);
    return { key: w.key, from: w.monday, to: w.sunday, due: local.date > w.monday || afterStart };
  }
  // Mensal: o mês anterior, a partir do dia 1.
  const [y, m] = local.date.split('-').map(Number) as [number, number];
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const from = `${String(py)}-${pad2(pm)}-01`;
  const to = addDays(`${String(y)}-${pad2(m)}-01`, -1);
  return { key: `${String(py)}-${pad2(pm)}`, from, to, due: local.date.slice(8, 10) !== '01' || afterStart };
}

// ---------------------------------------------------------------- relatórios

export interface ReportColumnDef extends StockScheduledReportColumn {
  /** Soma no total (números e dinheiro). */
  sum: boolean;
}
export type ReportCell = string | number | null;
export interface ReportRow {
  unitId: string;
  cells: Record<string, ReportCell>;
}

const col = (
  key: string,
  label: string,
  type: StockScheduledReportColumn['type'],
  extra: { cost?: boolean; sum?: boolean } = {},
): ReportColumnDef => ({ key, label, type, cost: extra.cost ?? false, sum: extra.sum ?? false });

export const REPORT_COLUMNS: Record<StockScheduledReportKind, readonly ReportColumnDef[]> = {
  weekly_stock: [
    col('unit', 'Unidade', 'text'),
    col('vaccine', 'Vacina', 'text'),
    col('onHand', 'Físico', 'integer', { sum: true }),
    col('pendingRegistration', 'Cadastro pendente', 'integer', { sum: true }),
    col('reserved', 'Reservado', 'integer', { sum: true }),
    col('blocked', 'Bloqueado', 'integer', { sum: true }),
    col('available', 'Disponível', 'integer', { sum: true }),
    col('expiring30', 'Vence em 30 dias', 'integer', { sum: true }),
    col('expired', 'Vencido com saldo', 'integer', { sum: true }),
    col('minimum', 'Mínimo', 'integer'),
    col('maximum', 'Máximo', 'integer'),
    col('ruptureOn', 'Pode faltar em', 'date'),
    col('status', 'Situação', 'text'),
    col('unknownCostDoses', 'Doses sem custo informado', 'integer', { cost: true, sum: true }),
    col('stockValue', 'Valor em estoque (custo)', 'money', { cost: true, sum: true }),
  ],
  monthly_losses: [
    col('unit', 'Unidade', 'text'),
    col('vaccine', 'Vacina', 'text'),
    col('reason', 'Motivo', 'text'),
    col('doses', 'Doses', 'integer', { sum: true }),
    col('value', 'Valor (custo)', 'money', { cost: true, sum: true }),
  ],
  monthly_profitability: [
    col('unit', 'Unidade', 'text'),
    col('vaccine', 'Vacina', 'text'),
    col('doses', 'Doses vendidas', 'integer', { sum: true }),
    col('revenue', 'Receita', 'money', { cost: true, sum: true }),
    col('cmv', 'Custo das doses', 'money', { cost: true, sum: true }),
    col('grossProfit', 'Lucro bruto', 'money', { cost: true, sum: true }),
    col('grossMarginPct', 'Margem bruta (%)', 'percent', { cost: true }),
    col('contributionMarginPct', 'Margem de contribuição (%)', 'percent', { cost: true }),
  ],
  monthly_suppliers: [
    col('unit', 'Unidade', 'text'),
    col('supplier', 'Fornecedor', 'text'),
    col('vaccine', 'Vacina', 'text'),
    col('receipts', 'Notas', 'integer', { sum: true }),
    col('doses', 'Doses', 'integer', { sum: true }),
    col('total', 'Custo de aquisição', 'money', { cost: true, sum: true }),
    col('perDose', 'Custo por dose', 'money', { cost: true }),
  ],
};

const REPORT_NOTES: Record<StockScheduledReportKind, readonly string[]> = {
  weekly_stock: [
    'Posição por unidade e vacina no momento da rotina. O físico inclui o cadastro pendente. Só doses livres aptas entram no disponível.',
    'O valor soma somente custos conhecidos. É parcial quando há doses sem custo informado e fica em branco quando nenhum custo é conhecido.',
    '"Pode faltar em" usa a saída média dos últimos 90 dias e as doses comprometidas (agenda e pacotes), como a sugestão de transferência.',
  ],
  monthly_losses: [
    'Perdas registradas no mês (sem as estornadas), pelo dia de cada unidade. O valor usa o custo do lote.',
  ],
  monthly_profitability: [
    'Vendas confirmadas do mês, pela mesma conta da tela de rentabilidade. A margem de contribuição fica vazia sem os tributos do CNPJ.',
  ],
  monthly_suppliers: ['Notas recebidas no mês (sem as estornadas e sem bonificação), por fornecedor e vacina.'],
};

/** Soma as colunas de total das linhas (dinheiro em centavos, sem arredondar duas vezes). */
export function totalsOf(columns: readonly ReportColumnDef[], rows: readonly ReportRow[]): Record<string, ReportCell> {
  const out: Record<string, ReportCell> = {};
  for (const c of columns) {
    if (!c.sum) continue;
    if (c.type === 'money') {
      if (c.key === 'stockValue' && columns.some((column) => column.key === 'unknownCostDoses')) {
        // Só as novas posições distinguem custo ausente de um custo documentado igual a zero.
        const withStock = rows.filter((r) => Number(r.cells.onHand) > 0);
        const amounts = withStock.map((r) => r.cells.stockValue).filter((v): v is string => typeof v === 'string');
        out[c.key] =
          withStock.length > 0 && !amounts.length
            ? null
            : centsToMoney(amounts.reduce((n, v) => n + moneyToCents(v), 0n));
        continue;
      }
      let cents = 0n;
      for (const r of rows) {
        const v = r.cells[c.key];
        if (typeof v === 'string' && v !== '') cents += BigInt(Math.round(Number(v) * 100));
      }
      const neg = cents < 0n;
      const abs = neg ? -cents : cents;
      out[c.key] = `${neg ? '-' : ''}${String(abs / 100n)}.${String(abs % 100n).padStart(2, '0')}`;
    } else {
      out[c.key] = rows.reduce((s, r) => s + (typeof r.cells[c.key] === 'number' ? (r.cells[c.key] as number) : 0), 0);
    }
  }
  return out;
}

// ---------------------------------------------------------------- o trabalho

export interface RoutineContext {
  tx: TenantTransactionClient;
  units: readonly AccessibleUnit[];
  now: Date;
  period: RoutinePeriod;
  intelligence: StockIntelligenceService;
}

export interface RoutineOutput {
  units: Record<string, StockRoutineCounts>;
  report: { kind: StockScheduledReportKind; rows: ReportRow[]; notes: string[] } | null;
}

const zeros = (routine: StockRoutine): StockRoutineCounts =>
  Object.fromEntries(STOCK_ROUTINE_CATALOG[routine].counts.map((k) => [k, 0]));

function perUnit(units: readonly AccessibleUnit[], routine: StockRoutine) {
  const out: Record<string, StockRoutineCounts> = {};
  for (const u of units) out[u.id] = zeros(routine);
  const add = (unitId: string, key: StockRoutineCountKey, n = 1) => {
    const c = out[unitId];
    if (c) c[key] = (c[key] ?? 0) + n;
  };
  return { out, add };
}

const unitIdsOf = (units: readonly AccessibleUnit[]) => units.map((u) => u.id);

/**
 * A conta da sugestão de compra (cobertura do horizonte dos planos), menos o que outras unidades podem mandar:
 * `unidade:vacina` → doses. A mesma para a rotina diária, os gráficos e o assistente (ADR-0045, etapa 5).
 */
export async function purchaseNeeds(
  tx: TenantTransactionClient,
  units: readonly AccessibleUnit[],
  plans: readonly UnitVaccinePlan[],
): Promise<Map<string, number>> {
  const entityOf = new Map(units.map((u) => [u.id, u.legalEntityId]));
  const transfers = transferPlan(plans, entityOf, (await intercompanyConfig(tx)).enabled).items;
  const transferable = new Map<string, number>();
  for (const t of transfers) {
    const k = `${t.to.unitId}:${t.vaccineId}`;
    transferable.set(k, (transferable.get(k) ?? 0) + t.doses);
  }
  const out = new Map<string, number>();
  for (const p of plans) {
    const k = `${p.unitId}:${p.vaccineId}`;
    const before = p.shortage;
    out.set(k, Math.max(0, before - Math.min(before, transferable.get(k) ?? 0)));
  }
  return out;
}

export async function runRoutineWork(routine: StockRoutine, ctx: RoutineContext): Promise<RoutineOutput> {
  const { tx, units, now } = ctx;
  const { out, add } = perUnit(units, routine);
  const ids = unitIdsOf(units);
  switch (routine) {
    case 'daily_expiry': {
      for (const [unitId, c] of await expiryCounts(tx, units, now)) {
        for (const [k, v] of Object.entries(c) as [StockRoutineCountKey, number][]) add(unitId, k, v);
      }
      return { units: out, report: null };
    }
    case 'daily_critical_stock': {
      for (const p of await loadPlans(tx, units, now)) {
        const level = stockLevelOf(p);
        if (level.outOfStock) add(p.unitId, 'outOfStock');
        else if (level.belowMinimum) add(p.unitId, 'belowMinimum');
        if (level.aboveMaximum) add(p.unitId, 'aboveMaximum');
      }
      return { units: out, report: null };
    }
    case 'daily_reservations': {
      const rows = await tx.$queryRaw<{ unit_id: string; active: number; reserved: number }[]>`
        SELECT u.id::text AS unit_id,
               (SELECT count(*)::int FROM appointment_reservations r WHERE r.unit_id = u.id AND r.ended_at IS NULL) AS active,
               (SELECT coalesce(sum(b.reserved), 0)::int FROM stock_balances b WHERE b.unit_id = u.id) AS reserved
          FROM units u WHERE u.id = ANY(${ids}::uuid[])`;
      for (const r of rows) {
        add(r.unit_id, 'activeReservations', r.active);
        add(r.unit_id, 'reservedDoses', r.reserved);
      }
      for (const d of await reservationDivergences(tx, ids)) add(d.unitId, 'reservationDivergences');
      return { units: out, report: null };
    }
    case 'daily_appointments': {
      for (const u of units) {
        const today = localDateTimeOf(now, u.timezone).date;
        const start = instantOf(today, '00:00', u.timezone);
        const end = instantOf(addDays(today, APPOINTMENT_RESERVATION_DAYS + 1), '00:00', u.timezone);
        const [row] = await tx.$queryRaw<{ appointments: number; doses: number; without: number }[]>`
          SELECT count(DISTINCT a.id)::int AS appointments, count(i.id)::int AS doses,
                 count(i.id) FILTER (WHERE NOT EXISTS (
                   SELECT 1 FROM appointment_reservations r
                    WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id AND r.ended_at IS NULL))::int AS without
            FROM appointments a
            LEFT JOIN appointment_items i ON i.tenant_id = a.tenant_id AND i.appointment_id = a.id AND i.status = 'open'
           WHERE a.unit_id = ${u.id}::uuid AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service')
             AND a.starts_at >= ${start} AND a.starts_at < ${end}`;
        add(u.id, 'appointments7d', row?.appointments ?? 0);
        add(u.id, 'doses7d', row?.doses ?? 0);
        add(u.id, 'dosesWithoutStock7d', row?.without ?? 0);
      }
      return { units: out, report: null };
    }
    case 'daily_rupture': {
      for (const p of await loadPlans(tx, units, now)) {
        const days = stockLevelOf(p).ruptureInDays;
        if (days === null) continue;
        if (days <= 7) add(p.unitId, 'rupture7d');
        if (days <= 15) add(p.unitId, 'rupture15d');
        if (days <= 30) add(p.unitId, 'rupture30d');
      }
      return { units: out, report: null };
    }
    case 'daily_transfer_suggestions': {
      const plans = await loadPlans(tx, units, now);
      const entityOf = new Map(units.map((u) => [u.id, u.legalEntityId]));
      const plan = transferPlan(plans, entityOf, (await intercompanyConfig(tx)).enabled);
      for (const i of plan.items) {
        add(i.to.unitId, 'transferSuggestions');
        add(i.to.unitId, 'transferSuggestedDoses', i.doses);
      }
      const open = await tx.stockTransfer.groupBy({
        by: ['toUnitId'],
        where: { toUnitId: { in: ids }, status: { in: [...STOCK_TRANSFER_OPEN_STATUSES] } },
        _count: { _all: true },
      });
      for (const o of open) add(o.toUnitId, 'pendingTransfers', o._count._all);
      return { units: out, report: null };
    }
    case 'daily_purchase_suggestions': {
      const plans = await loadPlans(tx, units, now);
      const needs = await purchaseNeeds(tx, units, plans);
      for (const p of plans) {
        const suggested = needs.get(`${p.unitId}:${p.vaccineId}`) ?? 0;
        if (suggested <= 0) continue;
        add(p.unitId, 'purchaseRecommended');
        add(p.unitId, 'purchaseRecommendedDoses', suggested);
      }
      return { units: out, report: null };
    }
    case 'daily_integrity': {
      const ledger = await tx.$queryRaw<{ unit_id: string; n: number }[]>`
        SELECT unit_id::text, count(*)::int AS n FROM stock_ledger_divergences()
         WHERE unit_id = ANY(${ids}::uuid[]) GROUP BY unit_id`;
      for (const r of ledger) add(r.unit_id, 'ledgerDivergences', r.n);
      for (const d of await reservationDivergences(tx, ids)) add(d.unitId, 'reservationDivergences');
      const blocked = await tx.$queryRaw<{ unit_id: string; n: number }[]>`
        SELECT b.unit_id::text, count(*)::int AS n
          FROM stock_balances b
          LEFT JOIN (SELECT unit_id, lot_id, sum(doses_remaining) AS doses FROM stock_blocks
                      WHERE ended_at IS NULL AND unit_id IS NOT NULL GROUP BY unit_id, lot_id) k
            ON k.unit_id = b.unit_id AND k.lot_id = b.lot_id
         WHERE b.unit_id = ANY(${ids}::uuid[]) AND b.blocked <> coalesce(k.doses, 0)
         GROUP BY b.unit_id`;
      for (const r of blocked) add(r.unit_id, 'blockedMismatches', r.n);
      const expired = await tx.$queryRaw<{ unit_id: string; n: number }[]>`
        SELECT b.unit_id::text, count(*)::int AS n
          FROM stock_balances b
          JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
          JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
         WHERE b.unit_id = ANY(${ids}::uuid[]) AND b.on_hand > b.reserved + b.blocked
           AND l.expires_on < (${now}::timestamptz AT TIME ZONE u.timezone)::date
         GROUP BY b.unit_id`;
      for (const r of expired) add(r.unit_id, 'expiredFreeLots', r.n);
      // (0.57.0) O cadastro pendente: as doses (no resumo do dia) e os registros divergentes do razão dele.
      for (const d of await pendingLedgerDivergences(tx, ids)) add(d.unitId, 'pendingLedgerDivergences');
      for (const p of await pendingDosesByVaccine(tx, ids)) add(p.unitId, 'pendingRegistrationDoses', p.doses);
      return { units: out, report: null };
    }
    case 'weekly_stock_report':
      return report('weekly_stock', out, add, await weeklyStockRows(ctx));
    case 'monthly_losses_report':
      return report('monthly_losses', out, add, await lossRows(ctx));
    case 'monthly_profitability_report':
      return report('monthly_profitability', out, add, await profitabilityRows(ctx));
    case 'monthly_suppliers_report':
      return report('monthly_suppliers', out, add, await supplierRows(ctx));
  }
}

function report(
  kind: StockScheduledReportKind,
  out: Record<string, StockRoutineCounts>,
  add: (unitId: string, key: StockRoutineCountKey, n?: number) => void,
  built: { rows: ReportRow[]; notes: string[] },
): RoutineOutput {
  for (const r of built.rows) add(r.unitId, 'reportRows');
  return { units: out, report: { kind, rows: built.rows, notes: [...REPORT_NOTES[kind], ...built.notes] } };
}

const byName = (a: ReportRow, b: ReportRow) =>
  String(a.cells.unit).localeCompare(String(b.cells.unit), 'pt-BR') ||
  String(a.cells.vaccine ?? a.cells.supplier).localeCompare(String(b.cells.vaccine ?? b.cells.supplier), 'pt-BR');

async function weeklyStockRows(ctx: RoutineContext): Promise<{ rows: ReportRow[]; notes: string[] }> {
  const { tx, units, now } = ctx;
  const ids = unitIdsOf(units);
  const nameOf = new Map(units.map((u) => [u.id, u.name]));
  const balances = await tx.$queryRaw<
    {
      unit_id: string;
      vaccine_id: string;
      vaccine: string;
      on_hand: number;
      reserved: number;
      blocked: number;
      expired: number;
      expiring30: number;
      value: string;
      unknown_cost_doses: number;
    }[]
  >`
    SELECT b.unit_id::text, p.vaccine_id::text, v.name AS vaccine,
           sum(b.on_hand)::int AS on_hand, sum(b.reserved)::int AS reserved, sum(b.blocked)::int AS blocked,
           coalesce(sum(b.on_hand) FILTER (WHERE l.expires_on < (${now}::timestamptz AT TIME ZONE u.timezone)::date), 0)::int AS expired,
           coalesce(sum(b.on_hand) FILTER (WHERE l.expires_on >= (${now}::timestamptz AT TIME ZONE u.timezone)::date
                                             AND l.expires_on <= (${now}::timestamptz AT TIME ZONE u.timezone)::date + 30), 0)::int AS expiring30,
           coalesce(sum(round(b.on_hand * round(c.per_dose, 4), 2)), 0)::text AS value,
           coalesce(sum(b.on_hand) FILTER (WHERE c.per_dose IS NULL), 0)::int AS unknown_cost_doses
      FROM stock_balances b
      JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
      JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
      JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id
      JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
      LEFT JOIN (${LOT_COST_SQL}) c ON c.lot_id = b.lot_id
     WHERE b.unit_id = ANY(${ids}::uuid[]) AND (b.on_hand > 0 OR b.reserved > 0 OR b.blocked > 0)
     GROUP BY b.unit_id, p.vaccine_id, v.name`;
  const plans = new Map((await loadPlans(tx, units, now)).map((p) => [`${p.unitId}:${p.vaccineId}`, p]));
  const pending = new Map(
    (await pendingByUnitVaccine(tx, ids, now)).filter((r) => r.doses > 0).map((r) => [`${r.unitId}:${r.vaccineId}`, r]),
  );
  const keys = new Set<string>([
    ...pending.keys(),
    ...balances.map((b) => `${b.unit_id}:${b.vaccine_id}`),
    ...[...plans.values()].filter((p) => stockLevelOf(p).inUse).map((p) => `${p.unitId}:${p.vaccineId}`),
  ]);
  const balanceOf = new Map(balances.map((b) => [`${b.unit_id}:${b.vaccine_id}`, b]));
  const rows: ReportRow[] = [];
  for (const key of keys) {
    const b = balanceOf.get(key);
    const p = plans.get(key);
    const [unitId] = key.split(':') as [string];
    const level = p ? stockLevelOf(p) : null;
    const pend = pending.get(key);
    const physical = (b?.on_hand ?? 0) + (pend?.doses ?? 0);
    const missing = (b?.unknown_cost_doses ?? 0) + (pend?.unknownCostDoses ?? 0);
    const cost = moneyToCents(b?.value ?? '0') + (pend?.costCents ?? 0n);
    const expired = p?.expired ?? b?.expired ?? 0;
    const status =
      physical === 0
        ? 'Zerado'
        : expired > 0
          ? 'Vencido com saldo'
          : pend && !b?.on_hand
            ? 'Cadastro pendente'
            : level?.outOfStock
              ? 'Indisponível'
              : level?.belowMinimum
                ? 'Abaixo do mínimo'
                : level?.aboveMaximum
                  ? 'Acima do máximo'
                  : level && level.ruptureInDays !== null && level.ruptureInDays <= 7
                    ? 'Pode faltar em 7 dias'
                    : pend
                      ? 'Cadastro pendente'
                      : 'Normal';
    rows.push({
      unitId,
      cells: {
        unit: nameOf.get(unitId) ?? '',
        vaccine: b?.vaccine ?? pend?.vaccineName ?? p?.vaccineName ?? '',
        onHand: physical,
        pendingRegistration: pend?.doses ?? 0,
        reserved: b?.reserved ?? 0,
        blocked: b?.blocked ?? 0,
        available: p?.free ?? 0,
        expiring30: b?.expiring30 ?? 0,
        expired,
        minimum: p && p.minimum > 0 ? p.minimum : null,
        maximum: p?.maximum ?? null,
        ruptureOn: level && level.ruptureInDays !== null ? p!.ruptureOn : null,
        status,
        unknownCostDoses: missing,
        stockValue: physical > 0 && missing === physical ? null : centsToMoney(cost),
      },
    });
  }
  rows.sort(byName);
  return { rows, notes: [] };
}

async function lossRows(ctx: RoutineContext): Promise<{ rows: ReportRow[]; notes: string[] }> {
  const { tx, units, period } = ctx;
  const nameOf = new Map(units.map((u) => [u.id, u.name]));
  const rows = await tx.$queryRaw<
    { unit_id: string; vaccine: string; reason: string | null; doses: number; value: string; missing: boolean }[]
  >`
    SELECT m.unit_id::text, v.name AS vaccine, m.reason, (-sum(m.on_hand_delta))::int AS doses,
           round(coalesce(sum(-m.on_hand_delta * c.per_dose), 0), 2)::text AS value,
           bool_or(c.per_dose IS NULL) AS missing
      FROM stock_movements m
      JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
      JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
      JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
      JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id
      LEFT JOIN (${LOT_COST_SQL}) c ON c.lot_id = m.lot_id
     WHERE m.unit_id = ANY(${unitIdsOf(units)}::uuid[]) AND m.kind = 'loss'
       AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.tenant_id = m.tenant_id AND r.reverses_id = m.id)
       AND (m.recorded_at AT TIME ZONE u.timezone)::date BETWEEN ${period.from}::date AND ${period.to}::date
     GROUP BY m.unit_id, v.name, m.reason`;
  const out = rows
    .filter((r) => r.doses !== 0)
    .map((r): ReportRow => ({
      unitId: r.unit_id,
      cells: {
        unit: nameOf.get(r.unit_id) ?? '',
        vaccine: r.vaccine,
        reason:
          (r.reason && STOCK_LOSS_REASON_LABELS[r.reason as StockLossReason]) ||
          (r.reason ? r.reason : 'Sem motivo informado'),
        doses: r.doses,
        value: r.value,
      },
    }))
    .sort((a, b) => byName(a, b) || String(a.cells.reason).localeCompare(String(b.cells.reason), 'pt-BR'));
  return {
    rows: out,
    notes: rows.some((r) => r.missing) ? ['Há perda de lote sem custo conhecido: ela entra no valor como zero.'] : [],
  };
}

async function profitabilityRows(ctx: RoutineContext): Promise<{ rows: ReportRow[]; notes: string[] }> {
  const { tx, units, period, intelligence } = ctx;
  const rows: ReportRow[] = [];
  for (const u of units) {
    const since = instantOf(period.from, '00:00', u.timezone);
    const until = instantOf(addDays(period.to, 1), '00:00', u.timezone);
    for (const r of await intelligence.realizedRows(tx, u, since, until)) {
      rows.push({
        unitId: u.id,
        cells: {
          unit: u.name,
          vaccine: r.vaccineName,
          doses: r.realized.doses,
          revenue: r.realized.revenue,
          cmv: r.realized.cmv,
          grossProfit: r.realized.grossProfit,
          grossMarginPct: r.realized.grossMarginPct,
          contributionMarginPct: r.realized.contributionMarginPct,
        },
      });
    }
  }
  rows.sort(byName);
  return { rows, notes: [] };
}

async function supplierRows(ctx: RoutineContext): Promise<{ rows: ReportRow[]; notes: string[] }> {
  const { tx, units, period } = ctx;
  const nameOf = new Map(units.map((u) => [u.id, u.name]));
  const rows = await tx.$queryRaw<
    {
      unit_id: string;
      supplier: string;
      vaccine: string;
      receipts: number;
      doses: number;
      total: string;
      per_dose: string | null;
    }[]
  >`
    SELECT r.unit_id::text, coalesce(s.trade_name, s.corporate_name) AS supplier, v.name AS vaccine,
           count(DISTINCT r.id)::int AS receipts, sum(ri.doses)::int AS doses,
           round(sum(ri.acquisition_cost), 2)::text AS total,
           round(sum(ri.acquisition_cost) / NULLIF(sum(ri.doses), 0), 2)::text AS per_dose
      FROM stock_receipt_items ri
      JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
      JOIN suppliers s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id
      JOIN vaccine_products p ON p.tenant_id = ri.tenant_id AND p.id = ri.product_id
      JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id
      JOIN units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
     WHERE r.unit_id = ANY(${unitIdsOf(units)}::uuid[]) AND r.reversed_at IS NULL AND NOT ri.is_bonus
       AND (r.received_at AT TIME ZONE u.timezone)::date BETWEEN ${period.from}::date AND ${period.to}::date
     GROUP BY r.unit_id, s.trade_name, s.corporate_name, v.name`;
  return {
    rows: rows
      .map((r): ReportRow => ({
        unitId: r.unit_id,
        cells: {
          unit: nameOf.get(r.unit_id) ?? '',
          supplier: r.supplier,
          vaccine: r.vaccine,
          receipts: r.receipts,
          doses: r.doses,
          total: r.total,
          perDose: r.per_dose,
        },
      }))
      .sort(
        (a, b) =>
          String(a.cells.unit).localeCompare(String(b.cells.unit), 'pt-BR') ||
          String(a.cells.supplier).localeCompare(String(b.cells.supplier), 'pt-BR') ||
          String(a.cells.vaccine).localeCompare(String(b.cells.vaccine), 'pt-BR'),
      ),
    notes: [],
  };
}

export const reportLabelOf = (kind: StockScheduledReportKind) => STOCK_SCHEDULED_REPORT_CATALOG[kind].label;
