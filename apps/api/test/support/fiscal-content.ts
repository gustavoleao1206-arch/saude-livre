import { randomBytes, randomUUID } from 'node:crypto';
import {
  FISCAL_DEFAULT_ITEM_TEMPLATE,
  FISCAL_DEFAULT_NOTE_TEMPLATE,
  FISCAL_DESCRIPTION_DEFAULT_FIELDS,
} from '@sl/contracts';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { ApplicationFixture } from './applications.js';
import type { TenantFixture } from './fixtures.js';

/** Linhas do ADR-0049 acrescentadas à rede de teste (matriz de RLS e eliminação). Tudo sintético. */
export interface FiscalContentFixture {
  /** Retrato da segunda nota da venda (levada até cancelada, como a primeira). */
  fiscalSnapshotId: string;
  fiscalSnapshotDocumentId: string;
  fiscalTaxRateId: string;
  fiscalTaxClassificationId: string;
  /** ADR-0050: a nota recebida, buscada no Ambiente Nacional (com um evento de confirmação). */
  fiscalDistributionNoteId: string;
}

/**
 * A descrição automática do CNPJ, a sequência da DPS, uma alíquota e uma classificação do IBS/CBS e uma nota com o
 * retrato (uma linha por dose, com o lote da aplicação do M08), pelos passos que as guardas aceitam: a nota nasce na
 * fila, vai a processamento, ganha o retrato, é autorizada e cancelada (o lugar da nota válida fica livre).
 */
export async function addFiscalContentRows(
  client: PrismaClient,
  f: TenantFixture & ApplicationFixture,
): Promise<FiscalContentFixture> {
  const tenantId = f.tenantId;
  return runInTenantTransaction(client, { tenantId, userId: f.userId }, async (tx) => {
    await tx.fiscalDescriptionSettings.create({
      data: {
        tenantId,
        legalEntityId: f.legalEntityId,
        noteTemplate: FISCAL_DEFAULT_NOTE_TEMPLATE,
        itemTemplate: FISCAL_DEFAULT_ITEM_TEMPLATE,
        fields: [...FISCAL_DESCRIPTION_DEFAULT_FIELDS],
        updatedBy: f.userId,
      },
    });
    await tx.fiscalDpsSequence.create({
      data: { tenantId, legalEntityId: f.legalEntityId, environment: 'homologation', series: '1', nextNumber: 5n },
    });
    const rate = await tx.fiscalTaxRate.create({
      data: {
        tenantId,
        validFrom: new Date('2026-01-01'),
        validTo: new Date('2026-12-31'),
        cbsRate: '0.90',
        ibsStateRate: '0.10',
        ibsMunicipalRate: '0.00',
        legalBasis: 'Alíquotas de teste (sintéticas)',
        createdBy: f.userId,
      },
    });
    const classification = await tx.fiscalTaxClassification.create({
      data: {
        tenantId,
        cst: '200',
        classCode: '200029',
        description: 'Classificação de teste',
        cbsReduction: '60.00',
        ibsStateReduction: '60.00',
        ibsMunicipalReduction: '60.00',
        nbsCodes: ['123019900'],
        validFrom: new Date('2026-01-01'),
        legalBasis: 'Redução de teste (sintética)',
        createdBy: f.userId,
      },
    });
    // Etapa 2: a integração do IBPT (desligada, com o token fictício cifrado de mentira) e uma tabela manual.
    await tx.fiscalIbptSettings.create({
      data: {
        tenantId,
        legalEntityId: f.legalEntityId,
        tokenSealed: Buffer.from('cifrado-ficticio'),
        tokenUpdatedAt: new Date('2026-01-10T12:00:00Z'),
        updatedBy: f.userId,
      },
    });
    await tx.fiscalIbptRate.create({
      data: {
        tenantId,
        legalEntityId: f.legalEntityId,
        source: 'manual',
        serviceCode: '123019900',
        uf: 'AL',
        federalRate: '11.11',
        stateRate: '0.00',
        municipalRate: '2.22',
        validFrom: new Date('2026-01-01'),
        validTo: new Date('2026-01-31'),
        tableVersion: 'TESTE.1',
        reason: 'Percentuais sintéticos do teste',
        createdBy: f.userId,
      },
    });
    const application = await tx.vaccineApplication.findUniqueOrThrow({
      where: { id: f.applicationId },
      select: { id: true, entitlementId: true, vaccineId: true, productId: true, lotId: true, appliedAt: true },
    });
    const lot = await tx.stockLot.findUniqueOrThrow({ where: { id: application.lotId } });
    const doc = await tx.fiscalDocument.create({
      data: {
        tenantId,
        saleId: f.saleId,
        unitId: f.unitId,
        legalEntityId: f.legalEntityId,
        takerKind: 'person',
        takerPersonId: f.patientId,
        takerName: 'Pessoa da rede de teste',
        amount: '100.00',
        issRate: '3.00',
        issAmount: '3.00',
        cbsRate: '0.90',
        cbsAmount: '0.90',
        ibsRate: '0.10',
        ibsAmount: '0.10',
        serviceCode: '040303',
      },
    });
    await tx.fiscalDocument.update({ where: { id: doc.id }, data: { status: 'processing' } });
    const snapshot = await tx.fiscalDocumentSnapshot.create({
      data: {
        tenantId,
        documentId: doc.id,
        legalEntityId: f.legalEntityId,
        competence: new Date('2026-01-10'),
        description:
          'Serviços de vacinação\n\nVacinas aplicadas:\n1. Vacina de teste – Lote: TESTE – Validade: 30/06/2099',
        mode: 'full',
        grossAmount: '100.00',
        discountAmount: '0.00',
        totalAmount: '100.00',
        taxes: {
          competence: '2026-01-10',
          iss: { base: '100.00', rate: '3.00', amount: '3.00', withheld: false },
          ibsCbs: null,
          approximate: null,
        },
        taxRateId: rate.id,
        taxClassificationId: classification.id,
      },
    });
    await tx.fiscalDocumentSnapshotItem.create({
      data: {
        tenantId,
        snapshotId: snapshot.id,
        position: 1,
        kind: 'vaccine',
        saleItemId: f.saleItemId,
        entitlementId: application.entitlementId,
        applicationId: application.id,
        vaccineId: application.vaccineId,
        productId: application.productId,
        lotId: application.lotId,
        name: 'Vacina de teste',
        lotNumber: lot.lotNumber,
        expiresOn: lot.expiresOn,
        applied: true,
        appliedOn: new Date(application.appliedAt.toISOString().slice(0, 10)),
        quantity: 1,
        unitPrice: '100.00',
        discount: '0.00',
        total: '100.00',
      },
    });
    await tx.fiscalDocument.update({ where: { id: doc.id }, data: { snapshotId: snapshot.id } });
    await tx.fiscalDocument.update({
      where: { id: doc.id },
      data: {
        status: 'authorized',
        environment: 'simulated',
        number: '2',
        accessKey: `SIM${'0'.repeat(46)}2`,
        issuedAt: new Date('2026-01-10T13:00:00Z'),
      },
    });
    await tx.fiscalDocument.update({
      where: { id: doc.id },
      data: {
        status: 'cancelled',
        cancelledAt: new Date('2026-01-11T13:00:00Z'),
        cancelledBy: f.userId,
        cancelReason: 'Nota de teste do retrato fiscal',
      },
    });
    // ADR-0050: a busca ligada no CNPJ, uma nota recebida e a confirmação dela (a chave é a mesma nas duas).
    const accessKey = `${'2'.repeat(6)}${'9'.repeat(14)}${'7'.repeat(30)}`;
    await tx.fiscalDistributionSync.create({
      data: {
        tenantId,
        legalEntityId: f.legalEntityId,
        environment: 'homologation',
        enabled: true,
        lastNsu: 2n,
        updatedBy: f.userId,
      },
    });
    const [noteId, eventId] = [randomUUID(), randomUUID()];
    await tx.fiscalDistributionDocument.createMany({
      data: [
        {
          tenantId,
          id: noteId,
          legalEntityId: f.legalEntityId,
          environment: 'homologation',
          nsu: 1n,
          kind: 'note',
          accessKey,
          occurredAt: new Date('2026-01-12T13:00:00Z'),
          role: 'received',
          status: 'active',
          number: '77',
          competence: new Date('2026-01-12'),
          counterpartyKind: 'company',
          counterpartyName: 'Prestador de teste',
          counterpartyDocument: '99999999999999',
          serviceCode: '010101',
          amount: '250.00',
          issAmount: '5.00',
          issWithheld: false,
          netAmount: '250.00',
          xmlSealed: randomBytes(48),
        },
        {
          tenantId,
          id: eventId,
          legalEntityId: f.legalEntityId,
          environment: 'homologation',
          nsu: 2n,
          kind: 'event',
          accessKey,
          eventCode: '203202',
          occurredAt: new Date('2026-01-13T13:00:00Z'),
          xmlSealed: randomBytes(48),
        },
      ],
    });
    // ADR-0054 §13: a conta a pagar que nasceu da nota recebida.
    await tx.financeTitle.create({
      data: {
        tenantId,
        direction: 'payable',
        unitId: f.unitId,
        legalEntityId: f.legalEntityId,
        origin: 'received_note',
        distributionDocumentId: noteId,
        counterpartyKind: 'other',
        counterpartyName: 'Prestador de teste',
        documentNumber: '77',
        description: 'Nota de serviço nº 77',
        issuedOn: new Date('2026-01-12T00:00:00Z'),
        amount: '250.00',
        status: 'to_review',
      },
    });
    return {
      fiscalSnapshotId: snapshot.id,
      fiscalSnapshotDocumentId: doc.id,
      fiscalTaxRateId: rate.id,
      fiscalTaxClassificationId: classification.id,
      fiscalDistributionNoteId: noteId,
    };
  });
}
