import {
  allocateLargestRemainder,
  centsToMoney,
  type DiscountRequest,
  effectiveDiscountPercent,
  moneyToCents,
  percentOfCents,
  percentToBasisPoints,
} from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';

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

export { centsToMoney };
