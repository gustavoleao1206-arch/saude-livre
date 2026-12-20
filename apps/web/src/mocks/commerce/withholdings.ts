import * as C from "@sl/contracts";

/** Retenções na fonte por tributo (ADR-0057 §4 e §5) na API fictícia. */

/** O previsto menos o que as baixas já retiveram; o que já foi todo retido sai da lista. */
export const withholdingsLeft = (
  planned: readonly C.Withholding[],
  settled: readonly (readonly C.Withholding[])[],
): C.Withholding[] => {
  const used = settled.flat();
  return planned.flatMap(({ tax, amount }) => {
    const left = used.reduce(
      (sum, w) => (w.tax === tax ? sum - C.moneyToCents(w.amount) : sum),
      C.moneyToCents(amount),
    );
    return left > 0n ? [{ tax, amount: C.centsToMoney(left) }] : [];
  });
};
/** Na ordem dos tributos e com duas casas, como a API guarda. */
export const orderedWithholdings = (items: readonly C.Withholding[]): C.Withholding[] =>
  C.WITHHOLDING_TAXES.flatMap((tax) =>
    items.filter((w) => w.tax === tax).map((w) => ({ tax, amount: C.centsToMoney(C.moneyToCents(w.amount)) })),
  );
