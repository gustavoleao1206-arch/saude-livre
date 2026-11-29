import { type OutboundMessageTemplate, nextSendAt } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/*
 * Fila das mensagens do serviço (ADR-0019): só inclusão. A mensagem guarda o modelo, quem recebe e a janela; o
 * texto é montado na hora do envio (primeiro nome, unidade, data e hora). A situação vem dos eventos.
 */

/**
 * Põe uma mensagem do agendamento na fila (uma por modelo e agendamento). Sai a partir das 8h no fuso da unidade e
 * não sai depois do início do horário. Devolve o id, ou `null` se já existia ou não cabe mais.
 */
export async function enqueueMessage(
  tx: TenantTransactionClient,
  input: {
    tenantId: string;
    appointment: { id: string; unitId: string; patientId: string; startsAt: Date };
    template: OutboundMessageTemplate;
    recipientPersonId: string;
    timezone: string;
    now: Date;
    createdBy: string | null;
  },
): Promise<string | null> {
  if (input.appointment.startsAt.getTime() <= input.now.getTime()) return null;
  const exists = await tx.outboundMessage.findFirst({
    where: { appointmentId: input.appointment.id, template: input.template },
    select: { id: true },
  });
  if (exists) return null;
  const row = await tx.outboundMessage.create({
    data: {
      tenantId: input.tenantId,
      unitId: input.appointment.unitId,
      appointmentId: input.appointment.id,
      patientId: input.appointment.patientId,
      recipientPersonId: input.recipientPersonId,
      template: input.template,
      notBefore: nextSendAt(input.now, input.timezone),
      expiresAt: input.appointment.startsAt,
      createdBy: input.createdBy,
      createdAt: input.now,
    },
    select: { id: true },
  });
  return row.id;
}

/** Mensagens do agendamento que ainda não saíram ficam "não enviadas" (o horário mudou antes). */
export async function cancelQueuedMessages(
  tx: TenantTransactionClient,
  input: { tenantId: string; appointmentId: string; code: string; now: Date; templates?: OutboundMessageTemplate[] },
): Promise<number> {
  const pending = await tx.outboundMessage.findMany({
    where: {
      appointmentId: input.appointmentId,
      ...(input.templates ? { template: { in: input.templates } } : {}),
      events: { none: { kind: { in: ['sent', 'failed', 'cancelled'] } } },
    },
    select: { id: true },
  });
  if (pending.length === 0) return 0;
  await tx.outboundMessageEvent.createMany({
    data: pending.map((m) => ({
      tenantId: input.tenantId,
      messageId: m.id,
      kind: 'cancelled',
      errorCode: input.code,
      occurredAt: input.now,
      createdAt: input.now,
    })),
  });
  return pending.length;
}
