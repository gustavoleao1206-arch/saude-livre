import {
  advanceTaxDebit,
  advanceTaxMovements,
  type AssessmentTax,
  assessmentDueRule,
  type AssessmentTaxFigures,
  ASSESSMENT_TAXES,
  assessTax,
  centsToMoney,
  FISCAL_ASSESSMENT_START,
  moneyToCents,
} from '@sl/contracts';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { monthOf, monthStart, nextMonth } from '../../accounting/accounting-scope.js';
import { previousBusinessDay } from '../../finance/business-days.js';
import { dateOf } from '../../stock/stock-views.js';
import { bySale, daysOf, type SaleEventRow, saleTaxRules } from '../advance-taxes/sale-taxes.js';

/** As contas da apuração de CBS e IBS (ADR-0057 §2). Nada aqui grava. */

export type TaxCents = Record<AssessmentTax, bigint>;
export const noTax = (): TaxCents => ({ cbs: 0n, ibs: 0n });
export interface MonthDebits extends TaxCents {
  /** Valor sem alíquota cadastrada no dia: fora da conta. */
  withoutRule: bigint;
}

/** Uma mudança por vez na apuração da empresa: fechar, reabrir, ajustar e lançar crédito. O banco usa a mesma chave. */
export const lockAssessment = (tx: TenantTransactionClient, tenantId: string, root: string): Promise<number> =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sl:assessment:${tenantId}:${root}`}, 0))`;

/** O primeiro mês ainda não fechado da empresa. */
export async function assessmentOpenMonth(
  tx: TenantTransactionClient,
  tenantId: string,
  root: string,
): Promise<string> {
  const [row] = await tx.$queryRaw<{ month: Date }[]>`
    SELECT fiscal_assessment_open_month(${tenantId}::uuid, ${root}::text) AS month`;
  return monthOf(row!.month);
}

/** Os débitos de cada mês e CNPJ, do mês `from` ao dia `until`: a conta da antecipação, venda a venda. */
export async function assessmentDebits(
  tx: TenantTransactionClient,
  entities: readonly string[],
  from: string,
  until: string,
): Promise<Map<string, Map<string, MonthDebits>>> {
  const start = monthStart(from);
  // As vendas com movimento no período ou com saldo antes dele; a já encerrada não muda nada.
  const rows = await tx.$queryRaw<SaleEventRow[]>`
    WITH d AS (
      SELECT v.sale_id, v.legal_entity_id, v.occurred_on, v.tax_on, sum(v.received - v.returned) AS net_received,
             sum(v.recognized) AS recognized
        FROM sale_customer_events v
       WHERE v.legal_entity_id = ANY(${[...entities]}::uuid[]) AND v.occurred_on <= ${until}::date
       GROUP BY 1, 2, 3, 4)
    SELECT d.sale_id, d.legal_entity_id, d.occurred_on::text, d.tax_on::text,
           (d.net_received * 100)::bigint AS net_cents, (d.recognized * 100)::bigint AS recognized_cents
      FROM d
     WHERE d.sale_id IN (SELECT x.sale_id FROM d x GROUP BY x.sale_id HAVING max(x.occurred_on) >= ${start}::date)`;
  const taxOf = await saleTaxRules(tx, entities);
  const out = new Map<string, Map<string, MonthDebits>>();
  for (const [, events] of bySale(rows)) {
    const entity = events[0]!.legal_entity_id;
    for (const m of advanceTaxMovements(daysOf(events), taxOf.get(entity)!).movements) {
      if (m.on < start) continue;
      const month = m.on.slice(0, 7);
      const byEntity = out.get(month) ?? new Map<string, MonthDebits>();
      out.set(month, byEntity);
      const total = byEntity.get(entity) ?? { ...noTax(), withoutRule: 0n };
      byEntity.set(entity, total);
      const debit = advanceTaxDebit(m);
      total.cbs += debit.cbsCents;
      total.ibs += debit.ibsCents;
      total.withoutRule += m.withoutRuleCents;
    }
  }
  return out;
}

/** Os créditos confirmados para cada mês, menos os estornos do mês, por CNPJ. */
export async function assessmentCredits(
  tx: TenantTransactionClient,
  entities: readonly string[],
  from: string,
  to: string,
): Promise<Map<string, Map<string, TaxCents>>> {
  const rows = await tx.$queryRaw<{ month: Date; legal_entity_id: string; cbs: bigint; ibs: bigint }[]>`
    SELECT n.month, c.legal_entity_id,
           (sum(CASE n.kind WHEN 'reversal' THEN -n.cbs_amount ELSE n.cbs_amount END) * 100)::bigint AS cbs,
           (sum(CASE n.kind WHEN 'reversal' THEN -n.ibs_amount ELSE n.ibs_amount END) * 100)::bigint AS ibs
      FROM fiscal_credit_entries n
      JOIN fiscal_credits c ON c.tenant_id = n.tenant_id AND c.id = n.credit_id
     WHERE n.month BETWEEN ${monthStart(from)}::date AND ${monthStart(to)}::date
       AND c.legal_entity_id = ANY(${[...entities]}::uuid[])
     GROUP BY 1, 2`;
  const out = new Map<string, Map<string, TaxCents>>();
  for (const r of rows) {
    const month = monthOf(r.month);
    const byEntity = out.get(month) ?? new Map<string, TaxCents>();
    byEntity.set(r.legal_entity_id, { cbs: r.cbs, ibs: r.ibs });
    out.set(month, byEntity);
  }
  return out;
}

/** O vencimento e a estimativa; a data que não é dia útil volta para o dia útil anterior. Nulos no ano de teste. */
export function assessmentDueDates(
  tax: AssessmentTax,
  month: string,
): { dueOn: string | null; estimateDueOn: string | null } {
  if (month < FISCAL_ASSESSMENT_START) return { dueOn: null, estimateDueOn: null };
  const rule = assessmentDueRule(tax, month);
  const last = (monthsAfter: number): string => {
    let end = month;
    for (let i = 0; i <= monthsAfter; i += 1) end = nextMonth(end);
    const day = new Date(`${monthStart(end)}T00:00:00Z`);
    return dateOf(previousBusinessDay(new Date(day.getTime() - 86_400_000)));
  };
  const fifteenth = (monthsAfter: number): string => {
    let at = month;
    for (let i = 0; i < monthsAfter; i += 1) at = nextMonth(at);
    return dateOf(previousBusinessDay(new Date(`${at}-15T00:00:00Z`)));
  };
  return {
    dueOn: rule.day === 'last' ? last(rule.monthsAfter) : fifteenth(rule.monthsAfter),
    estimateDueOn: rule.estimate ? last(1) : null,
  };
}

export interface TaxParts {
  readonly carriedIn: bigint;
  readonly debits: bigint;
  readonly credits: bigint;
  readonly adjustments: bigint;
}
export function taxFigures(tax: AssessmentTax, month: string, parts: TaxParts): AssessmentTaxFigures {
  const { payable, carriedOut } = assessTax(parts);
  return {
    carriedIn: centsToMoney(parts.carriedIn),
    debits: centsToMoney(parts.debits),
    credits: centsToMoney(parts.credits),
    adjustments: centsToMoney(parts.adjustments),
    payable: centsToMoney(payable),
    carriedOut: centsToMoney(carriedOut),
    ...assessmentDueDates(tax, month),
  };
}

export const sumTaxes = (list: Iterable<TaxCents>): TaxCents => {
  const total = noTax();
  for (const item of list) for (const tax of ASSESSMENT_TAXES) total[tax] += item[tax];
  return total;
};
export const centsOf = (value: { toFixed(d: number): string }): bigint => moneyToCents(value.toFixed(2));
