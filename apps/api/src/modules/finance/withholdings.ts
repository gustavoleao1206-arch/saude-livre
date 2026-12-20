import { centsToMoney, moneyToCents, type Withholding, WITHHOLDING_TAXES, type WithholdingTax } from '@sl/contracts';

/** Retenções na fonte por tributo (ADR-0057 §4 e §5): no banco, `{"irrf": "15.00"}`; no contrato, uma lista na ordem de sempre. */

export const withholdingItems = (stored: unknown): Withholding[] => {
  const amounts = (stored ?? {}) as Partial<Record<WithholdingTax, string>>;
  return WITHHOLDING_TAXES.flatMap((tax) => {
    const amount = amounts[tax];
    return amount === undefined ? [] : [{ tax, amount }];
  });
};
export const storedWithholdings = (items: readonly Withholding[]): Partial<Record<WithholdingTax, string>> =>
  Object.fromEntries(items.map((w) => [w.tax, centsToMoney(moneyToCents(w.amount))]));

/** O previsto menos o que as baixas já retiveram, por tributo; o que já foi todo retido sai da lista. */
export const withholdingsLeft = (planned: unknown, settled: readonly unknown[]): Withholding[] => {
  const used = settled.flatMap(withholdingItems);
  return withholdingItems(planned).flatMap(({ tax, amount }) => {
    const left = used.reduce((sum, w) => (w.tax === tax ? sum - moneyToCents(w.amount) : sum), moneyToCents(amount));
    return left > 0n ? [{ tax, amount: centsToMoney(left) }] : [];
  });
};
