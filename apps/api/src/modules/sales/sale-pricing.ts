import {
  allocateLargestRemainder,
  centsToMoney,
  type DiscountRequest,
  effectiveDiscountPercent,
  moneyToCents,
  percentOfCents,
  percentToBasisPoints,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** Item já com o preço de tabela (centavos por dose) e o desconto pedido. */
export interface PricedLine {
  readonly listPriceCents: bigint;
  readonly quantity: number;
  readonly discount: DiscountRequest | null;
}

export interface PricedTotals {
  readonly lines: { gross: bigint; discount: bigint; total: bigint }[];
  readonly gross: bigint;
  readonly discount: bigint;
  readonly total: bigint;
  /** Percentual efetivo ("15.00"), base da alçada (2.4.3). */
  readonly percent: string;
}

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

const discountCents = (base: bigint, discount: DiscountRequest | null, path: string): bigint => {
  if (!discount) return 0n;
  const value = discount.kind === 'percent' ? percentOfCents(base, discount.value) : moneyToCents(discount.value);
  if (value > base) throw fieldError(path, 'O desconto passa do valor');
  return value;
};

/**
 * Totais da venda (2.4.3, 2.4.15): desconto do item sobre o bruto do item; desconto da venda sobre a
 * soma, rateado nos itens pelo MAIOR RESTO (a soma sempre fecha); tudo em centavos inteiros.
 */
export function priceSale(lines: readonly PricedLine[], saleDiscount: DiscountRequest | null): PricedTotals {
  const gross = lines.map((l) => l.listPriceCents * BigInt(l.quantity));
  const own = lines.map((l, i) => discountCents(gross[i]!, l.discount, `items.${String(i)}.discount`));
  const subtotal = gross.map((g, i) => g - own[i]!);
  const sum = subtotal.reduce((a, b) => a + b, 0n);
  const saleCents = discountCents(sum, saleDiscount, 'saleDiscount');
  const allocated = allocateLargestRemainder(saleCents, subtotal);
  const out = lines.map((_, i) => {
    const discount = own[i]! + allocated[i]!;
    return { gross: gross[i]!, discount, total: gross[i]! - discount };
  });
  const grossTotal = gross.reduce((a, b) => a + b, 0n);
  const discountTotal = out.reduce((a, b) => a + b.discount, 0n);
  return {
    lines: out,
    gross: grossTotal,
    discount: discountTotal,
    total: grossTotal - discountTotal,
    percent: effectiveDiscountPercent(discountTotal, grossTotal),
  };
}

/** O percentual efetivo cabe na alçada? (centésimos de ponto percentual). */
export const withinPercent = (percent: string, limit: string): boolean =>
  percentToBasisPoints(percent) <= percentToBasisPoints(limit);

/**
 * O desconto cabe na alçada, em centavos e sem arredondar o percentual (revisão da 4a, N10):
 * desconto ≤ bruto × alçada. Com o percentual arredondado, R$ 1.000,49 sobre R$ 10.000,00 passava em 10 %.
 */
export const withinLimit = (discountCents: bigint, grossCents: bigint, limit: string): boolean =>
  discountCents * 10000n <= grossCents * percentToBasisPoints(limit);

export { centsToMoney };

/** Maior alçada de desconto da pessoa na unidade (vínculos da unidade e de rede; sem linha = 0 %). */
export async function discountLimitAt(tx: TenantTransactionClient, auth: RequestAuth, unitId: string): Promise<string> {
  const roleIds = auth.grants.filter((g) => g.unitId === null || g.unitId === unitId).map((g) => g.roleId);
  const rows = await tx.saleDiscountLimit.findMany({
    where: { roleId: { in: roleIds } },
    select: { maxPercent: true },
  });
  return rows.reduce(
    (best, r) => (withinPercent(best, r.maxPercent.toFixed(2)) ? r.maxPercent.toFixed(2) : best),
    '0.00',
  );
}
