import { beforeEach, describe, it, expect } from "vitest";
import { moneyToCents, type StockWorkspace, StockCenterSchema } from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { admin, unitId } from "./fixtures";
import { linesOf, norm, affected, matches, priorityURL } from "@/features/stock/workspace/model";
import { groupIssues } from "@/features/stock/workspace/priorities";

beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
describe("Projeção da central de estoque", () => {
  it("preserva as quantidades oficiais em cada unidade e nos detalhes consolidados, sem custo zero implícito", async () => {
    const data = createStockMock(admin());
    for (const id of [unitId, undefined]) {
      const center = StockCenterSchema.parse(await data.center({ unitId: id, detail: "workspace" }));
      const old = await data.center({ unitId: id });
      expect(center.kpis).toEqual(old.kpis);
      const rows = linesOf(center);
      for (const k of ["physical", "reserved", "available", "expired"] as const) {
        expect(rows.reduce((s, r) => s + r[k], 0)).toBe(center.kpis.quantity[k]);
      }
      expect(rows.reduce((s, r) => s + r.blocked, 0)).toBe(center.kpis.quantity.quarantine);
      expect(rows.reduce((s, r) => s + r.soon, 0)).toBe(center.kpis.quantity.expiringSoon);
      expect(rows.reduce((s, r) => s + r.missing, 0)).toBe(center.kpis.money!.unknownCostDoses);
      expect(rows.reduce((s, r) => s + (r.cost === null ? 0n : moneyToCents(r.cost)), 0n)).toBe(
        moneyToCents(center.kpis.money!.costValue),
      );
      for (const row of rows) {
        expect(row.physical).toBe(row.available + row.reserved + row.blocked + row.expired + row.pending);
        expect(row.positions.filter((p) => affected(p, "soon")).reduce((s, p) => s + p.physical, 0)).toBe(row.soon);
        if (row.missing === row.physical) expect(row.cost).toBeNull();
        if (row.product) {
          expect(row.search).toContain(norm(row.product.manufacturer));
          expect(row.search).toContain(norm(row.product.tradeName));
          for (const value of [...row.product.codes, row.product.gtin])
            if (value) expect(row.search).toContain(norm(value));
        }
      }
    }
  });
  it("reúne as origens sem imputar a apresentação ou a validade de outro lote", async () => {
    const center = await createStockMock(admin()).center({ unitId, detail: "workspace" });
    const w = center.workspace!;
    const b = w.lots[0]!;
    const p: StockWorkspace["pending"][number] = {
      id: "10000000-0000-4000-8000-000000000001",
      unitId,
      vaccineId: b.lot.product.vaccineId,
      lotNumber: null,
      expiresOn: null,
      daysToExpiry: null,
      doses: 10,
      money: { costValue: null },
    };
    w.pending = [
      p,
      {
        ...p,
        id: "10000000-0000-4000-8000-000000000002",
        daysToExpiry: 30,
        expiresOn: "2026-12-13",
        doses: 2,
        money: { costValue: "10.25" },
      },
    ];
    const rows = linesOf(center);
    const row = rows.find((r) => r.key === p.vaccineId)!;
    expect(row).toMatchObject({
      product: null,
      pending: 12,
      physical: 12,
      available: 0,
      unknown: 10,
      missing: 10,
      cost: "10.25",
      soon: 2,
    });
    expect(matches(row, "empty")).toBe(false);
    expect(rows.find((r) => r.key === b.lot.product.id)?.pending).toBe(0);
    const grouped = groupIssues(w, [], true);
    expect(grouped.filter((g) => g.kind === "registration_pending")).toHaveLength(1);
    expect(grouped.find((g) => g.kind === "registration_pending")!.items).toHaveLength(2);
    expect(priorityURL(unitId, p.vaccineId, true)).toContain("semCusto=1");
  });
  it("elimina alertas repetidos por chave e não inventa custo no perfil operacional", async () => {
    const mock = createStockMock(getMockSession("aplicador"));
    const center = StockCenterSchema.parse(await mock.center({ unitId, detail: "workspace" }));
    expect(center.workspace!.lots.every((b) => b.money === null)).toBe(true);
    expect(center.workspace!.units.map((u) => u.id)).toEqual([unitId]);
    const { items } = await mock.alerts({ unitId });
    expect(items.length).toBeGreaterThan(0);
    const alerts = groupIssues(center.workspace!, items, false);
    expect(alerts).toEqual(groupIssues(center.workspace!, [...items, ...items], false));
    expect(alerts.some((a) => a.kind === "cost")).toBe(false);
    expect(linesOf(center).every((r) => r.cost === null)).toBe(true);
  });
});
