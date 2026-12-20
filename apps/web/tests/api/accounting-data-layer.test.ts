// Camada de dados REAL do Contábil (ADR-0056 e ADR-0058), contra um fetch simulado. Confere em cada operação a rota, o método, os
// filtros, o X-Unit-Id, o anti-CSRF e a Idempotency-Key, e o nome do arquivo do diário.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createAccountingData } from "@/features/accounting/data";
import { getMockSession } from "@/mocks/session";

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("financeiro");
const ID = "01890000-0000-7000-8000-000000000001";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const last = () => fetchMock.mock.calls.at(-1)![0] as Request;
const api = () => createAccountingData(session);
type Api = ReturnType<typeof api>;
const company = "11222333";
const asset = {
  name: "Câmara fria",
  kind: "cold_chain",
  use: "service",
  cost: "12000.00",
  acquiredOn: "2026-10-01",
  inServiceOn: null,
  lifeMonths: 120,
  firstUsedOn: null,
  manufacturer: null,
  model: null,
  serialNumber: null,
  equipmentId: null,
  note: null,
} as const;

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
  { name: "context", call: (a) => a.context(), method: "GET", path: "context" },
  {
    name: "updateSettings",
    call: (a) => a.updateSettings({ startMonth: "2027-01" }),
    method: "PUT",
    path: "settings",
    body: { startMonth: "2027-01" },
  },
  { name: "accounts", call: (a) => a.accounts(), method: "GET", path: "accounts" },
  {
    name: "createAccount",
    call: (a) => a.createAccount({ parentId: ID, code: " 5.3.11 ", name: " Cafezinho " }),
    method: "POST",
    path: "accounts",
    body: { parentId: ID, code: "5.3.11", name: "Cafezinho", deductible: true },
  },
  {
    name: "updateAccount",
    call: (a) => a.updateAccount(ID, { version: 2, deductible: false }),
    method: "PATCH",
    path: `accounts/${ID}`,
    body: { version: 2, deductible: false },
  },
  { name: "costCenters", call: (a) => a.costCenters(), method: "GET", path: "cost-centers" },
  {
    name: "createCostCenter",
    call: (a) => a.createCostCenter({ name: "Marketing" }),
    method: "POST",
    path: "cost-centers",
    body: { name: "Marketing" },
  },
  {
    name: "updateCostCenter",
    call: (a) => a.updateCostCenter(ID, { version: 1, status: "inactive" }),
    method: "PATCH",
    path: `cost-centers/${ID}`,
    body: { version: 1, status: "inactive" },
  },
  { name: "mappings", call: (a) => a.mappings(), method: "GET", path: "mappings" },
  {
    name: "updateMappings",
    call: (a) => a.updateMappings({ items: [{ target: "category", id: ID, accountId: null }] }),
    method: "PUT",
    path: "mappings",
    body: { items: [{ target: "category", id: ID, accountId: null, costCenterId: null }] },
  },
  {
    name: "statement",
    call: (a) => a.statement({ company, from: "2026-10", to: "2026-12" }),
    method: "GET",
    path: "income-statement",
    query: { company, from: "2026-10", to: "2026-12" },
  },
  {
    name: "entries",
    call: (a) =>
      a.entries({ legalEntityId: ID, month: "2026-12", accountId: ID, kind: "title", search: "luz", limit: 30 }),
    method: "GET",
    path: "entries",
    query: { legalEntityId: ID, month: "2026-12", accountId: ID, kind: "title", search: "luz", limit: "30" },
  },
  {
    name: "trialBalance",
    call: (a) => a.trialBalance({ company, month: "2026-12" }),
    method: "GET",
    path: "trial-balance",
    query: { company, month: "2026-12" },
  },
  { name: "closings", call: (a) => a.closings(), method: "GET", path: "closings" },
  {
    name: "close",
    call: (a) => a.close({ month: "2026-12", acknowledged: ["cash_in_transit"], note: "" }),
    method: "POST",
    path: "closings",
    key: true,
    body: { month: "2026-12", acknowledged: ["cash_in_transit"], note: null },
  },
  {
    name: "reopen",
    call: (a) => a.reopen(ID, { reason: "Faltou nota" }),
    method: "POST",
    path: `closings/${ID}/reopen`,
    key: true,
    body: { reason: "Faltou nota" },
  },
  {
    name: "waiveDocument",
    call: (a) => a.waiveDocument({ titleId: ID, reason: "Sem nota" }),
    method: "POST",
    path: "document-waivers",
    key: true,
    body: { titleId: ID, reason: "Sem nota" },
  },
  {
    name: "revokeWaiver",
    call: (a) => a.revokeWaiver(ID),
    method: "POST",
    path: `document-waivers/${ID}/revoke`,
    key: true,
  },
  {
    name: "losses",
    call: (a) => a.losses({ company, pending: "true", limit: 30 }),
    method: "GET",
    path: "losses",
    query: { company, pending: "true", limit: "30" },
  },
  {
    name: "reviewDisposal",
    call: (a) => a.reviewDisposal(ID, { decision: "nondeductible", note: "Sem laudo" }),
    method: "POST",
    path: `losses/disposals/${ID}/review`,
    key: true,
    body: { decision: "nondeductible", reportNumber: null, reportOn: null, authority: null, note: "Sem laudo" },
  },
  {
    name: "fixedAssets",
    call: (a) => a.fixedAssets({ company, month: "2026-11", kind: "power", situation: "waiting", limit: 30 }),
    method: "GET",
    path: "fixed-assets",
    query: { company, month: "2026-11", kind: "power", situation: "waiting", limit: "30" },
  },
  { name: "fixedAssetOptions", call: (a) => a.fixedAssetOptions(), method: "GET", path: "fixed-assets/options" },
  { name: "fixedAsset", call: (a) => a.fixedAsset(ID), method: "GET", path: `fixed-assets/${ID}` },
  {
    name: "createFixedAsset",
    call: (a) => a.createFixedAsset({ ...asset, source: "purchase", titleId: ID, unitId: ID, note: " " }),
    method: "POST",
    path: "fixed-assets",
    key: true,
    body: { ...asset, source: "purchase", titleId: ID, unitId: ID },
  },
  {
    name: "updateFixedAsset",
    call: (a) => a.updateFixedAsset(ID, { ...asset, version: 3 }),
    method: "PATCH",
    path: `fixed-assets/${ID}`,
    body: { ...asset, version: 3 },
  },
  {
    name: "moveFixedAsset",
    call: (a) => a.moveFixedAsset(ID, { unitId: ID, movedOn: "2026-11-01", reason: "Filial", version: 1 }),
    method: "POST",
    path: `fixed-assets/${ID}/moves`,
    key: true,
    body: { unitId: ID, movedOn: "2026-11-01", reason: "Filial", version: 1 },
  },
  {
    name: "disposeFixedAsset",
    call: (a) => a.disposeFixedAsset(ID, { kind: "sold", disposedOn: "2026-11-01", reason: "Venda", version: 1 }),
    method: "POST",
    path: `fixed-assets/${ID}/disposal`,
    key: true,
    body: { kind: "sold", disposedOn: "2026-11-01", reason: "Venda", version: 1 },
  },
  {
    name: "undoFixedAssetDisposal",
    call: (a) => a.undoFixedAssetDisposal(ID, { reason: "Engano", version: 2 }),
    method: "POST",
    path: `fixed-assets/${ID}/disposal/undo`,
    key: true,
    body: { reason: "Engano", version: 2 },
  },
  {
    name: "cancelFixedAsset",
    call: (a) => a.cancelFixedAsset(ID, { reason: "Em dobro", version: 2 }),
    method: "POST",
    path: `fixed-assets/${ID}/cancel`,
    key: true,
    body: { reason: "Em dobro", version: 2 },
  },
];

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("fachada do Contábil (API real)", () => {
  it("cobre exatamente as operações da fachada", () => {
    expect([...CASES.map((c) => c.name), "downloadJournal", "downloadFixedAssets"].sort()).toEqual(
      Object.keys(api()).sort(),
    );
  });

  it.each(CASES)("$name: rota, método, filtros, CSRF e idempotência", async (c) => {
    // Resposta fora do contrato: a fachada recusa (`internal_error`), mas a requisição já saiu.
    fetchMock.mockImplementation(async () => Response.json({ inesperado: true }, { status: 200 }));
    await expect(c.call(api())).rejects.toMatchObject({ problem: { code: "internal_error" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname]).toEqual([c.method, `/api/v1/accounting/${c.path}`]);
    expect(Object.fromEntries(url.searchParams)).toEqual(c.query ?? {});
    expect(request.headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    if (c.key) expect(request.headers.get("idempotency-key")).toMatch(uuid);
    else expect(request.headers.get("idempotency-key")).toBeNull();
    if (c.body !== undefined) expect(await request.clone().json()).toEqual(c.body);
  });

  it.each([
    ["downloadJournal", "journal-export", "diario-contabil_11222333_2026-12.csv"],
    ["downloadFixedAssets", "fixed-assets/export", "imobilizado_11222333_2026-12.csv"],
  ] as const)("%s: o arquivo baixa com o nome que a API deu", async (name, path, fileName) => {
    fetchMock.mockImplementation(
      async () =>
        new Response("Data;Conta Débito", {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="${fileName}"`,
          },
        }),
    );
    const file = await api()[name]({ company, month: "2026-12", format: "csv" });
    expect(file.fileName).toBe(fileName);
    expect(await file.blob.text()).toBe("Data;Conta Débito");
    const url = new URL(last().url);
    expect(url.pathname).toBe(`/api/v1/accounting/${path}`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ company, month: "2026-12", format: "csv" });
    expect(last().headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
  });

  it("sem escopo, com os dois escopos ou com id inválido, nada é pedido", async () => {
    const refused = { problem: { code: "validation_failed" } };
    await expect(api().trialBalance({ month: "2026-12" })).rejects.toMatchObject(refused);
    await expect(api().trialBalance({ month: "2026-12", company, legalEntityId: ID })).rejects.toMatchObject(refused);
    await expect(api().statement({ company, from: "2026-01", to: "2027-01" })).rejects.toMatchObject(refused);
    await expect(api().reopen("nao-e-uuid", { reason: "Faltou nota" })).rejects.toMatchObject({
      problem: { code: "resource.not_found" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
