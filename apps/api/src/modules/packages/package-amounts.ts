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
  const requested = new Set(itemIds);
  const bySale = new Map<string, typeof lines>();
  for (const line of lines) {
    const group = bySale.get(line.saleId) ?? [];
    group.push(line);
    bySale.set(line.saleId, group);
  }
  for (const sale of sales) {
    const siblings = (bySale.get(sale.id) ?? []).sort((a, b) => a.id.localeCompare(b.id));
    const weights = siblings.map((l) => moneyToCents(m2(l.total)));
    const netPaid =
      moneyToCents(m2(sale.paidTotal)) -
      moneyToCents(m2(sale.refundedTotal)) -
      moneyToCents(m2(sale.refundPendingTotal));
    const open = moneyToCents(m2(sale.total)) - netPaid;
    const paid = allocateLargestRemainder(netPaid > 0n ? netPaid : 0n, weights);
    const toReceive = allocateLargestRemainder(open > 0n ? open : 0n, weights);
    siblings.forEach((line, i) => {
      if (requested.has(line.id))
        out.set(line.id, { total: weights[i] ?? 0n, paid: paid[i] ?? 0n, toReceive: toReceive[i] ?? 0n });
    });
  }
  return out;
}
