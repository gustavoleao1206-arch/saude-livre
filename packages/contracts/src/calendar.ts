import { z } from 'zod';
import { APPOINTMENT_STATUSES } from './appointments.js';
import { IsoDateTimeSchema, UuidSchema } from './common.js';

/**
 * M07 — calendário no sistema e link de assinatura `.ics` para o Google Agenda e o Calendário da Apple
 * (`.ai/architecture/M07-calendario-externo.md`, decisões CE1 a CE5 aceitas em 30/11/2026). Contratos 0.31.0.
 *
 * LGPD: o evento no calendário pessoal é dado de saúde num serviço de terceiro. Por isso leva só "Agendamento ·
 * <unidade>", o horário, a unidade e o link do detalhe no sistema (que exige login): nada de nome, iniciais, CPF,
 * telefone, idade, vacina ou dose.
 */

// ---------------------------------------------------------------- contagem por dia (mês do Dashboard)

/** Até 6 semanas: a grade de um mês na tela. */
export const APPOINTMENT_CALENDAR_MAX_DAYS = 42;

/** `GET /appointments/calendar?unitId&from&to` (`appointments.read`): só contagens, sem nomes. */
export const AppointmentCalendarQuerySchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    from: z.iso.date({ error: 'Data inválida' }),
    to: z.iso.date({ error: 'Data inválida' }),
  })
  .superRefine((q, ctx) => {
    if (q.to < q.from) ctx.addIssue({ code: 'custom', path: ['to'], message: 'O fim vem depois do início' });
    const days = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000 + 1;
    if (days > APPOINTMENT_CALENDAR_MAX_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `Período de no máximo ${String(APPOINTMENT_CALENDAR_MAX_DAYS)} dias`,
      });
    }
  });
export type AppointmentCalendarQuery = z.input<typeof AppointmentCalendarQuerySchema>;

export const AppointmentCalendarDaySchema = z
  .object({
    /** O dia da unidade. */
    date: z.iso.date(),
    /** Horários ativos (agendado, confirmado e chegou). */
    active: z.number().int().min(0),
    byStatus: z.partialRecord(z.enum(APPOINTMENT_STATUSES), z.number().int().min(0)),
  })
  .meta({ id: 'AppointmentCalendarDay' });
export type AppointmentCalendarDay = z.infer<typeof AppointmentCalendarDaySchema>;

export const AppointmentCalendarSchema = z
  .object({
    unitId: UuidSchema,
    timezone: z.string(),
    /** Só os dias com algum agendamento. */
    days: z.array(AppointmentCalendarDaySchema),
  })
  .meta({ id: 'AppointmentCalendar' });
export type AppointmentCalendar = z.infer<typeof AppointmentCalendarSchema>;

// ---------------------------------------------------------------- link de assinatura (CE1 a CE5)

/** CE5: o link vale 90 dias e se renova gerando outro. */
export const CALENDAR_FEED_VALID_DAYS = 90;
/** Janela do feed: de 7 dias atrás até 60 dias à frente (o que fica exposto num link). */
export const CALENDAR_FEED_PAST_DAYS = 7;
export const CALENDAR_FEED_FUTURE_DAYS = 60;
/** Bytes aleatórios do token (base64url: 43 caracteres). O banco guarda só o HMAC. */
export const CALENDAR_FEED_TOKEN_BYTES = 32;
export const CALENDAR_FEED_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Caminho do feed público (sem sessão); fica fora dos logs. */
export const CALENDAR_FEED_PATH_PREFIX = '/api/v1/calendar-feeds/';

/** `POST /calendar-feeds` (CE4: quem tem `appointments.read` na unidade, para si; `Idempotency-Key`). */
export const CalendarFeedCreateRequestSchema = z
  .object({ unitId: z.uuid({ error: 'Selecione a unidade' }) })
  .meta({ id: 'CalendarFeedCreateRequest' });
export type CalendarFeedCreateRequest = z.input<typeof CalendarFeedCreateRequestSchema>;

export const CalendarFeedSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    createdAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
    revokedAt: IsoDateTimeSchema.nullable(),
    /** Última busca do provedor (Google, Apple), para o funcionário e o administrador conferirem. */
    lastFetchedAt: IsoDateTimeSchema.nullable(),
    fetchCount: z.number().int().min(0),
  })
  .meta({ id: 'CalendarFeed' });
export type CalendarFeed = z.infer<typeof CalendarFeedSchema>;

/** A resposta de gerar ou renovar: o endereço aparece só aqui, uma única vez. */
export const CalendarFeedCreatedSchema = z
  .object({ feed: CalendarFeedSchema, url: z.url() })
  .meta({ id: 'CalendarFeedCreated' });
export type CalendarFeedCreated = z.infer<typeof CalendarFeedCreatedSchema>;

export const CalendarFeedListSchema = z.object({ items: z.array(CalendarFeedSchema) }).meta({ id: 'CalendarFeedList' });

/** `GET /calendar-feeds/network` (`admin.users.manage`): os links em vigor das unidades que o administrador cuida. */
export const CalendarFeedAdminItemSchema = CalendarFeedSchema.extend({
  user: z.object({ id: UuidSchema, name: z.string() }),
}).meta({ id: 'CalendarFeedAdminItem' });
export type CalendarFeedAdminItem = z.infer<typeof CalendarFeedAdminItemSchema>;
export const CalendarFeedAdminListSchema = z
  .object({ items: z.array(CalendarFeedAdminItemSchema) })
  .meta({ id: 'CalendarFeedAdminList' });
export type CalendarFeedAdminList = z.infer<typeof CalendarFeedAdminListSchema>;
export type CalendarFeedList = z.infer<typeof CalendarFeedListSchema>;

// ---------------------------------------------------------------- iCalendar (RFC 5545), gerado à mão

export interface IcsEvent {
  /** Identificador estável do evento (o id do agendamento + domínio). */
  readonly uid: string;
  readonly start: Date;
  readonly end: Date;
  readonly summary: string;
  readonly location: string | null;
  readonly description: string | null;
  readonly url: string | null;
}

/** Texto de propriedade (RFC 5545, 3.3.11): barra, ponto e vírgula, vírgula e quebra de linha escapados. */
export const icsText = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Data e hora em UTC: `20261130T120000Z`. */
export const icsDate = (d: Date): string =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

/** Octetos de um caractere em UTF-8 (sem depender do TextEncoder, que os contratos não tipam). */
const utf8Length = (ch: string): number => {
  const cp = ch.codePointAt(0) ?? 0;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
};

/** Linhas de até 75 octetos, continuadas com CRLF + espaço (RFC 5545, 3.1), sem partir um caractere UTF-8. */
export function icsFold(line: string): string {
  const parts: string[] = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const bytes = utf8Length(ch);
    const limit = parts.length === 0 ? 75 : 74;
    if (size + bytes > limit) {
      parts.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += bytes;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

/** O calendário inteiro (`text/calendar`), com CRLF e as linhas dobradas. */
export function buildIcs(input: { name: string; events: readonly IcsEvent[]; now: Date }): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Saude Livre CRM//Agenda//PT-BR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(input.name)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  for (const e of input.events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${icsText(e.uid)}`,
      `DTSTAMP:${icsDate(input.now)}`,
      `DTSTART:${icsDate(e.start)}`,
      `DTEND:${icsDate(e.end)}`,
      `SUMMARY:${icsText(e.summary)}`,
    );
    if (e.location) lines.push(`LOCATION:${icsText(e.location)}`);
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
    if (e.url) lines.push(`URL:${e.url}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(icsFold).join('\r\n')}\r\n`;
}

/** CE2: o título do evento, sem o nome do paciente nem a vacina. */
export const calendarEventSummary = (unitName: string): string => `Agendamento · ${unitName}`;
