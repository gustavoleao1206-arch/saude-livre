import { afterEach, beforeEach, expect, it } from "vitest";
import { createStockMock } from "@/mocks/supplies/stock";
import { createColdChainMock } from "@/mocks/supplies/cold-chain";
import { getStockState, post } from "@/mocks/supplies/stock-state";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { getMockSession } from "@/mocks/session";
import { admin, manager, unitId, receipt } from "./fixtures";

beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  getStockState(admin());
});
afterEach(async () => {
  const db = getStockState(admin());
  for (const u of admin().units) {
    const rows = (await createStockMock(admin()).balances({ unitId: u.id, includeEmpty: "true", limit: 100 })).items;
    for (const b of rows) {
      const movements = db.movements.filter((m) => m.unitId === u.id && m.lot.id === b.lot.id);
      expect(b.onHand).toBe(movements.reduce((n, m) => n + m.onHandDelta, 0));
      expect(b.reserved).toBe(movements.reduce((n, m) => n + m.reservedDelta, 0));
      expect(b.blocked).toBe(movements.reduce((n, m) => n + m.blockedDelta, 0));
      expect(b.blocked).toBe(
        db.blocks.filter((v) => v.unitId === u.id && v.lot.id === b.lot.id).reduce((n, v) => n + v.dosesRemaining, 0),
      );
      expect(b.onHand).toBeGreaterThanOrEqual(b.reserved + b.blocked);
      expect(b.available).toBe(b.expired ? 0 : b.onHand - b.reserved - b.blocked);
    }
  }
});
const reading = { currentC: 5, minC: 3, maxC: 7, measuredAt: "2026-11-13T15:00:00Z" };
async function correction(session = getMockSession("aplicador")) {
  const cold = createColdChainMock(session);
  const eq = (await cold.equipments({ unitId })).items[0]!;
  const fix = await cold.correctReading(eq.id, eq.lastReading!.id, { ...reading, reason: "Erro de digitação" });
  return { cold, eq, fix };
}
async function alerts(id: string) {
  return (await createStockMock(manager()).alerts({ unitId })).items.filter(
    (a) => a.entityId === id && a.kind === "temperature_out_of_range",
  );
}
it("Aplicador corrige, alerta persiste e Gerente confirma com autoria e horário", async () => {
  const { eq, fix } = await correction();
  expect(fix).toMatchObject({ awaitingConfirmation: true, confirmed: null, outOfRange: false });
  expect(await alerts(eq.id)).toEqual([
    expect.objectContaining({
      severity: "critical",
      message: `${eq.name}: correção de leitura fora da faixa aguardando a confirmação de outra pessoa`,
    }),
  ]);
  suppliesMockControls.now = "2026-11-13T16:00:00Z";
  const api = createColdChainMock(manager());
  const result = await api.confirmCorrection(eq.id, fix.id);
  expect(result).toMatchObject({
    awaitingConfirmation: false,
    confirmed: { userId: manager().user.id, name: manager().user.name, at: "2026-11-13T16:00:00.000Z" },
  });
  expect((await api.readings(eq.id, {})).items.find((r) => r.id === fix.id)).toEqual(result);
  expect(await alerts(eq.id)).toEqual([]);
  await expect(api.confirmCorrection(eq.id, fix.id)).rejects.toMatchObject({ code: "stock.request_decided" });
});
it("quem corrige não confirma mesmo com permissão; erro não altera a pendência", async () => {
  const { cold, eq, fix } = await correction(manager());
  await expect(cold.confirmCorrection(eq.id, fix.id)).rejects.toMatchObject({ code: "stock.self_approval" });
  expect((await cold.readings(eq.id, {})).items.find((r) => r.id === fix.id)).toMatchObject({
    awaitingConfirmation: true,
    confirmed: null,
  });
  expect(await alerts(eq.id)).toHaveLength(1);
});
it.each(["aplicador", "auditor"] as const)("%s não confirma sem permissão de qualidade", async (profile) => {
  const { eq, fix } = await correction();
  await expect(createColdChainMock(getMockSession(profile)).confirmCorrection(eq.id, fix.id)).rejects.toMatchObject({
    code: "access.forbidden",
  });
});
it("permissão de qualidade em outra unidade não autoriza a confirmação", async () => {
  const { eq, fix } = await correction();
  const s = admin();
  s.activeUnitId = s.units[1]!.id;
  s.networkPermissions = s.networkPermissions.filter((p) => p !== "stock.quality.release");
  await expect(createColdChainMock(s).confirmCorrection(eq.id, fix.id)).rejects.toMatchObject({
    code: "access.forbidden",
  });
});
it("leitura original e correção de leitura normal não são pendências confirmáveis", async () => {
  const cold = createColdChainMock(manager());
  const eq = (await cold.equipments({ unitId })).items[1]!;
  const original = await cold.recordReading(eq.id, reading);
  const fix = await cold.correctReading(eq.id, original.id, { ...reading, reason: "Ajuste de digitação" });
  expect(fix).toMatchObject({ awaitingConfirmation: false, confirmed: null });
  for (const r of [original, fix])
    await expect(cold.confirmCorrection(eq.id, r.id)).rejects.toMatchObject({ code: "stock.request_decided" });
});
it("nova leitura normal e nova correção não apagam uma pendência anterior", async () => {
  const { cold, eq, fix } = await correction();
  await cold.correctReading(eq.id, fix.id, { ...reading, reason: "Segundo ajuste" });
  await cold.recordReading(eq.id, { ...reading, measuredAt: "2026-11-13T15:01:00Z" });
  expect(await alerts(eq.id)).toHaveLength(1);
  await createColdChainMock(manager()).confirmCorrection(eq.id, fix.id);
  expect(await alerts(eq.id)).toEqual([]);
});
it.each([5, 10])(
  "cada correção precisa de confirmação; leitura corrigida em %s °C mantém alerta se fora da faixa",
  async (currentC) => {
    const { cold, eq, fix } = await correction();
    const bad = await cold.recordReading(eq.id, { ...reading, currentC: 9, maxC: 10 });
    const second = await cold.correctReading(eq.id, bad.id, {
      ...reading,
      currentC,
      maxC: Math.max(7, currentC),
      reason: "Ajuste da leitura",
    });
    const reviewer = createColdChainMock(manager());
    await reviewer.confirmCorrection(eq.id, fix.id);
    expect(await alerts(eq.id)).toHaveLength(1);
    await reviewer.confirmCorrection(eq.id, second.id);
    expect(await alerts(eq.id)).toEqual(
      currentC > 8 ? [expect.objectContaining({ message: `${eq.name}: última leitura fora da faixa` })] : [],
    );
  },
);
it.each([12, 12 + 1 / 3600])("atraso provisório após 12h: %s horas", async (hours) => {
  const cold = createColdChainMock(admin());
  const eq = (await cold.equipments({ unitId })).items[1]!;
  await cold.recordReading(eq.id, reading);
  suppliesMockControls.now = new Date(Date.parse(reading.measuredAt) + hours * 3600000).toISOString();
  expect((await cold.equipments({ unitId })).items.find((e) => e.id === eq.id)!.readingLate).toBe(hours > 12);
  const items = (await createStockMock(admin()).alerts({ unitId })).items;
  expect(items.some((a) => a.entityId === eq.id && a.kind === "temperature_reading_late")).toBe(hours > 12);
});
function opening(targetUnit = admin().units[1]!.id) {
  return {
    unitId: targetUnit,
    reason: "Implantação",
    lines: [
      {
        productId: getSuppliesStore(admin()).products[0]!.id,
        lotNumber: "ABERTURA",
        expiresOn: "2028-12-31",
        doses: 12,
      },
    ],
  };
}
const reviewer = () => createStockMock({ ...admin(), user: manager().user });
it("semente deixa uma unidade sem movimentos; vários saldos iniciais ainda são permitidos", async () => {
  const api = createStockMock(admin()),
    input = opening(),
    db = getStockState(admin());
  expect(db.movements.filter((m) => m.unitId === input.unitId)).toEqual([]);
  for (let i = 0; i < 2; i++) {
    const request = await api.requestOpening(input);
    expect((await api.balances({ unitId: input.unitId })).items.reduce((n, b) => n + b.onHand, 0)).toBe(i * 12);
    await reviewer().approveRequest(request.id, {});
  }
  expect((await api.balances({ unitId: input.unitId })).items[0]!.onHand).toBe(24);
  expect(db.movements.filter((m) => m.unitId === input.unitId).map((m) => m.kind)).toEqual(["opening", "opening"]);
});
it("pedido de saldo inicial recusa unidade movimentada e não cria pedido ou lote", async () => {
  const db = getStockState(admin()),
    before = structuredClone(db);
  await expect(createStockMock(admin()).requestOpening(opening(unitId))).rejects.toMatchObject({
    code: "stock.opening_closed",
  });
  expect(db).toEqual(before);
});
it.each(["reserve", "release"] as const)(
  "aprovação revalida implantação após %s, mesmo sem mudança no saldo físico",
  async (kind) => {
    const db = getStockState(admin()),
      api = createStockMock(admin()),
      input = opening();
    const initial = await api.requestOpening(input);
    await reviewer().approveRequest(initial.id, {});
    const pending = await api.requestOpening({ ...input, lines: [{ ...input.lines[0]!, lotNumber: "NAO-CRIAR" }] });
    const lot = db.lots.find((l) => l.lotNumber === "ABERTURA")!;
    post(db, admin(), { unitId: input.unitId, lot, kind: "reserve", onHandDelta: 0, reservedDelta: 1 });
    if (kind === "release") post(db, admin(), { unitId: input.unitId, lot, kind, onHandDelta: 0, reservedDelta: -1 });
    const before = structuredClone(db);
    await expect(reviewer().approveRequest(pending.id, {})).rejects.toMatchObject({ code: "stock.opening_closed" });
    expect(db).toEqual(before);
    await expect(api.requestOpening(input)).rejects.toMatchObject({ code: "stock.opening_closed" });
  },
);
it("bonificação sem justificativa falha no campo, com justificativa entra e mantém alerta", async () => {
  const api = createStockMock(admin()),
    db = getStockState(admin()),
    input = receipt();
  input.items[0]!.isBonus = true;
  input.items[0]!.costs.product = "0";
  input.invoice.total = "0";
  input.withoutOrderReason = null;
  const before = structuredClone(db);
  await expect(api.createReceipt(input)).rejects.toMatchObject({
    code: "validation_failed",
    problem: {
      errors: [{ path: "withoutOrderReason", message: "Explique a bonificação ou doação (quem doou e por quê)" }],
    },
  });
  expect(db).toEqual(before);
  input.withoutOrderReason = "Doação do fabricante para campanha";
  const result = await api.createReceipt(input);
  expect((await api.alerts({ unitId })).items).toContainEqual(
    expect.objectContaining({ entityId: result.id, kind: "receipt_without_order" }),
  );
});
