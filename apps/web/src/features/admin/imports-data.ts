// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (ADR-0033). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados da IMPORTAÇÃO DE PLANILHAS (`admin.data.import`, só de rede, sensível: só o Administrador):
// - enviar a planilha de pacientes (o relatório do SuaERPWeb) ou a de fornecedores, em .xlsx ou .csv, até 5 MB;
// - acompanhar a conferência (`checking` → `ready`) e a carga (`running` → `done`), lendo a importação de tempo em tempo;
// - ver a prévia e as linhas com problema (só o número da linha e os motivos) e baixá-las em CSV gerado aqui;
// - "Cadastrar" (só quem enviou, com a prévia pronta) ou "Cancelar".
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF em toda requisição, erros como
// `ProblemError`) e o `X-Unit-Id` da unidade ativa (a unidade dos pacientes). O arquivo vai como os próprios bytes,
// com o `Content-Type` pela extensão. Nos testes de componente, troque esta fachada no próprio arquivo:
// `vi.mock("@/features/admin/imports-data", …)`.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { idempotencyKey } from "@/lib/api/idempotency";
import { pathId, unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData } from "@/lib/api/response";

/** De quanto em quanto tempo a tela relê a importação enquanto ela confere ou cadastra. */
export const DATA_IMPORT_POLL_MS = 1500;

export interface ImportsData {
  /** `GET /imports`: as importações da rede que estão na memória da API, da mais nova. */
  list(): Promise<C.DataImportList>;
  /** `POST /imports/:kind`: o arquivo escolhido (a API confere o formato e o cabeçalho na hora; 202 em `checking`). */
  upload(kind: C.DataImportKind, file: File): Promise<C.DataImport>;
  /** `GET /imports/:id`: situação, progresso, prévia, linhas com problema e resultado. */
  get(id: string): Promise<C.DataImport>;
  /**
   * `POST /imports/:id/confirm` (`Idempotency-Key`): cadastra. Para repetir o MESMO pedido (a rede caiu antes da
   * resposta), passe a mesma chave; um clique novo usa uma chave nova.
   */
  confirm(id: string, key?: string): Promise<C.DataImport>;
  /** `POST /imports/:id/cancel`: descarta a importação conferindo ou com a prévia pronta. */
  cancel(id: string): Promise<C.DataImport>;
}

/** O arquivo antes de enviar: o tipo pela extensão e o limite da API, para a tela avisar sem esperar a rede. */
export function importFileProblem(file: File): string | null {
  const name = file.name.trim().toLowerCase();
  if (name.endsWith(".xls")) return "Este é o formato antigo do Excel. Salve como .xlsx (Pasta de Trabalho do Excel).";
  if (!C.dataImportFileType(file.name)) return "Use um arquivo .xlsx (Excel) ou .csv.";
  if (file.size === 0) return "O arquivo está vazio.";
  if (file.size > C.DATA_IMPORT_MAX_BYTES) return "A planilha pode ter até 5 MB. Divida o arquivo e envie em partes.";
  return null;
}

/** A importação ainda trabalha em segundo plano (a tela continua lendo). */
export const isWorking = (status: C.DataImportStatus): boolean => status === "checking" || status === "running";

/** Campo de CSV com `;` (o Excel em português), entre aspas quando precisa. */
const csvField = (value: string): string => (/[;"\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

/**
 * As linhas com problema em CSV, gerado no navegador: só o número da linha, os códigos e os rótulos dos motivos
 * (nada de nome, CPF, telefone ou e-mail, que a API nunca manda). Com BOM, para o Excel abrir os acentos.
 */
export function issuesCsv(item: Pick<C.DataImport, "issues">): string {
  const lines = ["linha;motivos;descricao"];
  for (const issue of item.issues) {
    lines.push(
      [
        String(issue.line),
        issue.reasons.join(","),
        issue.reasons.map((reason) => C.dataImportReasonLabel(reason)).join(" | "),
      ]
        .map(csvField)
        .join(";"),
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** Nome do CSV das linhas com problema. */
export function issuesFileName(item: Pick<C.DataImport, "kind" | "createdAt">): string {
  const stamp = item.createdAt.slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
  return `importacao-${item.kind === "patients" ? "pacientes" : "fornecedores"}-${stamp}-problemas.csv`;
}

/** Baixa o CSV das linhas com problema no navegador. */
export function saveIssuesCsv(item: Pick<C.DataImport, "kind" | "createdAt" | "issues">): void {
  const url = URL.createObjectURL(new Blob([issuesCsv(item)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = issuesFileName(item);
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createImportsData(session: C.SessionContext): ImportsData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ id: pathId(id) });
  return {
    list: async () =>
      parseData(C.DataImportListSchema, await browserApi.GET("/api/v1/imports", { params: { header } })),
    upload: async (kind, file) => {
      const problem = importFileProblem(file);
      if (problem) throw new ProblemError(problemFromCode("data_import.file_invalid", { detail: problem }));
      const type = C.dataImportFileType(file.name)!;
      return parseData(
        C.DataImportSchema,
        await browserApi.POST("/api/v1/imports/{kind}", {
          params: {
            path: { kind: C.DataImportKindSchema.parse(kind) },
            header: {
              ...header,
              "Content-Type": type,
              // O cabeçalho HTTP não leva acento: o nome vai em percent-encoding, sem o caminho.
              "x-file-name": encodeURIComponent(file.name.split(/[\\/]/).pop() ?? file.name),
            } as never,
          },
          // O corpo vai como os próprios bytes do arquivo.
          body: file as never,
          bodySerializer: (body: unknown) => body as Blob,
        }),
      );
    },
    get: async (id) =>
      parseData(
        C.DataImportSchema,
        await browserApi.GET("/api/v1/imports/{id}", { params: { path: byId(id), header } }),
      ),
    confirm: async (id, key = idempotencyKey()) =>
      parseData(
        C.DataImportSchema,
        await browserApi.POST("/api/v1/imports/{id}/confirm", {
          params: { path: byId(id), header: { ...header, "Idempotency-Key": key } },
        }),
      ),
    cancel: async (id) =>
      parseData(
        C.DataImportSchema,
        await browserApi.POST("/api/v1/imports/{id}/cancel", { params: { path: byId(id), header } }),
      ),
  };
}
