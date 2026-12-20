import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';

/** Linhas da ADR-0057 acrescentadas à rede de teste, para a matriz de RLS e a eliminação da rede. */
export interface AssessmentFixture {
  companyRoot: string;
  fiscalAssessmentId: string;
}

/**
 * A retenção de um contrato, um ajuste, os valores da Receita e a apuração de janeiro de 2027 fechada. O fechamento é do dono
 * do banco: a aplicação só fecha pela função, que calcula os valores.
 */
export async function addAssessmentRows(
  client: PrismaClient,
  owner: PrismaClient,
  f: TenantFixture,
): Promise<AssessmentFixture> {
  const context = { tenantId: f.tenantId, userId: f.userId };
  const month = new Date('2027-01-01T00:00:00Z');
  const companyRoot = await runInTenantTransaction(client, context, async (tx) => {
    const { cnpj } = await tx.legalEntity.findUniqueOrThrow({
      where: { id: f.legalEntityId },
      select: { cnpj: true },
    });
    const root = cnpj.slice(0, 8);
    const base = { tenantId: f.tenantId, recordedBy: f.userId };
    await tx.companyContractWithholding.create({
      data: { ...base, contractId: f.contractId, sphere: 'private', onSite: false },
    });
    await tx.fiscalAssessmentAdjustment.create({
      data: { ...base, companyRoot: root, month, tax: 'cbs', amount: '1.00', reason: 'Ajuste de teste' },
    });
    await tx.fiscalAssessmentReference.create({
      data: {
        ...base,
        companyRoot: root,
        month,
        cbsDebits: '10.00',
        cbsCredits: '0.00',
        cbsBalance: '10.00',
        ibsDebits: '0.00',
        ibsCredits: '0.00',
        ibsBalance: '0.00',
      },
    });
    return root;
  });
  const fiscalAssessmentId = await runInTenantTransaction(owner, context, async (tx) => {
    const { id } = await tx.fiscalAssessment.create({
      data: { tenantId: f.tenantId, companyRoot, month, headLegalEntityId: f.legalEntityId, closedBy: f.userId },
      select: { id: true },
    });
    const line = { tenantId: f.tenantId, assessmentId: id, dueOn: new Date('2027-03-31T00:00:00Z') };
    const zero = { carriedIn: '0.00', credits: '0.00', carriedOut: '0.00' };
    await tx.fiscalAssessmentLine.createMany({
      data: [
        { ...line, ...zero, tax: 'cbs', debits: '10.00', adjustments: '1.00', payable: '11.00' },
        { ...line, ...zero, tax: 'ibs', debits: '0.00', adjustments: '0.00', payable: '0.00' },
      ],
    });
    await tx.fiscalAssessmentEntity.create({
      data: {
        tenantId: f.tenantId,
        assessmentId: id,
        tax: 'cbs',
        legalEntityId: f.legalEntityId,
        debits: '10.00',
        credits: '0.00',
      },
    });
    return id;
  });
  return { companyRoot, fiscalAssessmentId };
}
