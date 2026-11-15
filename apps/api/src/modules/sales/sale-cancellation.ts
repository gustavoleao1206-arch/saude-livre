import { cancelledDosesValue, centsToMoney, moneyToCents } from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { SaleRow } from './sale-views.js';

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(v.toFixed(2));

/** Itens a cancelar com o valor de cada um (N12) e as doses pendentes que saem (da última para a primeira). */
export async function cancellationOf(
  tx: TenantTransactionClient,
  sale: SaleRow,
  items: readonly { itemId: string; quantity: number }[],
  path: string,
) {
  const pending = await tx.doseEntitlement.findMany({
    where: { saleId: sale.id, status: 'pending' },
    orderBy: { doseIndex: 'desc' },
    select: { id: true, saleItemId: true },
  });
  let total = 0n;
  const lines = items.map((req, i) => {
    const item = sale.items.find((x) => x.id === req.itemId);
    if (!item) throw fieldError(`${path}.${String(i)}.itemId`, 'Selecione um item desta venda');
    const remaining = item.quantity - item.cancelledQuantity;
    const doses = pending.filter((d) => d.saleItemId === item.id).slice(0, req.quantity);
    const cancellable = item.itemKind === 'vaccine' ? doses.length : remaining;
    if (req.quantity > cancellable || req.quantity > remaining) {
      throw new ProblemException('sale.entitlement_not_cancellable', {
        errors: [
          {
            path: `${path}.${String(i)}.quantity`,
            message: 'Só as doses ainda pendentes podem sair (as agendadas, aplicadas ou canceladas, não)',
          },
        ],
      });
    }
    const amount = cancelledDosesValue(cents(item.total), remaining, req.quantity);
    total += amount;
    return { item, quantity: req.quantity, amount, entitlementIds: doses.map((d) => d.id) };
  });
  return { lines, total };
}

/** Aplica o cancelamento dos itens (doses pendentes → canceladas; total do item desce). */
export async function applyCancellation(
  tx: TenantTransactionClient,
  lines: Awaited<ReturnType<typeof cancellationOf>>['lines'],
  by: string,
  now: Date,
): Promise<void> {
  for (const line of lines) {
    if (line.entitlementIds.length) {
      await tx.doseEntitlement.updateMany({
        where: { id: { in: line.entitlementIds }, status: 'pending' },
        data: { status: 'cancelled', cancelledAt: now, cancelledBy: by },
      });
    }
    await tx.saleItem.update({
      where: { id: line.item.id },
      data: {
        cancelledQuantity: { increment: line.quantity },
        total: { decrement: centsToMoney(line.amount) },
      },
    });
  }
}
