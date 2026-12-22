// Camada de dados REAL do M10c (ADR-0030): o acerto entre CNPJs da rede, contra um fetch simulado. Confere em cada
// operação a rota, o método, os filtros, o X-Unit-Id da unidade ativa, o anti-CSRF e a Idempotency-Key (só no
// fechamento, no acerto e no estorno).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createIntercompanyData } from "@/features/finance/intercompany-data";
import { getMockSession } from "@/mocks/session";

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("gerente");
const unitId = session.activeUnitId;
const ID = "01890000-0000-7000-8000-000000000001";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const requests = () => fetchMock.mock.calls.map(([input]) => input as Request);
const last = () => requests().at(-1)!;

const api = () => createIntercompanyData(session);
type Api = ReturnType<typeof api>;

interface Case {
  readonly name: keyof Api;
  readonly call: (a: Api) => Promise<unknown>;
  readonly method: string;
  readonly path: string;
  readonly query?: Record<string, string>;
  readonly key?: true;
  readonly body?: unknown;
}
const CASES: readonly Case[] = [
  { name: "settings", call: (a) => a.settings(), method: "GET", path: "finance/intercompany/settings" },
  {
    name: "updateSettings",
    call: (a) => a.updateSettings({ version: 1, feePerDose: " 2.5 " }),
    method: "PATCH",
    path: "finance/intercompany/settings",
    body: { version: 1, feePerDose: "2.5" },
  },
  {
    name: "entries",
    call: (a) => a.entries({ competence: "2026-11", kind: "dose", open: "true" }),
    method: "GET",
    path: "finance/intercompany/entries",
    query: { competence: "2026-11", kind: "dose", open: "true" },
  },
  {
    name: "balance",
    call: (a) => a.balance("2026-11"),
    method: "GET",
    path: "finance/intercompany/balances",
    query: { competence: "2026-11" },
  },
  { name: "position", call: (a) => a.position(), method: "GET", path: "finance/intercompany/position" },
  {
    name: "settle",
    call: (a) =>
      a.settle(ID, {
        creditorLegalEntityId: ID,
        debtorLegalEntityId: ID,
        amount: "360.00",
        settledOn: "2026-12-10",
        debtorAccountId: ID,
        creditorAccountId: ID,
      }),
    method: "POST",
    path: `finance/intercompany/closings/${ID}/settlements`,
    key: true,
    body: {
      creditorLegalEntityId: ID,
      debtorLegalEntityId: ID,
      amount: "360.00",
      settledOn: "2026-12-10",
      debtorAccountId: ID,
      creditorAccountId: ID,
      reference: null,
    },
  },
  {
    name: "closings",
    call: (a) => a.closings({ status: "closed" }),
    method: "GET",
    path: "finance/intercompany/closings",
    query: { status: "closed" },
  },
  { name: "closing", call: (a) => a.closing(ID), method: "GET", path: `finance/intercompany/closings/${ID}` },
  {
    name: "close",
    call: (a) => a.close({ competence: "2026-11", dueOn: "2026-12-10", note: " Primeiro acerto " }),
    method: "POST",
    path: "finance/intercompany/closings",
    key: true,
    body: { competence: "2026-11", dueOn: "2026-12-10", note: "Primeiro acerto" },
  },
  {
    name: "reverse",
    call: (a) => a.reverse(ID, { version: 1, reason: "Fechado antes da hora" }),
    method: "POST",
    path: `finance/intercompany/closings/${ID}/reverse`,
    key: true,
  },
];

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("fachada do acerto entre CNPJs (API real)", () => {
  it("cobre exatamente as operações da fachada", () => {
    expect(CASES.map((c) => c.name).sort()).toEqual(Object.keys(api()).sort());
  });

  it.each(CASES)("$name: rota, método, filtros, unidade, CSRF e idempotência", async (c) => {
    // Resposta fora do contrato: a fachada recusa (`internal_error`), mas a requisição já saiu.
    fetchMock.mockImplementation(async () => Response.json({ inesperado: true }, { status: 200 }));
    await expect(c.call(api())).rejects.toMatchObject({ problem: { code: "internal_error" } });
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
    await expect(api().close({ competence: "2026-13", dueOn: "2026-12-10" })).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
    await expect(api().updateSettings({ version: 1 })).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
    await expect(api().closing("nao-e-uuid")).rejects.toMatchObject({ problem: { code: "resource.not_found" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
