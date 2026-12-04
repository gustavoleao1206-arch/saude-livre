// API fictícia do estoque (Claude): a conferência do dia e o frasco multidose aberto (ADR-0038, contratos 0.40.0),
// com as mesmas regras da API real.
import { beforeEach, expect, it } from "vitest";
import { createStockMock } from "@/mocks/supplies/stock";
import { balance, getStockState } from "@/mocks/supplies/stock-state";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { getMockSession } from "@/mocks/session";
import { admin, unitId } from "./fixtures";

beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});

const onHand = (lotId: string) => {
  const db = getStockState(admin());
  return balance(
    db,
    admin(),
    unitId,
    db.lots.find((l) => l.id === lotId)!,
  ).onHand;
};

it("a conferência do dia exige os lotes do dia e fecha sozinha quando tudo bate, sem mostrar o esperado", async () => {
  const counter = createStockMock(getMockSession("aplicador"));
  let r = await counter.openInventory({ unitId, scope: "daily" });
  expect(r).toMatchObject({ scope: "daily", status: "open", day: "2026-11-13" });
  // As sementes movimentaram hoje, e o DEMO-2 tem o frasco aberto.
  const vialLot = getStockState(admin()).openVials[0]!.lot.id;
  expect(r.dayLots).toContain(vialLot);
  expect(r.dayLots).toEqual([...r.dayLots].sort());
  await expect(counter.submitInventory(r.id, { version: r.version })).rejects.toMatchObject({
    code: "stock.daily_check_incomplete",
    problem: { detail: `Falta contar ${r.dayLots.length} lotes do dia.` },
  });
  r = await counter.saveCounts(r.id, {
    version: r.version,
    counts: r.dayLots.map((lotId) => ({ lotId, countedDoses: onHand(lotId) })),
  });
  r = await counter.submitInventory(r.id, { version: r.version });
  expect(r.status).toBe("closed");
  expect(r.counts.every((c) => c.expectedDoses === null && c.dayApplications === null)).toBe(true);
  // Nada a aprovar; a próxima abre na hora.
  expect((await createStockMock(admin()).alerts({ unitId })).items.map((a) => a.kind)).not.toContain(
    "inventory_awaiting_approval",
  );
  await expect(counter.openInventory({ unitId, scope: "daily" })).resolves.toMatchObject({ status: "open" });
});

it("com diferença, espera quem aprova (aviso crítico), e quem contou não cancela a contagem enviada", async () => {
  const counter = createStockMock(getMockSession("aplicador"));
  const api = createStockMock(admin());
  let r = await counter.openInventory({ unitId, scope: "daily" });
  r = await counter.saveCounts(r.id, {
    version: r.version,
    counts: r.dayLots.map((lotId, i) => ({ lotId, countedDoses: onHand(lotId) - (i === 0 ? 1 : 0) })),
  });
  r = await counter.submitInventory(r.id, { version: r.version });
  expect(r.status).toBe("submitted");
  expect((await api.alerts({ unitId })).items.filter((a) => a.kind === "inventory_awaiting_approval")).toEqual([
    expect.objectContaining({
      severity: "critical",
      entityType: "stock_inventory",
      entityId: r.id,
      message: "Conferência do dia com diferença em 1 lote, aguardando sua aprovação",
    }),
  ]);
  await expect(counter.cancelInventory(r.id, { version: r.version, reason: "Contei errado" })).rejects.toMatchObject({
    code: "access.forbidden",
  });
  const seen = await api.inventory(r.id);
  expect(seen.counts[0]).toMatchObject({ difference: -1, dayApplications: 0 });
  expect((await api.approveInventory(r.id, { version: seen.version })).status).toBe("approved");
});

it("o frasco aberto aparece na lista; vencido, vira aviso de perda, e a perda pelo motivo o fecha", async () => {
  const api = createStockMock(admin());
  const [vial] = (await api.openVials({ unitId })).items;
  expect(vial).toMatchObject({ status: "open", dosesUsed: 3, remainingDoses: 7, expired: false });
  expect(vial!.lot.lotNumber).toBe("DEMO-2");
  expect((await api.alerts({ unitId })).items.map((a) => a.kind)).not.toContain("open_vial_expired");

  suppliesMockControls.now = "2026-11-13T21:00:00Z";
  expect((await api.openVials({ unitId })).items[0]).toMatchObject({ id: vial!.id, expired: true });
  expect((await api.alerts({ unitId })).items.filter((a) => a.kind === "open_vial_expired")).toEqual([
    expect.objectContaining({
      severity: "critical",
      entityType: "stock_open_vial",
      entityId: vial!.id,
      message: expect.stringContaining("o frasco aberto venceu (registre a perda de 7 doses)"),
    }),
  ]);
  // O frasco informado precisa ser deste lote.
  const other = getStockState(admin()).lots.find((l) => l.id !== vial!.lot.id)!;
  await expect(
    api.recordLoss({ unitId, lotId: other.id, doses: 1, reason: "opened_vial_expired", openVialId: vial!.id }),
  ).rejects.toMatchObject({ code: "validation_failed", problem: { errors: [{ path: "openVialId" }] } });
  const loss = await api.recordLoss({ unitId, lotId: vial!.lot.id, doses: 7, reason: "opened_vial_expired" });
  expect(loss.outcome).toBe("posted");
  expect((await api.openVials({ unitId })).items).toEqual([]);
  expect((await api.openVials({ unitId, status: "discarded" })).items).toEqual([
    expect.objectContaining({ id: vial!.id, closeReason: "loss", remainingDoses: 0 }),
  ]);
  expect((await api.alerts({ unitId })).items.map((a) => a.kind)).not.toContain("open_vial_expired");
});
