import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction, type TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import { postConsumable } from '../../src/modules/stock/consumable-ledger.js';
import type { ConsumableFixture } from './consumables.js';
import type { TenantFixture } from './fixtures.js';
import type { NfeFixture } from './nfe.js';

/** Linhas da ADR-0054 §14 acrescentadas à rede de teste, para a matriz de RLS e a eliminação da rede. */
export interface CreditFixture {
  fiscalCreditId: string;
  fiscalCreditLossReviewId: string;
}

/** Uma perda de insumo lançada agora; devolve o movimento. */
export const perderInsumo = (
  tx: TenantTransactionClient,
  f: Pick<TenantFixture, 'unitId' | 'userId'> & Pick<ConsumableFixture, 'consumableId'>,
): Promise<string> =>
  postConsumable(tx, {
    unitId: f.unitId,
    consumableId: f.consumableId,
    kind: 'loss',
    quantity: -1,
    reason: 'Perda de teste',
    recordedBy: f.userId,
  });

/** O crédito do item da nota da rede de teste, confirmado, com uma perda de insumo que estornou parte dele. */
export async function addCreditRows(
  client: PrismaClient,
  f: TenantFixture & NfeFixture & ConsumableFixture,
): Promise<CreditFixture> {
  return runInTenantTransaction(client, { tenantId: f.tenantId, userId: f.userId }, async (tx) => {
    const credit = await tx.fiscalCredit.create({
      data: {
        tenantId: f.tenantId,
        legalEntityId: f.legalEntityId,
        nfeDocumentId: f.nfeDocumentId,
        itemNumber: 1,
        noteNumber: '501',
        referenceOn: new Date('2027-01-05T00:00:00Z'),
        description: 'Seringa de teste',
        cbsHighlighted: '0.90',
        ibsHighlighted: '0.10',
        suggestion: 'eligible',
        rule: 'taxed',
        ruleFrom: new Date('2027-01-01T00:00:00Z'),
        status: 'suggested',
      },
      select: { id: true },
    });
    await tx.$queryRaw`
      SELECT fiscal_credit_post(${credit.id}::uuid, 1, 'confirmation', 0.90, 0.10, NULL, NULL, NULL, ${f.userId}::uuid)::text`;
    const review = await tx.fiscalCreditLossReview.create({
      data: {
        tenantId: f.tenantId,
        movementId: await perderInsumo(tx, f),
        outcome: 'reversed',
        reviewedBy: f.userId,
      },
      select: { id: true },
    });
    await tx.$queryRaw`
      SELECT fiscal_credit_post(
        ${credit.id}::uuid, 2, 'reversal', 0.01, 0, 'lost', NULL, ${review.id}::uuid, ${f.userId}::uuid)::text`;
    return { fiscalCreditId: credit.id, fiscalCreditLossReviewId: review.id };
  });
}
