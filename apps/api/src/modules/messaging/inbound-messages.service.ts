import { tenantStillActive } from '../../core/tenancy/tenant-active.js';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { MessageReply } from '@sl/contracts';
import { z } from 'zod';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { BlindIndex } from '../../core/crypto/pii.js';
import { MessageLookupService } from '../../core/maintenance/message-lookup.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { replyOf } from '../appointments/appointment-rules.js';
import { cancelQueuedMessages } from '../appointments/outbound.js';
import { MESSAGING_PROVIDER, type MessagingProvider } from './messaging-provider.js';

/** O "SAIR" digitado sem responder a uma mensagem liga ao envio para o número nos últimos 90 dias. */
const PHONE_MATCH_DAYS = 90;

/*
 * Corpo do webhook da API de nuvem do WhatsApp (só o que a agenda usa; o resto é ignorado). O texto da resposta é
 * lido só para reconhecer o "SAIR" e nunca é guardado nem registrado.
 */
const StatusSchema = z.object({
  id: z.string().min(1).max(200),
  status: z.string(),
  errors: z.array(z.object({ code: z.union([z.number(), z.string()]).optional() })).optional(),
});
const MessageSchema = z.object({
  id: z.string().min(1).max(200),
  from: z.string().regex(/^\d{8,15}$/),
  type: z.string(),
  context: z.object({ id: z.string().min(1).max(200).optional() }).optional(),
  button: z.object({ payload: z.string().max(100).optional() }).optional(),
  interactive: z.object({ button_reply: z.object({ id: z.string().max(100).optional() }).optional() }).optional(),
  text: z.object({ body: z.string().max(4096).optional() }).optional(),
});
const WebhookSchema = z.object({
  entry: z
    .array(
      z.object({
        changes: z
          .array(
            z.object({
              value: z.object({
                statuses: z.array(StatusSchema).optional(),
                messages: z.array(MessageSchema).optional(),
              }),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

export interface InboundResult {
  statuses: number;
  replies: number;
  ignored: number;
}

const STATUS_KIND: Record<string, 'delivered' | 'read' | 'failed'> = {
  delivered: 'delivered',
  read: 'read',
  failed: 'failed',
};

/**
 * O que chega do WhatsApp (ADR-0019): a situação das mensagens (entregue, lida, falha) e as respostas da pessoa.
 * "Confirmar" confirma o horário; "Preciso remarcar" põe o horário na lista da recepção; "SAIR" (ou o botão "Não
 * quero receber") registra a oposição às mensagens do serviço (regra 11); outra coisa vai para a lista como
 * "respondeu outra coisa". No modo simulado, os testes entram por aqui com o mesmo formato do webhook.
 */
@Injectable()
export class InboundMessagesService {
  private readonly logger = new Logger('InboundMessages');

  constructor(
    private readonly lookup: MessageLookupService,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly blind: BlindIndex,
    @Inject(MESSAGING_PROVIDER) private readonly provider: MessagingProvider,
  ) {}

  async handle(payload: unknown): Promise<InboundResult> {
    const result: InboundResult = { statuses: 0, replies: 0, ignored: 0 };
    const parsed = WebhookSchema.safeParse(payload);
    if (!parsed.success) {
      result.ignored += 1;
      return result;
    }
    for (const entry of parsed.data.entry) {
      for (const change of entry.changes) {
        for (const s of change.value.statuses ?? []) {
          if (await this.status(s)) result.statuses += 1;
          else result.ignored += 1;
        }
        for (const m of change.value.messages ?? []) {
          const n = await this.reply(m);
          if (n > 0) result.replies += n;
          else result.ignored += 1;
        }
      }
    }
    return result;
  }

  private async status(s: z.infer<typeof StatusSchema>): Promise<boolean> {
    const kind = STATUS_KIND[s.status];
    if (!kind) return false;
    const owner = await this.lookup.byProviderId(s.id);
    if (!owner) return false;
    const code = s.errors?.[0]?.code;
    await this.db.runAs({ tenantId: owner.tenantId, userId: null }, async (tx) => {
      const now = this.clock.now();
      const done = await tx.outboundMessageEvent.count({
        where: { messageId: owner.messageId, kind: kind === 'failed' ? { in: ['failed', 'cancelled'] } : kind },
      });
      if (done > 0) return;
      await tx.outboundMessageEvent.create({
        data: {
          tenantId: owner.tenantId,
          messageId: owner.messageId,
          kind,
          errorCode:
            kind === 'failed'
              ? `meta_${String(code ?? 'unknown').replace(/[^a-z0-9_.-]/gi, '')}`.slice(0, 40).toLowerCase()
              : null,
          occurredAt: now,
          createdAt: now,
        },
      });
    });
    return true;
  }

  private async reply(m: z.infer<typeof MessageSchema>): Promise<number> {
    const reply = replyOf({
      buttonPayload: m.button?.payload ?? m.interactive?.button_reply?.id ?? null,
      text: m.type === 'text' ? (m.text?.body ?? null) : null,
    });
    let owners: { tenantId: string; messageId: string }[] = [];
    if (m.context?.id) {
      const owner = await this.lookup.byProviderId(m.context.id);
      if (owner) owners = [owner];
    }
    // "SAIR" digitado sem responder a uma mensagem: pelo número, nos envios recentes (o texto não é guardado).
    if (owners.length === 0 && reply === 'opt_out') {
      const since = new Date(this.clock.now().getTime() - PHONE_MATCH_DAYS * 86_400_000);
      owners = await this.lookup.byPhoneHash(this.blind.whatsappPhone(m.from), since);
    }
    let applied = 0;
    for (const owner of owners) {
      const ok = await this.db.runAs({ tenantId: owner.tenantId, userId: null }, (tx) =>
        this.applyReply(tx, owner, m.id, reply),
      );
      if (ok) applied += 1;
    }
    return applied;
  }

  private async applyReply(
    tx: TenantTransactionClient,
    owner: { tenantId: string; messageId: string },
    replyId: string,
    reply: MessageReply,
  ): Promise<boolean> {
    const now = this.clock.now();
    // O WhatsApp reenvia o webhook: a mesma resposta conta uma vez.
    const seen = await tx.outboundMessageEvent.count({ where: { kind: 'reply', providerMessageId: replyId } });
    if (seen > 0) return false;
    const message = await tx.outboundMessage.findUniqueOrThrow({ where: { id: owner.messageId } });
    await tx.outboundMessageEvent.create({
      data: {
        tenantId: owner.tenantId,
        messageId: message.id,
        kind: 'reply',
        reply,
        provider: this.provider.mode === 'meta' ? 'meta' : 'simulated',
        providerMessageId: replyId,
        occurredAt: now,
        createdAt: now,
      },
    });
    const [a] = await tx.$queryRaw<{ id: string; status: string; unitId: string }[]>`
      SELECT id, status, unit_id AS "unitId" FROM appointments WHERE id = ${message.appointmentId}::uuid FOR UPDATE`;
    // (ADR-0026) Na rede suspensa, a resposta e a oposição ("SAIR", direito do titular) ficam registradas, mas o
    // agendamento não muda: ninguém da rede o veria, e as rotinas dela estão paradas.
    const tenantActive = await tenantStillActive(tx, owner.tenantId);
    const base = {
      tenantId: owner.tenantId,
      outcome: 'success' as const,
      actorUserId: null,
      unitId: a!.unitId,
      entityType: 'appointment' as const,
      entityId: a!.id,
    };
    await this.audit.record(
      { ...base, action: 'appointment.reply_received', changes: { reply, template: message.template } },
      tx,
    );
    if (
      tenantActive &&
      reply === 'confirm' &&
      a!.status === 'scheduled' &&
      message.template === 'appointment_confirmation'
    ) {
      await tx.appointment.update({
        where: { id: a!.id },
        data: {
          status: 'confirmed',
          confirmedAt: now,
          confirmedVia: 'whatsapp',
          rescheduleRequestedAt: null,
          updatedAt: now,
          version: { increment: 1 },
        },
      });
      await this.audit.record({ ...base, action: 'appointment.confirmed', changes: { via: 'whatsapp' } }, tx);
    } else if (tenantActive && reply === 'reschedule' && ['scheduled', 'confirmed'].includes(a!.status)) {
      await tx.appointment.update({
        where: { id: a!.id },
        data: { rescheduleRequestedAt: now, updatedAt: now, version: { increment: 1 } },
      });
    } else if (reply === 'opt_out') {
      const active = await tx.serviceMessageOptOut.count({
        where: { personId: message.recipientPersonId, channel: 'whatsapp', endedAt: null },
      });
      if (active === 0) {
        await tx.serviceMessageOptOut.create({
          data: {
            tenantId: owner.tenantId,
            personId: message.recipientPersonId,
            origin: 'whatsapp_reply',
            messageId: message.id,
            createdAt: now,
          },
        });
        await this.audit.record(
          {
            ...base,
            action: 'appointment.service_messages_opted_out',
            entityType: 'patient',
            entityId: message.recipientPersonId,
            changes: { origin: 'whatsapp_reply', channel: 'whatsapp' },
          },
          tx,
        );
      }
      // As que ainda não saíram para essa pessoa ficam "não enviadas".
      const others = await tx.outboundMessage.findMany({
        where: { recipientPersonId: message.recipientPersonId },
        select: { appointmentId: true },
        distinct: ['appointmentId'],
      });
      for (const o of others) {
        await cancelQueuedMessages(tx, {
          tenantId: owner.tenantId,
          appointmentId: o.appointmentId,
          code: 'opted_out',
          now,
        });
      }
    }
    this.logger.log({ tenantId: owner.tenantId, reply }, 'Resposta do WhatsApp registrada');
    return true;
  }
}
