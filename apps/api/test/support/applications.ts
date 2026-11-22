import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';
import { postStock } from './stock.js';

/** Linhas do M08 (ADR-0013) acrescentadas à rede de teste, para a matriz de RLS. */
export interface ApplicationFixture {
  /** Lote próprio do M08 (2 doses de saldo inicial; uma vai para a aplicação). */
  applicationLotId: string;
  applicationId: string;
  consumeMovementId: string;
  /** Segundo direito de dose, pendente, para o INSERT de controle da aplicação. */
  spareEntitlementId: string;
  questionId: string;
  /** Pergunta ainda sem resposta na aplicação (INSERT de controle da resposta). */
  spareQuestionId: string;
  /** Dose de outro local da pessoa (ADR-0014). */
  externalDoseId: string;
}

/**
 * Grava uma aplicação como a API fará: registro profissional, triagem (versão 1, duas perguntas),
 * consumo de uma dose pelo `stock_post` e o direito de dose aplicado. Num lote separado, para não
 * mudar o saldo do lote da rede de teste, que outros testes conferem.
 */
export async function addApplicationRows(client: PrismaClient, f: TenantFixture): Promise<ApplicationFixture> {
  const tenantId = f.tenantId;
  return runInTenantTransaction(client, { tenantId, userId: f.userId }, async (tx) => {
    const lot = await tx.stockLot.create({
      data: {
        tenantId,
        productId: f.productId,
        lotNumber: `APL${f.label.toUpperCase().replace(/[^0-9A-Z]/g, '')}`,
        expiresOn: new Date('2099-06-30'),
        createdBy: f.userId,
      },
    });
    await postStock(tx, {
      unitId: f.unitId,
      lotId: lot.id,
      kind: 'opening',
      onHand: 2,
      requestId: f.stockRequestId,
      recordedBy: f.userId,
    });
    await tx.professionalRegistry.create({
      data: { tenantId, userId: f.userId, council: 'COREN', number: '123456', uf: 'AL', updatedBy: f.userId },
    });
    await tx.screeningQuestionnaire.create({ data: { tenantId, version: 1, createdBy: f.userId } });
    const question = await tx.screeningQuestion.create({
      data: { tenantId, version: 1, position: 1, text: 'Está com febre hoje?', riskAnswer: 'yes', blocking: false },
    });
    const spare = await tx.screeningQuestion.create({
      data: {
        tenantId,
        version: 1,
        position: 2,
        text: 'Tem alergia a algum componente?',
        riskAnswer: 'yes',
        blocking: true,
      },
    });
    const entitlement = await tx.doseEntitlement.findFirstOrThrow({
      where: { beneficiaryPersonId: f.patientId, status: 'pending' },
    });
    const spareEntitlement = await tx.doseEntitlement.create({
      data: {
        tenantId,
        saleId: f.saleId,
        saleItemId: f.saleItemId,
        vaccineId: f.vaccineId,
        beneficiaryPersonId: f.patientId,
        doseIndex: 2,
        intent: 'immediate',
        soldUnitId: f.unitId,
      },
    });
    const consumeMovementId = await postStock(tx, {
      unitId: f.unitId,
      lotId: lot.id,
      kind: 'consume',
      onHand: -1,
      recordedBy: f.userId,
    });
    const application = await tx.vaccineApplication.create({
      data: {
        tenantId,
        unitId: f.unitId,
        patientPersonId: f.patientId,
        entitlementId: entitlement.id,
        vaccineId: f.vaccineId,
        productId: f.productId,
        lotId: lot.id,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_deltoid',
        appliedBy: f.userId,
        vaccinatorCouncil: 'COREN',
        vaccinatorNumber: '123456',
        vaccinatorUf: 'AL',
        screeningVersion: 1,
        stockMovementId: consumeMovementId,
      },
    });
    await tx.applicationScreeningAnswer.create({
      data: { tenantId, applicationId: application.id, questionId: question.id, answer: 'no' },
    });
    await tx.doseEntitlement.update({
      where: { id: entitlement.id },
      data: { status: 'applied', applicationUnitId: f.unitId },
    });
    const external = await tx.externalDose.create({
      data: {
        tenantId,
        patientPersonId: f.patientId,
        vaccineName: 'BCG',
        cardGroup: 'bcg',
        dose: 'DU',
        appliedOn: new Date('2020-01-10'),
        place: 'public_network',
        source: 'vaccination_card',
        recordedUnitId: f.unitId,
        recordedBy: f.userId,
      },
    });
    return {
      applicationLotId: lot.id,
      applicationId: application.id,
      consumeMovementId,
      spareEntitlementId: spareEntitlement.id,
      questionId: question.id,
      spareQuestionId: spare.id,
      externalDoseId: external.id,
    };
  });
}
