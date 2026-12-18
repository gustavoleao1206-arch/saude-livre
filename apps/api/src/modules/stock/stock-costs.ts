import { unitPriceToTicks } from '@sl/contracts';
import { type Sql, sql } from '../../core/tenancy/sql.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/**
 * ADR-0053: uma conta de custo só, a média ponderada móvel por apresentação e CNPJ. Quem grava é a `stock_post`.
 *
 * - **O que já saiu** (aplicação, perda, transferência) usa o custo gravado na própria movimentação:
 *   `stock_movements.total_cost` e `uncosted_doses`. Ele não muda mais. `uncosted_doses` vazio é a movimentação anterior
 *   à etapa, "sem custo gravado"; maior que zero, doses que saíram sem custo conhecido.
 * - **O que está no estoque** usa a média de hoje do CNPJ da unidade: `CURRENT_COST_SQL`. As doses sem custo conhecido
 *   ficam fora do valor, nunca a zero.
 *
 * O repasse entre CNPJs (`finance/intercompany-ledger.ts`) segue a regra aceita no M10c e não usa esta.
 */

/**
 * O custo de hoje de cada lote em cada unidade. Colunas: `unit_id`, `lot_id`, `per_dose` (a média do CNPJ com 4 casas;
 * nula quando nenhuma dose do lote tem custo), `costed` (doses com custo) e `uncosted` (doses sem custo). Usar com
 * `LEFT JOIN (${CURRENT_COST_SQL}) c ON c.unit_id = … AND c.lot_id = …`. O valor do lote é `costed * per_dose`.
 */
export const CURRENT_COST_SQL = sql`
  SELECT cb.unit_id, cb.lot_id, cb.on_hand - cb.uncosted AS costed, cb.uncosted,
         CASE WHEN cb.on_hand > cb.uncosted THEN round(cp.value / NULLIF(cp.doses, 0), 4) END AS per_dose
    FROM stock_balances cb
    JOIN units cu ON cu.tenant_id = cb.tenant_id AND cu.id = cb.unit_id
    JOIN stock_lots cl ON cl.tenant_id = cb.tenant_id AND cl.id = cb.lot_id
    LEFT JOIN stock_cost_positions cp ON cp.tenant_id = cb.tenant_id AND cp.legal_entity_id = cu.legal_entity_id
                                     AND cp.product_id = cl.product_id
   WHERE cb.on_hand > 0`;

/**
 * Os lançamentos de custo, com sinal: os movimentos com custo gravado e os ajustes (ponto de partida e custo informado).
 * Colunas: `tenant_id`, `unit_id`, `lot_id`, `recorded_at`, `doses` (com custo) e `value`. A soma até um instante é a
 * posição naquele instante. Nada existe antes do ponto de partida.
 */
export const COST_EVENTS_SQL = sql`
  SELECT em.tenant_id, em.unit_id, em.lot_id, em.recorded_at,
         sign(em.on_hand_delta)::integer * (abs(em.on_hand_delta) - em.uncosted_doses) AS doses,
         sign(em.on_hand_delta)::integer * em.total_cost AS value
    FROM stock_movements em
   WHERE em.cost_seq IS NOT NULL
  UNION ALL
  SELECT ea.tenant_id, ea.unit_id, ea.lot_id, ea.recorded_at, ea.doses, ea.total_cost
    FROM stock_cost_adjustments ea`;

/**
 * O custo de cada lote no fim de um período. `scope` traz uma linha por unidade, com `unit_id` e `end_at` (exclusivo).
 * Colunas: `unit_id`, `lot_id`, `costed` (doses com custo naquele fim) e `per_dose` (a média do CNPJ naquele fim).
 */
export const closingCostSql = (scope: Sql): Sql => sql`
  WITH ce AS (
    SELECT sc.unit_id AS scope_unit, e.unit_id, e.lot_id, cl.product_id, e.doses, e.value
      FROM (${scope}) sc
      JOIN units su ON su.id = sc.unit_id
      JOIN units eu ON eu.tenant_id = su.tenant_id AND eu.legal_entity_id = su.legal_entity_id
      JOIN (${COST_EVENTS_SQL}) e ON e.tenant_id = eu.tenant_id AND e.unit_id = eu.id AND e.recorded_at < sc.end_at
      JOIN stock_lots cl ON cl.tenant_id = e.tenant_id AND cl.id = e.lot_id),
  pool AS (
    SELECT scope_unit, product_id, round(sum(value) / NULLIF(sum(doses), 0), 4) AS per_dose
      FROM ce GROUP BY scope_unit, product_id),
  lots AS (
    SELECT scope_unit, lot_id, product_id, sum(doses)::int AS costed
      FROM ce WHERE unit_id = scope_unit GROUP BY scope_unit, lot_id, product_id)
  SELECT lots.scope_unit AS unit_id, lots.lot_id, lots.costed, pool.per_dose
    FROM lots JOIN pool ON pool.scope_unit = lots.scope_unit AND pool.product_id = lots.product_id
   WHERE lots.costed > 0`;

/** O custo de hoje de um lote numa unidade: a média em décimos de milésimo e as doses com custo. */
export interface CurrentCost {
  readonly ticks: bigint;
  readonly costed: number;
}

export const costKey = (unitId: string, lotId: string): string => `${unitId}:${lotId}`;

/** O custo de hoje por unidade e lote (`costKey`). O lote em que nenhuma dose tem custo não aparece. */
export async function currentCosts(
  tx: TenantTransactionClient,
  unitIds: readonly string[],
): Promise<Map<string, CurrentCost>> {
  if (unitIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<{ unit_id: string; lot_id: string; costed: number; per_dose: string }[]>`
    SELECT c.unit_id::text, c.lot_id::text, c.costed, c.per_dose::text FROM (${CURRENT_COST_SQL}) c
     WHERE c.unit_id = ANY(${[...unitIds]}::uuid[]) AND c.per_dose IS NOT NULL`;
  return new Map(
    rows.map((r) => [
      costKey(r.unit_id, r.lot_id),
      { ticks: unitPriceToTicks(Number(r.per_dose).toFixed(4)), costed: r.costed },
    ]),
  );
}

/** O aviso dos relatórios com saída sem custo: a anterior à etapa 2 ou a dose sem custo conhecido. */
export const NO_RECORDED_COST_NOTE =
  'Há saída sem custo gravado (anterior ao custo médio por CNPJ, ou de dose sem custo informado): ela entra a zero.';
/** O aviso dos relatórios com dose em estoque sem custo conhecido. */
export const NO_CURRENT_COST_NOTE =
  'Há dose em estoque sem custo informado: ela entra a zero. Informe o custo em Estoque, Custo médio.';
