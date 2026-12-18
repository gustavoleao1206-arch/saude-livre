import { REPORT_MAX_ROWS, type ReportGroup, STOCK_LOSS_REASONS } from '@sl/contracts';
import { type Sql, sql } from '../../../core/tenancy/sql.js';
import {
  closingCostSql,
  CURRENT_COST_SQL,
  NO_CURRENT_COST_NOTE,
  NO_RECORDED_COST_NOTE,
} from '../../stock/stock-costs.js';
import { scopeSql } from '../report-scope.js';
import type { RawRow } from '../report-table.js';
import {
  dimsOf,
  dimsOfRow,
  GROUP_BY,
  type GroupedRow,
  type GroupSql,
  LOT_GROUP,
  LOT_JOINS,
  type ReportRunner,
  timeGroups,
  UNIT_GROUP,
  unsupportedGroup,
  VACCINE_GROUP,
  vaccineFilter,
  selectGroup,
} from './definition.js';

// ---------------------------------------------------------------- REL-02 movimento do estoque

/**
 * Tipos do razão que têm coluna própria; o resto (saldo inicial, ajustes, estornos de movimento e de aplicação,
 * devolução) é "Outros ajustes". O estorno de aplicação fica nos ajustes: a aplicação estornada pode ser de outro
 * período, e "Aplicado" com ela poderia ficar negativo.
 */
const OWN_COLUMN_KINDS = ['entry', 'consume', 'loss', 'transfer_in', 'transfer_out'];

const MOVEMENT_GROUPS: Partial<Record<ReportGroup, GroupSql>> = {
  vaccine: VACCINE_GROUP,
  lot: LOT_GROUP(sql`mv.unit_id`),
};

const NO_CLOSING_COST_NOTE =
  'Há dose no saldo final sem custo (sem custo informado, ou o período acaba antes do custo médio por CNPJ): ela entra a zero.';

interface MovementRow extends GroupedRow {
  opening: number;
  received: number;
  applied: number;
  losses: number;
  transfers: number;
  adjustments: number;
  closing: number;
  closing_cost: bigint;
  no_cost: boolean;
}

/**
 * REL-02: o razão do estoque (`on_hand_delta`) de cada lote na unidade. Saldo inicial = antes do início do período;
 * saldo final = até o fim; no meio, por tipo. A soma fecha: inicial + recebido − aplicado − perdas + transferências +
 * ajustes = final. Custo do saldo final pela média do CNPJ no fim do período (ADR-0053); as doses sem custo ficam fora.
 */
export const stockMovementReport: ReportRunner = {
  code: 'stock-movement',
  async run({ tx, units, query }) {
    const group = MOVEMENT_GROUPS[query.groupBy];
    if (!group) throw unsupportedGroup('stock-movement', query.groupBy);
    const inPeriod = sql`m.recorded_at >= s.start_at`;
    const rows = await tx.$queryRaw<MovementRow[]>`
      WITH s AS (${scopeSql(units)}),
           c AS (${closingCostSql(sql`SELECT unit_id, end_at FROM s`)}),
           mv AS (
             SELECT m.tenant_id, m.unit_id, m.lot_id,
                    coalesce(sum(m.on_hand_delta) FILTER (WHERE m.recorded_at < s.start_at), 0) AS opening,
                    coalesce(sum(m.on_hand_delta) FILTER (WHERE ${inPeriod} AND m.kind = 'entry'), 0) AS received,
                    coalesce(-sum(m.on_hand_delta) FILTER (WHERE ${inPeriod} AND m.kind = 'consume'), 0) AS applied,
                    coalesce(-sum(m.on_hand_delta) FILTER (WHERE ${inPeriod} AND m.kind = 'loss'), 0) AS losses,
                    coalesce(sum(m.on_hand_delta) FILTER (WHERE ${inPeriod} AND m.kind IN ('transfer_in', 'transfer_out')), 0) AS transfers,
                    coalesce(sum(m.on_hand_delta) FILTER (WHERE ${inPeriod} AND m.kind <> ALL (${OWN_COLUMN_KINDS}::text[])), 0) AS adjustments,
                    coalesce(sum(m.on_hand_delta), 0) AS closing,
                    count(*) FILTER (WHERE ${inPeriod} AND m.on_hand_delta <> 0) AS moves
               FROM stock_movements m
               JOIN s ON s.unit_id = m.unit_id AND m.recorded_at < s.end_at
              GROUP BY m.tenant_id, m.unit_id, m.lot_id
           )
      SELECT ${selectGroup(group)},
             sum(mv.opening)::int AS opening, sum(mv.received)::int AS received, sum(mv.applied)::int AS applied,
             sum(mv.losses)::int AS losses, sum(mv.transfers)::int AS transfers, sum(mv.adjustments)::int AS adjustments,
             sum(mv.closing)::int AS closing,
             coalesce(round(sum(c.costed * c.per_dose) * 100), 0)::bigint AS closing_cost,
             coalesce(bool_or(mv.closing > coalesce(c.costed, 0)), false) AS no_cost
        FROM mv
        JOIN s ON s.unit_id = mv.unit_id
        ${LOT_JOINS(sql`mv`, sql`mv.lot_id`)}
        LEFT JOIN c ON c.unit_id = mv.unit_id AND c.lot_id = mv.lot_id
       WHERE (mv.opening <> 0 OR mv.moves > 0) AND ${vaccineFilter(query.vaccineId)}
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    return {
      rows: rows.map((row) => ({
        key: row.k,
        dims: dimsOfRow(query.groupBy, row),
        measures: {
          opening: row.opening,
          received: row.received,
          applied: row.applied,
          losses: row.losses,
          transfers: row.transfers,
          adjustments: row.adjustments,
          closing: row.closing,
          closingCost: row.closing_cost,
        },
      })),
      notes: [
        'Aplicado: as doses consumidas no período. Outros ajustes: saldo inicial da implantação, ajustes de inventário, estornos (de movimento e de aplicação) e devoluções ao fornecedor.',
        ...(rows.some((row) => row.no_cost) ? [NO_CLOSING_COST_NOTE] : []),
      ],
    };
  },
};

// ---------------------------------------------------------------- REL-03 validade

interface ExpiryRow {
  unit_id: string;
  unit_name: string;
  vaccine_id: string;
  vaccine: string;
  lot_id: string;
  lot_number: string;
  expires_on: string;
  days_left: number;
  on_hand: number;
  cost: bigint;
  no_cost: boolean;
}

/** Até quantos dias à frente a validade entra no relatório. */
export const EXPIRY_HORIZON_DAYS = 90;

/**
 * REL-03: a foto de agora. Lotes com doses em mãos vencidos ou vencendo em até 90 dias (pelo "hoje" de cada unidade);
 * por vacina, nas faixas vencidas, até 30, 31 a 60 e 61 a 90 dias.
 */
export const expiryReport: ReportRunner = {
  code: 'expiry',
  noTotal: ['daysLeft'],
  async run({ tx, units, query }) {
    const lots = await tx.$queryRaw<ExpiryRow[]>`
      WITH s AS (${scopeSql(units)}),
           c AS (${CURRENT_COST_SQL})
      SELECT b.unit_id::text AS unit_id, s.unit_name, v.id::text AS vaccine_id, v.name AS vaccine, l.id::text AS lot_id,
             l.lot_number, to_char(l.expires_on, 'YYYY-MM-DD') AS expires_on, (l.expires_on - s.today)::int AS days_left,
             b.on_hand::int AS on_hand, round(c.costed * coalesce(c.per_dose, 0) * 100)::bigint AS cost,
             (c.uncosted > 0) AS no_cost
        FROM stock_balances b
        JOIN s ON s.unit_id = b.unit_id
        ${LOT_JOINS(sql`b`, sql`b.lot_id`)}
        JOIN c ON c.unit_id = b.unit_id AND c.lot_id = b.lot_id
       WHERE b.on_hand > 0 AND l.expires_on <= s.today + ${EXPIRY_HORIZON_DAYS}::int AND ${vaccineFilter(query.vaccineId)}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    const notes = lots.some((lot) => lot.no_cost) ? [NO_CURRENT_COST_NOTE] : [];
    if (query.groupBy === 'lot') {
      return {
        notes,
        rows: lots.map((lot) => ({
          key: `${lot.unit_id}:${lot.lot_id}`,
          dims: dimsOf('lot', [lot.unit_name, lot.vaccine, lot.lot_number, lot.expires_on]),
          measures: { daysLeft: lot.days_left, onHand: lot.on_hand, cost: lot.cost },
        })),
      };
    }
    const byVaccine = new Map<string, { name: string; buckets: number[]; cost: bigint }>();
    for (const lot of lots) {
      const entry = byVaccine.get(lot.vaccine_id) ?? { name: lot.vaccine, buckets: [0, 0, 0, 0], cost: 0n };
      const bucket = lot.days_left < 0 ? 0 : lot.days_left <= 30 ? 1 : lot.days_left <= 60 ? 2 : 3;
      entry.buckets[bucket]! += lot.on_hand;
      entry.cost += lot.cost;
      byVaccine.set(lot.vaccine_id, entry);
    }
    const rows: RawRow[] = [...byVaccine.entries()].map(([vaccineId, entry]) => ({
      key: vaccineId,
      dims: dimsOf('vaccine', [entry.name]),
      measures: {
        expired: entry.buckets[0]!,
        within30: entry.buckets[1]!,
        within60: entry.buckets[2]!,
        within90: entry.buckets[3]!,
        costAtRisk: entry.cost,
      },
    }));
    return { rows, notes };
  },
};

// ---------------------------------------------------------------- REL-04 perdas

/** O motivo gravado, ou "Outro" se não for do catálogo. */
const reasonOf = (column: Sql) =>
  sql`CASE WHEN ${column} = ANY (${[...STOCK_LOSS_REASONS]}::text[]) THEN ${column} ELSE 'other' END`;

const lossGroups = (time: Sql, reason: Sql, unitColumn: Sql): Partial<Record<ReportGroup, GroupSql>> => ({
  reason: { key: reasonOf(reason), dims: [reasonOf(reason)] },
  vaccine: VACCINE_GROUP,
  lot: LOT_GROUP(unitColumn),
  unit: UNIT_GROUP,
  month: timeGroups(time).month,
  // (ADR-0045 etapa 4) O fornecedor do primeiro recebimento do lote; sem recebimento, "Não atribuível".
  supplier: { key: sql`coalesce(sup.id::text, 'none')`, dims: [sql`coalesce(sup.name, 'Não atribuível')`] },
});

/** O fornecedor do primeiro recebimento (não estornado) do lote `l`. */
const SUPPLIER_JOIN = sql`
  LEFT JOIN LATERAL (
    SELECT su.id, coalesce(su.trade_name, su.corporate_name) AS name
      FROM stock_receipt_item_lots il
      JOIN stock_receipt_items ri ON ri.tenant_id = il.tenant_id AND ri.id = il.receipt_item_id
      JOIN stock_receipts rc ON rc.tenant_id = ri.tenant_id AND rc.id = ri.receipt_id
      JOIN suppliers su ON su.tenant_id = rc.tenant_id AND su.id = rc.supplier_id
     WHERE il.tenant_id = l.tenant_id AND il.lot_id = l.id AND rc.reversed_at IS NULL
     ORDER BY rc.received_at, rc.id
     LIMIT 1) sup ON true`;

const reasonFilter = (reason: Sql, lossReason: string | null) =>
  sql`(${lossReason}::text IS NULL OR ${reasonOf(reason)} = ${lossReason}::text)`;

/**
 * REL-04: perdas aprovadas no período (movimentos `loss` do razão: as lançadas no estoque e o produto descartado no
 * estorno da aplicação), em doses e no custo gravado em cada uma; e as doses dos pedidos de perda feitos no período que ainda esperam
 * aprovação.
 */
export const lossesReport: ReportRunner = {
  code: 'losses',
  async run({ tx, units, query }) {
    const approvedGroup = lossGroups(sql`m.recorded_at`, sql`m.reason`, sql`m.unit_id`)[query.groupBy];
    const pendingGroup = lossGroups(sql`r.requested_at`, sql`r.loss_reason`, sql`r.unit_id`)[query.groupBy];
    if (!approvedGroup || !pendingGroup) throw unsupportedGroup('losses', query.groupBy);
    const approved = await tx.$queryRaw<(GroupedRow & { doses: number; cost: bigint; no_cost: boolean })[]>`
      WITH s AS (${scopeSql(units)})
      SELECT ${selectGroup(approvedGroup)},
             (-sum(m.on_hand_delta))::int AS doses,
             round(sum(coalesce(m.total_cost, 0)) * 100)::bigint AS cost,
             coalesce(bool_or(coalesce(m.uncosted_doses, 1) > 0), false) AS no_cost
        FROM stock_movements m
        JOIN s ON s.unit_id = m.unit_id AND m.recorded_at >= s.start_at AND m.recorded_at < s.end_at
        ${LOT_JOINS(sql`m`, sql`m.lot_id`)}
        ${SUPPLIER_JOIN}
       WHERE m.kind = 'loss' AND ${vaccineFilter(query.vaccineId)} AND ${reasonFilter(sql`m.reason`, query.lossReason)}
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    // As linhas do pedido guardam o lote em `lotId` (`RequestLine` em stock-ops.service.ts).
    const pending = await tx.$queryRaw<(GroupedRow & { doses: number })[]>`
      WITH s AS (${scopeSql(units)})
      SELECT ${selectGroup(pendingGroup)}, sum((ln ->> 'doses')::int)::int AS doses
        FROM stock_requests r
        JOIN s ON s.unit_id = r.unit_id AND r.requested_at >= s.start_at AND r.requested_at < s.end_at
        CROSS JOIN LATERAL jsonb_array_elements(r.lines) AS ln
        ${LOT_JOINS(sql`r`, sql`(ln ->> 'lotId')::uuid`)}
        ${SUPPLIER_JOIN}
       WHERE r.kind = 'loss' AND r.status = 'pending' AND ${vaccineFilter(query.vaccineId)}
         AND ${reasonFilter(sql`r.loss_reason`, query.lossReason)}
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    const rows = new Map<string, RawRow & { measures: Record<string, number | bigint> }>();
    for (const row of approved) {
      rows.set(row.k, {
        key: row.k,
        dims: dimsOfRow(query.groupBy, row),
        measures: { approvedDoses: row.doses, approvedCost: row.cost, pendingDoses: 0 },
      });
    }
    for (const row of pending) {
      const found = rows.get(row.k);
      if (found) found.measures.pendingDoses = row.doses;
      else
        rows.set(row.k, {
          key: row.k,
          dims: dimsOfRow(query.groupBy, row),
          measures: { approvedDoses: 0, approvedCost: 0n, pendingDoses: row.doses },
        });
    }
    return {
      rows: [...rows.values()],
      notes: approved.some((row) => row.no_cost) ? [NO_RECORDED_COST_NOTE] : [],
    };
  },
};
