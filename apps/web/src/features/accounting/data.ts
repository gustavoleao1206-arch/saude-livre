// Referência: M06, ADR-0056 e ADR-0058.
//
// Fachada de dados do CONTÁBIL: plano de contas, DRE, diário, balancete, fechamento do mês, perdas de vacina e
// imobilizado. Tudo é da rede (nunca de uma unidade): ler `accounting.read`, cadastrar e conferir `accounting.manage`, fechar e reabrir
// `accounting.close`, e baixar o diário `fiscal.export`.
//
// Pela API real, com o cliente do navegador e `Idempotency-Key` nova nas ações que a pedem. Nos testes de componente, o
// mock `@/mocks/accounting/data` substitui este módulo.
import * as C from "@sl/contracts";
import type { FiscalFile } from "@/features/fiscal/data";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { parseData, parseInput } from "@/lib/api/response";

const FILE_NAME = /filename="([^"]+)"/;

export interface AccountingData {
  /** `GET /accounting/context`: o início, o mês aberto, as empresas com os CNPJs e os centros de custo. */
  context(): Promise<C.AccountingContext>;
  /** `PUT /accounting/settings` (`accounting.manage`). Recusa: `accounting.month_closed`. */
  updateSettings(input: C.AccountingSettingsUpdateRequest): Promise<C.AccountingContext>;

  /** `GET /accounting/accounts`: o plano inteiro, na ordem do código. */
  accounts(): Promise<C.AccountingAccountList>;
  /** `POST /accounting/accounts` (`accounting.manage`) → 201. Recusa: `accounting.code_taken`. */
  createAccount(input: C.AccountingAccountCreateRequest): Promise<C.AccountingAccount>;
  /** `PATCH /accounting/accounts/:id`. Recusas: `accounting.code_taken` e `accounting.account_in_use`. */
  updateAccount(id: string, input: C.AccountingAccountUpdateRequest): Promise<C.AccountingAccount>;
  costCenters(): Promise<C.AccountingCostCenterList>;
  /** `POST /accounting/cost-centers` (`accounting.manage`) → 201. Recusa: `accounting.name_taken`. */
  createCostCenter(input: C.AccountingCostCenterCreateRequest): Promise<C.AccountingCostCenter>;
  /** `PATCH /accounting/cost-centers/:id`. Recusas: `accounting.name_taken` e `accounting.cost_center_in_use`. */
  updateCostCenter(id: string, input: C.AccountingCostCenterUpdateRequest): Promise<C.AccountingCostCenter>;
  /** `GET /accounting/mappings`: a conta de cada categoria, caixa e banco, com a sugestão. */
  mappings(): Promise<C.AccountingMappings>;
  /** `PUT /accounting/mappings` (`accounting.manage`): só os enviados; conta nula volta ao padrão. */
  updateMappings(input: C.AccountingMappingsUpdateRequest): Promise<C.AccountingMappings>;

  statement(query: C.AccountingStatementQuery): Promise<C.AccountingStatement>;
  /** `GET /accounting/entries` (cursor): o diário do mês; com a conta, o razão dela. */
  entries(query: C.AccountingEntryQuery): Promise<C.AccountingEntryPage>;
  trialBalance(query: C.AccountingTrialBalanceQuery): Promise<C.AccountingTrialBalance>;
  /** `GET /accounting/journal-export` (`fiscal.export`). Auditado e com limite por hora. Salve com `saveFiscalFile`. */
  downloadJournal(query: C.AccountingJournalExportQuery): Promise<FiscalFile>;

  closings(): Promise<C.AccountingClosingOverview>;
  /** `POST /accounting/closings` (`accounting.close`). Recusas: `accounting.closing_blocked` e `.closing_changed`. */
  close(input: C.AccountingClosingCreateRequest): Promise<C.AccountingClosingOverview>;
  /** `POST /accounting/closings/:id/reopen` (`accounting.close`). Recusa: `accounting.closing_not_last`. */
  reopen(id: string, input: C.AccountingClosingReopenRequest): Promise<C.AccountingClosingOverview>;
  /** `POST /accounting/document-waivers` (`accounting.manage`). Recusa: `accounting.document_present`. */
  waiveDocument(input: C.AccountingDocumentWaiverCreateRequest): Promise<C.AccountingClosingOverview>;
  /** `POST /accounting/document-waivers/:id/revoke`. Recusa: `accounting.month_closed`. */
  revokeWaiver(id: string): Promise<C.AccountingClosingOverview>;

  /** `GET /accounting/losses` (cursor): as perdas de vacina e a situação dos documentos. */
  losses(query: C.AccountingLossQuery): Promise<C.AccountingLossPage>;
  /** `POST /accounting/losses/disposals/:id/review`. Recusa: `accounting.loss_documents_missing`. */
  reviewDisposal(id: string, input: C.AccountingLossReviewRequest): Promise<C.AccountingLossReview>;

  /** `GET /accounting/fixed-assets` (cursor): os bens no fim do mês, com os totais do filtro. */
  fixedAssets(query: C.FixedAssetQuery): Promise<C.FixedAssetPage>;
  /** `GET /accounting/fixed-assets/options`: as compras sem bem e os equipamentos da cadeia de frio livres. */
  fixedAssetOptions(): Promise<C.FixedAssetOptions>;
  /** `GET /accounting/fixed-assets/:id`: a ficha, com os valores do mês corrente. */
  fixedAsset(id: string): Promise<C.FixedAsset>;
  /** `POST /accounting/fixed-assets` (`accounting.manage`) → 201. Recusas: `.asset_purchase_exceeded` e `.asset_equipment_taken`. */
  createFixedAsset(input: C.FixedAssetCreateRequest): Promise<C.FixedAsset>;
  /** `PATCH /accounting/fixed-assets/:id`: a ficha inteira. Recusas: as do cadastro e `.asset_invalid_transition`. */
  updateFixedAsset(id: string, input: C.FixedAssetUpdateRequest): Promise<C.FixedAsset>;
  /** `POST /accounting/fixed-assets/:id/moves`. Recusa: `accounting.asset_invalid_transition`. */
  moveFixedAsset(id: string, input: C.FixedAssetMoveRequest): Promise<C.FixedAsset>;
  /** `POST /accounting/fixed-assets/:id/disposal`. Recusa: `accounting.asset_invalid_transition`. */
  disposeFixedAsset(id: string, input: C.FixedAssetDisposalRequest): Promise<C.FixedAsset>;
  undoFixedAssetDisposal(id: string, input: C.FixedAssetReasonRequest): Promise<C.FixedAsset>;
  /** `POST /accounting/fixed-assets/:id/cancel`: o cadastro errado sai das contas e fica no histórico. */
  cancelFixedAsset(id: string, input: C.FixedAssetReasonRequest): Promise<C.FixedAsset>;
  /** `GET /accounting/fixed-assets/export` (`fiscal.export`). Auditado e com limite por hora. Salve com `saveFiscalFile`. */
  downloadFixedAssets(query: C.FixedAssetExportQuery): Promise<FiscalFile>;
}

function fileOf(result: { data?: unknown; response: Response }, fallback: string): FiscalFile {
  if (!result.data) throw new ProblemError(problemFromCode("internal_error"));
  const fileName = FILE_NAME.exec(result.response.headers.get("content-disposition") ?? "")?.[1] ?? fallback;
  return { fileName, blob: result.data as Blob };
}

export function createAccountingData(session: C.SessionContext): AccountingData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  return {
    context: async () =>
      parseData(C.AccountingContextSchema, await browserApi.GET("/api/v1/accounting/context", { params: { header } })),
    updateSettings: async (input) =>
      parseData(
        C.AccountingContextSchema,
        await browserApi.PUT("/api/v1/accounting/settings", {
          params: { header },
          body: parseInput(C.AccountingSettingsUpdateRequestSchema, input),
        }),
      ),
    accounts: async () =>
      parseData(
        C.AccountingAccountListSchema,
        await browserApi.GET("/api/v1/accounting/accounts", { params: { header } }),
      ),
    createAccount: async (input) =>
      parseData(
        C.AccountingAccountSchema,
        await browserApi.POST("/api/v1/accounting/accounts", {
          params: { header },
          body: parseInput(C.AccountingAccountCreateRequestSchema, input),
        }),
      ),
    updateAccount: async (id, input) =>
      parseData(
        C.AccountingAccountSchema,
        await browserApi.PATCH("/api/v1/accounting/accounts/{id}", {
          params: byId(id),
          body: parseInput(C.AccountingAccountUpdateRequestSchema, input),
        }),
      ),
    costCenters: async () =>
      parseData(
        C.AccountingCostCenterListSchema,
        await browserApi.GET("/api/v1/accounting/cost-centers", { params: { header } }),
      ),
    createCostCenter: async (input) =>
      parseData(
        C.AccountingCostCenterSchema,
        await browserApi.POST("/api/v1/accounting/cost-centers", {
          params: { header },
          body: parseInput(C.AccountingCostCenterCreateRequestSchema, input),
        }),
      ),
    updateCostCenter: async (id, input) =>
      parseData(
        C.AccountingCostCenterSchema,
        await browserApi.PATCH("/api/v1/accounting/cost-centers/{id}", {
          params: byId(id),
          body: parseInput(C.AccountingCostCenterUpdateRequestSchema, input),
        }),
      ),
    mappings: async () =>
      parseData(
        C.AccountingMappingsSchema,
        await browserApi.GET("/api/v1/accounting/mappings", { params: { header } }),
      ),
    updateMappings: async (input) =>
      parseData(
        C.AccountingMappingsSchema,
        await browserApi.PUT("/api/v1/accounting/mappings", {
          params: { header },
          body: parseInput(C.AccountingMappingsUpdateRequestSchema, input),
        }),
      ),
    statement: async (query) =>
      parseData(
        C.AccountingStatementSchema,
        await browserApi.GET("/api/v1/accounting/income-statement", {
          params: { query: queryOf(C.AccountingStatementQuerySchema, query), header },
        }),
      ),
    entries: async (query) =>
      parseData(
        C.AccountingEntryPageSchema,
        await browserApi.GET("/api/v1/accounting/entries", {
          params: { query: queryOf(C.AccountingEntryQuerySchema, query), header },
        }),
      ),
    trialBalance: async (query) =>
      parseData(
        C.AccountingTrialBalanceSchema,
        await browserApi.GET("/api/v1/accounting/trial-balance", {
          params: { query: queryOf(C.AccountingTrialBalanceQuerySchema, query), header },
        }),
      ),
    downloadJournal: async (query) => {
      const result = await browserApi.GET("/api/v1/accounting/journal-export", {
        params: { query: queryOf(C.AccountingJournalExportQuerySchema, query), header },
        parseAs: "blob",
      });
      return fileOf(result, `diario-contabil.${query.format}`);
    },
    closings: async () =>
      parseData(
        C.AccountingClosingOverviewSchema,
        await browserApi.GET("/api/v1/accounting/closings", { params: { header } }),
      ),
    close: async (input) =>
      parseData(
        C.AccountingClosingOverviewSchema,
        await browserApi.POST("/api/v1/accounting/closings", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.AccountingClosingCreateRequestSchema, input),
        }),
      ),
    reopen: async (id, input) =>
      parseData(
        C.AccountingClosingOverviewSchema,
        await browserApi.POST("/api/v1/accounting/closings/{id}/reopen", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AccountingClosingReopenRequestSchema, input),
        }),
      ),
    waiveDocument: async (input) =>
      parseData(
        C.AccountingClosingOverviewSchema,
        await browserApi.POST("/api/v1/accounting/document-waivers", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.AccountingDocumentWaiverCreateRequestSchema, input),
        }),
      ),
    revokeWaiver: async (id) =>
      parseData(
        C.AccountingClosingOverviewSchema,
        await browserApi.POST("/api/v1/accounting/document-waivers/{id}/revoke", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
        }),
      ),
    losses: async (query) =>
      parseData(
        C.AccountingLossPageSchema,
        await browserApi.GET("/api/v1/accounting/losses", {
          params: { query: queryOf(C.AccountingLossQuerySchema, query), header },
        }),
      ),
    reviewDisposal: async (id, input) =>
      parseData(
        C.AccountingLossReviewSchema,
        await browserApi.POST("/api/v1/accounting/losses/disposals/{id}/review", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.AccountingLossReviewRequestSchema, input),
        }),
      ),
    fixedAssets: async (query) =>
      parseData(
        C.FixedAssetPageSchema,
        await browserApi.GET("/api/v1/accounting/fixed-assets", {
          params: { query: queryOf(C.FixedAssetQuerySchema, query), header },
        }),
      ),
    fixedAssetOptions: async () =>
      parseData(
        C.FixedAssetOptionsSchema,
        await browserApi.GET("/api/v1/accounting/fixed-assets/options", { params: { header } }),
      ),
    fixedAsset: async (id) =>
      parseData(C.FixedAssetSchema, await browserApi.GET("/api/v1/accounting/fixed-assets/{id}", { params: byId(id) })),
    createFixedAsset: async (input) =>
      parseData(
        C.FixedAssetSchema,
        await browserApi.POST("/api/v1/accounting/fixed-assets", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FixedAssetCreateRequestSchema, input),
        }),
      ),
    updateFixedAsset: async (id, input) =>
      parseData(
        C.FixedAssetSchema,
        await browserApi.PATCH("/api/v1/accounting/fixed-assets/{id}", {
          params: byId(id),
          body: parseInput(C.FixedAssetUpdateRequestSchema, input),
        }),
      ),
    moveFixedAsset: async (id, input) =>
      parseData(
        C.FixedAssetSchema,
        await browserApi.POST("/api/v1/accounting/fixed-assets/{id}/moves", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FixedAssetMoveRequestSchema, input),
        }),
      ),
    disposeFixedAsset: async (id, input) =>
      parseData(
        C.FixedAssetSchema,
        await browserApi.POST("/api/v1/accounting/fixed-assets/{id}/disposal", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FixedAssetDisposalRequestSchema, input),
        }),
      ),
    undoFixedAssetDisposal: async (id, input) =>
      parseData(
        C.FixedAssetSchema,
        await browserApi.POST("/api/v1/accounting/fixed-assets/{id}/disposal/undo", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FixedAssetReasonRequestSchema, input),
        }),
      ),
    cancelFixedAsset: async (id, input) =>
      parseData(
        C.FixedAssetSchema,
        await browserApi.POST("/api/v1/accounting/fixed-assets/{id}/cancel", {
          params: { path: { id: pathId(id) }, header: creationHeaders(session) },
          body: parseInput(C.FixedAssetReasonRequestSchema, input),
        }),
      ),
    downloadFixedAssets: async (query) => {
      const result = await browserApi.GET("/api/v1/accounting/fixed-assets/export", {
        params: { query: queryOf(C.FixedAssetExportQuerySchema, query), header },
        parseAs: "blob",
      });
      return fileOf(result, `imobilizado.${query.format}`);
    },
  };
}
