import * as C from "@sl/contracts";

/** As receitas que não são de venda: a venda nasce na tela dela, com o recibo e a nota. */
export const incomeCategoriesWithoutSales = (categories: C.FinanceCategory[]) =>
  categoriesWithout(categories, "income", C.SALE_INCOME_CATEGORY_KEYS);
/** As despesas que se lançam à mão: a conta de CBS e IBS nasce quando a apuração é fechada (ADR-0057). */
export const manualExpenseCategories = (categories: C.FinanceCategory[]) =>
  categoriesWithout(categories, "expense", C.AUTOMATIC_EXPENSE_CATEGORY_KEYS);
/** As despesas fora do Contas a pagar (ajuste de baixa e caixa): a compra de imobilizado só entra como conta (ADR-0058). */
export const otherExpenseCategories = (categories: C.FinanceCategory[]) =>
  categoriesWithout(categories, "expense", [
    ...C.AUTOMATIC_EXPENSE_CATEGORY_KEYS,
    ...C.TITLE_ONLY_EXPENSE_CATEGORY_KEYS,
  ]);
function categoriesWithout(
  categories: C.FinanceCategory[],
  direction: C.FinanceCategory["direction"],
  keys: readonly C.FinanceSystemCategoryKey[],
) {
  const blocked = new Set(categories.filter((c) => keys.some((k) => k === c.systemKey)).map((c) => c.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of categories)
      if (c.parentId && blocked.has(c.parentId) && !blocked.has(c.id)) {
        blocked.add(c.id);
        changed = true;
      }
  }
  return categories.filter((c) => c.status === "active" && c.direction === direction && !blocked.has(c.id));
}
