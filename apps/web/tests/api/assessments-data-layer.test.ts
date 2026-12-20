// Camada de dados REAL da apuração de CBS e IBS e das retenções (ADR-0057), contra um fetch simulado: a rota, o método, os
// filtros, o X-Unit-Id, o anti-CSRF e a Idempotency-Key, e o nome do arquivo das retenções.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createFiscalData } from "@/features/fiscal/data";
import { getMockSession } from "@/mocks/session";

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("financeiro");
const ID = "01890000-0000-7000-8000-000000000001";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const last = () => fetchMock.mock.calls.at(-1)![0] as Request;
const api = () => createFiscalData(session);
type Api = ReturnType<typeof api>;
const target = { company: "11222333", month: "2027-01" };
const official = { debits: "10", credits: "4", balance: "6" };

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
  { name: "assessment", call: (a) => a.assessment({}), method: "GET", path: "assessments" },
  { name: "assessment", call: (a) => a.assessment(target), method: "GET", path: "assessments", query: target },
  {
    name: "closeAssessment",
    call: (a) => a.closeAssessment({ ...target, expected: { cbs: "36.00", ibs: "-4.00" }, note: "" }),
    method: "POST",
    path: "assessments/closings",
    key: true,
    body: { ...target, expected: { cbs: "36.00", ibs: "-4.00" }, acknowledged: [], note: null },
  },
  {
    name: "reopenAssessment",
    call: (a) => a.reopenAssessment(ID, { reason: "Faltou nota" }),
    method: "POST",
    path: `assessments/closings/${ID}/reopen`,
    key: true,
    body: { reason: "Faltou nota" },
  },
  {
    name: "adjustAssessment",
    call: (a) => a.adjustAssessment({ ...target, tax: "cbs", amount: "-1.50", reason: "Compensação" }),
    method: "POST",
    path: "assessments/adjustments",
    key: true,
    body: { ...target, tax: "cbs", amount: "-1.50", reason: "Compensação" },
  },
  {
    name: "revokeAssessmentAdjustment",
    call: (a) => a.revokeAssessmentAdjustment(ID, { reason: "Lançado errado" }),
    method: "POST",
    path: `assessments/adjustments/${ID}/revoke`,
    key: true,
    body: { reason: "Lançado errado" },
  },
  {
    name: "informOfficialAssessment",
    call: (a) => a.informOfficialAssessment({ ...target, cbs: official, ibs: official }),
    method: "PUT",
    path: "assessments/official",
    body: { ...target, cbs: official, ibs: official },
  },
  {
    name: "assessmentSplit",
    call: (a) => a.assessmentSplit({ ...target, applicationFee: "30.00" }),
    method: "GET",
    path: "assessments/split",
    query: { ...target, applicationFee: "30.00" },
  },
  {
    name: "withholdings",
    call: (a) => a.withholdings({ month: "2026-12", unitId: ID }),
    method: "GET",
    path: "withholdings",
    query: { month: "2026-12", unitId: ID },
  },
];

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("apuração e retenções (API real)", () => {
  it.each(CASES)("$name: rota, método, filtros, CSRF e idempotência", async (c) => {
    // Resposta fora do contrato: a fachada recusa (`internal_error`), mas a requisição já saiu.
    fetchMock.mockImplementation(async () => Response.json({ inesperado: true }, { status: 200 }));
    await expect(c.call(api())).rejects.toMatchObject({ problem: { code: "internal_error" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname]).toEqual([c.method, `/api/v1/fiscal/${c.path}`]);
    expect(Object.fromEntries(url.searchParams)).toEqual(c.query ?? {});
    expect(request.headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    if (c.key) expect(request.headers.get("idempotency-key")).toMatch(uuid);
    else expect(request.headers.get("idempotency-key")).toBeNull();
    if (c.body !== undefined) expect(await request.clone().json()).toEqual(c.body);
  });

  it("o arquivo das retenções baixa com o nome que a API deu", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response("Nome;Bruto", {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": 'attachment; filename="retencoes-de-fornecedores_2026-12.csv"',
          },
        }),
    );
    const file = await api().downloadWithholdings({ month: "2026-12", side: "made", format: "csv" });
    expect(file.fileName).toBe("retencoes-de-fornecedores_2026-12.csv");
    expect(await file.blob.text()).toBe("Nome;Bruto");
    const url = new URL(last().url);
    expect(url.pathname).toBe("/api/v1/fiscal/withholdings/export");
    expect(Object.fromEntries(url.searchParams)).toEqual({ month: "2026-12", side: "made", format: "csv" });
    expect(last().headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
  });

  it("mês, valor ou id inválido não chega à API", async () => {
    const refused = { problem: { code: "validation_failed" } };
    await expect(api().assessment({ month: "2025-12" })).rejects.toMatchObject(refused);
    await expect(api().assessmentSplit({ ...target, applicationFee: "0" })).rejects.toMatchObject(refused);
    await expect(api().adjustAssessment({ ...target, tax: "cbs", amount: "0", reason: "Nada" })).rejects.toMatchObject(
      refused,
    );
    await expect(api().reopenAssessment("nao-e-uuid", { reason: "Faltou nota" })).rejects.toMatchObject({
      problem: { code: "resource.not_found" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
