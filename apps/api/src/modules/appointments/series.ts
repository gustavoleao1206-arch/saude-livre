import {
  APPOINTMENT_MAX_ITEMS,
  APPOINTMENT_SERIES_MAX_DOSES,
  type AppointmentSeriesDose,
  type ApplicationDose,
  type ScheduleDose,
  addDays,
  instantOf,
  localDateTimeOf,
  minutesOf,
  seriesNextDose,
} from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { isoDateOf } from '../patients/patient-rules.js';
import { doseUseAt } from '../sales/sale-packages.js';
import { ACTIVE, bookable, daySchedule } from './appointment-rules.js';
import { groupsOf, patientScheduleDoses } from './next-doses.js';
import { exceptionsBetween, type LoadedSchedule } from './schedule.service.js';

/*
 * Melhoria A2 (0.47.0, ADR-0042): as doses seguintes do esquema de cada vacina de um agendamento, cada uma no próximo
 * dia aberto da grade com vaga. Só a proposta: quem cria é `POST /appointments/:id/series`, pelas regras de sempre.
 */

const later = (a: string, b: string): string => (a > b ? a : b);

interface Slot {
  readonly date: string;
  readonly time: string;
  readonly startsAt: Date;
  readonly available: number;
}

/**
 * Procura o horário de cada dose: o primeiro dia aberto com vaga a partir de `from`, até o limite da agenda. No dia,
 * prefere o horário em que outra dose da proposta já caiu (vão no mesmo agendamento) e depois o mais perto do horário
 * do agendamento de origem.
 */
class SlotFinder {
  /** Horários desta proposta: o instante e quantas doses vão nele. */
  private readonly taken = new Map<number, number>();

  constructor(
    private readonly unit: {
      readonly id: string;
      readonly timezone: string;
      readonly uf: string;
      readonly city: string;
    },
    private readonly schedule: LoadedSchedule,
    private readonly exceptions: ReadonlyMap<
      string,
      { kind: 'closed' | 'special_hours'; start: string | null; end: string | null }
    >,
    private readonly booked: ReadonlyMap<number, number>,
    private readonly today: string,
    private readonly now: Date,
    readonly horizon: string,
    private readonly preferredTime: string,
  ) {}

  find(from: string): Slot | 'beyond_horizon' | 'no_slot' {
    if (from > this.horizon) return 'beyond_horizon';
    for (let date = from; date <= this.horizon; date = addDays(date, 1)) {
      const times = daySchedule(this.schedule, date, this.exceptions.get(date) ?? null, this.unit).times;
      if (times.length === 0) continue;
      const joined = times.filter((t) => {
        const n = this.taken.get(instantOf(date, t, this.unit.timezone).getTime());
        return n !== undefined && n < APPOINTMENT_MAX_ITEMS;
      });
      // Depois do horário em que outra dose já caiu, o mais perto do horário de origem (o mais cedo no empate).
      const near = [...times].sort((a, b) => {
        const da = Math.abs(minutesOf(a) - minutesOf(this.preferredTime));
        const db = Math.abs(minutesOf(b) - minutesOf(this.preferredTime));
        return da !== db ? da - db : minutesOf(a) - minutesOf(b);
      });
      for (const time of [...joined, ...near]) {
        const startsAt = instantOf(date, time, this.unit.timezone);
        if (!bookable(startsAt, date, this.today, this.now, this.schedule)) continue;
        const key = startsAt.getTime();
        const available = Math.max(0, this.schedule.capacityPerSlot - (this.booked.get(key) ?? 0));
        const inPlan = this.taken.get(key);
        if (inPlan === undefined && available === 0) continue;
        this.taken.set(key, (inPlan ?? 0) + 1);
        return { date, time, startsAt, available };
      }
    }
    return 'no_slot';
  }
}

/**
 * A proposta do esquema para o agendamento `source` (aberto: marcado, confirmado ou com a chegada registrada).
 *
 * - **A data mínima** vem da situação vacinal (`seriesNextDose`), contando as doses tomadas e as já agendadas da pessoa
 *   (as doses em aberto dos horários ativos, em qualquer unidade). Assim, a dose que já tem horário não volta, e a
 *   proposta segue depois dela.
 * - **Sem a situação vacinal** (sem a data de nascimento ou vacina sem linha do cartão), só a dose de pacote segue, pelo
 *   intervalo sugerido do pacote, enquanto houver dose pendente no mesmo item da venda.
 * - **Quem paga:** a dose pendente da pessoa da mesma vacina que vale na unidade e na data (a do mesmo item da venda
 *   primeiro, pela ordem das doses); sem ela, a vacina a vender na chegada.
 */
export async function seriesPlan(
  tx: TenantTransactionClient,
  input: {
    readonly unit: { readonly id: string; readonly timezone: string; readonly uf: string; readonly city: string };
    readonly source: { readonly id: string; readonly patientId: string; readonly startsAt: Date };
    readonly birthDate: Date | null;
    readonly schedule: LoadedSchedule;
    readonly today: string;
    readonly now: Date;
  },
): Promise<{ readonly horizon: string; readonly items: AppointmentSeriesDose[] }> {
  const { unit, source, schedule, today, now } = input;
  const tz = unit.timezone;
  const horizon = addDays(today, schedule.maxAdvanceDays);
  const birth = isoDateOf(input.birthDate);
  const origin = localDateTimeOf(source.startsAt, tz);

  const sourceItems = await tx.appointmentItem.findMany({
    where: { appointmentId: source.id, status: 'open' },
    select: { id: true, vaccineId: true, entitlementId: true },
    orderBy: { position: 'asc' },
  });
  if (sourceItems.length === 0) return { horizon, items: [] };

  // As doses agendadas da pessoa (em aberto, nos horários ativos de qualquer unidade) contam como tomadas na data.
  const plannedItems = await tx.appointmentItem.findMany({
    where: { status: 'open', appointment: { patientId: source.patientId, status: { in: [...ACTIVE] } } },
    select: { vaccineId: true, appointment: { select: { startsAt: true } } },
  });
  const vaccines = new Map(
    (
      await tx.vaccine.findMany({
        where: { id: { in: [...new Set([...sourceItems, ...plannedItems].map((i) => i.vaccineId))] } },
        select: { id: true, name: true, cardGroup: true, alsoCovers: true },
      })
    ).map((v) => [v.id, v]),
  );
  const doses: ScheduleDose[] = [
    ...(await patientScheduleDoses(tx, source.patientId)),
    // A dose agendada ainda não tem o número: para a regra, só a quantidade e a data contam.
    ...plannedItems.map((i): ScheduleDose => ({
      groups: groupsOf(vaccines.get(i.vaccineId)),
      dose: 'D1',
      on: localDateTimeOf(i.appointment.startsAt, tz).date,
    })),
  ];

  // As doses pendentes da pessoa que podem pagar as seguintes.
  const pending = await tx.doseEntitlement.findMany({
    where: {
      beneficiaryPersonId: source.patientId,
      status: 'pending',
      vaccineId: { in: [...new Set(sourceItems.map((i) => i.vaccineId))] },
    },
    select: {
      id: true,
      vaccineId: true,
      saleItemId: true,
      doseIndex: true,
      createdAt: true,
      packageItemPosition: true,
      item: { select: { packageId: true, packageVersionId: true } },
    },
    orderBy: [{ doseIndex: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  const sourceDoses = await tx.doseEntitlement.findMany({
    where: { id: { in: sourceItems.flatMap((i) => (i.entitlementId ? [i.entitlementId] : [])) } },
    select: {
      id: true,
      saleItemId: true,
      packageItemPosition: true,
      item: { select: { packageId: true, packageVersionId: true } },
    },
  });
  const use = await doseUseAt(
    tx,
    pending.map((e) => e.id),
    unit.id,
  );
  const packages = [...pending, ...sourceDoses].filter((e) => e.packageItemPosition !== null && e.item.packageId);
  const packageNames = new Map(
    (
      await tx.vaccinePackage.findMany({
        where: { id: { in: [...new Set(packages.map((e) => e.item.packageId!))] } },
        select: { id: true, name: true },
      })
    ).map((p) => [p.id, p.name]),
  );
  const intervals = new Map(
    (
      await tx.vaccinePackageItem.findMany({
        where: { versionId: { in: [...new Set(packages.map((e) => e.item.packageVersionId!))] } },
        select: { versionId: true, position: true, intervalDays: true },
      })
    ).map((c) => [`${c.versionId}:${String(c.position)}`, c.intervalDays]),
  );

  const booked = new Map(
    (
      await tx.appointment.groupBy({
        by: ['startsAt'],
        where: {
          unitId: unit.id,
          status: { in: [...ACTIVE] },
          slotted: true,
          startsAt: { gte: instantOf(today, '00:00', tz), lt: instantOf(addDays(horizon, 1), '00:00', tz) },
        },
        _count: { _all: true },
      })
    ).map((c) => [c.startsAt.getTime(), c._count._all]),
  );
  const finder = new SlotFinder(
    unit,
    schedule,
    await exceptionsBetween(tx, unit.id, today, horizon),
    booked,
    today,
    now,
    horizon,
    origin.time,
  );

  const used = new Set<string>();
  const out: AppointmentSeriesDose[] = [];
  for (const item of sourceItems) {
    const vaccine = vaccines.get(item.vaccineId);
    if (!vaccine) continue;
    const groups = groupsOf(vaccine);
    const group = vaccine.cardGroup as AppointmentSeriesDose['group'];
    const own = sourceDoses.find((d) => d.id === item.entitlementId);
    const ownPackage = own && own.packageItemPosition !== null && own.item.packageVersionId ? own : undefined;
    const interval = ownPackage
      ? (intervals.get(`${ownPackage.item.packageVersionId!}:${String(ownPackage.packageItemPosition)}`) ?? null)
      : null;
    const pool = pending
      .filter((e) => e.vaccineId === item.vaccineId && e.id !== item.entitlementId && use.get(e.id)?.allowedHere)
      .sort((a, b) => Number(b.saleItemId === own?.saleItemId) - Number(a.saleItemId === own?.saleItemId));
    let last = origin.date;
    for (let k = 0; k < APPOINTMENT_SERIES_MAX_DOSES; k += 1) {
      let dueFrom: string;
      let dose: ApplicationDose | null = null;
      let basis: AppointmentSeriesDose['basis'];
      const next = birth && group ? seriesNextDose({ birthDate: birth, group, doses }) : null;
      if (birth && group) {
        if (!next) break;
        ({ dueFrom, dose } = next);
        basis = 'schedule';
        last = later(last, next.after);
      } else if (interval !== null && pool.some((e) => !used.has(e.id) && e.saleItemId === own?.saleItemId)) {
        dueFrom = addDays(last, interval);
        basis = 'package';
      } else {
        break;
      }
      const slot = finder.find(later(dueFrom, addDays(last, 1)));
      const on = typeof slot === 'object' ? slot.date : later(dueFrom, addDays(last, 1));
      const payer = pool.find((e) => {
        if (used.has(e.id) || (basis === 'package' && e.saleItemId !== own?.saleItemId)) return false;
        const until = use.get(e.id)?.usableUntil ?? null;
        return until === null || on <= until;
      });
      if (payer) used.add(payer.id);
      out.push({
        sourceItemId: item.id,
        vaccine: { id: vaccine.id, name: vaccine.name },
        group,
        dose,
        basis,
        dueFrom,
        state: typeof slot === 'object' ? 'proposed' : slot,
        startsAt: typeof slot === 'object' ? slot.startsAt.toISOString() : null,
        date: typeof slot === 'object' ? slot.date : null,
        time: typeof slot === 'object' ? slot.time : null,
        available: typeof slot === 'object' ? slot.available : null,
        entitlementId: payer?.id ?? null,
        package:
          payer && payer.packageItemPosition !== null && payer.item.packageId
            ? { packageId: payer.item.packageId, packageName: packageNames.get(payer.item.packageId) ?? '' }
            : null,
      });
      if (dose) doses.push({ groups, dose, on });
      last = on;
    }
  }
  out.sort((a, b) => {
    const x = a.date ?? a.dueFrom;
    const y = b.date ?? b.dueFrom;
    return x !== y ? (x < y ? -1 : 1) : (a.time ?? '') < (b.time ?? '') ? -1 : 1;
  });
  return { horizon, items: out };
}
