import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';
import type { SanitaryFixture } from './sanitary.js';
import type { TransferFixture } from './transfers.js';

/** Linhas do Contábil (ADR-0056 e ADR-0058) acrescentadas à rede de teste, para a matriz de RLS e a eliminação da rede. */
export interface AccountingFixture {
  accountingAccountId: string;
  accountingGroupId: string;
  accountingCostCenterId: string;
  accountingClosingId: string;
  accountingEntryId: string;
  /** (ADR-0058) Um bem com uma mudança de unidade. */
  fixedAssetId: string;
}

/**
 * O plano de contas padrão, um centro de custo, um vínculo, uma dispensa, a conferência de uma perda e um mês fechado com um
 * lançamento; um bem do imobilizado que mudou de unidade. O fechamento é do dono do banco: a aplicação só fecha pela função, que exige o mês terminado.
 */
export async function addAccountingRows(
  client: PrismaClient,
  owner: PrismaClient,
  f: TenantFixture & Pick<SanitaryFixture, 'disposalId'> & Pick<TransferFixture, 'transferUnitId'>,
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
    const asset = await tx.fixedAsset.create({
      data: {
        tenantId: f.tenantId,
        number: 1,
        source: 'prior',
        unitId: f.unitId,
        legalEntityId: f.legalEntityId,
        name: 'Câmara fria de teste',
        kind: 'cold_chain',
        use: 'service',
        cost: '12000.00',
        acquiredOn: new Date('2026-01-10T00:00:00Z'),
        inServiceOn: new Date('2026-01-10T00:00:00Z'),
        lifeMonths: 120,
        equipmentId: f.coldEquipmentId,
        createdBy: f.userId,
      },
      select: { id: true },
    });
    await tx.fixedAssetMove.create({
      data: {
        tenantId: f.tenantId,
        assetId: asset.id,
        fromUnitId: f.unitId,
        fromLegalEntityId: f.legalEntityId,
        unitId: f.transferUnitId,
        legalEntityId: f.legalEntityId,
        movedOn: new Date('2026-02-01T00:00:00Z'),
        reason: 'Mudança de teste',
        recordedBy: f.userId,
      },
    });
    await tx.fixedAssetUndoneDisposal.create({
      data: {
        tenantId: f.tenantId,
        assetId: asset.id,
        kind: 'lost',
        disposedOn: new Date('2026-02-10T00:00:00Z'),
        reason: 'Baixa de teste',
        disposedAt: new Date('2026-02-10T12:00:00Z'),
        disposedBy: f.userId,
        undoReason: 'O bem foi achado',
        undoneBy: f.userId,
      },
    });
    const { startsOn } = await tx.accountingSettings.findUniqueOrThrow({ where: { tenantId: f.tenantId } });
    return { account, costCenterId: costCenter.id, assetId: asset.id, startsOn };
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
      fixedAssetId: base.assetId,
    };
  });
}
