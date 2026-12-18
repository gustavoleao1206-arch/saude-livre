import {
  formatAccessKey,
  formatCnpj,
  formatNcm,
  localDateTimeOf,
  REPORT_MAX_ROWS,
  REPORT_STOCK_ORIGIN_LABELS,
  type ReportGroup,
  type ReportStockOrigin,
} from '@sl/contracts';
import { type Sql, sql } from '../../../core/tenancy/sql.js';
import { NO_COST_NOTE, type ScopeUnit, scopeSql } from '../report-scope.js';
import type { RawRow } from '../report-table.js';
import { dimsOf, type ReportRunner, unsupportedGroup, vaccineFilter } from './definition.js';

interface PositionRow {
  key: string;
  unit_id: string;
  unit_name: string;
  entity_id: string;
  cnpj: string;
  corporate_name: string;
  vaccine_id: string;
  vaccine: string;
  product: string | null;
  manufacturer: string | null;
  lot_number: string | null;
  expires_on: string | null;
  expired: boolean;
  origin: ReportStockOrigin;
  ncms: string[] | null;
  suppliers: string[] | null;
  invoices: string[] | null;
  invoice_keys: string[] | null;
  on_hand: number;
  unit_cost: bigint | null;
  cost: bigint;
}

/**
 * As entradas do lote `l` que valiam no fim do dia (`s.end_at`): recebidas antes dele e não estornadas até ele. Com nota
 * no CNPJ da unidade, só as desse CNPJ; sem nenhuma, as dos outros (a dose veio por transferência). O custo é a média
 * ponderada dessas mesmas notas, para o valor bater com as notas que a linha cita.
 */
const RECEIPTS_AT = sql`
  LEFT JOIN LATERAL (
    SELECT bool_or(x.own) AS own,
           sum(x.doses * x.unit_cost_per_dose) / NULLIF(sum(x.doses), 0) AS per_dose,
           array_agg(DISTINCT x.ncm ORDER BY x.ncm) FILTER (WHERE x.ncm IS NOT NULL) AS ncms,
           array_agg(DISTINCT x.supplier ORDER BY x.supplier) AS suppliers,
           array_agg(DISTINCT x.invoice ORDER BY x.invoice) AS invoices,
           array_agg(DISTINCT x.invoice_key ORDER BY x.invoice_key) AS invoice_keys
      FROM (
        SELECT ril.doses, ri.unit_cost_per_dose, ri.ncm, r.invoice_key::text AS invoice_key,
               r.invoice_number::text || '/' || r.invoice_series::text AS invoice,
               su.corporate_name AS supplier,
               ru.legal_entity_id = u.legal_entity_id AS own,
               bool_or(ru.legal_entity_id = u.legal_entity_id) OVER () AS any_own
          FROM stock_receipt_item_lots ril
          JOIN stock_receipt_items ri ON ri.tenant_id = ril.tenant_id AND ri.id = ril.receipt_item_id
          JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
          JOIN units ru ON ru.tenant_id = r.tenant_id AND ru.id = r.unit_id
          JOIN suppliers su ON su.tenant_id = r.tenant_id AND su.id = r.supplier_id
         WHERE ril.tenant_id = l.tenant_id AND ril.lot_id = l.id
           AND r.received_at < s.end_at AND (r.reversed_at IS NULL OR r.reversed_at >= s.end_at)
      ) x
     WHERE x.own OR NOT x.any_own) rec ON true`;

/** O custo do saldo inicial aprovado até o fim do dia, para o lote sem nota (a regra de `LOT_COST_SQL`, na data). */
const OPENING_AT = sql`
  LEFT JOIN LATERAL (
    SELECT (ln ->> 'unitCostPerDose')::numeric AS per_dose
      FROM stock_requests q
      CROSS JOIN LATERAL jsonb_array_elements(q.lines) AS ln
     WHERE q.tenant_id = l.tenant_id AND q.kind IN ('opening', 'pending_completion') AND q.status = 'approved'
       AND q.decided_at < s.end_at
       AND (ln ->> 'productId')::uuid = l.product_id AND ln ->> 'lotNumber' = l.lot_number
       AND coalesce(ln ->> 'unitCostPerDose', '') <> ''
     ORDER BY q.decided_at DESC
     LIMIT 1) op ON true`;

const positionSql = (units: readonly ScopeUnit[], vaccineId: string | null): Sql => sql`
  WITH s AS (${scopeSql(units)}),
       ledger AS (
         SELECT m.tenant_id, m.unit_id, m.lot_id, sum(m.on_hand_delta)::int AS on_hand
           FROM stock_movements m
           JOIN s ON s.unit_id = m.unit_id AND m.recorded_at < s.end_at
          GROUP BY m.tenant_id, m.unit_id, m.lot_id
         HAVING sum(m.on_hand_delta) <> 0),
       pending AS (
         SELECT m.tenant_id, m.unit_id, m.pending_item_id, sum(m.doses_delta)::int AS on_hand
           FROM stock_pending_movements m
           JOIN s ON s.unit_id = m.unit_id AND m.recorded_at < s.end_at
          GROUP BY m.tenant_id, m.unit_id, m.pending_item_id
         HAVING sum(m.doses_delta) <> 0),
       position AS (
         SELECT s.unit_id::text || ':' || l.id::text AS key, s.unit_id, s.unit_name, s.end_at, s.tz, u.legal_entity_id,
                v.id AS vaccine_id, v.name AS vaccine, p.trade_name AS product, p.manufacturer, l.lot_number,
                l.expires_on,
                CASE WHEN rec.own THEN 'receipt' WHEN rec.own IS NOT NULL THEN 'transfer' ELSE 'opening' END AS origin,
                rec.ncms, rec.suppliers, rec.invoices, rec.invoice_keys, b.on_hand,
                coalesce(rec.per_dose, op.per_dose) AS per_dose
           FROM ledger b
           JOIN s ON s.unit_id = b.unit_id
           JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
           JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
           JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
           JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id
           ${RECEIPTS_AT}
           ${OPENING_AT}
          WHERE ${vaccineFilter(vaccineId)}
          UNION ALL
         SELECT s.unit_id::text || ':pending:' || i.id::text, s.unit_id, s.unit_name, s.end_at, s.tz, u.legal_entity_id,
                v.id, v.name, i.source_description, NULL, i.lot_number, i.expires_on, 'pending',
                NULL::text[], NULL::text[], NULL::text[], NULL::text[], b.on_hand, i.unit_cost_per_dose
           FROM pending b
           JOIN s ON s.unit_id = b.unit_id
           JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
           JOIN stock_pending_items i ON i.tenant_id = b.tenant_id AND i.id = b.pending_item_id
           JOIN vaccines v ON v.tenant_id = i.tenant_id AND v.id = i.vaccine_id
          WHERE ${vaccineFilter(vaccineId)})
  SELECT t.key, t.unit_id::text AS unit_id, t.unit_name, le.id::text AS entity_id, le.cnpj::text AS cnpj,
         le.corporate_name, t.vaccine_id::text AS vaccine_id, t.vaccine, t.product, t.manufacturer, t.lot_number,
         to_char(t.expires_on, 'YYYY-MM-DD') AS expires_on,
         coalesce(t.expires_on < ((t.end_at - interval '1 millisecond') AT TIME ZONE t.tz)::date, false) AS expired,
         t.origin, t.ncms, t.suppliers, t.invoices, t.invoice_keys, t.on_hand,
         round(t.per_dose * 100)::bigint AS unit_cost, round(t.on_hand * coalesce(t.per_dose, 0) * 100)::bigint AS cost
    FROM position t
    JOIN legal_entities le ON le.id = t.legal_entity_id
   LIMIT ${REPORT_MAX_ROWS + 1}`;

/**
 * Doses que saíram das unidades do relatório e não tinham chegado no fim do dia (em trânsito ou com a divergência em
 * aberto): saíram do saldo de quem enviou e ainda não entraram no de quem recebe.
 */
const inTransitSql = (units: readonly ScopeUnit[]): Sql => sql`
  WITH s AS (${scopeSql(units)})
  SELECT coalesce(sum(x.doses), 0)::int AS doses
    FROM (
      SELECT -sum(m.on_hand_delta) AS doses
        FROM stock_transfers tr
        JOIN s ON s.unit_id = tr.from_unit_id AND tr.dispatched_at < s.end_at
        JOIN stock_transfer_lines ln ON ln.tenant_id = tr.tenant_id AND ln.transfer_id = tr.id
        JOIN stock_transfer_movements tm ON tm.tenant_id = ln.tenant_id AND tm.line_id = ln.id
        JOIN stock_movements m ON m.tenant_id = tm.tenant_id AND m.id = tm.movement_id AND m.recorded_at < s.end_at
       WHERE (tr.resolved_at IS NULL OR tr.resolved_at >= s.end_at)
         AND (tr.cancelled_at IS NULL OR tr.cancelled_at >= s.end_at)
       GROUP BY ln.tenant_id, ln.id
      HAVING -sum(m.on_hand_delta) > 0) x`;

const WITHOUT_NCM = 'Não informado';
const joined = (values: readonly string[] | null, format: (value: string) => string = (v) => v): string | null =>
  values && values.length > 0 ? values.map(format).join('; ') : null;

/** A chave e os rótulos da linha em cada agrupamento. */
const GROUPS: Partial<Record<ReportGroup, (row: PositionRow) => { key: string; dims: (string | null)[] }>> = {
  ncm: (row) => {
    const ncm = joined(row.ncms, formatNcm) ?? WITHOUT_NCM;
    return { key: ncm, dims: [ncm] };
  },
  vaccine: (row) => ({ key: row.vaccine_id, dims: [row.vaccine] }),
  legal_entity: (row) => ({ key: row.entity_id, dims: [formatCnpj(row.cnpj), row.corporate_name] }),
  unit: (row) => ({ key: row.unit_id, dims: [row.unit_name] }),
};

const doses = (n: number) => `${n.toLocaleString('pt-BR')} ${n === 1 ? 'dose' : 'doses'}`;

/**
 * `stock-position` (ADR-0052, etapa 0): as doses em estoque no fim de um dia. Junta o razão do estoque e o do cadastro
 * pendente (o saldo inicial que ainda não virou lote), com o custo, o CNPJ, o fornecedor, a nota e o NCM de cada lote.
 * Serve ao inventário de 31/12/2026 que o contador avalia (LC 214/2025, art. 381).
 *
 * O sistema ainda não guarda a situação tributária (CST) da compra: a tela a lê dos XMLs, no navegador.
 */
export const stockPositionReport: ReportRunner = {
  code: 'stock-position',
  noTotal: ['unitCost'],
  async run({ tx, units, query, now }) {
    const group = GROUPS[query.groupBy];
    if (!group && query.groupBy !== 'lot') throw unsupportedGroup('stock-position', query.groupBy);
    const lots = await tx.$queryRaw<PositionRow[]>(positionSql(units, query.vaccineId));
    const [transit] = await tx.$queryRaw<{ doses: number }[]>(inTransitSql(units));

    const pending = lots.filter((lot) => lot.origin === 'pending').reduce((sum, lot) => sum + lot.on_hand, 0);
    const expired = lots.filter((lot) => lot.expired).reduce((sum, lot) => sum + lot.on_hand, 0);
    const running = units.some((unit) => unit.endAt > now);
    const clock = localDateTimeOf(now, units[0]!.timezone);
    const notes = [
      running
        ? `O dia ainda não terminou: a posição vai até ${clock.date.split('-').reverse().join('/')}, ${clock.time}.`
        : 'A posição é a do fim do dia, no fuso de cada unidade.',
      'Custo: a média das notas de entrada do lote no CNPJ da unidade até a data; sem nota, o custo do saldo inicial.',
      ...(pending > 0
        ? [`${doses(pending)} do saldo inicial ainda com cadastro pendente entram pelo custo informado na implantação.`]
        : []),
      ...(expired > 0 ? [`${doses(expired)} em estoque já estavam com a validade vencida na data.`] : []),
      ...(transit && transit.doses > 0
        ? [`${doses(transit.doses)} em trânsito entre unidades na data não entram em nenhuma unidade.`]
        : []),
      ...(lots.some((lot) => lot.unit_cost === null) ? [NO_COST_NOTE] : []),
      'A situação tributária (CST) da compra ainda não é guardada: a planilha para o contador a lê dos XMLs das notas.',
    ];

    if (!group) {
      return {
        notes,
        rows: lots.map((lot) => ({
          key: lot.key,
          dims: dimsOf('lot', [lot.unit_name, lot.vaccine, lot.lot_number, lot.expires_on]),
          measures: { onHand: lot.on_hand, unitCost: lot.unit_cost, cost: lot.cost },
          text: {
            product: lot.product,
            manufacturer: lot.manufacturer,
            cnpj: formatCnpj(lot.cnpj),
            origin: REPORT_STOCK_ORIGIN_LABELS[lot.origin],
            ncm: joined(lot.ncms, formatNcm),
            supplier: joined(lot.suppliers),
            invoices: joined(lot.invoices),
            invoiceKeys: joined(lot.invoice_keys, formatAccessKey),
          },
        })),
      };
    }
    const groups = new Map<string, RawRow & { measures: { lots: number; onHand: number; cost: bigint } }>();
    for (const lot of lots) {
      const { key, dims } = group(lot);
      const row = groups.get(key) ?? {
        key,
        dims: dimsOf(query.groupBy, dims),
        measures: { lots: 0, onHand: 0, cost: 0n },
      };
      row.measures.lots += 1;
      row.measures.onHand += lot.on_hand;
      row.measures.cost += lot.cost;
      groups.set(key, row);
    }
    return { notes, rows: [...groups.values()] };
  },
};
