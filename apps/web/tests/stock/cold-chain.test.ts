import { beforeEach, expect, it } from "vitest";
import { createColdChainMock } from "@/mocks/supplies/cold-chain";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { getMockSession } from "@/mocks/session";
import { localMeasurement, measurementIso } from "@/features/stock/cold-chain";
import { admin, unitId } from "./fixtures";
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
const reading = { currentC: 5, minC: 3, maxC: 7, measuredAt: "2026-11-13T14:00:00Z" };
it("primeira leitura trava faixa, cópia histórica e edição por versão", async () => {
  const api = createColdChainMock(admin()),
    e = await api.createEquipment({ unitId, name: "Câmara teste", kind: "refrigerator" });
  const r = await api.recordReading(e.id, reading);
  expect(r).toMatchObject({ rangeMinC: 2, rangeMaxC: 8, outOfRange: false });
  const current = (await api.equipments({ unitId })).items.find((v) => v.id === e.id)!;
  expect(current.locked).toBe(true);
  await expect(api.updateEquipment(e.id, { version: e.version, name: "Novo nome" })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
  await expect(api.updateEquipment(e.id, { version: current.version, minC: 1 })).rejects.toMatchObject({
    code: "stock.equipment_locked",
  });
  expect((await api.updateEquipment(e.id, { version: current.version, name: "Novo nome" })).name).toBe("Novo nome");
});
it.each(["2026-11-12T14:59:59Z", "2026-11-13T15:05:01Z"])("recusa horário fora da janela %s", async (measuredAt) => {
  const api = createColdChainMock(admin()),
    e = (await api.equipments({ unitId })).items[0]!;
  await expect(api.recordReading(e.id, { ...reading, measuredAt })).rejects.toMatchObject({
    code: "stock.reading_out_of_window",
    problem: { errors: [{ path: "measuredAt", message: expect.any(String) }] },
  });
});
it("aceita limite de 24h e calcula atraso de 12h", async () => {
  const api = createColdChainMock(admin()),
    e = (await api.equipments({ unitId })).items[1]!;
  await api.recordReading(e.id, { ...reading, measuredAt: "2026-11-12T15:00:00Z" });
  expect((await api.equipments({ unitId })).items[1]?.readingLate).toBe(true);
  await api.recordReading(e.id, reading);
  expect((await api.equipments({ unitId })).items[1]?.readingLate).toBe(false);
});
it.each([
  { currentC: 9, minC: 3, maxC: 10 },
  { currentC: 5, minC: 1, maxC: 7 },
  { currentC: 5, minC: 3, maxC: 9 },
])("excursão em atual/mínima/máxima %j", async (values) => {
  const api = createColdChainMock(admin()),
    e = (await api.equipments({ unitId })).items[1]!;
  const r = await api.recordReading(e.id, { ...reading, ...values });
  expect(r.outOfRange).toBe(true);
  expect((await api.readings(e.id, { outOfRange: "true" })).items.map((v) => v.id)).toContain(r.id);
  expect(
    (await createStockMock(admin()).alerts({ unitId })).items.some(
      (a) => a.kind === "temperature_out_of_range" && a.entityId === e.id,
    ),
  ).toBe(true);
});
it("correção preserva original e liga as duas leituras sem apagar", async () => {
  const api = createColdChainMock(admin()),
    e = (await api.equipments({ unitId })).items[0]!,
    old = e.lastReading!;
  const fix = await api.correctReading(e.id, old.id, {
    ...reading,
    measuredAt: old.measuredAt,
    reason: "Erro de digitação",
  });
  const rows = (await api.readings(e.id, {})).items;
  expect(rows.find((v) => v.id === old.id)).toMatchObject({ currentC: 9, correctedById: fix.id });
  expect(fix).toMatchObject({ correctsId: old.id, correctionReason: "Erro de digitação", outOfRange: false });
  expect((await api.equipments({ unitId })).items[0]!.lastReading?.id).toBe(fix.id);
  await expect(api.correctReading(e.id, old.id, { ...reading, reason: "Segunda correção" })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
});
it("desativação impede leituras e reativação recupera equipamento", async () => {
  const api = createColdChainMock(admin()),
    e = (await api.equipments({ unitId })).items[1]!;
  const off = await api.deactivateEquipment(e.id, { version: e.version });
  await expect(api.recordReading(e.id, reading)).rejects.toMatchObject({ code: "validation_failed" });
  await api.reactivateEquipment(e.id, { version: off.version });
  expect((await api.recordReading(e.id, reading)).currentC).toBe(5);
});
it("Aplicador registra mas não edita equipamento; auditor não registra", async () => {
  const api = createColdChainMock(getMockSession("aplicador")),
    e = (await api.equipments({ unitId })).items[1]!;
  await api.recordReading(e.id, reading);
  await expect(api.createEquipment({ unitId, name: "Teste", kind: "cold_box" })).rejects.toMatchObject({
    code: "access.forbidden",
  });
  await expect(createColdChainMock(getMockSession("auditor")).recordReading(e.id, reading)).rejects.toMatchObject({
    code: "access.forbidden",
  });
});
it("conversão do horário usa o fuso da unidade e atravessa o dia", () => {
  expect(localMeasurement("2026-11-13T01:30:00Z", "America/Manaus")).toBe("2026-11-12T21:30");
  expect(measurementIso("2026-11-12T21:30", "America/Manaus")).toBe("2026-11-13T01:30:00.000Z");
});
