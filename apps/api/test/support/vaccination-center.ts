import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { ApplicationFixture } from './applications.js';
import type { TenantFixture } from './fixtures.js';

/**
 * (ADR-0068) A aprovação das regras do calendário, uma previsão validada e uma reação com o relato inicial. (ADR-0074) Um
 * atendimento em andamento que a segunda pessoa assumiu.
 */
export interface VaccinationCenterFixture {
  readonly attendanceId: string;
  readonly forecastId: string;
  readonly adverseEventId: string;
}

export async function addVaccinationCenterRows(
  client: PrismaClient,
  f: TenantFixture & ApplicationFixture,
): Promise<VaccinationCenterFixture> {
  const attendanceId = await addAttendanceInService(client, f);
  return runInTenantTransaction(client, { tenantId: f.tenantId, userId: f.userId }, async (tx) => {
    const { tenantId } = f;
    const registry = { council: 'COREN', number: '123456', uf: 'AL' };
    await tx.vaccinationScheduleApproval.create({
      data: { tenantId, version: 'Regras de teste v1', decision: 'approved', decidedBy: f.userId, ...registry },
    });
    // Previsão sem contrato: a da pessoa e da vacina (o direito livre do fixture continua sem previsão).
    const forecast = await tx.doseForecast.create({
      data: {
        tenantId,
        unitId: f.unitId,
        patientPersonId: f.patientId,
        vaccineId: f.vaccineId,
        dose: 'D2',
        dueOn: new Date('2099-01-10'),
        basis: 'manual',
        status: 'confirmed',
        createdBy: f.userId,
        confirmedAt: new Date(),
        confirmedBy: f.userId,
        confirmerCouncil: registry.council,
        confirmerNumber: registry.number,
        confirmerUf: registry.uf,
      },
    });
    const event = await tx.adverseEvent.create({
      data: {
        tenantId,
        unitId: f.unitId,
        applicationId: f.applicationId,
        patientPersonId: f.patientId,
        createdBy: f.userId,
      },
    });
    await tx.adverseEventEntry.create({
      data: {
        tenantId,
        eventId: event.id,
        patientPersonId: f.patientId,
        seq: 1,
        kind: 'report',
        onsetAt: new Date(),
        severity: 'not_serious',
        status: 'open',
        notification: 'pending',
        // Cifrado fictício: a matriz de RLS e a eliminação não abrem o texto.
        description: new Uint8Array([1]),
        recordedBy: f.userId,
        ...registry,
      },
    });
    return { attendanceId, forecastId: forecast.id, adverseEventId: event.id };
  });
}

/** Chegada, início por uma pessoa e transferência para a outra, cada passo como o serviço faz. */
async function addAttendanceInService(client: PrismaClient, f: TenantFixture): Promise<string> {
  const { tenantId } = f;
  const now = new Date();
  const id = await runInTenantTransaction(client, { tenantId, userId: f.userId }, async (tx) => {
    const { id } = await tx.appointment.create({
      data: {
        tenantId,
        unitId: f.unitId,
        patientId: f.patientId,
        startsAt: new Date('2099-01-05T13:00:00Z'),
        createdBy: f.userId,
      },
    });
    await tx.appointment.update({
      where: { id },
      data: { status: 'arrived', arrivedAt: now, arrivedBy: f.userId, version: { increment: 1 } },
    });
    await tx.appointment.update({
      where: { id },
      data: { status: 'in_service', serviceStartedAt: now, serviceStartedBy: f.userId, version: { increment: 1 } },
    });
    return id;
  });
  await runInTenantTransaction(client, { tenantId, userId: f.user2Id }, (tx) =>
    tx.appointmentServiceTransfer.create({
      data: {
        tenantId,
        appointmentId: id,
        seq: 1,
        fromUserId: f.userId,
        toUserId: f.user2Id,
        reason: 'shift_change',
      },
    }),
  );
  return id;
}
