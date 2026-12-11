import { createHash } from 'node:crypto';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { ApplicationFixture } from './applications.js';
import type { TenantFixture } from './fixtures.js';
import { postStock } from './stock.js';

/** Linhas da gestão sanitária (ADR-0045 etapa 4) acrescentadas à rede de teste, para a matriz de RLS e a eliminação. */
export interface SanitaryFixture {
  blockEvaluationId: string;
  equipmentEventId: string;
  disposalId: string;
  attachmentId: string;
}

/** Um PDF mínimo (sintético) para o arquivo do descarte. */
export const FAKE_PDF = Buffer.from('%PDF-1.4\n%sintetico\n%%EOF\n', 'latin1');

/**
 * Grava como a API (sl_app): a avaliação técnica (liberação de 1 dose, com o movimento) do bloqueio da rede de teste, o item de agendamento que o
 * bloqueio liberou, uma manutenção do equipamento, o lote no equipamento, um descarte com a perda (o consumo do M08,
 * só para a ligação) e o arquivo do descarte.
 */
export async function addSanitaryRows(
  client: PrismaClient,
  f: TenantFixture & ApplicationFixture,
): Promise<SanitaryFixture> {
  const tenantId = f.tenantId;
  return runInTenantTransaction(client, { tenantId, userId: f.userId }, async (tx) => {
    // A liberação devolve 1 dose do bloqueio pelo livro (a avaliação guarda o movimento).
    const unblock = await postStock(tx, {
      unitId: f.unitId,
      lotId: f.lotId,
      kind: 'unblock',
      blocked: -1,
      blockId: f.stockBlockId,
      reason: 'manual',
      note: 'Parecer sintético 1',
      recordedBy: f.userId,
    });
    const evaluation = await tx.stockBlockEvaluation.create({
      data: {
        tenantId,
        blockId: f.stockBlockId,
        unitId: f.unitId,
        decision: 'release',
        doses: 1,
        justification: 'Avaliação sintética: estabilidade conferida com o fabricante.',
        evidence: 'Parecer sintético 1',
        movementId: unblock,
        evaluatedBy: f.userId,
      },
      select: { id: true },
    });
    await tx.stockBlockAppointmentItem.create({
      data: { tenantId, blockId: f.stockBlockId, itemId: f.appointmentItemId },
    });
    const event = await tx.coldEquipmentEvent.create({
      data: {
        tenantId,
        equipmentId: f.coldEquipmentId,
        unitId: f.unitId,
        kind: 'maintenance',
        startedAt: new Date(Date.now() - 3_600_000),
        description: 'Manutenção preventiva sintética',
        nextDueOn: new Date('2099-06-30'),
        recordedBy: f.userId,
      },
      select: { id: true },
    });
    await tx.stockLotLocation.create({
      data: { tenantId, unitId: f.unitId, lotId: f.lotId, equipmentId: f.coldEquipmentId, updatedBy: f.userId },
    });
    const disposal = await tx.stockDisposal.create({
      data: {
        tenantId,
        unitId: f.unitId,
        destination: 'health_authority',
        disposedOn: new Date('2026-12-01'),
        createdBy: f.userId,
      },
      select: { id: true },
    });
    await tx.stockDisposalItem.create({
      data: { tenantId, disposalId: disposal.id, movementId: f.consumeMovementId },
    });
    const attachment = await tx.stockAttachment.create({
      data: {
        tenantId,
        unitId: f.unitId,
        ownerType: 'disposal',
        ownerId: disposal.id,
        fileName: 'manifesto.pdf',
        contentType: 'application/pdf',
        sizeBytes: FAKE_PDF.length,
        sha256: createHash('sha256').update(FAKE_PDF).digest('hex'),
        data: FAKE_PDF,
        createdBy: f.userId,
      },
      select: { id: true },
    });
    return {
      blockEvaluationId: evaluation.id,
      equipmentEventId: event.id,
      disposalId: disposal.id,
      attachmentId: attachment.id,
    };
  });
}
