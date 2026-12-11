import * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import type { ColdChainData } from "@/features/stock/cold-chain-data";
import { authorize, fail, now, paginate, parse, today, version } from "./store";
import { attachmentsOf, getStockState, inPeriod, lotLocations, stamp, stockId, unit } from "./stock-state";

/** (ADR-0045 etapa 4) Os campos do cadastro completo do equipamento: vazio vira `null`. */
const REGISTER_KEYS = [
  "manufacturer",
  "model",
  "serialNumber",
  "capacityLiters",
  "location",
  "installedOn",
  "technicalResponsible",
  "backupPower",
  "contingencyPlan",
] as const;
/** O cadastro do pedido como a API guarda (a capacidade sem zeros à direita: "280.50" → "280.5"). */
function register(data: Partial<Record<(typeof REGISTER_KEYS)[number], string | null>>) {
  const out: Partial<Record<(typeof REGISTER_KEYS)[number], string | null>> = {};
  for (const key of REGISTER_KEYS) {
    const value = data[key];
    if (value === undefined) continue;
    out[key] = key === "capacityLiters" && value !== null ? String(Number(value)) : value;
  }
  return out;
}

export function createColdChainMock(session: C.SessionContext): ColdChainData {
  const db = getStockState(session);
  const read = () => authorize(session, "stock.read");
  const find = (id: string) => {
    const e = db.equipments.find((e) => e.id === id) ?? fail("resource.not_found");
    unit(session, e.unitId);
    return e;
  };
  function view(e: C.ColdEquipment) {
    const lastReading =
      db.readings
        .filter((r) => r.equipmentId === e.id && !r.correctedById)
        .sort((a, b) => b.measuredAt.localeCompare(a.measuredAt) || b.recorded.at.localeCompare(a.recorded.at))[0] ??
      null;
    // (ADR-0045 etapa 4) A próxima calibração e a próxima manutenção: a última ocorrência de cada tipo com data.
    const next = (kind: C.ColdEquipmentEventKind) =>
      db.equipmentEvents
        .filter((v) => v.equipmentId === e.id && v.kind === kind && v.nextDueOn)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))[0]?.nextDueOn ?? null;
    const nextCalibrationOn = next("calibration"),
      nextMaintenanceOn = next("maintenance"),
      day = today(session, e.unitId);
    return C.ColdEquipmentSchema.parse({
      ...e,
      lastReading,
      readingLate: !lastReading || Date.parse(now()) - Date.parse(lastReading.measuredAt) > 12 * 3600000,
      nextCalibrationOn,
      nextMaintenanceOn,
      calibrationDue: e.status === "active" && nextCalibrationOn !== null && nextCalibrationOn < day,
      maintenanceDue: e.status === "active" && nextMaintenanceOn !== null && nextMaintenanceOn < day,
      lotsStored: lotLocations(db, session, { unitIds: [e.unitId], equipmentId: e.id }).length,
      monitoring: "manual",
    });
  }
  // O esquema do contrato descarta a unidade (só da loja fictícia).
  const eventView = (v: (typeof db.equipmentEvents)[number]) =>
    C.ColdEquipmentEventSchema.parse({ ...v, attachments: attachmentsOf(db, "equipment_event", v.id) });
  async function status(id: string, input: C.VersionedRequest, state: "active" | "inactive") {
    await read();
    await authorize(session, "stock.settings.manage");
    const e = find(id);
    unit(session, e.unitId, "stock.settings.manage");
    version(e, input);
    e.status = state;
    e.version++;
    return view(e);
  }
  async function record(
    id: string,
    input: C.TemperatureReadingCreateRequest | C.TemperatureReadingCorrectionRequest,
    correctsId: string | null = null,
  ) {
    await read();
    await authorize(session, "stock.temperature.record");
    const e = find(id);
    unit(session, e.unitId, "stock.temperature.record");
    if (e.status !== "active" && !correctsId) fail("validation_failed");
    const data = correctsId
      ? parse(C.TemperatureReadingCorrectionRequestSchema, input)
      : parse(C.TemperatureReadingCreateRequestSchema, input);
    const previous = correctsId
      ? (db.readings.find((r) => r.id === correctsId && r.equipmentId === id) ?? fail("resource.not_found"))
      : null;
    const delay = Date.parse(now()) - Date.parse(data.measuredAt);
    const sameMoment = previous !== null && Date.parse(previous.measuredAt) === Date.parse(data.measuredAt);
    if (delay < -5 * 60000 || (delay > 24 * 3600000 && !sameMoment)) fail("stock.reading_out_of_window", "measuredAt");
    if (previous?.correctedById) fail("resource.version_conflict");
    const rangeMinC = previous?.rangeMinC ?? e.minC,
      rangeMaxC = previous?.rangeMaxC ?? e.maxC;
    const r = C.TemperatureReadingSchema.parse({
      ...data,
      id: stockId(db),
      equipmentId: id,
      rangeMinC,
      rangeMaxC,
      outOfRange: [data.currentC, data.minC, data.maxC].some((v) => v !== null && (v < rangeMinC || v > rangeMaxC)),
      recorded: stamp(session),
      correctsId,
      correctionReason: "reason" in data ? data.reason : null,
      correctedById: null,
      // A pendência depende da leitura original, mesmo se esta correção também for corrigida.
      awaitingConfirmation: previous?.outOfRange === true,
      confirmed: null,
    });
    if (previous) previous.correctedById = r.id;
    db.readings.push(r);
    if (!e.locked) {
      e.locked = true;
      e.version++;
    }
    return structuredClone(r);
  }
  return {
    async equipments(input) {
      await read();
      const q = parse(C.ColdEquipmentListQuerySchema, input);
      unit(session, q.unitId);
      return C.ColdEquipmentListSchema.parse({
        items: db.equipments.filter((e) => e.unitId === q.unitId && (!q.status || q.status === e.status)).map(view),
      });
    },
    async createEquipment(input) {
      await read();
      await authorize(session, "stock.settings.manage");
      const data = parse(C.ColdEquipmentCreateRequestSchema, input);
      const u = unit(session, data.unitId, "stock.settings.manage");
      const e = C.ColdEquipmentSchema.parse({
        ...data,
        ...Object.fromEntries(REGISTER_KEYS.map((k) => [k, null])),
        ...register(data),
        id: stockId(db),
        unitName: u.name,
        locked: false,
        status: "active",
        lastReading: null,
        readingLate: true,
        version: 1,
        nextCalibrationOn: null,
        nextMaintenanceOn: null,
        calibrationDue: false,
        maintenanceDue: false,
        lotsStored: 0,
        monitoring: "manual",
      });
      db.equipments.push(e);
      return view(e);
    },
    async updateEquipment(id, input) {
      await read();
      await authorize(session, "stock.settings.manage");
      const data = parse(C.ColdEquipmentUpdateRequestSchema, input);
      const e = find(id);
      unit(session, e.unitId, "stock.settings.manage");
      version(e, data);
      if (
        e.locked &&
        ((data.minC !== undefined && data.minC !== e.minC) || (data.maxC !== undefined && data.maxC !== e.maxC))
      )
        fail("stock.equipment_locked", "minC");
      if ((data.minC ?? e.minC) >= (data.maxC ?? e.maxC)) fail("validation_failed", "maxC");
      const basic = Object.fromEntries(
        Object.entries(data).filter(([k, v]) => v !== undefined && !(REGISTER_KEYS as readonly string[]).includes(k)),
      );
      Object.assign(e, basic, register(data), { version: e.version + 1 });
      return view(e);
    },
    deactivateEquipment: (id, input) => status(id, input, "inactive"),
    reactivateEquipment: (id, input) => status(id, input, "active"),
    async readings(id, input) {
      await read();
      const e = find(id),
        q = parse(C.TemperatureReadingListQuerySchema, input);
      return C.TemperatureReadingPageSchema.parse(
        paginate(
          db.readings
            .filter(
              (r) =>
                r.equipmentId === id &&
                (q.outOfRange === undefined || r.outOfRange === (q.outOfRange === "true")) &&
                inPeriod(session, r.measuredAt, e.unitId, q),
            )
            .sort((a, b) => b.measuredAt.localeCompare(a.measuredAt)),
          q,
        ),
      );
    },
    recordReading: (id, input) => record(id, input),
    correctReading: (id, readingId, input) => record(id, input, readingId),
    async confirmCorrection(id, readingId) {
      await read();
      await authorize(session, "stock.quality.release");
      const e = find(id);
      unit(session, e.unitId, "stock.quality.release");
      const r = db.readings.find((v) => v.id === readingId && v.equipmentId === id) ?? fail("resource.not_found");
      if (!r.awaitingConfirmation)
        throw new ProblemError(
          problemFromCode("stock.request_decided", {
            detail: "Esta leitura não é uma correção de leitura fora da faixa aguardando confirmação.",
          }),
        );
      if (r.recorded.userId === session.user.id) fail("stock.self_approval");
      r.awaitingConfirmation = false;
      r.confirmed = stamp(session);
      return C.TemperatureReadingSchema.parse(r);
    },
    // ADR-0045 etapa 4 (0.54.0): ocorrências (só inclusão) e os lotes guardados no equipamento.
    async events(id, input) {
      await read();
      const q = parse(C.ColdEquipmentEventListQuerySchema, input);
      find(id);
      return C.ColdEquipmentEventPageSchema.parse(
        paginate(
          db.equipmentEvents
            .filter((v) => v.equipmentId === id && (!q.kind || v.kind === q.kind))
            .sort((a, b) => b.id.localeCompare(a.id))
            .map(eventView),
          q,
        ),
      );
    },
    async recordEvent(id, input) {
      await read();
      await authorize(session, "stock.temperature.record");
      const e = find(id);
      unit(session, e.unitId, "stock.temperature.record");
      const data = parse(C.ColdEquipmentEventCreateRequestSchema, input);
      const at = Date.parse(now()),
        started = Date.parse(data.startedAt);
      if (started > at + 5 * 60000 || at - started > C.COLD_EQUIPMENT_EVENT_MAX_DELAY_DAYS * 86400000)
        fail("stock.event_out_of_window", "startedAt");
      if (data.endedAt && Date.parse(data.endedAt) > at + 5 * 60000) fail("validation_failed", "endedAt");
      const v = {
        id: stockId(db),
        equipmentId: id,
        unitId: e.unitId,
        kind: data.kind,
        startedAt: new Date(started).toISOString(),
        endedAt: data.endedAt ? new Date(data.endedAt).toISOString() : null,
        description: data.description,
        nextDueOn: data.nextDueOn,
        reference: data.reference,
        recorded: stamp(session),
      };
      db.equipmentEvents.push(v);
      return eventView(structuredClone(v));
    },
    async equipmentLots(id) {
      await read();
      const e = find(id),
        day = today(session, e.unitId);
      return C.ColdEquipmentLotListSchema.parse({
        items: lotLocations(db, session, { unitIds: [e.unitId], equipmentId: id })
          .map(({ balance: b, source }) => ({
            lot: b.lot,
            vaccineName: b.lot.product.vaccineName,
            onHand: b.onHand,
            available: Math.max(0, b.onHand - b.reserved - b.blocked),
            blocked: b.blocked,
            expired: b.lot.expiresOn < day,
            source,
          }))
          .sort(
            (a, b) => a.lot.expiresOn.localeCompare(b.lot.expiresOn) || a.lot.lotNumber.localeCompare(b.lot.lotNumber),
          ),
      });
    },
  };
}
