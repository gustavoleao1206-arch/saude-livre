import { AUTOMATIC_EXPENSE_CATEGORY_KEYS } from '@sl/contracts';

/** O que as telas de lançamento à mão precisam saber da categoria. */
export const CATEGORY_RULE_SELECT = {
  status: true,
  direction: true,
  systemKey: true,
  parent: { select: { systemKey: true } },
} as const;
interface CategoryRule {
  readonly status: string;
  readonly direction: string;
  readonly systemKey: string | null;
  readonly parent: { readonly systemKey: string | null } | null;
}
const AUTOMATIC = new Set<string>(AUTOMATIC_EXPENSE_CATEGORY_KEYS);

/** Por que a categoria não serve a uma despesa lançada à mão; nulo quando serve. */
export const expenseCategoryRefusal = (category: CategoryRule | null): string | null => {
  if (category?.status !== 'active' || category.direction !== 'expense')
    return 'Selecione uma categoria de despesa ativa';
  // ADR-0057: a conta da CBS e do IBS lançada à mão deduziria o imposto duas vezes.
  if (AUTOMATIC.has(category.systemKey ?? '') || AUTOMATIC.has(category.parent?.systemKey ?? '')) {
    return 'A conta de CBS e IBS nasce quando a apuração do mês é fechada. Selecione outra categoria';
  }
  return null;
};
