import { Injectable } from '@nestjs/common';
import {
  type ScheduleException,
  type ScheduleExceptionCreateRequestSchema,
  type ScheduleExceptionKind,
  type ScheduleExceptionList,
  type ScheduleExceptionListQuery,
  type UnitOpeningHours,
  type UnitSchedule,
  type UnitScheduleUpdateRequestSchema,
  localDateTimeOf,
  minutesOf,
  slotTimesOf,
  timeOf,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { requireUnit } from '../stock/stock-reads.service.js';
import { userNames } from '../stock/stock-views.js';
import { ACTIVE } from './appointment-rules.js';

export type UnitScheduleUpdateInput = z.output<typeof UnitScheduleUpdateRequestSchema>;
export type ScheduleExceptionCreateInput = z.output<typeof ScheduleExceptionCreateRequestSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

/** A grade gravada de uma unidade (`null` sem grade). */
export interface LoadedSchedule {
  readonly slotMinutes: number;
  readonly capacityPerSlot: number;
  readonly minNoticeMinutes: number;
  readonly maxAdvanceDays: number;
  readonly hours: UnitOpeningHours[];
  readonly version: number;
  readonly updatedAt: Date;
  readonly updatedBy: string;
}

export async function loadSchedule(tx: TenantTransactionClient, unitId: string): Promise<LoadedSchedule | null> {
  const row = await tx.unitScheduleSettings.findFirst({
    where: { unitId },
    include: { hours: { orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }] } },
  });
  if (!row) return null;
  return {
    slotMinutes: row.slotMinutes,
    capacityPerSlot: row.capacityPerSlot,
    minNoticeMinutes: row.minNoticeMinutes,
    maxAdvanceDays: row.maxAdvanceDays,
    hours: row.hours.map((h) => ({ weekday: h.weekday, start: timeOf(h.startMinute), end: timeOf(h.endMinute) })),
    version: row.version,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}

export interface LoadedException {
  readonly id: string;
  readonly kind: ScheduleExceptionKind;
  readonly start: string | null;
  readonly end: string | null;
  readonly reason: string;
}

/** Exceções da unidade por data (`AAAA-MM-DD`). */
export async function exceptionsBetween(
  tx: TenantTransactionClient,
  unitId: string,
  from: string,
  to: string,
): Promise<Map<string, LoadedException>> {
  const rows = await tx.unitScheduleException.findMany({
    where: { unitId, date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
  });
  return new Map(
    rows.map((r) => [
      r.date.toISOString().slice(0, 10),
      {
        id: r.id,
        kind: r.kind as ScheduleExceptionKind,
        start: r.startMinute === null ? null : timeOf(r.startMinute),
        end: r.endMinute === null ? null : timeOf(r.endMinute),
        reason: r.reason,
      },
    ]),
  );
}

/**
 * M07a — grade de agendamento da unidade (AG1, ADR-0018): horário por dia da semana, intervalo, vagas por horário,
 * antecedência mínima e máxima, e as exceções por data. Ler: `appointments.read`; mudar: `appointments.settings`.
 */
@Injectable()
export class ScheduleService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async get(auth: RequestAuth, unitId: string): Promise<UnitSchedule> {
    const unit = requireUnit(auth, unitId, 'appointments.read', 'ver a agenda');
    return this.db.run(async (tx) => this.view(tx, unit.id, unit.timezone));
  }

  async update(
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    input: UnitScheduleUpdateInput,
  ): Promise<UnitSchedule> {
    const unit = requireUnit(auth, unitId, 'appointments.settings', 'configurar a agenda');
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const [current] = await tx.$queryRaw<{ version: number }[]>`
        SELECT version FROM unit_schedule_settings WHERE unit_id = ${unit.id}::uuid FOR UPDATE`;
      if ((current?.version ?? 0) !== input.version) {
        throw new ProblemException('resource.version_conflict', {
          errors: [{ path: 'version', message: 'A grade foi alterada por outra pessoa. Recarregue antes de salvar.' }],
        });
      }
      const data = {
        slotMinutes: input.slotMinutes,
        capacityPerSlot: input.capacityPerSlot,
        minNoticeMinutes: input.minNoticeMinutes,
        maxAdvanceDays: input.maxAdvanceDays,
        updatedAt: now,
        updatedBy: auth.user.id,
      };
      if (current) {
        await tx.unitScheduleSettings.update({
          where: { tenantId_unitId: { tenantId: auth.session.tenantId, unitId: unit.id } },
          data: { ...data, version: { increment: 1 } },
        });
        await tx.unitOpeningHours.deleteMany({ where: { unitId: unit.id } });
      } else {
        await tx.unitScheduleSettings.create({ data: { tenantId: auth.session.tenantId, unitId: unit.id, ...data } });
      }
      if (input.hours.length) {
        await tx.unitOpeningHours.createMany({
          data: input.hours.map((h) => ({
            tenantId: auth.session.tenantId,
            unitId: unit.id,
            weekday: h.weekday,
            startMinute: minutesOf(h.start),
            endMinute: minutesOf(h.end),
          })),
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.schedule_updated',
          entityType: 'unit',
          entityId: unit.id,
          entityLabel: unit.code,
          changes: {
            slotMinutes: input.slotMinutes,
            capacityPerSlot: input.capacityPerSlot,
            minNoticeMinutes: input.minNoticeMinutes,
            maxAdvanceDays: input.maxAdvanceDays,
            periods: input.hours.length,
          },
        },
        tx,
      );
      return this.view(tx, unit.id, unit.timezone);
    });
  }

  async exceptions(
    auth: RequestAuth,
    unitId: string,
    query: ScheduleExceptionListQuery,
  ): Promise<ScheduleExceptionList> {
    const unit = requireUnit(auth, unitId, 'appointments.read', 'ver a agenda');
    return this.db.run(async (tx) => {
      const rows = await tx.unitScheduleException.findMany({
        where: {
          unitId: unit.id,
          date: { gte: new Date(`${query.from}T00:00:00Z`), lte: new Date(`${query.to}T00:00:00Z`) },
        },
        orderBy: { date: 'asc' },
      });
      return { items: await this.exceptionViews(tx, unit.id, unit.timezone, rows) };
    });
  }

  async createException(
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    input: ScheduleExceptionCreateInput,
  ): Promise<ScheduleException> {
    const unit = requireUnit(auth, unitId, 'appointments.settings', 'configurar a agenda');
    return this.db.run(async (tx) => {
      let row: Awaited<ReturnType<TenantTransactionClient['unitScheduleException']['create']>>;
      try {
        row = await tx.unitScheduleException.create({
          data: {
            tenantId: auth.session.tenantId,
            unitId: unit.id,
            date: new Date(`${input.date}T00:00:00Z`),
            kind: input.kind,
            startMinute: input.start === null ? null : minutesOf(input.start),
            endMinute: input.end === null ? null : minutesOf(input.end),
            reason: input.reason,
            createdBy: auth.user.id,
            createdAt: this.clock.now(),
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw fieldError('date', 'Já há uma exceção nesta data: remova-a antes');
        throw error;
      }
      const [view] = await this.exceptionViews(tx, unit.id, unit.timezone, [row]);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.schedule_exception_created',
          entityType: 'schedule_exception',
          entityId: row.id,
          entityLabel: input.date,
          changes: { date: input.date, kind: input.kind, affectedAppointments: view!.affectedAppointments },
        },
        tx,
      );
      return view!;
    });
  }

  async removeException(auth: RequestAuth, client: ClientInfo, unitId: string, id: string): Promise<void> {
    const unit = requireUnit(auth, unitId, 'appointments.settings', 'configurar a agenda');
    await this.db.run(async (tx) => {
      const row = await tx.unitScheduleException.findFirst({ where: { id, unitId: unit.id } });
      if (!row) throw new ProblemException('resource.not_found');
      await tx.unitScheduleException.delete({ where: { id: row.id } });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'appointment.schedule_exception_removed',
          entityType: 'schedule_exception',
          entityId: row.id,
          entityLabel: row.date.toISOString().slice(0, 10),
          changes: { date: row.date.toISOString().slice(0, 10), kind: row.kind },
        },
        tx,
      );
    });
  }

  private async view(tx: TenantTransactionClient, unitId: string, timezone: string): Promise<UnitSchedule> {
    const s = await loadSchedule(tx, unitId);
    if (!s) {
      return {
        unitId,
        timezone,
        configured: false,
        slotMinutes: 15,
        capacityPerSlot: 1,
        minNoticeMinutes: 0,
        maxAdvanceDays: 90,
        hours: [],
        version: 0,
        updated: null,
      };
    }
    const names = await userNames(tx, [s.updatedBy]);
    return {
      unitId,
      timezone,
      configured: true,
      slotMinutes: s.slotMinutes,
      capacityPerSlot: s.capacityPerSlot,
      minNoticeMinutes: s.minNoticeMinutes,
      maxAdvanceDays: s.maxAdvanceDays,
      hours: s.hours,
      version: s.version,
      updated: { at: s.updatedAt.toISOString(), userId: s.updatedBy, name: names.get(s.updatedBy) ?? 'Usuário' },
    };
  }

  /** As exceções com quantos agendamentos ativos do dia ficaram fora do horário. */
  private async exceptionViews(
    tx: TenantTransactionClient,
    unitId: string,
    timezone: string,
    rows: readonly {
      id: string;
      unitId: string;
      date: Date;
      kind: string;
      startMinute: number | null;
      endMinute: number | null;
      reason: string;
      createdBy: string;
      createdAt: Date;
    }[],
  ): Promise<ScheduleException[]> {
    const schedule = await loadSchedule(tx, unitId);
    const names = await userNames(
      tx,
      rows.map((r) => r.createdBy),
    );
    const out: ScheduleException[] = [];
    for (const r of rows) {
      const date = r.date.toISOString().slice(0, 10);
      const exception = {
        kind: r.kind as ScheduleExceptionKind,
        start: r.startMinute === null ? null : timeOf(r.startMinute),
        end: r.endMinute === null ? null : timeOf(r.endMinute),
      };
      const times = new Set(schedule ? slotTimesOf(schedule, date, exception) : []);
      const active = await tx.appointment.findMany({
        where: {
          unitId,
          status: { in: [...ACTIVE] },
          startsAt: {
            gte: new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000),
            lt: new Date(Date.parse(`${date}T00:00:00Z`) + 2 * 86_400_000),
          },
        },
        select: { startsAt: true },
      });
      const affected = active.filter((a) => {
        const local = localDateTimeOf(a.startsAt, timezone);
        return local.date === date && !times.has(local.time);
      }).length;
      out.push({
        id: r.id,
        unitId: r.unitId,
        date,
        kind: exception.kind,
        start: exception.start,
        end: exception.end,
        reason: r.reason,
        created: { at: r.createdAt.toISOString(), userId: r.createdBy, name: names.get(r.createdBy) ?? 'Usuário' },
        affectedAppointments: affected,
      });
    }
    return out;
  }
}
