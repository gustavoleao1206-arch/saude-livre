import { z } from 'zod';
import { cleanText, hasNoDuplicates, IsoDateTimeSchema, listOf, PersonStampSchema, UuidSchema } from './common.js';
import { type ConsentChannel, ConsentChannelSchema } from './consents.js';
import { CrmContactRelationSchema } from './crm.js';
import { PhoneSchema } from './patients.js';
import { ApplicationDoseSchema } from './applications.js';
import { VaccineCardGroupSchema } from './catalog.js';
import { VaccinationStatusKindSchema } from './vaccination-schedule.js';

/*
 * M07 — Agendamentos, parte M07a (0.13.0, ADR-0018 e ADR-0019; `.ai/architecture/M07-agendamentos.md`, seção 3).
 * Decisões AG1 a AG7 do proprietário em 23/11/2026.
 *
 * - **Grade da unidade** (AG1): horário por dia da semana, intervalo entre horários e vagas por horário, com
 *   exceções por data (fechado ou horário especial). Sem agenda por profissional.
 * - **Agendamento** (AG2): pessoa ativa, unidade, dia e hora, e as doses. Cada dose é um direito já vendido na
 *   unidade ou uma vacina a vender na chegada.
 * - **Reserva** (AG3): quando faltam 7 dias ou menos, o lote pelo FEFO que vale na data agendada.
 * - **Confirmação** (AG4): pelo WhatsApp oficial na véspera, das 8h às 20h no fuso da unidade, com modelos fixos
 *   (só o primeiro nome, a unidade, a data e a hora). O emissor fica simulado até a contratação.
 * - **Falta** (AG5): a dose volta a pendente, sem multa nem bloqueio.
 * - **Quem** (AG6): `appointments.read` vê (Recepção, Aplicador e Gerente); `appointments.manage` agenda, remarca,
 *   cancela e registra a chegada, a falta e o contato (Recepção e Gerente); `appointments.settings` cuida da
 *   grade (Gerente).
 *
 * Horários: o dia e a hora são sempre os da unidade (`units.timezone`); `startsAt` é o instante (UTC).
 */

/** Dias antes da data em que a dose é reservada no estoque (AG3). */
export const APPOINTMENT_RESERVATION_DAYS = 7;
/** Envio das mensagens: das 8h às 20h, no fuso da unidade (regra 12). */
export const MESSAGE_WINDOW_START_HOUR = 8;
export const MESSAGE_WINDOW_END_HOUR = 20;
/** Tentativas de envio de uma mensagem antes da falha definitiva (que vai para a lista da recepção). */
export const MESSAGE_MAX_ATTEMPTS = 5;
/** Doses por agendamento. */
export const APPOINTMENT_MAX_ITEMS = 10;
/** Período máximo de uma consulta da agenda (dias). */
export const APPOINTMENT_LIST_MAX_DAYS = 31;
/** A lista de pendências olha de hoje até estes dias à frente. */
export const APPOINTMENT_FOLLOW_UP_DAYS = 7;

// ---------------------------------------------------------------- horários (fuso da unidade)

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Hora do dia `HH:MM`, em múltiplos de 5 minutos. */
export const TimeOfDaySchema = z
  .string({ error: 'Informe a hora' })
  .regex(TIME_RE, 'Use o formato HH:MM')
  .refine((v) => Number(v.slice(3)) % 5 === 0, 'Use minutos múltiplos de 5');

/** `HH:MM` → minutos desde a meia-noite. */
export const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** Minutos desde a meia-noite → `HH:MM`. */
export const timeOf = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Dia da semana ISO de uma data `AAAA-MM-DD`: 1 = segunda … 7 = domingo. */
export function weekdayOf(date: string): number {
  const day = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** Soma dias a uma data `AAAA-MM-DD`. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Dias de `from` até `to` (datas `AAAA-MM-DD`). */
export const daysFrom = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const zonedParts = (instant: Date, timezone: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
};

/** Diferença (minutos) entre o relógio do fuso e o UTC naquele instante. */
function offsetMinutes(instant: Date, timezone: string): number {
  const p = zonedParts(instant, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60_000);
}

/** O dia e a hora de um instante no fuso da unidade. */
export function localDateTimeOf(instant: Date, timezone: string): { date: string; time: string } {
  const p = zonedParts(instant, timezone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { date: `${String(p.year)}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` };
}

/** O instante (UTC) de um dia e hora no fuso da unidade. */
export function instantOf(date: string, time: string, timezone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutesOf(time) / 60), minutesOf(time) % 60);
  const first = offsetMinutes(new Date(guess), timezone);
  const candidate = guess - first * 60_000;
  const second = offsetMinutes(new Date(candidate), timezone);
  return new Date(second === first ? candidate : guess - second * 60_000);
}

// ---------------------------------------------------------------- grade da unidade (AG1)

/** Intervalos entre os horários. */
export const SCHEDULE_SLOT_MINUTES = [5, 10, 15, 20, 30, 60] as const;
export const ScheduleSlotMinutesSchema = z
  .number({ error: 'Informe o intervalo' })
  .int()
  .refine((v) => (SCHEDULE_SLOT_MINUTES as readonly number[]).includes(v), 'Escolha 5, 10, 15, 20, 30 ou 60 minutos');

export const WEEKDAY_LABELS: Record<number, string> = {
  1: 'Segunda-feira',
  2: 'Terça-feira',
  3: 'Quarta-feira',
  4: 'Quinta-feira',
  5: 'Sexta-feira',
  6: 'Sábado',
  7: 'Domingo',
};

/** Um período de atendimento num dia da semana (1 = segunda … 7 = domingo). */
export const UnitOpeningHoursSchema = z
  .object({
    weekday: z.number({ error: 'Informe o dia da semana' }).int().min(1).max(7),
    start: TimeOfDaySchema,
    end: TimeOfDaySchema,
  })
  .meta({ id: 'UnitOpeningHours' });
export type UnitOpeningHours = z.infer<typeof UnitOpeningHoursSchema>;

/** Períodos de um dia: começo antes do fim, sem sobreposição. Devolve os caminhos com erro. */
export function openingHoursErrors(
  hours: readonly UnitOpeningHours[],
  slotMinutes: number,
): { path: string; message: string }[] {
  const errors: { path: string; message: string }[] = [];
  hours.forEach((h, i) => {
    if (minutesOf(h.end) - minutesOf(h.start) < slotMinutes) {
      errors.push({
        path: `hours.${String(i)}.end`,
        message: 'O fim precisa vir depois do começo, com ao menos um horário',
      });
    }
  });
  for (let day = 1; day <= 7; day += 1) {
    const ofDay = hours
      .map((h, i) => ({ ...h, i }))
      .filter((h) => h.weekday === day)
      .sort((a, b) => minutesOf(a.start) - minutesOf(b.start));
    if (ofDay.length > 4) {
      errors.push({ path: `hours.${String(ofDay[4]!.i)}`, message: 'No máximo 4 períodos por dia' });
    }
    for (let k = 1; k < ofDay.length; k += 1) {
      if (minutesOf(ofDay[k]!.start) < minutesOf(ofDay[k - 1]!.end)) {
        errors.push({
          path: `hours.${String(ofDay[k]!.i)}.start`,
          message: 'Este período se sobrepõe a outro do mesmo dia',
        });
      }
    }
  }
  return errors;
}

/**
 * `PUT /appointment-schedules/:unitId` (`appointments.settings` na unidade): a grade inteira de uma vez.
 * `version` 0 cria a grade; depois, a versão atual (`resource.version_conflict`).
 */
export const UnitScheduleUpdateRequestSchema = z
  .object({
    version: z.number({ error: 'Versão inválida' }).int().min(0),
    slotMinutes: ScheduleSlotMinutesSchema,
    capacityPerSlot: z.number({ error: 'Informe as vagas' }).int().min(1, 'Ao menos 1 vaga').max(50, 'No máximo 50'),
    /** Quanto antes do horário ainda se agenda (minutos). */
    minNoticeMinutes: z.number().int().min(0).max(2880),
    /** Até quantos dias à frente se agenda. */
    maxAdvanceDays: z.number().int().min(1).max(365),
    hours: z.array(UnitOpeningHoursSchema).max(28),
  })
  .superRefine((v, ctx) => {
    for (const e of openingHoursErrors(v.hours, v.slotMinutes)) {
      ctx.addIssue({
        code: 'custom',
        path: e.path.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)),
        message: e.message,
      });
    }
  })
  .meta({ id: 'UnitScheduleUpdateRequest' });
export type UnitScheduleUpdateRequest = z.input<typeof UnitScheduleUpdateRequestSchema>;

export const UnitScheduleSchema = z
  .object({
    unitId: UuidSchema,
    timezone: z.string(),
    /** Sem grade, a unidade não recebe agendamentos. */
    configured: z.boolean(),
    slotMinutes: z.number().int(),
    capacityPerSlot: z.number().int(),
    minNoticeMinutes: z.number().int(),
    maxAdvanceDays: z.number().int(),
    hours: z.array(UnitOpeningHoursSchema),
    /** 0 enquanto não configurada. */
    version: z.number().int().min(0),
    updated: PersonStampSchema.nullable(),
  })
  .meta({ id: 'UnitSchedule' });
export type UnitSchedule = z.infer<typeof UnitScheduleSchema>;

export const SCHEDULE_EXCEPTION_KINDS = ['closed', 'special_hours'] as const;
export const ScheduleExceptionKindSchema = z.enum(SCHEDULE_EXCEPTION_KINDS, { error: 'Escolha o tipo de exceção' });
export type ScheduleExceptionKind = z.infer<typeof ScheduleExceptionKindSchema>;
export const SCHEDULE_EXCEPTION_KIND_LABELS: Record<ScheduleExceptionKind, string> = {
  closed: 'Fechado',
  special_hours: 'Horário especial',
};

/** `POST /appointment-schedules/:unitId/exceptions` (`appointments.settings`): uma por data. */
export const ScheduleExceptionCreateRequestSchema = z
  .object({
    date: z.iso.date({ error: 'Informe a data' }),
    kind: ScheduleExceptionKindSchema,
    /** Só no horário especial. */
    start: TimeOfDaySchema.nullable().default(null),
    end: TimeOfDaySchema.nullable().default(null),
    /** Por exemplo, "Feriado municipal". Sem dado de pessoa. */
    reason: cleanText(3, 120),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'closed' && (v.start !== null || v.end !== null)) {
      ctx.addIssue({ code: 'custom', path: ['start'], message: 'No dia fechado, não informe horário' });
    }
    if (v.kind === 'special_hours') {
      if (v.start === null) ctx.addIssue({ code: 'custom', path: ['start'], message: 'Informe o começo' });
      if (v.end === null) ctx.addIssue({ code: 'custom', path: ['end'], message: 'Informe o fim' });
      if (v.start !== null && v.end !== null && minutesOf(v.end) <= minutesOf(v.start)) {
        ctx.addIssue({ code: 'custom', path: ['end'], message: 'O fim precisa vir depois do começo' });
      }
    }
  })
  .meta({ id: 'ScheduleExceptionCreateRequest' });
export type ScheduleExceptionCreateRequest = z.input<typeof ScheduleExceptionCreateRequestSchema>;

export const ScheduleExceptionSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    date: z.iso.date(),
    kind: ScheduleExceptionKindSchema,
    start: z.string().nullable(),
    end: z.string().nullable(),
    reason: z.string(),
    created: PersonStampSchema,
    /** Agendamentos ativos nesse dia que ficaram fora do horário (vão para a lista de pendências). */
    affectedAppointments: z.number().int().min(0),
  })
  .meta({ id: 'ScheduleException' });
export type ScheduleException = z.infer<typeof ScheduleExceptionSchema>;

/** `GET /appointment-schedules/:unitId/exceptions?from&to` (`appointments.read`): no máximo 366 dias. */
export const ScheduleExceptionListQuerySchema = z
  .object({ from: z.iso.date({ error: 'Informe o início' }), to: z.iso.date({ error: 'Informe o fim' }) })
  .refine((q) => q.from <= q.to && daysFrom(q.from, q.to) <= 366, {
    path: ['to'],
    message: 'Período de no máximo 366 dias, com o fim depois do início',
  });
export type ScheduleExceptionListQuery = z.input<typeof ScheduleExceptionListQuerySchema>;
export const ScheduleExceptionListSchema = listOf(ScheduleExceptionSchema).meta({ id: 'ScheduleExceptionList' });
export type ScheduleExceptionList = z.infer<typeof ScheduleExceptionListSchema>;

/**
 * Os horários de um dia (`HH:MM`, fuso da unidade) pela grade e pela exceção da data. Função pura: a API e a tela
 * usam a mesma.
 */
export function slotTimesOf(
  schedule: { slotMinutes: number; hours: readonly UnitOpeningHours[] },
  date: string,
  exception: { kind: ScheduleExceptionKind; start: string | null; end: string | null } | null,
): string[] {
  const periods =
    exception?.kind === 'closed'
      ? []
      : exception?.kind === 'special_hours'
        ? [{ start: exception.start!, end: exception.end! }]
        : schedule.hours.filter((h) => h.weekday === weekdayOf(date));
  const times: string[] = [];
  for (const p of [...periods].sort((a, b) => minutesOf(a.start) - minutesOf(b.start))) {
    for (let t = minutesOf(p.start); t + schedule.slotMinutes <= minutesOf(p.end); t += schedule.slotMinutes) {
      times.push(timeOf(t));
    }
  }
  return [...new Set(times)];
}

// ---------------------------------------------------------------- disponibilidade

/** `GET /appointments/availability` (`appointments.read`): os horários de um dia e, com a vacina, o estoque. */
export const AppointmentAvailabilityQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  date: z.iso.date({ error: 'Informe a data' }),
  vaccineId: z.uuid().optional(),
});
export type AppointmentAvailabilityQuery = z.input<typeof AppointmentAvailabilityQuerySchema>;

export const AppointmentSlotSchema = z
  .object({
    startsAt: IsoDateTimeSchema,
    time: z.string(),
    capacity: z.number().int(),
    booked: z.number().int().min(0),
    available: z.number().int().min(0),
    /** No passado, antes da antecedência mínima ou depois da máxima. */
    bookable: z.boolean(),
  })
  .meta({ id: 'AppointmentSlot' });
export type AppointmentSlot = z.infer<typeof AppointmentSlotSchema>;

export const AVAILABILITY_CLOSED_REASONS = ['not_configured', 'closed_weekday', 'exception'] as const;
export const AvailabilityClosedReasonSchema = z.enum(AVAILABILITY_CLOSED_REASONS);
export type AvailabilityClosedReason = z.infer<typeof AvailabilityClosedReasonSchema>;
export const AVAILABILITY_CLOSED_REASON_LABELS: Record<AvailabilityClosedReason, string> = {
  not_configured: 'A unidade ainda não tem grade de agendamento',
  closed_weekday: 'A unidade não atende neste dia da semana',
  exception: 'A unidade está fechada nesta data',
};

export const AppointmentAvailabilitySchema = z
  .object({
    unitId: UuidSchema,
    date: z.iso.date(),
    timezone: z.string(),
    closedReason: AvailabilityClosedReasonSchema.nullable(),
    /** O motivo da exceção da data, quando houver. */
    exceptionReason: z.string().nullable(),
    slots: z.array(AppointmentSlotSchema),
    /** Com `vaccineId`: as doses livres em lotes que valem na data (informativo; a reserva é a 7 dias). */
    stock: z.object({ vaccineId: UuidSchema, validDoses: z.number().int().min(0) }).nullable(),
  })
  .meta({ id: 'AppointmentAvailability' });
export type AppointmentAvailability = z.infer<typeof AppointmentAvailabilitySchema>;

// ---------------------------------------------------------------- agendamento

export const APPOINTMENT_STATUSES = [
  'scheduled',
  'confirmed',
  'arrived',
  'completed',
  'no_show',
  'cancelled',
  'rescheduled',
] as const;
export const AppointmentStatusSchema = z.enum(APPOINTMENT_STATUSES, { error: 'Selecione a situação' });
export type AppointmentStatus = z.infer<typeof AppointmentStatusSchema>;
export const APPOINTMENT_STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: 'Agendado',
  confirmed: 'Confirmado',
  arrived: 'Chegou',
  completed: 'Atendido',
  no_show: 'Faltou',
  cancelled: 'Cancelado',
  rescheduled: 'Remarcado',
};
/** Situações em que o horário ainda vale (ocupa a vaga e segura as doses). */
export const APPOINTMENT_ACTIVE_STATUSES: readonly AppointmentStatus[] = ['scheduled', 'confirmed', 'arrived'];

/** Encaixe acima das vagas: só com motivo (lista fechada, sem texto livre), auditado. */
export const APPOINTMENT_OVERBOOK_REASONS = ['dose_deadline', 'travel', 'family_group', 'other'] as const;
export const AppointmentOverbookReasonSchema = z.enum(APPOINTMENT_OVERBOOK_REASONS, {
  error: 'Escolha o motivo do encaixe',
});
export type AppointmentOverbookReason = z.infer<typeof AppointmentOverbookReasonSchema>;
export const APPOINTMENT_OVERBOOK_REASON_LABELS: Record<AppointmentOverbookReason, string> = {
  dose_deadline: 'Dose com prazo',
  travel: 'Viagem',
  family_group: 'Família no mesmo horário',
  other: 'Outro motivo',
};

/** Motivos do cancelamento; `sale_cancelled` é do sistema (a venda das doses foi cancelada). */
export const APPOINTMENT_CANCEL_REASONS = ['patient_request', 'unit_request', 'other', 'sale_cancelled'] as const;
export const AppointmentCancelReasonSchema = z.enum(APPOINTMENT_CANCEL_REASONS);
export type AppointmentCancelReason = z.infer<typeof AppointmentCancelReasonSchema>;
export const APPOINTMENT_CANCEL_REASON_LABELS: Record<AppointmentCancelReason, string> = {
  patient_request: 'A pedido da pessoa',
  unit_request: 'A pedido da unidade',
  other: 'Outro motivo',
  sale_cancelled: 'Venda das doses cancelada',
};

export const APPOINTMENT_CONFIRMATION_SOURCES = ['whatsapp', 'phone_call', 'sms', 'email', 'in_person'] as const;
export const AppointmentConfirmationSourceSchema = z.enum(APPOINTMENT_CONFIRMATION_SOURCES);
export type AppointmentConfirmationSource = z.infer<typeof AppointmentConfirmationSourceSchema>;

/** Uma dose do agendamento: um direito já vendido na unidade OU uma vacina a vender na chegada (AG2). */
export const AppointmentItemInputSchema = z
  .object({
    entitlementId: z.uuid().optional(),
    vaccineId: z.uuid().optional(),
  })
  .refine((i) => (i.entitlementId === undefined) !== (i.vaccineId === undefined), {
    message: 'Informe a dose vendida ou a vacina a vender, uma das duas',
  });
export type AppointmentItemInput = z.input<typeof AppointmentItemInputSchema>;

const itemsSchema = z
  .array(AppointmentItemInputSchema)
  .min(1, 'Escolha ao menos uma dose')
  .max(APPOINTMENT_MAX_ITEMS, `No máximo ${String(APPOINTMENT_MAX_ITEMS)} doses`)
  .refine(
    (items) => hasNoDuplicates(items.filter((i) => i.entitlementId).map((i) => i.entitlementId)),
    'Dose repetida',
  );

/** O início do horário (instante; a API confere contra a grade no fuso da unidade). */
const StartsAtSchema = z.iso.datetime({ offset: true, error: 'Informe o horário' });

/**
 * `POST /appointments` (`appointments.manage` na unidade, `Idempotency-Key`) → `AppointmentDetail` (201).
 * Sem `overbookReason`, o horário precisa ter vaga (`appointment.slot_full`).
 */
export const AppointmentCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    patientId: z.uuid({ error: 'Selecione a pessoa' }),
    startsAt: StartsAtSchema,
    items: itemsSchema,
    overbookReason: AppointmentOverbookReasonSchema.optional(),
  })
  .meta({ id: 'AppointmentCreateRequest' });
export type AppointmentCreateRequest = z.input<typeof AppointmentCreateRequestSchema>;

/** `POST /appointments/:id/reschedule` (`appointments.manage`, `Idempotency-Key`): novo horário, mesmas doses. */
export const AppointmentRescheduleRequestSchema = z
  .object({
    version: z.number({ error: 'Versão inválida' }).int().min(1),
    startsAt: StartsAtSchema,
    overbookReason: AppointmentOverbookReasonSchema.optional(),
  })
  .meta({ id: 'AppointmentRescheduleRequest' });
export type AppointmentRescheduleRequest = z.input<typeof AppointmentRescheduleRequestSchema>;

/** `POST /appointments/:id/cancel` (`appointments.manage`). */
export const AppointmentCancelRequestSchema = z
  .object({
    version: z.number({ error: 'Versão inválida' }).int().min(1),
    reason: z.enum(['patient_request', 'unit_request', 'other'], { error: 'Escolha o motivo' }),
  })
  .meta({ id: 'AppointmentCancelRequest' });
export type AppointmentCancelRequest = z.input<typeof AppointmentCancelRequestSchema>;

/** `POST /appointments/:id/check-in` e `/no-show` (`appointments.manage`). */
export const AppointmentVersionRequestSchema = z
  .object({ version: z.number({ error: 'Versão inválida' }).int().min(1) })
  .meta({ id: 'AppointmentVersionRequest' });
export type AppointmentVersionRequest = z.input<typeof AppointmentVersionRequestSchema>;

export const APPOINTMENT_ITEM_STATUSES = ['open', 'applied', 'released'] as const;
export const AppointmentItemStatusSchema = z.enum(APPOINTMENT_ITEM_STATUSES);
export type AppointmentItemStatus = z.infer<typeof AppointmentItemStatusSchema>;

export const APPOINTMENT_ITEM_RELEASE_REASONS = [
  'cancelled',
  'rescheduled',
  'no_show',
  'not_applied',
  'sale_cancelled',
] as const;
export const AppointmentItemReleaseReasonSchema = z.enum(APPOINTMENT_ITEM_RELEASE_REASONS);
export type AppointmentItemReleaseReason = z.infer<typeof AppointmentItemReleaseReasonSchema>;

/**
 * Situação da reserva de uma dose em aberto:
 * - `reserved`: dose separada num lote que vale na data;
 * - `waiting`: faltam mais de 7 dias (a reserva vem pelo job);
 * - `no_stock`: faltam 7 dias ou menos e não há dose livre que valha na data (alerta da unidade).
 */
export const APPOINTMENT_RESERVATION_STATES = ['reserved', 'waiting', 'no_stock'] as const;
export const AppointmentReservationStateSchema = z.enum(APPOINTMENT_RESERVATION_STATES);
export type AppointmentReservationState = z.infer<typeof AppointmentReservationStateSchema>;
export const APPOINTMENT_RESERVATION_STATE_LABELS: Record<AppointmentReservationState, string> = {
  reserved: 'Dose reservada',
  waiting: 'Reserva a 7 dias da data',
  no_stock: 'Sem estoque para reservar',
};

export const AppointmentItemSchema = z
  .object({
    id: UuidSchema,
    position: z.number().int().min(1),
    vaccine: z.object({ id: UuidSchema, name: z.string() }),
    /** O direito de dose (venda); nulo enquanto a vacina não foi vendida (a vender na chegada). */
    entitlementId: UuidSchema.nullable(),
    toSell: z.boolean(),
    status: AppointmentItemStatusSchema,
    releasedReason: AppointmentItemReleaseReasonSchema.nullable(),
    /** Só na dose em aberto. */
    reservationState: AppointmentReservationStateSchema.nullable(),
    reservation: z.object({ lotId: UuidSchema, lotNumber: z.string(), expiresOn: z.iso.date() }).nullable(),
    /**
     * (0.19.4, M09) A dose é de um pacote: "Coberto pelo pacote" na agenda e no fechamento do atendimento (não se cobra
     * de novo). Nulo na dose avulsa e na vacina a vender na chegada. Vem com a agenda, sem outra leitura.
     */
    package: z.object({ packageId: UuidSchema, packageName: z.string() }).nullable(),
  })
  .meta({ id: 'AppointmentItem' });
export type AppointmentItem = z.infer<typeof AppointmentItemSchema>;

/** Avisos que não bloqueiam (regra 4: quem decide é o profissional na triagem). */
export const APPOINTMENT_WARNING_KINDS = ['before_due_date', 'overbooked'] as const;
export const AppointmentWarningSchema = z
  .object({
    kind: z.enum(APPOINTMENT_WARNING_KINDS),
    /** Antes do intervalo mínimo: a vacina e a data a partir da qual a dose pode ser tomada. */
    vaccineId: UuidSchema.nullable(),
    dueFrom: z.iso.date().nullable(),
  })
  .meta({ id: 'AppointmentWarning' });
export type AppointmentWarning = z.infer<typeof AppointmentWarningSchema>;

export const AppointmentSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    patient: z.object({
      id: UuidSchema,
      name: z.string(),
      age: z.number().int().min(0).nullable(),
      isMinor: z.boolean(),
    }),
    location: z.enum(['unit']),
    startsAt: IsoDateTimeSchema,
    /** Dia e hora no fuso da unidade. */
    date: z.iso.date(),
    time: z.string(),
    status: AppointmentStatusSchema,
    overbookReason: AppointmentOverbookReasonSchema.nullable(),
    rescheduledFromId: UuidSchema.nullable(),
    rescheduledToId: UuidSchema.nullable(),
    items: z.array(AppointmentItemSchema),
    confirmation: z.object({ at: IsoDateTimeSchema, via: AppointmentConfirmationSourceSchema }).nullable(),
    /** A pessoa pediu para remarcar (WhatsApp): está na lista da recepção. */
    rescheduleRequestedAt: IsoDateTimeSchema.nullable(),
    arrived: PersonStampSchema.nullable(),
    completedAt: IsoDateTimeSchema.nullable(),
    noShow: PersonStampSchema.nullable(),
    cancelled: PersonStampSchema.extend({ reason: AppointmentCancelReasonSchema }).nullable(),
    created: PersonStampSchema,
    version: z.number().int().min(1),
  })
  .meta({ id: 'Appointment' });
export type Appointment = z.infer<typeof AppointmentSchema>;

/** `GET /appointments` (`appointments.read` na unidade): de `from` a `to` (datas da unidade), até 31 dias. */
export const AppointmentListQuerySchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    from: z.iso.date({ error: 'Informe o início' }),
    to: z.iso.date({ error: 'Informe o fim' }),
    status: AppointmentStatusSchema.optional(),
  })
  .refine((q) => q.from <= q.to && daysFrom(q.from, q.to) < APPOINTMENT_LIST_MAX_DAYS, {
    path: ['to'],
    message: `Período de no máximo ${String(APPOINTMENT_LIST_MAX_DAYS)} dias, com o fim depois do início`,
  });
export type AppointmentListQuery = z.input<typeof AppointmentListQuerySchema>;
export const AppointmentListSchema = listOf(AppointmentSchema)
  .extend({ timezone: z.string() })
  .meta({ id: 'AppointmentList' });
export type AppointmentList = z.infer<typeof AppointmentListSchema>;

// ---------------------------------------------------------------- mensagens (ADR-0019)

/** Modelos fixos de "utilidade" (aprovados pela Meta), sem texto livre (regra 12). */
export const OUTBOUND_MESSAGE_TEMPLATES = [
  'appointment_confirmation',
  'appointment_rescheduled',
  'appointment_cancelled',
] as const;
export const OutboundMessageTemplateSchema = z.enum(OUTBOUND_MESSAGE_TEMPLATES);
export type OutboundMessageTemplate = z.infer<typeof OutboundMessageTemplateSchema>;
export const OUTBOUND_MESSAGE_TEMPLATE_LABELS: Record<OutboundMessageTemplate, string> = {
  appointment_confirmation: 'Confirmação da véspera',
  appointment_rescheduled: 'Aviso de remarcação',
  appointment_cancelled: 'Aviso de cancelamento',
};

export const OUTBOUND_MESSAGE_STATUSES = [
  'queued',
  'sending',
  'sent',
  'delivered',
  'read',
  'failed',
  'cancelled',
] as const;
export const OutboundMessageStatusSchema = z.enum(OUTBOUND_MESSAGE_STATUSES);
export type OutboundMessageStatus = z.infer<typeof OutboundMessageStatusSchema>;
export const OUTBOUND_MESSAGE_STATUS_LABELS: Record<OutboundMessageStatus, string> = {
  queued: 'Na fila',
  sending: 'Enviando',
  sent: 'Enviada',
  delivered: 'Entregue',
  read: 'Lida',
  failed: 'Com falha',
  cancelled: 'Não enviada',
};

/** Respostas da pessoa (botões do modelo ou o texto "SAIR"). O texto da resposta não é guardado. */
export const MESSAGE_REPLIES = ['confirm', 'reschedule', 'opt_out', 'other'] as const;
export const MessageReplySchema = z.enum(MESSAGE_REPLIES);
export type MessageReply = z.infer<typeof MessageReplySchema>;
export const MESSAGE_REPLY_LABELS: Record<MessageReply, string> = {
  confirm: 'Confirmou',
  reschedule: 'Pediu para remarcar',
  opt_out: 'Não quer mais receber',
  other: 'Respondeu outra coisa',
};

/** Modo do canal (ADR-0019): `simulated` fora de produção; `disabled` em produção até a contratação; `meta` real. */
export const MESSAGING_MODES = ['disabled', 'simulated', 'meta'] as const;
export const MessagingModeSchema = z.enum(MESSAGING_MODES);
export type MessagingMode = z.infer<typeof MessagingModeSchema>;
export const MESSAGING_MODE_LABELS: Record<MessagingMode, string> = {
  disabled: 'Envio desligado',
  simulated: 'Envio simulado (nenhuma mensagem sai de verdade)',
  meta: 'WhatsApp oficial',
};

/**
 * Os modelos para cadastrar na Meta (categoria "utilidade", pt-BR). Parâmetros: {{1}} o primeiro nome da pessoa
 * vacinada (a mensagem do menor vai para o responsável), {{2}} a unidade, {{3}} a data (dd/mm/aaaa) e {{4}} a hora
 * (HH:MM). Botões de resposta rápida com o código da resposta.
 */
export const WHATSAPP_TEMPLATES: Record<
  OutboundMessageTemplate,
  { name: string; body: string; buttons: readonly { reply: MessageReply; title: string }[] }
> = {
  appointment_confirmation: {
    name: 'sl_confirmacao_agendamento',
    body: 'Olá! Lembrete do horário de {{1}} na unidade {{2}}: {{3}}, às {{4}}. Você confirma?',
    buttons: [
      { reply: 'confirm', title: 'Confirmar' },
      { reply: 'reschedule', title: 'Preciso remarcar' },
      { reply: 'opt_out', title: 'Não quero receber' },
    ],
  },
  appointment_rescheduled: {
    name: 'sl_remarcacao_agendamento',
    body: 'Olá! O horário de {{1}} na unidade {{2}} foi remarcado para {{3}}, às {{4}}.',
    buttons: [{ reply: 'opt_out', title: 'Não quero receber' }],
  },
  appointment_cancelled: {
    name: 'sl_cancelamento_agendamento',
    body: 'Olá! O horário de {{1}} na unidade {{2}} em {{3}}, às {{4}}, foi cancelado. Para marcar de novo, fale com a unidade.',
    buttons: [{ reply: 'opt_out', title: 'Não quero receber' }],
  },
};

/** Primeiro nome para a mensagem (o social, quando houver, já vem no nome exibido). */
export const firstNameOf = (name: string): string => name.trim().split(/\s+/)[0] ?? '';

/**
 * Quando a mensagem pode sair: agora, se estiver entre 8h e 20h no fuso da unidade; senão, às 8h seguintes.
 */
export function nextSendAt(now: Date, timezone: string): Date {
  const local = localDateTimeOf(now, timezone);
  const hour = Number(local.time.slice(0, 2));
  if (hour >= MESSAGE_WINDOW_START_HOUR && hour < MESSAGE_WINDOW_END_HOUR) return now;
  const day = hour < MESSAGE_WINDOW_START_HOUR ? local.date : addDays(local.date, 1);
  return instantOf(day, timeOf(MESSAGE_WINDOW_START_HOUR * 60), timezone);
}

/** Está na janela de envio (8h às 20h no fuso da unidade)? */
export function inMessageWindow(now: Date, timezone: string): boolean {
  const hour = Number(localDateTimeOf(now, timezone).time.slice(0, 2));
  return hour >= MESSAGE_WINDOW_START_HOUR && hour < MESSAGE_WINDOW_END_HOUR;
}

export const AppointmentMessageSchema = z
  .object({
    id: UuidSchema,
    template: OutboundMessageTemplateSchema,
    status: OutboundMessageStatusSchema,
    /** Simulada: nenhuma mensagem saiu de verdade. */
    simulated: z.boolean(),
    reply: MessageReplySchema.nullable(),
    /** Código do erro do provedor, na falha. */
    errorCode: z.string().nullable(),
    attempts: z.number().int().min(0),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'AppointmentMessage' });
export type AppointmentMessage = z.infer<typeof AppointmentMessageSchema>;

// ---------------------------------------------------------------- contato da recepção

export const APPOINTMENT_CONTACT_OUTCOMES = [
  'confirmed',
  'cancelled',
  'no_answer',
  'wrong_number',
  'opted_out',
] as const;
export const AppointmentContactOutcomeSchema = z.enum(APPOINTMENT_CONTACT_OUTCOMES, {
  error: 'Selecione o resultado do contato',
});
export type AppointmentContactOutcome = z.infer<typeof AppointmentContactOutcomeSchema>;
export const APPOINTMENT_CONTACT_OUTCOME_LABELS: Record<AppointmentContactOutcome, string> = {
  confirmed: 'Confirmou',
  cancelled: 'Cancelou',
  no_answer: 'Não atendeu',
  wrong_number: 'Contato errado',
  opted_out: 'Não quer mais mensagens',
};

/**
 * `POST /appointments/:id/contacts` (`appointments.manage`, `Idempotency-Key`) → `AppointmentContact` (201). Sem
 * texto livre. "Confirmou" confirma o horário; "Cancelou" cancela (a pedido da pessoa); "Não quer mais mensagens"
 * registra a oposição às mensagens do serviço pelo WhatsApp (regra 11).
 */
export const AppointmentContactCreateRequestSchema = z
  .object({ channel: ConsentChannelSchema, outcome: AppointmentContactOutcomeSchema })
  .meta({ id: 'AppointmentContactCreateRequest' });
export type AppointmentContactCreateRequest = z.input<typeof AppointmentContactCreateRequestSchema>;

const PersonRefSchema = z.object({ personId: UuidSchema, name: z.string() });

export const AppointmentContactSchema = z
  .object({
    id: UuidSchema,
    appointmentId: UuidSchema,
    contacted: PersonRefSchema.extend({ relation: CrmContactRelationSchema }),
    channel: ConsentChannelSchema,
    outcome: AppointmentContactOutcomeSchema,
    created: PersonStampSchema,
  })
  .meta({ id: 'AppointmentContact' });
export type AppointmentContact = z.infer<typeof AppointmentContactSchema>;

/** `GET /appointments/:id` e as ações: o agendamento com as mensagens e os contatos. */
export const AppointmentDetailSchema = AppointmentSchema.extend({
  messages: z.array(AppointmentMessageSchema),
  contacts: z.array(AppointmentContactSchema),
  /** Avisos do agendamento recém-criado ou remarcado (vazio nas leituras). */
  warnings: z.array(AppointmentWarningSchema),
}).meta({ id: 'AppointmentDetail' });
export type AppointmentDetail = z.infer<typeof AppointmentDetailSchema>;

// ---------------------------------------------------------------- faltas e ocupação (0.46.0, melhoria A5)

/*
 * Melhoria A5 da análise do eAgenda (`docs/analises/eagenda-agendamento.md`), aprovada pelo proprietário em
 * 06/12/2026 (ADR-0041):
 * - ao agendar, a tela mostra quantas vezes a pessoa faltou nos últimos 12 meses;
 * - a falta entra na lista de pendências como "Faltou: remarcar" no dia seguinte, por até 7 dias;
 * - a ocupação da grade (vagas usadas sobre vagas oferecidas) e a taxa de confirmação aparecem no painel e no REL-05.
 * Sem bloqueio nem multa (AG5). A contagem não vai para mensagem nem para o calendário.
 */

/** A contagem de faltas olha os últimos 12 meses: de 365 dias atrás até hoje (dia da unidade). */
export const APPOINTMENT_ATTENDANCE_DAYS = 365;
/** A falta fica na lista de pendências do dia seguinte até 7 dias depois do horário. */
export const APPOINTMENT_NO_SHOW_FOLLOW_UP_DAYS = 7;
/** Situações que ocupam a vaga do dia, para a ocupação da grade: todas menos cancelado e remarcado. */
export const APPOINTMENT_OCCUPYING_STATUSES: readonly AppointmentStatus[] = [
  'scheduled',
  'confirmed',
  'arrived',
  'completed',
  'no_show',
];

/** O primeiro dia da janela da contagem de faltas. */
export const attendanceSince = (today: string): string => addDays(today, -APPOINTMENT_ATTENDANCE_DAYS);

/** Parte sobre o todo, em %, com uma casa; `null` sem o todo (o mesmo arredondamento dos relatórios). */
export const ratePercent = (part: number, whole: number): number | null =>
  whole === 0 ? null : Math.round((part / whole) * 1000) / 10;

/**
 * O histórico de presença da pessoa nos últimos 12 meses, em toda a rede (o cadastro é da rede). Só números: nenhum
 * horário, unidade ou vacina.
 */
export const AppointmentAttendanceSchema = z
  .object({
    /** O primeiro dia da janela (`attendanceSince`). */
    since: z.iso.date(),
    /** Horários que viraram falta. */
    noShows: z.number().int().min(0),
    /** Horários em que a pessoa veio (chegou ou foi atendida). */
    attended: z.number().int().min(0),
    /** O dia da falta mais recente. */
    lastNoShowOn: z.iso.date().nullable(),
  })
  .meta({ id: 'AppointmentAttendance' });
export type AppointmentAttendance = z.infer<typeof AppointmentAttendanceSchema>;

/**
 * `GET /appointments/attendance?unitId&patientId` (`appointments.manage` na unidade, leitura auditada): as faltas da
 * pessoa, para a tela de agendar.
 */
export const AppointmentAttendanceQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  patientId: z.uuid({ error: 'Selecione a pessoa' }),
});
export type AppointmentAttendanceQuery = z.input<typeof AppointmentAttendanceQuerySchema>;

/** A resposta do `GET /appointments/attendance`: a pessoa e as contagens. */
export const AppointmentPatientAttendanceSchema = AppointmentAttendanceSchema.extend({ patientId: UuidSchema }).meta({
  id: 'AppointmentPatientAttendance',
});
export type AppointmentPatientAttendance = z.infer<typeof AppointmentPatientAttendanceSchema>;

/** O texto das faltas para a tela; `null` sem nenhuma falta. É só informação: não bloqueia nem muda o agendamento. */
export function attendanceNote(attendance: Pick<AppointmentAttendance, 'noShows'>): string | null {
  if (attendance.noShows === 0) return null;
  return attendance.noShows === 1
    ? 'Faltou 1 vez nos últimos 12 meses'
    : `Faltou ${String(attendance.noShows)} vezes nos últimos 12 meses`;
}

/** As vagas que a grade oferece num dia: os horários do dia (com a exceção da data) vezes as vagas por horário. */
export function dayCapacity(
  schedule: { slotMinutes: number; capacityPerSlot: number; hours: readonly UnitOpeningHours[] },
  date: string,
  exception: { kind: ScheduleExceptionKind; start: string | null; end: string | null } | null,
): number {
  return slotTimesOf(schedule, date, exception).length * schedule.capacityPerSlot;
}

/** `GET /appointments/occupancy?unitId&from&to` (`appointments.read` na unidade): até 31 dias. */
export const AppointmentOccupancyQuerySchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    from: z.iso.date({ error: 'Informe o início' }),
    to: z.iso.date({ error: 'Informe o fim' }),
  })
  .refine((q) => q.from <= q.to && daysFrom(q.from, q.to) < APPOINTMENT_LIST_MAX_DAYS, {
    path: ['to'],
    message: `Período de no máximo ${String(APPOINTMENT_LIST_MAX_DAYS)} dias, com o fim depois do início`,
  });
export type AppointmentOccupancyQuery = z.input<typeof AppointmentOccupancyQuerySchema>;

export const AppointmentOccupancyDaySchema = z
  .object({
    /** O dia da unidade. */
    date: z.iso.date(),
    /** Vagas que a grade de hoje oferece no dia (0 com a unidade fechada). */
    capacity: z.number().int().min(0),
    /** Horários que ocupam vaga (`APPOINTMENT_OCCUPYING_STATUSES`). Com encaixe, pode passar da capacidade. */
    occupied: z.number().int().min(0),
    /** Dos que ocupam vaga, os confirmados (por mensagem, telefone ou no balcão). */
    confirmed: z.number().int().min(0),
  })
  .meta({ id: 'AppointmentOccupancyDay' });
export type AppointmentOccupancyDay = z.infer<typeof AppointmentOccupancyDaySchema>;

/**
 * A ocupação da grade e a taxa de confirmação no período. A capacidade é a da grade e das exceções de hoje: se a
 * grade mudou, os dias passados usam a nova.
 */
export const AppointmentOccupancySchema = z
  .object({
    unitId: UuidSchema,
    timezone: z.string(),
    from: z.iso.date(),
    to: z.iso.date(),
    /** Sem grade, a capacidade é 0 e a ocupação fica nula. */
    configured: z.boolean(),
    capacity: z.number().int().min(0),
    occupied: z.number().int().min(0),
    confirmed: z.number().int().min(0),
    /** `occupied` ÷ `capacity`, em %. */
    occupancyRate: z.number().min(0).nullable(),
    /** `confirmed` ÷ `occupied`, em %. */
    confirmationRate: z.number().min(0).max(100).nullable(),
    /** Todos os dias do período, em ordem. */
    days: z.array(AppointmentOccupancyDaySchema),
  })
  .meta({ id: 'AppointmentOccupancy' });
export type AppointmentOccupancy = z.infer<typeof AppointmentOccupancySchema>;

// ---------------------------------------------------------------- lista de pendências da recepção

export const APPOINTMENT_FOLLOW_UP_REASONS = [
  /** (0.46.0, A5) A pessoa faltou ontem ou há até 7 dias e ainda não tem outro horário. */
  'no_show',
  'reschedule_requested',
  'no_reply',
  'message_failed',
  'no_whatsapp',
  'unrecognized_reply',
  /** Canal `disabled`: o horário de hoje ou de amanhã ainda não confirmado, para a recepção ligar (melhoria A1). */
  'confirm_by_phone',
  'no_stock',
  'outside_schedule',
] as const;
export const AppointmentFollowUpReasonSchema = z.enum(APPOINTMENT_FOLLOW_UP_REASONS);
export type AppointmentFollowUpReason = z.infer<typeof AppointmentFollowUpReasonSchema>;
export const APPOINTMENT_FOLLOW_UP_REASON_LABELS: Record<AppointmentFollowUpReason, string> = {
  no_show: 'Faltou: remarcar',
  reschedule_requested: 'Pediu para remarcar',
  no_reply: 'Não respondeu à confirmação',
  message_failed: 'Mensagem com falha',
  no_whatsapp: 'Sem WhatsApp para a confirmação',
  unrecognized_reply: 'Respondeu outra coisa',
  confirm_by_phone: 'Confirmar por telefone',
  no_stock: 'Dose sem estoque para reservar',
  outside_schedule: 'Fora do horário da unidade',
};

/**
 * `GET /appointments/follow-up` (`appointments.read` na unidade): os horários de hoje até 7 dias à frente e, desde a
 * 0.46.0, as faltas dos últimos 7 dias que ainda não têm outro horário (`no_show`).
 */
export const AppointmentFollowUpQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  reason: AppointmentFollowUpReasonSchema.optional(),
});
export type AppointmentFollowUpQuery = z.input<typeof AppointmentFollowUpQuerySchema>;

/** Quem atende: a própria pessoa ou, no menor, o responsável legal (o primeiro vínculo legal ativo). */
export const AppointmentContactPersonSchema = z
  .object({
    personId: UuidSchema,
    name: z.string(),
    relation: CrmContactRelationSchema,
    phones: z.array(PhoneSchema),
    /** A pessoa pediu para não receber as mensagens do serviço pelo WhatsApp. */
    whatsappOptedOut: z.boolean(),
  })
  .meta({ id: 'AppointmentContactPerson' });
export type AppointmentContactPerson = z.infer<typeof AppointmentContactPersonSchema>;

export const AppointmentFollowUpItemSchema = z
  .object({
    appointment: AppointmentSchema,
    reasons: z.array(AppointmentFollowUpReasonSchema).min(1),
    contact: AppointmentContactPersonSchema.nullable(),
    lastMessage: AppointmentMessageSchema.nullable(),
    lastContact: z
      .object({ at: IsoDateTimeSchema, outcome: AppointmentContactOutcomeSchema, channel: ConsentChannelSchema })
      .nullable(),
    /** (0.46.0, A5) As faltas da pessoa nos últimos 12 meses, em toda a rede. */
    attendance: AppointmentAttendanceSchema,
  })
  .meta({ id: 'AppointmentFollowUpItem' });
export type AppointmentFollowUpItem = z.infer<typeof AppointmentFollowUpItemSchema>;

export const AppointmentFollowUpListSchema = listOf(AppointmentFollowUpItemSchema)
  .extend({
    messaging: MessagingModeSchema,
    from: z.iso.date(),
    to: z.iso.date(),
    /** (0.46.0, A5) Desde quando a lista traz as faltas (`no_show`): 7 dias atrás. */
    noShowFrom: z.iso.date(),
  })
  .meta({ id: 'AppointmentFollowUpList' });
export type AppointmentFollowUpList = z.infer<typeof AppointmentFollowUpListSchema>;

/** Canais em que a recepção registra o contato. */
export const APPOINTMENT_CONTACT_CHANNELS: readonly ConsentChannel[] = ['phone_call', 'whatsapp', 'sms', 'email'];

/**
 * (0.46.0, A5) O contato sobre uma falta: não há horário para confirmar, e "Cancelou" quer dizer "não quer remarcar"
 * (o código é o mesmo, sem migração; ADR-0041). Com "Confirmou", a API responde `appointment.invalid_transition`.
 */
export const NO_SHOW_CONTACT_OUTCOMES = ['no_answer', 'cancelled', 'wrong_number', 'opted_out'] as const;
export type NoShowContactOutcome = (typeof NO_SHOW_CONTACT_OUTCOMES)[number];
export const NO_SHOW_CONTACT_OUTCOME_LABELS: Record<NoShowContactOutcome, string> = {
  no_answer: 'Não atendeu',
  cancelled: 'Não quer remarcar',
  wrong_number: 'Contato errado',
  opted_out: 'Não quer mais mensagens',
};
/** Os resultados que tiram a falta da lista. "Não atendeu" a mantém, para tentar de novo. */
export const NO_SHOW_RESOLVING_OUTCOMES: readonly AppointmentContactOutcome[] = [
  'cancelled',
  'wrong_number',
  'opted_out',
];

/** O rótulo do resultado do contato, conforme o horário: na falta, "Cancelou" aparece como "Não quer remarcar". */
export function contactOutcomeLabel(outcome: AppointmentContactOutcome, status: AppointmentStatus): string {
  return status === 'no_show' && (NO_SHOW_CONTACT_OUTCOMES as readonly string[]).includes(outcome)
    ? NO_SHOW_CONTACT_OUTCOME_LABELS[outcome as NoShowContactOutcome]
    : APPOINTMENT_CONTACT_OUTCOME_LABELS[outcome];
}

// ---------------------------------------------------------------- próximas doses para agendar (0.13.2)

/**
 * `GET /appointments/next-doses?unitId&patientId` (`appointments.manage`, leitura auditada): a próxima dose de cada
 * esquema da pessoa, para a recepção escolher a data ao agendar, sem abrir o cartão de vacinas (que pede
 * `applications.read`). Não traz o histórico: só a linha do cartão, a dose, a partir de quando e as vacinas ativas do
 * catálogo daquela linha (para a tela ligar a vacina escolhida à data).
 */
export const AppointmentNextDosesQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  patientId: z.uuid({ error: 'Selecione a pessoa' }),
});
export type AppointmentNextDosesQuery = z.input<typeof AppointmentNextDosesQuerySchema>;

export const AppointmentNextDoseSchema = z
  .object({
    group: VaccineCardGroupSchema,
    dose: ApplicationDoseSchema,
    /** `due`: já pode tomar; `upcoming`: a partir de `dueFrom`. */
    status: VaccinationStatusKindSchema,
    dueFrom: z.iso.date(),
    note: z.string().nullable(),
    /** Vacinas ativas do catálogo cuja linha do cartão é `group`. */
    vaccineIds: z.array(UuidSchema),
  })
  .meta({ id: 'AppointmentNextDose' });
export type AppointmentNextDose = z.infer<typeof AppointmentNextDoseSchema>;

export const AppointmentNextDosesSchema = z
  .object({
    patientId: UuidSchema,
    /** O dia da unidade em que a situação foi calculada. */
    evaluatedOn: z.iso.date(),
    /** `no_birth_date`: sem a data de nascimento, não dá para calcular (lista vazia). */
    unavailable: z.enum(['no_birth_date']).nullable(),
    items: z.array(AppointmentNextDoseSchema),
  })
  .meta({ id: 'AppointmentNextDoses' });
export type AppointmentNextDoses = z.infer<typeof AppointmentNextDosesSchema>;

// ---------------------------------------------------------------- o esquema inteiro (0.47.0, melhoria A2)

/*
 * Melhoria A2 da análise do eAgenda (ADR-0042): depois de marcar uma dose, o sistema propõe as datas das seguintes do
 * esquema pelos intervalos da situação vacinal, cada uma no próximo dia aberto da grade com vaga, e a recepção marca
 * todas juntas. A reserva continua a 7 dias de cada data (AG3), e a dose a vender é vendida na chegada (AG2).
 */

/** Quantas doses seguintes a proposta traz por vacina do agendamento. */
export const APPOINTMENT_SERIES_MAX_DOSES = 4;
/** Quantos agendamentos `POST /appointments/:id/series` cria de uma vez. */
export const APPOINTMENT_SERIES_MAX_APPOINTMENTS = 8;

/**
 * De onde vem a data mínima da dose:
 * - `schedule`: a situação vacinal (o calendário, pela idade e pelas doses tomadas e agendadas);
 * - `package`: o intervalo sugerido do pacote, quando a situação vacinal não se calcula (sem a data de nascimento ou
 *   vacina sem linha do cartão).
 */
export const APPOINTMENT_SERIES_BASES = ['schedule', 'package'] as const;
export const AppointmentSeriesBasisSchema = z.enum(APPOINTMENT_SERIES_BASES);
export type AppointmentSeriesBasis = z.infer<typeof AppointmentSeriesBasisSchema>;

/**
 * A proposta de cada dose:
 * - `proposed`: o dia e a hora com vaga, a partir da data mínima;
 * - `beyond_horizon`: a data mínima passa do limite da agenda (`maxAdvanceDays`); agenda-se mais perto da data;
 * - `no_slot`: nenhum dia com vaga entre a data mínima e o limite da agenda.
 */
export const APPOINTMENT_SERIES_STATES = ['proposed', 'beyond_horizon', 'no_slot'] as const;
export const AppointmentSeriesStateSchema = z.enum(APPOINTMENT_SERIES_STATES);
export type AppointmentSeriesState = z.infer<typeof AppointmentSeriesStateSchema>;
export const APPOINTMENT_SERIES_STATE_LABELS: Record<AppointmentSeriesState, string> = {
  proposed: 'Data proposta',
  beyond_horizon: 'Fora do prazo da agenda',
  no_slot: 'Sem vaga até o limite da agenda',
};

export const AppointmentSeriesDoseSchema = z
  .object({
    /** A dose do agendamento de origem que puxa o esquema. */
    sourceItemId: UuidSchema,
    vaccine: z.object({ id: UuidSchema, name: z.string() }),
    /** A linha do cartão; nula na vacina sem linha (só pelo pacote). */
    group: VaccineCardGroupSchema.nullable(),
    /** A dose pelo calendário; nula quando a base é o pacote. */
    dose: ApplicationDoseSchema.nullable(),
    basis: AppointmentSeriesBasisSchema,
    /** A partir de quando a dose pode ser tomada. */
    dueFrom: z.iso.date(),
    state: AppointmentSeriesStateSchema,
    /** O horário proposto (só em `proposed`), no fuso da unidade. */
    startsAt: IsoDateTimeSchema.nullable(),
    date: z.iso.date().nullable(),
    time: z.string().nullable(),
    /** Vagas livres no horário proposto. */
    available: z.number().int().min(0).nullable(),
    /**
     * A dose já vendida que paga esta (a seguinte do mesmo pacote ou outra pendente da mesma vacina, que vale na
     * unidade e na data); nula = a vender na chegada.
     */
    entitlementId: UuidSchema.nullable(),
    package: z.object({ packageId: UuidSchema, packageName: z.string() }).nullable(),
  })
  .meta({ id: 'AppointmentSeriesDose' });
export type AppointmentSeriesDose = z.infer<typeof AppointmentSeriesDoseSchema>;

/**
 * `GET /appointments/:id/series` (`appointments.manage`, leitura auditada): as doses seguintes do esquema de cada vacina
 * do agendamento (marcado, confirmado ou com a chegada registrada), em ordem de data. Conta as doses tomadas e as já
 * agendadas da pessoa: a dose que já tem horário não volta na proposta.
 */
export const AppointmentSeriesPlanSchema = z
  .object({
    appointmentId: UuidSchema,
    unitId: UuidSchema,
    timezone: z.string(),
    /** O dia da unidade em que a proposta foi calculada. */
    evaluatedOn: z.iso.date(),
    /** O último dia que a agenda já aceita (hoje + `maxAdvanceDays`). */
    horizon: z.iso.date(),
    /** `no_birth_date`: sem a data de nascimento, só as doses de pacote entram (pelo intervalo do pacote). */
    unavailable: z.enum(['no_birth_date']).nullable(),
    items: z.array(AppointmentSeriesDoseSchema),
  })
  .meta({ id: 'AppointmentSeriesPlan' });
export type AppointmentSeriesPlan = z.infer<typeof AppointmentSeriesPlanSchema>;

/** Um agendamento do esquema: o horário e as doses (as que caem no mesmo horário vão juntas). */
export const AppointmentSeriesEntrySchema = z.object({
  startsAt: StartsAtSchema,
  items: itemsSchema,
  overbookReason: AppointmentOverbookReasonSchema.optional(),
});
export type AppointmentSeriesEntry = z.input<typeof AppointmentSeriesEntrySchema>;

/**
 * `POST /appointments/:id/series` (`appointments.manage`, `Idempotency-Key`) → `AppointmentSeriesCreated` (201): cria
 * todos os agendamentos de uma vez, para a mesma pessoa e a mesma unidade do agendamento de origem, cada um depois
 * dele. Cada um passa pelas mesmas regras do agendamento avulso (grade, vaga ou encaixe, doses). Se um falha, nenhum é
 * criado; o erro aponta `appointments.N.…`.
 */
export const AppointmentSeriesCreateRequestSchema = z
  .object({
    appointments: z
      .array(AppointmentSeriesEntrySchema)
      .min(1, 'Escolha ao menos uma dose')
      .max(
        APPOINTMENT_SERIES_MAX_APPOINTMENTS,
        `No máximo ${String(APPOINTMENT_SERIES_MAX_APPOINTMENTS)} agendamentos de uma vez`,
      )
      .refine((list) => hasNoDuplicates(list.map((a) => Date.parse(a.startsAt))), 'Horário repetido: junte as doses')
      .refine(
        (list) =>
          hasNoDuplicates(list.flatMap((a) => a.items.filter((i) => i.entitlementId).map((i) => i.entitlementId))),
        'Dose repetida',
      ),
  })
  .meta({ id: 'AppointmentSeriesCreateRequest' });
export type AppointmentSeriesCreateRequest = z.input<typeof AppointmentSeriesCreateRequestSchema>;

export const AppointmentSeriesCreatedSchema = z
  .object({ items: z.array(AppointmentDetailSchema) })
  .meta({ id: 'AppointmentSeriesCreated' });
export type AppointmentSeriesCreated = z.infer<typeof AppointmentSeriesCreatedSchema>;

/**
 * Junta as doses escolhidas da proposta em agendamentos: as que têm o mesmo horário vão no mesmo agendamento (até
 * `APPOINTMENT_MAX_ITEMS`), em ordem de horário. A dose sem horário (`startsAt` nulo) fica de fora. O motivo do encaixe
 * (o horário mudado pela recepção para um horário lotado) vai no agendamento do horário: o da primeira dose que o tem.
 */
export function seriesEntries(
  doses: readonly {
    readonly startsAt: string | null;
    readonly entitlementId: string | null;
    readonly vaccine: { readonly id: string };
    readonly overbookReason?: AppointmentOverbookReason | undefined;
  }[],
): AppointmentSeriesEntry[] {
  const byTime = new Map<string, { items: AppointmentItemInput[]; overbookReason?: AppointmentOverbookReason }>();
  for (const d of doses) {
    if (!d.startsAt) continue;
    const key = new Date(d.startsAt).toISOString();
    const entry = byTime.get(key) ?? { items: [] };
    if (entry.items.length < APPOINTMENT_MAX_ITEMS) {
      entry.items.push(d.entitlementId ? { entitlementId: d.entitlementId } : { vaccineId: d.vaccine.id });
      if (d.overbookReason && !entry.overbookReason) entry.overbookReason = d.overbookReason;
    }
    byTime.set(key, entry);
  }
  return [...byTime.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([startsAt, e]) => ({
      startsAt,
      items: e.items,
      ...(e.overbookReason ? { overbookReason: e.overbookReason } : {}),
    }));
}

// ---------------------------------------------------------------- reserva (FEFO, F14)

/** Um lote candidato à reserva ou à aplicação. */
export interface FefoLot {
  readonly lotId: string;
  readonly lotNumber: string;
  /** `AAAA-MM-DD`. */
  readonly expiresOn: string;
  /** Doses livres (físico − reservado − bloqueado). */
  readonly available: number;
}

/** Ordem FEFO: vence primeiro, sai primeiro; empate pelo número e pelo id do lote (ordem estável). */
export const fefoCompare = (a: FefoLot, b: FefoLot): number =>
  a.expiresOn !== b.expiresOn
    ? a.expiresOn < b.expiresOn
      ? -1
      : 1
    : a.lotNumber !== b.lotNumber
      ? a.lotNumber < b.lotNumber
        ? -1
        : 1
      : a.lotId < b.lotId
        ? -1
        : a.lotId > b.lotId
          ? 1
          : 0;

/**
 * O lote para a dose pelo FEFO entre os que **valem na data** (vencem nela ou depois) e têm dose livre; `null`
 * sem nenhum (F14 da Etapa 3). A data é a do agendamento (reserva) ou a de hoje (aplicação).
 */
export function fefoPick(lots: readonly FefoLot[], validOn: string, exclude: readonly string[] = []): FefoLot | null {
  return (
    [...lots]
      .filter((l) => l.available > 0 && l.expiresOn >= validOn && !exclude.includes(l.lotId))
      .sort(fefoCompare)[0] ?? null
  );
}

/** A reserva acontece quando faltam 7 dias ou menos (AG3). */
export const withinReservationWindow = (appointmentDate: string, today: string): boolean =>
  daysFrom(today, appointmentDate) <= APPOINTMENT_RESERVATION_DAYS;
