import { parsePaymentCode } from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/**
 * (ADR-0064) O boleto de valor certo vale para uma conta só: o mesmo código em duas contas é a mesma despesa lançada duas
 * vezes. A trava por código faz dois envios ao mesmo tempo esperarem um pelo outro. O código sem valor (boleto em aberto,
 * que se paga mais de uma vez) não entra na regra.
 */
export async function assertPaymentCodesFree(
  tx: TenantTransactionClient,
  tenantId: string,
  codes: readonly (string | null | undefined)[],
  exceptTitleIds: readonly string[] = [],
): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const fixed = [...new Set(codes.filter((c): c is string => !!c))]
    .filter((code) => {
      const parsed = parsePaymentCode(code, today);
      return parsed.ok && parsed.amount !== null;
    })
    .sort();
  if (fixed.length === 0) return;
  for (const code of fixed) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:payment-code:${tenantId}:${code}`}))`;
  }
  const taken = await tx.financeTitle.findFirst({
    where: { paymentCode: { in: fixed }, status: { not: 'cancelled' }, id: { notIn: [...exceptTitleIds] } },
    select: { id: true },
  });
  if (taken) throw new ProblemException('finance.payment_code_in_use');
}
