import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  MESSAGE_MAX_ATTEMPTS,
  MESSAGE_WINDOW_END_HOUR,
  MESSAGE_WINDOW_START_HOUR,
  type OutboundMessageTemplate,
  firstNameOf,
  localDateTimeOf,
} from '@sl/contracts';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { BlindIndex } from '../../core/crypto/pii.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { STALE_ATTEMPT_MS, whatsappOf } from '../appointments/appointment-rules.js';
import { displayNameOf } from '../patients/patient-rules.js';
import { InboundMessagesService } from './inbound-messages.service.js';
import {
  MESSAGING_PROVIDER,
  type MessagingProvider,
  type OutboundSend,
  type SendResult,
} from './messaging-provider.js';

const INTERVAL_MS = 30_000;
const BATCH = 20;
/** Espera antes de tentar de novo um erro passageiro: 1, 5, 15 e 60 minutos. */
const BACKOFF_MINUTES = [1, 5, 15, 60];

export interface MessageQueueResult {
  tenants: number;
  sent: number;
  retried: number;
  failed: number;
  cancelled: number;
}

type Claimed = OutboundSend & { readonly tenantId: string; readonly attempt: number };

/** A situação do agendamento em que cada modelo ainda faz sentido. */
const STILL_VALID: Record<OutboundMessageTemplate, readonly string[]> = {
  appointment_confirmation: ['scheduled'],
  appointment_rescheduled: ['scheduled', 'confirmed'],
  appointment_cancelled: ['cancelled'],
};

const brDate = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * Fila das mensagens do serviço (ADR-0019), a cada 30 s, por rede, como a das notas (ADR-0015): reserva até 20
 * mensagens (evento `attempt`), envia fora da transação e grava o resultado (`sent`, `retry` ou `failed`). Só das 8h
 * às 20h no fuso da unidade. Antes de enviar confere de novo: o horário ainda vale, a pessoa tem WhatsApp e não
 * pediu para sair; senão, a mensagem fica "não enviada" (`cancelled`, com o motivo). Desligada nos testes (chamam
 * `runOnce`) e com o canal `disabled`.
 */
@Injectable()
export class MessageQueueService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('MessageQueue');
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly jobTenants: JobTenantsService,
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly blind: BlindIndex,
    private readonly inbound: InboundMessagesService,
    @Inject(MESSAGING_PROVIDER) private readonly provider: MessagingProvider,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.provider.mode === 'disabled') return;
    this.timer = setInterval(() => void this.runOnce().catch(() => undefined), INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<MessageQueueResult> {
    const result: MessageQueueResult = { tenants: 0, sent: 0, retried: 0, failed: 0, cancelled: 0 };
    if (this.provider.mode === 'disabled' || this.running) return result;
    this.running = true;
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        result.tenants += 1;
        // Cada rede por si: o erro de uma não para as outras nem a rodada seguinte.
        try {
          // ADR-0034: a rede que volta do encerramento recebe antes o que o webhook guardou (um SAIR vale antes de
          // enviar); enquanto sobrar guardado por aplicar, nada sai para ela.
          const held = await this.inbound.applyHeld(tenantId, (tx) => this.jobTenants.stillActive(tx, tenantId));
          if (held.blocking) continue;
          for (const m of await this.claim(tenantId, result)) await this.process(m, result);
        } catch (error) {
          this.logger.error({ tenantId, err: (error as Error).name }, 'Falha na fila de mensagens de uma rede');
        }
      }
      return result;
    } catch (error) {
      this.logger.error({ err: (error as Error).name }, 'Falha ao processar a fila de mensagens');
      throw error;
    } finally {
      this.running = false;
    }
  }

  private claim(tenantId: string, result: MessageQueueResult): Promise<Claimed[]> {
    return this.db.runAs({ tenantId, userId: null }, async (tx) => {
      // A lista da rodada envelhece: a rede suspensa no meio dela não manda mensagem nenhuma.
      if (!(await this.jobTenants.stillActive(tx, tenantId))) return [];
      const now = this.clock.now();
      // A fila é só de inclusão (o `sl_app` não trava as mensagens): uma trava por rede, tentada sem esperar, deixa um
      // processador por vez reservar; o evento `attempt` gravado aqui tira a mensagem das reservas seguintes.
      const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtext(${`sl:message-queue:${tenantId}`})) AS ok`;
      if (!lock?.ok) return [];
      const stale = new Date(now.getTime() - STALE_ATTEMPT_MS);
      const candidates = await tx.$queryRaw<
        {
          id: string;
          appointmentId: string;
          recipientPersonId: string;
          template: OutboundMessageTemplate;
          expiresAt: Date;
          attempts: number;
          timezone: string;
          unitName: string;
        }[]
      >`
        SELECT m.id, m.appointment_id AS "appointmentId", m.recipient_person_id AS "recipientPersonId", m.template,
               m.expires_at AS "expiresAt", u.timezone, u.name AS "unitName",
               (SELECT count(*) FROM outbound_message_events e
                 WHERE e.tenant_id = m.tenant_id AND e.message_id = m.id AND e.kind = 'attempt')::int AS attempts
          FROM outbound_messages m
          JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
          LEFT JOIN LATERAL (
            SELECT e.kind, e.created_at, e.next_attempt_at FROM outbound_message_events e
             WHERE e.tenant_id = m.tenant_id AND e.message_id = m.id AND e.kind IN ('attempt', 'retry')
             ORDER BY e.created_at DESC, e.id DESC LIMIT 1
          ) last ON true
         WHERE m.not_before <= ${now}
           AND extract(hour FROM (${now}::timestamptz AT TIME ZONE u.timezone)) >= ${MESSAGE_WINDOW_START_HOUR}
           AND extract(hour FROM (${now}::timestamptz AT TIME ZONE u.timezone)) < ${MESSAGE_WINDOW_END_HOUR}
           AND NOT EXISTS (
             SELECT 1 FROM outbound_message_events e
              WHERE e.tenant_id = m.tenant_id AND e.message_id = m.id AND e.kind IN ('sent', 'failed', 'cancelled'))
           AND NOT (coalesce(last.kind, '') = 'attempt' AND last.created_at > ${stale})
           AND NOT (coalesce(last.kind, '') = 'retry' AND last.next_attempt_at > ${now})
         ORDER BY m.not_before, m.id
         LIMIT ${BATCH}`;
      const claimed: Claimed[] = [];
      for (const c of candidates) {
        const reason = await this.unsendable(tx, c, now);
        if (reason) {
          await this.event(tx, tenantId, c.id, now, { kind: 'cancelled', errorCode: reason });
          result.cancelled += 1;
          continue;
        }
        if (c.attempts >= MESSAGE_MAX_ATTEMPTS) {
          await this.event(tx, tenantId, c.id, now, { kind: 'failed', errorCode: 'max_attempts' });
          result.failed += 1;
          continue;
        }
        const a = await tx.appointment.findUniqueOrThrow({
          where: { id: c.appointmentId },
          select: { startsAt: true, patientId: true },
        });
        const [patient, recipient] = await Promise.all([
          tx.patient.findUniqueOrThrow({ where: { id: a.patientId }, select: { fullName: true, socialName: true } }),
          tx.patient.findUniqueOrThrow({
            where: { id: c.recipientPersonId },
            select: {
              id: true,
              fullName: true,
              socialName: true,
              status: true,
              phone1: true,
              phone1Whatsapp: true,
              phone2: true,
              phone2Whatsapp: true,
            },
          }),
        ]);
        const local = localDateTimeOf(a.startsAt, c.timezone);
        await this.event(tx, tenantId, c.id, now, {
          kind: 'attempt',
          attempt: c.attempts + 1,
          provider: this.provider.mode,
        });
        claimed.push({
          tenantId,
          messageId: c.id,
          to: whatsappOf(recipient)!,
          template: c.template,
          parameters: [firstNameOf(displayNameOf(patient)), c.unitName, brDate(local.date), local.time],
          attempt: c.attempts + 1,
        });
      }
      return claimed;
    });
  }

  /** Por que a mensagem não sai mais (código do evento `cancelled`), ou `null`. */
  private async unsendable(
    tx: TenantTransactionClient,
    c: { appointmentId: string; recipientPersonId: string; template: OutboundMessageTemplate; expiresAt: Date },
    now: Date,
  ): Promise<string | null> {
    if (now.getTime() >= c.expiresAt.getTime()) return 'expired';
    const a = await tx.appointment.findUniqueOrThrow({
      where: { id: c.appointmentId },
      select: { status: true, patientId: true },
    });
    // A pessoa vacinada saiu de uso (óbito, duplicado): nenhuma mensagem sobre ela sai mais.
    const patient = await tx.patient.findUniqueOrThrow({ where: { id: a.patientId }, select: { status: true } });
    if (patient.status !== 'active') return 'patient_inactive';
    if (!STILL_VALID[c.template].includes(a.status)) {
      return a.status === 'confirmed' && c.template === 'appointment_confirmation'
        ? 'already_confirmed'
        : 'appointment_inactive';
    }
    const recipient = await tx.patient.findUniqueOrThrow({
      where: { id: c.recipientPersonId },
      select: { status: true, phone1: true, phone1Whatsapp: true, phone2: true, phone2Whatsapp: true },
    });
    if (recipient.status !== 'active') return 'no_contact';
    if (!whatsappOf({ ...recipient, id: c.recipientPersonId, fullName: '', socialName: null })) {
      return 'no_whatsapp';
    }
    const optedOut = await tx.serviceMessageOptOut.count({
      where: { personId: c.recipientPersonId, channel: 'whatsapp', endedAt: null },
    });
    return optedOut > 0 ? 'opted_out' : null;
  }

  private async process(m: Claimed, result: MessageQueueResult): Promise<void> {
    // Rede suspensa depois da reserva: a mensagem não sai. A tentativa reservada vence e a mensagem volta a ser
    // candidata quando a rede for reativada (se ainda não tiver vencido).
    const active = await this.db.runAs({ tenantId: m.tenantId, userId: null }, (tx) =>
      this.jobTenants.stillActive(tx, m.tenantId),
    );
    if (!active) return;
    const outcome: SendResult = await this.provider
      .send(m)
      .catch(() => ({ ok: false, retryable: true, code: 'provider_error' }) as const);
    await this.db.runAs({ tenantId: m.tenantId, userId: null }, async (tx) => {
      const now = this.clock.now();
      if (outcome.ok) {
        await this.event(tx, m.tenantId, m.messageId, now, {
          kind: 'sent',
          provider: this.provider.mode,
          providerMessageId: outcome.providerMessageId,
          recipientPhoneHash: this.blind.whatsappPhone(m.to),
        });
        result.sent += 1;
        return;
      }
      if (outcome.retryable && m.attempt < MESSAGE_MAX_ATTEMPTS) {
        const wait = BACKOFF_MINUTES[Math.min(m.attempt, BACKOFF_MINUTES.length) - 1] ?? 60;
        await this.event(tx, m.tenantId, m.messageId, now, {
          kind: 'retry',
          errorCode: outcome.code,
          nextAttemptAt: new Date(now.getTime() + wait * 60_000),
        });
        result.retried += 1;
        return;
      }
      await this.event(tx, m.tenantId, m.messageId, now, { kind: 'failed', errorCode: outcome.code });
      result.failed += 1;
    });
  }

  private async event(
    tx: TenantTransactionClient,
    tenantId: string,
    messageId: string,
    now: Date,
    data: {
      kind: 'attempt' | 'sent' | 'retry' | 'failed' | 'cancelled';
      attempt?: number;
      provider?: string;
      providerMessageId?: string;
      errorCode?: string;
      nextAttemptAt?: Date;
      recipientPhoneHash?: Uint8Array<ArrayBuffer>;
    },
  ): Promise<void> {
    await tx.outboundMessageEvent.create({
      data: { tenantId, messageId, ...data, occurredAt: now, createdAt: now },
    });
  }
}
