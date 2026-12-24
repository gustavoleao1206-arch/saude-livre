// API fictícia da Central de Vacinação (T-0105, ADR-0068), em memória, com as regras de acesso e de situação da API real.
// A sala por atendimento e a Visão geral da gestão (T-0111, ADR-0074) ficam em `room.ts`.
// Serve aos testes de componente (no lugar de `features/applications/center/data`) e aos E2E com mocks (e2e/support).
import * as C from "@sl/contracts";
import { z } from "zod";
import type { VaccinationCenterData } from "@/features/applications/center/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { pendingOfficialRecord } from "@/mocks/applications/data";
import { closeItem, createRoomMock, originOf } from "./room";
import { centerId, createCenterStore, plusDays, type CenterStore, type MockDose, type MockPerson } from "./store";

const fail = (code: C.ProblemCode): never => {
  throw new ProblemError(problemFromCode(code));
};
const field = (path: string, message: string): never => {
  throw new ProblemError(problemFromCode("validation_failed", { errors: [{ path, message }] }));
};
function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ProblemError(
    problemFromCode("validation_failed", {
      errors: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    }),
  );
}
const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const PAID: readonly C.SalePaymentStatus[] = ["paid", "partially_refunded"];
const PERIODS = C.VACCINATION_QUEUE_PERIODS;

export const centerStore = createCenterStore();
export function resetCenterStore(options?: Parameters<typeof createCenterStore>[0]) {
  Object.assign(centerStore, createCenterStore(options));
}

export function createVaccinationCenterMock(
  session: C.SessionContext,
  db: CenterStore = centerStore,
): VaccinationCenterData {
  const has = (permission: C.PermissionCode, unitId = session.activeUnitId) =>
    session.networkPermissions.includes(permission) ||
    (unitId === session.activeUnitId && session.permissions.includes(permission));
  const need = (ok: boolean) => {
    if (!ok) fail("access.forbidden");
  };
  const seesQueue = (unitId: string) =>
    has("applications.read", unitId) ||
    has("applications.write", unitId) ||
    (has("sales.read", unitId) && has("appointments.manage", unitId));
  const unitRef = (id: string) => ({ id, name: session.units.find((u) => u.id === id)?.name ?? "Outra unidade" });
  /** As unidades da consulta em que a pessoa tem a permissão; nenhuma: 403, como na API. */
  const unitsOf = (unitId: string | null, allowed: (unitId: string) => boolean) => {
    const units = session.units.map((u) => u.id).filter((id) => (unitId ? id === unitId : true) && allowed(id));
    need(units.length > 0);
    return units;
  };
  const zone = session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio";
  const today = () => C.localDateTimeOf(db.now(), zone).date;
  const nowIso = () => db.now().toISOString();
  const stamp = () => ({ at: nowIso(), userId: session.user.id, name: session.user.name });
  const registry = () => db.registries[session.user.id] ?? null;
  const newId = () => centerId(db.nextId++);
  const personOf = (id: string): MockPerson => db.people.find((p) => p.personId === id) ?? fail("resource.not_found");
  const personView = (p: MockPerson): C.VaccinationPerson => ({
    personId: p.personId,
    name: p.name,
    birthDate: p.birthDate,
    code: C.patientCode(p.personId),
  });
  const vaccineRef = (id: string) => {
    const v = db.vaccines.find((x) => x.id === id)!;
    return { id: v.id, name: v.name };
  };
  /** Repetir o pedido com a mesma chave devolve o que já foi gravado. */
  const once = <T>(key: string, write: () => T): T => {
    if (!db.done.has(key)) db.done.set(key, write());
    return structuredClone(db.done.get(key)) as T;
  };
  const activeForecast = (entitlementId: string) =>
    db.forecasts.find((f) => f.entitlementId === entitlementId && (f.status === "review" || f.status === "confirmed"));
  const forecastRef = (f: C.VaccinationForecast) => ({
    id: f.id,
    status: f.status as "review" | "confirmed",
    dueOn: f.dueOn,
    basis: f.basis,
  });
  const forecastView = (f: CenterStore["forecasts"][number]): C.VaccinationForecast =>
    C.VaccinationForecastSchema.parse(f);
  const queueUnit = (d: MockDose) => d.appointmentUnitId ?? d.soldUnitId;
  const companyOf = (unitId: string) => session.units.find((u) => u.id === unitId)?.legalEntityId;

  function blockAt(d: MockDose, unitId: string): C.VaccinationBlockCode | null {
    if (companyOf(d.soldUnitId) !== companyOf(unitId)) return "other_company";
    if (d.packageName && d.usableUntil && d.usableUntil < today()) return "past_deadline";
    if (d.packageName && !PAID.includes(d.payment)) return "package_unpaid";
    return null;
  }
  function doseView(d: MockDose): C.VaccinationDose {
    const forecast = activeForecast(d.entitlementId);
    const siblings = db.doses.filter((x) => x.saleNumber === d.saleNumber && x.vaccineId === d.vaccineId);
    const applied = siblings.filter((x) => x.status === "applied").length;
    let day: string | null = null;
    let dayBasis: C.VaccinationDayBasis | null = null;
    if (d.appointment) {
      day = C.localDateTimeOf(new Date(d.appointment.startsAt), zone).date;
      dayBasis = "appointment";
    } else if (forecast?.status === "confirmed" && forecast.dueOn) {
      day = forecast.dueOn;
      dayBasis = "forecast";
    } else if (d.immediate) {
      day = today();
      dayBasis = "sale";
    } else if (d.intervalDay) {
      day = d.intervalDay;
      dayBasis = "interval";
    }
    return C.VaccinationDoseSchema.parse({
      entitlementId: d.entitlementId,
      patient: personView(personOf(d.personId)),
      vaccine: vaccineRef(d.vaccineId),
      number: d.number,
      count: d.count,
      origin: { kind: d.packageName ? "package" : "single", packageName: d.packageName },
      originKind: originOf(d),
      packageBalance: d.packageName
        ? { total: siblings.length, applied, open: siblings.length - applied, cancelled: 0 }
        : null,
      unit: unitRef(queueUnit(d)),
      soldUnit: unitRef(d.soldUnitId),
      saleNumber: d.saleNumber,
      situation: d.reservedLotId ? "reserved" : d.appointment ? "scheduled" : "unscheduled",
      appointment: d.appointment,
      reservedLot: db.lots.find((l) => l.lotId === d.reservedLotId)?.lotNumber ?? null,
      day,
      dayBasis,
      undatedReason: day
        ? null
        : forecast?.status === "review"
          ? "review"
          : d.number > 1 && siblings.some((x) => x.number < d.number && x.status === "open")
            ? "after_previous"
            : "ready",
      waiting: d.appointment
        ? ["arrived", "in_service"].includes(d.appointment.status)
        : d.immediate && dayBasis === "sale",
      overdue: !d.appointment && !!day && day < today(),
      forecast: forecast ? forecastRef(forecast) : null,
      usableUntil: d.usableUntil,
      block: blockAt(d, queueUnit(d)),
      payment: has("sales.read", d.soldUnitId) ? d.payment : null,
    });
  }
  const open = (units: readonly string[]) =>
    db.doses.filter((d) => d.status === "open" && units.includes(queueUnit(d))).map(doseView);
  const inStatus = (d: C.VaccinationDose, status: C.VaccinationQueueStatus) =>
    status === "open" ||
    (status === "reserved"
      ? d.situation === "reserved"
      : status === "scheduled"
        ? d.appointment !== null
        : d.appointment === null);
  const inPeriod = (d: C.VaccinationDose, period: C.VaccinationQueuePeriod, from: string | null, to: string | null) => {
    if (period === "all") return true;
    if (period === "undated") return d.day === null;
    if (d.day === null) return false;
    if (period === "today") return d.day === today();
    if (period === "previous") return d.day < today();
    if (period === "next") return d.day > today();
    return d.day >= from! && d.day <= to!;
  };
  const statusCounts = (items: C.VaccinationDose[]): C.VaccinationStatusCounts => ({
    open: items.length,
    reserved: items.filter((d) => inStatus(d, "reserved")).length,
    scheduled: items.filter((d) => inStatus(d, "scheduled")).length,
    unscheduled: items.filter((d) => inStatus(d, "unscheduled")).length,
  });
  const periodCounts = (items: C.VaccinationDose[]) =>
    Object.fromEntries(
      PERIODS.map((p) => [p, items.filter((d) => inPeriod(d, p, null, null)).length]),
    ) as unknown as C.VaccinationPeriodCounts;
  const matches = (person: C.VaccinationPerson | null, search: string, saleNumber?: number) => {
    if (!search) return true;
    if (!person) return false;
    const digits = search.replace(/\D/g, "");
    return (
      fold(person.name).includes(fold(search)) ||
      person.code === search.toUpperCase() ||
      (saleNumber !== undefined && /^\d+$/.test(search) && String(saleNumber) === search) ||
      (digits.length === 11 && has("patients.read") && personOf(person.personId).cpf === digits)
    );
  };
  function paged<T>(items: T[], cursor: string | null, limit: number) {
    const start = cursor ? Number(cursor) : 0;
    const next = start + limit;
    return { items: items.slice(start, next), nextCursor: next < items.length ? String(next) : null };
  }

  /** A dose em aberto que vale na unidade pedida. */
  function openDose(entitlementId: string, unitId: string): MockDose {
    need(has("applications.write", unitId));
    const d = db.doses.find((x) => x.entitlementId === entitlementId && x.status === "open");
    if (!d || (queueUnit(d) !== unitId && blockAt(d, unitId) !== null)) return fail("resource.not_found");
    return d;
  }
  const vialExpired = (l: { openVial: C.ApplicationLotOption["openVial"] }) =>
    !!l.openVial && l.openVial.expiresAt <= nowIso();
  /**
   * O disponível desconta o que está reservado para outras doses. `late`: os lotes que só servem para a dose aplicada antes
   * de o frasco aberto vencer.
   */
  const eligibleLots = (d: MockDose, unitId: string, late = false): C.ApplicationLotOption[] =>
    db.lots
      .filter((l) => l.vaccineId === d.vaccineId && l.unitId === unitId && l.expiresOn >= today())
      .filter((l) => vialExpired(l) === late)
      .map((l) => {
        const others = db.doses.filter(
          (x) => x.status === "open" && x.reservedLotId === l.lotId && x.entitlementId !== d.entitlementId,
        ).length;
        return { ...l, availableDoses: l.availableDoses - others, reserved: d.reservedLotId === l.lotId };
      })
      .filter((l) => l.availableDoses > 0)
      .sort((a, b) => Number(b.reserved) - Number(a.reserved) || a.expiresOn.localeCompare(b.expiresOn))
      .map((l) => C.ApplicationLotOptionSchema.parse(l));

  const valid = (r: CenterStore["records"][number]) => r.application.reversed === null;
  const statusOf = (r: CenterStore["records"][number]): C.VaccinationRecordStatus =>
    valid(r) ? "valid" : db.records.some((x) => x.correctsId === r.application.id) ? "corrected" : "reversed";
  /** As aplicações com os filtros do Histórico: os números da sala e da Visão geral saem daqui também. */
  const applied = (units: readonly string[], v: Partial<C.VaccinationHistoryFilters>) =>
    db.records.filter((r) => {
      const a = r.application;
      const on = C.localDateTimeOf(new Date(a.applied.at), zone).date;
      const d = db.doses.find((y) => y.entitlementId === a.entitlementId);
      const status = v.status === undefined ? "valid" : v.status;
      return (
        units.includes(a.unit.id) &&
        (!status || statusOf(r) === status) &&
        (!v.from || on >= v.from) &&
        (!v.to || on <= v.to) &&
        (!v.personId || a.patient.personId === v.personId) &&
        (!v.vaccineId || a.vaccine.id === v.vaccineId) &&
        (!v.professionalId || a.applied.userId === v.professionalId) &&
        (!v.origin || (d ? originOf(d) : "private") === v.origin) &&
        (!v.payment || (!!d && (v.payment === "paid" ? PAID.includes(d.payment) : d.payment === v.payment))) &&
        (!v.lot || fold(a.lot.number).includes(fold(v.lot))) &&
        matches(personView(personOf(a.patient.personId)), v.search ?? "", a.saleNumber)
      );
    });
  const recordById = (id: string) =>
    db.records.find((r) => r.application.id === id && has("applications.read", r.application.unit.id)) ??
    fail("resource.not_found");
  const canReadText = (unitId: string) => has("applications.write", unitId) || has("applications.reverse", unitId);
  const reactionRow = (r: CenterStore["reactions"][number]): C.ReactionRow => ({
    id: r.id,
    applicationId: r.applicationId,
    patient: personView(personOf(r.personId)),
    vaccineName: r.vaccineName,
    lotNumber: r.lotNumber,
    appliedAt: r.appliedAt,
    unit: r.unit,
    onsetAt: r.onsetAt,
    severity: r.severity,
    status: r.status,
    followUpOn: r.followUpOn,
    followUpLate: !!r.followUpOn && r.status === "open" && r.followUpOn < today(),
    notification: r.notification,
    createdAt: r.createdAt,
  });
  const reactionDetail = (r: CenterStore["reactions"][number]): C.ReactionDetail => {
    const read = canReadText(r.unit.id);
    return C.ReactionDetailSchema.parse({
      ...reactionRow(r),
      entries: r.entries.map((e) => (read ? e : { ...e, description: null, conduct: null })),
      canReadText: read,
      canWrite: has("applications.write", r.unit.id) && r.unit.id === session.activeUnitId && !!registry(),
    });
  };
  function recordDetail(r: CenterStore["records"][number]): C.VaccinationRecordDetail {
    const a = r.application;
    const read = canReadText(a.unit.id);
    const next = db.records.find((x) => x.correctsId === a.id);
    const from = r.correctsId ? db.records.find((x) => x.application.id === r.correctsId) : undefined;
    const other = a.applied.userId !== session.user.id;
    const reverse = valid(r) && other && has("applications.reverse", a.unit.id);
    return C.VaccinationRecordDetailSchema.parse({
      application: a,
      patient: personView(personOf(a.patient.personId)),
      status: statusOf(r),
      recordedAt: r.recordedAt,
      backdated: r.backdateReason !== null,
      canReadText: read,
      backdateReason: read ? r.backdateReason : null,
      notes: read ? r.notes : null,
      guidance: read ? r.guidance : null,
      corrections: from
        ? [
            {
              fromId: from.application.id,
              toId: a.id,
              by: from.application.reversed!,
              reason: read ? from.application.reversed!.reason : null,
              changes: [
                ...(from.application.lot.number === a.lot.number
                  ? []
                  : [{ field: "lot", before: from.application.lot.number, after: a.lot.number }]),
                ...(from.application.site === a.site
                  ? []
                  : [
                      {
                        field: "site",
                        before: C.APPLICATION_SITE_LABELS[from.application.site],
                        after: C.APPLICATION_SITE_LABELS[a.site],
                      },
                    ]),
              ],
            },
          ]
        : [],
      currentId: next?.application.id ?? null,
      reactions: db.reactions.filter((x) => x.applicationId === a.id).map(reactionRow),
      permissions: {
        correct: reverse,
        reverse,
        react:
          valid(r) && has("applications.write", a.unit.id) && a.unit.id === session.activeUnitId && registry() !== null,
        forecast: has("applications.write", a.unit.id),
      },
    });
  }
  function returnsOf(units: readonly string[]): C.VaccinationReturn[] {
    const contracted = open(units)
      .filter((d) => d.patient && (d.day !== null || d.forecast || d.undatedReason === "review") && !d.waiting)
      .map((d): C.VaccinationReturn => ({
        key: d.entitlementId,
        entitlementId: d.entitlementId,
        patient: d.patient!,
        vaccine: d.vaccine,
        unit: d.unit,
        number: d.number,
        count: d.count,
        dose: null,
        day: d.day,
        dayBasis: d.dayBasis,
        overdue: d.overdue,
        appointment: d.appointment,
        forecast: d.forecast,
      }));
    const free = db.forecasts
      .filter(
        (f) => !f.entitlementId && (f.status === "review" || f.status === "confirmed") && units.includes(f.unit.id),
      )
      .map((f): C.VaccinationReturn => ({
        key: f.id,
        entitlementId: null,
        patient: personView(personOf(f.personId)),
        vaccine: f.vaccine,
        unit: f.unit,
        number: null,
        count: null,
        dose: f.dose,
        day: f.status === "confirmed" ? f.dueOn : null,
        dayBasis: f.status === "confirmed" ? "forecast" : null,
        overdue: f.status === "confirmed" && !!f.dueOn && f.dueOn < today(),
        appointment: null,
        forecast: forecastRef(f),
      }));
    return [...contracted, ...free].sort((a, b) => (a.day ?? "9999").localeCompare(b.day ?? "9999"));
  }
  const inView = (r: C.VaccinationReturn, view: C.VaccinationReturnView) =>
    view === "all" ||
    (view === "overdue"
      ? r.overdue
      : view === "scheduled"
        ? r.appointment !== null
        : view === "review"
          ? r.forecast?.status === "review"
          : !r.appointment && !r.overdue && r.day !== null);
  const entry = (
    seq: number,
    kind: C.ReactionEntryKind,
    status: C.ReactionStatus,
    v: z.output<typeof C.ReactionCreateRequestSchema> | z.output<typeof C.ReactionEntryRequestSchema>,
  ): C.ReactionEntry => ({
    seq,
    kind,
    status,
    onsetAt: v.onsetAt,
    severity: v.severity,
    followUpOn: v.followUpOn,
    notification: v.notification,
    notifiedOn: v.notifiedOn,
    notificationProtocol: v.notificationProtocol,
    description: v.description,
    conduct: v.conduct,
    recorded: stamp(),
    registry: registry()!,
  });

  return {
    ...createRoomMock({
      session,
      db,
      fail,
      parse,
      has,
      need,
      seesQueue,
      unitsOf,
      unitRef,
      vaccineRef,
      personOf,
      personView,
      queueUnit,
      blockAt,
      matches,
      valid,
      applied,
      returnsOf,
      today,
      nowIso,
      stamp,
      newId,
      once,
      paged,
    }),
    async summary(input) {
      const { unitId } = parse(C.VaccinationSummaryRequestSchema, input);
      const units = unitsOf(unitId, seesQueue);
      const items = open(units);
      const appliedToday = (ids: readonly string[]) =>
        db.records.filter(
          (r) =>
            valid(r) &&
            ids.includes(r.application.unit.id) &&
            C.localDateTimeOf(new Date(r.application.applied.at), zone).date === today(),
        ).length;
      const reading = units.filter((id) => has("applications.read", id));
      const reactions = db.reactions.filter((r) => reading.includes(r.unit.id) && r.status === "open");
      return C.VaccinationSummarySchema.parse({
        asOf: nowIso(),
        today: today(),
        unit: unitId ? unitRef(unitId) : null,
        indicators: {
          waiting: items.filter((d) => d.waiting).length,
          appliedToday: reading.length ? appliedToday(reading) : null,
          paidNotApplied: units.some((id) => has("sales.read", id))
            ? items.filter((d) => d.payment && PAID.includes(d.payment)).length
            : null,
          overdue: returnsOf(units).filter((r) => r.overdue).length,
        },
        status: statusCounts(items),
        period: periodCounts(items),
        forecastsToReview: returnsOf(units).filter((r) => inView(r, "review")).length,
        openReactions: reading.length ? reactions.length : null,
        reactionsToFollowUp: reading.length
          ? reactions.filter((r) => r.followUpOn && r.followUpOn <= today()).length
          : null,
        units: units.map((id) => {
          const own = items.filter((d) => d.unit.id === id);
          return {
            unit: unitRef(id),
            status: statusCounts(own),
            waiting: own.filter((d) => d.waiting).length,
            overdue: own.filter((d) => d.overdue).length,
            appliedToday: has("applications.read", id) ? appliedToday([id]) : null,
            canApply: has("applications.write", id),
          };
        }),
      });
    },
    async queue(input) {
      const v = parse(C.VaccinationQueueRequestSchema, input);
      const units = unitsOf(v.unitId, seesQueue);
      if (v.payment && !units.every((id) => has("sales.read", id))) fail("access.forbidden");
      const base = open(units).filter(
        (d) =>
          matches(d.patient, v.search, d.saleNumber) &&
          (!v.personId || d.patient?.personId === v.personId) &&
          (!v.entitlementId || d.entitlementId === v.entitlementId) &&
          (!v.vaccineId || d.vaccine.id === v.vaccineId) &&
          (!v.lot || fold(d.reservedLot ?? "").includes(fold(v.lot))) &&
          (!v.origin || d.origin.kind === v.origin) &&
          (!v.payment || (v.payment === "paid" ? !!d.payment && PAID.includes(d.payment) : d.payment === v.payment)) &&
          (!v.focus || (v.focus === "waiting" ? d.waiting : d.overdue)),
      );
      const period = (d: C.VaccinationDose) => inPeriod(d, v.period, v.from, v.to);
      const found = base
        .filter((d) => inStatus(d, v.status) && period(d))
        .sort(
          (a, b) =>
            Number(b.waiting) - Number(a.waiting) ||
            (a.day ?? "9999").localeCompare(b.day ?? "9999") ||
            (a.appointment?.startsAt ?? "9999").localeCompare(b.appointment?.startsAt ?? "9999"),
        );
      const elsewhere =
        v.search && v.unitId
          ? db.doses
              .filter((d) => d.status === "open" && queueUnit(d) !== v.unitId)
              .filter((d) => matches(personView(personOf(d.personId)), v.search))
              .map((d) => ({
                entitlementId: d.entitlementId,
                patient: personView(personOf(d.personId)),
                vaccine: vaccineRef(d.vaccineId),
                unit: unitRef(queueUnit(d)),
                block: blockAt(d, v.unitId!),
              }))
          : [];
      return C.VaccinationQueuePageSchema.parse({
        today: today(),
        ...paged(found, v.cursor, v.limit),
        counts: v.cursor
          ? null
          : {
              status: statusCounts(base.filter(period)),
              period: periodCounts(base.filter((d) => inStatus(d, v.status))),
            },
        elsewhere,
        elsewhereLimited: false,
      });
    },
    async dose(entitlementId, unitId) {
      const d = openDose(entitlementId, unitId);
      const p = personOf(d.personId);
      db.reads.push(`dose:${entitlementId}`);
      const lots = eligibleLots(d, unitId);
      const block = blockAt(d, unitId);
      const seesSale = has("sales.read", d.soldUnitId);
      return C.VaccinationDoseContextSchema.parse({
        dose: doseView(d),
        unit: unitRef(unitId),
        patient: { ...personView(p), isMinor: p.isMinor, guardians: p.guardians },
        alerts: db.reactions
          .filter((r) => r.personId === p.personId)
          .map((r) => ({ kind: "reaction", on: r.onsetAt.slice(0, 10), vaccineName: r.vaccineName })),
        sale: {
          number: d.saleNumber,
          soldAt: C.instantOf(plusDays(today(), d.immediate ? 0 : -3), "00:05", zone).toISOString(),
          buyer: seesSale ? p.name : null,
          financialResponsible: null,
          showsPeople: seesSale,
        },
        term: d.packageName ? "signed" : "not_required",
        history: db.records
          .filter((r) => valid(r) && r.application.patient.personId === p.personId)
          .map((r) => ({
            id: r.application.id,
            source: "application",
            vaccineName: r.application.vaccine.name,
            dose: r.application.dose,
            on: r.application.applied.at.slice(0, 10),
            place: r.application.unit.name,
            lotNumber: r.application.lot.number,
            sameSeries: r.application.vaccine.id === d.vaccineId,
          })),
        blocks: [
          ...(block ? [block] : []),
          ...(registry() ? [] : ["registry_missing"]),
          ...(p.isMinor && !p.guardians.length ? ["guardian_missing"] : []),
          ...(lots.length || eligibleLots(d, unitId, true).length ? [] : ["lot_empty"]),
        ],
        siblings: db.doses
          .filter((x) => x.status === "open" && x.personId === p.personId && x.entitlementId !== entitlementId)
          .filter((x) => queueUnit(x) === unitId)
          .map(doseView)
          .map((x) => ({
            entitlementId: x.entitlementId,
            vaccineName: x.vaccine.name,
            number: x.number,
            count: x.count,
            day: x.day,
            waiting: x.waiting,
            sameItem: x.saleNumber === d.saleNumber && x.vaccine.id === d.vaccineId,
          })),
        permissions: { backdate: has("applications.reverse", unitId), forecast: true },
      });
    },
    async options(entitlementId, unitId) {
      const d = openDose(entitlementId, unitId);
      const p = personOf(d.personId);
      return C.ApplicationOptionsSchema.parse({
        entitlementId,
        patient: {
          personId: p.personId,
          name: p.name,
          isMinor: p.isMinor,
          guardians: p.guardians.map((g) => ({ id: g.id, displayName: g.displayName })),
        },
        vaccine: db.vaccines.find((v) => v.id === d.vaccineId),
        lots: eligibleLots(d, unitId),
        lateLots: eligibleLots(d, unitId, true),
        screening: db.screening,
        previousDoses: db.records
          .filter((r) => valid(r) && r.application.patient.personId === p.personId)
          .filter((r) => r.application.vaccine.id === d.vaccineId)
          .map((r) => ({ dose: r.application.dose, appliedAt: r.application.applied.at })),
      });
    },
    async apply(input, key) {
      const v = parse(C.ApplicationCreateRequestSchema, input);
      need(has("applications.write", v.unitId));
      return once(key, () => {
        const d = db.doses.find((x) => x.entitlementId === v.entitlementId && x.status === "open");
        if (v.appointmentId) {
          const visit = db.attendances.find((x) => x.id === v.appointmentId);
          if (!visit || (d && visit.personId !== d.personId) || visit.unitId !== v.unitId)
            return fail("attendance.mismatch");
          if (visit.status !== "in_service") return fail("attendance.not_in_service");
          if ((visit.transfers.at(-1)?.to.id ?? visit.started?.userId) !== session.user.id)
            return fail("attendance.taken");
        }
        if (!d) return fail("application.entitlement_unavailable");
        if (blockAt(d, v.unitId) === "package_unpaid") return fail("application.package_not_paid");
        const by = registry();
        if (!by) return fail("application.registry_required");
        const p = personOf(d.personId);
        const guardian = p.guardians.find((g) => g.id === v.guardianId);
        if (p.isMinor && !guardian) return fail("application.guardian_required");
        if (v.screeningVersion !== db.screening.version) return fail("application.screening_outdated");
        const risks = db.screening.questions.filter((q) =>
          v.screening.some((a) => a.questionId === q.id && a.answer === q.riskAnswer),
        );
        if (risks.some((q) => q.blocking)) return fail("application.screening_blocked");
        if (risks.length && !v.riskConfirmation)
          return field("riskConfirmation", "Confirme a aplicação apesar da resposta de risco, com o motivo");
        const lots = eligibleLots(d, v.unitId);
        const listed = lots.find((l) => l.lotId === v.lotId);
        const lot =
          listed ??
          eligibleLots(d, v.unitId, true).find(
            (l) => l.lotId === v.lotId && !!v.appliedAt && v.appliedAt < l.openVial!.expiresAt,
          );
        if (!lot || (v.verifiedLot && v.verifiedLot.expiresOn !== lot.expiresOn))
          return fail("application.lot_unavailable");
        const outside = !!listed && listed.lotId !== lots[0]!.lotId;
        if (outside && !v.lotReason) return field("lotReason", "Informe o motivo para usar outro lote");
        const vaccine = db.vaccines.find((x) => x.id === d.vaccineId)!;
        const application = C.VaccineApplicationSchema.parse({
          id: newId(),
          patient: { personId: p.personId, name: p.name },
          guardian: guardian ? { personId: guardian.id, name: guardian.displayName } : null,
          unit: unitRef(v.unitId),
          vaccine: { id: vaccine.id, name: vaccine.name, cardGroup: vaccine.cardGroup },
          product: { id: lot.productId, tradeName: lot.tradeName, manufacturer: lot.manufacturer },
          lot: { id: lot.lotId, number: lot.lotNumber, expiresOn: lot.expiresOn },
          dose: v.dose,
          route: v.route,
          site: v.site,
          applied: { ...stamp(), at: v.appliedAt ?? nowIso() },
          vaccinatorRegistry: by,
          entitlementId: d.entitlementId,
          saleNumber: d.saleNumber,
          screeningVersion: v.screeningVersion,
          alerts: [...(risks.length ? ["screening_risk"] : []), ...(outside ? ["lot_outside_fefo"] : [])],
          reversed: null,
          productDiscarded: false,
          origin: { kind: d.packageName ? "package" : "single", packageName: d.packageName },
          officialRecord: pendingOfficialRecord(nowIso()),
        });
        // Só grava depois de todas as conferências, como a transação da API: uma dose, uma baixa.
        db.lots.find((l) => l.lotId === lot.lotId)!.availableDoses -= 1;
        Object.assign(d, { status: "applied", appointment: null, reservedLotId: null } satisfies Partial<MockDose>);
        closeItem(db, d.entitlementId, application.id, nowIso());
        for (const f of db.forecasts) if (f.entitlementId === d.entitlementId) f.status = "done";
        db.records.unshift({
          application,
          recordedAt: nowIso(),
          backdateReason: v.backdateReason,
          notes: v.notes,
          guidance: v.guidance,
          correctsId: null,
        });
        return application;
      });
    },
    async history(input) {
      const v = parse(C.VaccinationHistoryRequestSchema, input);
      const units = unitsOf(v.unitId, (id) => has("applications.read", id));
      if (v.payment && !units.every((id) => has("sales.read", id))) fail("access.forbidden");
      const found = applied(units, v);
      return C.VaccinationHistoryPageSchema.parse({
        today: today(),
        total: v.cursor ? null : found.length,
        ...paged(
          found.map((r) => ({
            applicationId: r.application.id,
            patient: personView(personOf(r.application.patient.personId)),
            vaccineName: r.application.vaccine.name,
            productName: r.application.product.tradeName,
            manufacturer: r.application.product.manufacturer,
            lotNumber: r.application.lot.number,
            dose: r.application.dose,
            appliedAt: r.application.applied.at,
            vaccinatorName: r.application.applied.name,
            unit: r.application.unit,
            origin: r.application.origin,
            status: statusOf(r),
            correction: r.correctsId !== null,
            official: r.application.officialRecord
              ? {
                  status: r.application.officialRecord.status,
                  environment: r.application.officialRecord.environment,
                }
              : null,
            reactions: db.reactions.filter((x) => x.applicationId === r.application.id).length,
          })),
          v.cursor,
          v.limit,
        ),
      });
    },
    async record(id) {
      const r = recordById(id);
      db.reads.push(`record:${id}`);
      return recordDetail(r);
    },
    async document(id, input) {
      parse(C.VaccinationDocumentRequestSchema, input);
      const r = recordById(id);
      if (!valid(r)) return fail("application.already_reversed");
      const unit = session.units.find((u) => u.id === r.application.unit.id)!;
      const next = db.forecasts
        .filter((f) => f.personId === r.application.patient.personId && f.status === "confirmed" && f.dueOn)
        .sort((a, b) => a.dueOn!.localeCompare(b.dueOn!))[0];
      db.reads.push(`document:${id}`);
      return C.VaccinationDocumentSchema.parse({
        application: r.application,
        patient: personView(personOf(r.application.patient.personId)),
        unit: { name: unit.name, legalName: unit.legalEntityName, cnpj: unit.legalEntityCnpj, address: null },
        guidance: r.guidance,
        nextDue: next ? { on: next.dueOn, vaccineName: next.vaccine.name } : null,
        issuedAt: nowIso(),
        issuedBy: session.user.name,
      });
    },
    async rectificationOptions(id) {
      const { application: a } = recordById(id);
      need(has("applications.reverse", a.unit.id));
      return C.RectificationOptionsSchema.parse({
        current: { lotId: a.lot.id, lotNumber: a.lot.number, expiresOn: a.lot.expiresOn },
        lots: db.lots.filter((l) => l.vaccineId === a.vaccine.id && l.unitId === a.unit.id && l.availableDoses > 0),
        earliest: C.instantOf(plusDays(today(), -400), "00:00", zone).toISOString(),
        officialEffect: !a.officialRecord ? null : a.officialRecord.status === "confirmed" ? "replace" : "first_send",
      });
    },
    async rectify(id, input, key) {
      const v = parse(C.ApplicationRectificationRequestSchema, input);
      const r = recordById(id);
      const a = r.application;
      need(has("applications.reverse", a.unit.id));
      return once(key, () => {
        if (!valid(r)) return fail("application.already_reversed");
        if (a.applied.userId === session.user.id) return fail("application.self_reversal");
        if (v.lotId === a.lot.id && v.dose === a.dose && v.site === a.site && v.appliedAt === a.applied.at)
          return fail("application.nothing_to_rectify");
        const lot = db.lots.find((l) => l.lotId === v.lotId);
        if (!lot || (lot.lotId !== a.lot.id && lot.availableDoses < 1))
          return fail("application.rectification_lot_unavailable");
        if (lot.lotId !== a.lot.id) {
          db.lots.find((l) => l.lotId === a.lot.id)!.availableDoses += 1;
          lot.availableDoses -= 1;
        }
        const fixed = C.VaccineApplicationSchema.parse({
          ...a,
          id: newId(),
          lot: { id: lot.lotId, number: lot.lotNumber, expiresOn: lot.expiresOn },
          dose: v.dose,
          site: v.site,
          applied: { ...a.applied, at: v.appliedAt },
          officialRecord: a.officialRecord ? pendingOfficialRecord(nowIso()) : null,
        });
        a.reversed = { ...stamp(), reason: v.reason };
        db.records.unshift({ ...r, application: fixed, recordedAt: nowIso(), correctsId: a.id });
        for (const x of db.reactions) if (x.applicationId === a.id) x.applicationId = fixed.id;
        return recordDetail(db.records[0]!);
      });
    },
    async reverse(id, input, key) {
      const v = parse(C.ApplicationReversalRequestSchema, input);
      const r = recordById(id);
      const a = r.application;
      need(has("applications.reverse", a.unit.id));
      return once(key, () => {
        if (!valid(r)) return fail("application.already_reversed");
        if (a.applied.userId === session.user.id) return fail("application.self_reversal");
        a.reversed = { ...stamp(), reason: v.reason };
        a.productDiscarded = v.doseOutcome === "discarded" || !!v.lossReason;
        // A dose usada ou em dúvida não volta ao disponível.
        if (v.doseOutcome === "returned" || (!v.doseOutcome && !v.lossReason))
          db.lots.find((l) => l.lotId === a.lot.id)!.availableDoses += 1;
        const d = db.doses.find((x) => x.entitlementId === a.entitlementId);
        if (d) d.status = "open";
        return a;
      });
    },
    async returns(input) {
      const v = parse(C.VaccinationReturnsRequestSchema, input);
      const base = returnsOf(unitsOf(v.unitId, seesQueue)).filter(
        (r) =>
          matches(r.patient, v.search) &&
          (!v.vaccineId || r.vaccine.id === v.vaccineId) &&
          (!v.from || (r.day !== null && r.day >= v.from)) &&
          (!v.to || (r.day !== null && r.day <= v.to)),
      );
      return C.VaccinationReturnsPageSchema.parse({
        today: today(),
        ...paged(
          base.filter((r) => inView(r, v.view)),
          v.cursor,
          v.limit,
        ),
        counts: v.cursor
          ? null
          : Object.fromEntries(C.VACCINATION_RETURN_VIEWS.map((w) => [w, base.filter((r) => inView(r, w)).length])),
      });
    },
    async suggestForecast(input) {
      const v = parse(C.VaccinationForecastSuggestionRequestSchema, input);
      need(has("applications.write", v.unitId));
      const d = db.doses.find((x) => x.entitlementId === v.entitlementId);
      const current = v.entitlementId ? activeForecast(v.entitlementId) : undefined;
      return C.VaccinationForecastSuggestionSchema.parse({
        options: d?.packageName
          ? [
              {
                basis: "package",
                dueOn: plusDays(today(), 30),
                dose: null,
                explanation: "30 dias depois da dose anterior, como no pacote contratado.",
                ruleVersion: null,
                canConfirm: true,
              },
            ]
          : [],
        reviewReasons: [
          ...(d && !d.packageName ? ["no_interval"] : []),
          ...(db.rules.approved ? [] : ["rules_not_approved"]),
        ],
        current: current ? forecastView(current) : null,
        canConfirm: registry() !== null,
      });
    },
    async saveForecast(input, key) {
      const v = parse(C.VaccinationForecastCreateRequestSchema, input);
      need(has("applications.write", v.unitId));
      return once(key, () => {
        const by = registry();
        if (v.confirm && !by) return fail("application.registry_required");
        const current = db.forecasts.find(
          (f) =>
            (f.status === "review" || f.status === "confirmed") &&
            f.personId === v.personId &&
            f.vaccine.id === v.vaccineId &&
            f.entitlementId === v.entitlementId,
        );
        if ((current?.id ?? null) !== v.replacesId) return fail("forecast.changed");
        if (current) Object.assign(current, { status: "superseded", ended: { ...stamp(), note: null } });
        const made: CenterStore["forecasts"][number] = {
          id: newId(),
          personId: v.personId,
          unit: unitRef(v.unitId),
          vaccine: vaccineRef(v.vaccineId),
          entitlementId: v.entitlementId,
          dose: v.dose,
          dueOn: v.dueOn,
          basis: v.basis,
          ruleVersion: v.basis === "schedule" ? db.rules.version : null,
          status: v.confirm ? "confirmed" : "review",
          note: v.note,
          created: stamp(),
          confirmed: v.confirm ? { ...stamp(), ...by! } : null,
          ended: null,
        };
        db.forecasts.unshift(made);
        return forecastView(made);
      });
    },
    async cancelForecast(id, input, key) {
      const v = parse(C.VaccinationForecastCancelRequestSchema, input);
      const f = db.forecasts.find((x) => x.id === id) ?? fail("resource.not_found");
      need(has("applications.write", f.unit.id));
      return once(key, () => {
        if (f.status !== "review" && f.status !== "confirmed") return fail("forecast.changed");
        Object.assign(f, { status: "cancelled", ended: { ...stamp(), note: v.reason } });
        return forecastView(f);
      });
    },
    async scheduleRules() {
      need(has("applications.read") || has("applications.write"));
      return C.ScheduleRulesSchema.parse({
        ...db.rules,
        decision: null,
        canDecide: session.networkPermissions.includes("stock.clinical.publish") && registry() !== null,
      });
    },
    async decideScheduleRules(input) {
      const v = parse(C.ScheduleRulesDecisionRequestSchema, input);
      need(session.networkPermissions.includes("stock.clinical.publish"));
      const by = registry();
      if (!by) return fail("application.registry_required");
      db.rules.approved = v.decision === "approved";
      return C.ScheduleRulesSchema.parse({
        ...db.rules,
        decision: { ...stamp(), kind: v.decision, note: v.note, registry: by },
        canDecide: true,
      });
    },
    async reactions(input) {
      const v = parse(C.ReactionQueryRequestSchema, input);
      const units = unitsOf(v.unitId, (id) => has("applications.read", id));
      const all = db.reactions.filter((r) => units.includes(r.unit.id)).map(reactionRow);
      const due = (r: C.ReactionRow) => r.status === "open" && !!r.followUpOn && r.followUpOn <= today();
      return C.ReactionPageSchema.parse({
        today: today(),
        ...paged(
          all.filter(
            (r) =>
              (!v.status || r.status === v.status) &&
              (!v.severity || r.severity === v.severity) &&
              (!v.followUpDue || due(r)) &&
              (!v.lot || fold(r.lotNumber).includes(fold(v.lot))) &&
              matches(r.patient, v.search),
          ),
          v.cursor,
          v.limit,
        ),
        counts: v.cursor
          ? null
          : {
              open: all.filter((r) => r.status === "open").length,
              closed: all.filter((r) => r.status === "closed").length,
              followUpDue: all.filter(due).length,
              serious: all.filter((r) => r.status === "open" && r.severity === "serious").length,
            },
      });
    },
    async reaction(id) {
      const r = db.reactions.find((x) => x.id === id) ?? fail("resource.not_found");
      need(has("applications.read", r.unit.id));
      db.reads.push(`reaction:${id}`);
      return reactionDetail(r);
    },
    async createReaction(input, key) {
      const v = parse(C.ReactionCreateRequestSchema, input);
      const { application: a } = recordById(v.applicationId);
      need(has("applications.write", a.unit.id));
      if (!registry()) return fail("application.registry_required");
      if (v.onsetAt < a.applied.at) return field("onsetAt", "O início não pode ser antes da aplicação");
      return once(key, () => {
        const made: CenterStore["reactions"][number] = {
          id: newId(),
          personId: a.patient.personId,
          applicationId: a.id,
          vaccineName: a.vaccine.name,
          lotNumber: a.lot.number,
          appliedAt: a.applied.at,
          unit: a.unit,
          onsetAt: v.onsetAt,
          severity: v.severity,
          status: "open",
          followUpOn: v.followUpOn,
          notification: v.notification,
          createdAt: nowIso(),
          entries: [entry(1, "report", "open", v)],
        };
        db.reactions.unshift(made);
        return reactionDetail(made);
      });
    },
    async addReactionEntry(id, input, key) {
      const v = parse(C.ReactionEntryRequestSchema, input);
      const r = db.reactions.find((x) => x.id === id) ?? fail("resource.not_found");
      need(has("applications.write", r.unit.id));
      if (!registry()) return fail("application.registry_required");
      return once(key, () => {
        const last = r.entries[0]!.seq;
        if (v.lastSeq !== last) return fail("reaction.changed");
        const status = v.kind === "closing" ? "closed" : v.kind === "reopening" ? "open" : r.status;
        r.entries.unshift(entry(last + 1, v.kind, status, v));
        Object.assign(r, {
          status,
          onsetAt: v.onsetAt,
          severity: v.severity,
          followUpOn: v.followUpOn,
          notification: v.notification,
        });
        return reactionDetail(r);
      });
    },
    async people(input) {
      const v = parse(C.VaccinationPeopleRequestSchema, input);
      unitsOf(v.unitId, (id) => has("applications.read", id) || has("applications.write", id));
      const found = db.people.map(personView).filter((p) => matches(p, v.search));
      return C.VaccinationPeopleSchema.parse({ items: found.slice(0, 20), more: found.length > 20 });
    },
    async person(id) {
      need(has("applications.read") || has("applications.write"));
      const p = personOf(id);
      db.reads.push(`person:${id}`);
      const units = session.units.map((u) => u.id).filter(seesQueue);
      const forecasts = db.forecasts.filter((f) => f.personId === id);
      return C.VaccinationPersonViewSchema.parse({
        patient: personView(p),
        contracted: open(units).filter((d) => d.patient?.personId === id),
        forecasts: forecasts.map(forecastView),
        timeline: [
          ...db.records
            .filter((r) => r.application.patient.personId === id)
            .map((r) => ({
              key: `a:${r.application.id}`,
              kind: valid(r) ? "applied" : statusOf(r) === "corrected" ? "corrected" : "reversed",
              at: r.application.applied.at,
              dayOnly: false,
              title: `${r.application.vaccine.name} · ${C.APPLICATION_DOSE_LABELS[r.application.dose]}`,
              detail: `Lote ${r.application.lot.number}`,
              unitName: r.application.unit.name,
              applicationId: r.application.id,
              reactionId: null,
            })),
          ...db.reactions
            .filter((r) => r.personId === id)
            .map((r) => ({
              key: `r:${r.id}`,
              kind: "reaction",
              at: r.onsetAt,
              dayOnly: false,
              title: r.vaccineName,
              detail: C.REACTION_SEVERITY_LABELS[r.severity],
              unitName: r.unit.name,
              applicationId: r.applicationId,
              reactionId: r.id,
            })),
          ...forecasts.map((f) => ({
            key: `f:${f.id}`,
            kind: f.ended ? "forecast_ended" : "forecast",
            at: f.created.at,
            dayOnly: false,
            title: f.vaccine.name,
            detail: C.VACCINATION_FORECAST_STATUS_LABELS[f.status],
            unitName: f.unit.name,
            applicationId: null,
            reactionId: null,
          })),
        ].sort((a, b) => b.at.localeCompare(a.at)),
      });
    },
    async card(id) {
      need(has("applications.read"));
      const p = personOf(id);
      const applications = db.records.map((r) => r.application).filter((a) => a.patient.personId === id);
      return C.VaccinationRecordSchema.parse({
        applications,
        externalDoses: [],
        status: C.vaccinationStatus({
          birthDate: p.birthDate,
          today: today(),
          doses: applications
            .filter((a) => !a.reversed)
            .map((a) => ({
              groups: a.vaccine.cardGroup ? [a.vaccine.cardGroup] : [],
              dose: a.dose,
              on: a.applied.at.slice(0, 10),
            })),
        }),
      });
    },
  };
}
