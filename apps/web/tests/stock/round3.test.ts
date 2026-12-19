import { afterEach, beforeEach, expect, it } from "vitest";
import type * as C from "@sl/contracts";
import { createStockMock } from "@/mocks/supplies/stock";
import { balance, getStockState, post } from "@/mocks/supplies/stock-state";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { getMockSession } from "@/mocks/session";
import { admin, manager, unitId, receipt, key, supplierCnpj } from "./fixtures";
let api: ReturnType<typeof createStockMock>;
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  api = createStockMock(admin());
});
afterEach(() => {
  const db = getStockState(admin());
  for (const u of admin().units)
    for (const lot of db.lots) {
      const b = balance(db, admin(), u.id, lot);
      expect(b.blocked).toBe(
        db.blocks.filter((v) => v.unitId === u.id && v.lot.id === lot.id).reduce((n, v) => n + v.dosesRemaining, 0),
      );
      expect(b.onHand).toBeGreaterThanOrEqual(b.blocked + b.reserved);
    }
});
// ADR-0045 etapa 4: bloquear é fácil (o Aplicador marca a excursão na hora); liberar é só pela avaliação técnica.
it("Aplicador bloqueia por excursão, mas não libera nem avalia", async () => {
  const nurse = createStockMock(getMockSession("aplicador"));
  const b = await nurse.createBlock({
    unitId,
    lotId: getStockState(admin()).lots[0]!.id,
    doses: 1,
    origin: "temperature_excursion",
    reason: "Excursão",
  });
  expect(b).toMatchObject({ origin: "temperature_excursion", awaitingEvaluation: true, canRelease: false });
  await expect(nurse.releaseBlock(b.id, { doses: 1, note: "Teste" })).rejects.toMatchObject({
    code: "stock.block_origin_forbidden",
  });
  await expect(
    nurse.evaluateBlock(b.id, {
      decision: "release",
      doses: 1,
      justification: "Leitura dentro da faixa segundo o laudo",
      evidence: "Laudo sintético",
    }),
  ).rejects.toMatchObject({ code: "access.forbidden" });
});
const actions: [
  string,
  C.PermissionCode,
  (api: ReturnType<typeof createStockMock>, target: string) => Promise<unknown>,
][] = [
  [
    "perda",
    "stock.loss",
    (a, u) => a.recordLoss({ unitId: u, lotId: getStockState(admin()).lots[0]!.id, doses: 1, reason: "broken" }),
  ],
  [
    "bloqueio",
    "stock.block",
    (a, u) => a.createBlock({ unitId: u, lotId: getStockState(admin()).lots[0]!.id, doses: 1, reason: "Conferência" }),
  ],
  [
    "devolução",
    "stock.receive",
    (a, u) =>
      a.requestReturn({
        unitId: u,
        supplierId: receipt().supplierId,
        returnInvoiceKey: key(99),
        reason: "Devolução",
        lines: [{ lotId: getStockState(admin()).lots[0]!.id, doses: 1 }],
      }),
  ],
  [
    "saldo inicial",
    "stock.receive",
    (a, u) =>
      a.requestOpening({
        unitId: u,
        reason: "Implantação",
        lines: [{ productId: receipt().items[0]!.productId, lotNumber: "NOVO", expiresOn: "2028-01-01", doses: 1 }],
      }),
  ],
  ["inventário", "stock.count", (a, u) => a.openInventory({ unitId: u })],
  ["opções", "stock.receive", (a, u) => a.receiptOptions({ unitId: u, issuerCnpj: supplierCnpj })],
];
it.each(actions)(
  "%s: permissão só em networkPermissions não autoriza a sessão ativa",
  async (_name, permission, action) => {
    const s = admin();
    s.permissions = s.permissions.filter((p) => p !== permission);
    expect(s.networkPermissions).toContain(permission);
    await expect(action(createStockMock(s), s.units[1]!.id)).rejects.toMatchObject({ code: "access.forbidden" });
  },
);
it.each(actions)(
  "%s: permissão na ativa, sem permissão na unidade do corpo/filtro",
  async (_name, _permission, action) => {
    const s = admin();
    s.networkPermissions = [];
    await expect(action(createStockMock(s), s.units[1]!.id)).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [{ path: "unitId", message: expect.any(String) }] },
    });
  },
);
it("contador pode cancelar inventário aberto mesmo sem ajuste", async () => {
  const a = createStockMock(getMockSession("aplicador"));
  const r = await a.openInventory({ unitId });
  const cancelled = await a.cancelInventory(r.id, { version: r.version, reason: "Contagem reiniciada" });
  expect(cancelled).toMatchObject({ status: "cancelled", uncountedLots: 0 });
});
it("a contagem enviada só é cancelada por quem aprova e não contou (ADR-0038)", async () => {
  const a = createStockMock(getMockSession("aplicador"));
  const l = getStockState(admin()).lots[0]!;
  let r = await a.openInventory({ unitId });
  r = await a.saveCounts(r.id, { version: r.version, counts: [{ lotId: l.id, countedDoses: 1 }] });
  r = await a.submitInventory(r.id, { version: r.version });
  await expect(a.cancelInventory(r.id, { version: r.version, reason: "Contei errado" })).rejects.toMatchObject({
    code: "access.forbidden",
  });
  const cancelled = await api.cancelInventory(r.id, { version: r.version, reason: "Contagem refeita" });
  expect(cancelled.status).toBe("cancelled");
});
it("submissão parcial ajusta somente os lotes contados", async () => {
  const db = getStockState(admin()),
    l = db.lots[0]!,
    untouched = db.lots[1]!;
  const before = balance(db, admin(), unitId, untouched);
  const inv = await api.openInventory({ unitId });
  const saved = await api.saveCounts(inv.id, { version: inv.version, counts: [{ lotId: l.id, countedDoses: 102 }] });
  expect(saved.uncountedLots).toBeGreaterThan(0);
  const submitted = await api.submitInventory(inv.id, { version: saved.version });
  expect(submitted.uncountedLots).toBe(0);
  await createStockMock(manager()).approveInventory(inv.id, { version: submitted.version });
  expect(balance(db, admin(), unitId, l).onHand).toBe(102);
  expect(balance(db, admin(), unitId, untouched)).toEqual(before);
});
it("fabricante ignora caixa, recolhimento preserva reservas e recusa duplicado", async () => {
  const db = getStockState(admin()),
    l = db.lots[0]!;
  post(db, admin(), { unitId, lot: l, kind: "reserve", onHandDelta: 0, reservedDelta: 8 });
  const recall = await api.createRecall({
    manufacturer: l.product.manufacturer.toLowerCase(),
    lotNumber: l.lotNumber,
    reason: "Alerta",
  });
  expect(balance(db, admin(), unitId, l)).toMatchObject({ reserved: 8, blocked: 92, available: 0, recallActive: true });
  await expect(
    api.createRecall({
      manufacturer: l.product.manufacturer.toUpperCase(),
      lotNumber: l.lotNumber,
      reason: "Duplicado",
    }),
  ).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "lotNumber", message: "Já há um recolhimento ativo deste lote" }] },
  });
  const v = receipt();
  v.items[0]!.lots[0]!.lotNumber = l.lotNumber;
  v.items[0]!.lots[0]!.expiresOn = l.expiresOn;
  v.items[0]!.confirmShortExpiry = true;
  const received = await api.createReceipt(v);
  expect(received.items[0]!.lots[0]!.blockedDoses).toBe(10);
  await api.endRecall(recall.id, { reason: "Encerramento" });
  expect(balance(db, admin(), unitId, l)).toMatchObject({ reserved: 8, blocked: 0, available: 102 });
});
it.each(["manual", "temperature_excursion", "recall"] as const)(
  "recolhimento impede liberação de bloqueio %s com código próprio",
  async (origin) => {
    const db = getStockState(admin()),
      l = db.lots[0]!;
    const b =
      origin !== "recall"
        ? await api.createBlock({ unitId, lotId: l.id, doses: 3, origin, reason: "Conferência" })
        : null;
    const r = await api.createRecall({ vaccineId: l.product.vaccineId, lotNumber: l.lotNumber, reason: "Alerta" });
    const id = b?.id ?? db.blocks.find((b) => b.recallId === r.id && b.unitId === unitId)!.id;
    // ADR-0045 etapa 4: a excursão termina só pela avaliação técnica, que também respeita o recolhimento.
    const evaluated = origin === "temperature_excursion";
    await expect(api.releaseBlock(id, { doses: 1, note: "Teste" })).rejects.toMatchObject({
      code: evaluated ? "stock.evaluation_required" : "stock.lot_recalled",
    });
    const decision = { doses: 1, justification: "Conferência do recolhimento", evidence: "Alerta sintético" };
    if (!evaluated) await api.recordLoss({ unitId, lotId: l.id, doses: 1, blockId: id, reason: "broken" });
    else {
      await expect(api.evaluateBlock(id, { ...decision, decision: "release" })).rejects.toMatchObject({
        code: "stock.lot_recalled",
      });
      await api.evaluateBlock(id, { ...decision, decision: "discard", lossReason: "broken" });
    }
  },
);
it("perda rejeitada e sobra geram novos bloqueios do recolhimento, liberados no encerramento", async () => {
  const db = getStockState(admin()),
    l = db.lots[0]!;
  const loss = await api.recordLoss({ unitId, lotId: l.id, doses: 11, reason: "broken" });
  const recall = await api.createRecall({ vaccineId: l.product.vaccineId, lotNumber: l.lotNumber, reason: "Alerta" });
  const other = createStockMock(manager());
  await other.rejectRequest(loss.request!.id, { reason: "Contagem corrigida" });
  expect(db.blocks.find((b) => b.id === loss.request!.lines[0]!.blockId)?.dosesRemaining).toBe(0);
  expect(
    db.blocks
      .filter((b) => b.recallId === recall.id && b.unitId === unitId)
      .map((b) => b.dosesRemaining)
      .sort((a, b) => a - b),
  ).toEqual([11, 89]);
  const inv = await api.openInventory({ unitId });
  const saved = await api.saveCounts(inv.id, { version: inv.version, counts: [{ lotId: l.id, countedDoses: 105 }] });
  const sub = await api.submitInventory(inv.id, { version: saved.version });
  await other.approveInventory(inv.id, { version: sub.version });
  expect(balance(db, admin(), unitId, l)).toMatchObject({ onHand: 105, blocked: 105, available: 0 });
  expect(db.blocks.some((b) => b.recallId === recall.id && b.dosesRemaining === 5)).toBe(true);
  await api.endRecall(recall.id, { reason: "Fim do alerta" });
  expect(balance(db, admin(), unitId, l)).toMatchObject({ blocked: 0, available: 105 });
});
it("validade canônica atualiza recebimento, histórico, bloqueios, pedidos e inventário", async () => {
  const r = await api.createReceipt(receipt()),
    l = r.items[0]!.lots[0]!.lot;
  await api.createBlock({ unitId, lotId: l.id, doses: 1, reason: "Conferência" });
  const inv = await api.openInventory({ unitId });
  await api.saveCounts(inv.id, { version: inv.version, counts: [{ lotId: l.id, countedDoses: 10 }] });
  const fix = await api.requestExpiryCorrection(l.id, { expiresOn: "2028-02-29", reason: "Correção de digitação" });
  const approved = await createStockMock(manager()).approveRequest(fix.id, {});
  expect(approved.lines[0]).toMatchObject({ expiresOn: "2028-02-29", lot: { expiresOn: "2028-02-29" } });
  expect((await api.receipt(r.id)).items[0]!.lots[0]!.lot.expiresOn).toBe("2028-02-29");
  const movements = (await api.movements({ unitId, lotId: l.id })).items;
  expect(movements.length).toBeGreaterThan(0);
  expect(movements.every((m) => m.lot.expiresOn === "2028-02-29")).toBe(true);
  expect((await api.blocks({ unitId, lotId: l.id })).items[0]!.lot.expiresOn).toBe("2028-02-29");
  expect((await api.requests({ unitId })).items.find((v) => v.id === fix.id)?.lines[0]!.expiresOn).toBe("2028-02-29");
  expect((await api.inventory(inv.id)).counts[0]!.lot.expiresOn).toBe("2028-02-29");
});
it("alertas de decisão exigem permissão e excluem autores, editores e submetentes", async () => {
  const l = getStockState(admin()).lots[0]!;
  const loss = await api.recordLoss({ unitId, lotId: l.id, doses: 11, reason: "broken" });
  const hasLoss = async (s: C.SessionContext) =>
    (await createStockMock(s).alerts({ unitId })).items.some((a) => a.entityId === loss.request!.id);
  expect(await hasLoss(admin())).toBe(false);
  expect(await hasLoss(getMockSession("aplicador"))).toBe(false);
  expect(await hasLoss(manager())).toBe(true);
  const order = getSuppliesStore(admin()).orders.find((o) => o.status === "submitted")!;
  const s = manager();
  order.created.userId = admin().user.id;
  order.editorIds = [];
  order.submitted = { ...order.created };
  const hasOrder = async () => (await createStockMock(s).alerts({ unitId })).items.some((a) => a.entityId === order.id);
  expect(await hasOrder()).toBe(true);
  order.editorIds = [s.user.id];
  expect(await hasOrder()).toBe(false);
  order.editorIds = [];
  order.submitted.userId = s.user.id;
  expect(await hasOrder()).toBe(false);
  order.submitted.userId = admin().user.id;
  order.created.userId = s.user.id;
  expect(await hasOrder()).toBe(false);
  order.created.userId = admin().user.id;
  s.permissions = s.permissions.filter((p) => p !== "purchases.approve");
  expect(await hasOrder()).toBe(false);
});
it("alertas de recebimento respeitam os limites inclusivos de 7 e 30 dias", async () => {
  const r = await api.createReceipt(receipt());
  const stored = getStockState(admin()).receipts.find((v) => v.id === r.id)!;
  stored.items[0]!.priceVariancePercent = 6;
  const kinds = async () => (await api.alerts({ unitId })).items.filter((a) => a.entityId === r.id).map((a) => a.kind);
  expect(await kinds()).toEqual(expect.arrayContaining(["receipt_without_order", "receipt_price_above_order"]));
  suppliesMockControls.now = "2026-11-20T15:00:00Z";
  expect(await kinds()).toContain("receipt_without_order");
  suppliesMockControls.now = "2026-11-20T15:00:00.001Z";
  expect(await kinds()).not.toContain("receipt_without_order");
  suppliesMockControls.now = "2026-12-13T15:00:00Z";
  expect(await kinds()).toContain("receipt_price_above_order");
  suppliesMockControls.now = "2026-12-13T15:00:00.001Z";
  expect(await kinds()).not.toContain("receipt_price_above_order");
});
