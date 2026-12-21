import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { headOfficeOf, vaccineRows, visibleRows } from "@/features/stock/home/model";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { admin, unitId } from "./fixtures";

beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
});
const center = () => createStockMock(admin()).center({ unitId, detail: "workspace" });

it("uma linha por vacina, com o saldo das apresentações e as partes que não se repetem", async () => {
  const c = await center();
  const rows = vaccineRows(c);
  expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  for (const row of rows) {
    // O físico se abre em livres, reservadas, bloqueadas, vencidas e pendentes, sem contar uma dose duas vezes.
    expect(row.available + row.reserved + row.blocked).toBeLessThanOrEqual(row.physical);
    expect(row.available).toBe(c.rows.find((r) => r.vaccineId === row.id && r.unitId === unitId)?.available ?? 0);
  }
  const totals = rows.reduce((n, r) => n + r.available, 0);
  expect(totals).toBe(c.kpis.quantity.available);
});
it("a dose com cadastro pendente nunca aparece como disponível", async () => {
  const c = await center();
  const w = c.workspace!;
  const vaccine = w.catalog[0]!;
  const before = vaccineRows(c).find((r) => r.id === vaccine.id)!;
  w.pending = [
    {
      id: "10000000-0000-4000-8000-000000000001",
      unitId,
      vaccineId: vaccine.id,
      lotNumber: null,
      expiresOn: null,
      daysToExpiry: null,
      doses: 40,
      money: null,
    },
  ];
  const after = vaccineRows(c).find((r) => r.id === vaccine.id)!;
  expect(after.available).toBe(before.available);
  expect(after.pending).toBe(40);
  expect(after.flags.map((f) => f.code)).toContain("pending");
});
it("os três indicadores filtram a lista, e a vacina sem saldo fica à parte", async () => {
  const rows = vaccineRows(await center());
  for (const key of ["available", "reserved", "soon"] as const) {
    const { stocked, empty } = visibleRows(rows, key, "", "nome");
    expect(stocked.every((r) => r[key] > 0)).toBe(true);
    expect(stocked.length).toBe(rows.filter((r) => r[key] > 0).length);
    expect(empty).toEqual([]);
  }
  const all = visibleRows(rows, null, "", "nome");
  expect(all.empty.every((r) => r.physical === 0)).toBe(true);
  expect(all.stocked.length + all.empty.length).toBe(rows.length);
});
it("a busca acha pelo lote, pelo fabricante e pela vacina, sem acento", async () => {
  const rows = vaccineRows(await center());
  const found = (text: string) => visibleRows(rows, null, text, "nome").stocked.map((r) => r.name);
  expect(found("triplice")).toEqual(["Tríplice viral sintética"]);
  expect(found("DEMO-5")).toEqual(["Hepatite B sintética"]);
  expect(found("laboratorio exemplo 3")).toContain("Tríplice viral sintética");
  expect(found("nada disso")).toEqual([]);
});
it("a ordem pela validade começa pelo que vence antes", async () => {
  const { stocked } = visibleRows(vaccineRows(await center()), null, "", "validade");
  const days = stocked.map((r) => r.nextDays ?? Infinity);
  expect(days).toEqual([...days].sort((a, b) => a - b));
});
it("a Filial aponta a Matriz de onde vêm as compras; a própria Matriz, não", () => {
  const units = [
    { id: "a", name: "Matriz", legalEntityCnpj: "11222333000181" },
    { id: "b", name: "Filial", legalEntityCnpj: "11222333000262" },
    { id: "c", name: "Outra rede", legalEntityCnpj: "44555666000299" },
  ] as unknown as C.SessionContext["units"];
  expect(headOfficeOf(units, "b")).toBe("Matriz");
  expect(headOfficeOf(units, "a")).toBeNull();
  expect(headOfficeOf(units, "c")).toBeNull();
  expect(headOfficeOf(units, undefined)).toBeNull();
});
