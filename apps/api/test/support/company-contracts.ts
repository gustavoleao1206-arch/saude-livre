import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';

/** (ADR-0067) Um contrato ativo com condições, unidade, importação, documento, aditivo e tabelas de preço. */
export interface CompanyContractFixture {
  /** O contrato ativo, com um aditivo já aprovado (aceita outro). */
  readonly amendedContractId: string;
  readonly contractImportId: string;
  /** Tabela ainda em rascunho do contrato em rascunho da base. */
  readonly draftPriceTableId: string;
}

export async function addCompanyContractRows(client: PrismaClient, f: TenantFixture): Promise<CompanyContractFixture> {
  return runInTenantTransaction(client, { tenantId: f.tenantId, userId: f.userId }, async (tx) => {
    const { tenantId } = f;
    const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
    const contract = await tx.companyContract.create({
      data: {
        tenantId,
        number: 2,
        companyId: f.companyId,
        unitId: f.unitId,
        startsOn: day('2026-01-01'),
        paymentTermDays: 30,
        createdBy: f.userId,
        updatedBy: f.userId,
      },
    });
    await tx.companyContractTerms.create({
      data: { tenantId, contractId: contract.id, externalNumber: 'CT-2', payer: 'beneficiary', createdBy: f.userId },
    });
    await tx.companyContractUnit.create({
      data: { tenantId, contractId: contract.id, unitId: f.unitId, createdBy: f.userId },
    });
    const table = (contractId: string, sequence: number, amendmentId?: string) =>
      tx.companyContractPriceTable.create({
        data: {
          tenantId,
          contractId,
          sequence,
          validFrom: day('2026-01-01'),
          origin: amendmentId ? 'amendment' : 'manual',
          amendmentId: amendmentId ?? null,
          createdBy: f.userId,
        },
      });
    const first = await table(contract.id, 1);
    await tx.companyContractPriceItem.create({
      data: { tenantId, tableId: first.id, position: 1, itemKind: 'vaccine', vaccineId: f.vaccineId, price: '110.00' },
    });
    await tx.companyContract.update({
      where: { id: contract.id },
      data: { status: 'active', activatedAt: new Date(), activatedBy: f.userId, version: { increment: 1 } },
    });
    await tx.companyContractPriceTable.update({
      where: { id: first.id },
      data: { status: 'approved', approvedAt: new Date(), approvedBy: f.userId },
    });
    const imported = await tx.companyContractImport.create({
      data: { tenantId, kind: 'amendment', status: 'review', contractId: contract.id, createdBy: f.userId },
    });
    const amendment = await tx.companyContractAmendment.create({
      data: {
        tenantId,
        contractId: contract.id,
        sequence: 1,
        effectiveOn: day('2026-06-01'),
        changes: {},
        importId: imported.id,
        createdBy: f.userId,
      },
    });
    await tx.companyContractDocument.create({
      data: {
        tenantId,
        importId: imported.id,
        contractId: contract.id,
        amendmentId: amendment.id,
        kind: 'amendment',
        main: true,
        fileName: 'aditivo.pdf',
        sizeBytes: 1,
        sha256: 'a'.repeat(64),
        data: new Uint8Array([1]),
        createdBy: f.userId,
      },
    });
    await tx.companyContractAmendment.update({
      where: { id: amendment.id },
      data: { status: 'approved', approvedAt: new Date(), approvedBy: f.user2Id },
    });
    const draft = await table(f.contractId, 1);
    return { amendedContractId: contract.id, contractImportId: imported.id, draftPriceTableId: draft.id };
  });
}
