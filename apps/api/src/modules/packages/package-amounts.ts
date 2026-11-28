import { allocateLargestRemainder, moneyToCents } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

const m2 = (v: { toFixed(d: number): string }) => v.toFixed(2);

/** Valores de um item de pacote, em centavos. */
export interface PackageItemAmounts {
  readonly total: bigint;
  /** A parte do item no pago líquido da venda (pago − devolvido − devolução pendente). */
  readonly paid: bigint;
  /** A parte do item no que falta receber da venda. */
  readonly toReceive: bigint;
}

/**
 * M09 (C-26, C-27): pago e a receber de cada item de pacote, pelo rateio dos totais dos itens da venda (maior resto). O
 * saldo da venda é o mesmo da tela da venda (`openBalance`); as parcelas do cartão são recebíveis da credenciadora, no
 * financeiro.
 */
export async function packageItemAmounts(
  tx: TenantTransactionClient,
  itemIds: readonly string[],
): Promise<Map<string, PackageItemAmounts>> {
  const out = new Map<string, PackageItemAmounts>();
  if (itemIds.length === 0) return out;
  const items = await tx.saleItem.findMany({ where: { id: { in: [...itemIds] } }, select: { id: true, saleId: true } });
  const saleIds = [...new Set(items.map((i) => i.saleId))];
  const [lines, sales] = await Promise.all([
    tx.saleItem.findMany({ where: { saleId: { in: saleIds } }, select: { id: true, saleId: true, total: true } }),
    tx.sale.findMany({
      where: { id: { in: saleIds } },
      select: { id: true, total: true, paidTotal: true, refundedTotal: true, refundPendingTotal: true },
    }),
  ]);
  const saleOf = new Map(sales.map((s) => [s.id, s]));
  for (const item of items) {
    const sale = saleOf.get(item.saleId)!;
    const siblings = lines.filter((l) => l.saleId === item.saleId).sort((a, b) => a.id.localeCompare(b.id));
    const weights = siblings.map((l) => moneyToCents(m2(l.total)));
    const at = siblings.findIndex((l) => l.id === item.id);
    const netPaid =
      moneyToCents(m2(sale.paidTotal)) -
      moneyToCents(m2(sale.refundedTotal)) -
      moneyToCents(m2(sale.refundPendingTotal));
    const open = moneyToCents(m2(sale.total)) - netPaid;
    const share = (cents: bigint) => allocateLargestRemainder(cents > 0n ? cents : 0n, weights)[at] ?? 0n;
    out.set(item.id, { total: weights[at] ?? 0n, paid: share(netPaid), toReceive: share(open) });
  }
  return out;
}
