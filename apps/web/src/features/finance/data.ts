// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (Etapa 4a, M06 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados da CONFIGURAÇÃO DO FINANCEIRO da 4a (rotas da seção 4.4 de
// `.ai/architecture/M05-M06-vendas-financeiro.md`; ADR-0011). Títulos, baixas, transferências e fluxo
// de caixa chegam na 4b. Erros chegam como `ProblemError` (`finance.*`, …).
//
// Permissões (2.3): ler `finance.read` (sensível); configurar `finance.settings.manage` (rede); saldo
// inicial: `finance.write` pede, `finance.approve` (rede) aprova — nunca a mesma pessoa.
// Saldos (2.4.12): `balance` nulo para quem não pode vê-lo (o saldo total de conta bancária é só da rede).
//
// Integração (C-15a): pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros
// como `ProblemError`), `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova a cada envio nas rotas
// que a exigem. Corpos e filtros passam pelo esquema do contrato antes da rede; ids fora do formato
// UUID viram `resource.not_found` sem chamar a API. Nos testes de componente, `src/test/setup.ts` troca
// esta fachada pela API fictícia em memória `@/mocks/commerce/*`; nos E2E com mocks, a mesma API
// fictícia responde por HTTP (`e2e/support/fake-commerce-api.ts`).
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface FinanceData {
  // --- Contas ---
  /** `GET /finance/accounts` (sem cursor). */
  accounts(query: C.FinanceAccountListQuery): Promise<C.FinanceAccountList>;
  /** `GET /finance/accounts/:id`. */
  account(id: string): Promise<C.FinanceAccount>;
  /** `POST /finance/accounts` → 201 (banco, caixa ou cofre; um cofre ativo por unidade). */
  createAccount(input: C.FinanceAccountCreateRequest): Promise<C.FinanceAccount>;
  /** `PATCH /finance/accounts/:id`: nome e dados do banco (tipo, CNPJ e unidade não mudam). */
  updateAccount(id: string, input: C.FinanceAccountUpdateRequest): Promise<C.FinanceAccount>;
  /** `POST /finance/accounts/:id/deactivate|reactivate` (sem saldo nem caixa em uso). */
  deactivateAccount(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceAccount>;
  reactivateAccount(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceAccount>;

  // --- Saldo inicial (implantação) ---
  /** `GET /finance/openings` (cursor). */
  openings(query: C.FinanceOpeningListQuery): Promise<C.FinanceOpeningPage>;
  /** `POST /finance/openings` → 201 (só conta sem movimento; `finance.opening_closed`). */
  requestOpening(input: C.FinanceOpeningCreateRequest): Promise<C.FinanceOpening>;
  /** `POST /finance/openings/:id/approve` (outra pessoa; lança o saldo). */
  approveOpening(id: string): Promise<C.FinanceOpening>;
  /** `POST /finance/openings/:id/reject` com motivo. */
  rejectOpening(id: string, input: C.FinanceRejectRequest): Promise<C.FinanceOpening>;

  // --- Configurações da unidade ---
  /** `GET /finance/unit-settings/:unitId` (padrões das decisões 6 e 19 com a versão 1). */
  unitSettings(unitId: string): Promise<C.FinanceUnitSettings>;
  /** `PUT /finance/unit-settings/:unitId` com `version`. */
  updateUnitSettings(unitId: string, input: C.FinanceUnitSettingsUpdateRequest): Promise<C.FinanceUnitSettings>;

  // --- Adquirentes e taxas ---
  /** `GET /finance/acquirers`: com as regras vigentes e futuras. */
  acquirers(): Promise<C.CardAcquirerList>;
  createAcquirer(input: C.CardAcquirerCreateRequest): Promise<C.CardAcquirer>;
  updateAcquirer(id: string, input: C.CardAcquirerUpdateRequest): Promise<C.CardAcquirer>;
  deactivateAcquirer(id: string, input: C.FinanceVersionRequest): Promise<C.CardAcquirer>;
  reactivateAcquirer(id: string, input: C.FinanceVersionRequest): Promise<C.CardAcquirer>;
  /** `POST /finance/acquirers/:id/fee-rules` → 201 (regra nova por inclusão; sem vigência retroativa). */
  createFeeRule(acquirerId: string, input: C.CardFeeRuleCreateRequest): Promise<C.CardAcquirer>;

  // --- Categorias ---
  /** `GET /finance/categories`. */
  categories(query: C.FinanceCategoryListQuery): Promise<C.FinanceCategoryList>;
  createCategory(input: C.FinanceCategoryCreateRequest): Promise<C.FinanceCategory>;
  /** `PATCH /finance/categories/:id` (as do sistema → `finance.category_system`). */
  updateCategory(id: string, input: C.FinanceCategoryUpdateRequest): Promise<C.FinanceCategory>;
  deactivateCategory(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceCategory>;
  reactivateCategory(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceCategory>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createFinanceData(session: C.SessionContext): FinanceData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  /** Rotas com `Idempotency-Key` obrigatória: uma chave nova a cada envio. */
  const once = (id: string) => ({ path: { id: pathId(id) }, header: creationHeaders(session) });
  const version = (input: C.FinanceVersionRequest) => parseInput(C.FinanceVersionRequestSchema, input);
  return {
    accounts: async (query) =>
      parseData(
        C.FinanceAccountListSchema,
        await browserApi.GET("/api/v1/finance/accounts", {
          params: { query: queryOf(C.FinanceAccountListQuerySchema, query), header },
        }),
      ),
    account: async (id) =>
      parseData(C.FinanceAccountSchema, await browserApi.GET("/api/v1/finance/accounts/{id}", { params: byId(id) })),
    createAccount: async (input) =>
      parseData(
        C.FinanceAccountSchema,
        await browserApi.POST("/api/v1/finance/accounts", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FinanceAccountCreateRequestSchema, input),
        }),
      ),
    updateAccount: async (id, input) =>
      parseData(
        C.FinanceAccountSchema,
        await browserApi.PATCH("/api/v1/finance/accounts/{id}", {
          params: byId(id),
          body: parseInput(C.FinanceAccountUpdateRequestSchema, input),
        }),
      ),
    deactivateAccount: async (id, input) =>
      parseData(
        C.FinanceAccountSchema,
        await browserApi.POST("/api/v1/finance/accounts/{id}/deactivate", { params: byId(id), body: version(input) }),
      ),
    reactivateAccount: async (id, input) =>
      parseData(
        C.FinanceAccountSchema,
        await browserApi.POST("/api/v1/finance/accounts/{id}/reactivate", { params: byId(id), body: version(input) }),
      ),

    openings: async (query) =>
      parseData(
        C.FinanceOpeningPageSchema,
        await browserApi.GET("/api/v1/finance/openings", {
          params: { query: queryOf(C.FinanceOpeningListQuerySchema, query), header },
        }),
      ),
    requestOpening: async (input) =>
      parseData(
        C.FinanceOpeningSchema,
        await browserApi.POST("/api/v1/finance/openings", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FinanceOpeningCreateRequestSchema, input),
        }),
      ),
    approveOpening: async (id) =>
      parseData(
        C.FinanceOpeningSchema,
        await browserApi.POST("/api/v1/finance/openings/{id}/approve", { params: once(id) }),
      ),
    rejectOpening: async (id, input) =>
      parseData(
        C.FinanceOpeningSchema,
        await browserApi.POST("/api/v1/finance/openings/{id}/reject", {
          params: once(id),
          body: parseInput(C.FinanceRejectRequestSchema, input),
        }),
      ),

    unitSettings: async (unitId) =>
      parseData(
        C.FinanceUnitSettingsSchema,
        await browserApi.GET("/api/v1/finance/unit-settings/{unitId}", {
          params: { path: { unitId: pathId(unitId) }, header },
        }),
      ),
    updateUnitSettings: async (unitId, input) =>
      parseData(
        C.FinanceUnitSettingsSchema,
        await browserApi.PUT("/api/v1/finance/unit-settings/{unitId}", {
          params: { path: { unitId: pathId(unitId) }, header },
          body: parseInput(C.FinanceUnitSettingsUpdateRequestSchema, input),
        }),
      ),

    acquirers: async () =>
      parseData(C.CardAcquirerListSchema, await browserApi.GET("/api/v1/finance/acquirers", { params: { header } })),
    createAcquirer: async (input) =>
      parseData(
        C.CardAcquirerSchema,
        await browserApi.POST("/api/v1/finance/acquirers", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.CardAcquirerCreateRequestSchema, input),
        }),
      ),
    updateAcquirer: async (id, input) =>
      parseData(
        C.CardAcquirerSchema,
        await browserApi.PATCH("/api/v1/finance/acquirers/{id}", {
          params: byId(id),
          body: parseInput(C.CardAcquirerUpdateRequestSchema, input),
        }),
      ),
    deactivateAcquirer: async (id, input) =>
      parseData(
        C.CardAcquirerSchema,
        await browserApi.POST("/api/v1/finance/acquirers/{id}/deactivate", { params: byId(id), body: version(input) }),
      ),
    reactivateAcquirer: async (id, input) =>
      parseData(
        C.CardAcquirerSchema,
        await browserApi.POST("/api/v1/finance/acquirers/{id}/reactivate", { params: byId(id), body: version(input) }),
      ),
    createFeeRule: async (acquirerId, input) =>
      parseData(
        C.CardAcquirerSchema,
        await browserApi.POST("/api/v1/finance/acquirers/{id}/fee-rules", {
          params: once(acquirerId),
          body: parseInput(C.CardFeeRuleCreateRequestSchema, input),
        }),
      ),

    categories: async (query) =>
      parseData(
        C.FinanceCategoryListSchema,
        await browserApi.GET("/api/v1/finance/categories", {
          params: { query: queryOf(C.FinanceCategoryListQuerySchema, query), header },
        }),
      ),
    createCategory: async (input) =>
      parseData(
        C.FinanceCategorySchema,
        await browserApi.POST("/api/v1/finance/categories", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FinanceCategoryCreateRequestSchema, input),
        }),
      ),
    updateCategory: async (id, input) =>
      parseData(
        C.FinanceCategorySchema,
        await browserApi.PATCH("/api/v1/finance/categories/{id}", {
          params: byId(id),
          body: parseInput(C.FinanceCategoryUpdateRequestSchema, input),
        }),
      ),
    deactivateCategory: async (id, input) =>
      parseData(
        C.FinanceCategorySchema,
        await browserApi.POST("/api/v1/finance/categories/{id}/deactivate", { params: byId(id), body: version(input) }),
      ),
    reactivateCategory: async (id, input) =>
      parseData(
        C.FinanceCategorySchema,
        await browserApi.POST("/api/v1/finance/categories/{id}/reactivate", { params: byId(id), body: version(input) }),
      ),
  };
}
