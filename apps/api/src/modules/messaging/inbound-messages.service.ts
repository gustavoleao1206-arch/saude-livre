import { Inject, Injectable, Logger } from '@nestjs/common';
import type { MessageReply } from '@sl/contracts';
import { z } from 'zod';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { BlindIndex } from '../../core/crypto/pii.js';
import { MessageLookupService } from '../../core/maintenance/message-lookup.service.js';
import { isFrozen, lockedTenantPhase, readTenantPhase, type TenantPhase } from '../../core/tenancy/tenant-active.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { replyOf } from '../appointments/appointment-rules.js';
import { cancelQueuedMessages } from '../appointments/outbound.js';
import { MESSAGING_PROVIDER, type MessagingProvider } from './messaging-provider.js';

/** O "SAIR" digitado sem responder a uma mensagem liga ao envio para o número nos últimos 90 dias. */
const PHONE_MATCH_DAYS = 90;
/** (ADR-0034) O guardado aplicado por rodada da fila de mensagens, um evento por transação. */
const HELD_BATCH = 50;
/** (ADR-0034) Tentativas do guardado que falha: depois disso, para de impedir o envio (menos a oposição, que impede). */
const HELD_MAX_ATTEMPTS = 5;

/** O código do erro para o registro (sem mensagem, que pode trazer dado). */
function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown }).code;
  const raw = typeof code === 'string' ? code : error instanceof Error ? error.name : 'error';
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '')
      .slice(0, 40) || 'error'
  );
}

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
  /** (ADR-0034) Guardados para a rede em encerramento ou encerrada (contam também em `statuses` e `replies`). */
  held: number;
}

/**
 * (ADR-0034, revisão final da sexta versão) Um evento não pôde travar a linha da rede a tempo (o começo da eliminação
 * ou um comando da plataforma a segurava): os outros eventos do lote foram processados, e a resposta de erro faz o
 * WhatsApp reenviar o lote. Reaplicar é seguro: a situação, a resposta e o guardado já gravados ficam uma vez.
 */
export class WebhookRetryLaterError extends Error {
  override readonly name = 'WebhookRetryLaterError';
  constructor(readonly deferred: number) {
    super(`${deferred} evento(s) do WhatsApp esbarraram na trava da rede: o lote volta para ser reenviado.`);
  }
}

/** O erro de trava do banco (o `lock_timeout` de 2 s do webhook), pela mensagem e pelos metadados do Prisma. */
function isLockTimeout(error: unknown): boolean {
  let text = String(error);
  try {
    text += JSON.stringify((error as { meta?: unknown }).meta ?? {});
  } catch {
    // meta sem JSON: fica só a mensagem
  }
  return /55P03|lock timeout|could not obtain lock|lock not available/i.test(text);
}

type StatusKind = 'delivered' | 'read' | 'failed';
type Owner = { tenantId: string; messageId: string };

const STATUS_KIND: Record<string, StatusKind> = {
  delivered: 'delivered',
  read: 'read',
  failed: 'failed',
};

/**
 * O que chega do WhatsApp (ADR-0019): a situação das mensagens (entregue, lida, falha) e as respostas da pessoa.
 * "Confirmar" confirma o horário; "Preciso remarcar" põe o horário na lista da recepção; "SAIR" (ou o botão "Não
 * quero receber") registra a oposição às mensagens do serviço (regra 11); outra coisa vai para a lista como
 * "respondeu outra coisa". No modo simulado, os testes entram por aqui com o mesmo formato do webhook.
 *
 * (ADR-0034) A rede suspensa continua recebendo tudo (a resposta e o SAIR são fatos de mensagens já enviadas; o
 * WhatsApp não reenvia). A rede em encerramento ou encerrada (lacrada) não recebe dado novo nas tabelas da agenda, que o
 * lacre confere: o que chega fica guardado em `held_message_events`, e a fila de mensagens aplica tudo, na ordem e por
 * este mesmo caminho, quando a rede volta a operar (`applyHeld`), antes de enviar qualquer coisa. Na rede em eliminação
 * ou eliminada, é ignorado.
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
    const result: InboundResult = { statuses: 0, replies: 0, ignored: 0, held: 0 };
    const parsed = WebhookSchema.safeParse(payload);
    if (!parsed.success) {
      result.ignored += 1;
      return result;
    }
    // Cada evento por si: o que esbarra na trava da rede fica para o reenvio, sem parar os outros (de outras redes).
    let deferred = 0;
    for (const entry of parsed.data.entry) {
      for (const change of entry.changes) {
        for (const s of change.value.statuses ?? []) {
          try {
            const outcome = await this.status(s);
            if (outcome === 'ignored') result.ignored += 1;
            else result.statuses += 1;
            if (outcome === 'held') result.held += 1;
          } catch (error) {
            if (!isLockTimeout(error)) throw error;
            deferred += 1;
          }
        }
        for (const m of change.value.messages ?? []) {
          const { applied, held, deferred: later } = await this.reply(m);
          if (applied > 0) result.replies += applied;
          else if (later === 0) result.ignored += 1;
          result.held += held;
          deferred += later;
        }
      }
    }
    if (deferred > 0) {
      this.logger.warn(
        { deferred },
        'Webhook com eventos que esbarraram na trava da rede: o lote volta para o reenvio',
      );
      throw new WebhookRetryLaterError(deferred);
    }
    return result;
  }

  private async status(s: z.infer<typeof StatusSchema>): Promise<'written' | 'held' | 'ignored'> {
    const kind = STATUS_KIND[s.status];
    if (!kind) return 'ignored';
    const owner = await this.lookup.byProviderId(s.id);
    if (!owner) return 'ignored';
    const code = s.errors?.[0]?.code;
    const errorCode =
      kind === 'failed'
        ? `meta_${String(code ?? 'unknown').replace(/[^a-z0-9_.-]/gi, '')}`.slice(0, 40).toLowerCase()
        : null;
    return this.db.runAs({ tenantId: owner.tenantId, userId: null }, async (tx) => {
      const phase = await this.lockedPhase(tx, owner.tenantId);
      if (phase === 'purging' || phase === 'purged') {
        await this.noteIgnored(tx, owner.tenantId, kind);
        return 'ignored';
      }
      if (isFrozen(phase)) {
        await this.hold(tx, owner, { kind, errorCode });
        return 'held';
      }
      await this.writeStatus(tx, owner, kind, errorCode, this.clock.now());
      return 'written';
    });
  }

  /** A situação entregue, lida ou falha, uma vez por mensagem. */
  private async writeStatus(
    tx: TenantTransactionClient,
    owner: Owner,
    kind: StatusKind,
    errorCode: string | null,
    occurredAt: Date,
  ): Promise<void> {
    const done = await tx.outboundMessageEvent.count({
      where: { messageId: owner.messageId, kind: kind === 'failed' ? { in: ['failed', 'cancelled'] } : kind },
    });
    if (done > 0) return;
    await tx.outboundMessageEvent.create({
      data: {
        tenantId: owner.tenantId,
        messageId: owner.messageId,
        kind,
        errorCode,
        occurredAt,
        createdAt: this.clock.now(),
      },
    });
  }

  /**
   * (ADR-0034) A fase da rede. Primeiro uma leitura sem trava: a rede em encerramento (ou lacrando) guarda o que chega
   * sem travar nada (o lacre nunca espera o webhook), e a rede em eliminação ignora. Na rede que opera e na LACRADA, a
   * linha dela é travada (`FOR SHARE`, com no máximo 2 s de espera) e a fase relida: o começo do encerramento espera esta
   * transação, ou esta já o enxerga; na lacrada, o começo da eliminação (que trava a linha) também (E3 da quinta revisão:
   * um SAIR guardado no meio do começo ficaria fora do adendo e seria apagado). Sem a trava a tempo, o evento fica para o
   * reenvio do lote (`WebhookRetryLaterError`, depois dos outros eventos); a API não fica presa. O prazo de 2 s vale só
   * para essa trava (D5).
   */
  private async lockedPhase(tx: TenantTransactionClient, tenantId: string): Promise<TenantPhase> {
    const seen = await readTenantPhase(tx, tenantId);
    if (isFrozen(seen) && seen !== 'closed') return seen;
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '2s'`);
    const phase = await lockedTenantPhase(tx, tenantId);
    await tx.$executeRawUnsafe('SET LOCAL lock_timeout TO DEFAULT');
    return phase;
  }

  /** (E3 da quinta revisão) O que chegou para a rede em eliminação: só a contagem, na auditoria da plataforma. */
  private async noteIgnored(tx: TenantTransactionClient, tenantId: string, kind: string): Promise<void> {
    await tx.$executeRaw`SELECT note_ignored_webhook(${tenantId}::uuid, ${kind})`;
    this.logger.log({ tenantId, kind }, 'Webhook ignorado: a rede está em eliminação');
  }

  /** (ADR-0034) Guarda o que chegou para a rede congelada (o WhatsApp reenvia: o repetido fica uma vez). */
  private async hold(
    tx: TenantTransactionClient,
    owner: Owner,
    event:
      | { kind: StatusKind; errorCode: string | null }
      | { kind: 'reply'; reply: MessageReply; providerMessageId: string },
  ): Promise<boolean> {
    const now = this.clock.now();
    const inserted =
      event.kind === 'reply'
        ? await tx.$executeRaw`
            INSERT INTO held_message_events (tenant_id, message_id, kind, reply, provider_message_id, received_at)
            VALUES (${owner.tenantId}::uuid, ${owner.messageId}::uuid, 'reply', ${event.reply},
                    ${event.providerMessageId}, ${now})
            ON CONFLICT DO NOTHING`
        : await tx.$executeRaw`
            INSERT INTO held_message_events (tenant_id, message_id, kind, error_code, received_at)
            VALUES (${owner.tenantId}::uuid, ${owner.messageId}::uuid, ${event.kind}, ${event.errorCode}, ${now})
            ON CONFLICT DO NOTHING`;
    this.logger.log({ tenantId: owner.tenantId, kind: event.kind }, 'Webhook guardado: a rede está em encerramento');
    return inserted > 0;
  }

  /**
   * (ADR-0034) Aplica, na ordem em que chegou, o que o webhook guardou enquanto a rede estava congelada, pelo mesmo
   * caminho do webhook, e apaga o guardado. A fila de mensagens chama antes de reservar envios da rede, fora da reserva:
   * um evento por transação (que confere de novo que a rede opera), até `HELD_BATCH` por rodada. O evento que falha fica,
   * com a tentativa contada e o código do erro, e a rodada segue. A situação e as respostas de confirmar e remarcar param
   * depois de `HELD_MAX_ATTEMPTS` tentativas (ficam registradas e deixam de impedir o envio); a oposição (SAIR) é tentada
   * em toda rodada, com o erro no registro, porque mensagem nenhuma sai para a rede antes dela. Devolve se ainda há
   * guardado que impede o envio.
   */
  async applyHeld(
    tenantId: string,
    stillActive: (tx: TenantTransactionClient) => Promise<boolean>,
  ): Promise<{ applied: number; failed: number; blocking: boolean }> {
    const pending = await this.db.runAs({ tenantId, userId: null }, (tx) =>
      tx.heldMessageEvent.findMany({
        where: { tenantId, OR: [{ attempts: { lt: HELD_MAX_ATTEMPTS } }, { reply: 'opt_out' }] },
        orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
        take: HELD_BATCH,
        select: { id: true },
      }),
    );
    // O caso de quase toda rodada: nada guardado (uma consulta pelo índice da rede).
    if (pending.length === 0) return { applied: 0, failed: 0, blocking: false };
    let applied = 0;
    let failed = 0;
    for (const { id } of pending) {
      try {
        const done = await this.db.runAs({ tenantId, userId: null }, async (tx) => {
          if (!(await stillActive(tx))) return 'inactive' as const;
          const h = await tx.heldMessageEvent.findUnique({ where: { id } });
          if (!h) return 'gone' as const;
          const owner = { tenantId, messageId: h.messageId };
          if (h.kind === 'reply') {
            await this.applyReply(tx, owner, h.providerMessageId!, h.reply as MessageReply, h.receivedAt);
          } else {
            await this.writeStatus(tx, owner, h.kind as StatusKind, h.errorCode, h.receivedAt);
          }
          await tx.heldMessageEvent.delete({ where: { id } });
          return 'applied' as const;
        });
        if (done === 'inactive') break;
        if (done === 'applied') applied += 1;
      } catch (error) {
        failed += 1;
        const code = errorCodeOf(error);
        this.logger.error({ tenantId, err: code }, 'Webhook guardado não aplicado: fica para a próxima rodada');
        await this.db.runAs({ tenantId, userId: null }, (tx) =>
          tx.heldMessageEvent.updateMany({
            where: { id },
            data: { attempts: { increment: 1 }, lastErrorCode: code },
          }),
        );
      }
    }
    const blocking = await this.db.runAs({ tenantId, userId: null }, (tx) =>
      tx.heldMessageEvent.count({
        where: { tenantId, OR: [{ attempts: { lt: HELD_MAX_ATTEMPTS } }, { reply: 'opt_out' }] },
      }),
    );
    if (applied + failed > 0) this.logger.log({ tenantId, applied, failed }, 'Webhook guardado aplicado');
    return { applied, failed, blocking: blocking > 0 };
  }

  private async reply(m: z.infer<typeof MessageSchema>): Promise<{ applied: number; held: number; deferred: number }> {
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
    let held = 0;
    let deferred = 0;
    for (const owner of owners) {
      let outcome: 'held' | 'applied' | 'ignored';
      try {
        outcome = await this.db.runAs({ tenantId: owner.tenantId, userId: null }, async (tx) => {
          const phase = await this.lockedPhase(tx, owner.tenantId);
          if (phase === 'purging' || phase === 'purged') {
            await this.noteIgnored(tx, owner.tenantId, `reply:${reply}`);
            return 'ignored' as const;
          }
          if (isFrozen(phase)) {
            return (await this.hold(tx, owner, { kind: 'reply', reply, providerMessageId: m.id }))
              ? ('held' as const)
              : ('ignored' as const);
          }
          return (await this.applyReply(tx, owner, m.id, reply)) ? ('applied' as const) : ('ignored' as const);
        });
      } catch (error) {
        // O SAIR que bate em várias redes: a que esbarrou na trava fica para o reenvio; as outras seguem.
        if (!isLockTimeout(error)) throw error;
        deferred += 1;
        continue;
      }
      if (outcome !== 'ignored') applied += 1;
      if (outcome === 'held') held += 1;
    }
    return { applied, held, deferred };
  }

  private async applyReply(
    tx: TenantTransactionClient,
    owner: Owner,
    replyId: string,
    reply: MessageReply,
    occurredAt?: Date,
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
        occurredAt: occurredAt ?? now,
        createdAt: now,
      },
    });
    const [a] = await tx.$queryRaw<{ id: string; status: string; unitId: string }[]>`
      SELECT id, status, unit_id AS "unitId" FROM appointments WHERE id = ${message.appointmentId}::uuid FOR UPDATE`;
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
    if (reply === 'confirm' && a!.status === 'scheduled' && message.template === 'appointment_confirmation') {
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
    } else if (reply === 'reschedule' && ['scheduled', 'confirmed'].includes(a!.status)) {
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
