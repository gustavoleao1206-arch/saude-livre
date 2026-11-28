import { REPORT_MAX_ROWS, type ReportGroup } from '@sl/contracts';
import { sql } from '../../../core/tenancy/sql.js';
import { unitsWith } from '../../purchases/purchase-rules.js';
import { scopeSql } from '../report-scope.js';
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

/**
 * REL-05: agendamentos com início no período. "Agendados" sem os remarcados (o novo agendamento conta); atendidos =
 * chegou ou atendido; em aberto = agendado ou confirmado; taxa de falta = faltas ÷ (atendidos + faltas).
 */
export const appointmentsReport: ReportRunner = {
  code: 'appointments',
  async run({ tx, units, query }) {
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
      })[]
    >`
      WITH s AS (${scopeSql(units)})
      SELECT ${selectGroup(group)},
             count(*) FILTER (WHERE a.status <> 'rescheduled')::int AS scheduled,
             count(*) FILTER (WHERE a.status IN ('arrived', 'completed'))::int AS attended,
             count(*) FILTER (WHERE a.status = 'no_show')::int AS no_show,
             count(*) FILTER (WHERE a.status = 'cancelled')::int AS cancelled,
             count(*) FILTER (WHERE a.status = 'rescheduled')::int AS rescheduled,
             count(*) FILTER (WHERE a.status IN ('scheduled', 'confirmed'))::int AS open
        FROM appointments a
        JOIN s ON s.unit_id = a.unit_id AND a.starts_at >= s.start_at AND a.starts_at < s.end_at
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    return {
      rows: rows.map((row) => ({
        key: row.k,
        dims: dimsOfRow(query.groupBy, row),
        measures: {
          scheduled: row.scheduled,
          attended: row.attended,
          noShow: row.no_show,
          cancelled: row.cancelled,
          rescheduled: row.rescheduled,
          open: row.open,
          noShowRate: percentOf(row.no_show, row.attended + row.no_show),
        },
      })),
    };
  },
  percentTotal: (key, sums) =>
    key === 'noShowRate'
      ? percentOf(Number(sums.noShow ?? 0), Number(sums.attended ?? 0) + Number(sums.noShow ?? 0))
      : null,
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
