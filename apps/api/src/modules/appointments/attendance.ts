import {
  APPOINTMENT_OCCUPYING_STATUSES,
  type AppointmentAttendance,
  type AppointmentOccupancyDay,
  addDays,
  attendanceSince,
  dayCapacity,
  daysFrom,
  instantOf,
  localDateTimeOf,
} from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { LoadedException, LoadedSchedule } from './schedule.service.js';

/*
 * Melhoria A5 (0.46.0, ADR-0041): as faltas da pessoa e a ocupação da grade. Só contagens: nenhum nome, vacina ou
 * horário sai daqui.
 */

/**
 * As faltas e as presenças de cada pessoa nos últimos 12 meses (`attendanceSince` até hoje), em toda a rede: o cadastro
 * é da rede, e a falta numa unidade importa para a outra. O dia da falta mais recente sai no fuso de `timezone`.
 */
export async function attendanceOf(
  tx: TenantTransactionClient,
  patientIds: readonly string[],
  today: string,
  timezone: string,
): Promise<Map<string, AppointmentAttendance>> {
  const since = attendanceSince(today);
  const ids = [...new Set(patientIds)];
  const result = new Map<string, AppointmentAttendance>(
    ids.map((id) => [id, { since, noShows: 0, attended: 0, lastNoShowOn: null }]),
  );
  if (ids.length === 0) return result;
  const rows = await tx.$queryRaw<{ patientId: string; noShows: number; attended: number; lastNoShow: Date | null }[]>`
    SELECT patient_id AS "patientId",
           count(*) FILTER (WHERE status = 'no_show')::int AS "noShows",
           count(*) FILTER (WHERE status IN ('arrived', 'in_service', 'completed', 'left'))::int AS attended,
           max(starts_at) FILTER (WHERE status = 'no_show') AS "lastNoShow"
      FROM appointments
     WHERE patient_id = ANY(${ids}::uuid[])
       AND status IN ('no_show', 'arrived', 'in_service', 'completed', 'left')
       AND starts_at >= ${instantOf(since, '00:00', timezone)}::timestamptz
       AND starts_at < ${instantOf(addDays(today, 1), '00:00', timezone)}::timestamptz
     GROUP BY patient_id`;
  for (const r of rows) {
    result.set(r.patientId, {
      since,
      noShows: r.noShows,
      attended: r.attended,
      lastNoShowOn: r.lastNoShow ? localDateTimeOf(r.lastNoShow, timezone).date : null,
    });
  }
  return result;
}

/**
 * Das faltas dadas, as que já foram resolvidas e saem da lista de pendências (A5):
 * - a pessoa tem outro horário depois do que faltou, em qualquer unidade e que não foi cancelado nem remarcado (o
 *   horário novo de uma remarcação conta). Se esse também virar falta, é ele que entra na lista;
 * - ou a recepção registrou, depois da falta, um contato que encerra (`NO_SHOW_RESOLVING_OUTCOMES`: não quer remarcar,
 *   contato errado ou não quer mais mensagens). "Não atendeu" mantém a falta na lista.
 */
export async function resolvedNoShows(
  tx: TenantTransactionClient,
  appointmentIds: readonly string[],
  resolvingOutcomes: readonly string[],
): Promise<Set<string>> {
  if (appointmentIds.length === 0) return new Set();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT a.id
      FROM appointments a
     WHERE a.id = ANY(${[...appointmentIds]}::uuid[])
       AND (
         EXISTS (
           SELECT 1 FROM appointments b
            WHERE b.patient_id = a.patient_id
              AND b.id <> a.id
              AND b.starts_at > a.starts_at
              AND b.status NOT IN ('cancelled', 'rescheduled'))
         OR EXISTS (
           SELECT 1 FROM appointment_contacts c
            WHERE c.appointment_id = a.id
              AND c.created_at > a.no_show_at
              AND c.outcome = ANY(${[...resolvingOutcomes]}::text[])))`;
  return new Set(rows.map((r) => r.id));
}

/**
 * A ocupação de cada dia de `from` a `to` (fuso da unidade): a capacidade pela grade e pelas exceções de hoje, os
 * horários que ocupam vaga e, deles, os confirmados. Sem grade, a capacidade é 0.
 */
export async function occupancyDays(
  tx: TenantTransactionClient,
  unit: { readonly id: string; readonly timezone: string; readonly uf: string; readonly city: string },
  from: string,
  to: string,
  schedule: LoadedSchedule,
  exceptions: ReadonlyMap<string, LoadedException>,
): Promise<AppointmentOccupancyDay[]> {
  const rows = await tx.appointment.findMany({
    where: {
      unitId: unit.id,
      status: { in: [...APPOINTMENT_OCCUPYING_STATUSES] },
      // (M07c) Só quem ocupa horário conta na vaga: o encaixe extraordinário e a demanda espontânea, não.
      slotted: true,
      startsAt: { gte: instantOf(from, '00:00', unit.timezone), lt: instantOf(addDays(to, 1), '00:00', unit.timezone) },
    },
    select: { startsAt: true, confirmedAt: true },
  });
  const days = new Map<string, AppointmentOccupancyDay>();
  for (let i = 0; i <= daysFrom(from, to); i += 1) {
    const date = addDays(from, i);
    days.set(date, {
      date,
      capacity: dayCapacity(schedule, date, exceptions.get(date) ?? null, unit),
      occupied: 0,
      confirmed: 0,
    });
  }
  for (const r of rows) {
    const day = days.get(localDateTimeOf(r.startsAt, unit.timezone).date);
    if (!day) continue;
    day.occupied += 1;
    if (r.confirmedAt) day.confirmed += 1;
  }
  return [...days.values()];
}
