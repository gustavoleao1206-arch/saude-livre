import { Injectable } from '@nestjs/common';
import {
  addDays,
  AGENDA_SLOT_DETAIL_MAX_DAYS,
  type Agenda,
  type AgendaDay,
  type AgendaEntry,
  type AgendaQuerySchema,
  type AgendaUnit,
  type AppointmentKind,
  type AppointmentNextAvailable,
  type AppointmentNextAvailableQuerySchema,
  type AppointmentOverbookReason,
  type AppointmentQueue,
  type AppointmentQueueQuery,
  type AppointmentSlot,
  type AppointmentStatus,
  APPOINTMENT_OCCUPYING_STATUSES,
  buildQueue,
  daysFrom,
  hasMunicipalHolidays,
  instantOf,
  localDateTimeOf,
  NEXT_AVAILABLE_SAME_DAY,
  NEXT_AVAILABLE_SEARCH_DAYS,
  type SuggestedSlot,
} from '@sl/contracts';
import type { z } from 'zod';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { requireUnit } from '../stock/stock-reads.service.js';
import { userNames } from '../stock/stock-views.js';
import { ACTIVE, bookable, daySchedule } from './appointment-rules.js';
import { todayOf } from './appointment-views.js';
import { peopleFacts } from './people.js';
import { exceptionsBetween, type LoadedException, type LoadedSchedule, loadSchedule } from './schedule.service.js';

export type AgendaInput = z.output<typeof AgendaQuerySchema>;
export type NextAvailableInput = z.output<typeof AppointmentNextAvailableQuerySchema>;

const OCCUPYING: readonly string[] = APPOINTMENT_OCCUPYING_STATUSES;
const ACTIVE_CODES: readonly string[] = ACTIVE;

/** O dia aberto de uma unidade: os instantes de cada horário. */
interface PlannedDay {
  readonly date: string;
  readonly plan: ReturnType<typeof daySchedule>;
  readonly exceptionReason: string | null;
  readonly starts: { time: string; startsAt: Date }[];
}

/** A grade e as exceções de uma unidade no período, dia a dia. */
async function plannedDays(
  tx: TenantTransactionClient,
  unit: AccessibleUnit,
  from: string,
  to: string,
): Promise<{ schedule: LoadedSchedule; days: PlannedDay[] }> {
  const schedule = await loadSchedule(tx, unit.id);
  const exceptions: ReadonlyMap<string, LoadedException> = await exceptionsBetween(tx, unit.id, from, to);
  const days: PlannedDay[] = [];
  for (let i = 0; i <= daysFrom(from, to); i += 1) {
    const date = addDays(from, i);
    const exception = exceptions.get(date) ?? null;
    const plan = daySchedule(schedule, date, exception, unit);
    days.push({
      date,
      plan,
      exceptionReason: exception?.reason ?? null,
      starts: plan.times.map((time) => ({ time, startsAt: instantOf(date, time, unit.timezone) })),
    });
  }
  return { schedule, days };
}

/** Vagas ativas que ocupam horário, por instante, de uma unidade entre dois instantes. */
async function activeBySlot(
  tx: TenantTransactionClient,
  unitId: string,
  from: Date,
  to: Date,
): Promise<Map<number, number>> {
  const rows = await tx.appointment.groupBy({
    by: ['startsAt'],
    where: { unitId, slotted: true, status: { in: [...ACTIVE_CODES] }, startsAt: { gte: from, lt: to } },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.startsAt.getTime(), r._count._all]));
}

/** A unidade está aberta agora? Entre o início do primeiro horário de hoje e o fim do último. */
export function openNowOf(starts: readonly { startsAt: Date }[], slotMinutes: number, now: Date): boolean {
  if (starts.length === 0) return false;
  const first = starts[0]!.startsAt.getTime();
  const end = starts[starts.length - 1]!.startsAt.getTime() + slotMinutes * 60_000;
  return first <= now.getTime() && now.getTime() < end;
}

const AGENDA_SELECT = {
  id: true,
  unitId: true,
  patientId: true,
  startsAt: true,
  status: true,
  kind: true,
  slotted: true,
  arrivedAt: true,
  serviceStartedAt: true,
  serviceStartedBy: true,
  completedAt: true,
  leftAt: true,
  overbookReason: true,
  version: true,
  items: { where: { status: { not: 'released' } }, orderBy: { position: 'asc' }, select: { vaccineId: true } },
} as const;

/**
 * M07c — a agenda automática (ADR-0044): os dias de cada unidade pela grade (a própria ou o padrão da rede), com
 * domingo e feriados fechados; os atendimentos do período; a fila de hoje; e o próximo horário livre. Só leituras:
 * a escrita (encaixe e a fila) fica no `AppointmentsService`, com as travas do agendamento.
 */
@Injectable()
export class AgendaService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  async agenda(auth: RequestAuth, query: AgendaInput): Promise<Agenda> {
    const units = this.readableUnits(auth, query.unitId);
    const now = this.clock.now();
    const withSlots = daysFrom(query.from, query.to) + 1 <= AGENDA_SLOT_DETAIL_MAX_DAYS;
    return this.db.run(async (tx) => {
      const outUnits: AgendaUnit[] = [];
      const outDays: AgendaDay[] = [];
      const entries: AgendaEntry[] = [];
      for (const unit of units) {
        const { schedule, days } = await plannedDays(tx, unit, query.from, query.to);
        outUnits.push({
          id: unit.id,
          name: unit.name,
          code: unit.code,
          city: unit.city,
          uf: unit.uf,
          timezone: unit.timezone,
          scheduleSource: schedule.source,
          slotMinutes: schedule.slotMinutes,
          capacityPerSlot: schedule.capacityPerSlot,
          municipalHolidays: hasMunicipalHolidays(unit),
        });
        const from = instantOf(query.from, '00:00', unit.timezone);
        const to = instantOf(addDays(query.to, 1), '00:00', unit.timezone);
        const rows = await tx.appointment.findMany({
          where: { unitId: unit.id, startsAt: { gte: from, lt: to }, status: { not: 'rescheduled' } },
          select: AGENDA_SELECT,
          orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        });
        const today = todayOf(unit.timezone, now);
        const active = new Map<number, number>();
        const occupiedByDate = new Map<string, number>();
        const times = new Map(days.map((d) => [d.date, new Set(d.plan.times)]));
        for (const r of rows) {
          if (!r.slotted) continue;
          const local = localDateTimeOf(r.startsAt, unit.timezone);
          // Na vaga do dia conta só o horário que está na grade do dia (o de um dia que fechou vira pendência).
          if (!times.get(local.date)?.has(local.time)) continue;
          if (ACTIVE_CODES.includes(r.status))
            active.set(r.startsAt.getTime(), (active.get(r.startsAt.getTime()) ?? 0) + 1);
          if (OCCUPYING.includes(r.status)) occupiedByDate.set(local.date, (occupiedByDate.get(local.date) ?? 0) + 1);
        }
        for (const d of days) {
          const slots: AppointmentSlot[] = d.starts.map(({ time, startsAt }) => {
            const booked = active.get(startsAt.getTime()) ?? 0;
            return {
              startsAt: startsAt.toISOString(),
              time,
              capacity: schedule.capacityPerSlot,
              booked,
              available: Math.max(0, schedule.capacityPerSlot - booked),
              bookable: bookable(startsAt, d.date, today, now, schedule),
            };
          });
          outDays.push({
            unitId: unit.id,
            date: d.date,
            closedReason: d.plan.closedReason,
            holiday: d.plan.holiday,
            exceptionReason: d.exceptionReason,
            capacity: d.plan.times.length * schedule.capacityPerSlot,
            occupied: occupiedByDate.get(d.date) ?? 0,
            available: slots.reduce((n, s) => n + (s.bookable ? s.available : 0), 0),
            slots: withSlots ? slots : null,
          });
        }
        entries.push(...(await this.entriesOf(tx, unit, rows, now)));
      }
      entries.sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
      return {
        from: query.from,
        to: query.to,
        generatedAt: now.toISOString(),
        units: outUnits,
        days: outDays,
        entries,
      };
    });
  }

  async queue(auth: RequestAuth, query: AppointmentQueueQuery): Promise<AppointmentQueue> {
    const unit = requireUnit(auth, query.unitId, 'appointments.read', 'ver a agenda');
    const now = this.clock.now();
    const date = todayOf(unit.timezone, now);
    return this.db.run(async (tx) => {
      const schedule = await loadSchedule(tx, unit.id);
      const rows = await tx.appointment.findMany({
        where: {
          unitId: unit.id,
          startsAt: {
            gte: instantOf(date, '00:00', unit.timezone),
            lt: instantOf(addDays(date, 1), '00:00', unit.timezone),
          },
          status: { in: ['scheduled', 'confirmed', 'arrived', 'in_service', 'completed', 'left'] },
        },
        select: AGENDA_SELECT,
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      });
      const entries = await this.entriesOf(tx, unit, rows, now);
      return {
        unitId: unit.id,
        date,
        timezone: unit.timezone,
        generatedAt: now.toISOString(),
        ...buildQueue(entries, { now, capacity: schedule.capacityPerSlot }),
      };
    });
  }

  async nextAvailable(auth: RequestAuth, query: NextAvailableInput): Promise<AppointmentNextAvailable> {
    const unit = requireUnit(auth, query.unitId, 'appointments.read', 'ver a agenda');
    const now = this.clock.now();
    const after = query.after && new Date(query.after).getTime() > now.getTime() ? new Date(query.after) : now;
    const others = auth.units
      .filter((u) => u.id !== unit.id && hasAt(auth.grants, u.id, 'appointments.manage'))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return this.db.run(async (tx) => {
      const here = await this.freeSlots(tx, unit, after, now, NEXT_AVAILABLE_SAME_DAY + 1, true);
      const first = here.slots[0] ?? null;
      const sameDay = first
        ? here.slots.filter((s) => s.date === first.date).slice(1, 1 + NEXT_AVAILABLE_SAME_DAY)
        : [];
      const nextDay = here.slots.find((s) => first && s.date > first.date) ?? null;
      const otherUnits: SuggestedSlot[] = [];
      for (const other of others) {
        const found = (await this.freeSlots(tx, other, after, now, 1, false)).slots[0];
        if (found) otherUnits.push(found);
      }
      return {
        unitId: unit.id,
        searchedUntil: here.until,
        first,
        sameDay,
        nextDay,
        otherUnits,
        openNow: here.openNow,
      };
    });
  }

  // ---------------------------------------------------------------- apoio

  /** As unidades da agenda: a pedida (com `appointments.read`) ou todas em que a pessoa vê a agenda. */
  private readableUnits(auth: RequestAuth, unitId: string | undefined): AccessibleUnit[] {
    if (unitId) return [requireUnit(auth, unitId, 'appointments.read', 'ver a agenda')];
    return auth.units
      .filter((u) => hasAt(auth.grants, u.id, 'appointments.read'))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  /**
   * Os horários livres da unidade a partir de `after`, até 60 dias, em ordem: `limit` horários do primeiro dia com
   * vaga e, com `withNextDay`, o primeiro do dia aberto seguinte.
   */
  private async freeSlots(
    tx: TenantTransactionClient,
    unit: AccessibleUnit,
    after: Date,
    now: Date,
    limit: number,
    withNextDay: boolean,
  ): Promise<{ slots: SuggestedSlot[]; until: string; openNow: boolean }> {
    const today = todayOf(unit.timezone, now);
    const start = localDateTimeOf(after, unit.timezone).date;
    const until = addDays(today, NEXT_AVAILABLE_SEARCH_DAYS);
    const { schedule, days } = await plannedDays(tx, unit, start < today ? today : start, until);
    const todayPlan = days.find((d) => d.date === today);
    const openNow = todayPlan ? openNowOf(todayPlan.starts, schedule.slotMinutes, now) : false;
    const booked = await activeBySlot(
      tx,
      unit.id,
      instantOf(days[0]?.date ?? today, '00:00', unit.timezone),
      instantOf(addDays(until, 1), '00:00', unit.timezone),
    );
    const slots: SuggestedSlot[] = [];
    let firstDate: string | null = null;
    for (const d of days) {
      if (firstDate !== null && d.date > firstDate && !withNextDay) break;
      for (const { time, startsAt } of d.starts) {
        if (startsAt.getTime() < after.getTime() || !bookable(startsAt, d.date, today, now, schedule)) continue;
        const free = schedule.capacityPerSlot - (booked.get(startsAt.getTime()) ?? 0);
        if (free <= 0) continue;
        if (firstDate === null) firstDate = d.date;
        if (d.date === firstDate && slots.length >= limit) continue;
        slots.push({
          unitId: unit.id,
          unitName: unit.name,
          date: d.date,
          time,
          startsAt: startsAt.toISOString(),
          available: free,
        });
        if (d.date > firstDate) return { slots, until, openNow };
      }
    }
    return { slots, until, openNow };
  }

  /** As linhas no formato do cartão da agenda (nome, idade, vacinas e o profissional; sem CPF nem telefone). */
  private async entriesOf(
    tx: TenantTransactionClient,
    unit: AccessibleUnit,
    rows: readonly {
      id: string;
      unitId: string;
      patientId: string;
      startsAt: Date;
      status: string;
      kind: string;
      slotted: boolean;
      arrivedAt: Date | null;
      serviceStartedAt: Date | null;
      serviceStartedBy: string | null;
      completedAt: Date | null;
      leftAt: Date | null;
      overbookReason: string | null;
      version: number;
      items: { vaccineId: string }[];
    }[],
    now: Date,
  ): Promise<AgendaEntry[]> {
    if (rows.length === 0) return [];
    const people = await peopleFacts(
      tx,
      rows.map((r) => r.patientId),
      todayOf(unit.timezone, now),
    );
    const vaccines = new Map(
      (
        await tx.vaccine.findMany({
          where: { id: { in: [...new Set(rows.flatMap((r) => r.items.map((i) => i.vaccineId)))] } },
          select: { id: true, name: true },
        })
      ).map((v) => [v.id, v.name]),
    );
    const names = await userNames(
      tx,
      rows.flatMap((r) => (r.serviceStartedBy ? [r.serviceStartedBy] : [])),
    );
    return rows.map((r) => {
      const local = localDateTimeOf(r.startsAt, unit.timezone);
      const person = people.get(r.patientId);
      return {
        id: r.id,
        unitId: r.unitId,
        startsAt: r.startsAt.toISOString(),
        date: local.date,
        time: local.time,
        kind: r.kind as AppointmentKind,
        slotted: r.slotted,
        status: r.status as AppointmentStatus,
        patient: {
          id: r.patientId,
          name: person?.name ?? '',
          age: person?.age ?? null,
          isMinor: person?.isMinor ?? false,
        },
        vaccines: r.items.map((i) => vaccines.get(i.vaccineId) ?? ''),
        arrivedAt: r.arrivedAt?.toISOString() ?? null,
        serviceStartedAt: r.serviceStartedAt?.toISOString() ?? null,
        professional: r.serviceStartedBy
          ? { userId: r.serviceStartedBy, name: names.get(r.serviceStartedBy) ?? '' }
          : null,
        finishedAt: (r.completedAt ?? r.leftAt)?.toISOString() ?? null,
        overbookReason: r.overbookReason as AppointmentOverbookReason | null,
        version: r.version,
      };
    });
  }
}
