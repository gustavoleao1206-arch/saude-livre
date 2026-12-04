// Camada de dados REAL da central de avisos (ADR-0025) contra um fetch simulado: rota, método, filtros, X-Unit-Id da
// unidade ativa, anti-CSRF e Idempotency-Key só no "visto".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createNotificationsData } from "@/features/notifications/data";
import { getMockSession } from "@/mocks/session";

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("gerente");
const unitId = session.activeUnitId;
const KEY = "stock:transfer_to_receive:01890000-0000-7000-8000-000000000001";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const last = () => fetchMock.mock.calls.at(-1)![0] as Request;
const api = () => createNotificationsData(session);
const items = C.NOTIFICATION_ROUTINES.map((routine) => ({
  routine,
  enabled: true,
  // Só as rotinas com prazo levam os dias (o lote perto do vencimento e, desde a 0.40.0, o inventário atrasado).
  days: C.NOTIFICATION_ROUTINE_CATALOG[routine].days?.default ?? null,
}));

const CASES = [
  { name: "list", call: () => api().list(), method: "GET", path: "notifications", query: { unitId }, key: false },
  { name: "markSeen", call: () => api().markSeen([KEY]), method: "POST", path: "notifications/seen", key: true },
  { name: "settings", call: () => api().settings(), method: "GET", path: "notification-settings", key: false },
  {
    name: "updateSettings",
    call: () => api().updateSettings({ items }),
    method: "PUT",
    path: "notification-settings",
    key: false,
  },
] as const;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("fachada da central de avisos (API real)", () => {
  it("cobre exatamente as operações da fachada", () => {
    expect(CASES.map((c) => c.name).sort()).toEqual(Object.keys(api()).sort());
  });

  it.each(CASES)("$name: rota, método, filtros, unidade, CSRF e idempotência", async (c) => {
    fetchMock.mockImplementation(async () => Response.json({ inesperado: true }, { status: 200 }));
    await expect(c.call()).rejects.toMatchObject({ problem: { code: "internal_error" } });
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname]).toEqual([c.method, `/api/v1/${c.path}`]);
    if ("query" in c) expect(Object.fromEntries(url.searchParams)).toEqual(c.query);
    expect(request.headers.get(C.UNIT_HEADER)).toBe(unitId);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    if (c.key) expect(request.headers.get("idempotency-key")).toMatch(uuid);
    else expect(request.headers.get("idempotency-key")).toBeNull();
  });

  it("chave fora do formato e rotina sem prazo com prazo não chamam a API", async () => {
    await expect(api().markSeen(["qualquer coisa"])).rejects.toMatchObject({ problem: { code: "validation_failed" } });
    const comPrazo = items.map((i) => (i.routine === "title_overdue" ? { ...i, days: 3 } : i));
    await expect(api().updateSettings({ items: comPrazo })).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
