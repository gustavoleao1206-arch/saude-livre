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
  /** Quem lança. A rotina do sistema (a quarentena do vencido, ADR-0045 etapa 4) usa `postStockBySystem`. */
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
  return post(tx, a, a.recordedBy);
}

/** O lançamento de uma rotina do sistema, sem autor (`recorded_by` vazio; ADR-0045 etapa 4, a quarentena do vencido). */
export async function postStockBySystem(
  tx: TenantTransactionClient,
  a: Omit<StockPost, 'recordedBy'>,
): Promise<string> {
  return post(tx, a, null);
}

async function post(
  tx: TenantTransactionClient,
  a: Omit<StockPost, 'recordedBy'>,
  recordedBy: string | null,
): Promise<string> {
  try {
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT stock_post(
        ${a.unitId}::uuid, ${a.lotId}::uuid, ${a.kind}::text,
        ${a.onHand ?? 0}::int, ${a.reserved ?? 0}::int, ${a.blocked ?? 0}::int,
        ${a.blockId ?? null}::uuid, ${a.reason ?? null}::text, ${a.note ?? null}::text,
        ${a.receiptId ?? null}::uuid, ${a.receiptItemLotId ?? null}::uuid, ${a.inventoryId ?? null}::uuid,
        ${a.requestId ?? null}::uuid, ${a.reversesId ?? null}::uuid, ${recordedBy}::uuid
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

/**
 * (ADR-0045 etapa 4, §52) Trava o bloqueio até o fim da transação e devolve as doses dele já comprometidas com pedidos
 * pendentes (perda acima do limite ou devolução ao fornecedor), que ficam no próprio bloqueio até a decisão. Essas
 * doses não se liberam, não se avaliam e não entram em outra perda ou devolução: o disponível do bloqueio é
 * `dosesRemaining` menos este número.
 */
export async function lockBlockCommitted(
  tx: TenantTransactionClient,
  tenantId: string,
  blockId: string,
): Promise<number> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:block:${tenantId}:${blockId}`}))`;
  const rows = await tx.$queryRaw<{ n: number }[]>`
    SELECT coalesce(sum((l ->> 'doses')::int), 0)::int AS n
      FROM stock_requests r, jsonb_array_elements(r.lines) l
     WHERE r.status = 'pending' AND l ->> 'blockId' = ${blockId}`;
  return rows[0]?.n ?? 0;
}

/**
 * Recolhimento ativo que atinge o lote (mesmo número, da vacina ou do fabricante, sem diferenciar
 * maiúsculas; 2.4.9). Usado para que nenhuma dose de lote recolhido volte ao disponível.
 */
export async function activeRecallOf(
  tx: TenantTransactionClient,
  lotId: string,
): Promise<{ id: string; reason: string } | null> {
  const lot = await tx.stockLot.findUnique({
    where: { id: lotId },
    select: { lotNumber: true, product: { select: { vaccineId: true, manufacturer: true } } },
  });
  if (!lot) return null;
  return tx.stockRecall.findFirst({
    where: {
      active: true,
      lotNumber: lot.lotNumber,
      OR: [
        { vaccineId: lot.product.vaccineId },
        { manufacturer: { equals: lot.product.manufacturer, mode: 'insensitive' } },
      ],
    },
    select: { id: true, reason: true },
  });
}

/**
 * Doses que voltariam ao disponível num lote em recolhimento (perda rejeitada, ajuste positivo de
 * inventário) ficam num bloqueio novo do recolhimento, liberado quando ele termina.
 */
export async function holdForRecall(
  tx: TenantTransactionClient,
  input: {
    tenantId: string;
    unitId: string;
    lotId: string;
    doses: number;
    recall: { id: string; reason: string };
    recordedBy: string;
    /** Recebimento de origem das doses (a qualidade da entrada volta a valer quando o recolhimento termina). */
    receiptId?: string | null;
  },
): Promise<void> {
  if (input.doses <= 0) return;
  const block = await tx.stockBlock.create({
    data: {
      tenantId: input.tenantId,
      scope: 'network',
      unitId: input.unitId,
      lotId: input.lotId,
      origin: 'recall',
      reason: input.recall.reason,
      dosesInitial: input.doses,
      recallId: input.recall.id,
      receiptId: input.receiptId ?? null,
      createdBy: input.recordedBy,
    },
    select: { id: true },
  });
  await postStock(tx, {
    unitId: input.unitId,
    lotId: input.lotId,
    kind: 'block',
    blocked: input.doses,
    blockId: block.id,
    reason: 'recall',
    note: input.recall.reason,
    recordedBy: input.recordedBy,
  });
}

/**
 * (ADR-0045 etapa 2, erro 6) Passa doses de um bloqueio para um bloqueio novo do mesmo lote e unidade sem passar pelo
 * disponível (`stock_block_move`: dois lançamentos, `unblock` e `block`, e o saldo igual). Para o lote vencido, em que a
 * `stock_post` recusa a liberação. Devolve o id do bloqueio novo.
 */
export async function moveToNewBlock(
  tx: TenantTransactionClient,
  input: {
    tenantId: string;
    unitId: string;
    lotId: string;
    fromBlockId: string;
    doses: number;
    origin: 'expired' | 'recall';
    reason: string;
    recallId: string | null;
    requestId: string | null;
    recordedBy: string;
  },
): Promise<string> {
  const block = await tx.stockBlock.create({
    data: {
      tenantId: input.tenantId,
      scope: input.origin === 'recall' ? 'network' : 'unit',
      unitId: input.unitId,
      lotId: input.lotId,
      origin: input.origin,
      reason: input.reason,
      dosesInitial: input.doses,
      recallId: input.origin === 'recall' ? input.recallId : null,
      requestId: input.requestId,
      createdBy: input.recordedBy,
    },
    select: { id: true },
  });
  try {
    await tx.$executeRaw`SELECT stock_block_move(
      ${input.fromBlockId}::uuid, ${block.id}::uuid, ${input.doses}::int, ${input.origin}::text, ${input.recordedBy}::uuid)`;
  } catch (error) {
    const code = databaseCodeOf(error);
    const problem = code ? POST_REFUSALS[code] : undefined;
    if (problem) throw new ProblemException(problem);
    throw error;
  }
  return block.id;
}
