import { addDays, instantOf, localDateTimeOf } from '@sl/contracts';
import type { AccessibleUnit } from '../../core/auth/request-auth.js';
import { type Sql, sql } from '../../core/tenancy/sql.js';

/** Unidade do relatório com o período em instantes do fuso dela e o "hoje" local. */
export interface ScopeUnit {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
  /** UF e cidade da unidade: os feriados da agenda (ADR-0044). */
  readonly uf: string;
  readonly city: string;
  /** Início do período (00:00 local de `from`); sem período, o agora. */
  readonly startAt: Date;
  /** Fim exclusivo do período (00:00 local do dia seguinte a `to`); sem período, o agora. */
  readonly endAt: Date;
  /** A data local de hoje na unidade. */
  readonly today: string;
}

/** As unidades do relatório com o período de cada uma no próprio fuso (seção 16.4). */
export function scopeUnits(
  units: readonly AccessibleUnit[],
  period: { readonly from: string; readonly to: string } | null,
  now: Date,
): ScopeUnit[] {
  return units.map((unit) => ({
    id: unit.id,
    name: unit.name,
    timezone: unit.timezone,
    uf: unit.uf,
    city: unit.city,
    startAt: period ? instantOf(period.from, '00:00', unit.timezone) : now,
    endAt: period ? instantOf(addDays(period.to, 1), '00:00', unit.timezone) : now,
    today: localDateTimeOf(now, unit.timezone).date,
  }));
}

/**
 * A tabela `s(unit_id, unit_name, tz, start_at, end_at, today)` das unidades do relatório, para o `WITH` das
 * consultas: cada linha casa com o período no fuso da própria unidade, e o índice por unidade e data é usado.
 */
export function scopeSql(units: readonly ScopeUnit[]): Sql {
  return sql`
    SELECT * FROM unnest(
      ${units.map((u) => u.id)}::uuid[],
      ${units.map((u) => u.name)}::text[],
      ${units.map((u) => u.timezone)}::text[],
      ${units.map((u) => u.startAt.toISOString())}::timestamptz[],
      ${units.map((u) => u.endAt.toISOString())}::timestamptz[],
      ${units.map((u) => u.today)}::date[]
    ) AS s(unit_id, unit_name, tz, start_at, end_at, today)`;
}

/** Custo médio por dose de cada lote, ponderado pelos recebimentos dele (o mesmo do painel; seção 16.6). */
export const LOT_COST_SQL = sql`
  SELECT ril.lot_id, sum(ril.doses * ri.unit_cost_per_dose) / NULLIF(sum(ril.doses), 0) AS per_dose
    FROM stock_receipt_item_lots ril
    JOIN stock_receipt_items ri ON ri.tenant_id = ril.tenant_id AND ri.id = ril.receipt_item_id
   GROUP BY ril.lot_id`;

export const NO_COST_NOTE = 'Lotes sem custo de entrada (saldo inicial ou bonificação) entram a zero.';
