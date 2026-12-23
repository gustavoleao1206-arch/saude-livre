import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';
import { postStock } from './stock.js';

/** Linhas do M08 (ADR-0013) acrescentadas à rede de teste, para a matriz de RLS. */
export interface ApplicationFixture {
  /** Lote próprio do M08 (2 doses de saldo inicial; uma vai para a aplicação). */
  applicationLotId: string;
  rndsOutboxId: string;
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
  /** (M09, ADR-0016) Pacote com a versão 1 (um item) e o termo do pacote em rascunho. */
  packageId: string;
  packageVersionId: string;
  packageTermId: string;
  /** (M07a, ADR-0018) Exceção da grade, agendamento ativo, doses (uma reservada; outra livre para o controle). */
  scheduleExceptionId: string;
  appointmentId: string;
  appointmentItemId: string;
  spareAppointmentItemId: string;
  appointmentReservationId: string;
  appointmentContactId: string;
  /** (ADR-0019) Confirmação enviada (simulada) e a oposição da pessoa às mensagens do serviço. */
  outboundMessageId: string;
  optOutId: string;
  legacyRefId: string;
  calendarFeedId: string;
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
    // M09 C-27b: o envio oficial nasce com a aplicação, na fila.
    const outbox = await tx.rndsOutbox.create({
      data: { tenantId, applicationId: application.id, unitId: f.unitId, kind: 'register' },
    });
    // ADR-0066: um acontecido, um documento aceito e a credencial da unidade em homologação (sem envio).
    await tx.rndsEvent.create({
      data: { tenantId, applicationId: application.id, outboxId: outbox.id, kind: 'resumed', actorUserId: f.userId },
    });
    await tx.rndsVersion.create({
      data: {
        tenantId,
        applicationId: application.id,
        outboxId: outbox.id,
        number: 1,
        environment: 'simulated',
        externalId: `SIM-${application.id}`,
        confirmedAt: new Date('2026-01-10T12:00:00Z'),
      },
    });
    await tx.rndsUnitSettings.create({
      data: {
        tenantId,
        unitId: f.unitId,
        environment: 'homologation',
        requesterId: 'SOLICITANTE-1',
        authorizedCnes: '1234567',
        updatedBy: f.userId,
      },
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
    // ADR-0020: um certificado A1 já substituído (cifrados fictícios); o lugar do ativo fica livre para o controle.
    const certificado = await tx.fiscalCertificate.create({
      data: {
        tenantId,
        legalEntityId: f.legalEntityId,
        cnpj: '11222333000181',
        subjectName: 'Certificado da matriz de RLS',
        issuerName: 'AC de teste',
        serialNumber: '01',
        fingerprintSha256: 'a'.repeat(64),
        notBefore: new Date('2026-01-01T00:00:00Z'),
        notAfter: new Date('2027-01-01T00:00:00Z'),
        pfxSealed: Buffer.alloc(40),
        passwordSealed: Buffer.alloc(40),
        uploadedBy: f.userId,
      },
    });
    await tx.fiscalCertificate.update({
      where: { id: certificado.id },
      data: { status: 'replaced', endedAt: new Date('2026-02-01T00:00:00Z'), endedBy: f.userId },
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
    // M09 (ADR-0016): pacote com a versão 1 e um item (na mesma transação, como a guarda exige) e o termo do pacote.
    const pkg = await tx.vaccinePackage.create({
      data: {
        tenantId,
        name: 'Pacote da matriz',
        nameKey: 'pacote da matriz',
        createdBy: f.userId,
        updatedBy: f.userId,
      },
    });
    const pkgVersion = await tx.vaccinePackageVersion.create({
      data: { tenantId, packageId: pkg.id, number: 1, createdBy: f.userId },
    });
    await tx.vaccinePackageItem.create({
      data: { tenantId, versionId: pkgVersion.id, position: 1, vaccineId: f.vaccineId, doses: 2, intervalDays: 30 },
    });
    const pkgTerm = await tx.packageTerm.create({
      data: { tenantId, version: 1, body: 'Termo do pacote da matriz de RLS (teste).', createdBy: f.userId },
    });
    // M07a (ADR-0018 e ADR-0019): grade, agendamento ativo com uma dose reservada no lote do M08 (mais uma dose de
    // saldo inicial, para o controle da aplicação continuar com dose livre), contato, mensagem enviada e oposição.
    await postStock(tx, {
      unitId: f.unitId,
      lotId: lot.id,
      kind: 'opening',
      onHand: 1,
      requestId: f.stockRequestId,
      recordedBy: f.userId,
    });
    await tx.unitScheduleSettings.create({
      data: { tenantId, unitId: f.unitId, slotMinutes: 30, capacityPerSlot: 2, updatedBy: f.userId },
    });
    await tx.unitOpeningHours.create({
      data: { tenantId, unitId: f.unitId, weekday: 1, startMinute: 480, endMinute: 1080 },
    });
    const exception = await tx.unitScheduleException.create({
      data: {
        tenantId,
        unitId: f.unitId,
        date: new Date('2099-12-25T00:00:00Z'),
        kind: 'closed',
        reason: 'Natal',
        createdBy: f.userId,
      },
    });
    const appointment = await tx.appointment.create({
      data: {
        tenantId,
        unitId: f.unitId,
        patientId: f.patientId,
        startsAt: new Date('2099-01-05T12:00:00Z'),
        createdBy: f.userId,
      },
    });
    const item = await tx.appointmentItem.create({
      data: { tenantId, appointmentId: appointment.id, position: 1, vaccineId: f.vaccineId },
    });
    const spareItem = await tx.appointmentItem.create({
      data: { tenantId, appointmentId: appointment.id, position: 2, vaccineId: f.vaccineId },
    });
    const reserveMovementId = await postStock(tx, {
      unitId: f.unitId,
      lotId: lot.id,
      kind: 'reserve',
      reserved: 1,
      recordedBy: f.userId,
    });
    const reservation = await tx.appointmentReservation.create({
      data: { tenantId, itemId: item.id, unitId: f.unitId, lotId: lot.id, reserveMovementId },
    });
    const appointmentContact = await tx.appointmentContact.create({
      data: {
        tenantId,
        appointmentId: appointment.id,
        unitId: f.unitId,
        patientId: f.patientId,
        contactedPersonId: f.patientId,
        channel: 'phone_call',
        outcome: 'no_answer',
        createdBy: f.userId,
      },
    });
    const message = await tx.outboundMessage.create({
      data: {
        tenantId,
        unitId: f.unitId,
        appointmentId: appointment.id,
        patientId: f.patientId,
        recipientPersonId: f.patientId,
        template: 'appointment_confirmation',
        notBefore: new Date('2099-01-04T11:00:00Z'),
        expiresAt: new Date('2099-01-05T12:00:00Z'),
      },
    });
    await tx.outboundMessageEvent.create({
      data: { tenantId, messageId: message.id, kind: 'attempt', attempt: 1, provider: 'simulated' },
    });
    await tx.outboundMessageEvent.create({
      data: {
        tenantId,
        messageId: message.id,
        kind: 'sent',
        provider: 'simulated',
        providerMessageId: `sim-fixture-${f.label}-${message.id}`,
        recipientPhoneHash: new Uint8Array(32),
      },
    });
    const optOut = await tx.serviceMessageOptOut.create({
      data: { tenantId, personId: f.patientId, origin: 'reception', createdBy: f.userId },
    });
    const calendarFeed = await tx.calendarFeed.create({
      data: {
        tenantId,
        userId: f.userId,
        unitId: f.unitId,
        tokenHash: new Uint8Array(randomBytes(32)),
        expiresAt: new Date(Date.now() + 90 * 86_400_000),
      },
    });
    const legacyRef = await tx.patientLegacyRef.create({
      data: {
        tenantId,
        source: 'suaerpweb',
        sourceUnitId: f.unitId,
        legacyCode: `FIX-${f.label}`,
        patientId: f.patientId,
        createdBy: f.userId,
      },
    });
    return {
      scheduleExceptionId: exception.id,
      appointmentId: appointment.id,
      appointmentItemId: item.id,
      spareAppointmentItemId: spareItem.id,
      appointmentReservationId: reservation.id,
      appointmentContactId: appointmentContact.id,
      outboundMessageId: message.id,
      optOutId: optOut.id,
      legacyRefId: legacyRef.id,
      calendarFeedId: calendarFeed.id,
      applicationLotId: lot.id,
      rndsOutboxId: outbox.id,
      applicationId: application.id,
      consumeMovementId,
      spareEntitlementId: spareEntitlement.id,
      questionId: question.id,
      spareQuestionId: spare.id,
      externalDoseId: external.id,
      fiscalDocumentId: fiscal.id,
      crmContactId: crm.id,
      packageId: pkg.id,
      packageVersionId: pkgVersion.id,
      packageTermId: pkgTerm.id,
    };
  });
}
