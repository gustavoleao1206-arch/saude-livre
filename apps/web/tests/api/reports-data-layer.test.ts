// Camada de dados REAL dos relatórios (M12, ADR-0021) contra um fetch simulado. Confere em cada operação:
// - rota, método e filtros na URL (a lista de unidades em texto, separada por vírgulas);
// - X-Unit-Id da unidade ativa e o cabeçalho anti-CSRF (a impressão e o CSV também o exigem na leitura);
// - as regras do relatório antes da rede (filtro inválido não chama a API);
// - o CSV com o nome que a API deu e o problema do limite de exportações.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createReportsData, reportQueryParams } from "@/features/reports/data";
import { ProblemError } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";

vi.unmock("@/features/reports/data");

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("gerente");
const unitId = session.activeUnitId;
const OTHER = "01890000-0000-7000-8000-000000000002";
const requests = () => fetchMock.mock.calls.map(([input]) => input as Request);
const last = () => requests().at(-1)!;

const table: C.ReportTable = {
  code: "applied-doses",
  title: "Doses aplicadas",
  generatedAt: "2026-11-28T12:00:00.000Z",
  query: {
    unitIds: [unitId],
    from: "2026-11-01",
    to: "2026-11-28",
    groupBy: "vaccine",
    compare: "none",
    comparedFrom: null,
    comparedTo: null,
    vaccineId: null,
    packageId: null,
    lossReason: null,
  },
  units: [{ id: unitId, name: "Unidade" }],
  columns: C.reportColumns("applied-doses", "vaccine"),
  rows: [{ key: "v1", values: { vaccine: "Gripe", applied: 3, reversed: 0 } }],
  totals: { vaccine: null, applied: 3, reversed: 0 },
  notes: [],
  truncated: false,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("camada de dados dos relatórios", () => {
  const data = () => createReportsData(session);
  const period = { from: "2026-11-01", to: "2026-11-28" };

  it("catálogo: GET com a unidade ativa e o anti-CSRF", async () => {
    fetchMock.mockResolvedValueOnce(json({ items: [{ code: "applied-doses", unitIds: [unitId], exportUnitIds: [] }] }));
    const catalog = await data().catalog();
    expect(catalog.items[0]!.code).toBe("applied-doses");
    const req = last();
    expect(req.method).toBe("GET");
    expect(new URL(req.url).pathname).toBe("/api/v1/reports/catalog");
    expect(req.headers.get("x-unit-id")).toBe(unitId);
    expect(req.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
  });

  it("opções dos filtros: GET próprio, sem precisar das leituras de estoque e de pacotes", async () => {
    fetchMock.mockResolvedValueOnce(json({ vaccines: [{ id: OTHER, name: "Gripe" }], packages: [] }));
    const options = await data().options();
    expect(options.vaccines[0]!.name).toBe("Gripe");
    expect(new URL(last().url).pathname).toBe("/api/v1/reports/options");
    expect(last().headers.get("x-unit-id")).toBe(unitId);
  });

  it("tabela: os filtros vão na URL, com as unidades separadas por vírgula e sem os vazios", async () => {
    fetchMock.mockResolvedValueOnce(json(table));
    const result = await data().table("applied-doses", {
      ...period,
      unitIds: `${unitId},${OTHER}`,
      groupBy: "vaccine",
      vaccineId: undefined,
    });
    expect(result.rows).toHaveLength(1);
    const url = new URL(last().url);
    expect(url.pathname).toBe("/api/v1/reports/applied-doses");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      ...period,
      unitIds: `${unitId},${OTHER}`,
      groupBy: "vaccine",
    });
  });

  it("as regras do relatório valem antes da rede", async () => {
    await expect(data().table("losses", {})).rejects.toMatchObject({ code: "validation_failed" });
    await expect(data().table("expiry", period)).rejects.toMatchObject({ code: "validation_failed" });
    await expect(data().print("stock-movement", { ...period, groupBy: "day" })).rejects.toMatchObject({
      code: "validation_failed",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reportQueryParams("expiry", { groupBy: "vaccine", from: "" })).toEqual({ groupBy: "vaccine" });
  });

  it("impressão: a rota própria, auditada pela API", async () => {
    fetchMock.mockResolvedValueOnce(json(table));
    await data().print("applied-doses", period);
    const req = last();
    expect(new URL(req.url).pathname).toBe("/api/v1/reports/applied-doses/print");
    expect(req.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
  });

  it("planilha: a rota própria, auditada pela API, com a data única", async () => {
    fetchMock.mockResolvedValueOnce(json(table));
    await data().spreadsheet("stock-position", { to: "2026-12-31", groupBy: "lot" });
    const url = new URL(last().url);
    expect(url.pathname).toBe("/api/v1/reports/stock-position/spreadsheet");
    expect(url.searchParams.get("to")).toBe("2026-12-31");
    expect(last().headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    await expect(data().spreadsheet("stock-position", { groupBy: "lot" })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("CSV: o arquivo com o nome que a API deu", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("﻿Relatório;Doses aplicadas\r\n", {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="doses-aplicadas_2026-11-01_2026-11-28.csv"',
        },
      }),
    );
    const file = await data().exportCsv("applied-doses", period);
    expect(file.fileName).toBe("doses-aplicadas_2026-11-01_2026-11-28.csv");
    expect(await file.blob.text()).toContain("Relatório;Doses aplicadas");
    expect(new URL(last().url).pathname).toBe("/api/v1/reports/applied-doses/export");
  });

  it("o limite de exportações volta como problema, com o tempo de espera", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          type: "about:blank",
          title: "Limite",
          status: 429,
          code: "report.export_limit_reached",
          retryAfterSeconds: 120,
        }),
        { status: 429, headers: { "content-type": "application/problem+json" } },
      ),
    );
    const error = await data()
      .exportCsv("applied-doses", period)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).code).toBe("report.export_limit_reached");
  });

  it("código desconhecido não vai à rede", async () => {
    await expect(data().table("nao-existe" as C.ReportCode, period)).rejects.toMatchObject({
      code: "resource.not_found",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
