import { addDays, dayCapacity, daysFrom, REPORT_MAX_ROWS, type ReportGroup, weekdayOf } from '@sl/contracts';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { sql } from '../../../core/tenancy/sql.js';
import { unitsWith } from '../../purchases/purchase-rules.js';
import { exceptionsBetween, loadSchedule } from '../../appointments/schedule.service.js';
import { type ScopeUnit, scopeSql } from '../report-scope.js';
import { type MeasureValue, percentOf, type RawRow } from '../report-table.js';
import {
  dimsOf,
  dimsOfRow,
  GROUP_BY,
  type GroupedRow,
  type GroupSql,
  type ReportRunner,
  selectGroup,
  timeGroups,
  UNIT_GROUP,
  unsupportedGroup,
  VACCINE_GROUP,
  vaccineFilter,
} from './definition.js';

// ---------------------------------------------------------------- REL-01 doses aplicadas

const ORIGIN = sql`CASE WHEN i.item_kind = 'package' THEN 'package' WHEN sa.customer_kind = 'company' THEN 'company' ELSE 'single' END`;

const APPLIED_GROUPS: Partial<Record<ReportGroup, GroupSql>> = {
  vaccine: VACCINE_GROUP,
  vaccine_dose: { key: sql`v.id::text || ':' || a.dose`, dims: [sql`v.name`, sql`a.dose`] },
  vaccinator: { key: sql`a.applied_by::text`, dims: [sql`u.name`] },
  unit: UNIT_GROUP,
  origin: { key: ORIGIN, dims: [ORIGIN] },
  ...timeGroups(sql`a.applied_at`),
};

/**
 * REL-01: aplicações no período (data da aplicação, no fuso da unidade). "Aplicadas" sem as estornadas; "Estornadas":
 * aplicadas no período e estornadas depois. Origem: o item da venda é pacote; a venda é de empresa; o resto.
 */
export const appliedDosesReport: ReportRunner = {
  code: 'applied-doses',
  async run({ tx, units, query }) {
    const group = APPLIED_GROUPS[query.groupBy];
    if (!group) throw unsupportedGroup('applied-doses', query.groupBy);
    const rows = await tx.$queryRaw<(GroupedRow & { applied: number; reversed: number })[]>`
      WITH s AS (${scopeSql(units)})
      SELECT ${selectGroup(group)},
             count(*) FILTER (WHERE a.reversed_at IS NULL)::int AS applied,
             count(*) FILTER (WHERE a.reversed_at IS NOT NULL)::int AS reversed
        FROM vaccine_applications a
        JOIN s ON s.unit_id = a.unit_id AND a.applied_at >= s.start_at AND a.applied_at < s.end_at
        JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
        JOIN users u ON u.tenant_id = a.tenant_id AND u.id = a.applied_by
        JOIN dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
        JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
        JOIN sales sa ON sa.tenant_id = e.tenant_id AND sa.id = e.sale_id
       WHERE ${vaccineFilter(query.vaccineId)}
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    return {
      rows: rows.map((row) => ({
        key: row.k,
        dims: dimsOfRow(query.groupBy, row),
        measures: { applied: row.applied, reversed: row.reversed },
      })),
    };
  },
};

// ---------------------------------------------------------------- REL-05 agenda

const APPOINTMENT_GROUPS: Partial<Record<ReportGroup, GroupSql>> = {
  unit: UNIT_GROUP,
  ...timeGroups(sql`a.starts_at`),
};

/** A chave e o rótulo do grupo de um dia da unidade (o mesmo formato das chaves de `timeGroups` e `UNIT_GROUP`). */
function dayGroupKey(group: ReportGroup, unit: ScopeUnit, date: string): { key: string; dims: (string | null)[] } {
  if (group === 'unit') return { key: unit.id, dims: [unit.name] };
  const key = group === 'week' ? addDays(date, 1 - weekdayOf(date)) : group === 'month' ? date.slice(0, 7) : date;
  return { key, dims: [key] };
}

/**
 * (0.46.0, A5) As vagas que a grade oferece em cada grupo do período: a grade e as exceções de HOJE de cada unidade,
 * dia a dia (se a grade mudou, os dias passados usam a nova). Unidade sem grade própria usa o horário padrão da rede
 * (ADR-0044); domingo e feriado não oferecem vaga.
 */
async function capacityByGroup(
  tx: TenantTransactionClient,
  units: readonly ScopeUnit[],
  period: { readonly from: string; readonly to: string } | null,
  group: ReportGroup,
): Promise<Map<string, { capacity: number; dims: (string | null)[] }>> {
  const out = new Map<string, { capacity: number; dims: (string | null)[] }>();
  if (!period) return out;
  for (const unit of units) {
    const schedule = await loadSchedule(tx, unit.id);
    const exceptions = await exceptionsBetween(tx, unit.id, period.from, period.to);
    for (let i = 0; i <= daysFrom(period.from, period.to); i += 1) {
      const date = addDays(period.from, i);
      const capacity = dayCapacity(schedule, date, exceptions.get(date) ?? null, unit);
      if (capacity === 0) continue;
      const { key, dims } = dayGroupKey(group, unit, date);
      const current = out.get(key) ?? { capacity: 0, dims };
      current.capacity += capacity;
      out.set(key, current);
    }
  }
  return out;
}

/**
 * REL-05: agendamentos com início no período. "Agendados" sem os remarcados (o novo agendamento conta); atendidos =
 * chegou ou atendido; em aberto = agendado ou confirmado; taxa de falta = faltas ÷ (atendidos + faltas).
 *
 * (0.46.0, A5) Vagas usadas = os horários que ocupam vaga (todos menos cancelado e remarcado); confirmados = desses, os
 * que foram confirmados; taxa de confirmação = confirmados ÷ vagas usadas; ocupação = vagas usadas ÷ vagas oferecidas
 * (`capacityByGroup`). O grupo sem nenhum horário mas com vagas oferecidas também aparece, com a ocupação zero.
 */
export const appointmentsReport: ReportRunner = {
  code: 'appointments',
  async run({ tx, units, query, period }) {
    const group = APPOINTMENT_GROUPS[query.groupBy];
    if (!group) throw unsupportedGroup('appointments', query.groupBy);
    const rows = await tx.$queryRaw<
      (GroupedRow & {
        scheduled: number;
        attended: number;
        no_show: number;
        cancelled: number;
        rescheduled: number;
        open: number;
        occupied: number;
        confirmed: number;
      })[]
    >`
      WITH s AS (${scopeSql(units)})
      SELECT ${selectGroup(group)},
             count(*) FILTER (WHERE a.status <> 'rescheduled')::int AS scheduled,
             count(*) FILTER (WHERE a.status IN ('arrived', 'in_service', 'completed'))::int AS attended,
             count(*) FILTER (WHERE a.status = 'no_show')::int AS no_show,
             count(*) FILTER (WHERE a.status = 'cancelled')::int AS cancelled,
             count(*) FILTER (WHERE a.status = 'rescheduled')::int AS rescheduled,
             count(*) FILTER (WHERE a.status IN ('scheduled', 'confirmed'))::int AS open,
             -- (M07c) Só quem ocupa horário conta na vaga.
             count(*) FILTER (WHERE a.status NOT IN ('cancelled', 'rescheduled') AND a.slotted)::int AS occupied,
             count(*) FILTER (
               WHERE a.status NOT IN ('cancelled', 'rescheduled') AND a.slotted AND a.confirmed_at IS NOT NULL
             )::int AS confirmed
        FROM appointments a
        JOIN s ON s.unit_id = a.unit_id AND a.starts_at >= s.start_at AND a.starts_at < s.end_at
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    const capacity = await capacityByGroup(tx, units, period, query.groupBy);
    const measures = (
      row: Omit<(typeof rows)[number], keyof GroupedRow>,
      offered: number,
    ): Record<string, MeasureValue> => ({
      scheduled: row.scheduled,
      attended: row.attended,
      noShow: row.no_show,
      cancelled: row.cancelled,
      rescheduled: row.rescheduled,
      open: row.open,
      noShowRate: percentOf(row.no_show, row.attended + row.no_show),
      confirmed: row.confirmed,
      confirmationRate: percentOf(row.confirmed, row.occupied),
      capacity: offered,
      occupied: row.occupied,
      occupancyRate: percentOf(row.occupied, offered),
    });
    const seen = new Set(rows.map((row) => row.k));
    const empty = {
      scheduled: 0,
      attended: 0,
      no_show: 0,
      cancelled: 0,
      rescheduled: 0,
      open: 0,
      occupied: 0,
      confirmed: 0,
    };
    return {
      rows: [
        ...rows.map((row) => ({
          key: row.k,
          dims: dimsOfRow(query.groupBy, row),
          measures: measures(row, capacity.get(row.k)?.capacity ?? 0),
        })),
        ...[...capacity.entries()]
          .filter(([key]) => !seen.has(key))
          .map(([key, offered]) => ({
            key,
            dims: dimsOf(query.groupBy, offered.dims),
            measures: measures(empty, offered.capacity),
          })),
      ],
    };
  },
  percentTotal: (key, sums) => {
    const n = (k: string) => Number(sums[k] ?? 0);
    if (key === 'noShowRate') return percentOf(n('noShow'), n('attended') + n('noShow'));
    if (key === 'confirmationRate') return percentOf(n('confirmed'), n('occupied'));
    if (key === 'occupancyRate') return percentOf(n('occupied'), n('capacity'));
    return null;
  },
};

// ---------------------------------------------------------------- REL-06 sessões de caixa

/** Sessão ainda em uso: os valores só aparecem depois da contagem do fechamento (decisão 20, contagem cega). */
const IN_USE = new Set(['opening_review', 'open', 'recount']);

interface SessionRow {
  id: string;
  unit_id: string;
  unit_name: string;
  business_date: string;
  register: string;
  operator_id: string;
  operator: string;
  status: string;
  opening_counted: bigint;
  closing_counted: bigint | null;
  closing_expected: bigint | null;
  difference: bigint | null;
  cash_received: bigint;
  other_received: bigint;
  cash_refunds: bigint;
  withdrawals: bigint;
  supplies: bigint;
  expenses: bigint;
  incomes: bigint;
}

const SESSION_MONEY = [
  'cash_received',
  'other_received',
  'cash_refunds',
  'withdrawals',
  'supplies',
  'expenses',
  'incomes',
  'closing_counted',
] as const;
const SESSION_KEYS: Record<(typeof SESSION_MONEY)[number], string> = {
  cash_received: 'cashReceived',
  other_received: 'otherReceived',
  cash_refunds: 'cashRefunds',
  withdrawals: 'withdrawals',
  supplies: 'supplies',
  expenses: 'expenses',
  incomes: 'incomes',
  closing_counted: 'closingCounted',
};

const sumOrNull = (values: readonly (bigint | null)[]): bigint | null =>
  values.some((value) => value === null) ? null : values.reduce<bigint>((acc, value) => acc + (value ?? 0n), 0n);

/**
 * REL-06: sessões com o dia do caixa no período. Os estornos aprovados no caixa (despesa, receita extra, sangria) e as
 * transferências canceladas não contam. O esperado e a diferença só para quem confere o caixa na unidade
 * (`sales.approve` ou `finance.read`; S1). Sessão em uso: só o fundo contado.
 */
export const cashSessionsReport: ReportRunner = {
  code: 'cash-sessions',
  async run({ tx, auth, units, period, query }) {
    if (!period) throw new Error('cash-sessions exige período');
    const reviewer = new Set([
      ...unitsWith(auth.grants, auth.units, 'sales.approve'),
      ...unitsWith(auth.grants, auth.units, 'finance.read'),
    ]);
    const sessions = await tx.$queryRaw<SessionRow[]>`
      WITH s AS (${scopeSql(units)})
      SELECT cs.id::text AS id, cs.unit_id::text AS unit_id, s.unit_name, to_char(cs.business_date, 'YYYY-MM-DD') AS business_date,
             fa.name AS register, cs.operator_id::text AS operator_id, u.name AS operator, cs.status,
             round(cs.opening_counted * 100)::bigint AS opening_counted,
             round(cs.closing_counted * 100)::bigint AS closing_counted,
             round(cs.closing_expected * 100)::bigint AS closing_expected,
             round(cs.difference * 100)::bigint AS difference,
             (SELECT round(coalesce(sum(p.amount), 0) * 100)::bigint FROM sale_payments p
               WHERE p.tenant_id = cs.tenant_id AND p.session_id = cs.id AND p.corrected_at IS NULL AND p.method = 'cash') AS cash_received,
             (SELECT round(coalesce(sum(p.amount), 0) * 100)::bigint FROM sale_payments p
               WHERE p.tenant_id = cs.tenant_id AND p.session_id = cs.id AND p.corrected_at IS NULL AND p.method <> 'cash') AS other_received,
             (SELECT round(coalesce(sum(r.amount), 0) * 100)::bigint FROM sale_refunds r
               WHERE r.tenant_id = cs.tenant_id AND r.session_id = cs.id AND r.status = 'done' AND r.method = 'cash') AS cash_refunds,
             (SELECT round(coalesce(sum(t.amount), 0) * 100)::bigint FROM finance_transfers t
               WHERE t.tenant_id = cs.tenant_id AND t.session_id = cs.id AND t.kind = 'cash_withdrawal' AND t.status <> 'cancelled'
                 AND NOT EXISTS (SELECT 1 FROM cash_reversal_requests q
                                  WHERE q.tenant_id = t.tenant_id AND q.transfer_id = t.id AND q.status = 'approved')) AS withdrawals,
             (SELECT round(coalesce(sum(t.amount), 0) * 100)::bigint FROM finance_transfers t
               WHERE t.tenant_id = cs.tenant_id AND t.session_id = cs.id AND t.kind = 'cash_supply' AND t.status = 'done') AS supplies,
             (SELECT round(coalesce(sum(x.amount), 0) * 100)::bigint FROM cash_expenses x
               WHERE x.tenant_id = cs.tenant_id AND x.session_id = cs.id
                 AND NOT EXISTS (SELECT 1 FROM cash_reversal_requests q
                                  WHERE q.tenant_id = x.tenant_id AND q.expense_id = x.id AND q.status = 'approved')) AS expenses,
             (SELECT round(coalesce(sum(x.amount), 0) * 100)::bigint FROM cash_incomes x
               WHERE x.tenant_id = cs.tenant_id AND x.session_id = cs.id
                 AND NOT EXISTS (SELECT 1 FROM cash_reversal_requests q
                                  WHERE q.tenant_id = x.tenant_id AND q.income_id = x.id AND q.status = 'approved')) AS incomes
        FROM cash_sessions cs
        JOIN s ON s.unit_id = cs.unit_id
        JOIN finance_accounts fa ON fa.tenant_id = cs.tenant_id AND fa.id = cs.account_id
        JOIN users u ON u.tenant_id = cs.tenant_id AND u.id = cs.operator_id
       WHERE cs.business_date BETWEEN ${period.from}::date AND ${period.to}::date
       ORDER BY cs.business_date, s.unit_name, cs.opened_at
       LIMIT ${REPORT_MAX_ROWS + 1}`;

    const notes: string[] = [];
    if (sessions.some((session) => IN_USE.has(session.status)))
      notes.push('Sessões em uso aparecem só com o fundo contado: os valores vêm depois da contagem do fechamento.');
    if (sessions.some((session) => !reviewer.has(session.unit_id)))
      notes.push('O esperado e a diferença aparecem só para quem confere o caixa da unidade.');

    if (query.groupBy === 'session') {
      const rows: RawRow[] = sessions.map((session) => {
        const inUse = IN_USE.has(session.status);
        const reviewed = reviewer.has(session.unit_id) && !inUse;
        const measures: Record<string, MeasureValue> = { openingCounted: session.opening_counted };
        for (const column of SESSION_MONEY) measures[SESSION_KEYS[column]] = inUse ? null : session[column];
        measures.closingExpected = reviewed ? session.closing_expected : null;
        measures.difference = reviewed ? session.difference : null;
        return {
          key: session.id,
          dims: dimsOf('session', [
            session.unit_name,
            session.business_date,
            session.register,
            session.operator,
            session.status,
          ]),
          measures,
        };
      });
      return { rows, notes };
    }

    // Por operador: só as sessões contadas no fechamento.
    notes.push('Por operador: só as sessões já contadas no fechamento.');
    const byOperator = new Map<string, SessionRow[]>();
    for (const session of sessions.filter((s) => !IN_USE.has(s.status))) {
      byOperator.set(session.operator_id, [...(byOperator.get(session.operator_id) ?? []), session]);
    }
    const rows: RawRow[] = [...byOperator.entries()].map(([operatorId, list]) => {
      const reviewed = list.every((session) => reviewer.has(session.unit_id));
      return {
        key: operatorId,
        dims: dimsOf('operator', [list[0]!.operator]),
        measures: {
          sessions: list.length,
          cashReceived: sumOrNull(list.map((session) => session.cash_received)),
          otherReceived: sumOrNull(list.map((session) => session.other_received)),
          expenses: sumOrNull(list.map((session) => session.expenses)),
          incomes: sumOrNull(list.map((session) => session.incomes)),
          difference: reviewed ? list.reduce((acc, session) => acc + (session.difference ?? 0n), 0n) : null,
          sessionsWithDifference: reviewed ? list.filter((session) => (session.difference ?? 0n) !== 0n).length : null,
        },
      };
    });
    return { rows, notes };
  },
};
