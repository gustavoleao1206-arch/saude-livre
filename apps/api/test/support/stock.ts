import type { TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';

export interface StockPostArgs {
  unitId: string;
  lotId: string;
  kind: string;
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
  unitCost?: string | null;
  costSourceId?: string | null;
  recordedBy?: string | null;
}

/** Chama a função de lançamento do banco (ADR-0010) como a API fará; devolve o id do movimento. */
export async function postStock(tx: TenantTransactionClient, a: StockPostArgs): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT stock_post(
      ${a.unitId}::uuid, ${a.lotId}::uuid, ${a.kind}::text,
      ${a.onHand ?? 0}::int, ${a.reserved ?? 0}::int, ${a.blocked ?? 0}::int,
      ${a.blockId ?? null}::uuid, ${a.reason ?? null}::text, ${a.note ?? null}::text,
      ${a.receiptId ?? null}::uuid, ${a.receiptItemLotId ?? null}::uuid, ${a.inventoryId ?? null}::uuid,
      ${a.requestId ?? null}::uuid, ${a.reversesId ?? null}::uuid, ${a.recordedBy ?? null}::uuid,
      ${a.unitCost ?? null}::numeric, ${a.costSourceId ?? null}::uuid
    )::text AS id`;
  return row!.id;
}

/** Chave de acesso no formato do banco (o dígito verificador não é conferido pelo CHECK). */
export const fakeInvoiceKey = (number: number): string =>
  `2726111144477700016155001${String(number).padStart(9, '0')}100000001${String(number % 10)}`;
