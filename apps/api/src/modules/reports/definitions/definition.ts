import {
  APPLICATION_DOSE_LABELS,
  CASH_SESSION_STATUS_LABELS,
  REPORT_DOSE_ORIGIN_LABELS,
  REPORT_GROUP_COLUMNS,
  type ReportCell,
  type ReportCode,
  type ReportGroup,
  type ReportQueryParsed,
  STOCK_DISPOSAL_DESTINATION_LABELS,
  STOCK_LOSS_REASON_LABELS,
} from '@sl/contracts';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { type Sql, sql } from '../../../core/tenancy/sql.js';
import type { ScopeUnit } from '../report-scope.js';
import type { MeasureValue, RawResult } from '../report-table.js';

/** O que cada definição recebe para uma execução (o período atual ou o comparado). */
export interface ReportRunContext {
  readonly tx: TenantTransactionClient;
  readonly auth: RequestAuth;
  readonly units: readonly ScopeUnit[];
  readonly query: ReportQueryParsed & { readonly unitIds: string[] };
  /** O período desta execução; nulo no relatório sem período. */
  readonly period: { readonly from: string; readonly to: string } | null;
  readonly now: Date;
}

/** Uma definição de relatório na API (ADR-0021): a consulta e as regras dos totais. */
export interface ReportRunner {
  readonly code: ReportCode;
  run(ctx: ReportRunContext): Promise<RawResult>;
  readonly percentTotal?: (key: string, sums: Readonly<Record<string, MeasureValue>>) => number | null;
  readonly noTotal?: readonly string[];
}

/** Expressões SQL de um agrupamento: a chave da linha e as colunas de rótulo (na ordem de `REPORT_GROUP_COLUMNS`). */
export interface GroupSql {
  readonly key: Sql;
  readonly dims: readonly Sql[];
}

export const NULL_TEXT = sql`NULL::text`;
const MAX_DIMS = 4;

/** `k, d1, d2, d3, d4` para o SELECT (as colunas que faltam saem nulas). */
export function selectGroup(group: GroupSql): Sql {
  const dims = [...group.dims];
  while (dims.length < MAX_DIMS) dims.push(NULL_TEXT);
  const [d1, d2, d3, d4] = dims as [Sql, Sql, Sql, Sql];
  return sql`${group.key} AS k, ${d1} AS d1, ${d2} AS d2, ${d3} AS d3, ${d4} AS d4`;
}

/** `GROUP BY` da chave e das colunas de rótulo. */
export const GROUP_BY = sql`GROUP BY 1, 2, 3, 4, 5`;

/** Linha crua das consultas agrupadas. */
export interface GroupedRow {
  readonly k: string;
  readonly d1: string | null;
  readonly d2: string | null;
  readonly d3: string | null;
  readonly d4: string | null;
}

const LABELS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  dose: APPLICATION_DOSE_LABELS,
  origin: REPORT_DOSE_ORIGIN_LABELS,
  reason: STOCK_LOSS_REASON_LABELS,
  status: CASH_SESSION_STATUS_LABELS,
  // (ADR-0045 etapa 4) O destino do descarte.
  destination: STOCK_DISPOSAL_DESTINATION_LABELS,
};

/** As colunas de rótulo do agrupamento, com o rótulo pt-BR dos códigos (dose, origem, motivo, situação). */
export function dimsOf(group: ReportGroup, values: readonly (string | null)[]): Record<string, ReportCell> {
  return Object.fromEntries(
    REPORT_GROUP_COLUMNS[group].map((column, index) => {
      const value = values[index] ?? null;
      const labels = LABELS[column.key];
      return [column.key, value !== null && labels ? (labels[value] ?? value) : value];
    }),
  );
}

export const dimsOfRow = (group: ReportGroup, row: GroupedRow): Record<string, ReportCell> =>
  dimsOf(group, [row.d1, row.d2, row.d3, row.d4]);

/** Agrupamentos de tempo sobre uma coluna `timestamptz`, no fuso de cada unidade (`s.tz`). */
export const timeGroups = (column: Sql): Record<'day' | 'week' | 'month', GroupSql> => {
  const day = sql`to_char(${column} AT TIME ZONE s.tz, 'YYYY-MM-DD')`;
  const week = sql`to_char(date_trunc('week', ${column} AT TIME ZONE s.tz), 'YYYY-MM-DD')`;
  const month = sql`to_char(${column} AT TIME ZONE s.tz, 'YYYY-MM')`;
  return { day: { key: day, dims: [day] }, week: { key: week, dims: [week] }, month: { key: month, dims: [month] } };
};

export const UNIT_GROUP: GroupSql = { key: sql`s.unit_id::text`, dims: [sql`s.unit_name`] };
export const VACCINE_GROUP: GroupSql = { key: sql`v.id::text`, dims: [sql`v.name`] };
/** Lote na unidade: unidade, vacina, número e validade (o saldo é por unidade). */
export const LOT_GROUP = (unitColumn: Sql): GroupSql => ({
  key: sql`${unitColumn}::text || ':' || l.id::text`,
  dims: [sql`s.unit_name`, sql`v.name`, sql`l.lot_number`, sql`to_char(l.expires_on, 'YYYY-MM-DD')`],
});

/** Junta lote, produto e vacina a uma tabela com `lot_id`. */
export const LOT_JOINS = (alias: Sql, lotId: Sql) => sql`
  JOIN stock_lots l ON l.tenant_id = ${alias}.tenant_id AND l.id = ${lotId}
  JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
  JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id`;

/** Filtro opcional por vacina. */
export const vaccineFilter = (vaccineId: string | null) =>
  sql`(${vaccineId}::uuid IS NULL OR v.id = ${vaccineId}::uuid)`;

export const unsupportedGroup = (code: string, group: string): Error =>
  new Error(`Agrupamento ${group} sem consulta no relatório ${code}`);
