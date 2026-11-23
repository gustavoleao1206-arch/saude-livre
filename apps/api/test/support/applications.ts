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
  /** (M13, ADR-0015) Nota fiscal cancelada da venda da rede de teste. */
  fiscalDocumentId: string;
  /** (M11, ADR-0017) Contato do CRM com a pessoa da rede de teste. */
  crmContactId: string;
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
    // M13 (ADR-0015): configuração fiscal do CNPJ (desligada) e uma nota da venda levada até cancelada pelos passos
    // que a guarda aceita: o lugar da nota válida fica livre para o INSERT de controle.
    await tx.fiscalSettings.create({
      data: { tenantId, legalEntityId: f.legalEntityId, issRate: '2.00', updatedBy: f.userId },
    });
    const fiscal = await tx.fiscalDocument.create({
      data: {
        tenantId,
        saleId: f.saleId,
        unitId: f.unitId,
        legalEntityId: f.legalEntityId,
        takerKind: 'person',
        takerPersonId: f.patientId,
        takerName: 'Pessoa da rede de teste',
        amount: '100.00',
        issRate: '2.00',
        issAmount: '2.00',
        cbsRate: '0.90',
        cbsAmount: '0.90',
        ibsRate: '0.10',
        ibsAmount: '0.10',
        serviceCode: '040301',
      },
    });
    await tx.fiscalDocument.update({ where: { id: fiscal.id }, data: { status: 'processing' } });
    await tx.fiscalDocument.update({
      where: { id: fiscal.id },
      data: {
        status: 'authorized',
        environment: 'simulated',
        number: '1',
        accessKey: `SIM${'0'.repeat(47)}`,
        issuedAt: new Date('2026-01-10T12:00:00Z'),
      },
    });
    await tx.fiscalDocument.update({
      where: { id: fiscal.id },
      data: {
        status: 'cancelled',
        cancelledAt: new Date('2026-01-11T12:00:00Z'),
        cancelledBy: f.userId,
        cancelReason: 'Nota de teste da matriz de RLS',
      },
    });
    // M11 (ADR-0017): um contato do CRM (só inclusão).
    const crm = await tx.crmContact.create({
      data: {
        tenantId,
        unitId: f.unitId,
        patientId: f.patientId,
        contactedPersonId: f.patientId,
        list: 'offers',
        channel: 'phone_call',
        outcome: 'no_answer',
        cardGroups: ['influenza'],
        createdBy: f.userId,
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
      fiscalDocumentId: fiscal.id,
      crmContactId: crm.id,
    };
  });
}
