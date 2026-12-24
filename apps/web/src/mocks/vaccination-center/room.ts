// API fictícia da sala por atendimento e da Visão geral (T-0111, ADR-0074), com as mesmas regras da API real: ordem da fila,
// etapas, quem assume, versão, contagens com e sem filtro e métricas da gestão. Ver `data.ts`.
import * as C from "@sl/contracts";
import type { VaccinationCenterData } from "@/features/applications/center/data";
import { plusDays, type CenterStore, type MockAttendance, type MockDose, type MockPerson } from "./store";

type RoomApi = Pick<
  VaccinationCenterData,
  | "room"
  | "attendance"
  | "transfer"
  | "outcome"
  | "professionals"
  | "overview"
  | "revenue"
  | "checkIn"
  | "start"
  | "complete"
  | "leave"
  | "walkIn"
>;
type StoredRecord = CenterStore["records"][number];
/** O que as duas partes da API fictícia compartilham. */
export interface RoomContext {
  session: C.SessionContext;
  db: CenterStore;
  fail: (code: C.ProblemCode) => never;
  parse: <S extends import("zod").ZodType>(schema: S, value: unknown) => import("zod").output<S>;
  has: (permission: C.PermissionCode, unitId?: string) => boolean;
  need: (ok: boolean) => void;
  seesQueue: (unitId: string) => boolean;
  unitsOf: (unitId: string | null, allowed: (unitId: string) => boolean) => string[];
  unitRef: (id: string) => { id: string; name: string };
  vaccineRef: (id: string) => { id: string; name: string };
  personOf: (id: string) => MockPerson;
  personView: (p: MockPerson) => C.VaccinationPerson;
  queueUnit: (d: MockDose) => string;
  blockAt: (d: MockDose, unitId: string) => C.VaccinationBlockCode | null;
  matches: (person: C.VaccinationPerson | null, search: string, saleNumber?: number) => boolean;
  valid: (r: StoredRecord) => boolean;
  /** O histórico com os mesmos filtros: a sala, o Histórico e a Visão geral contam igual. */
  applied: (units: readonly string[], filters: Partial<C.VaccinationHistoryFilters>) => StoredRecord[];
  returnsOf: (units: readonly string[]) => C.VaccinationReturn[];
  today: () => string;
  nowIso: () => string;
  stamp: () => C.PersonStamp;
  newId: () => string;
  once: <T>(key: string, write: () => T) => T;
  paged: <T>(items: T[], cursor: string | null, limit: number) => { items: T[]; nextCursor: string | null };
}

const PAID: readonly C.SalePaymentStatus[] = ["paid", "partially_refunded"];
const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const minutes = (from: string | null | undefined, to: string) =>
  from ? Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 60_000)) : null;
export const originOf = (d: MockDose): C.VaccinationOrigin =>
  d.packageName ? "package" : d.company ? "company" : "private";

/** A dose foi aplicada dentro de um atendimento: marca o item e, sem outra em aberto, conclui, como a API. */
export function closeItem(db: CenterStore, entitlementId: string, applicationId: string, at: string) {
  const a = db.attendances.find(
    (x) =>
      ["scheduled", "confirmed", "arrived", "in_service"].includes(x.status) &&
      x.items.some((i) => i.entitlementId === entitlementId && i.status === "open"),
  );
  if (!a) return;
  Object.assign(
    a.items.find((i) => i.entitlementId === entitlementId)!,
    { status: "applied", applicationId },
  );
  a.version += 1;
  if (!a.items.some((i) => i.status === "open")) Object.assign(a, { status: "completed", finishedAt: at });
}

export function createRoomMock(x: RoomContext): RoomApi {
  const { db, session } = x;
  const doseOf = (id: string) => db.doses.find((d) => d.entitlementId === id)!;
  const holder = (a: MockAttendance) =>
    a.transfers.at(-1)?.to ?? (a.started?.userId ? { id: a.started.userId, name: a.started.name } : null);
  const localDay = (iso: string) => C.localDateTimeOf(new Date(iso), session.units[0]!.timezone).date;
  /** Encerrado em outro dia, pela rotina da noite: não mede o atendimento. */
  const endedLater = (a: MockAttendance) =>
    !!a.started && !!a.finishedAt && localDay(a.started.at) !== localDay(a.finishedAt);
  const stageOf = (a: MockAttendance): C.VaccinationAttendance["stage"] | null =>
    a.status === "arrived"
      ? "waiting"
      : a.status === "in_service"
        ? "in_service"
        : a.status === "scheduled" || a.status === "confirmed"
          ? localDay(a.startsAt) === x.today()
            ? "expected"
            : null
          : "done";
  const sees = (id: string) => {
    const a = db.attendances.find((v) => v.id === id && x.seesQueue(v.unitId));
    return a ?? x.fail("resource.not_found");
  };

  function view(a: MockAttendance): C.VaccinationAttendance {
    const now = a.finishedAt ?? x.nowIso();
    const by = holder(a);
    return C.VaccinationAttendanceSchema.parse({
      key: a.id,
      appointmentId: a.id,
      code: C.attendanceCode(a.id),
      version: a.version,
      stage: stageOf(a) ?? "expected",
      status: a.status,
      kind: a.kind,
      patient: x.personView(x.personOf(a.personId)),
      unit: x.unitRef(a.unitId),
      startsAt: a.slotted ? a.startsAt : null,
      arrivedAt: a.arrived?.at ?? null,
      startedAt: a.started?.at ?? null,
      finishedAt: a.finishedAt,
      waitMinutes: minutes(a.arrived?.at, a.started?.at ?? now),
      serviceMinutes: endedLater(a) ? null : minutes(a.started?.at, now),
      professional: by,
      mine: by?.id === session.user.id,
      doses: a.items.map((i) => {
        const record = db.records.find((r) => r.application.id === i.applicationId);
        const live = record && db.records.find((r) => x.valid(r) && r.application.entitlementId === i.entitlementId);
        return {
          ...doseView(doseOf(i.entitlementId), a.unitId),
          status: i.status === "applied" && !live ? "reversed" : i.status,
          applicationId: (live ?? record)?.application.id ?? null,
        };
      }),
    });
  }
  const doseView = (d: MockDose, unitId: string): C.VaccinationAttendanceDose => ({
    entitlementId: d.entitlementId,
    vaccine: x.vaccineRef(d.vaccineId),
    number: d.number,
    count: d.count,
    origin: originOf(d),
    packageName: d.packageName,
    saleNumber: d.saleNumber,
    status: d.status === "open" ? "open" : "applied",
    applicationId: null,
    reservedLot: d.status === "open" ? (db.lots.find((l) => l.lotId === d.reservedLotId)?.lotNumber ?? null) : null,
    block: d.status === "open" ? x.blockAt(d, unitId) : null,
    payment: x.has("sales.read", d.soldUnitId) ? d.payment : null,
  });
  type Filters = Partial<C.VaccinationRoomFilters>;
  const doseFits = (d: MockDose, v: Filters) =>
    (!v.vaccineId || d.vaccineId === v.vaccineId) &&
    (!v.lot || fold(db.lots.find((l) => l.lotId === d.reservedLotId)?.lotNumber ?? "").includes(fold(v.lot))) &&
    (!v.origin || originOf(d) === v.origin) &&
    (!v.payment || (v.payment === "paid" ? PAID.includes(d.payment) : d.payment === v.payment));
  const fits = (a: MockAttendance, v: Filters) =>
    (!v.search ||
      a.items.some((i) =>
        x.matches(x.personView(x.personOf(a.personId)), v.search!, doseOf(i.entitlementId).saleNumber),
      )) &&
    a.items.some((i) => doseFits(doseOf(i.entitlementId), v)) &&
    (!v.professionalId || ["waiting", "expected"].includes(stageOf(a) ?? "") || holder(a)?.id === v.professionalId);
  const order = (a: MockAttendance) =>
    a.status === "arrived"
      ? C.queueKeyOf({ slotted: a.slotted, startsAt: a.startsAt, arrivedAt: a.arrived?.at ?? null })
      : Date.parse(a.started?.at ?? a.startsAt);
  const inStage = (units: readonly string[], stage: C.VaccinationAttendance["stage"]) =>
    db.attendances
      .filter((a) => units.includes(a.unitId) && stageOf(a) === stage)
      .sort((a, b) => order(a) - order(b) || a.id.localeCompare(b.id));
  const startedIn = (units: readonly string[], from: string, to: string) =>
    db.attendances
      .filter((a) => units.includes(a.unitId) && a.started && localDay(a.started.at) >= from)
      .filter((a) => localDay(a.started!.at) <= to)
      .sort((a, b) => b.started!.at.localeCompare(a.started!.at));
  /** O atendimento que a pessoa já tem hoje na unidade, o mais adiantado. */
  const presentToday = (personId: string, unitId: string) =>
    (["in_service", "waiting", "expected"] as const)
      .flatMap((stage) => inStage([unitId], stage))
      .find((a) => a.personId === personId);
  /** Compra de hoje para aplicar na hora, fora de qualquer atendimento: uma linha por pessoa e unidade. */
  function purchases(units: readonly string[], v: Filters) {
    const groups = new Map<string, MockDose[]>();
    for (const d of db.doses)
      if (d.status === "open" && d.immediate && !d.appointment && units.includes(d.soldUnitId)) {
        const key = `${d.personId}:${d.soldUnitId}`;
        groups.set(key, [...(groups.get(key) ?? []), d]);
      }
    return [...groups]
      .filter(([, list]) =>
        list.some(
          (d) => doseFits(d, v) && x.matches(x.personView(x.personOf(d.personId)), v.search ?? "", d.saleNumber),
        ),
      )
      .map(([key, list]): C.VaccinationAttendance => {
        const visit = presentToday(list[0]!.personId, list[0]!.soldUnitId);
        return {
          key,
          appointmentId: visit?.id ?? null,
          code: visit ? C.attendanceCode(visit.id) : null,
          version: null,
          stage: "purchase",
          status: visit?.status ?? null,
          kind: null,
          patient: x.personView(x.personOf(list[0]!.personId)),
          unit: x.unitRef(list[0]!.soldUnitId),
          startsAt: null,
          arrivedAt: null,
          startedAt: null,
          finishedAt: null,
          waitMinutes: null,
          serviceMinutes: null,
          professional: null,
          mine: false,
          doses: list.map((d) => doseView(d, d.soldUnitId)),
        };
      });
  }
  const clinical = (units: readonly string[]) =>
    units.filter((id) => x.has("applications.read", id) || x.has("applications.write", id));
  const counts = (units: readonly string[], v: Filters): C.VaccinationRoomCounts => ({
    waiting: inStage(units, "waiting").filter((a) => fits(a, v)).length,
    in_service: inStage(units, "in_service").filter((a) => fits(a, v)).length,
    expected: inStage(units, "expected").filter((a) => fits(a, v)).length,
    purchase: purchases(units, v).length,
    applied: clinical(units).length
      ? x.applied(clinical(units), {
          from: x.today(),
          to: x.today(),
          search: v.search ?? "",
          vaccineId: v.vaccineId ?? null,
          lot: v.lot ?? "",
          origin: v.origin ?? null,
          payment: v.payment ?? null,
          professionalId: v.professionalId ?? null,
        }).length
      : null,
  });

  function detail(a: MockAttendance): C.VaccinationAttendanceDetail {
    const p = x.personOf(a.personId);
    const seen = view(a);
    const can = (code: C.PermissionCode) => x.has(code, a.unitId);
    const attends = can("appointments.attend");
    const reads = can("applications.read") || can("applications.write");
    const sales = new Map<string, MockDose>();
    for (const i of a.items) {
      const d = doseOf(i.entitlementId);
      const key = `${d.saleNumber}:${d.packageName ?? ""}`;
      if (!sales.has(key)) sales.set(key, d);
    }
    return C.VaccinationAttendanceDetailSchema.parse({
      asOf: x.nowIso(),
      attendance: seen,
      patient: { ...x.personView(p), isMinor: p.isMinor, guardians: p.isMinor && reads ? p.guardians : [] },
      alerts: reads
        ? db.reactions
            .filter((r) => r.personId === p.personId)
            .map((r) => ({ kind: "reaction", on: r.onsetAt.slice(0, 10), vaccineName: r.vaccineName }))
        : null,
      sales: [...sales.values()].map((d) => {
        const shows = x.has("sales.read", d.soldUnitId);
        // A compra da criança é do responsável: comprador e paciente são pessoas diferentes.
        const buyer = p.guardians[0]?.displayName ?? p.name;
        return {
          number: d.saleNumber,
          soldAt: C.instantOf(plusDays(x.today(), -3), "00:05", session.units[0]!.timezone).toISOString(),
          unit: x.unitRef(d.soldUnitId),
          packageName: d.packageName,
          term: d.packageName ? "signed" : "not_required",
          buyer: shows ? (d.company ? "Empresa Exemplo Ltda" : buyer) : null,
          financialResponsible: null,
          showsPeople: shows,
        };
      }),
      purchases:
        localDay(a.startsAt) === x.today()
          ? db.doses
              .filter((v) => v.personId === a.personId && v.soldUnitId === a.unitId)
              .filter((v) => v.status === "open" && v.immediate && !v.appointment)
              .map((v) => doseView(v, a.unitId))
          : [],
      arrived: a.arrived,
      started: a.started,
      transfers: a.transfers,
      permissions: {
        checkIn: seen.stage === "expected" && can("appointments.manage"),
        start: seen.stage === "waiting" && attends && can("applications.write"),
        transfer: seen.stage === "in_service" && !seen.mine && attends && can("applications.write"),
        apply: seen.stage === "in_service" && seen.mine && can("applications.write"),
        complete: seen.stage === "in_service" && attends,
        leave: seen.stage === "waiting" && attends,
      },
    });
  }
  /** Uma mudança da agenda: só na situação certa e com a versão da tela. */
  function move(
    id: string,
    version: number,
    from: readonly MockAttendance["status"][],
    permission: C.PermissionCode,
    change: (a: MockAttendance) => Partial<MockAttendance>,
  ) {
    const a = db.attendances.find((v) => v.id === id) ?? x.fail("resource.not_found");
    x.need(x.has(permission, a.unitId));
    if (!from.includes(a.status)) x.fail("appointment.invalid_transition");
    if (a.version !== version) x.fail("resource.version_conflict");
    Object.assign(a, change(a), { version: a.version + 1 });
    for (const i of a.items) {
      const d = doseOf(i.entitlementId);
      if (["arrived", "in_service"].includes(a.status)) d.appointment!.status = a.status as "arrived";
      else if (i.status === "open") {
        // Encerrar ou sair não consome: a dose volta a esperar uma data.
        i.status = "released";
        Object.assign(d, { appointment: null, appointmentUnitId: null, reservedLotId: null });
      }
    }
  }

  const numbersOf = (units: readonly string[], v: C.VaccinationOverviewFilters): C.VaccinationOverviewNumbers => {
    const own = { vaccineId: v.vaccineId, professionalId: v.professionalId };
    const doses = db.doses.filter(
      (d) => d.status === "open" && units.includes(x.queueUnit(d)) && (!v.vaccineId || d.vaccineId === v.vaccineId),
    );
    const sales = units.filter((id) => x.has("sales.read", id));
    const reads = clinical(units);
    const begun = startedIn(units, v.from, v.to).filter((a) => fits(a, own));
    const timed = begun.filter((a) => a.arrived);
    const waits = timed.reduce((n, a) => n + minutes(a.arrived!.at, a.started!.at)!, 0);
    const money = entries(units, v);
    return {
      waiting: inStage(units, "waiting").filter((a) => fits(a, { vaccineId: v.vaccineId })).length,
      inService: inStage(units, "in_service").filter((a) => fits(a, { vaccineId: v.vaccineId })).length,
      appliedToday: reads.length ? x.applied(reads, { ...own, from: x.today(), to: x.today() }).length : null,
      paidNotApplied: sales.length
        ? doses.filter((d) => PAID.includes(d.payment) && sales.includes(d.soldUnitId)).length
        : null,
      overdue: x.returnsOf(units).filter((r) => r.overdue && (!v.vaccineId || r.vaccine.id === v.vaccineId)).length,
      open: doses.length,
      applied: reads.length ? x.applied(reads, { ...own, from: v.from, to: v.to }).length : null,
      wait: {
        averageMinutes: timed.length ? Math.round(waits / timed.length) : null,
        measured: timed.length,
        withoutArrival: begun.length - timed.length,
      },
      revenue: { amount: (money.length * Number(db.price)).toFixed(2), doses: money.length },
    };
  };
  /** Um lançamento por dose aplicada, na unidade que vendeu. */
  const entries = (units: readonly string[], v: Pick<C.VaccinationOverviewFilters, "from" | "to"> & Filters) =>
    x
      .applied(
        session.units.map((u) => u.id),
        {
          from: v.from,
          to: v.to,
          vaccineId: v.vaccineId ?? null,
          professionalId: v.professionalId ?? null,
        },
      )
      .filter((r) => units.includes(soldUnitOf(r)));
  const soldUnitOf = (r: StoredRecord) =>
    db.doses.find((d) => d.entitlementId === r.application.entitlementId)?.soldUnitId ?? r.application.unit.id;

  return {
    async room(input) {
      const v = x.parse(C.VaccinationRoomRequestSchema, input);
      const units = x.unitsOf(v.unitId, x.seesQueue);
      if (v.payment && !units.some((id) => x.has("sales.read", id))) x.fail("access.forbidden");
      const narrowed = !!(v.search || v.vaccineId || v.lot || v.origin || v.payment || v.professionalId);
      const found =
        v.stage === "purchase"
          ? purchases(units, v)
          : (v.stage === "started" ? startedIn(units, v.from!, v.to!) : inStage(units, v.stage))
              .filter((a) => fits(a, v))
              .map(view);
      const active = v.unitId ?? session.activeUnitId;
      const first = active && units.includes(active) ? inStage([active], "waiting")[0] : undefined;
      return C.VaccinationRoomPageSchema.parse({
        asOf: x.nowIso(),
        today: x.today(),
        ...x.paged(found, v.cursor, v.limit),
        total: v.cursor ? null : found.length,
        counts: v.cursor ? null : counts(units, {}),
        matches: v.cursor || !narrowed ? null : counts(units, v),
        next:
          first && !v.cursor
            ? {
                appointmentId: first.id,
                unit: x.unitRef(first.unitId),
                patient: x.personView(x.personOf(first.personId)),
                inResults: fits(first, v),
              }
            : null,
      });
    },
    async attendance(id) {
      const a = sees(id);
      db.reads.push(`attendance:${id}`);
      return detail(a);
    },
    async transfer(id, input, key) {
      const v = x.parse(C.AttendanceTransferRequestSchema, input);
      const a = sees(id);
      x.need(x.has("appointments.attend", a.unitId) && x.has("applications.write", a.unitId));
      return x.once(key, () => {
        if (a.status !== "in_service") x.fail("attendance.not_in_service");
        const from = holder(a)!;
        if (from.id !== session.user.id) {
          if (a.version !== v.version) x.fail("resource.version_conflict");
          a.transfers.push({
            at: x.nowIso(),
            from,
            to: { id: session.user.id, name: session.user.name },
            reason: v.reason,
          });
          a.version += 1;
        }
        return detail(a);
      });
    },
    async outcome(entitlementId, unitId) {
      x.need(x.has("applications.write", unitId));
      const d = db.doses.find((v) => v.entitlementId === entitlementId) ?? x.fail("resource.not_found");
      const r = db.records.find((v) => x.valid(v) && v.application.entitlementId === entitlementId);
      return C.VaccinationDoseOutcomeSchema.parse({
        entitlementId,
        state: r ? "applied" : d.status === "open" ? "open" : "closed",
        application: r
          ? {
              id: r.application.id,
              appliedAt: r.application.applied.at,
              recordedAt: r.recordedAt,
              vaccinatorName: r.application.applied.name,
              lotNumber: r.application.lot.number,
              mine: r.application.applied.userId === session.user.id,
            }
          : null,
      });
    },
    async professionals() {
      const units = session.units.map((u) => u.id).filter(x.seesQueue);
      x.need(units.length > 0);
      const found = new Map<string, string>();
      for (const r of db.records)
        if (r.application.applied.userId) found.set(r.application.applied.userId, r.application.applied.name);
      for (const a of db.attendances) {
        const by = holder(a);
        if (by) found.set(by.id, by.name);
      }
      return C.VaccinationProfessionalsSchema.parse({
        items: [...found].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
      });
    },
    async overview(input) {
      const v = x.parse(C.VaccinationOverviewRequestSchema, input);
      const units = x.unitsOf(v.unitId, (id) => x.has("dashboard.management.read", id));
      const reads = clinical(units);
      const own = { vaccineId: v.vaccineId, professionalId: v.professionalId };
      const people = new Map<string, { name: string; applied: number; people: Set<string> }>();
      for (const r of x.applied(reads, { ...own, from: v.from, to: v.to })) {
        const { userId, name } = r.application.applied;
        const entry = people.get(userId!) ?? { name, applied: 0, people: new Set<string>() };
        entry.applied += 1;
        entry.people.add(r.application.patient.personId);
        people.set(userId!, entry);
      }
      const finished = startedIn(units, v.from, v.to).filter((a) => a.status === "completed" && !endedLater(a));
      return C.VaccinationOverviewSchema.parse({
        asOf: x.nowIso(),
        today: x.today(),
        from: v.from,
        to: v.to,
        total: numbersOf(units, v),
        units: units.map((id) => ({
          ...numbersOf([id], v),
          unit: x.unitRef(id),
          official: x.has("applications.read", id)
            ? {
                enabled: false,
                pending: db.records.filter(
                  (r) => r.application.unit.id === id && r.application.officialRecord?.status === "pending",
                ).length,
                errors: 0,
                review: 0,
                late: 0,
              }
            : null,
        })),
        professionals: reads.length
          ? [...people]
              .map(([id, p]) => {
                const mine = finished.filter((a) => holder(a)?.id === id);
                const total = mine.reduce((n, a) => n + minutes(a.started!.at, a.finishedAt!)!, 0);
                return {
                  professional: { id, name: p.name },
                  applied: p.applied,
                  people: p.people.size,
                  averageServiceMinutes: mine.length ? Math.round(total / mine.length) : null,
                };
              })
              .sort((a, b) => b.applied - a.applied || a.professional.name.localeCompare(b.professional.name))
          : null,
      });
    },
    async revenue(input) {
      const v = x.parse(C.VaccinationRevenueRequestSchema, input);
      const units = x.unitsOf(v.unitId, (id) => x.has("dashboard.management.read", id));
      const found = entries(units, v);
      return C.VaccinationRevenuePageSchema.parse({
        ...x.paged(
          found.map((r) => {
            const a = r.application;
            const d = db.doses.find((y) => y.entitlementId === a.entitlementId);
            return {
              id: a.id,
              kind: "dose_applied",
              on: localDay(a.applied.at),
              amount: db.price,
              saleNumber: a.saleNumber,
              vaccineName: a.vaccine.name,
              origin: d ? originOf(d) : "private",
              packageName: d?.packageName ?? null,
              soldUnit: x.unitRef(soldUnitOf(r)),
              appliedUnit: a.unit,
              applicationId: x.has("applications.read", a.unit.id) ? a.id : null,
            };
          }),
          v.cursor,
          v.limit,
        ),
        total: v.cursor ? null : { amount: (found.length * Number(db.price)).toFixed(2), entries: found.length },
      });
    },
    async checkIn(id, version) {
      move(id, version, ["scheduled", "confirmed"], "appointments.manage", () => ({
        status: "arrived",
        arrived: x.stamp(),
      }));
    },
    async start(id, version) {
      move(id, version, ["arrived"], "appointments.attend", () => ({ status: "in_service", started: x.stamp() }));
    },
    async complete(id, version) {
      move(id, version, ["in_service"], "appointments.attend", () => ({
        status: "completed",
        finishedAt: x.nowIso(),
      }));
    },
    async leave(id, version) {
      move(id, version, ["arrived"], "appointments.attend", () => ({ status: "left", finishedAt: x.nowIso() }));
    },
    async walkIn({ unitId, patientId, entitlementIds }) {
      x.need(x.has("appointments.manage", unitId));
      const doses = entitlementIds.map((id) =>
        db.doses.find((d) => d.entitlementId === id && d.personId === patientId),
      );
      // A dose já está num atendimento: a segunda chegada não cria outro.
      if (doses.some((d) => !d || d.status !== "open" || d.appointment)) x.fail("appointment.entitlement_unavailable");
      if (
        db.attendances.some(
          (a) =>
            a.personId === patientId &&
            a.unitId === unitId &&
            ["waiting", "in_service", "expected"].includes(stageOf(a) ?? ""),
        )
      )
        x.fail("appointment.patient_conflict");
      const id = x.newId();
      db.attendances.push({
        id,
        personId: patientId,
        unitId,
        kind: "walk_in",
        slotted: false,
        status: "arrived",
        version: 1,
        startsAt: x.nowIso(),
        arrived: x.stamp(),
        started: null,
        finishedAt: null,
        transfers: [],
        items: entitlementIds.map((entitlementId) => ({ entitlementId, status: "open", applicationId: null })),
      });
      for (const d of doses)
        Object.assign(d!, {
          immediate: false,
          appointment: { id, startsAt: x.nowIso(), status: "arrived" },
          appointmentUnitId: unitId,
        });
    },
  };
}
