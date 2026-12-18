import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createReportsMock, resetReportsMocks } from "@/mocks/reports/data";
import { ReportsCatalogPage } from "@/features/reports/catalog";
import { ReportPage } from "@/features/reports/report";
import { ReportPrintPage } from "@/features/reports/print";
import { ReportTableView } from "@/features/reports/table";
import { defaultReportQuery, queryFromSearch, reportErrorMessage } from "@/features/reports/shared";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import type { ReportsData } from "@/features/reports/data";

const calls = vi.hoisted(() => ({
  push: vi.fn(),
  save: vi.fn(),
  table: vi.fn(),
  print: vi.fn(),
  catalog: vi.fn(),
  csv: vi.fn(),
  spreadsheet: vi.fn(),
  options: vi.fn(),
  search: "",
  listeners: new Set<() => void>(),
  transform: undefined as ((api: ReportsData) => ReportsData) | undefined,
}));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRouter: () => ({ push: calls.push }),
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (callback) => {
            calls.listeners.add(callback);
            return () => {
              calls.listeners.delete(callback);
            };
          },
          () => calls.search,
        ),
      ),
  };
});
vi.mock("@/features/reports/data", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/features/reports/data")>();
  return {
    ...original,
    saveReportCsv: calls.save,
    createReportsData: (session: C.SessionContext) => {
      const mock = createReportsMock(session);
      const api = calls.transform?.(mock) ?? mock;
      return {
        catalog: () => {
          calls.catalog();
          return api.catalog();
        },
        options: () => {
          calls.options();
          return api.options();
        },
        table: (code: C.ReportCode, query: C.ReportQuery) => {
          calls.table(code, query);
          return api.table(code, query);
        },
        print: (code: C.ReportCode, query: C.ReportQuery) => {
          calls.print(code, query);
          return api.print(code, query);
        },
        spreadsheet: (code: C.ReportCode, query: C.ReportQuery) => {
          calls.spreadsheet(code, query);
          return api.spreadsheet(code, query);
        },
        exportCsv: (code: C.ReportCode, query: C.ReportQuery) => {
          calls.csv(code, query);
          return api.exportCsv(code, query);
        },
      };
    },
  };
});
const id = "70000000-0000-4000-8000-000000000001";
const query: C.ReportQuery = {
  from: "2026-11-01",
  to: "2026-11-28",
  unitIds: getMockSession().activeUnitId,
  groupBy: "vaccine",
  compare: "none",
};
function navigate(url: string) {
  calls.search = url.split("?")[1] ?? "";
  for (const listener of calls.listeners) listener();
}
function mount(ui: ReactNode, session = getMockSession()) {
  return render(
    <SessionProvider session={session}>
      <main>{ui}</main>
    </SessionProvider>,
  );
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function ready() {
  await screen.findByRole("region", { name: /^Tabela:/ });
}
beforeEach(() => {
  resetReportsMocks();
  vi.clearAllMocks();
  calls.search = "";
  calls.transform = undefined;
  calls.push.mockImplementation(navigate);
  window.print = vi.fn();
});

it("catálogo agrupado e links de todos os relatórios com selo de exportação", async () => {
  mount(<ReportsCatalogPage />);
  expect(screen.getByRole("status")).toHaveTextContent("Carregando");
  await screen.findByRole("heading", { name: "Operacionais" });
  for (const code of C.REPORT_CODES)
    expect(screen.getByRole("link", { name: C.REPORT_CATALOG[code].title })).toHaveAttribute(
      "href",
      code === "packages"
        ? "/pacotes/relatorios"
        : code === "package-demand"
          ? "/pacotes/demanda"
          : `/relatorios/${C.REPORT_CATALOG[code].slug}`,
    );
  expect(screen.getAllByText("Abre na tela Pacotes")).toHaveLength(2);
  // (0.21.0) Os operacionais e o cadastral (gerencial).
  await screen.findByRole("heading", { name: "Gerenciais" });
  expect(screen.getAllByText("Exporta CSV e impressão")).toHaveLength(C.REPORT_CODES.length);
});
it("catálogo vazio e recuperação de erro", async () => {
  let denied = true;
  calls.transform = (api) => ({
    ...api,
    catalog: async () => {
      if (denied) throw new ProblemError(problemFromCode("access.forbidden"));
      return { items: [] };
    },
  });
  mount(<ReportsCatalogPage />);
  await screen.findByRole("alert");
  denied = false;
  // A fachada já criada passa a responder após a recuperação.
  calls.catalog.mockClear();
  await userEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  await screen.findByText("Nenhum relatório disponível para o seu acesso");
  expect(calls.catalog).toHaveBeenCalledTimes(1);
});
it("catálogo sem itens mostra o vazio", async () => {
  calls.transform = (api) => ({ ...api, catalog: async () => ({ items: [] }) });
  mount(<ReportsCatalogPage />);
  await screen.findByText("Nenhum relatório disponível para o seu acesso");
});
it.each(C.REPORT_CODES)("%s mostra somente os filtros do contrato", async (code) => {
  mount(<ReportPage code={code} />);
  await ready();
  const def = C.REPORT_CATALOG[code];
  expect(!!screen.queryByLabelText("De")).toBe(def.period === "range");
  expect(!!screen.queryByLabelText("Até")).toBe(def.period === "range");
  expect(!!screen.queryByLabelText("Comparação")).toBe(def.compare);
  expect(!!screen.queryByLabelText("Vacina")).toBe(def.filters.includes("vaccineId"));
  expect(!!screen.queryByLabelText("Pacote")).toBe(def.filters.includes("packageId"));
  expect(!!screen.queryByLabelText("Motivo da perda")).toBe(def.filters.includes("lossReason"));
  expect(!!screen.queryByLabelText("Unidade")).toBe(def.units === "single");
  expect(within(screen.getByLabelText("Agrupamento")).getAllByRole("option")).toHaveLength(def.groups.length);
  if (def.period === "none")
    expect(calls.table).toHaveBeenCalledWith(
      code,
      expect.not.objectContaining({ from: expect.anything(), to: expect.anything() }),
    );
});
it("últimos 30 dias respeitam a data da unidade ativa", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-29T01:00:00Z"));
  const q = defaultReportQuery("applied-doses", getMockSession());
  expect(q).toMatchObject({ from: "2026-10-30", to: "2026-11-28" });
  vi.useRealTimers();
});
it("gera, guarda na URL, restaura consulta e envia filtros próprios", async () => {
  mount(<ReportPage code="losses" />);
  await ready();
  change("De", "2026-11-01");
  change("Até", "2026-11-28");
  change("Agrupamento", "vaccine");
  change("Comparação", "previous_period");
  change("Vacina", id);
  change("Motivo da perda", C.STOCK_LOSS_REASONS[0]!);
  await userEvent.click(screen.getByLabelText("Todas as minhas unidades"));
  expect(screen.getByText("Período comparado: 04/10/2026 a 31/10/2026")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Gerar relatório" }));
  await ready();
  const saved = queryFromSearch(calls.search);
  expect(saved).toMatchObject({
    from: "2026-11-01",
    to: "2026-11-28",
    vaccineId: id,
    lossReason: C.STOCK_LOSS_REASONS[0],
    compare: "previous_period",
  });
  expect(saved.unitIds?.split(",")).toHaveLength(5);
  expect(calls.table).toHaveBeenLastCalledWith("losses", saved);
  expect(screen.getByLabelText("Vacina")).toHaveValue(id);
  expect(
    queryFromSearch(
      screen
        .getByRole("link", { name: /Imprimir ou salvar/ })
        .getAttribute("href")!
        .split("?")[1]!,
    ),
  ).toEqual(saved);
});
it("URL reabre e voltar no histórico restaura o relatório sem filtros desconhecidos", async () => {
  calls.search = new URLSearchParams({ ...query, extra: "descartar" } as Record<string, string>).toString();
  mount(<ReportPage code="applied-doses" />);
  await ready();
  expect(calls.table).toHaveBeenLastCalledWith("applied-doses", query);
  await act(async () => navigate("?from=2026-10-01&to=2026-10-28&groupBy=unit"));
  await ready();
  expect(screen.getByLabelText("De")).toHaveValue("2026-10-01");
  expect(calls.table).toHaveBeenLastCalledWith("applied-doses", {
    ...defaultReportQuery("applied-doses", getMockSession()),
    from: "2026-10-01",
    to: "2026-10-28",
    groupBy: "unit",
  });
});
it("agrupamento de tempo limpa e desabilita comparação com motivo acessível", async () => {
  mount(<ReportPage code="applied-doses" />);
  await ready();
  change("Comparação", "previous_year");
  change("Agrupamento", "month");
  expect(screen.getByLabelText("Comparação")).toBeDisabled();
  expect(screen.getByLabelText("Comparação")).toHaveValue("none");
  expect(screen.getByLabelText("Comparação")).toHaveAccessibleDescription(
    "A comparação vale para os agrupamentos que não são de tempo.",
  );
});
it("Financeiro carrega opções uma vez por tela e escolhe um pacote sem packages.read", async () => {
  const session = getMockSession("financeiro");
  expect(session.permissions).not.toContain("packages.read");
  expect(session.networkPermissions).not.toContain("packages.read");
  const options = await createReportsMock(session).options();
  mount(
    <StrictMode>
      <ReportPage code="packages" />
    </StrictMode>,
    session,
  );
  await ready();
  await screen.findByRole("option", { name: options.vaccines[0]!.name });
  await screen.findByRole("option", { name: options.packages[0]!.name });
  expect(calls.options).toHaveBeenCalledTimes(1);
  change("Pacote", options.packages[0]!.id);
  expect(calls.options).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "Gerar relatório" }));
  await ready();
  expect(calls.table).toHaveBeenLastCalledWith(
    "packages",
    expect.objectContaining({ packageId: options.packages[0]!.id }),
  );
  expect(screen.getByLabelText("Pacote")).toHaveValue(options.packages[0]!.id);
});
it("falha das opções aparece junto à seleção e permite tentar novamente", async () => {
  let failed = true;
  calls.transform = (api) => ({
    ...api,
    options: async () => {
      if (failed) throw new ProblemError(problemFromCode("access.forbidden"));
      return api.options();
    },
  });
  mount(<ReportPage code="packages" />);
  await ready();
  const retry = await screen.findAllByRole("button", { name: "Tentar novamente" });
  expect(retry).toHaveLength(2);
  for (const button of retry)
    expect(button.parentElement).toHaveTextContent(C.problemCodeInfo("access.forbidden").message);
  expect(calls.options).toHaveBeenCalledTimes(1);
  failed = false;
  await userEvent.click(retry[0]!);
  await screen.findByRole("option", { name: "Vacina exemplo A" });
  await screen.findByRole("option", { name: "Pacote exemplo" });
  expect(calls.options).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
});
it("URL parcial completa período e unidade ativa mantendo o agrupamento por lote", async () => {
  calls.search = "groupBy=lot";
  const session = getMockSession();
  const expected = { ...defaultReportQuery("stock-movement", session), groupBy: "lot" };
  mount(<ReportPage code="stock-movement" />, session);
  await ready();
  expect(calls.table).toHaveBeenLastCalledWith("stock-movement", expected);
  expect(screen.getByLabelText("De")).toHaveValue(expected.from);
  expect(screen.getByLabelText("Até")).toHaveValue(expected.to);
  expect(screen.getByLabelText("Agrupamento")).toHaveValue("lot");
  expect(screen.getByLabelText("Ponta Verde")).toBeChecked();
  expect(screen.getByLabelText(session.units[1]!.name)).not.toBeChecked();
});
it("URL parcial preserva início vazio para mostrar o erro no campo", async () => {
  calls.search = "from=&groupBy=lot";
  mount(<ReportPage code="stock-movement" />);
  await screen.findByText("Informe o início do período");
  expect(screen.getByLabelText("De")).toHaveValue("");
  expect(screen.getByLabelText("De")).toHaveAttribute("aria-invalid", "true");
  expect(screen.queryByRole("region", { name: /^Tabela:/ })).not.toBeInTheDocument();
});
it("CSV usa consulta aplicada e nome devolvido pela API", async () => {
  calls.search = new URLSearchParams(query as Record<string, string>).toString();
  mount(<ReportPage code="applied-doses" />);
  await ready();
  change("De", "2026-10-01");
  await userEvent.click(screen.getByRole("button", { name: "Baixar CSV (Excel)" }));
  await screen.findByText("Arquivo gerado. A exportação fica registrada na auditoria.");
  expect(calls.csv).toHaveBeenCalledWith("applied-doses", query);
  expect(calls.save).toHaveBeenCalledWith(
    expect.objectContaining({ fileName: "doses-aplicadas_2026-11-01_2026-11-28.csv", blob: expect.any(Blob) }),
  );
});
const purchaseXml = (cst: string) => `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe27261111444777000161550010000012341000012343" versao="4.00">
<ide><mod>55</mod><serie>1</serie><nNF>1234</nNF><dhEmi>2026-11-10T09:30:00-03:00</dhEmi></ide>
<emit><CNPJ>11444777000161</CNPJ><xNome>Distribuidora exemplo</xNome></emit><dest><CNPJ>11222333000181</CNPJ></dest>
<det nItem="1"><prod><cEAN>SEM GTIN</cEAN><xProd>Vacina exemplo</xProd><NCM>30024120</NCM><CFOP>5102</CFOP><uCom>CX</uCom><qCom>10</qCom><vUnCom>125</vUnCom><vProd>1250.00</vProd>
<rastro><nLote>LOTE-EXEMPLO-01</nLote><qLote>10</qLote><dFab>2026-01-15</dFab><dVal>2027-06-30</dVal></rastro></prod>
<imposto><PIS><PISNT><CST>${cst}</CST></PISNT></PIS><COFINS><COFINSNT><CST>${cst}</CST></COFINSNT></COFINS></imposto></det>
<total><ICMSTot><vNF>1250.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
describe("estoque em uma data (ADR-0052, etapa 0)", () => {
  const session = getMockSession();
  const today = C.localDateTimeOf(new Date(), "America/Maceio").date;

  it("uma data só: começa em hoje, muda pela tela e não aceita o futuro", async () => {
    mount(<ReportPage code="stock-position" />);
    await ready();
    const date = screen.getByLabelText("Data");
    expect(date).toHaveValue(today);
    expect(date).toHaveAttribute("max", today);
    expect(screen.queryByLabelText("De")).toBeNull();
    expect(screen.queryByLabelText("Comparação")).toBeNull();
    change("Data", "2026-11-30");
    await userEvent.click(screen.getByRole("button", { name: "Gerar relatório" }));
    await screen.findByText(/Posição em 30\/11\/2026/);
    expect(calls.table).toHaveBeenLastCalledWith("stock-position", {
      to: "2026-11-30",
      unitIds: session.activeUnitId,
      groupBy: "lot",
      compare: "none",
    });
  });

  it("lê os XMLs no navegador, mantém ao trocar a data e gera o Excel e o CSV com o CST", async () => {
    mount(<ReportPage code="stock-position" />);
    await ready();
    const input = screen.getByLabelText("XMLs das notas de compra");
    const note = new File([purchaseXml("06")], "nota.xml", { type: "text/xml" });
    await userEvent.upload(input, [note, new File([purchaseXml("06")], "a mesma nota.xml", { type: "text/xml" })]);
    await screen.findByText("1 nota lida.");
    await userEvent.upload(input, new File(["<a/>"], "outro.xml", { type: "text/xml" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("outro.xml: O XML não é de uma NF-e");

    change("Data", "2026-11-30");
    await userEvent.click(screen.getByRole("button", { name: "Gerar relatório" }));
    await screen.findByText(/Posição em 30\/11\/2026/);
    expect(screen.getByText("1 nota lida.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Baixar Excel para o contador" }));
    await screen.findByText(/Arquivo gerado com 1 lote\. Todos estão com o CST da compra/);
    expect(calls.spreadsheet).toHaveBeenLastCalledWith(
      "stock-position",
      expect.objectContaining({ to: "2026-11-30", groupBy: "lot" }),
    );
    expect(calls.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ fileName: "estoque-para-o-contador_2026-11-30.xlsx" }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Baixar CSV para o contador" }));
    await waitFor(() => expect(calls.save).toHaveBeenCalledTimes(2));
    const csv = calls.save.mock.lastCall![0] as { fileName: string; blob: Blob };
    expect(csv.fileName).toBe("estoque-para-o-contador_2026-11-30.csv");
    expect(await csv.blob.text()).toContain("3002.41.20;06 · Alíquota zero;06 · Alíquota zero;1;10;1250,00;0,00");
  });

  it("sem XML, o arquivo sai e a tela diz o que falta", async () => {
    mount(<ReportPage code="stock-position" />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: "Baixar Excel para o contador" }));
    await screen.findByText(/1 está sem o CST da compra/);
  });

  it("quem não exporta não baixa, e os outros relatórios não têm o painel", async () => {
    const view = mount(<ReportPage code="stock-position" />, getMockSession("auditor"));
    await ready();
    expect(screen.getByRole("button", { name: "Baixar Excel para o contador" })).toBeDisabled();
    expect(screen.getByLabelText("XMLs das notas de compra")).toBeDisabled();
    view.unmount();
    mount(<ReportPage code="expiry" />);
    await ready();
    expect(screen.queryByText("Planilha para o contador")).toBeNull();
  });
});
it("auditor não vê selo e tem ações desabilitadas com motivo", async () => {
  mount(<ReportPage code="applied-doses" />, getMockSession("auditor"));
  await ready();
  expect(screen.getByRole("button", { name: "Baixar CSV (Excel)" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Imprimir ou salvar em PDF" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Baixar CSV (Excel)" })).toHaveAccessibleDescription(
    /Você não tem permissão/,
  );
});
it("exportação exige permissão em todas as unidades da consulta", async () => {
  calls.transform = (api) => ({
    ...api,
    catalog: async () => ({
      items: (await api.catalog()).items.map((item) => ({ ...item, exportUnitIds: [getMockSession().activeUnitId] })),
    }),
  });
  calls.search = new URLSearchParams({
    from: "2026-11-01",
    to: "2026-11-28",
    unitIds: getMockSession()
      .units.map((unit) => unit.id)
      .join(","),
  }).toString();
  mount(<ReportPage code="applied-doses" />);
  await ready();
  expect(screen.getByRole("button", { name: "Baixar CSV (Excel)" })).toBeDisabled();
});
it("limite informa horário a partir de retryAfterSeconds", async () => {
  const error = new ProblemError(
    problemFromCode("report.export_limit_reached", { retryAfterSeconds: 120 }),
    new Date("2026-11-28T15:38:00").getTime(),
  );
  calls.transform = (api) => ({
    ...api,
    exportCsv: async () => {
      throw error;
    },
  });
  mount(<ReportPage code="applied-doses" />);
  await ready();
  await userEvent.click(screen.getByRole("button", { name: "Baixar CSV (Excel)" }));
  await screen.findByText("Você chegou ao limite de exportações desta hora. Tente de novo às 15:40.");
  expect(calls.save).not.toHaveBeenCalled();
});
it("erros ficam nos campos e não chamam table ao enviar período inválido ou unidade vazia", async () => {
  mount(<ReportPage code="applied-doses" />);
  await ready();
  calls.table.mockClear();
  change("De", "2026-11-28");
  change("Até", "2026-11-01");
  await userEvent.click(screen.getByRole("button", { name: "Gerar relatório" }));
  expect(screen.getByLabelText("Até")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("Até")).toHaveAccessibleDescription("O fim do período vem antes do início");
  expect(screen.getByLabelText("Até")).toHaveFocus();
  expect(calls.table).not.toHaveBeenCalled();
  change("Até", "2026-11-28");
  await userEvent.click(screen.getByLabelText("Ponta Verde"));
  await userEvent.click(screen.getByRole("button", { name: "Gerar relatório" }));
  expect(screen.getByRole("group", { name: "Unidades" })).toHaveAccessibleDescription("Selecione a unidade");
});
it("URL inválida pode ser corrigida e mostra os erros da fachada junto ao campo", async () => {
  calls.search = "from=2026-11-28&to=2026-11-01";
  mount(<ReportPage code="applied-doses" />);
  await screen.findByText("O fim do período vem antes do início");
  change("Até", "2026-11-28");
  await userEvent.click(screen.getByRole("button", { name: "Gerar relatório" }));
  await ready();
});
it("mostra o catálogo de problemas mesmo que o detalhe interno seja diferente", () => {
  expect(
    reportErrorMessage(new ProblemError(problemFromCode("access.unit_not_allowed", { detail: "texto interno" }))),
  ).toBe(C.problemCodeInfo("access.unit_not_allowed").message);
});
it("imprime uma vez em StrictMode, inclui metadados, notas e mantém a consulta no retorno", async () => {
  calls.search = "groupBy=lot";
  mount(
    <StrictMode>
      <ReportPrintPage code="expiry" />
    </StrictMode>,
  );
  await ready();
  await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
  expect(calls.print).toHaveBeenCalledTimes(1);
  expect(calls.table).not.toHaveBeenCalled();
  expect(screen.getByText(/Gerado por Marina Exemplo em 28\/11\/2026 09:00 · uso interno/)).toBeVisible();
  expect(screen.getByText("Lotes sem custo entram a zero.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Voltar ao relatório" })).toHaveAttribute(
    "href",
    `/relatorios/validade?${new URLSearchParams({ ...defaultReportQuery("expiry", getMockSession()), groupBy: "lot" } as Record<string, string>)}`,
  );
  await userEvent.click(screen.getByRole("button", { name: "Imprimir" }));
  expect(window.print).toHaveBeenCalledTimes(2);
  expect(calls.print).toHaveBeenCalledTimes(1);
});
it("impressão completa URL parcial antes da chamada auditada", async () => {
  calls.search = "groupBy=lot";
  const session = getMockSession();
  const expected = { ...defaultReportQuery("stock-movement", session), groupBy: "lot" };
  mount(
    <StrictMode>
      <ReportPrintPage code="stock-movement" />
    </StrictMode>,
    session,
  );
  await ready();
  expect(calls.print).toHaveBeenCalledExactlyOnceWith("stock-movement", expected);
  expect(window.print).toHaveBeenCalledTimes(1);
});
it("erro na impressão não abre diálogo nem repete a chamada", async () => {
  calls.search = new URLSearchParams(query as Record<string, string>).toString();
  mount(
    <StrictMode>
      <ReportPrintPage code="applied-doses" />
    </StrictMode>,
    getMockSession("auditor"),
  );
  await screen.findByRole("alert");
  expect(window.print).not.toHaveBeenCalled();
  expect(calls.print).toHaveBeenCalledTimes(1);
});

async function formatTable() {
  const base = await createReportsMock(getMockSession()).table("applied-doses", query);
  const entries: [string, C.ReportColumnType, C.ReportCell][] = [
    ["label", "text", "Vacina sintética"],
    ["count", "integer", 1234],
    ["balance", "signed_integer", -1234],
    ["money", "money", "1234.56"],
    ["difference", "signed_money", "-1234.56"],
    ["rate", "percent", 12.5],
    ["day", "date", "2026-11-28"],
    ["month", "month", "2026-11"],
    ["instant", "datetime", "2026-11-28T12:30:00Z"],
    ["missing", "text", null],
    ["upVariation", "percent", 12.5],
    ["downVariation", "percent", -3],
  ];
  return C.ReportTableSchema.parse({
    ...base,
    columns: entries.map(([key, type]) => ({ key, type, label: key })),
    rows: [{ key: "row", values: Object.fromEntries(entries.map(([key, , value]) => [key, value])) }],
    totals: Object.fromEntries(entries.map(([key, , value]) => [key, key === "label" ? null : value])),
    notes: ["Nota sintética"],
    truncated: true,
  });
}
it("tabela formata todos os tipos, nulo, variação textual, totais, notas e corte", async () => {
  mount(<ReportTableView table={await formatTable()} timeZone="America/Maceio" />);
  const row = within(screen.getAllByRole("row")[1]!);
  for (const text of [
    "1.234",
    "-1.234",
    "12,5%",
    "28/11/2026",
    "11/2026",
    "28/11/2026 09:30",
    "▲ +12,5%",
    "▼ −3,0%",
    "sem valor",
  ])
    expect(row.getByText(text)).toBeInTheDocument();
  expect(row.getAllByText(/R\$\s1.234,56/)).toHaveLength(2);
  expect(screen.getByRole("rowheader", { name: "Total" }).closest("tfoot")).not.toBeNull();
  expect(screen.getByText("Nota sintética")).toBeVisible();
  expect(screen.getByText("Mostrando as primeiras 20.000 linhas. Restrinja o período ou as unidades.")).toBeVisible();
  expect(screen.getByRole("region")).toHaveAttribute("tabindex", "0");
  expect(screen.getAllByRole("columnheader").every((th) => th.getAttribute("scope") === "col")).toBe(true);
});

// Usa o axe já instalado pelo @axe-core/playwright; sem acrescentar dependência.
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (element: Element, options: object) => Promise<{ violations: unknown[] }>;
};
describe("acessibilidade estrutural (axe)", () => {
  it.each(["catalog", "report", "stock-position", "print"] as const)("%s sem violações", async (view) => {
    calls.search = view === "print" ? "groupBy=lot" : "";
    const { container } = mount(
      view === "catalog" ? (
        <ReportsCatalogPage />
      ) : view === "report" ? (
        <ReportPage code="losses" />
      ) : view === "stock-position" ? (
        <ReportPage code="stock-position" />
      ) : (
        <ReportPrintPage code="expiry" />
      ),
    );
    if (view === "catalog") await screen.findByRole("heading", { name: "Operacionais" });
    else await ready();
    // jsdom não calcula geometria/contraste; a inspeção no navegador cobre esses aspectos separadamente.
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    if (process.env.REPORT_VISUAL_DIR) {
      mkdirSync(process.env.REPORT_VISUAL_DIR, { recursive: true });
      writeFileSync(`${process.env.REPORT_VISUAL_DIR}/${view}.html`, container.innerHTML);
    }
  });
});

it("impressão usa a sessão validada pela página e não repete ao sincronizar o shell", async () => {
  calls.search = "groupBy=lot";
  const validated = getMockSession("gerente");
  const context = getMockSession();
  const { rerender } = render(
    <SessionProvider session={context}>
      <ReportPrintPage code="expiry" session={validated} />
    </SessionProvider>,
  );
  await ready();
  expect(screen.getByText(/Gerado por Bruno Modelo/)).toBeVisible();
  rerender(
    <SessionProvider session={{ ...context, activeUnitId: context.units[1]!.id }}>
      <ReportPrintPage code="expiry" session={{ ...validated }} />
    </SessionProvider>,
  );
  await ready();
  expect(calls.print).toHaveBeenCalledTimes(1);
  expect(window.print).toHaveBeenCalledTimes(1);
});

it("o mesmo catálogo comporta operacionais, gerenciais e regulatórios", async () => {
  const losses = C.REPORT_CATALOG.losses;
  const expiry = C.REPORT_CATALOG.expiry;
  try {
    C.REPORT_CATALOG.losses = { ...losses, category: "management" };
    C.REPORT_CATALOG.expiry = { ...expiry, category: "regulatory" };
    mount(<ReportsCatalogPage />);
    await screen.findByRole("heading", { name: "Regulatórios" });
    for (const category of C.REPORT_CATEGORIES)
      expect(screen.getByRole("heading", { name: C.REPORT_CATEGORY_LABELS[category] })).toBeVisible();
  } finally {
    C.REPORT_CATALOG.losses = losses;
    C.REPORT_CATALOG.expiry = expiry;
  }
});

it("Gerar relatório grava os padrões na URL mesmo sem editar os filtros", async () => {
  mount(<ReportPage code="applied-doses" />);
  await ready();
  await userEvent.click(screen.getByRole("button", { name: "Gerar relatório" }));
  await ready();
  expect(calls.push).toHaveBeenCalledTimes(1);
  expect(queryFromSearch(calls.search)).toEqual(defaultReportQuery("applied-doses", getMockSession()));
  const count = calls.table.mock.calls.length;
  await userEvent.click(screen.getByRole("button", { name: "Gerar relatório" }));
  await ready();
  expect(calls.push).toHaveBeenCalledTimes(1);
  expect(calls.table).toHaveBeenCalledTimes(count + 1);
});
