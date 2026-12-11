import { afterEach, beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createStockMock } from "@/mocks/supplies/stock";
import { createColdChainMock } from "@/mocks/supplies/cold-chain";
import { balance, getStockState, post } from "@/mocks/supplies/stock-state";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { getMockSession } from "@/mocks/session";
import { admin, manager, receipt, unitId, approvedOrder } from "./fixtures";

let api: ReturnType<typeof createStockMock>;
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  api = createStockMock(admin());
});
afterEach(async () => {
  const db = getStockState(admin());
  for (const u of admin().units) {
    const rows = (await api.balances({ unitId: u.id, includeEmpty: "true", limit: 100 })).items;
    for (const b of rows) {
      const movements = db.movements.filter((m) => m.unitId === u.id && m.lot.id === b.lot.id);
      expect(b.onHand).toBe(movements.reduce((n, m) => n + m.onHandDelta, 0));
      expect(b.reserved).toBe(movements.reduce((n, m) => n + m.reservedDelta, 0));
      expect(b.blocked).toBe(movements.reduce((n, m) => n + m.blockedDelta, 0));
      expect(b.blocked).toBe(
        db.blocks.filter((v) => v.unitId === u.id && v.lot.id === b.lot.id).reduce((n, v) => n + v.dosesRemaining, 0),
      );
      expect(b.onHand).toBeGreaterThanOrEqual(b.blocked + b.reserved);
      expect(b.available).toBe(b.expired ? 0 : b.onHand - b.blocked - b.reserved);
    }
  }
  for (const block of db.blocks) {
    expect(block.dosesRemaining).toBeGreaterThanOrEqual(0);
    expect(block.dosesRemaining).toBeLessThanOrEqual(block.dosesInitial);
    expect(block.ended !== null).toBe(block.dosesRemaining === 0);
  }
});

it.each(["arrival_temperature", "quarantine", "none"] as const)(
  "encerramento transfere doses ao outro recolhimento e depois respeita %s",
  async (quality) => {
    const input = receipt();
    const item = input.items[0]!;
    const product = getSuppliesStore(admin()).products.find((p) => p.id === item.productId)!;
    const recall = await api.createRecall({
      vaccineId: product.vaccineId,
      lotNumber: item.lots[0]!.lotNumber,
      reason: "Alerta da vacina",
    });
    const other = await api.createRecall({
      manufacturer: product.manufacturer,
      lotNumber: item.lots[0]!.lotNumber,
      reason: "Alerta do fabricante",
    });
    if (quality === "arrival_temperature") input.arrivalTemperatureC = 12;
    const received = await api.createReceipt(input);
    const l = received.items[0]!.lots[0]!.lot;
    const db = getStockState(admin());
    // Simula recebimento histórico, anterior à remoção da quarentena automática.
    if (quality === "quarantine") db.receipts.find((r) => r.id === received.id)!.quarantine = true;
    const original = db.blocks.find((b) => b.recallId === recall.id && b.lot.id === l.id)!;
    await api.endRecall(recall.id, { reason: "Fim do primeiro alerta" });
    expect(balance(db, admin(), unitId, l)).toMatchObject({
      onHand: 10,
      blocked: 10,
      available: 0,
      recallActive: true,
    });
    expect(original.dosesRemaining).toBe(0);
    const transferred = db.blocks.find((b) => b.recallId === other.id && b.lot.id === l.id)!;
    expect(transferred).toMatchObject({ dosesRemaining: 10, receiptId: received.id });
    await api.endRecall(other.id, { reason: "Fim do segundo alerta" });
    expect(balance(db, admin(), unitId, l)).toMatchObject({
      onHand: 10,
      blocked: quality === "none" ? 0 : 10,
      available: quality === "none" ? 10 : 0,
      recallActive: false,
    });
    if (quality !== "none") {
      const held = db.blocks.find((b) => b.lot.id === l.id && b.dosesRemaining > 0)!;
      expect(held).toMatchObject({ origin: quality, receiptId: received.id, recallId: null });
      // ADR-0045 etapa 4: o bloqueio de qualidade termina só pela avaliação técnica (com a justificativa e o documento).
      const reviewer = createStockMock(manager());
      await expect(reviewer.releaseBlock(held.id, { doses: 10, note: "Qualidade conferida" })).rejects.toMatchObject({
        code: "stock.evaluation_required",
      });
      await reviewer.evaluateBlock(held.id, {
        decision: "release",
        doses: 10,
        justification: "Qualidade conferida pelo responsável técnico",
        evidence: "Laudo sintético",
      });
      expect(balance(db, admin(), unitId, l).available).toBe(10);
    }
  },
);
it("encerramento mantém vencidos bloqueados para descarte", async () => {
  const db = getStockState(admin()),
    l = db.lots.find((l) => l.expiresOn < "2026-11-13")!;
  const r = await api.createRecall({ vaccineId: l.product.vaccineId, lotNumber: l.lotNumber, reason: "Alerta" });
  await api.endRecall(r.id, { reason: "Fim do alerta" });
  expect(balance(db, admin(), unitId, l)).toMatchObject({ onHand: 100, blocked: 100, available: 0 });
  const held = db.blocks.find((b) => b.recallId === r.id)!;
  await api.recordLoss({ unitId, lotId: l.id, doses: 1, blockId: held.id, reason: "expired" });
  expect(balance(db, admin(), unitId, l)).toMatchObject({ onHand: 99, blocked: 99 });
});
it("validade exige ajuste em todas as unidades com saldo, inclusive fora da sessão", async () => {
  const db = getStockState(admin()),
    l = db.lots[0]!;
  post(db, admin(), { unitId: admin().units[1]!.id, lot: l, kind: "opening", onHandDelta: 50 });
  const original = l.expiresOn;
  const req = await api.requestExpiryCorrection(l.id, { expiresOn: "2028-01-01", reason: "Conferência documental" });
  const limited = manager();
  limited.units = limited.units.filter((u) => u.id === unitId);
  const before = structuredClone(db);
  await expect(createStockMock(limited).approveRequest(req.id, {})).rejects.toMatchObject({
    code: "access.forbidden",
    problem: {
      detail: "O lote tem saldo em unidades em que você não aprova ajustes: a correção vale para a rede inteira.",
    },
  });
  expect(db).toEqual(before);
  expect(db.lots.find((v) => v.id === l.id)!.expiresOn).toBe(original);
  const approver = admin();
  approver.user = manager().user;
  await createStockMock(approver).approveRequest(req.id, {});
  expect(db.lots.find((v) => v.id === l.id)!.expiresOn).toBe("2028-01-01");
});
it("recolhimento iniciado depois do pedido impede correção de validade sem alterar estado", async () => {
  const l = getStockState(admin()).lots[1]!;
  const req = await api.requestExpiryCorrection(l.id, { expiresOn: "2028-01-01", reason: "Conferência" });
  await api.createRecall({ vaccineId: l.product.vaccineId, lotNumber: l.lotNumber, reason: "Alerta" });
  const before = structuredClone(getStockState(admin()));
  await expect(createStockMock(manager()).approveRequest(req.id, {})).rejects.toMatchObject({
    code: "stock.lot_recalled",
  });
  expect(getStockState(admin())).toEqual(before);
});
it.each([false, true])("falta consome disponível e bloqueios antigos: tudo bloqueado=%s", async (allBlocked) => {
  const db = getStockState(admin()),
    l = db.lots[1]!;
  const older = await api.createBlock({ unitId, lotId: l.id, doses: 30, reason: "Primeiro bloqueio" });
  suppliesMockControls.now = "2026-11-13T15:01:00Z";
  const newer = await api.createBlock({ unitId, lotId: l.id, doses: allBlocked ? 70 : 50, reason: "Segundo bloqueio" });
  // A ordem de armazenamento não deve decidir o consumo.
  db.blocks.reverse();
  const inv = await api.openInventory({ unitId });
  const saved = await api.saveCounts(inv.id, { version: inv.version, counts: [{ lotId: l.id, countedDoses: 40 }] });
  const submitted = await api.submitInventory(inv.id, { version: saved.version });
  await createStockMock(manager()).approveInventory(inv.id, { version: submitted.version });
  expect(balance(db, admin(), unitId, l)).toMatchObject({ onHand: 40, blocked: 40, available: 0 });
  expect(db.blocks.find((b) => b.id === older.id)!.dosesRemaining).toBe(0);
  expect(db.blocks.find((b) => b.id === newer.id)!.dosesRemaining).toBe(40);
  expect(db.movements.filter((m) => m.inventoryId === inv.id).map((m) => [m.blockId, m.onHandDelta])).toEqual(
    allBlocked
      ? [
          [older.id, -30],
          [newer.id, -30],
        ]
      : [
          [null, -20],
          [older.id, -30],
          [newer.id, -10],
        ],
  );
});
it("falta que alcança reservas desfaz também consumo dos bloqueios", async () => {
  const db = getStockState(admin()),
    l = db.lots[1]!;
  post(db, admin(), { unitId, lot: l, kind: "reserve", onHandDelta: 0, reservedDelta: 20 });
  await api.createBlock({ unitId, lotId: l.id, doses: 80, reason: "Retenção" });
  const inv = await api.openInventory({ unitId });
  const saved = await api.saveCounts(inv.id, { version: inv.version, counts: [{ lotId: l.id, countedDoses: 10 }] });
  const submitted = await api.submitInventory(inv.id, { version: saved.version });
  const before = structuredClone(db);
  await expect(
    createStockMock(manager()).approveInventory(inv.id, { version: submitted.version }),
  ).rejects.toMatchObject({ code: "stock.insufficient_available" });
  expect(db).toEqual(before);
});
it.each([
  [true, "299.94", false],
  [true, "299.95", true],
  [true, "500.00", true],
  [false, "299.94", false],
  [false, "299.95", true],
  [false, "300.05", true],
  [false, "300.06", false],
] as const)("recusas=%s, total=%s, aceito=%s", async (refusals, total, accepted) => {
  const input = receipt();
  input.invoice.total = total;
  if (refusals)
    input.refusals = [
      { productId: input.items[0]!.productId, commercialUnit: "dose", quantity: 1, reason: "damaged", note: null },
    ];
  const before = structuredClone(getStockState(admin()));
  if (accepted) expect((await api.createReceipt(input)).invoice.total).toBe(total);
  else {
    await expect(api.createReceipt(input)).rejects.toMatchObject({
      code: "stock.invoice_total_mismatch",
      problem: { detail: "A soma dos itens é R$ 300.00." },
    });
    expect(getStockState(admin())).toEqual(before);
  }
});
it("correção após 24h conserva horário e leitura original; horário antigo diferente é recusado", async () => {
  const cold = createColdChainMock(admin());
  const eq = (await cold.equipments({ unitId })).items[0]!;
  const old = eq.lastReading!;
  suppliesMockControls.now = "2026-11-16T15:00:00Z";
  const values = { currentC: 5, minC: 3, maxC: 7, reason: "Erro de digitação" };
  await expect(
    cold.correctReading(eq.id, old.id, { ...values, measuredAt: "2026-11-13T14:59:59Z" }),
  ).rejects.toMatchObject({ code: "stock.reading_out_of_window" });
  const fixed = await cold.correctReading(eq.id, old.id, { ...values, measuredAt: old.measuredAt });
  expect(fixed).toMatchObject({ measuredAt: old.measuredAt, correctsId: old.id, outOfRange: false });
  expect((await cold.readings(eq.id, {})).items.find((r) => r.id === old.id)).toMatchObject({
    currentC: 9,
    correctedById: fixed.id,
  });
});
it("visão de rede inclui unidade com mínimo e nenhum movimento da vacina", async () => {
  const other = admin().units[1]!;
  const vaccine = getSuppliesStore(admin()).vaccines[1]!;
  await api.updateMinimums({ unitId: other.id, minimums: [{ vaccineId: vaccine.id, minDoses: 25 }] });
  const row = (await api.networkSummary()).items.find((r) => r.vaccineId === vaccine.id)!;
  expect(row.units.find((u) => u.unitId === other.id)).toMatchObject({
    onHand: 0,
    available: 0,
    blocked: 0,
    belowMinimum: true,
  });
  expect(row.onHand).toBe(row.units.reduce((n, u) => n + u.onHand, 0));
});
it("alertas de recebimento e bonificação só aparecem com ajuste na unidade", async () => {
  const bonus = receipt();
  bonus.items[0]!.isBonus = true;
  bonus.items[0]!.costs.product = "0";
  bonus.invoice.total = "0";
  const received = await api.createReceipt(bonus);
  const priced = receipt(1235);
  priced.items[0]!.orderItemId = approvedOrder().items[0]!.id;
  priced.items[0]!.costs.product = "400.00";
  priced.invoice.total = "400.00";
  await api.createReceipt(priced);
  const kinds: C.StockAlertKind[] = ["receipt_without_order", "receipt_price_above_order"];
  const managerAlerts = (await createStockMock(manager()).alerts({ unitId })).items;
  expect(managerAlerts.find((a) => a.entityId === received.id)).toMatchObject({
    kind: "receipt_without_order",
    message: "NF 1234 recebida com bonificação ou doação",
    severity: "info",
  });
  for (const kind of kinds) expect(managerAlerts.some((a) => a.kind === kind)).toBe(true);
  for (const profile of ["aplicador", "auditor"] as const) {
    expect(
      (await createStockMock(getMockSession(profile)).alerts({ unitId })).items.filter((a) => kinds.includes(a.kind)),
    ).toEqual([]);
  }
  const scoped = admin();
  scoped.permissions = scoped.permissions.filter((p) => p !== "stock.adjust");
  expect((await createStockMock(scoped).alerts({ unitId })).items.filter((a) => kinds.includes(a.kind))).toEqual([]);
});
it.each([0, 1])("conversão inválida aponta primeiro lote do item %s sem efeitos parciais", async (index) => {
  const input = receipt();
  if (index) input.items.push(structuredClone(input.items[0]!));
  input.items[index]!.lots[0]!.doses = 9;
  const before = structuredClone(getStockState(admin()));
  await expect(api.createReceipt(input)).rejects.toMatchObject({
    code: "stock.conversion_invalid",
    problem: { errors: [{ path: `items.${index}.lots.0.doses`, message: expect.any(String) }] },
  });
  expect(getStockState(admin())).toEqual(before);
});
