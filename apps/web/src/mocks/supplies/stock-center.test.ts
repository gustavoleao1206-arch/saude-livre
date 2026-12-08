import { describe, expect, it } from "vitest";
import { getMockSession } from "@/mocks/session";
import { createStockMock } from "./stock";

/** ADR-0045: a central fictícia sai do mesmo estado do estoque fictício e obedece ao contrato. */
describe("central do estoque fictícia", () => {
  it("soma as doses da semente sem contar a mesma dose duas vezes; administrador vê os valores", async () => {
    const session = getMockSession("admin");
    const stock = createStockMock(session);
    const c = await stock.center({ unitId: session.activeUnitId!, periodDays: "90" });
    const q = c.kpis.quantity;
    expect(q.physical).toBeGreaterThan(0);
    expect(q.available + q.reserved + q.quarantine + q.expired).toBe(q.physical);
    expect(c.expiryBands.reduce((s, b) => s + b.doses, 0)).toBe(q.physical);
    expect(c.scope.financial).toBe(true);
    expect(c.kpis.money).not.toBeNull();
    // Os lotes DEMO vêm do saldo inicial sem custo: contados à parte, nunca como zero.
    expect(c.kpis.money!.unknownCostDoses).toBeGreaterThan(0);
    expect(c.rows.every((r) => r.minimum === 300 && r.ideal === 400 && r.maximum === 600)).toBe(true);
    const lots = await stock.centerLots({ unitId: session.activeUnitId! });
    expect(lots.items.reduce((s, l) => s + l.physical, 0)).toBe(q.physical);
    expect(lots.items.some((l) => l.blockOrigins.includes("recall"))).toBe(true);
  });

  it("sem custos o dinheiro some; sem leitura do estoque, recusa", async () => {
    const vaccinator = createStockMock(getMockSession("aplicador"));
    const c = await vaccinator.center({});
    expect(c.scope.financial).toBe(false);
    expect(c.kpis.money).toBeNull();
    expect(c.rows.every((r) => r.money === null)).toBe(true);
    const reception = createStockMock(getMockSession("recepcao"));
    await expect(reception.center({})).rejects.toMatchObject({ problem: { code: "access.forbidden" } });
  });
});
