import { Inject, Injectable } from '@nestjs/common';
import {
  APPOINTMENT_FOLLOW_UP_DAYS,
  APPOINTMENT_NO_SHOW_FOLLOW_UP_DAYS,
  type AppointmentAttendanceQuery,
  type AppointmentPatientAttendance,
  type AppointmentFollowUpReason,
  type AppointmentOccupancy,
  type AppointmentOccupancyQuery,
  NO_SHOW_CONTACT_OUTCOMES,
  NO_SHOW_RESOLVING_OUTCOMES,
  ratePercent,
  type AppointmentAvailability,
  type AppointmentAvailabilityQuery,
  type AppointmentCalendar,
  type AppointmentCalendarDay,
  type AppointmentCalendarQuery,
  type AppointmentStatus,
  type AppointmentCancelRequestSchema,
  type AppointmentConfirmationSource,
  type AppointmentContact,
  type AppointmentContactCreateRequestSchema,
  type AppointmentContactOutcome,
  type ConsentChannel,
  type AgendaDayPlan,
  type AppointmentCreateRequestSchema,
  type AppointmentFitInRequestSchema,
  type AppointmentDetail,
  type AppointmentFollowUpItem,
  type AppointmentFollowUpList,
  type AppointmentFollowUpQuery,
  type AppointmentList,
  type AppointmentListQuery,
  type AppointmentNextDoses,
  type AppointmentNextDosesQuery,
  type AppointmentOverbookReason,
  type AppointmentRescheduleRequestSchema,
  type AppointmentSeriesCreated,
  type AppointmentSeriesCreateRequestSchema,
  type AppointmentSeriesPlan,
  type AppointmentVaccineOptions,
  type AppointmentVaccineOptionsQuery,
  problemCodeInfo,
  type AppointmentVersionRequestSchema,
  type AppointmentWarning,
  addDays,
  instantOf,
  localDateTimeOf,
  withinReservationWindow,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { MESSAGING_PROVIDER, type MessagingProvider } from '../messaging/messaging-provider.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { doseUseAt, pastUsableUntil } from '../sales/sale-packages.js';
import { currentPrices, priceKey } from '../sales/sales-config.service.js';
import { requireUnit } from '../stock/stock-reads.service.js';
import { unitOf } from '../stock/stock-views.js';
import {
  ACTIVE,
  bookable,
  daySchedule,
  followUpReasons,
  IN_QUEUE,
  noShowNeedsFollowUp,
  OPEN_FOR_CHANGE,
} from './appointment-rules.js';
import { openNowOf } from './agenda.service.js';
import { attendanceOf, occupancyDays, resolvedNoShows } from './attendance.js';
import {
  APPOINTMENT_INCLUDE,
  appointmentDetail,
  appointmentViews,
  messageStates,
  messageView,
  todayOf,
  unitZones,
  type ViewContext,
  contactViews,
} from './appointment-views.js';
import { patientVaccinationStatus } from './next-doses.js';
import { seriesPlan } from './series.js';
import { cancelQueuedMessages, enqueueMessage } from './outbound.js';
import { contactView, hasWhatsapp, optedOutOf, peopleFacts } from './people.js';
import { releaseOpenItems, reserveOpenItems, setEntitlement, validDosesOn } from './reservations.js';
import { exceptionsBetween, loadSchedule } from './schedule.service.js';

export type AppointmentCreateInput = z.output<typeof AppointmentCreateRequestSchema>;
export type AppointmentRescheduleInput = z.output<typeof AppointmentRescheduleRequestSchema>;
export type AppointmentCancelInput = z.output<typeof AppointmentCancelRequestSchema>;
export type AppointmentVersionInput = z.output<typeof AppointmentVersionRequestSchema>;
export type AppointmentContactInput = z.output<typeof AppointmentContactCreateRequestSchema>;
export type AppointmentSeriesCreateInput = z.output<typeof AppointmentSeriesCreateRequestSchema>;
export type AppointmentFitInInput = z.output<typeof AppointmentFitInRequestSchema>;

/** Dose de pacote agendada depois do prazo de uso (Q2). */
const expiredOn = (path: string, until: string) =>
  new ProblemException('package.expired', {
    errors: [{ path, message: `O prazo de uso desta dose termina em ${until.split('-').reverse().join('/')}` }],
  });

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

/** (A2) O erro de um agendamento do esquema aponta o item da lista: `appointments.N.…`. */
function withinEntry(e: ProblemException, prefix: string): ProblemException {
  const info = problemCodeInfo(e.code);
  const errors = e.errors?.length
    ? e.errors
    : [{ path: 'field' in info ? info.field : 'startsAt', message: info.message }];
  return new ProblemException(e.code, {
    ...(e.detail === undefined ? {} : { detail: e.detail }),
    errors: errors.map((x) => ({ path: `${prefix}.${x.path}`, message: x.message })),
  });
}

type AppointmentLock = {
  id: string;
  unitId: string;
  patientId: string;
  startsAt: Date;
  status: string;
  version: number;
  arrivedAt: Date | null;
  serviceStartedAt: Date | null;
};

/** Canal do contato → como o horário foi confirmado. */
const CONFIRMED_VIA: Record<string, AppointmentConfirmationSource> = {
  whatsapp: 'whatsapp',
  phone_call: 'phone_call',
  sms: 'sms',
  email: 'email',
};

/**
 * M07a — agenda na unidade (ADR-0018): agendar, remarcar, cancelar, chegada, falta e contato; disponibilidade e
 * lista de pendências da recepção. A reserva de estoque anda junto (AG3) e as mensagens do serviço entram na fila
 * do canal (ADR-0019).
 */
/** Minutos inteiros desde `from` (nulo sem a marca). */
const minutesSince = (from: Date | null, now: Date): number | null =>
  from ? Math.max(0, Math.floor((now.getTime() - from.getTime()) / 60_000)) : null;

/** Por que a unidade não atende agora (para o encaixe). */
function closedDetail(day: AgendaDayPlan): string {
  if (day.holiday) return `Hoje é feriado (${day.holiday.name}): a unidade não atende.`;
  if (day.closedReason === 'sunday') return 'A unidade não atende aos domingos.';
  if (day.closedReason) return 'A unidade está fechada hoje.';
  return 'A unidade está fora do horário de atendimento agora.';
}

/** Trava consultiva da pessoa (M07c): um atendimento novo por vez para a mesma pessoa. */
async function lockPatient(tx: TenantTransactionClient, patientId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:appointment-patient:${patientId}`}))`;
}

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    @Inject(MESSAGING_PROVIDER) private readonly messaging: MessagingProvider,
  ) {}

  // ================================================================ leituras

  async list(auth: RequestAuth, query: AppointmentListQuery): Promise<AppointmentList> {
    const unit = requireUnit(auth, query.unitId, 'appointments.read', 'ver a agenda');
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const rows = await tx.appointment.findMany({
        where: {
          unitId: unit.id,
          startsAt: {
            gte: instantOf(query.from, '00:00', unit.timezone),
            lt: instantOf(addDays(query.to, 1), '00:00', unit.timezone),
          },
          ...(query.status ? { status: query.status } : {}),
        },
        include: APPOINTMENT_INCLUDE,
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      });
      return { items: await appointmentViews(tx, rows, await this.ctx(tx, now)), timezone: unit.timezone };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<AppointmentDetail> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const row = await tx.appointment.findUnique({ where: { id }, select: { unitId: true } });
      if (!row || !unitOf(auth, row.unitId) || !hasAt(auth.grants, row.unitId, 'appointments.read')) {
        throw new ProblemException('resource.not_found');
      }
      return appointmentDetail(tx, id, await this.ctx(tx, now));
    });
  }

  /**
   * A próxima dose de cada esquema da pessoa, para agendar (0.13.2): a situação vacinal no dia da unidade, sem o
   * histórico, com as vacinas ativas do catálogo de cada linha. Leitura auditada (a recepção não tem o cartão).
   */
  async nextDoses(
    auth: RequestAuth,
    client: ClientInfo,
    query: AppointmentNextDosesQuery,
  ): Promise<AppointmentNextDoses> {
    const unit = requireUnit(auth, query.unitId, 'appointments.manage', 'agendar');
    const today = todayOf(unit.timezone, this.clock.now());
    return this.db.run(async (tx) => {
      const patient = await tx.patient.findUnique({
        where: { id: query.patientId },
        select: { id: true, birthDate: true },
      });
      if (!patient) throw new ProblemException('resource.not_found');
      const status = await patientVaccinationStatus(tx, patient, today);
      const groups = [...new Set(status.items.map((i) => i.group))];
      const vaccines = groups.length
        ? await tx.vaccine.findMany({
            where: { status: 'active', cardGroup: { in: groups } },
            select: { id: true, cardGroup: true },
            orderBy: { id: 'asc' },
          })
        : [];
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'appointment.next_doses_viewed',
          entityType: 'patient',
          entityId: patient.id,
          entityLabel: null,
          changes: { results: status.items.length },
        },
        tx,
      );
      return {
        patientId: patient.id,
        evaluatedOn: status.evaluatedOn,
        unavailable: status.unavailable,
        items: status.items.map((i) => ({
          ...i,
          vaccineIds: vaccines.filter((v) => v.cardGroup === i.group).map((v) => v.id),
        })),
      };
    });
  }

  /**
   * (0.52.0) As vacinas que dá para agendar: todas as ativas do catálogo, pelo nome, com o preço vigente na unidade
   * (o da unidade vence o da rede) ou `null` sem preço. Quem agenda nem sempre lê o catálogo do estoque (Recepção);
   * o agendamento já aceita qualquer vacina ativa, e a falta de preço só pesa na venda, na chegada.
   */
  async vaccineOptions(auth: RequestAuth, query: AppointmentVaccineOptionsQuery): Promise<AppointmentVaccineOptions> {
    const unit = requireUnit(auth, query.unitId, 'appointments.manage', 'agendar');
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const vaccines = await tx.vaccine.findMany({
        where: { status: 'active' },
        select: { id: true, name: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      const prices = await currentPrices(tx, unit.id, now);
      return {
        unitId: unit.id,
        items: vaccines.map((v) => ({
          vaccineId: v.id,
          name: v.name,
          price: prices.get(priceKey('vaccine', v.id))?.price ?? null,
        })),
      };
    });
  }

  /**
   * (0.46.0, A5) As faltas da pessoa nos últimos 12 meses, em toda a rede, para a tela de agendar. Leitura auditada,
   * sem a contagem no registro. É só informação: não bloqueia o agendamento (AG5).
   */
  async attendance(
    auth: RequestAuth,
    client: ClientInfo,
    query: AppointmentAttendanceQuery,
  ): Promise<AppointmentPatientAttendance> {
    const unit = requireUnit(auth, query.unitId, 'appointments.manage', 'agendar');
    const today = todayOf(unit.timezone, this.clock.now());
    return this.db.run(async (tx) => {
      const patient = await tx.patient.findUnique({ where: { id: query.patientId }, select: { id: true } });
      if (!patient) throw new ProblemException('resource.not_found');
      const attendance = (await attendanceOf(tx, [patient.id], today, unit.timezone)).get(patient.id)!;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.attendance_viewed',
          entityType: 'patient',
          entityId: patient.id,
          entityLabel: null,
          changes: {},
        },
        tx,
      );
      return { patientId: patient.id, ...attendance };
    });
  }

  /**
   * (0.46.0, A5) A ocupação da grade e a taxa de confirmação de `from` a `to`, dia a dia. Só contagens, sem nomes.
   */
  async occupancy(auth: RequestAuth, query: AppointmentOccupancyQuery): Promise<AppointmentOccupancy> {
    const unit = requireUnit(auth, query.unitId, 'appointments.read', 'ver a agenda');
    return this.db.run(async (tx) => {
      const schedule = await loadSchedule(tx, unit.id);
      const exceptions = await exceptionsBetween(tx, unit.id, query.from, query.to);
      const days = await occupancyDays(tx, unit, query.from, query.to, schedule, exceptions);
      const capacity = days.reduce((n, d) => n + d.capacity, 0);
      const occupied = days.reduce((n, d) => n + d.occupied, 0);
      const confirmed = days.reduce((n, d) => n + d.confirmed, 0);
      return {
        unitId: unit.id,
        timezone: unit.timezone,
        from: query.from,
        to: query.to,
        configured: schedule.source === 'unit',
        capacity,
        occupied,
        confirmed,
        occupancyRate: ratePercent(occupied, capacity),
        confirmationRate: ratePercent(confirmed, occupied),
        days,
      };
    });
  }

  async availability(auth: RequestAuth, query: AppointmentAvailabilityQuery): Promise<AppointmentAvailability> {
    const unit = requireUnit(auth, query.unitId, 'appointments.read', 'ver a agenda');
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const schedule = await loadSchedule(tx, unit.id);
      const exception = (await exceptionsBetween(tx, unit.id, query.date, query.date)).get(query.date) ?? null;
      const day = daySchedule(schedule, query.date, exception, unit);
      const instants = day.times.map((time) => ({ time, startsAt: instantOf(query.date, time, unit.timezone) }));
      const counts = instants.length
        ? await tx.appointment.groupBy({
            by: ['startsAt'],
            where: {
              unitId: unit.id,
              status: { in: [...ACTIVE] },
              slotted: true,
              startsAt: { in: instants.map((i) => i.startsAt) },
            },
            _count: { _all: true },
          })
        : [];
      const booked = new Map(counts.map((c) => [c.startsAt.getTime(), c._count._all]));
      const today = todayOf(unit.timezone, now);
      let stock: AppointmentAvailability['stock'] = null;
      if (query.vaccineId) {
        stock = {
          vaccineId: query.vaccineId,
          validDoses: await validDosesOn(tx, unit.id, query.vaccineId, query.date),
        };
      }
      return {
        unitId: unit.id,
        date: query.date,
        timezone: unit.timezone,
        closedReason: day.closedReason,
        exceptionReason: exception?.reason ?? null,
        holiday: day.holiday,
        slots: instants.map(({ time, startsAt }) => {
          const n = booked.get(startsAt.getTime()) ?? 0;
          return {
            startsAt: startsAt.toISOString(),
            time,
            capacity: schedule.capacityPerSlot,
            booked: n,
            available: Math.max(0, schedule.capacityPerSlot - n),
            bookable: bookable(startsAt, query.date, today, now, schedule),
          };
        }),
        stock,
      };
    });
  }

  /** A lista de pendências da recepção (regra 9): de hoje até 7 dias, só os horários com algo a resolver. */
  /** Mês do calendário (0.31.0): quantos horários por dia (da unidade) e por situação, sem nomes. */
  async calendar(auth: RequestAuth, query: AppointmentCalendarQuery): Promise<AppointmentCalendar> {
    const unit = requireUnit(auth, query.unitId, 'appointments.read', 'ver a agenda');
    const from = instantOf(query.from, '00:00', unit.timezone);
    const to = instantOf(addDays(query.to, 1), '00:00', unit.timezone);
    const rows = await this.db.run((tx) =>
      tx.appointment.findMany({
        where: { unitId: unit.id, startsAt: { gte: from, lt: to } },
        select: { startsAt: true, status: true },
      }),
    );
    const days = new Map<string, AppointmentCalendarDay>();
    for (const r of rows) {
      const date = localDateTimeOf(r.startsAt, unit.timezone).date;
      const day = days.get(date) ?? { date, active: 0, byStatus: {} };
      const status = r.status as AppointmentStatus;
      day.byStatus[status] = (day.byStatus[status] ?? 0) + 1;
      if (ACTIVE.includes(status)) day.active += 1;
      days.set(date, day);
    }
    return {
      unitId: unit.id,
      timezone: unit.timezone,
      days: [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
    };
  }

  async followUp(auth: RequestAuth, query: AppointmentFollowUpQuery): Promise<AppointmentFollowUpList> {
    const unit = requireUnit(auth, query.unitId, 'appointments.read', 'ver a agenda');
    const now = this.clock.now();
    const today = todayOf(unit.timezone, now);
    const to = addDays(today, APPOINTMENT_FOLLOW_UP_DAYS);
    const noShowFrom = addDays(today, -APPOINTMENT_NO_SHOW_FOLLOW_UP_DAYS);
    return this.db.run(async (tx) => {
      const active =
        query.reason === 'no_show'
          ? []
          : await tx.appointment.findMany({
              where: {
                unitId: unit.id,
                status: { in: [...OPEN_FOR_CHANGE] },
                startsAt: {
                  gte: instantOf(today, '00:00', unit.timezone),
                  lt: instantOf(addDays(to, 1), '00:00', unit.timezone),
                },
              },
              include: APPOINTMENT_INCLUDE,
              orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
            });
      // (A5) As faltas dos últimos 7 dias que ainda não foram resolvidas: "Faltou: remarcar".
      const missed =
        query.reason && query.reason !== 'no_show'
          ? []
          : await tx.appointment.findMany({
              where: {
                unitId: unit.id,
                status: 'no_show',
                startsAt: {
                  gte: instantOf(noShowFrom, '00:00', unit.timezone),
                  lt: instantOf(today, '00:00', unit.timezone),
                },
              },
              include: APPOINTMENT_INCLUDE,
              orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
            });
      const resolved = await resolvedNoShows(
        tx,
        missed.map((r) => r.id),
        NO_SHOW_RESOLVING_OUTCOMES,
      );
      const rows = [
        ...missed.filter((r) =>
          noShowNeedsFollowUp({
            date: localDateTimeOf(r.startsAt, unit.timezone).date,
            today,
            resolved: resolved.has(r.id),
          }),
        ),
        ...active,
      ];
      const ctx = await this.ctx(tx, now);
      const views = await appointmentViews(tx, rows, ctx);
      const people = await peopleFacts(
        tx,
        rows.map((r) => r.patientId),
        today,
      );
      const optedOut = await optedOutOf(
        tx,
        [...people.values()].map((p) => p.contact?.person.id).filter((x): x is string => !!x),
      );
      const messages = await messageStates(
        tx,
        rows.map((r) => r.id),
        now,
      );
      const schedule = await loadSchedule(tx, unit.id);
      const exceptions = await exceptionsBetween(tx, unit.id, today, to);
      const lastContacts = new Map(
        (
          await tx.$queryRaw<{ appointmentId: string; outcome: string; channel: string; createdAt: Date }[]>`
            SELECT DISTINCT ON (appointment_id) appointment_id AS "appointmentId", outcome, channel,
                   created_at AS "createdAt"
              FROM appointment_contacts
             WHERE appointment_id = ANY(${rows.map((r) => r.id)}::uuid[])
             ORDER BY appointment_id, created_at DESC, id DESC`
        ).map((c) => [c.appointmentId, c]),
      );
      const attendance = await attendanceOf(
        tx,
        rows.map((r) => r.patientId),
        today,
        unit.timezone,
      );
      const items: AppointmentFollowUpItem[] = [];
      for (const view of views) {
        const row = rows.find((r) => r.id === view.id)!;
        const facts = people.get(row.patientId)!;
        const confirmation = messages.get(row.id)?.find((m) => m.template === 'appointment_confirmation') ?? null;
        // (M07c) Domingo, feriado ou fechamento: o horário ativo entra como "Unidade fechada ou fora do horário".
        const times = daySchedule(schedule, view.date, exceptions.get(view.date) ?? null, unit).times;
        const reasons: AppointmentFollowUpReason[] =
          view.status === 'no_show'
            ? ['no_show']
            : followUpReasons({
                status: view.status,
                date: view.date,
                today,
                rescheduleRequested: row.rescheduleRequestedAt !== null,
                confirmation: confirmation?.state ?? null,
                contactHasWhatsapp: hasWhatsapp(facts),
                optedOut: facts.contact ? optedOut.has(facts.contact.person.id) : false,
                openWithoutReservation: view.items.filter((i) => i.status === 'open' && !i.reservation).length,
                insideSchedule: times.includes(view.time),
                messaging: this.messaging.mode,
              });
        if (reasons.length === 0 || (query.reason && !reasons.includes(query.reason))) continue;
        const last = lastContacts.get(row.id);
        const lastMessage = messages.get(row.id)?.at(-1);
        items.push({
          appointment: view,
          reasons,
          contact: contactView(facts, optedOut),
          lastMessage: lastMessage ? messageView(lastMessage) : null,
          lastContact: last
            ? {
                at: last.createdAt.toISOString(),
                outcome: last.outcome as AppointmentContactOutcome,
                channel: last.channel as ConsentChannel,
              }
            : null,
          attendance: attendance.get(row.patientId)!,
        });
      }
      return { items, messaging: this.messaging.mode, from: today, to, noShowFrom };
    });
  }

  // ================================================================ agendar

  async create(auth: RequestAuth, client: ClientInfo, input: AppointmentCreateInput): Promise<AppointmentDetail> {
    const unit = requireUnit(auth, input.unitId, 'appointments.manage', 'agendar');
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const patient = await this.bookablePatient(tx, input.patientId);
      return this.book(tx, auth, client, unit, patient, input, now, {});
    });
  }

  /**
   * (0.47.0, A2) As doses seguintes do esquema de cada vacina do agendamento, com o dia e a hora propostos pela grade.
   * Leitura auditada: usa a situação vacinal da pessoa (como as próximas doses), sem a contagem no registro.
   */
  async seriesPlan(auth: RequestAuth, client: ClientInfo, id: string): Promise<AppointmentSeriesPlan> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const a = await tx.appointment.findUnique({
        where: { id },
        select: { id: true, unitId: true, patientId: true, startsAt: true, status: true },
      });
      const unit = a ? unitOf(auth, a.unitId) : undefined;
      if (!a || !unit || !hasAt(auth.grants, a.unitId, 'appointments.read')) {
        throw new ProblemException('resource.not_found');
      }
      if (!hasAt(auth.grants, a.unitId, 'appointments.manage')) throw new ProblemException('access.forbidden');
      if (!(ACTIVE as readonly string[]).includes(a.status))
        throw new ProblemException('appointment.invalid_transition');
      const schedule = await loadSchedule(tx, unit.id);
      const today = todayOf(unit.timezone, now);
      const patient = await tx.patient.findUnique({ where: { id: a.patientId }, select: { birthDate: true } });
      const birthDate = patient?.birthDate ?? null;
      const plan = await seriesPlan(tx, { unit, source: a, birthDate, schedule, today, now });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.series_plan_viewed',
          entityType: 'appointment',
          entityId: a.id,
          entityLabel: null,
          changes: {},
        },
        tx,
      );
      return {
        appointmentId: a.id,
        unitId: unit.id,
        timezone: unit.timezone,
        evaluatedOn: today,
        horizon: plan.horizon,
        unavailable: birthDate ? null : 'no_birth_date',
        items: plan.items,
      };
    });
  }

  /**
   * (0.47.0, A2) Agenda as doses seguintes do esquema de uma vez: a mesma pessoa e a mesma unidade do agendamento de
   * origem (aberto), cada horário depois dele e pelas regras do agendamento avulso. Tudo numa transação: se um falha,
   * nenhum fica, e o erro aponta `appointments.N.…`.
   */
  async createSeries(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AppointmentSeriesCreateInput,
  ): Promise<AppointmentSeriesCreated> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const source = await this.lockForChange(tx, auth, id, null, ACTIVE);
      const unit = requireUnit(auth, source.unitId, 'appointments.manage', 'agendar');
      const patient = await this.bookablePatient(tx, source.patientId);
      const items: AppointmentDetail[] = [];
      for (const [i, entry] of input.appointments.entries()) {
        try {
          if (new Date(entry.startsAt).getTime() <= source.startsAt.getTime()) {
            throw fieldError('startsAt', 'Escolha um horário depois do agendamento de origem');
          }
          items.push(await this.book(tx, auth, client, unit, patient, entry, now, { seriesOf: source.id }));
        } catch (e) {
          throw e instanceof ProblemException ? withinEntry(e, `appointments.${String(i)}`) : e;
        }
      }
      return { items };
    });
  }

  /** A pessoa a agendar: existe e está ativa. */
  private async bookablePatient(
    tx: TenantTransactionClient,
    patientId: string,
  ): Promise<{ id: string; birthDate: Date | null }> {
    const patient = await tx.patient.findUnique({
      where: { id: patientId },
      select: { id: true, status: true, birthDate: true },
    });
    if (!patient) throw new ProblemException('resource.not_found');
    if (patient.status !== 'active') throw new ProblemException('appointment.patient_unavailable');
    return { id: patient.id, birthDate: patient.birthDate };
  }

  /** Um agendamento: o horário (grade e vaga), as doses, a reserva a 7 dias, os avisos e a auditoria. */
  private async book(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unit: AccessibleUnit,
    patient: { id: string; birthDate: Date | null },
    input: Pick<AppointmentCreateInput, 'startsAt' | 'items' | 'overbookReason'>,
    now: Date,
    extra: { seriesOf?: string },
  ): Promise<AppointmentDetail> {
    const tenantId = auth.session.tenantId;
    const startsAt = new Date(input.startsAt);
    const slot = await this.checkSlot(tx, unit, startsAt, now, patient.id);
    const items = await this.prepareItems(tx, unit.id, patient.id, input.items, slot.date);
    const appointment = await tx.appointment.create({
      data: {
        tenantId,
        unitId: unit.id,
        patientId: patient.id,
        startsAt,
        createdBy: auth.user.id,
        createdAt: now,
        updatedAt: now,
      },
    });
    await this.writeItems(tx, tenantId, appointment.id, items);
    const reservedNow = withinReservationWindow(slot.date, slot.today);
    const without = reservedNow
      ? await reserveOpenItems(tx, {
          tenantId,
          appointmentId: appointment.id,
          unitId: unit.id,
          date: slot.date,
          recordedBy: auth.user.id,
        })
      : 0;
    const warnings = await this.warnings(tx, patient, items, slot.date, slot.today, null);
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: unit.id,
        unitName: unit.name,
        action: 'appointment.created',
        entityType: 'appointment',
        entityId: appointment.id,
        changes: {
          date: slot.date,
          time: slot.time,
          items: items.length,
          toSell: items.filter((i) => !i.entitlementId).length,
          kind: 'scheduled',
          reserved: reservedNow ? items.length - without : 0,
          beforeDueDate: warnings.filter((w) => w.kind === 'before_due_date').length,
          ...(extra.seriesOf ? { seriesOf: extra.seriesOf } : {}),
        },
      },
      tx,
    );
    return appointmentDetail(tx, appointment.id, await this.ctx(tx, now), warnings);
  }

  /** Remarcar (regra 3 da Fase A): o horário vira "remarcado" e outro nasce ligado a ele, com as mesmas doses. */
  async reschedule(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AppointmentRescheduleInput,
  ): Promise<AppointmentDetail> {
    const now = this.clock.now();
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const old = await this.lockForChange(tx, auth, id, input.version);
      const unit = unitOf(auth, old.unitId)!;
      const startsAt = new Date(input.startsAt);
      if (startsAt.getTime() === old.startsAt.getTime()) {
        throw fieldError('startsAt', 'Escolha um horário diferente do atual');
      }
      const slot = await this.checkSlot(tx, unit, startsAt, now, old.patientId, old.id);
      const oldItems = await tx.appointmentItem.findMany({
        where: { appointmentId: old.id, status: 'open' },
        orderBy: { position: 'asc' },
      });
      await releaseOpenItems(tx, old.id, 'rescheduled', auth.user.id, now);
      await tx.appointment.update({
        where: { id: old.id },
        data: {
          status: 'rescheduled',
          cancelledAt: now,
          cancelledBy: auth.user.id,
          cancelReason: 'rescheduled',
          updatedAt: now,
          version: { increment: 1 },
        },
      });
      await cancelQueuedMessages(tx, { tenantId, appointmentId: old.id, code: 'rescheduled', now });
      const created = await tx.appointment.create({
        data: {
          tenantId,
          unitId: old.unitId,
          patientId: old.patientId,
          startsAt,
          rescheduledFromId: old.id,
          createdBy: auth.user.id,
          createdAt: now,
          updatedAt: now,
        },
      });
      const items = oldItems.map((i) => ({ vaccineId: i.vaccineId, entitlementId: i.entitlementId }));
      // M09 (Q2): a dose de pacote não é remarcada para depois do prazo de uso.
      const uses = await doseUseAt(
        tx,
        items.flatMap((i) => (i.entitlementId ? [i.entitlementId] : [])),
        old.unitId,
      );
      for (const [i, item] of items.entries()) {
        const until = item.entitlementId ? (uses.get(item.entitlementId)?.usableUntil ?? null) : null;
        if (pastUsableUntil(until, slot.date)) throw expiredOn(`items.${String(i)}`, until!);
      }
      await this.writeItems(tx, tenantId, created.id, items);
      if (withinReservationWindow(slot.date, slot.today)) {
        await reserveOpenItems(tx, {
          tenantId,
          appointmentId: created.id,
          unitId: unit.id,
          date: slot.date,
          recordedBy: auth.user.id,
        });
      }
      await this.notify(tx, tenantId, created, 'appointment_rescheduled', unit.timezone, now, auth.user.id);
      const patient = await tx.patient.findUniqueOrThrow({
        where: { id: old.patientId },
        select: { id: true, birthDate: true },
      });
      const warnings = await this.warnings(tx, patient, items, slot.date, slot.today, null);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.rescheduled',
          entityType: 'appointment',
          entityId: created.id,
          changes: { fromId: old.id, date: slot.date, time: slot.time },
        },
        tx,
      );
      return appointmentDetail(tx, created.id, await this.ctx(tx, now), warnings);
    });
  }

  async cancel(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AppointmentCancelInput,
  ): Promise<AppointmentDetail> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const a = await this.lockForChange(tx, auth, id, input.version);
      await this.cancelLocked(tx, auth, client, a, input.reason, now);
      return appointmentDetail(tx, a.id, await this.ctx(tx, now));
    });
  }

  async checkIn(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AppointmentVersionInput,
  ): Promise<AppointmentDetail> {
    const now = this.clock.now();
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const a = await this.lockForChange(tx, auth, id, input.version);
      const unit = unitOf(auth, a.unitId)!;
      const date = localDateTimeOf(a.startsAt, unit.timezone).date;
      if (date !== todayOf(unit.timezone, now)) {
        throw new ProblemException('appointment.invalid_transition', {
          detail: 'A chegada é registrada no dia do horário.',
        });
      }
      await tx.appointment.update({
        where: { id: a.id },
        data: { status: 'arrived', arrivedAt: now, arrivedBy: auth.user.id, updatedAt: now, version: { increment: 1 } },
      });
      await cancelQueuedMessages(tx, { tenantId, appointmentId: a.id, code: 'arrived', now });
      // Na chegada, a dose ainda sem reserva é separada agora, se houver estoque.
      const without = await reserveOpenItems(tx, {
        tenantId,
        appointmentId: a.id,
        unitId: a.unitId,
        date,
        recordedBy: auth.user.id,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.checked_in',
          entityType: 'appointment',
          entityId: a.id,
          changes: { withoutReservation: without },
        },
        tx,
      );
      return appointmentDetail(tx, a.id, await this.ctx(tx, now));
    });
  }

  async noShow(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AppointmentVersionInput,
  ): Promise<AppointmentDetail> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const a = await this.lockForChange(tx, auth, id, input.version);
      if (a.startsAt.getTime() > now.getTime()) {
        throw new ProblemException('appointment.invalid_transition', {
          detail: 'A falta só é registrada depois do horário.',
        });
      }
      const released = await releaseOpenItems(tx, a.id, 'no_show', auth.user.id, now);
      await tx.appointment.update({
        where: { id: a.id },
        data: { status: 'no_show', noShowAt: now, noShowBy: auth.user.id, updatedAt: now, version: { increment: 1 } },
      });
      await cancelQueuedMessages(tx, { tenantId: auth.session.tenantId, appointmentId: a.id, code: 'no_show', now });
      const unit = unitOf(auth, a.unitId)!;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.no_show',
          entityType: 'appointment',
          entityId: a.id,
          changes: { releasedDoses: released, byJob: false },
        },
        tx,
      );
      return appointmentDetail(tx, a.id, await this.ctx(tx, now));
    });
  }

  // ================================================================ encaixe e fila (M07c, ADR-0044)

  /**
   * Encaixe ou demanda espontânea: a pessoa está na unidade, então o atendimento nasce com a chegada registrada e
   * entra na fila. `slot`: o horário livre mais próximo de agora, hoje (o horário em andamento conta); `extra`: fora
   * da grade, com o motivo e quem autoriza (`appointments.fit_in_extra`); `walk_in`: direto na fila, sem horário.
   * Com a unidade fechada agora (domingo, feriado, fechamento ou fora do horário), nenhum dos três.
   */
  async fitIn(auth: RequestAuth, client: ClientInfo, input: AppointmentFitInInput): Promise<AppointmentDetail> {
    const unit = requireUnit(auth, input.unitId, 'appointments.manage', 'encaixar');
    if (input.mode === 'extra' && !hasAt(auth.grants, unit.id, 'appointments.fit_in_extra')) {
      throw new ProblemException('access.forbidden', {
        detail: 'O encaixe extraordinário precisa de quem pode autorizá-lo (Gerente ou Administrador).',
      });
    }
    const now = this.clock.now();
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const patient = await this.bookablePatient(tx, input.patientId);
      const schedule = await loadSchedule(tx, unit.id);
      const today = todayOf(unit.timezone, now);
      const exception = (await exceptionsBetween(tx, unit.id, today, today)).get(today) ?? null;
      const day = daySchedule(schedule, today, exception, unit);
      const starts = day.times.map((time) => ({ time, startsAt: instantOf(today, time, unit.timezone) }));
      if (!openNowOf(starts, schedule.slotMinutes, now)) {
        throw new ProblemException('appointment.unit_closed', { detail: closedDetail(day) });
      }
      await lockPatient(tx, patient.id);
      const already = await tx.appointment.count({
        where: {
          patientId: patient.id,
          unitId: unit.id,
          status: { in: [...ACTIVE] },
          startsAt: {
            gte: instantOf(today, '00:00', unit.timezone),
            lt: instantOf(addDays(today, 1), '00:00', unit.timezone),
          },
        },
      });
      if (already > 0) {
        throw new ProblemException('appointment.patient_conflict', {
          detail:
            'A pessoa já está na agenda de hoje desta unidade: registre a chegada no horário marcado ou siga com ela na fila.',
        });
      }
      let startsAt = now;
      let time = localDateTimeOf(now, unit.timezone).time;
      if (input.mode === 'slot') {
        const slotMs = schedule.slotMinutes * 60_000;
        let found: { time: string; startsAt: Date } | null = null;
        for (const candidate of starts) {
          if (candidate.startsAt.getTime() + slotMs <= now.getTime()) continue;
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:appointment-slot:${unit.id}:${candidate.startsAt.toISOString()}`}))`;
          const booked = await tx.appointment.count({
            where: { unitId: unit.id, startsAt: candidate.startsAt, slotted: true, status: { in: [...ACTIVE] } },
          });
          if (booked < schedule.capacityPerSlot) {
            found = candidate;
            break;
          }
        }
        if (!found) throw new ProblemException('appointment.no_free_slot_today');
        startsAt = found.startsAt;
        time = found.time;
      }
      const items = await this.prepareItems(tx, unit.id, patient.id, input.items, today);
      const extra = input.mode === 'extra';
      const appointment = await tx.appointment.create({
        data: {
          tenantId,
          unitId: unit.id,
          patientId: patient.id,
          startsAt,
          status: 'arrived',
          kind: input.mode === 'walk_in' ? 'walk_in' : 'fit_in',
          slotted: input.mode === 'slot',
          overbookReason: extra ? input.reason! : null,
          authorizedBy: extra ? auth.user.id : null,
          arrivedAt: now,
          arrivedBy: auth.user.id,
          createdBy: auth.user.id,
          createdAt: now,
          updatedAt: now,
        },
      });
      await this.writeItems(tx, tenantId, appointment.id, items);
      const without = await reserveOpenItems(tx, {
        tenantId,
        appointmentId: appointment.id,
        unitId: unit.id,
        date: today,
        recordedBy: auth.user.id,
      });
      const warnings = await this.warnings(tx, patient, items, today, today, extra ? input.reason! : null);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.created',
          entityType: 'appointment',
          entityId: appointment.id,
          changes: {
            date: today,
            time,
            items: items.length,
            toSell: items.filter((i) => !i.entitlementId).length,
            kind: input.mode === 'walk_in' ? 'walk_in' : 'fit_in',
            mode: input.mode,
            authorized: extra,
            reserved: items.length - without,
            beforeDueDate: warnings.filter((w) => w.kind === 'before_due_date').length,
          },
        },
        tx,
      );
      return appointmentDetail(tx, appointment.id, await this.ctx(tx, now), warnings);
    });
  }

  /** Inicia o atendimento de quem aguarda: quem inicia fica como o profissional do atendimento. */
  async startService(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AppointmentVersionInput,
  ): Promise<AppointmentDetail> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const a = await this.lockForChange(tx, auth, id, input.version, ['arrived'], 'appointments.attend');
      const unit = unitOf(auth, a.unitId)!;
      await tx.appointment.update({
        where: { id: a.id },
        data: {
          status: 'in_service',
          serviceStartedAt: now,
          serviceStartedBy: auth.user.id,
          updatedAt: now,
          version: { increment: 1 },
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.service_started',
          entityType: 'appointment',
          entityId: a.id,
          changes: { waitMinutes: minutesSince(a.arrivedAt, now) },
        },
        tx,
      );
      return appointmentDetail(tx, a.id, await this.ctx(tx, now));
    });
  }

  /**
   * Conclui o atendimento (de quem aguarda ou está em atendimento). A dose ainda em aberto volta a pendente (não foi
   * aplicada), como no fim do dia; a aplicação da última dose (M08) continua concluindo sozinha.
   */
  async complete(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AppointmentVersionInput,
  ): Promise<AppointmentDetail> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const a = await this.lockForChange(tx, auth, id, input.version, IN_QUEUE, 'appointments.attend');
      const unit = unitOf(auth, a.unitId)!;
      const released = await releaseOpenItems(tx, a.id, 'not_applied', auth.user.id, now);
      await tx.appointment.update({
        where: { id: a.id },
        data: { status: 'completed', completedAt: now, updatedAt: now, version: { increment: 1 } },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.completed',
          entityType: 'appointment',
          entityId: a.id,
          changes: { releasedDoses: released, serviceMinutes: minutesSince(a.serviceStartedAt, now) },
        },
        tx,
      );
      return appointmentDetail(tx, a.id, await this.ctx(tx, now));
    });
  }

  /** A pessoa foi embora antes do atendimento (desistência): sai da fila e a dose em aberto volta a pendente. */
  async leave(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AppointmentVersionInput,
  ): Promise<AppointmentDetail> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const a = await this.lockForChange(tx, auth, id, input.version, ['arrived'], 'appointments.attend');
      const unit = unitOf(auth, a.unitId)!;
      const released = await releaseOpenItems(tx, a.id, 'not_applied', auth.user.id, now);
      await tx.appointment.update({
        where: { id: a.id },
        data: { status: 'left', leftAt: now, leftBy: auth.user.id, updatedAt: now, version: { increment: 1 } },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.left',
          entityType: 'appointment',
          entityId: a.id,
          changes: { releasedDoses: released, waitMinutes: minutesSince(a.arrivedAt, now) },
        },
        tx,
      );
      return appointmentDetail(tx, a.id, await this.ctx(tx, now));
    });
  }

  /** O contato da recepção pela lista de pendências (sem texto livre). */
  async registerContact(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AppointmentContactInput,
  ): Promise<AppointmentContact> {
    const now = this.clock.now();
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      // (A5) Também sobre a falta, para a lista "Faltou: remarcar": sem "Confirmou", e "Cancelou" não muda o horário.
      const a = await this.lockForChange(tx, auth, id, null, [...OPEN_FOR_CHANGE, 'no_show']);
      const missed = a.status === 'no_show';
      if (missed && !(NO_SHOW_CONTACT_OUTCOMES as readonly string[]).includes(input.outcome)) {
        throw new ProblemException('appointment.invalid_transition');
      }
      const unit = unitOf(auth, a.unitId)!;
      const facts = (await peopleFacts(tx, [a.patientId], todayOf(unit.timezone, now))).get(a.patientId)!;
      const contacted = facts.contact?.person.id ?? a.patientId;
      const row = await tx.appointmentContact.create({
        data: {
          tenantId,
          appointmentId: a.id,
          unitId: a.unitId,
          patientId: a.patientId,
          contactedPersonId: contacted,
          channel: input.channel,
          outcome: input.outcome,
          createdBy: auth.user.id,
          createdAt: now,
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.contact_registered',
          entityType: 'appointment',
          entityId: a.id,
          changes: { channel: input.channel, outcome: input.outcome },
        },
        tx,
      );
      if (input.outcome === 'confirmed') {
        await tx.appointment.update({
          where: { id: a.id },
          data: {
            ...(a.status === 'scheduled'
              ? { status: 'confirmed', confirmedAt: now, confirmedVia: CONFIRMED_VIA[input.channel] }
              : {}),
            rescheduleRequestedAt: null,
            updatedAt: now,
            version: { increment: 1 },
          },
        });
        await cancelQueuedMessages(tx, {
          tenantId,
          appointmentId: a.id,
          code: 'already_confirmed',
          now,
          templates: ['appointment_confirmation'],
        });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: unit.id,
            unitName: unit.name,
            action: 'appointment.confirmed',
            entityType: 'appointment',
            entityId: a.id,
            changes: { via: CONFIRMED_VIA[input.channel] },
          },
          tx,
        );
      } else if (input.outcome === 'cancelled' && !missed) {
        await this.cancelLocked(tx, auth, client, a, 'patient_request', now);
      } else if (input.outcome === 'opted_out') {
        const active = await tx.serviceMessageOptOut.findFirst({
          where: { personId: contacted, channel: 'whatsapp', endedAt: null },
          select: { id: true },
        });
        if (!active) {
          await tx.serviceMessageOptOut.create({
            data: { tenantId, personId: contacted, origin: 'reception', createdBy: auth.user.id, createdAt: now },
          });
          await this.audit.record(
            {
              ...actorOf(auth, client),
              unitId: unit.id,
              unitName: unit.name,
              action: 'appointment.service_messages_opted_out',
              entityType: 'patient',
              entityId: contacted,
              changes: { origin: 'reception', channel: 'whatsapp' },
            },
            tx,
          );
        }
      }
      return (await contactViews(tx, [row]))[0]!;
    });
  }

  // ================================================================ apoio

  private async ctx(tx: TenantTransactionClient, now: Date): Promise<ViewContext> {
    return { now, zones: await unitZones(tx) };
  }

  /** Trava o horário para mudar (situação agendado ou confirmado; versão, quando informada). */
  private async lockForChange(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    version: number | null,
    allowed: readonly AppointmentStatus[] = OPEN_FOR_CHANGE,
    permission: 'appointments.manage' | 'appointments.attend' = 'appointments.manage',
  ): Promise<AppointmentLock> {
    const [a] = await tx.$queryRaw<AppointmentLock[]>`
      SELECT id, unit_id AS "unitId", patient_id AS "patientId", starts_at AS "startsAt", status, version,
             arrived_at AS "arrivedAt", service_started_at AS "serviceStartedAt"
        FROM appointments WHERE id = ${id}::uuid FOR UPDATE`;
    if (!a || !unitOf(auth, a.unitId) || !hasAt(auth.grants, a.unitId, 'appointments.read')) {
      throw new ProblemException('resource.not_found');
    }
    if (!hasAt(auth.grants, a.unitId, permission)) throw new ProblemException('access.forbidden');
    if (!(allowed as readonly string[]).includes(a.status)) {
      throw new ProblemException('appointment.invalid_transition');
    }
    if (version !== null && a.version !== version) {
      throw new ProblemException('resource.version_conflict', {
        errors: [{ path: 'version', message: 'Este agendamento foi alterado por outra pessoa. Atualize a página.' }],
      });
    }
    return a;
  }

  private async cancelLocked(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    a: AppointmentLock,
    reason: 'patient_request' | 'unit_request' | 'other',
    now: Date,
  ): Promise<void> {
    const tenantId = auth.session.tenantId;
    const unit = unitOf(auth, a.unitId)!;
    const released = await releaseOpenItems(tx, a.id, 'cancelled', auth.user.id, now);
    await tx.appointment.update({
      where: { id: a.id },
      data: {
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: auth.user.id,
        cancelReason: reason,
        updatedAt: now,
        version: { increment: 1 },
      },
    });
    await cancelQueuedMessages(tx, { tenantId, appointmentId: a.id, code: 'appointment_cancelled', now });
    await this.notify(tx, tenantId, a, 'appointment_cancelled', unit.timezone, now, auth.user.id);
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: unit.id,
        unitName: unit.name,
        action: 'appointment.cancelled',
        entityType: 'appointment',
        entityId: a.id,
        changes: { reason, releasedDoses: released },
      },
      tx,
    );
  }

  /** Aviso de remarcação ou cancelamento pelo WhatsApp (para quem atende pela pessoa). */
  private async notify(
    tx: TenantTransactionClient,
    tenantId: string,
    a: { id: string; unitId: string; patientId: string; startsAt: Date },
    template: 'appointment_rescheduled' | 'appointment_cancelled',
    timezone: string,
    now: Date,
    by: string,
  ): Promise<void> {
    const facts = (await peopleFacts(tx, [a.patientId], todayOf(timezone, now))).get(a.patientId);
    await enqueueMessage(tx, {
      tenantId,
      appointment: a,
      template,
      recipientPersonId: facts?.contact?.person.id ?? a.patientId,
      timezone,
      now,
      createdBy: by,
    });
  }

  /**
   * O horário vale (regra 2, revista no M07c): na grade do dia (própria ou o padrão da rede) e na exceção da data,
   * fora do domingo e do feriado, no futuro e dentro da antecedência; e com vaga. Desde o ADR-0044 não se agenda acima
   * das vagas: a exceção é o encaixe extraordinário, fora da grade (`fitIn`). Trava o horário (as vagas são contadas sob
   * a trava) e confere que a pessoa não tem outro horário ativo no mesmo instante.
   */
  private async checkSlot(
    tx: TenantTransactionClient,
    unit: AccessibleUnit,
    startsAt: Date,
    now: Date,
    patientId: string,
    ignoreId?: string,
  ): Promise<{ date: string; time: string; today: string }> {
    const schedule = await loadSchedule(tx, unit.id);
    const { date, time } = localDateTimeOf(startsAt, unit.timezone);
    const exception = (await exceptionsBetween(tx, unit.id, date, date)).get(date) ?? null;
    const today = todayOf(unit.timezone, now);
    if (
      startsAt.getTime() % 60_000 !== 0 ||
      !daySchedule(schedule, date, exception, unit).times.includes(time) ||
      !bookable(startsAt, date, today, now, schedule)
    ) {
      throw new ProblemException('appointment.slot_unavailable');
    }
    await lockPatient(tx, patientId);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:appointment-slot:${unit.id}:${startsAt.toISOString()}`}))`;
    const booked = await tx.appointment.count({
      where: {
        unitId: unit.id,
        startsAt,
        slotted: true,
        status: { in: [...ACTIVE] },
        ...(ignoreId ? { id: { not: ignoreId } } : {}),
      },
    });
    if (booked >= schedule.capacityPerSlot) throw new ProblemException('appointment.slot_full');
    const same = await tx.appointment.count({
      where: { patientId, startsAt, status: { in: [...ACTIVE] }, ...(ignoreId ? { id: { not: ignoreId } } : {}) },
    });
    if (same > 0) throw new ProblemException('appointment.patient_conflict');
    return { date, time, today };
  }

  /**
   * As doses: o direito da pessoa, pendente (trava), vendido na unidade ou (M09, Q1) dose de pacote que autoriza esta
   * unidade do mesmo CNPJ da venda, com a data dentro do prazo de uso (Q2); ou a vacina ativa a vender na chegada.
   */
  private async prepareItems(
    tx: TenantTransactionClient,
    unitId: string,
    patientId: string,
    items: AppointmentCreateInput['items'],
    date: string,
  ): Promise<{ vaccineId: string; entitlementId: string | null }[]> {
    const out: { vaccineId: string; entitlementId: string | null }[] = [];
    for (const [i, item] of items.entries()) {
      if (item.entitlementId) {
        const [e] = await tx.$queryRaw<
          { id: string; vaccineId: string; status: string; soldUnitId: string; beneficiaryPersonId: string | null }[]
        >`SELECT id, vaccine_id AS "vaccineId", status, sold_unit_id AS "soldUnitId",
                 beneficiary_person_id AS "beneficiaryPersonId"
            FROM dose_entitlements WHERE id = ${item.entitlementId}::uuid FOR UPDATE`;
        const use = e ? (await doseUseAt(tx, [e.id], unitId)).get(e.id) : undefined;
        if (!e || !use || e.beneficiaryPersonId !== patientId || e.status !== 'pending' || !use.allowedHere) {
          const otherUnit = !!e && !!use && !use.allowedHere;
          const code = !otherUnit
            ? 'appointment.entitlement_unavailable'
            : use.isPackage
              ? 'package.unit_not_allowed'
              : 'dose.other_entity';
          throw new ProblemException(code, {
            errors: [{ path: `items.${String(i)}.entitlementId`, message: 'Esta dose não pode ser agendada' }],
          });
        }
        if (pastUsableUntil(use.usableUntil, date)) {
          throw expiredOn(`items.${String(i)}.entitlementId`, use.usableUntil!);
        }
        out.push({ vaccineId: e.vaccineId, entitlementId: e.id });
      } else {
        const v = await tx.vaccine.findUnique({ where: { id: item.vaccineId! }, select: { id: true, status: true } });
        if (!v || v.status !== 'active') {
          throw fieldError(`items.${String(i)}.vaccineId`, 'Selecione uma vacina ativa do catálogo');
        }
        out.push({ vaccineId: v.id, entitlementId: null });
      }
    }
    return out;
  }

  /** Grava as doses e passa os direitos a agendados (regra 5). */
  private async writeItems(
    tx: TenantTransactionClient,
    tenantId: string,
    appointmentId: string,
    items: readonly { vaccineId: string; entitlementId: string | null }[],
  ): Promise<void> {
    for (const [i, item] of items.entries()) {
      await tx.appointmentItem.create({
        data: {
          tenantId,
          appointmentId,
          position: i + 1,
          vaccineId: item.vaccineId,
          entitlementId: item.entitlementId,
        },
      });
      if (item.entitlementId) await setEntitlement(tx, item.entitlementId, 'scheduled');
    }
  }

  /** Avisos que não bloqueiam (regra 4): antes do intervalo mínimo pela situação vacinal, e o encaixe. */
  private async warnings(
    tx: TenantTransactionClient,
    patient: { id?: string; birthDate: Date | null },
    items: readonly { vaccineId: string }[],
    date: string,
    today: string,
    overbookReason: AppointmentOverbookReason | null,
  ): Promise<AppointmentWarning[]> {
    const out: AppointmentWarning[] = [];
    if (overbookReason) out.push({ kind: 'overbooked', vaccineId: null, dueFrom: null });
    if (!patient.id) return out;
    const vaccines = new Map(
      (
        await tx.vaccine.findMany({
          where: { id: { in: [...new Set(items.map((i) => i.vaccineId))] } },
          select: { id: true, cardGroup: true, alsoCovers: true },
        })
      ).map((v) => [v.id, v]),
    );
    const status = await patientVaccinationStatus(tx, { id: patient.id, birthDate: patient.birthDate }, today);
    for (const vaccineId of new Set(items.map((i) => i.vaccineId))) {
      const group = vaccines.get(vaccineId)?.cardGroup;
      const line = group ? status.items.find((l) => l.group === group) : undefined;
      if (line && date < line.dueFrom) out.push({ kind: 'before_due_date', vaccineId, dueFrom: line.dueFrom });
    }
    return out;
  }
}
