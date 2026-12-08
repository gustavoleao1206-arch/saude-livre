import {
  APPOINTMENT_NO_SHOW_FOLLOW_UP_DAYS,
  type AppointmentFollowUpReason,
  type AppointmentReservationState,
  type AppointmentStatus,
  type GuardianRelationship,
  type MessageReply,
  type MessagingMode,
  type OutboundMessageStatus,
  type Phone,
  type ScheduleExceptionKind,
  type AgendaDayPlan,
  type HolidayPlace,
  type UnitOpeningHours,
  agendaDayOf,
  daysFrom,
  withinReservationWindow,
} from '@sl/contracts';
import { isLegalEffective } from '../patients/patient-rules.js';

/*
 * Regras puras do M07a (ADR-0018 e ADR-0019). A API e os testes usam as mesmas.
 */

/** Situações em que o horário ainda vale (ocupa a vaga e segura as doses); `in_service` desde o M07c. */
export const ACTIVE: readonly AppointmentStatus[] = ['scheduled', 'confirmed', 'arrived', 'in_service'];
/** Quem está na fila de hoje (M07c): chegou (aguardando) ou em atendimento. */
export const IN_QUEUE: readonly AppointmentStatus[] = ['arrived', 'in_service'];
/** Situações em que ainda se remarca, cancela, registra a chegada ou a falta. */
export const OPEN_FOR_CHANGE: readonly AppointmentStatus[] = ['scheduled', 'confirmed'];

/**
 * O dia da unidade (ADR-0044): os horários pela grade (própria ou o padrão da rede) e pela exceção da data; domingo e
 * feriado (pela UF e pela cidade da unidade) fecham sempre.
 */
export function daySchedule(
  settings: { slotMinutes: number; hours: readonly UnitOpeningHours[] },
  date: string,
  exception: { kind: ScheduleExceptionKind; start: string | null; end: string | null } | null,
  place: HolidayPlace,
): AgendaDayPlan {
  return agendaDayOf(settings, date, exception, place);
}

/**
 * O horário pode ser agendado agora? No passado, antes da antecedência mínima ou depois da máxima, não (regra 2).
 */
export function bookable(
  startsAt: Date,
  date: string,
  today: string,
  now: Date,
  settings: { minNoticeMinutes: number; maxAdvanceDays: number },
): boolean {
  if (startsAt.getTime() < now.getTime() + settings.minNoticeMinutes * 60_000) return false;
  if (startsAt.getTime() <= now.getTime()) return false;
  return daysFrom(today, date) <= settings.maxAdvanceDays;
}

/** A reserva da dose em aberto (AG3). */
export function reservationStateOf(
  reserved: boolean,
  appointmentDate: string,
  today: string,
): AppointmentReservationState {
  if (reserved) return 'reserved';
  return withinReservationWindow(appointmentDate, today) ? 'no_stock' : 'waiting';
}

// ---------------------------------------------------------------- quem recebe e quem atende

export interface PersonContact {
  readonly id: string;
  readonly fullName: string;
  readonly socialName: string | null;
  readonly status: string;
  readonly phone1: string | null;
  readonly phone1Whatsapp: boolean;
  readonly phone2: string | null;
  readonly phone2Whatsapp: boolean;
}

export interface GuardianLink {
  readonly guardianId: string;
  readonly relationship: string;
  readonly isLegal: boolean;
  readonly createdAt: Date;
  readonly guardian: PersonContact;
}

/** Os telefones da pessoa, na ordem do cadastro. */
export const phonesOf = (p: PersonContact): Phone[] =>
  [
    p.phone1 !== null ? { number: p.phone1, whatsapp: p.phone1Whatsapp } : null,
    p.phone2 !== null ? { number: p.phone2, whatsapp: p.phone2Whatsapp } : null,
  ].filter((x): x is Phone => x !== null);

/** O número de WhatsApp da pessoa (o primeiro marcado como WhatsApp). */
export const whatsappOf = (p: PersonContact): string | null => phonesOf(p).find((x) => x.whatsapp)?.number ?? null;

/**
 * Quem atende e recebe as mensagens (regra 1): a própria pessoa ou, no menor, o responsável legal efetivo do
 * primeiro vínculo (M02). Menor sem responsável legal efetivo: ninguém (a recepção resolve o cadastro).
 */
export function contactPersonOf(
  person: PersonContact,
  isMinor: boolean,
  links: readonly GuardianLink[],
): { person: PersonContact; relation: 'self' | 'guardian' } | null {
  if (!isMinor) return { person, relation: 'self' };
  const legal = [...links]
    .filter((l) =>
      isLegalEffective(
        {
          relationship: l.relationship as GuardianRelationship,
          isLegal: l.isLegal,
          guardianActive: l.guardian.status === 'active',
        },
        true,
      ),
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.guardianId.localeCompare(b.guardianId));
  return legal[0] ? { person: legal[0].guardian, relation: 'guardian' } : null;
}

// ---------------------------------------------------------------- situação da mensagem (ADR-0019)

export interface MessageEventFacts {
  readonly id?: string;
  readonly kind: string;
  readonly attempt: number | null;
  readonly errorCode: string | null;
  readonly reply: string | null;
  readonly provider: string | null;
  readonly createdAt: Date;
}

/** Tentativa sem resposta há mais disto volta para a fila (a API caiu no meio do envio). */
export const STALE_ATTEMPT_MS = 10 * 60_000;

export interface MessageState {
  readonly status: OutboundMessageStatus;
  readonly attempts: number;
  readonly errorCode: string | null;
  readonly reply: MessageReply | null;
  readonly simulated: boolean;
  readonly updatedAt: Date;
}

const DELIVERY_RANK: Partial<Record<string, number>> = { sent: 1, delivered: 2, read: 3 };

/** A situação de uma mensagem pelos eventos (só inclusão): o fim (falha, não enviada) vence; depois, a entrega. */
export function messageStateOf(events: readonly MessageEventFacts[], createdAt: Date, now: Date): MessageState {
  // Mesma hora (relógio de teste, lote do webhook): a ordem de inclusão decide (o id é UUIDv7, crescente).
  const ordered = [...events].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id ?? '').localeCompare(b.id ?? ''),
  );
  let attempts = 0;
  let errorCode: string | null = null;
  let reply: MessageReply | null = null;
  let simulated = false;
  let final: 'failed' | 'cancelled' | null = null;
  let delivery = 0;
  let sending: Date | null = null;
  let updatedAt = createdAt;
  for (const e of ordered) {
    updatedAt = e.createdAt;
    if (e.kind === 'attempt') {
      attempts += 1;
      sending = e.createdAt;
    } else if (e.kind === 'retry') {
      errorCode = e.errorCode;
      sending = null;
    } else if (e.kind === 'failed' || e.kind === 'cancelled') {
      final ??= e.kind;
      errorCode = e.errorCode;
      sending = null;
    } else if (e.kind === 'reply') {
      reply = e.reply as MessageReply;
    } else if (DELIVERY_RANK[e.kind]) {
      delivery = Math.max(delivery, DELIVERY_RANK[e.kind]!);
      sending = null;
      if (e.kind === 'sent') simulated = e.provider === 'simulated';
    }
  }
  // A falha vence tudo (também a informada pelo provedor depois do envio); o envio vence o "não enviada" gravado
  // enquanto a mensagem já estava saindo.
  const status: OutboundMessageStatus =
    final === 'failed' || (final === 'cancelled' && delivery === 0)
      ? final
      : delivery === 3
        ? 'read'
        : delivery === 2
          ? 'delivered'
          : delivery === 1
            ? 'sent'
            : sending && now.getTime() - sending.getTime() < STALE_ATTEMPT_MS
              ? 'sending'
              : 'queued';
  return { status, attempts, errorCode, reply, simulated, updatedAt };
}

/** Códigos de "não enviada" que significam "sem WhatsApp para a confirmação". */
export const NO_WHATSAPP_CODES = ['no_whatsapp', 'opted_out', 'no_contact'];

// ---------------------------------------------------------------- resposta da pessoa (webhook)

const OPT_OUT_WORDS = new Set(['sair', 'parar', 'pare', 'cancelar inscricao', 'stop']);

/** Código da resposta: o botão do modelo, o "SAIR" digitado ou "outra coisa" (o texto nunca é guardado). */
export function replyOf(input: { buttonPayload?: string | null; text?: string | null }): MessageReply {
  const payload = input.buttonPayload?.trim().toLowerCase();
  if (payload === 'confirm' || payload === 'reschedule' || payload === 'opt_out') return payload;
  const text = (input.text ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLowerCase();
  return OPT_OUT_WORDS.has(text) ? 'opt_out' : 'other';
}

// ---------------------------------------------------------------- lista de pendências

export interface FollowUpFacts {
  readonly status: AppointmentStatus;
  /** O dia do horário e o de hoje (fuso da unidade). */
  readonly date: string;
  readonly today: string;
  readonly rescheduleRequested: boolean;
  readonly confirmation: MessageState | null;
  readonly contactHasWhatsapp: boolean;
  readonly optedOut: boolean;
  readonly openWithoutReservation: number;
  readonly insideSchedule: boolean;
  /** O modo do canal (ADR-0019): com `disabled`, a fila não roda e a confirmação não sai. */
  readonly messaging: MessagingMode;
}

/** Confirmação ainda não enviada: nenhuma, ou parada na fila. */
const NOT_SENT: readonly OutboundMessageStatus[] = ['queued', 'sending'];

/**
 * Por que o horário está na lista da recepção (regra 9). Vazio: não está.
 *
 * Melhoria A1 (05/12/2026): com o canal `disabled` (produção até a contratação do WhatsApp), a confirmação da véspera
 * fica na fila e não sai. O horário de hoje ou de amanhã ainda não confirmado entra como `confirm_by_phone`, para a
 * recepção ligar; ele substitui o `no_whatsapp`, porque ninguém recebe a mensagem. Uma mensagem que já saiu antes
 * segue as regras de sempre.
 */
export function followUpReasons(f: FollowUpFacts): AppointmentFollowUpReason[] {
  if (f.status !== 'scheduled' && f.status !== 'confirmed') return [];
  const reasons: AppointmentFollowUpReason[] = [];
  if (f.rescheduleRequested) reasons.push('reschedule_requested');
  const eve = daysFrom(f.today, f.date) <= 1;
  const c = f.confirmation;
  const notSent = !c || NOT_SENT.includes(c.status);
  if (f.status === 'scheduled' && f.messaging === 'disabled' && eve && notSent) {
    reasons.push('confirm_by_phone');
  } else if (f.status === 'scheduled' && c) {
    if (c.status === 'failed') reasons.push('message_failed');
    else if (c.status === 'cancelled' && NO_WHATSAPP_CODES.includes(c.errorCode ?? '')) reasons.push('no_whatsapp');
    else if (c.reply === 'other') reasons.push('unrecognized_reply');
    else if (['sent', 'delivered', 'read'].includes(c.status) && c.reply === null) reasons.push('no_reply');
  } else if (f.status === 'scheduled' && eve && (!f.contactHasWhatsapp || f.optedOut)) {
    reasons.push('no_whatsapp');
  }
  if (f.openWithoutReservation > 0 && withinReservationWindow(f.date, f.today)) reasons.push('no_stock');
  if (!f.insideSchedule) reasons.push('outside_schedule');
  return reasons;
}

/**
 * (0.46.0, A5) A falta entra na lista de pendências como "Faltou: remarcar" do dia seguinte até 7 dias depois do
 * horário, enquanto não for resolvida (outro horário da pessoa depois do que faltou, ou um contato que encerra; veja
 * `resolvedNoShows`). A falta de hoje só aparece amanhã.
 */
export function noShowNeedsFollowUp(f: {
  readonly date: string;
  readonly today: string;
  readonly resolved: boolean;
}): boolean {
  const age = daysFrom(f.date, f.today);
  return !f.resolved && age >= 1 && age <= APPOINTMENT_NO_SHOW_FOLLOW_UP_DAYS;
}
