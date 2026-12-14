import { sql } from '../../core/tenancy/sql.js';

/**
 * ADR-0045 (erro 4): o custo por dose de cada lote, numa regra só para os relatórios e o painel gerencial — a mesma da
 * central do estoque (`StockCenterService.lotCosts`):
 * - a média ponderada dos recebimentos **não estornados** que trouxeram o lote (o estornado saiu do estoque);
 * - sem recebimento, o custo por dose informado no saldo inicial aprovado mais recente (mesma apresentação e número de
 *   lote);
 * - lote sem nenhum dos dois não aparece (sem custo; quem usa decide entre "sem custo" e zero, com o aviso).
 *
 * Colunas: `lot_id` (uuid) e `per_dose` (numeric). Usar como subconsulta: `c AS (${LOT_COST_SQL})` ou
 * `LEFT JOIN (${LOT_COST_SQL}) c ON c.lot_id = …`.
 *
 * O repasse entre CNPJs (`finance/intercompany-ledger.ts`) segue a regra aceita no M10c (só os recebimentos; saldo
 * inicial a zero) e não usa esta: mudar o valor do repasse é decisão do proprietário (ADR-0045, pendências).
 */
export const LOT_COST_SQL = sql`
  WITH received AS (
    SELECT ril.lot_id, sum(ril.doses * ri.unit_cost_per_dose) / NULLIF(sum(ril.doses), 0) AS per_dose
      FROM stock_receipt_item_lots ril
      JOIN stock_receipt_items ri ON ri.tenant_id = ril.tenant_id AND ri.id = ril.receipt_item_id
      JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
     WHERE r.reversed_at IS NULL
     GROUP BY ril.lot_id),
  opening AS (
    SELECT DISTINCT ON (l.id) l.id AS lot_id, (ln ->> 'unitCostPerDose')::numeric AS per_dose
      FROM stock_requests q
      CROSS JOIN LATERAL jsonb_array_elements(q.lines) AS ln
      JOIN stock_lots l ON l.tenant_id = q.tenant_id AND l.product_id = (ln ->> 'productId')::uuid
                       AND l.lot_number = ln ->> 'lotNumber'
     WHERE q.kind IN ('opening', 'pending_completion') AND q.status = 'approved'
       AND coalesce(ln ->> 'unitCostPerDose', '') <> ''
     ORDER BY l.id, q.decided_at DESC)
  SELECT coalesce(received.lot_id, opening.lot_id) AS lot_id, coalesce(received.per_dose, opening.per_dose) AS per_dose
    FROM received
    FULL JOIN opening ON opening.lot_id = received.lot_id`;
