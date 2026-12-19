import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';
import type { SanitaryFixture } from './sanitary.js';

/** Linhas do Contábil (ADR-0056) acrescentadas à rede de teste, para a matriz de RLS e a eliminação da rede. */
export interface AccountingFixture {
  accountingAccountId: string;
  accountingGroupId: string;
  accountingCostCenterId: string;
  accountingClosingId: string;
  accountingEntryId: string;
}

/**
 * O plano de contas padrão, um centro de custo, um vínculo, uma dispensa, a conferência de uma perda e um mês fechado com um
 * lançamento. O fechamento é do dono do banco: a aplicação só fecha pela função, que exige o mês terminado.
 */
export async function addAccountingRows(
  client: PrismaClient,
  owner: PrismaClient,
  f: TenantFixture & Pick<SanitaryFixture, 'disposalId'>,
): Promise<AccountingFixture> {
  const context = { tenantId: f.tenantId, userId: f.userId };
  const base = await runInTenantTransaction(client, context, async (tx) => {
    await tx.$executeRaw`SELECT accounting_seed(${f.tenantId}::uuid)`;
    const account = await tx.accountingAccount.findFirstOrThrow({ where: { systemKey: 'utilities_power' } });
    const costCenter = await tx.accountingCostCenter.create({
      data: { tenantId: f.tenantId, name: 'Marketing', createdBy: f.userId },
      select: { id: true },
    });
    await tx.accountingMapping.create({
      data: {
        tenantId: f.tenantId,
        categoryId: f.expenseCategoryId,
        accountId: account.id,
        costCenterId: costCenter.id,
        updatedBy: f.userId,
      },
    });
    await tx.accountingDocumentWaiver.create({
      data: { tenantId: f.tenantId, titleId: f.manualTitleId, reason: 'Sem nota', waivedBy: f.userId },
    });
    await tx.accountingLossReview.create({
      data: {
        tenantId: f.tenantId,
        disposalId: f.disposalId,
        decision: 'nondeductible',
        note: 'Sem laudo da autoridade',
        reviewedBy: f.userId,
      },
    });
    const { startsOn } = await tx.accountingSettings.findUniqueOrThrow({ where: { tenantId: f.tenantId } });
    return { account, costCenterId: costCenter.id, startsOn };
  });
  return runInTenantTransaction(owner, context, async (tx) => {
    const closing = await tx.accountingClosing.create({
      data: { tenantId: f.tenantId, month: base.startsOn, closedBy: f.userId, entries: 1 },
      select: { id: true },
    });
    const entry = await tx.accountingEntry.create({
      data: {
        tenantId: f.tenantId,
        closingId: closing.id,
        legalEntityId: f.legalEntityId,
        number: 1,
        kind: 'title',
        sourceId: f.manualTitleId,
        postedOn: base.startsOn,
        description: 'Despesa de teste',
      },
      select: { id: true },
    });
    const line = {
      tenantId: f.tenantId,
      entryId: entry.id,
      accountId: base.account.id,
      unitId: f.unitId,
      deductible: true,
    };
    await tx.accountingLine.createMany({
      data: [
        { ...line, position: 1, rule: 'expense', amount: '10.00' },
        { ...line, position: 2, rule: 'payable', amount: '-10.00' },
      ],
    });
    return {
      accountingAccountId: base.account.id,
      accountingGroupId: base.account.parentId!,
      accountingCostCenterId: base.costCenterId,
      accountingClosingId: closing.id,
      accountingEntryId: entry.id,
    };
  });
}
