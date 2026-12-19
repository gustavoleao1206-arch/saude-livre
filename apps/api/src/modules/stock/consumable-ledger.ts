import type { ConsumableMovementKind, ProblemCode } from '@sl/contracts';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** Um lançamento de insumo (ADR-0054 §11). A quantidade tem o sinal do tipo: entrada positiva, saída negativa. */
export interface ConsumablePost {
  unitId: string;
  consumableId: string;
  kind: ConsumableMovementKind;
  quantity: number;
  reason?: string | null;
  receiptItemId?: string | null;
  reversesId?: string | null;
  /** Só no saldo inicial. */
  unitCost?: string | null;
  recordedBy: string;
  /** Só na transferência (§12): a linha do envio e o papel do lançamento nela. */
  transfer?: { lineId: string; role: 'dispatch' | 'receipt' | 'found' | 'returned' | 'cancel_return' };
}

const REFUSALS: Readonly<Record<string, ProblemCode>> = {
  consumable_insufficient: 'consumable.insufficient',
  consumable_opening_exists: 'consumable.opening_exists',
  consumable_cost_unknown: 'consumable.cost_unknown',
  consumable_not_found: 'resource.not_found',
};

/**
 * A ÚNICA porta do saldo, do custo e do razão dos insumos (`consumable_post`, SECURITY DEFINER). Quem lança vários na
 * mesma transação lança em ordem crescente de insumo: duas redes de travas não se cruzam.
 */
export async function postConsumable(tx: TenantTransactionClient, a: ConsumablePost): Promise<string> {
  try {
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT consumable_post(
        ${a.unitId}::uuid, ${a.consumableId}::uuid, ${a.kind}::text, ${a.quantity}::int, ${a.reason ?? null}::text,
        ${a.receiptItemId ?? null}::uuid, ${a.reversesId ?? null}::uuid, ${a.unitCost ?? null}::numeric,
        ${a.recordedBy}::uuid, ${a.transfer?.lineId ?? null}::uuid, ${a.transfer?.role ?? null}::text
      )::text AS id`;
    return row!.id;
  } catch (error) {
    const code = databaseCodeOf(error);
    const problem = code ? REFUSALS[code] : undefined;
    throw problem ? new ProblemException(problem) : error;
  }
}

export const byConsumable = <T extends { consumableId: string }>(a: T, b: T): number =>
  a.consumableId.localeCompare(b.consumableId);
