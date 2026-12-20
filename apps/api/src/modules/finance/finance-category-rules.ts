import { AUTOMATIC_EXPENSE_CATEGORY_KEYS, TITLE_ONLY_EXPENSE_CATEGORY_KEYS } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** O que as telas de lançamento à mão precisam saber da categoria. */
export const CATEGORY_RULE_SELECT = {
  id: true,
  status: true,
  direction: true,
  systemKey: true,
  parent: { select: { systemKey: true } },
} as const;
interface CategoryRule {
  readonly id: string;
  readonly status: string;
  readonly direction: string;
  readonly systemKey: string | null;
  readonly parent: { readonly systemKey: string | null } | null;
}
const isOneOf = (category: CategoryRule, keys: readonly string[]): boolean =>
  keys.includes(category.systemKey ?? '') || keys.includes(category.parent?.systemKey ?? '');

/** (ADR-0058) As categorias ligadas à conta Imobilizado, pelo padrão ou pelo vínculo da rede. */
export const fixedAssetCategories = async (tx: TenantTransactionClient): Promise<ReadonlySet<string>> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT split_part(r.rule, ':', 2) AS id FROM accounting_rules r
      JOIN accounting_accounts a ON a.tenant_id = r.tenant_id AND a.id = r.account_id AND a.system_key = 'fixed_assets'
     WHERE r.rule LIKE 'category:%'`;
  return new Set(rows.map((r) => r.id));
};

/**
 * Por que a categoria não serve a uma despesa lançada à mão; nulo quando serve. A despesa que não é conta a pagar (caixa e
 * ajuste de baixa) passa as categorias do Imobilizado, que ela não aceita.
 */
export const expenseCategoryRefusal = (
  category: CategoryRule | null,
  assetCategories?: ReadonlySet<string>,
): string | null => {
  if (category?.status !== 'active' || category.direction !== 'expense')
    return 'Selecione uma categoria de despesa ativa';
  // ADR-0057: a conta da CBS e do IBS lançada à mão deduziria o imposto duas vezes.
  if (isOneOf(category, AUTOMATIC_EXPENSE_CATEGORY_KEYS)) {
    return 'A conta de CBS e IBS nasce quando a apuração do mês é fechada. Selecione outra categoria';
  }
  // ADR-0058: o bem é cadastrado a partir da conta a pagar.
  if (assetCategories && (assetCategories.has(category.id) || isOneOf(category, TITLE_ONLY_EXPENSE_CATEGORY_KEYS))) {
    return 'Compra de imobilizado entra em Contas a pagar. Selecione outra categoria';
  }
  return null;
};
