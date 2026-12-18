// Referência: M12, ADR-0021.
//
// Fachada de dados dos RELATÓRIOS (`.ai/architecture/M12-relatorios.md`, seção 16): o catálogo, o relatório em tabela,
// a versão para impressão e o CSV. Só agregados: nenhum relatório traz nome, CPF ou contato de paciente (RL4).
//
// Permissões: ver `reports.read` (Administrador, Gerente nas unidades dele, Financeiro e Auditor); imprimir e exportar
// `reports.export` (sensível, MFA; Administrador, Gerente e Financeiro). A impressão, o CSV e a planilha são auditados e limitados
// a `REPORT_EXPORTS_PER_HOUR` por pessoa (`report.export_limit_reached`, 429, com `retryAfterSeconds`).
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF em toda requisição, erros como
// `ProblemError`) e o `X-Unit-Id` da unidade ativa. As regras de cada relatório (período, unidades, agrupamento,
// comparação e filtros) são conferidas antes da rede, com o mesmo esquema da API: um filtro inválido vira
// `validation_failed` sem chamar a API. Nos testes de componente, o mock `@/mocks/reports/data` substitui este módulo.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";

/** O arquivo baixado e o nome dele (sem dado pessoal): no CSV, o nome é o que a API deu. */
export interface ReportCsvFile {
  readonly fileName: string;
  readonly blob: Blob;
}

export interface ReportsData {
  /** `GET /reports/catalog` (`reports.read`): os relatórios que a pessoa vê, com as unidades de leitura e de exportação. */
  catalog(): Promise<C.ReportCatalog>;
  /** `GET /reports/options` (`reports.read`): vacinas e pacotes ativos (id e nome) para os filtros. */
  options(): Promise<C.ReportOptions>;
  /** `GET /reports/:code` (`reports.read` nas unidades pedidas): o relatório em tabela. */
  table(code: C.ReportCode, query: C.ReportQuery): Promise<C.ReportTable>;
  /** `GET /reports/:code/print` (`reports.export`): o relatório para a página de impressão. Auditado e limitado. */
  print(code: C.ReportCode, query: C.ReportQuery): Promise<C.ReportTable>;
  /** `GET /reports/:code/spreadsheet` (`reports.export`): o relatório para a planilha montada aqui. Auditado e limitado. */
  spreadsheet(code: C.ReportCode, query: C.ReportQuery): Promise<C.ReportTable>;
  /** `GET /reports/:code/export` (`reports.export`): o CSV para o Excel. Auditado e limitado. */
  exportCsv(code: C.ReportCode, query: C.ReportQuery): Promise<ReportCsvFile>;
}

const present = (value: unknown) => value !== undefined && value !== null && value !== "";

/**
 * A consulta como vai na URL (a lista de unidades em texto, separada por vírgulas), depois de conferida pelas regras
 * do relatório. Só filtros, nenhum dado pessoal.
 */
export function reportQueryParams(code: C.ReportCode, query: C.ReportQuery): Record<string, string> {
  const raw = Object.fromEntries(Object.entries(query).filter(([, value]) => present(value))) as C.ReportQuery;
  parseInput(C.reportQuerySchema(code), raw);
  return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, String(value)]));
}

const FILE_NAME = /filename="([^"]+)"/;

/** Baixa o arquivo no navegador. */
export function saveReportCsv(file: ReportCsvFile): void {
  const url = URL.createObjectURL(file.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.fileName;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  // Revogar na hora pode cancelar o download no Safari e no Firefox: espera o navegador começar (como no cadastro).
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createReportsData(session: C.SessionContext): ReportsData {
  const header = unitHeaders(session);
  const path = (code: C.ReportCode) => {
    if (!C.ReportCodeSchema.safeParse(code).success) throw new ProblemError(problemFromCode("resource.not_found"));
    return { code };
  };
  return {
    catalog: async () =>
      parseData(C.ReportCatalogSchema, await browserApi.GET("/api/v1/reports/catalog", { params: { header } })),
    options: async () =>
      parseData(C.ReportOptionsSchema, await browserApi.GET("/api/v1/reports/options", { params: { header } })),
    table: async (code, query) =>
      parseData(
        C.ReportTableSchema,
        await browserApi.GET("/api/v1/reports/{code}", {
          params: { path: path(code), query: reportQueryParams(code, query), header },
        }),
      ),
    print: async (code, query) =>
      parseData(
        C.ReportTableSchema,
        await browserApi.GET("/api/v1/reports/{code}/print", {
          params: { path: path(code), query: reportQueryParams(code, query), header },
        }),
      ),
    spreadsheet: async (code, query) =>
      parseData(
        C.ReportTableSchema,
        await browserApi.GET("/api/v1/reports/{code}/spreadsheet", {
          params: { path: path(code), query: reportQueryParams(code, query), header },
        }),
      ),
    exportCsv: async (code, query) => {
      const result = await browserApi.GET("/api/v1/reports/{code}/export", {
        params: { path: path(code), query: reportQueryParams(code, query), header },
        parseAs: "blob",
      });
      // O Blob pode vir de outro contexto (o do fetch); basta ter conteúdo.
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName =
        FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ??
        `${C.REPORT_CATALOG[code].slug}.csv`;
      return { fileName, blob: result.data };
    },
  };
}
