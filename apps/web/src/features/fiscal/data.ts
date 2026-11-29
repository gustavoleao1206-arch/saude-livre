// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M13, ADR-0015). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do FISCAL: a configuração de cada CNPJ e as NFS-e. A nota nasce na fila quando a venda fica
// paga; a API a emite pelo emissor configurado (simulado fora de produção, "sem valor fiscal").
//
// Permissões: ler `fiscal.read` (unidade, sensível); pôr na fila, reenviar e cancelar `fiscal.write` (unidade,
// sensível); configurar `fiscal.settings.manage` (rede, sensível).
//
// Pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros como `ProblemError`),
// `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova a cada ação. Nos testes de componente, o mock
// `@/mocks/fiscal/data` (a criar na T-0024) substitui este módulo.
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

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
  /** `POST /fiscal/documents/:id/cancel`: a autorizada, com motivo de 15 a 255 caracteres. */
  cancel(id: string, input: C.FiscalDocumentCancelRequest): Promise<C.FiscalDocument>;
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
  };
}
