import * as C from "@sl/contracts";
import { getCommerceStore } from "@/mocks/commerce/store";
import { z } from "zod";
import type { AppointmentsData } from "@/features/appointments/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
export const appointmentMockId = (n: number) => `78000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export type MockPatient = {
  id: string;
  name: string;
  age: number;
  birthDate: string | null;
  nextDoses: Omit<C.AppointmentNextDose, "status" | "vaccineIds">[];
  isMinor: boolean;
  active: boolean;
  contact: C.AppointmentContactPerson | null;
  due: Record<string, string>;
};
export type MockLot = { -readonly [K in keyof C.FefoLot]: C.FefoLot[K] } & { unitId: string; vaccineId: string };
export interface AppointmentsStore {
  tenantId: string;
  now: () => Date;
  sequence: number;
  schedules: C.UnitSchedule[];
  exceptions: C.ScheduleException[];
  appointments: C.AppointmentDetail[];
  patients: MockPatient[];
  vaccines: { id: string; name: string; cardGroup: C.VaccineCardGroup; active: boolean }[];
  entitlements: C.DoseEntitlement[];
  lots: MockLot[];
  /** O modo do canal devolvido nas pendências: `simulated` por padrão; `disabled` como no ar até a contratação. */
  messaging: C.MessagingMode;
}
export function makeAppointmentsStore(
  session: C.SessionContext,
  now: () => Date = () => new Date(),
): AppointmentsStore {
  const unit = session.units.find((u) => u.id === session.activeUnitId)!;
  const patientId = appointmentMockId(1),
    vaccineId = appointmentMockId(2);
  const today = C.localDateTimeOf(now(), unit.timezone).date;
  const upcoming = C.addDays(today, 2);
  return {
    tenantId: session.tenant.id,
    now,
    sequence: 100,
    messaging: "simulated",
    schedules: [
      C.UnitScheduleSchema.parse({
        unitId: unit.id,
        timezone: unit.timezone,
        configured: true,
        slotMinutes: 30,
        capacityPerSlot: 3,
        minNoticeMinutes: 0,
        maxAdvanceDays: 90,
        hours: Array.from({ length: 5 }, (_, i) => ({ weekday: i + 1, start: "08:00", end: "18:00" })),
        version: 1,
        updated: null,
      }),
    ],
    exceptions: [],
    appointments: [],
    patients: [
      {
        id: patientId,
        name: "Ana Exemplo",
        age: 30,
        isMinor: false,
        active: true,
        birthDate: "1996-01-01",
        nextDoses: [
          { group: "hepatitis_b", dose: "D1", dueFrom: upcoming, note: null },
          { group: "influenza", dose: "DA", dueFrom: today, note: null },
        ],
        due: { [vaccineId]: upcoming, [appointmentMockId(7)]: today },
        contact: {
          personId: patientId,
          name: "Ana Exemplo",
          relation: "self",
          phones: [{ number: "+5582999990001", whatsapp: true }],
          whatsappOptedOut: false,
        },
      },
    ],
    vaccines: [
      { id: vaccineId, name: "Vacina de demonstração", cardGroup: "hepatitis_b", active: true },
      { id: appointmentMockId(7), name: "Vacina anual de demonstração", cardGroup: "influenza", active: true },
      // (A2) Uma vacina de esquema com doses seguintes (HPV: 3 doses no adulto), para a proposta do esquema inteiro.
      { id: appointmentMockId(9), name: "Vacina de esquema de demonstração", cardGroup: "hpv", active: true },
    ],
    entitlements: [
      C.DoseEntitlementSchema.parse({
        id: appointmentMockId(3),
        saleId: appointmentMockId(4),
        saleItemId: appointmentMockId(5),
        saleNumber: 1,
        soldUnitId: unit.id,
        vaccineId,
        vaccineName: "Vacina de demonstração",
        beneficiary: { personId: patientId, name: "Ana Exemplo" },
        doseIndex: 1,
        intent: "scheduled",
        status: "pending",
        applicationUnitId: null,
        createdAt: now().toISOString(),
        cancelledAt: null,
      }),
    ],
    lots: [
      {
        lotId: appointmentMockId(6),
        lotNumber: "L-DEMO-01",
        expiresOn: C.addDays(C.localDateTimeOf(now(), unit.timezone).date, 180),
        available: 30,
        unitId: unit.id,
        vaccineId,
      },
    ],
  };
}
const stores = new Map<string, AppointmentsStore>();
export function resetAppointmentsMocks() {
  stores.clear();
}
function fail(code: C.ProblemCode, detail?: string): never {
  throw new ProblemError(problemFromCode(code, { ...(detail ? { detail } : {}) }));
}
function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const p = schema.safeParse(input);
  if (!p.success)
    throw new ProblemError(
      problemFromCode("validation_failed", {
        errors: p.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      }),
    );
  return p.data;
}
const copy = <T>(value: T): T => structuredClone(value);
const active = (a: C.Appointment) => C.APPOINTMENT_ACTIVE_STATUSES.includes(a.status);
const changeable = (a: C.Appointment) => a.status === "scheduled" || a.status === "confirmed";
export function createAppointmentsMock(session: C.SessionContext, store?: AppointmentsStore): AppointmentsData {
  if (!store) {
    if (!stores.has(session.tenant.id)) stores.set(session.tenant.id, makeAppointmentsStore(session));
    store = stores.get(session.tenant.id)!;
  }
  const db = store;
  const id = () => appointmentMockId(db.sequence++);
  const stamp = (): C.PersonStamp => ({ userId: session.user.id, name: session.user.name, at: db.now().toISOString() });
  const can = (permission: C.PermissionCode, unitId = session.activeUnitId) => {
    if (
      db.tenantId !== session.tenant.id ||
      unitId !== session.activeUnitId ||
      !session.units.some((u) => u.id === unitId) ||
      !session.permissions.includes(permission)
    )
      fail("access.forbidden");
  };
  function schedule(unitId: string) {
    can("appointments.read", unitId);
    return (
      db.schedules.find((s) => s.unitId === unitId) ??
      C.UnitScheduleSchema.parse({
        unitId,
        timezone: session.units.find((u) => u.id === unitId)!.timezone,
        configured: false,
        slotMinutes: 30,
        capacityPerSlot: 1,
        minNoticeMinutes: 0,
        maxAdvanceDays: 90,
        hours: [],
        version: 0,
        updated: null,
      })
    );
  }
  function get(id: string) {
    const a = db.appointments.find((a) => a.id === id);
    if (!a) return fail("resource.not_found");
    can("appointments.read", a.unitId);
    return a;
  }
  function changing(id: string, version: number) {
    const a = get(id);
    can("appointments.manage", a.unitId);
    if (a.version !== version) fail("resource.version_conflict");
    if (!changeable(a)) fail("appointment.invalid_transition");
    return a;
  }
  function availability(q: C.AppointmentAvailabilityQuery): C.AppointmentAvailability {
    const s = schedule(q.unitId),
      exception = db.exceptions.find((e) => e.unitId === q.unitId && e.date === q.date) ?? null;
    const times = s.configured ? C.slotTimesOf(s, q.date, exception) : [];
    const today = C.localDateTimeOf(db.now(), s.timezone).date;
    return C.AppointmentAvailabilitySchema.parse({
      unitId: q.unitId,
      date: q.date,
      timezone: s.timezone,
      closedReason: !s.configured ? "not_configured" : times.length ? null : exception ? "exception" : "closed_weekday",
      exceptionReason: exception?.reason ?? null,
      stock: q.vaccineId
        ? {
            vaccineId: q.vaccineId,
            validDoses: db.lots
              .filter((l) => l.unitId === q.unitId && l.vaccineId === q.vaccineId && l.expiresOn >= q.date)
              .reduce((sum, l) => sum + l.available, 0),
          }
        : null,
      slots: times.map((time) => {
        const startsAt = C.instantOf(q.date, time, s.timezone).toISOString();
        const booked = db.appointments.filter(
          (a) => a.unitId === q.unitId && a.startsAt === startsAt && active(a),
        ).length;
        return {
          startsAt,
          time,
          capacity: s.capacityPerSlot,
          booked,
          available: Math.max(0, s.capacityPerSlot - booked),
          bookable:
            Date.parse(startsAt) > db.now().getTime() &&
            Date.parse(startsAt) >= db.now().getTime() + s.minNoticeMinutes * 60000 &&
            C.daysFrom(today, q.date) <= s.maxAdvanceDays,
        };
      }),
    });
  }
  function release(a: C.AppointmentDetail, reason: C.AppointmentItemReleaseReason) {
    a.items
      .filter((i) => i.status === "open")
      .forEach((i) => {
        if (i.reservation) {
          const lot = db.lots.find((l) => l.lotId === i.reservation!.lotId);
          if (lot) lot.available++;
        }
        const e = db.entitlements.find((e) => e.id === i.entitlementId);
        if (e) e.status = "pending";
        i.status = "released";
        i.releasedReason = reason;
        i.reservation = null;
        i.reservationState = null;
      });
    a.messages
      .filter((m) => m.status === "queued")
      .forEach((m) => {
        m.status = "cancelled";
        m.updatedAt = db.now().toISOString();
      });
  }
  function reserve(a: C.Appointment) {
    const today = C.localDateTimeOf(db.now(), schedule(a.unitId).timezone).date;
    for (const i of a.items.filter((i) => i.status === "open" && !i.reservation)) {
      if (C.daysFrom(today, a.date) > 7) {
        i.reservationState = "waiting";
        continue;
      }
      const lot = db.lots
        .filter(
          (l) => l.unitId === a.unitId && l.vaccineId === i.vaccine.id && l.expiresOn >= a.date && l.available > 0,
        )
        .sort(C.fefoCompare)[0];
      i.reservationState = lot ? "reserved" : "no_stock";
      if (lot) {
        lot.available--;
        i.reservation = { lotId: lot.lotId, lotNumber: lot.lotNumber, expiresOn: lot.expiresOn };
      }
      const e = db.entitlements.find((e) => e.id === i.entitlementId);
      if (e) e.status = lot ? "reserved" : "scheduled";
    }
  }
  function create(input: C.AppointmentCreateRequest) {
    const v = parse(C.AppointmentCreateRequestSchema, input);
    can("appointments.manage", v.unitId);
    const s = schedule(v.unitId);
    if (!s.configured) fail("appointment.schedule_not_configured");
    const patient = db.patients.find((p) => p.id === v.patientId);
    if (!patient?.active) return fail("appointment.patient_unavailable");
    const local = C.localDateTimeOf(new Date(v.startsAt), s.timezone);
    const slot = availability({ unitId: v.unitId, date: local.date }).slots.find(
      (s) => Date.parse(s.startsAt) === Date.parse(v.startsAt),
    );
    if (!slot?.bookable) return fail("appointment.slot_unavailable");
    if (!slot.available && !v.overbookReason) fail("appointment.slot_full");
    const items: C.AppointmentItem[] = v.items.map((item, index) => {
      const entitlement = item.entitlementId ? db.entitlements.find((e) => e.id === item.entitlementId) : null;
      if (
        item.entitlementId &&
        (!entitlement ||
          entitlement.status !== "pending" ||
          entitlement.soldUnitId !== v.unitId ||
          entitlement.beneficiary?.personId !== v.patientId ||
          db.appointments.some(
            (a) => active(a) && a.items.some((i) => i.status === "open" && i.entitlementId === item.entitlementId),
          ))
      )
        fail("appointment.entitlement_unavailable");
      const vaccine = db.vaccines.find((vac) => vac.id === (entitlement?.vaccineId ?? item.vaccineId));
      if (!vaccine) return fail("resource.not_found");
      const coverage = entitlement
        ? getCommerceStore(session).entitlements.find((dose) => dose.id === entitlement.id)?.package
        : null;
      return {
        id: id(),
        position: index + 1,
        vaccine,
        entitlementId: entitlement?.id ?? null,
        toSell: !entitlement,
        status: "open",
        releasedReason: null,
        reservationState: null,
        reservation: null,
        package: coverage ? { packageId: coverage.packageId, packageName: coverage.packageName } : null,
      };
    });
    const a: C.AppointmentDetail = {
      id: id(),
      unitId: v.unitId,
      unitName: session.units.find((u) => u.id === v.unitId)!.name,
      patient: { id: patient.id, name: patient.name, age: patient.age, isMinor: patient.isMinor },
      location: "unit",
      startsAt: slot.startsAt,
      date: local.date,
      time: local.time,
      status: "scheduled",
      overbookReason: v.overbookReason ?? null,
      rescheduledFromId: null,
      rescheduledToId: null,
      items,
      confirmation: null,
      rescheduleRequestedAt: null,
      arrived: null,
      completedAt: null,
      noShow: null,
      cancelled: null,
      created: stamp(),
      version: 1,
      messages: [],
      contacts: [],
      warnings: [],
    };
    if (!slot.available) a.warnings.push({ kind: "overbooked", vaccineId: null, dueFrom: null });
    for (const i of items) {
      const due = patient.due[i.vaccine.id];
      if (due && a.date < due) a.warnings.push({ kind: "before_due_date", vaccineId: i.vaccine.id, dueFrom: due });
      const e = db.entitlements.find((e) => e.id === i.entitlementId);
      if (e) e.status = "scheduled";
    }
    reserve(a);
    db.appointments.push(a);
    return a;
  }
  /**
   * (A2) As doses seguintes do esquema, como a API: a dose vem de `seriesNextDose` (as doses agendadas da pessoa contam
   * na data do horário; o mock não tem histórico de aplicações) e cai no primeiro dia aberto com vaga, preferindo o
   * horário em que outra dose da proposta já caiu e depois o mais perto do horário de origem. Sem a base do pacote.
   */
  function seriesPlanOf(source: C.AppointmentDetail): C.AppointmentSeriesPlan {
    can("appointments.manage", source.unitId);
    if (!active(source)) fail("appointment.invalid_transition");
    const s = schedule(source.unitId);
    if (!s.configured) fail("appointment.schedule_not_configured");
    const birth = db.patients.find((p) => p.id === source.patient.id)?.birthDate ?? null;
    const today = C.localDateTimeOf(db.now(), s.timezone).date;
    const horizon = C.addDays(today, s.maxAdvanceDays);
    const groupOf = (vaccineId: string) => db.vaccines.find((v) => v.id === vaccineId)?.cardGroup ?? null;
    const doses: C.ScheduleDose[] = db.appointments
      .filter((a) => a.patient.id === source.patient.id && active(a))
      .flatMap((a) =>
        a.items
          .filter((i) => i.status === "open")
          .flatMap((i): C.ScheduleDose[] => {
            const group = groupOf(i.vaccine.id);
            return group ? [{ groups: [group], dose: "D1", on: a.date }] : [];
          }),
      );
    const taken = new Map<string, number>();
    const distance = (time: string) => Math.abs(C.minutesOf(time) - C.minutesOf(source.time));
    const find = (from: string) => {
      if (from > horizon) return "beyond_horizon" as const;
      for (let date = from; date <= horizon; date = C.addDays(date, 1)) {
        const slots = availability({ unitId: source.unitId, date }).slots.filter((x) => x.bookable);
        const joined = slots.filter(
          (x) => (taken.get(x.startsAt) ?? C.APPOINTMENT_MAX_ITEMS) < C.APPOINTMENT_MAX_ITEMS,
        );
        const near = [...slots].sort(
          (a, b) => distance(a.time) - distance(b.time) || C.minutesOf(a.time) - C.minutesOf(b.time),
        );
        const slot = [...joined, ...near].find((x) => taken.has(x.startsAt) || x.available > 0);
        if (slot) {
          taken.set(slot.startsAt, (taken.get(slot.startsAt) ?? 0) + 1);
          return { date, time: slot.time, startsAt: slot.startsAt, available: slot.available };
        }
      }
      return "no_slot" as const;
    };
    const used = new Set<string>();
    const items: C.AppointmentSeriesDose[] = [];
    for (const item of source.items.filter((i) => i.status === "open")) {
      const group = groupOf(item.vaccine.id);
      if (!birth || !group) continue;
      const own = db.entitlements.find((e) => e.id === item.entitlementId);
      const pool = db.entitlements
        .filter(
          (e) =>
            e.status === "pending" &&
            e.id !== item.entitlementId &&
            e.vaccineId === item.vaccine.id &&
            e.soldUnitId === source.unitId &&
            e.beneficiary?.personId === source.patient.id,
        )
        .sort(
          (a, b) =>
            Number(b.saleItemId === own?.saleItemId) - Number(a.saleItemId === own?.saleItemId) ||
            a.doseIndex - b.doseIndex,
        );
      let last = source.date;
      for (let k = 0; k < C.APPOINTMENT_SERIES_MAX_DOSES; k += 1) {
        const next = C.seriesNextDose({ birthDate: birth, group, doses });
        if (!next) break;
        if (next.after > last) last = next.after;
        const from = next.dueFrom > C.addDays(last, 1) ? next.dueFrom : C.addDays(last, 1);
        const slot = find(from);
        const on = typeof slot === "object" ? slot.date : from;
        const payer = pool.find((e) => !used.has(e.id));
        if (payer) used.add(payer.id);
        const coverage = payer
          ? getCommerceStore(session).entitlements.find((dose) => dose.id === payer.id)?.package
          : null;
        items.push({
          sourceItemId: item.id,
          vaccine: { id: item.vaccine.id, name: item.vaccine.name },
          group,
          dose: next.dose,
          basis: "schedule",
          dueFrom: next.dueFrom,
          state: typeof slot === "object" ? "proposed" : slot,
          startsAt: typeof slot === "object" ? slot.startsAt : null,
          date: typeof slot === "object" ? slot.date : null,
          time: typeof slot === "object" ? slot.time : null,
          available: typeof slot === "object" ? slot.available : null,
          entitlementId: payer?.id ?? null,
          package: coverage ? { packageId: coverage.packageId, packageName: coverage.packageName } : null,
        });
        doses.push({ groups: [group], dose: next.dose, on });
        last = on;
      }
    }
    const key = (d: C.AppointmentSeriesDose) => `${d.date ?? d.dueFrom} ${d.time ?? ""}`;
    items.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    return C.AppointmentSeriesPlanSchema.parse({
      appointmentId: source.id,
      unitId: source.unitId,
      timezone: s.timezone,
      evaluatedOn: today,
      horizon,
      unavailable: birth ? null : "no_birth_date",
      items,
    });
  }
  /** (A2) O erro de um agendamento do lote, com o caminho `appointments.N.…` como a API. */
  function withinEntry(e: ProblemError, prefix: string): ProblemError {
    const info = C.problemCodeInfo(e.code);
    const errors = e.problem.errors?.length
      ? e.problem.errors
      : [{ path: "field" in info ? String(info.field) : "startsAt", message: info.message }];
    return new ProblemError(
      problemFromCode(e.code, {
        ...(e.problem.detail ? { detail: e.problem.detail } : {}),
        errors: errors.map((x) => ({ path: `${prefix}.${x.path}`, message: x.message })),
      }),
    );
  }
  /** (A5) As faltas e as presenças da pessoa nos últimos 12 meses, em todas as unidades do mock. */
  function attendanceOf(patientId: string, today: string): C.AppointmentAttendance {
    const since = C.attendanceSince(today);
    const mine = db.appointments.filter((a) => a.patient.id === patientId && a.date >= since && a.date <= today);
    const missed = mine.filter((a) => a.status === "no_show").map((a) => a.date);
    return {
      since,
      noShows: missed.length,
      attended: mine.filter((a) => a.status === "arrived" || a.status === "completed").length,
      lastNoShowOn: missed.sort().at(-1) ?? null,
    };
  }
  /** (A5) A falta já resolvida: outro horário depois dela, ou um contato depois da falta que encerra. */
  const noShowResolved = (a: C.AppointmentDetail) =>
    db.appointments.some(
      (b) =>
        b.id !== a.id &&
        b.patient.id === a.patient.id &&
        b.startsAt > a.startsAt &&
        b.status !== "cancelled" &&
        b.status !== "rescheduled",
    ) ||
    a.contacts.some(
      (c) => !!a.noShow && c.created.at > a.noShow.at && C.NO_SHOW_RESOLVING_OUTCOMES.includes(c.outcome),
    );
  const api: AppointmentsData = {
    async attendance(query) {
      const q = parse(C.AppointmentAttendanceQuerySchema, query);
      can("appointments.manage", q.unitId);
      if (!db.patients.some((p) => p.id === q.patientId)) return fail("resource.not_found");
      const unit = session.units.find((u) => u.id === q.unitId)!;
      return C.AppointmentPatientAttendanceSchema.parse({
        patientId: q.patientId,
        ...attendanceOf(q.patientId, C.localDateTimeOf(db.now(), unit.timezone).date),
      });
    },
    async occupancy(query) {
      const q = parse(C.AppointmentOccupancyQuerySchema, query);
      const s = schedule(q.unitId);
      const days: C.AppointmentOccupancyDay[] = [];
      for (let i = 0; i <= C.daysFrom(q.from, q.to); i += 1) {
        const date = C.addDays(q.from, i);
        const exception = db.exceptions.find((e) => e.unitId === q.unitId && e.date === date) ?? null;
        const taken = db.appointments.filter(
          (a) => a.unitId === q.unitId && a.date === date && C.APPOINTMENT_OCCUPYING_STATUSES.includes(a.status),
        );
        days.push({
          date,
          capacity: s.configured ? C.dayCapacity(s, date, exception) : 0,
          occupied: taken.length,
          confirmed: taken.filter((a) => a.confirmation).length,
        });
      }
      const sum = (k: "capacity" | "occupied" | "confirmed") => days.reduce((n, d) => n + d[k], 0);
      return C.AppointmentOccupancySchema.parse({
        unitId: q.unitId,
        timezone: s.timezone,
        from: q.from,
        to: q.to,
        configured: s.configured,
        capacity: sum("capacity"),
        occupied: sum("occupied"),
        confirmed: sum("confirmed"),
        occupancyRate: C.ratePercent(sum("occupied"), sum("capacity")),
        confirmationRate: C.ratePercent(sum("confirmed"), sum("occupied")),
        days,
      });
    },
    async nextDoses(query) {
      const q = parse(C.AppointmentNextDosesQuerySchema, query);
      can("appointments.manage", q.unitId);
      const patient = db.patients.find((p) => p.id === q.patientId);
      if (!patient) return fail("resource.not_found");
      const unit = session.units.find((u) => u.id === q.unitId)!;
      const evaluatedOn = C.localDateTimeOf(db.now(), unit.timezone).date;
      return C.AppointmentNextDosesSchema.parse({
        patientId: patient.id,
        evaluatedOn,
        unavailable: patient.birthDate ? null : "no_birth_date",
        items: patient.birthDate
          ? patient.nextDoses.map((dose) => ({
              ...dose,
              status: dose.dueFrom <= evaluatedOn ? "due" : "upcoming",
              vaccineIds: db.vaccines.filter((v) => v.active && v.cardGroup === dose.group).map((v) => v.id),
            }))
          : [],
      });
    },
    async schedule(unitId) {
      return copy(schedule(unitId));
    },
    async updateSchedule(unitId, input) {
      can("appointments.settings", unitId);
      const v = parse(C.UnitScheduleUpdateRequestSchema, input),
        current = schedule(unitId);
      if (v.version !== current.version) fail("resource.version_conflict");
      const next = C.UnitScheduleSchema.parse({
        ...current,
        ...v,
        configured: true,
        version: current.version + 1,
        updated: stamp(),
      });
      db.schedules = db.schedules.filter((s) => s.unitId !== unitId);
      db.schedules.push(next);
      return copy(next);
    },
    async exceptions(unitId, query) {
      can("appointments.read", unitId);
      const q = parse(C.ScheduleExceptionListQuerySchema, query);
      return copy({
        items: db.exceptions
          .filter((e) => e.unitId === unitId && e.date >= q.from && e.date <= q.to)
          .sort((a, b) => a.date.localeCompare(b.date)),
      });
    },
    async createException(unitId, input) {
      can("appointments.settings", unitId);
      const v = parse(C.ScheduleExceptionCreateRequestSchema, input);
      if (db.exceptions.some((e) => e.unitId === unitId && e.date === v.date))
        throw new ProblemError(
          problemFromCode("validation_failed", {
            errors: [{ path: "date", message: "Já existe uma exceção nesta data" }],
          }),
        );
      const times = C.slotTimesOf(schedule(unitId), v.date, v);
      const exception: C.ScheduleException = {
        ...v,
        id: id(),
        unitId,
        created: stamp(),
        affectedAppointments: db.appointments.filter(
          (a) => a.unitId === unitId && a.date === v.date && active(a) && !times.includes(a.time),
        ).length,
      };
      db.exceptions.push(exception);
      return copy(exception);
    },
    async removeException(unitId, exceptionId) {
      can("appointments.settings", unitId);
      if (!db.exceptions.some((e) => e.id === exceptionId && e.unitId === unitId)) fail("resource.not_found");
      db.exceptions = db.exceptions.filter((e) => e.id !== exceptionId);
    },
    async availability(query) {
      return copy(availability(parse(C.AppointmentAvailabilityQuerySchema, query)));
    },
    async list(query) {
      const q = parse(C.AppointmentListQuerySchema, query);
      can("appointments.read", q.unitId);
      return copy({
        items: db.appointments
          .filter(
            (a) => a.unitId === q.unitId && a.date >= q.from && a.date <= q.to && (!q.status || a.status === q.status),
          )
          .map((a) => ({ ...a, warnings: [] }))
          .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
        timezone: schedule(q.unitId).timezone,
      });
    },
    async get(id) {
      return copy({ ...get(id), warnings: [] });
    },
    async create(input) {
      return copy(create(input));
    },
    async seriesPlan(appointmentId) {
      return copy(seriesPlanOf(get(appointmentId)));
    },
    async createSeries(appointmentId, input) {
      const source = get(appointmentId);
      can("appointments.manage", source.unitId);
      if (!active(source)) fail("appointment.invalid_transition");
      const v = parse(C.AppointmentSeriesCreateRequestSchema, input);
      const created: C.AppointmentDetail[] = [];
      try {
        for (const [i, entry] of v.appointments.entries()) {
          try {
            if (Date.parse(entry.startsAt) <= Date.parse(source.startsAt))
              throw new ProblemError(
                problemFromCode("validation_failed", {
                  errors: [{ path: "startsAt", message: "Escolha um horário depois do agendamento de origem" }],
                }),
              );
            created.push(create({ ...entry, unitId: source.unitId, patientId: source.patient.id }));
          } catch (e) {
            throw e instanceof ProblemError ? withinEntry(e, `appointments.${String(i)}`) : e;
          }
        }
      } catch (e) {
        // Tudo ou nada, como a transação da API: desfaz os horários já criados do lote.
        for (const a of created) {
          release(a, "cancelled");
          db.appointments.splice(db.appointments.indexOf(a), 1);
        }
        throw e;
      }
      return copy({ items: created });
    },
    async reschedule(appointmentId, input) {
      const v = parse(C.AppointmentRescheduleRequestSchema, input),
        old = changing(appointmentId, v.version);
      const snapshot = copy({
        appointments: db.appointments,
        entitlements: db.entitlements,
        lots: db.lots,
        sequence: db.sequence,
      });
      const items = old.items
        .filter((i) => i.status === "open")
        .map((i) => (i.entitlementId ? { entitlementId: i.entitlementId } : { vaccineId: i.vaccine.id }));
      try {
        release(old, "rescheduled");
        old.status = "rescheduled";
        const next = create({
          unitId: old.unitId,
          patientId: old.patient.id,
          startsAt: v.startsAt,
          items,
          overbookReason: v.overbookReason,
        });
        next.rescheduledFromId = old.id;
        old.rescheduledToId = next.id;
        old.version++;
        return copy(next);
      } catch (e) {
        Object.assign(db, snapshot);
        throw e;
      }
    },
    async cancel(appointmentId, input) {
      const v = parse(C.AppointmentCancelRequestSchema, input),
        a = changing(appointmentId, v.version);
      release(a, "cancelled");
      a.status = "cancelled";
      a.cancelled = { ...stamp(), reason: v.reason };
      a.version++;
      return copy(a);
    },
    async checkIn(appointmentId, input) {
      const v = parse(C.AppointmentVersionRequestSchema, input),
        a = changing(appointmentId, v.version);
      if (a.date !== C.localDateTimeOf(db.now(), schedule(a.unitId).timezone).date)
        fail("appointment.invalid_transition", "A chegada é registrada no dia do horário.");
      a.status = "arrived";
      a.arrived = stamp();
      a.version++;
      reserve(a);
      a.messages.filter((m) => m.status === "queued").forEach((m) => (m.status = "cancelled"));
      return copy(a);
    },
    async noShow(appointmentId, input) {
      const v = parse(C.AppointmentVersionRequestSchema, input),
        a = changing(appointmentId, v.version);
      if (db.now().getTime() <= Date.parse(a.startsAt))
        fail("appointment.invalid_transition", "A falta só pode ser registrada depois do horário.");
      release(a, "no_show");
      a.status = "no_show";
      a.noShow = stamp();
      a.version++;
      return copy(a);
    },
    async followUp(query) {
      const q = parse(C.AppointmentFollowUpQuerySchema, query);
      can("appointments.read", q.unitId);
      const from = C.localDateTimeOf(db.now(), schedule(q.unitId).timezone).date,
        to = C.addDays(from, 7),
        noShowFrom = C.addDays(from, -C.APPOINTMENT_NO_SHOW_FOLLOW_UP_DAYS);
      const items: C.AppointmentFollowUpItem[] = [];
      // A5: as faltas dos últimos 7 dias ainda sem outro horário ("Faltou: remarcar"); a de hoje só amanhã.
      if (!q.reason || q.reason === "no_show")
        for (const a of db.appointments
          .filter(
            (a) =>
              a.unitId === q.unitId &&
              a.status === "no_show" &&
              a.date >= noShowFrom &&
              a.date < from &&
              !noShowResolved(a),
          )
          .sort((x, y) => (x.startsAt < y.startsAt ? -1 : 1))) {
          const last = a.contacts.at(-1);
          items.push({
            appointment: a,
            reasons: ["no_show"],
            contact: db.patients.find((p) => p.id === a.patient.id)?.contact ?? null,
            lastMessage: a.messages.at(-1) ?? null,
            lastContact: last ? { at: last.created.at, outcome: last.outcome, channel: last.channel } : null,
            attendance: attendanceOf(a.patient.id, from),
          });
        }
      for (const a of db.appointments.filter(
        (a) => a.unitId === q.unitId && changeable(a) && a.date >= from && a.date <= to,
      )) {
        const contact = db.patients.find((p) => p.id === a.patient.id)?.contact ?? null;
        const message = a.messages.filter((m) => m.template === "appointment_confirmation").at(-1) ?? null;
        const reasons: C.AppointmentFollowUpReason[] = [];
        if (a.rescheduleRequestedAt) reasons.push("reschedule_requested");
        // A1: com o canal desligado, hoje e amanhã ainda não confirmados vão para a recepção ligar.
        if (
          a.status === "scheduled" &&
          db.messaging === "disabled" &&
          C.daysFrom(from, a.date) <= 1 &&
          (!message || message.status === "queued" || message.status === "sending")
        )
          reasons.push("confirm_by_phone");
        else if (a.status === "scheduled") {
          if (message?.status === "failed") reasons.push("message_failed");
          else if (
            message?.status === "cancelled" &&
            ["no_whatsapp", "opted_out", "no_contact"].includes(message.errorCode ?? "")
          )
            reasons.push("no_whatsapp");
          else if (message?.reply === "other") reasons.push("unrecognized_reply");
          else if (message && ["sent", "delivered", "read"].includes(message.status) && !message.reply)
            reasons.push("no_reply");
          else if (
            !message &&
            C.daysFrom(from, a.date) <= 1 &&
            (!contact?.phones.some((p) => p.whatsapp) || contact.whatsappOptedOut)
          )
            reasons.push("no_whatsapp");
        }
        if (a.items.some((i) => i.status === "open" && !i.reservation)) reasons.push("no_stock");
        if (!availability({ unitId: q.unitId, date: a.date }).slots.some((s) => s.time === a.time))
          reasons.push("outside_schedule");
        if (reasons.length && (!q.reason || reasons.includes(q.reason))) {
          const last = a.contacts.at(-1);
          items.push({
            appointment: a,
            reasons,
            contact,
            lastMessage: message,
            lastContact: last ? { at: last.created.at, outcome: last.outcome, channel: last.channel } : null,
            attendance: attendanceOf(a.patient.id, from),
          });
        }
      }
      return copy({ items, messaging: db.messaging, from, to, noShowFrom });
    },
    async registerContact(appointmentId, input) {
      const v = parse(C.AppointmentContactCreateRequestSchema, input),
        a = get(appointmentId);
      can("appointments.manage", a.unitId);
      // A5: também sobre a falta, sem "Confirmou"; ali "Cancelou" quer dizer "não quer remarcar" e não muda o horário.
      const missed = a.status === "no_show";
      if (!changeable(a) && !missed) fail("appointment.invalid_transition");
      if (missed && !(C.NO_SHOW_CONTACT_OUTCOMES as readonly string[]).includes(v.outcome))
        fail("appointment.invalid_transition");
      const person = db.patients.find((p) => p.id === a.patient.id)?.contact;
      if (!person)
        return fail("appointment.invalid_transition", "Confira o contato ou o responsável legal no cadastro.");
      const c: C.AppointmentContact = {
        id: id(),
        appointmentId: a.id,
        contacted: { personId: person.personId, name: person.name, relation: person.relation },
        ...v,
        created: stamp(),
      };
      if (v.outcome === "confirmed") {
        a.status = "confirmed";
        a.confirmation = { at: db.now().toISOString(), via: v.channel };
        a.rescheduleRequestedAt = null;
        a.messages.filter((m) => m.status === "queued").forEach((m) => (m.status = "cancelled"));
      }
      if (v.outcome === "cancelled" && !missed) {
        release(a, "cancelled");
        a.status = "cancelled";
        a.cancelled = { ...stamp(), reason: "patient_request" };
      }
      if (v.outcome === "opted_out") {
        for (const p of db.patients) if (p.contact?.personId === person.personId) p.contact.whatsappOptedOut = true;
        for (const other of db.appointments.filter(
          (other) => db.patients.find((p) => p.id === other.patient.id)?.contact?.personId === person.personId,
        ))
          for (const m of other.messages.filter((m) => m.status === "queued")) {
            m.status = "cancelled";
            m.errorCode = "opted_out";
          }
      }
      a.contacts.push(c);
      a.version++;
      return copy(c);
    },
  };
  return api;
}
/** Test-only worker. Never sends a message; obeys the unit's sending window. */
export function processAppointmentsQueue(db: AppointmentsStore) {
  for (const a of db.appointments.filter(changeable)) {
    const s = db.schedules.find((s) => s.unitId === a.unitId);
    if (!s || !C.inMessageWindow(db.now(), s.timezone)) continue;
    const patient = db.patients.find((p) => p.id === a.patient.id);
    if (!patient?.active) continue;
    if (
      C.daysFrom(C.localDateTimeOf(db.now(), s.timezone).date, a.date) !== 1 ||
      a.messages.some((m) => m.template === "appointment_confirmation")
    )
      continue;
    const contact = patient.contact;
    // Canal desligado (como no ar até a contratação): a confirmação entra na fila e fica lá.
    if (db.messaging === "disabled") {
      a.messages.push(
        C.AppointmentMessageSchema.parse({
          id: appointmentMockId(db.sequence++),
          template: "appointment_confirmation",
          status: "queued",
          simulated: false,
          reply: null,
          errorCode: null,
          attempts: 0,
          createdAt: db.now().toISOString(),
          updatedAt: db.now().toISOString(),
        }),
      );
      continue;
    }
    const errorCode = !contact
      ? "no_contact"
      : contact.whatsappOptedOut
        ? "opted_out"
        : !contact.phones.some((p) => p.whatsapp)
          ? "no_whatsapp"
          : null;
    a.messages.push(
      C.AppointmentMessageSchema.parse({
        id: appointmentMockId(db.sequence++),
        template: "appointment_confirmation",
        status: errorCode ? "cancelled" : "sent",
        simulated: true,
        reply: null,
        errorCode,
        attempts: errorCode ? 0 : 1,
        createdAt: db.now().toISOString(),
        updatedAt: db.now().toISOString(),
      }),
    );
  }
}
