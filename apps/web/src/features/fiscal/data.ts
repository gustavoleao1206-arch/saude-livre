// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M13, ADR-0015). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do FISCAL: a configuração de cada CNPJ (com o emissor nacional, ADR-0020), o certificado A1 e as
// NFS-e. A nota nasce na fila quando a venda fica paga; a API a emite pelo emissor nacional do CNPJ (Produção Restrita
// ou produção) ou, sem ele, pelo emissor padrão (simulado fora de produção, "sem valor fiscal").
//
// Permissões: ler `fiscal.read` (unidade, sensível); pôr na fila, reenviar e cancelar `fiscal.write` (unidade,
// sensível); configurar `fiscal.settings.manage` (rede, sensível); exportar para o contador `fiscal.export` (rede,
// sensível; ADR-0027).
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`),
// `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova a cada ação. Nos testes de componente, o mock
// `@/mocks/fiscal/data` (a criar na T-0024) substitui este módulo.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";

/** Arquivo baixado da nota (XML ou DANFSe): o conteúdo e o nome que a API deu (só o número da nota). */
export interface FiscalFile {
  readonly fileName: string;
  readonly blob: Blob;
}

const FILE_NAME = /filename="([^"]+)"/;

/** Salva no navegador o arquivo baixado da nota, com o nome que a API deu. */
export function saveFiscalFile(file: FiscalFile): void {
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

export interface FiscalData {
  /** `GET /fiscal/settings` (`fiscal.settings.manage`, rede): todos os CNPJs, com a configuração. */
  settings(): Promise<C.FiscalSettingsList>;
  /** `PUT /fiscal/settings/:legalEntityId`: `version` 0 cria; depois, a versão atual. */
  updateSettings(legalEntityId: string, input: C.FiscalSettingsUpdateRequest): Promise<C.FiscalSettings>;
  /** `GET /fiscal/documents` (cursor; `unitId` obrigatório; filtros `status` e `saleId`). */
  documents(query: C.FiscalDocumentListQuery): Promise<C.FiscalDocumentPage>;
  /** `GET /fiscal/documents/:id`. */
  document(id: string): Promise<C.FiscalDocument>;
  /** `POST /fiscal/documents` → 201: nota de uma venda paga sem nota válida (antiga ou substituição). */
  enqueue(input: C.FiscalDocumentCreateRequest): Promise<C.FiscalDocument>;
  /** `POST /fiscal/documents/:id/retry`: a rejeitada volta para a fila com a configuração atual. */
  retry(id: string): Promise<C.FiscalDocument>;
  /**
   * `POST /fiscal/documents/:id/cancel`: a autorizada, com motivo de 15 a 255 caracteres e o código da justificativa
   * (`reasonCode`). No emissor nacional a Sefin pode recusar (`fiscal.cancel_rejected`, motivo no `detail`).
   */
  cancel(id: string, input: C.FiscalDocumentCancelRequest): Promise<C.FiscalDocument>;
  /** `GET /fiscal/settings/:legalEntityId/certificate` (`fiscal.settings.manage`, rede): o A1 em uso, só metadados. */
  certificate(legalEntityId: string): Promise<C.FiscalCertificateState>;
  /**
   * `POST` (`Idempotency-Key`) → 201: envia o `.pfx` em Base64 e a senha; troca o certificado em uso. O sistema guarda
   * os dois cifrados e nunca os devolve. Recusas: `fiscal.certificate_invalid`, `_expired`, `_without_cnpj` e
   * `_cnpj_mismatch`.
   */
  uploadCertificate(legalEntityId: string, input: C.FiscalCertificateUploadRequest): Promise<C.FiscalCertificateState>;
  /** `DELETE` → 200: encerra o certificado em uso (fica no histórico como removido). */
  removeCertificate(legalEntityId: string): Promise<C.FiscalCertificateState>;
  /**
   * `GET /fiscal/documents/:id/xml` (`fiscal.read`): o XML autorizado da NFS-e do emissor nacional (guardado cifrado
   * na API). Auditado. Recusas: `fiscal.document_without_xml` (nota sem XML) e `fiscal.provider_unavailable` (Sefin
   * fora do ar ou sem certificado).
   */
  downloadXml(id: string): Promise<FiscalFile>;
  /**
   * `GET /fiscal/documents/:id/danfse` (`fiscal.read`): o PDF do DANFSe, pedido ao ADN na hora. Auditado. Recusas:
   * `fiscal.document_without_xml` (o ADN ainda não tem a nota) e `fiscal.provider_unavailable` (ADN fora do ar).
   */
  downloadDanfse(id: string): Promise<FiscalFile>;
  /**
   * `GET /fiscal/accounting-export/options` (`fiscal.export`, rede): os CNPJs da rede com o mês mais recente aceito
   * (o corrente, pelo fuso das unidades) e o sugerido (o anterior), o primeiro mês e o limite por hora.
   */
  accountingExportOptions(): Promise<C.FiscalExportOptions>;
  /**
   * `GET /fiscal/accounting-export?legalEntityId&month` (`fiscal.export`, rede; ADR-0027): o ZIP do contador, com os
   * CSV dos lançamentos do mês e os XML das notas. Auditado. Recusas: `validation_failed` em `month` (mês que ainda não
   * começou), `resource.not_found` (CNPJ), `fiscal.export_limit_reached` (429, com `retryAfterSeconds`) e
   * `fiscal.export_too_large`. Salve com `saveFiscalFile` (o nome vem da API, só com o CNPJ e o mês).
   */
  downloadAccountingExport(query: C.FiscalAccountingExportQuery): Promise<FiscalFile>;
}

export function createFiscalData(session: C.SessionContext): FiscalData {
  const header = unitHeaders(session);
  return {
    settings: async () =>
      parseData(C.FiscalSettingsListSchema, await browserApi.GET("/api/v1/fiscal/settings", { params: { header } })),
    updateSettings: async (legalEntityId, input) =>
      parseData(
        C.FiscalSettingsSchema,
        await browserApi.PUT("/api/v1/fiscal/settings/{legalEntityId}", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
          body: parseInput(C.FiscalSettingsUpdateRequestSchema, input),
        }),
      ),
    documents: async (query) =>
      parseData(
        C.FiscalDocumentPageSchema,
        await browserApi.GET("/api/v1/fiscal/documents", {
          params: { query: queryOf(C.FiscalDocumentListQuerySchema, query), header },
        }),
      ),
    document: async (id) =>
      parseData(
        C.FiscalDocumentSchema,
        await browserApi.GET("/api/v1/fiscal/documents/{id}", { params: { path: { id: pathId(id) }, header } }),
      ),
    enqueue: async (input) =>
      parseData(
        C.FiscalDocumentSchema,
        await browserApi.POST("/api/v1/fiscal/documents", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FiscalDocumentCreateRequestSchema, input),
        }),
      ),
    retry: async (id) =>
      parseData(
        C.FiscalDocumentSchema,
        await browserApi.POST("/api/v1/fiscal/documents/{id}/retry", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: {},
        }),
      ),
    cancel: async (id, input) =>
      parseData(
        C.FiscalDocumentSchema,
        await browserApi.POST("/api/v1/fiscal/documents/{id}/cancel", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalDocumentCancelRequestSchema, input),
        }),
      ),
    certificate: async (legalEntityId) =>
      parseData(
        C.FiscalCertificateStateSchema,
        await browserApi.GET("/api/v1/fiscal/settings/{legalEntityId}/certificate", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
        }),
      ),
    uploadCertificate: async (legalEntityId, input) =>
      parseData(
        C.FiscalCertificateStateSchema,
        await browserApi.POST("/api/v1/fiscal/settings/{legalEntityId}/certificate", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header: creationHeaders(session) },
          body: parseInput(C.FiscalCertificateUploadRequestSchema, input),
        }),
      ),
    downloadXml: async (id) => {
      const result = await browserApi.GET("/api/v1/fiscal/documents/{id}/xml", {
        params: { path: { id: pathId(id) }, header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName = FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? "NFSe.xml";
      return { fileName, blob: result.data };
    },
    downloadDanfse: async (id) => {
      const result = await browserApi.GET("/api/v1/fiscal/documents/{id}/danfse", {
        params: { path: { id: pathId(id) }, header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName = FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? "DANFSe.pdf";
      return { fileName, blob: result.data };
    },
    removeCertificate: async (legalEntityId) =>
      parseData(
        C.FiscalCertificateStateSchema,
        await browserApi.DELETE("/api/v1/fiscal/settings/{legalEntityId}/certificate", {
          params: { path: { legalEntityId: pathId(legalEntityId) }, header },
        }),
      ),
    accountingExportOptions: async () =>
      parseData(
        C.FiscalExportOptionsSchema,
        await browserApi.GET("/api/v1/fiscal/accounting-export/options", { params: { header } }),
      ),
    downloadAccountingExport: async (query) => {
      const result = await browserApi.GET("/api/v1/fiscal/accounting-export", {
        params: { query: queryOf(C.FiscalAccountingExportQuerySchema, query), header },
        parseAs: "blob",
      });
      if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
      const fileName =
        FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? "exportacao-contabil.zip";
      return { fileName, blob: result.data };
    },
  };
}
