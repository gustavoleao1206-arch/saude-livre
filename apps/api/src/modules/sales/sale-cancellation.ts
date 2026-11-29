import { cancelledDosesValue, centsToMoney, moneyToCents, packageRefundCents } from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { detachEntitlements } from '../appointments/reservations.js';
import type { SaleRow } from './sale-views.js';

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(v.toFixed(2));

/**
 * Itens a cancelar com o valor de cada um (N12) e as doses ainda a aplicar que saem: primeiro as pendentes, da última
 * para a primeira; depois as agendadas ou reservadas (M07a, regra 8), que saem do agendamento na mesma transação.
 */
export async function cancellationOf(
  tx: TenantTransactionClient,
  sale: SaleRow,
  items: readonly { itemId: string; quantity: number; entitlementIds?: readonly string[] | undefined }[],
  path: string,
) {
  const open = await tx.doseEntitlement.findMany({
    where: { saleId: sale.id, status: { in: ['pending', 'scheduled', 'reserved'] } },
    orderBy: { doseIndex: 'desc' },
    select: { id: true, saleItemId: true, status: true },
  });
  const pending = [...open].sort((a, b) => Number(a.status !== 'pending') - Number(b.status !== 'pending'));
  let total = 0n;
  const lines: CancellationLine[] = [];
  for (const [i, req] of items.entries()) {
    const item = sale.items.find((x) => x.id === req.itemId);
    if (!item) throw fieldError(`${path}.${String(i)}.itemId`, 'Selecione um item desta venda');
    if (item.itemKind === 'package') {
      const line = await packageLine(tx, item, req, `${path}.${String(i)}`);
      total += line.amount;
      lines.push(line);
      continue;
    }
    if (req.entitlementIds) {
      throw fieldError(`${path}.${String(i)}.entitlementIds`, 'A escolha das doses vale só para o pacote');
    }
    const remaining = item.quantity - item.cancelledQuantity;
    const doses = pending.filter((d) => d.saleItemId === item.id).slice(0, req.quantity);
    const cancellable = item.itemKind === 'vaccine' ? doses.length : remaining;
    if (req.quantity > cancellable || req.quantity > remaining) {
      throw new ProblemException('sale.entitlement_not_cancellable', {
        errors: [
          {
            path: `${path}.${String(i)}.quantity`,
            message: 'Só as doses ainda a aplicar podem sair (as aplicadas ou canceladas, não)',
          },
        ],
      });
    }
    const amount = cancelledDosesValue(cents(item.total), remaining, req.quantity);
    total += amount;
    lines.push({
      item,
      quantity: req.quantity,
      itemCancelled: req.quantity,
      amount,
      entitlementIds: doses.map((d) => d.id),
      scheduledIds: doses.filter((d) => d.status !== 'pending').map((d) => d.id),
    });
  }
  return { lines, total };
}

interface CancellationLine {
  readonly item: SaleRow['items'][number];
  /** Doses que saem (no pacote, as escolhidas). */
  readonly quantity: number;
  /** Quanto sobe `cancelled_quantity` do item (no pacote, 1 quando nenhuma dose fica nem foi aplicada). */
  readonly itemCancelled: number;
  readonly amount: bigint;
  readonly entitlementIds: string[];
  readonly scheduledIds: string[];
}

const OPEN = ['pending', 'scheduled', 'reserved'];

/**
 * Cancelamento de doses do pacote (P4 e P7; ADR-0016): a pessoa escolhe as doses a aplicar que saem. O total do
 * item passa a ser o preço avulso das aplicadas e das que ficam (nunca acima do pago), e a diferença sai da venda
 * pela mesma conta da devolução (`packageRefundCents`, a mesma função da tela).
 */
async function packageLine(
  tx: TenantTransactionClient,
  item: SaleRow['items'][number],
  req: { quantity: number; entitlementIds?: readonly string[] | undefined },
  path: string,
): Promise<CancellationLine> {
  if (!req.entitlementIds) throw fieldError(`${path}.entitlementIds`, 'Selecione as doses do pacote que saem');
  const all = await tx.doseEntitlement.findMany({
    where: { saleItemId: item.id },
    select: { id: true, status: true, listPrice: true, allocatedAmount: true },
  });
  const chosen = new Set(req.entitlementIds);
  const picked = all.filter((d) => chosen.has(d.id));
  if (picked.length !== chosen.size || picked.some((d) => !OPEN.includes(d.status))) {
    throw new ProblemException('sale.entitlement_not_cancellable', {
      errors: [
        {
          path: `${path}.entitlementIds`,
          message: 'Só as doses ainda a aplicar deste pacote podem sair (as aplicadas ou canceladas, não)',
        },
      ],
    });
  }
  const original = all.reduce((sum, d) => sum + cents(d.allocatedAmount!), 0n);
  const amount = packageRefundCents({
    itemTotalCents: original,
    doses: all.map((d) => ({
      listPriceCents: cents(d.listPrice!),
      state: d.status === 'cancelled' || chosen.has(d.id) ? 'cancelled' : d.status === 'applied' ? 'applied' : 'kept',
    })),
    alreadyRefundedCents: original - cents(item.total),
  });
  const stays = all.some((d) => d.status === 'applied' || (OPEN.includes(d.status) && !chosen.has(d.id)));
  return {
    item,
    quantity: picked.length,
    itemCancelled: stays ? 0 : 1,
    amount,
    entitlementIds: picked.map((d) => d.id),
    scheduledIds: picked.filter((d) => d.status !== 'pending').map((d) => d.id),
  };
}

/**
 * Aplica o cancelamento dos itens (doses a aplicar → canceladas; total do item desce). As agendadas ou reservadas saem
 * do agendamento antes (reserva liberada; o horário que fica sem dose é cancelado).
 */
export async function applyCancellation(
  tx: TenantTransactionClient,
  lines: Awaited<ReturnType<typeof cancellationOf>>['lines'],
  by: string,
  now: Date,
): Promise<void> {
  await detachEntitlements(
    tx,
    lines.flatMap((l) => l.scheduledIds),
    by,
    now,
  );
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
        cancelledQuantity: { increment: line.itemCancelled },
        total: { decrement: centsToMoney(line.amount) },
      },
    });
  }
}
