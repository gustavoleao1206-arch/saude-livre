// Camada de dados REAL das notas de entrada em XML (ADR-0054) contra um fetch simulado: rota, método, filtros, unidade,
// anti-CSRF e o corpo, que são os próprios bytes do arquivo.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createFiscalData, type FiscalData } from "@/features/fiscal/data";
import { getMockSession } from "@/mocks/session";

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("gerente");
const ID = "01890000-0000-7000-8000-000000000001";
const last = () => fetchMock.mock.calls.at(-1)![0] as Request;
const api = () => createFiscalData(session);

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => Response.json({ inesperado: true }, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const CASES: [string, (a: FiscalData) => Promise<unknown>, string, string, Record<string, string>][] = [
  [
    "lista",
    (a) => a.nfeDocuments({ unitId: ID, kind: "transfer", situation: "pending", number: "12", from: "2026-12-01" }),
    "GET",
    "fiscal/nfe-documents",
    { unitId: ID, kind: "transfer", situation: "pending", number: "12", from: "2026-12-01", limit: "25" },
  ],
  ["pendências", (a) => a.nfePending(), "GET", "fiscal/nfe-documents/pending", {}],
  ["detalhe", (a) => a.nfeDocument(ID), "GET", `fiscal/nfe-documents/${ID}`, {}],
  [
    "envio",
    (a) => a.storeNfe(ID, new File(["<nfeProc/>"], "nota.xml")),
    "POST",
    "fiscal/nfe-documents",
    { unitId: ID },
  ],
];

describe("notas de entrada (API real)", () => {
  it.each(CASES)("%s", async (_name, call, method, path, query) => {
    // Resposta fora do contrato: a fachada recusa, mas a requisição já saiu.
    await expect(call(api())).rejects.toMatchObject({ problem: { code: "internal_error" } });
    const url = new URL(last().url);
    expect([last().method, url.pathname]).toEqual([method, `/api/v1/${path}`]);
    expect(Object.fromEntries(url.searchParams)).toEqual(query);
    expect(last().headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);
    expect(last().headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
  });

  it("o envio manda o arquivo como application/xml, sem o nome dele", async () => {
    await api()
      .storeNfe(ID, new File(["<nfeProc>sintético</nfeProc>"], "nome com dado pessoal.xml", { type: "text/xml" }))
      .catch(() => undefined);
    expect(last().headers.get("content-type")).toBe("application/xml");
    expect(await last().clone().text()).toBe("<nfeProc>sintético</nfeProc>");
    expect(decodeURIComponent(last().url)).not.toContain("dado pessoal");
  });

  it("arquivo vazio ou grande demais não chama a rede", async () => {
    for (const bytes of [0, C.NFE_DOCUMENT_MAX_BYTES + 1])
      await expect(api().storeNfe(ID, new File([new Uint8Array(bytes)], "nota.xml"))).rejects.toMatchObject({
        problem: { code: "fiscal.nfe_file_invalid" },
      });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("o XML volta com o nome da API e, sem ele, com o padrão", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response("<nfeProc/>", { headers: { "content-disposition": 'attachment; filename="NFe-2726.xml"' } }),
    );
    expect(await api().downloadNfeXml(ID)).toMatchObject({ fileName: "NFe-2726.xml" });
    expect(new URL(last().url).pathname).toBe(`/api/v1/fiscal/nfe-documents/${ID}/xml`);
    fetchMock.mockImplementation(async () => new Response("<nfeProc/>"));
    expect(await api().downloadNfeXml(ID)).toMatchObject({ fileName: "NFe.xml" });
  });
});
