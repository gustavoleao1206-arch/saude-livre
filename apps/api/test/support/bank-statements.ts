import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';

/** Linhas da conciliação bancária (ADR-0059) acrescentadas à rede de teste, para a matriz de RLS e a eliminação da rede. */
export interface BankStatementFixture {
  bankImportId: string;
  bankLineId: string;
  bankReconciliationId: string;
  bankMovementId: string;
}

/** Um extrato com o lançamento da baixa do fixture, já conciliado com ela. */
export async function addBankStatementRows(client: PrismaClient, f: TenantFixture): Promise<BankStatementFixture> {
  return runInTenantTransaction(client, { tenantId: f.tenantId, userId: f.userId }, async (tx) => {
    const movement = await tx.financeMovement.findFirstOrThrow({
      where: { accountId: f.bankAccountId, kind: 'settlement' },
      select: { id: true, amount: true, businessDate: true },
    });
    const statement = await tx.bankStatementImport.create({
      data: {
        tenantId: f.tenantId,
        accountId: f.bankAccountId,
        fileHash: 'a'.repeat(64),
        periodStart: movement.businessDate,
        periodEnd: movement.businessDate,
        lineCount: 1,
        addedCount: 1,
        importedBy: f.userId,
      },
      select: { id: true },
    });
    const line = await tx.bankStatementLine.create({
      data: {
        tenantId: f.tenantId,
        importId: statement.id,
        accountId: f.bankAccountId,
        position: 0,
        postedOn: movement.businessDate,
        amount: movement.amount,
        fitId: '1',
        type: 'CREDIT',
        memo: 'CREDITO DE TESTE',
      },
      select: { id: true },
    });
    const [done] = await tx.$queryRaw<{ id: string }[]>`
      SELECT bank_reconcile(${f.bankAccountId}::uuid, 'match', ${[line.id]}::uuid[], ${[movement.id]}::uuid[], NULL, NULL,
                            ${f.userId}::uuid) AS id`;
    return {
      bankImportId: statement.id,
      bankLineId: line.id,
      bankReconciliationId: done!.id,
      bankMovementId: movement.id,
    };
  });
}
