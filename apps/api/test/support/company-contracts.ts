import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { createUser, systemRoleIds } from './admin.js';
import type { TestApp, TestBrowser } from './auth-app.js';
import type { TenantFixture } from './fixtures.js';

/** Quem ativa o que o administrador lançou: outra pessoa, com o papel Financeiro na rede toda. */
export async function financePerson(
  t: TestApp,
  owner: PrismaClient,
  tenantId: string,
  admin: TestBrowser,
): Promise<{ id: string; browser: TestBrowser }> {
  const roles = await systemRoleIds(owner, tenantId);
  const membership = { roleId: roles.finance, unitId: null };
  const { created, browser } = await createUser(t, admin, { memberships: [membership] }, { login: true });
  return { id: created.user.id, browser: browser! };
}

/** Ativa no banco, em nome de outra pessoa da rede: para o teste em que o contrato ativo é só o ponto de partida. */
export async function activateAsOther(owner: PrismaClient, contractId: string): Promise<void> {
  for (const { id: tenantId } of await owner.tenant.findMany({ select: { id: true } })) {
    const done = await runInTenantTransaction(owner, { tenantId }, async (tx) => {
      const contract = await tx.companyContract.findUnique({ where: { id: contractId }, select: { createdBy: true } });
      if (!contract) return false;
      const other = await tx.user.findFirstOrThrow({
        where: { tenantId, id: { not: contract.createdBy! } },
        select: { id: true },
      });
      const now = new Date();
      await tx.companyContract.update({
        where: { id: contractId },
        data: { status: 'active', activatedAt: now, activatedBy: other.id, version: { increment: 1 } },
      });
      await tx.companyContractPriceTable.updateMany({
        where: { contractId, status: 'draft' },
        data: { status: 'approved', approvedAt: now, approvedBy: other.id },
      });
      return true;
    });
    if (done) return;
  }
  throw new Error('contrato não encontrado');
}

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
      data: { status: 'active', activatedAt: new Date(), activatedBy: f.user2Id, version: { increment: 1 } },
    });
    await tx.companyContractPriceTable.update({
      where: { id: first.id },
      data: { status: 'approved', approvedAt: new Date(), approvedBy: f.user2Id },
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
