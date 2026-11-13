import type { ProblemCode, StockMovementKind } from '@sl/contracts';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** Um lançamento no razão (ADR-0010): deltas com o sinal do tipo e as referências obrigatórias. */
export interface StockPost {
  unitId: string;
  lotId: string;
  kind: StockMovementKind;
  onHand?: number;
  reserved?: number;
  blocked?: number;
  blockId?: string | null;
  reason?: string | null;
  note?: string | null;
  receiptId?: string | null;
  receiptItemLotId?: string | null;
  inventoryId?: string | null;
  requestId?: string | null;
  reversesId?: string | null;
  recordedBy: string;
}

/** Recusas da `stock_post` → Problem (o código vem no início da mensagem do banco). */
const POST_REFUSALS: Readonly<Record<string, ProblemCode>> = {
  stock_insufficient_available: 'stock.insufficient_available',
  stock_lot_expired: 'stock.lot_expired',
  // Bloqueio que acabou de ser esvaziado por outra transação: para quem lança, faltam doses.
  stock_block_mismatch: 'stock.insufficient_available',
  stock_post_not_found: 'resource.not_found',
};

/**
 * Lança no estoque pela ÚNICA porta do saldo e do razão (`stock_post`, SECURITY DEFINER). Quem lança
 * vários lotes numa transação lança em ordem crescente de (lot_id, unit_id) — ordem global do ADR-0010.
 */
export async function postStock(tx: TenantTransactionClient, a: StockPost): Promise<string> {
  try {
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT stock_post(
        ${a.unitId}::uuid, ${a.lotId}::uuid, ${a.kind}::text,
        ${a.onHand ?? 0}::int, ${a.reserved ?? 0}::int, ${a.blocked ?? 0}::int,
        ${a.blockId ?? null}::uuid, ${a.reason ?? null}::text, ${a.note ?? null}::text,
        ${a.receiptId ?? null}::uuid, ${a.receiptItemLotId ?? null}::uuid, ${a.inventoryId ?? null}::uuid,
        ${a.requestId ?? null}::uuid, ${a.reversesId ?? null}::uuid, ${a.recordedBy}::uuid
      )::text AS id`;
    return row!.id;
  } catch (error) {
    const code = databaseCodeOf(error);
    const problem = code ? POST_REFUSALS[code] : undefined;
    if (problem) throw new ProblemException(problem);
    throw error;
  }
}

/** Ordem global de lançamento (ADR-0010): por lote e depois por unidade. */
export const byLotThenUnit = <T extends { lotId: string; unitId: string }>(a: T, b: T): number =>
  a.lotId === b.lotId ? a.unitId.localeCompare(b.unitId) : a.lotId.localeCompare(b.lotId);

/**
 * Serializa, por número de lote, o registro de recolhimento e as entradas desse lote: sem isso, um
 * recolhimento criado durante um recebimento não bloquearia as doses que entram.
 */
export async function lockLotNumber(tx: TenantTransactionClient, tenantId: string, lotNumber: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:lot-number:${tenantId}:${lotNumber}`}))`;
}
