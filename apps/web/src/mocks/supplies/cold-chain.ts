import * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import type { ColdChainData } from "@/features/stock/cold-chain-data";
import { authorize, fail, now, paginate, parse, version } from "./store";
import { getStockState, inPeriod, stamp, stockId, unit } from "./stock-state";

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
    return C.ColdEquipmentSchema.parse({
      ...e,
      lastReading,
      readingLate: !lastReading || Date.parse(now()) - Date.parse(lastReading.measuredAt) > 12 * 3600000,
    });
  }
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
        id: stockId(db),
        unitName: u.name,
        locked: false,
        status: "active",
        lastReading: null,
        readingLate: true,
        version: 1,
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
      Object.assign(e, data, { version: e.version + 1 });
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
  };
}
