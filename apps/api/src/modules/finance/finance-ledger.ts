import type { ProblemCode } from '@sl/contracts';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/**
 * Tipos aceitos pela `finance_post` (ADR-0011 §3). A função tira da referência o valor, a conta e a
 * unidade: quem chama passa só o tipo e o id do registro de negócio.
 */
export type FinancePostKind =
  | 'opening'
  | 'sale_payment'
  | 'sale_refund'
  | 'cash_expense'
  // 0.16.0: receita extra do caixa e o estorno pedido no caixa (pedido aprovado).
  | 'cash_income'
  | 'cash_reversal'
  | 'payment_reversal'
  | 'transfer_dispatch'
  | 'transfer_direct'
  | 'transfer_receive'
  | 'session_opening_difference'
  | 'session_closing_difference'
  // 4b: baixa de títulos (lote) e o estorno de uma linha.
  | 'settlement'
  | 'settlement_reversal'
  // 0.23.0 (C-23, G6): estorno da transferência entre contas e do depósito.
  | 'transfer_reversal';

/** Recusas da `finance_post` → Problem (o código vem no início da mensagem do banco). */
const POST_REFUSALS: Readonly<Record<string, ProblemCode>> = {
  finance_post_not_found: 'resource.not_found',
  finance_post_state: 'finance.invalid_transition',
  finance_insufficient_balance: 'finance.insufficient_balance',
  finance_entity_mismatch: 'finance.entity_mismatch',
  finance_session_closed: 'cash.session_not_open',
  finance_session_day_over: 'cash.session_day_over',
  finance_account_inactive: 'finance.account_inactive',
  finance_opening_closed: 'finance.opening_closed',
  // 4b: as recusas das linhas da baixa.
  finance_settlement_context: 'finance.invalid_transition',
  finance_settlement_exceeds_open: 'finance.settlement_exceeds_open',
  // 0.16.0: as guardas da receita extra e do pedido de estorno.
  cash_income_category: 'validation_failed',
  cash_reversal_state: 'finance.invalid_transition',
  // 0.78.0 (ADR-0059): o estorno de um lançamento já conciliado com o extrato, e a data da transferência.
  finance_movement_reconciled: 'finance.movement_reconciled',
  finance_transfer_day: 'finance.invalid_transition',
};

export interface FinancePostOptions {
  /** Troca o Problem de saldo insuficiente (ex.: `cash.insufficient_balance` no caixa). */
  readonly insufficient?: ProblemCode;
}

/**
 * Lança no razão financeiro pela ÚNICA porta do saldo (`finance_post`, SECURITY DEFINER). Devolve o
 * id do movimento principal, ou nulo quando não há o que lançar (diferença zero).
 */
export async function postFinance(
  tx: TenantTransactionClient,
  kind: FinancePostKind,
  refId: string,
  recordedBy: string,
  options: FinancePostOptions = {},
): Promise<string | null> {
  try {
    const [row] = await tx.$queryRaw<{ id: string | null }[]>`
      SELECT finance_post(${kind}::text, ${refId}::uuid, ${recordedBy}::uuid)::text AS id`;
    return row?.id ?? null;
  } catch (error) {
    const code = databaseCodeOf(error);
    let problem = code ? POST_REFUSALS[code] : undefined;
    if (problem === 'finance.insufficient_balance' && options.insufficient) problem = options.insufficient;
    if (problem) throw new ProblemException(problem);
    throw error;
  }
}

/** Saldo atual de uma conta (zero sem lançamento). Leitura simples: quem precisa do saldo sob trava usa a função. */
export async function balanceOf(tx: TenantTransactionClient, accountId: string): Promise<string> {
  const row = await tx.financeBalance.findFirst({ where: { accountId }, select: { balance: true } });
  return row ? row.balance.toFixed(2) : '0.00';
}
