import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** Um lote com doses em mãos na unidade e o equipamento onde ele fica (ADR-0045 etapa 4). */
export interface LotLocationRow {
  unitId: string;
  lotId: string;
  equipmentId: string;
  /** `set`: marcado por uma pessoa; `receipt`: o equipamento do recebimento mais recente do lote na unidade. */
  source: 'set' | 'receipt';
  onHand: number;
  reserved: number;
  blocked: number;
}

/**
 * Onde ficam os lotes com doses em mãos: o vínculo marcado (`stock_lot_locations`) ou, sem ele, o equipamento informado
 * no recebimento mais recente (não estornado) do lote na unidade. Sem nenhum dos dois, o lote não aparece.
 */
export async function lotLocations(
  tx: TenantTransactionClient,
  filter: { unitIds: readonly string[]; equipmentId?: string; lotId?: string },
): Promise<LotLocationRow[]> {
  if (filter.unitIds.length === 0) return [];
  return tx.$queryRaw<LotLocationRow[]>`
    SELECT * FROM (
      SELECT b.unit_id AS "unitId", b.lot_id AS "lotId",
             coalesce(l.equipment_id, r.storage_equipment_id) AS "equipmentId",
             CASE WHEN l.equipment_id IS NOT NULL THEN 'set' ELSE 'receipt' END AS source,
             b.on_hand AS "onHand", b.reserved, b.blocked
        FROM stock_balances b
        LEFT JOIN stock_lot_locations l ON l.tenant_id = b.tenant_id AND l.unit_id = b.unit_id AND l.lot_id = b.lot_id
        LEFT JOIN LATERAL (
          SELECT rc.storage_equipment_id
            FROM stock_receipt_item_lots il
            JOIN stock_receipt_items ri ON ri.tenant_id = il.tenant_id AND ri.id = il.receipt_item_id
            JOIN stock_receipts rc ON rc.tenant_id = ri.tenant_id AND rc.id = ri.receipt_id
           WHERE il.tenant_id = b.tenant_id AND il.lot_id = b.lot_id AND rc.unit_id = b.unit_id
             AND rc.reversed_at IS NULL AND rc.storage_equipment_id IS NOT NULL
           ORDER BY rc.received_at DESC, rc.id DESC
           LIMIT 1) r ON true
       WHERE b.unit_id = ANY(${[...filter.unitIds]}::uuid[]) AND b.on_hand > 0
         AND (${filter.lotId ?? null}::uuid IS NULL OR b.lot_id = ${filter.lotId ?? null}::uuid)
    ) x
    WHERE x."equipmentId" IS NOT NULL
      AND (${filter.equipmentId ?? null}::uuid IS NULL OR x."equipmentId" = ${filter.equipmentId ?? null}::uuid)`;
}
