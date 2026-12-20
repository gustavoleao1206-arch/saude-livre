import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';

/** ADR-0059 §10 — a conta bancária sem unidade é da rede; a da unidade segue o acesso da unidade. */
export const readsNetwork = (auth: RequestAuth): boolean => networkPermissions(auth.grants).includes('finance.read');

/** Filtro por unidade das listas do financeiro: nulo para quem lê a rede. */
export const readableUnits = (auth: RequestAuth): string[] | null =>
  readsNetwork(auth) ? null : unitsWith(auth.grants, auth.units, 'finance.read');

export const writesAccount = (auth: RequestAuth, account: { unitId: string | null }): boolean =>
  account.unitId
    ? hasAt(auth.grants, account.unitId, 'finance.write')
    : networkPermissions(auth.grants).includes('finance.write');

export const readableBankAccounts = (auth: RequestAuth): Prisma.FinanceAccountWhereInput => {
  const units = readableUnits(auth);
  return { kind: 'bank', ...(units ? { unitId: { in: units } } : {}) };
};

/** A conta bancária que a pessoa pode ler (ou em que lança). Sem acesso, a mesma resposta da conta inexistente. */
export async function bankAccountOf(
  tx: TenantTransactionClient,
  auth: RequestAuth,
  id: string,
  mode: 'read' | 'write' = 'read',
) {
  const account = await tx.financeAccount.findFirst({ where: { AND: [{ id }, readableBankAccounts(auth)] } });
  if (!account) throw new ProblemException('resource.not_found');
  if (mode === 'write' && !writesAccount(auth, account)) throw new ProblemException('access.forbidden');
  return account;
}
export type BankAccountRow = Awaited<ReturnType<typeof bankAccountOf>>;
