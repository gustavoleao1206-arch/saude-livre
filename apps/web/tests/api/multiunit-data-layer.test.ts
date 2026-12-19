// Camada de dados REAL do M10 (ADR-0024 e decisão M10-3): a transferência entre unidades e a venda de outra unidade
// para o caixa, contra um fetch simulado. Confere em cada operação a rota, o método, os filtros, o X-Unit-Id da unidade
// ativa, o anti-CSRF e a Idempotency-Key (só nas criações e nos passos que a API exige).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createOtherUnitSalesData } from "@/features/sales/other-unit-data";
import { createStockTransfersData } from "@/features/stock/transfers-data";
import { getMockSession } from "@/mocks/session";

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("gerente");
const unitId = session.activeUnitId;
const ID = "01890000-0000-7000-8000-000000000001";
const ID2 = "01890000-0000-7000-8000-000000000002";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const requests = () => fetchMock.mock.calls.map(([input]) => input as Request);
const last = () => requests().at(-1)!;

const apis = () => ({
  transfers: createStockTransfersData(session),
  otherUnit: createOtherUnitSalesData(session),
});
type Apis = ReturnType<typeof apis>;

interface Case {
  readonly name: string;
  readonly call: (a: Apis) => Promise<unknown>;
  readonly method: string;
  readonly path: string;
  readonly query?: Record<string, string>;
  readonly key?: true;
  readonly body?: unknown;
}

const lines = [{ lotId: ID2, doses: 3 }];
const CASES: readonly Case[] = [
  {
    name: "transfers.list",
    call: (a) => a.transfers.list({ unitId, direction: "incoming", open: "true" }),
    method: "GET",
    path: "stock/transfers",
    query: { unitId, direction: "incoming", open: "true" },
  },
  { name: "transfers.units", call: (a) => a.transfers.units(), method: "GET", path: "stock/transfers/units" },
  { name: "transfers.get", call: (a) => a.transfers.get(ID), method: "GET", path: `stock/transfers/${ID}` },
  {
    name: "transfers.request",
    call: (a) =>
      a.transfers.request({
        fromUnitId: ID,
        toUnitId: unitId,
        items: [{ productId: ID2, doses: 4 }],
        note: " Campanha ",
      }),
    method: "POST",
    path: "stock/transfers/requests",
    key: true,
    body: { fromUnitId: ID, toUnitId: unitId, items: [{ productId: ID2, doses: 4 }], note: "Campanha" },
  },
  {
    name: "transfers.dispatchDirect",
    call: (a) => a.transfers.dispatchDirect({ fromUnitId: unitId, toUnitId: ID, lines, temperature: 4.5 }),
    method: "POST",
    path: "stock/transfers",
    key: true,
  },
  {
    name: "transfers.approve",
    call: (a) => a.transfers.approve(ID, { version: 1 }),
    method: "POST",
    path: `stock/transfers/${ID}/approve`,
    key: true,
    body: { version: 1 },
  },
  {
    name: "transfers.dispatch",
    call: (a) => a.transfers.dispatch(ID, { version: 1, lines, temperature: 5 }),
    method: "POST",
    path: `stock/transfers/${ID}/dispatch`,
    key: true,
  },
  {
    name: "transfers.reject",
    call: (a) => a.transfers.reject(ID, { version: 1, reason: "Sem estoque" }),
    method: "POST",
    path: `stock/transfers/${ID}/reject`,
  },
  {
    name: "transfers.cancel",
    call: (a) => a.transfers.cancel(ID, { version: 2, reason: "A caixa não saiu" }),
    method: "POST",
    path: `stock/transfers/${ID}/cancel`,
  },
  {
    name: "transfers.receive",
    call: (a) => a.transfers.receive(ID, { version: 2, temperature: 5, counts: [{ lineId: ID2, doses: 3 }] }),
    method: "POST",
    path: `stock/transfers/${ID}/receive`,
    key: true,
  },
  {
    name: "transfers.resolve",
    call: (a) =>
      a.transfers.resolve(ID, { version: 3, note: "Contagem refeita", lines: [{ lineId: ID2, resolution: "found" }] }),
    method: "POST",
    path: `stock/transfers/${ID}/resolve`,
  },
  {
    name: "transfers.resolveFiscalIssue",
    call: (a) =>
      a.transfers.resolveFiscalIssue(ID, ID2, { resolution: "note_cancelled", note: " Cancelada no emissor " }),
    method: "POST",
    path: `stock/transfers/${ID}/fiscal-issues/${ID2}/resolve`,
    body: { resolution: "note_cancelled", nfeKey: null, note: "Cancelada no emissor" },
  },
  {
    name: "otherUnit.find",
    call: (a) => a.otherUnit.find({ unitId, number: 12, personId: ID }),
    method: "GET",
    path: "sales/other-units",
    query: { unitId, number: "12", personId: ID },
  },
];

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("fachadas do M10 (API real)", () => {
  it("cobre exatamente as operações das duas fachadas", () => {
    const operations = Object.entries(apis()).flatMap(([api, ops]) => Object.keys(ops).map((op) => `${api}.${op}`));
    expect(CASES.map((c) => c.name).sort()).toEqual(operations.sort());
  });

  it.each(CASES)("$name: rota, método, filtros, unidade, CSRF e idempotência", async (c) => {
    // Resposta fora do contrato: a fachada recusa (`internal_error`), mas a requisição já saiu.
    fetchMock.mockImplementation(async () => Response.json({ inesperado: true }, { status: 200 }));
    await expect(c.call(apis())).rejects.toMatchObject({ problem: { code: "internal_error" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname]).toEqual([c.method, `/api/v1/${c.path}`]);
    const { limit, ...filters } = Object.fromEntries(url.searchParams);
    if (c.query) expect(filters).toEqual(c.query);
    if (limit !== undefined) expect(limit).toBe("25");
    expect(request.headers.get(C.UNIT_HEADER)).toBe(unitId);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    if (c.key) expect(request.headers.get("idempotency-key")).toMatch(uuid);
    else expect(request.headers.get("idempotency-key")).toBeNull();
    if (c.body !== undefined) expect(await request.clone().json()).toEqual(c.body);
  });

  it("corpo inválido e id fora do formato não chamam a API", async () => {
    await expect(
      apis().transfers.dispatchDirect({ fromUnitId: unitId, toUnitId: ID, lines: [], temperature: 5 }),
    ).rejects.toMatchObject({ problem: { code: "validation_failed" } });
    await expect(apis().transfers.get("nao-e-uuid")).rejects.toMatchObject({ problem: { code: "resource.not_found" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
