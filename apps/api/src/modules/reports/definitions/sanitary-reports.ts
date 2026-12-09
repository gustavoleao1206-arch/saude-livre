import {
  REPORT_MAX_ROWS,
  type ReportGroup,
  STOCK_BLOCK_ORIGIN_LABELS,
  type StockBlockOrigin,
  STOCK_QUARANTINE_REASON_LABELS,
  type StockQuarantineReason,
} from '@sl/contracts';
import { sql } from '../../../core/tenancy/sql.js';
import { LOT_COST_SQL, NO_COST_NOTE, scopeSql } from '../report-scope.js';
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
  selectGroup,
  timeGroups,
  UNIT_GROUP,
  unsupportedGroup,
  VACCINE_GROUP,
  vaccineFilter,
} from './definition.js';

/*
 * Relatórios sanitários (ADR-0045 etapa 4, seção 43): o que a equipe registrou, nunca um sensor. A leitura de
 * temperatura corrigida sai (vale a correção), como na tela da cadeia de frio.
 */

/** Temperatura com uma casa e vírgula (pt-BR). */
const celsius = (value: string | null): string | null => (value === null ? null : value.replace('.', ','));

const NOT_CORRECTED = sql`NOT EXISTS (
  SELECT 1 FROM temperature_readings c WHERE c.tenant_id = t.tenant_id AND c.corrects_id = t.id)`;

const EQUIPMENT_GROUP: GroupSql = { key: sql`e.id::text`, dims: [sql`s.unit_name`, sql`e.name`] };

// ---------------------------------------------------------------- mapa de temperatura

interface TemperatureRow extends GroupedRow {
  readings: number;
  lowest: string | null;
  highest: string | null;
  out_of_range: number;
  range: string | null;
  recorded_by: string | null;
  days_without: number | null;
}

export const temperatureLogReport: ReportRunner = {
  code: 'temperature-log',
  noTotal: ['lowestC', 'highestC'],
  async run({ tx, units, query }) {
    const day = sql`to_char(t.measured_at AT TIME ZONE s.tz, 'YYYY-MM-DD')`;
    if (query.groupBy === 'equipment') {
      // O equipamento é a base: o que não teve leitura no período aparece com os dias sem leitura.
      const rows = await tx.$queryRaw<TemperatureRow[]>`
        WITH s AS (${scopeSql(units)})
        SELECT ${selectGroup(EQUIPMENT_GROUP)},
               count(t.id)::int AS readings,
               min(coalesce(t.min_c, t.current_c))::text AS lowest,
               max(coalesce(t.max_c, t.current_c))::text AS highest,
               (count(t.id) FILTER (WHERE t.out_of_range))::int AS out_of_range,
               (e.min_c::text || ' a ' || e.max_c::text) AS range,
               greatest(0,
                 (least((s.end_at AT TIME ZONE s.tz)::date - 1, s.today)
                   - greatest((s.start_at AT TIME ZONE s.tz)::date, (e.created_at AT TIME ZONE s.tz)::date) + 1)
                 - count(DISTINCT ${day}))::int AS days_without
          FROM cold_equipments e
          JOIN s ON s.unit_id = e.unit_id
          LEFT JOIN temperature_readings t ON t.tenant_id = e.tenant_id AND t.equipment_id = e.id
               AND t.measured_at >= s.start_at AND t.measured_at < s.end_at AND ${NOT_CORRECTED}
         WHERE e.status = 'active' OR t.id IS NOT NULL
         GROUP BY 1, 2, 3, 4, 5, e.min_c, e.max_c, s.end_at, s.start_at, s.tz, s.today, e.created_at
         LIMIT ${REPORT_MAX_ROWS + 1}`;
      return {
        rows: rows.map((r) => ({
          key: r.k,
          dims: dimsOfRow('equipment', r),
          measures: { readings: r.readings, daysWithoutReading: r.days_without, outOfRange: r.out_of_range },
          text: { lowestC: celsius(r.lowest), highestC: celsius(r.highest), range: celsius(r.range) },
        })),
      };
    }
    const group: GroupSql | undefined =
      query.groupBy === 'equipment_day'
        ? { key: sql`e.id::text || ':' || ${day}`, dims: [sql`s.unit_name`, sql`e.name`, day] }
        : query.groupBy === 'month'
          ? timeGroups(sql`t.measured_at`).month
          : undefined;
    if (!group) throw unsupportedGroup('temperature-log', query.groupBy);
    const rows = await tx.$queryRaw<TemperatureRow[]>`
      WITH s AS (${scopeSql(units)})
      SELECT ${selectGroup(group)},
             count(t.id)::int AS readings,
             min(coalesce(t.min_c, t.current_c))::text AS lowest,
             max(coalesce(t.max_c, t.current_c))::text AS highest,
             (count(t.id) FILTER (WHERE t.out_of_range))::int AS out_of_range,
             min(t.range_min_c::text || ' a ' || t.range_max_c::text) AS range,
             string_agg(DISTINCT u.name, ', ') AS recorded_by
        FROM temperature_readings t
        JOIN s ON s.unit_id = t.unit_id AND t.measured_at >= s.start_at AND t.measured_at < s.end_at
        JOIN cold_equipments e ON e.tenant_id = t.tenant_id AND e.id = t.equipment_id
        LEFT JOIN users u ON u.id = t.recorded_by
       WHERE ${NOT_CORRECTED}
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    return {
      rows: rows.map((r) => ({
        key: r.k,
        dims: dimsOfRow(query.groupBy, r),
        measures: { readings: r.readings, outOfRange: r.out_of_range },
        text: {
          lowestC: celsius(r.lowest),
          highestC: celsius(r.highest),
          ...(query.groupBy === 'equipment_day' ? { range: celsius(r.range), recordedBy: r.recorded_by } : {}),
        },
      })),
      notes: ['Registro manual da equipe (sem sensor). A leitura corrigida sai; vale a correção.'],
    };
  },
};

// ---------------------------------------------------------------- ocorrências de conservação

interface OccurrenceRow extends GroupedRow {
  out_of_range: number;
  power_failures: number;
  door_openings: number;
  emergency_transfers: number;
  maintenances: number;
  calibrations: number;
  others: number;
  quarantined: number;
}

export const conservationOccurrencesReport: ReportRunner = {
  code: 'conservation-occurrences',
  async run({ tx, units, query }) {
    const group: GroupSql | undefined =
      query.groupBy === 'equipment'
        ? EQUIPMENT_GROUP
        : query.groupBy === 'month'
          ? timeGroups(sql`f.at`).month
          : undefined;
    if (!group) throw unsupportedGroup('conservation-occurrences', query.groupBy);
    const rows = await tx.$queryRaw<OccurrenceRow[]>`
      WITH s AS (${scopeSql(units)}),
           f AS (
             SELECT t.tenant_id, t.equipment_id, t.unit_id, t.measured_at AS at, 'out_of_range' AS what, 1 AS n
               FROM temperature_readings t WHERE t.out_of_range AND ${NOT_CORRECTED}
             UNION ALL
             SELECT ev.tenant_id, ev.equipment_id, ev.unit_id, ev.started_at, ev.kind, 1 FROM cold_equipment_events ev
             UNION ALL
             SELECT b.tenant_id, b.equipment_id, b.unit_id, b.created_at, 'quarantine', b.doses_initial
               FROM stock_blocks b WHERE b.equipment_id IS NOT NULL)
      SELECT ${selectGroup(group)},
             coalesce(sum(f.n) FILTER (WHERE f.what = 'out_of_range'), 0)::int AS out_of_range,
             coalesce(sum(f.n) FILTER (WHERE f.what = 'power_failure'), 0)::int AS power_failures,
             coalesce(sum(f.n) FILTER (WHERE f.what = 'door_opening'), 0)::int AS door_openings,
             coalesce(sum(f.n) FILTER (WHERE f.what = 'emergency_transfer'), 0)::int AS emergency_transfers,
             coalesce(sum(f.n) FILTER (WHERE f.what = 'maintenance'), 0)::int AS maintenances,
             coalesce(sum(f.n) FILTER (WHERE f.what = 'calibration'), 0)::int AS calibrations,
             coalesce(sum(f.n) FILTER (WHERE f.what IN ('battery_check', 'occurrence')), 0)::int AS others,
             coalesce(sum(f.n) FILTER (WHERE f.what = 'quarantine'), 0)::int AS quarantined
        FROM f
        JOIN s ON s.unit_id = f.unit_id AND f.at >= s.start_at AND f.at < s.end_at
        JOIN cold_equipments e ON e.tenant_id = f.tenant_id AND e.id = f.equipment_id
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    return {
      rows: rows.map((r) => ({
        key: r.k,
        dims: dimsOfRow(query.groupBy, r),
        measures: {
          outOfRange: r.out_of_range,
          powerFailures: r.power_failures,
          doorOpenings: r.door_openings,
          emergencyTransfers: r.emergency_transfers,
          maintenances: r.maintenances,
          calibrations: r.calibrations,
          otherOccurrences: r.others,
          quarantinedDoses: r.quarantined,
        },
      })),
      notes: ['Registro manual da equipe (sem sensor).'],
    };
  },
};

// ---------------------------------------------------------------- quarentena

/** O motivo da quarentena; nas origens de temperatura sem motivo, a própria origem. */
const QUARANTINE_KEY = sql`coalesce(b.quarantine_reason, b.origin)`;

const quarantineLabel = (code: string): string =>
  STOCK_QUARANTINE_REASON_LABELS[code as StockQuarantineReason] ??
  STOCK_BLOCK_ORIGIN_LABELS[code as StockBlockOrigin] ??
  code;

const QUARANTINE_GROUPS: Partial<Record<ReportGroup, GroupSql>> = {
  reason: { key: QUARANTINE_KEY, dims: [QUARANTINE_KEY] },
  vaccine: VACCINE_GROUP,
  lot: LOT_GROUP(sql`b.unit_id`),
  unit: UNIT_GROUP,
  month: timeGroups(sql`b.created_at`).month,
};

interface QuarantineRow extends GroupedRow {
  blocks: number;
  quarantined: number;
  released: number;
  discarded: number;
  awaiting: number;
}

export const quarantineReport: ReportRunner = {
  code: 'quarantine',
  async run({ tx, units, query }) {
    const group = QUARANTINE_GROUPS[query.groupBy];
    if (!group) throw unsupportedGroup('quarantine', query.groupBy);
    // Liberadas e descartadas pelo razão do próprio bloqueio (vale também para o que foi liberado antes da avaliação).
    const rows = await tx.$queryRaw<QuarantineRow[]>`
      WITH s AS (${scopeSql(units)}),
           mv AS (
             SELECT m.block_id,
                    coalesce(-sum(m.blocked_delta) FILTER (WHERE m.kind = 'unblock'), 0) AS released,
                    coalesce(-sum(m.blocked_delta) FILTER (WHERE m.kind = 'loss'), 0) AS discarded
               FROM stock_movements m
              WHERE m.block_id IS NOT NULL AND m.kind IN ('unblock', 'loss')
              GROUP BY m.block_id)
      SELECT ${selectGroup(group)},
             count(*)::int AS blocks,
             sum(b.doses_initial)::int AS quarantined,
             coalesce(sum(mv.released), 0)::int AS released,
             coalesce(sum(mv.discarded), 0)::int AS discarded,
             coalesce(sum(b.doses_remaining) FILTER (WHERE b.ended_at IS NULL), 0)::int AS awaiting
        FROM stock_blocks b
        JOIN s ON s.unit_id = b.unit_id AND b.created_at >= s.start_at AND b.created_at < s.end_at
        ${LOT_JOINS(sql`b`, sql`b.lot_id`)}
        LEFT JOIN mv ON mv.block_id = b.id
       WHERE b.origin IN ('quarantine', 'arrival_temperature', 'temperature_excursion')
         AND ${vaccineFilter(query.vaccineId)}
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    return {
      rows: rows.map((r): RawRow => {
        const dims =
          query.groupBy === 'reason' ? dimsOf('reason', [quarantineLabel(r.d1 ?? '')]) : dimsOfRow(query.groupBy, r);
        return {
          key: r.k,
          dims,
          measures: {
            blocks: r.blocks,
            quarantined: r.quarantined,
            released: r.released,
            discarded: r.discarded,
            awaiting: r.awaiting,
          },
        };
      }),
    };
  },
};

// ---------------------------------------------------------------- descartes

const DISPOSAL_GROUPS: Partial<Record<ReportGroup, GroupSql>> = {
  destination: { key: sql`d.destination`, dims: [sql`d.destination`] },
  vaccine: VACCINE_GROUP,
  lot: LOT_GROUP(sql`d.unit_id`),
  unit: UNIT_GROUP,
  month: { key: sql`to_char(d.disposed_on, 'YYYY-MM')`, dims: [sql`to_char(d.disposed_on, 'YYYY-MM')`] },
};

interface DisposalRow extends GroupedRow {
  disposals: number;
  doses: number;
  cost: bigint;
  no_cost: boolean;
}

export const disposalsReport: ReportRunner = {
  code: 'disposals',
  async run({ tx, units, query }) {
    const group = DISPOSAL_GROUPS[query.groupBy];
    if (!group) throw unsupportedGroup('disposals', query.groupBy);
    const rows = await tx.$queryRaw<DisposalRow[]>`
      WITH s AS (${scopeSql(units)}),
           c AS (${LOT_COST_SQL})
      SELECT ${selectGroup(group)},
             count(DISTINCT d.id)::int AS disposals,
             (-sum(m.on_hand_delta))::int AS doses,
             round(sum(-m.on_hand_delta * coalesce(c.per_dose, 0)) * 100)::bigint AS cost,
             coalesce(bool_or(c.per_dose IS NULL), false) AS no_cost
        FROM stock_disposals d
        JOIN s ON s.unit_id = d.unit_id
              AND d.disposed_on >= (s.start_at AT TIME ZONE s.tz)::date
              AND d.disposed_on < (s.end_at AT TIME ZONE s.tz)::date
        JOIN stock_disposal_items di ON di.tenant_id = d.tenant_id AND di.disposal_id = d.id AND di.active
        JOIN stock_movements m ON m.tenant_id = di.tenant_id AND m.id = di.movement_id
        ${LOT_JOINS(sql`m`, sql`m.lot_id`)}
        LEFT JOIN c ON c.lot_id = m.lot_id
       WHERE d.cancelled_at IS NULL AND ${vaccineFilter(query.vaccineId)}
       ${GROUP_BY}
       LIMIT ${REPORT_MAX_ROWS + 1}`;
    // As perdas físicas que ainda esperam destinação nas unidades do relatório (todas, não só do período).
    const [waiting] = await tx.$queryRaw<{ doses: number }[]>`
      WITH s AS (${scopeSql(units)})
      SELECT coalesce(-sum(m.on_hand_delta), 0)::int AS doses
        FROM stock_movements m
        JOIN s ON s.unit_id = m.unit_id
       WHERE m.kind = 'loss' AND coalesce(m.reason, '') <> 'missing'
         AND NOT EXISTS (SELECT 1 FROM stock_disposal_items di
                          WHERE di.tenant_id = m.tenant_id AND di.movement_id = m.id AND di.active)`;
    const notes: string[] = [];
    if (rows.some((r) => r.no_cost)) notes.push(NO_COST_NOTE);
    if ((waiting?.doses ?? 0) > 0)
      notes.push(`${waiting!.doses} dose(s) de perdas físicas ainda aguardam o registro do descarte.`);
    return {
      rows: rows.map((r) => ({
        key: r.k,
        dims: dimsOfRow(query.groupBy, r),
        measures: { disposals: r.disposals, disposedDoses: r.doses, disposedCost: r.cost },
      })),
      notes,
    };
  },
};
