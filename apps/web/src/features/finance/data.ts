// Referência: Etapa 4a, M06 3.5.
//
// Fachada de dados do FINANCEIRO (rotas da seção 4.4 de `.ai/architecture/M05-M06-vendas-financeiro.md`;
// ADR-0011): a configuração da 4a e, na 4b, títulos, baixas, transferências, extrato, fluxo de caixa e
// alertas (`.ai/architecture/C-14-execucao.md`). Erros chegam como `ProblemError` (`finance.*`, …).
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
import { ProblemError, problemFromCode } from "@/lib/api/problem";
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

  // --- Títulos (4b) ---
  /** `GET /finance/titles` (cursor; por vencimento; contraparte só por id). */
  titles(query: C.FinanceTitleListQuery): Promise<C.FinanceTitlePage>;
  /** `GET /finance/titles/:id` (com os carimbos e a chave PIX mascarada da devolução). */
  title(id: string): Promise<C.FinanceTitle>;
  /** `POST /finance/titles` → 201: lançamento manual com parcelas (a lista dos títulos criados). */
  createTitle(input: C.FinanceTitleCreateRequest): Promise<C.FinanceTitleList>;
  /** `PATCH /finance/titles/:id` (manual, nota, sistema anterior; o valor só "a conferir"). */
  updateTitle(id: string, input: C.FinanceTitleUpdateRequest): Promise<C.FinanceTitle>;
  /** `POST /finance/titles/:id/review` ("a conferir" → "em aberto" ou "aprovado"; `finance.category_required`). */
  reviewTitle(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceTitle>;
  /** `POST /finance/titles/:id/approve` (`finance.approve`; outra pessoa: `finance.self_approval`). */
  approveTitle(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceTitle>;
  /** `POST /finance/titles/:id/cancel` com motivo (manual e sistema anterior, sem baixa; outra pessoa). */
  cancelTitle(id: string, input: C.FinanceTitleCancelRequest): Promise<C.FinanceTitle>;
  /** `POST /finance/titles/:id/not-received` (decisão 28: PIX ou transferência do balcão que não chegou). */
  markTitleNotReceived(id: string, input: C.FinanceTitleNotReceivedRequest): Promise<C.FinanceTitle>;
  /** `POST /finance/titles/:id/payment-key`: a chave PIX da devolução e o titular (auditado). */
  revealPaymentKey(id: string): Promise<C.FinanceTitlePaymentKey>;
  /** `POST /finance/titles/:id/write-off` (decisão 31): abate o saldo do título pago em parte (outra pessoa). */
  writeOffTitle(id: string, input: C.FinanceTitleWriteOffRequest): Promise<C.FinanceTitle>;
  /** `POST /finance/titles/:id/charges-authorization` (decisão 29): autoriza a baixa a passar do teto. */
  authorizeTitleCharges(id: string, input: C.FinanceTitleChargesAuthorizationRequest): Promise<C.FinanceTitle>;
  /** (0.16.1, decisão 36) `POST /finance/titles/received` → 201: receita recebida (título e baixa num passo só). */
  createReceivedTitle(input: C.FinanceTitleSettledCreateRequest): Promise<C.FinanceTitle>;
  /** (0.16.1, decisão 37) `POST /finance/titles/paid` → 201: despesa já paga, com a conferência posterior. */
  createPaidTitle(input: C.FinanceTitleSettledCreateRequest): Promise<C.FinanceTitle>;
  /** (0.16.1) `POST /finance/titles/:id/post-review` (`finance.approve`; outra pessoa: `finance.self_approval`). */
  postReviewTitle(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceTitle>;

  // --- Despesa fixa mensal (0.16.1, decisão 37) ---
  /** `GET /finance/recurring-payables` (cursor). */
  recurringPayables(query: C.FinanceRecurringListQuery): Promise<C.FinanceRecurringPayablePage>;
  /** `GET /finance/recurring-payables/:id`. */
  recurringPayable(id: string): Promise<C.FinanceRecurringPayable>;
  /** `POST /finance/recurring-payables` → 201 (rascunho). */
  createRecurringPayable(input: C.FinanceRecurringCreateRequest): Promise<C.FinanceRecurringPayable>;
  /** `PATCH /finance/recurring-payables/:id` (o ativo volta para "a aprovar"). */
  updateRecurringPayable(id: string, input: C.FinanceRecurringUpdateRequest): Promise<C.FinanceRecurringPayable>;
  /** `POST /finance/recurring-payables/:id/submit`. */
  submitRecurringPayable(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceRecurringPayable>;
  /** `POST /finance/recurring-payables/:id/approve` (`finance.approve`; gera os títulos dos próximos 30 dias). */
  approveRecurringPayable(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceRecurringPayable>;
  /** `POST /finance/recurring-payables/:id/reject` (motivo; volta a rascunho). */
  rejectRecurringPayable(id: string, input: C.FinanceRecurringReasonRequest): Promise<C.FinanceRecurringPayable>;
  /** `POST /finance/recurring-payables/:id/end` ("Excluir" do ativo: não gera mais). */
  endRecurringPayable(id: string, input: C.FinanceRecurringReasonRequest): Promise<C.FinanceRecurringPayable>;
  /** `POST /finance/recurring-payables/:id/cancel` ("Excluir" do rascunho ou do modelo a aprovar). */
  cancelRecurringPayable(id: string, input: C.FinanceRecurringReasonRequest): Promise<C.FinanceRecurringPayable>;

  /** (0.86.0, ADR-0064) `POST /finance/recurring-payables/:id/pause|resume` (`finance.write`). */
  pauseRecurringPayable(id: string, input: C.FinanceRecurringReasonRequest): Promise<C.FinanceRecurringPayable>;
  resumeRecurringPayable(id: string, input: C.FinanceVersionRequest): Promise<C.FinanceRecurringPayable>;

  // --- Tela nova (0.86.0, ADR-0064) ---
  /** `POST /finance/titles/search`: a lista com texto, janela de vencimento e ordem; o texto vai no corpo. */
  searchTitles(query: C.FinanceTitleSearchRequest): Promise<C.FinanceTitlePage>;
  /** `GET /finance/titles/summary`: quantidade e saldo em aberto em cada janela de vencimento. */
  titleSummary(query: C.FinanceTitleSummaryQuery): Promise<C.FinanceTitleSummary>;
  /** `GET /finance/movements`: os lançamentos que explicam o realizado do fluxo de caixa. */
  cashMovements(query: C.FinanceCashMovementQuery): Promise<C.FinanceCashMovementPage>;
  /** `POST /finance/customer-advances/customers/search`: o crédito disponível por cliente. */
  advanceCustomers(query: C.CustomerAdvanceCustomerSearch): Promise<C.CustomerAdvanceCustomerPage>;
  /** `GET /finance/customer-advances/customers/:kind/:id`: o extrato do cliente. */
  advanceStatement(
    customer: Pick<C.CustomerAdvanceCustomerRef, "kind" | "id">,
    query: C.CustomerAdvanceStatementQuery,
  ): Promise<C.CustomerAdvanceStatement>;
  /** `POST /finance/customer-advances/offsets` → 201: o crédito da empresa abate uma fatura dela, sem dinheiro. */
  offsetCredit(input: C.CustomerCreditOffsetRequest): Promise<C.CustomerCreditOffset>;

  // --- Baixas (4b) ---
  /** `POST /finance/settlement-batches` → 201 (simples ou agrupada; ajuste só na do adquirente). */
  createSettlement(input: C.SettlementBatchCreateRequest): Promise<C.SettlementBatch>;
  /** `GET /finance/settlement-batches/:id`. */
  settlement(id: string): Promise<C.SettlementBatch>;
  /** `POST /finance/settlements/:id/reversal` (linha; `finance.approve`, outra pessoa). */
  reverseSettlement(id: string, input: C.SettlementReversalRequest): Promise<C.SettlementBatch>;

  // --- Transferências, depósitos e extrato (4b) ---
  /** `GET /finance/transfers` (cursor). */
  transfers(query: C.FinanceTransferListQuery): Promise<C.FinanceTransferPage>;
  /** `POST /finance/transfers` → 201 (transferência na hora ou depósito pelo trânsito). */
  createTransfer(input: C.FinanceTransferCreateRequest): Promise<C.FinanceTransfer>;
  /** `POST /finance/transfers/:id/confirm` (depósito; valor diferente só com nota). */
  confirmDeposit(id: string, input: C.FinanceDepositConfirmRequest): Promise<C.FinanceTransfer>;
  /**
   * (0.23.0) `POST /finance/transfers/:id/reversal` (`finance.approve`): estorna a transferência entre contas ou o
   * depósito (em trânsito ou confirmado). Outra pessoa, que não registrou nem confirmou (`finance.self_approval`),
   * com motivo; o cofre que ficaria negativo recusa (`finance.insufficient_balance`).
   */
  reverseTransfer(id: string, input: C.FinanceTransferReversalRequest): Promise<C.FinanceTransfer>;
  /** `GET /finance/accounts/:id/movements` (o saldo bancário só para a rede). */
  statement(accountId: string, query: C.FinanceMovementListQuery): Promise<C.FinanceStatement>;

  // --- Fluxo de caixa e alertas (4b) ---
  /** `GET /finance/cash-flow` (por unidade ou consolidado; vendas a pessoas só somadas). */
  cashFlow(query: C.CashFlowQuery): Promise<C.CashFlow>;
  /** `GET /finance/alerts`. */
  alerts(query: C.FinanceAlertQuery): Promise<C.FinanceAlertList>;

  // --- Adiantamento de clientes (0.74.0, ADR-0055) ---
  /** `GET /finance/customer-advances` (`finance.read`): o movimento do mês, por unidade. */
  customerAdvances(query: C.CustomerAdvanceQuery): Promise<C.CustomerAdvanceSummary>;
  /** `GET /finance/customer-advances/sales` (`finance.read`; cursor): venda a venda, da mais antiga. */
  customerAdvanceSales(query: C.CustomerAdvanceSaleQuery): Promise<C.CustomerAdvanceSalePage>;

  // --- Conciliação bancária e de cartões (0.78.0, ADR-0059) ---
  /** `GET /finance/bank-reconciliation/accounts` (`finance.read`): o que falta em cada conta e o saldo conferido. */
  bankAccounts(): Promise<C.BankReconciliationAccountList>;
  /** `GET /finance/bank-reconciliation/statements` (cursor): os extratos enviados, do mais novo. */
  bankStatements(query: C.BankStatementListQuery): Promise<C.BankStatementImportPage>;
  /** `POST /finance/bank-reconciliation/statements?accountId=` → 201: o arquivo OFX; o mesmo arquivo não duplica. */
  uploadBankStatement(accountId: string, file: File): Promise<C.BankStatementUploaded>;
  /** `GET /finance/bank-reconciliation/lines` (cursor): os lançamentos do banco, do mais novo. */
  bankLines(query: C.BankStatementLineListQuery): Promise<C.BankStatementLinePage>;
  /** `GET /finance/bank-reconciliation/lines/:id/options` (`finance.write`): o que pode ser o par. */
  bankLineOptions(id: string): Promise<C.BankLineOptions>;
  /** `GET /finance/bank-reconciliation/movements` (cursor): os lançamentos do CRM sem o par no banco. */
  bankMovements(query: C.BankPendingMovementListQuery): Promise<C.BankPendingMovementPage>;
  /** `GET /finance/bank-reconciliation/suggestions` (`finance.write`): só os pares sem dúvida. */
  bankSuggestions(accountId: string): Promise<C.BankSuggestionList>;
  /** `POST /finance/bank-reconciliation/reconciliations` → 201 (tudo ou nada). */
  reconcileBank(input: C.BankReconciliationCreateRequest): Promise<C.BankReconciliationList>;
  /** `GET /finance/bank-reconciliation/reconciliations/:id`. */
  bankReconciliation(id: string): Promise<C.BankReconciliation>;
  /** `POST /finance/bank-reconciliation/reconciliations/:id/undo`: desfaz o par; o lançamento do CRM continua. */
  undoBankReconciliation(id: string, input: C.BankReconciliationUndoRequest): Promise<C.BankReconciliation>;
  /** `GET /finance/card-receivables`: o mês da adquirente, do bruto ao que entrou. */
  cardReceivables(query: C.CardReceivablesQuery): Promise<C.CardReceivablesReport>;
  /** `GET /finance/missing-documents` (cursor): despesas do mês sem documento fiscal. */
  missingDocuments(query: C.MissingDocumentQuery): Promise<C.MissingDocumentPage>;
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

    titles: async (query) =>
      parseData(
        C.FinanceTitlePageSchema,
        await browserApi.GET("/api/v1/finance/titles", {
          params: { query: queryOf(C.FinanceTitleListQuerySchema, query), header },
        }),
      ),
    title: async (id) =>
      parseData(C.FinanceTitleSchema, await browserApi.GET("/api/v1/finance/titles/{id}", { params: byId(id) })),
    createTitle: async (input) =>
      parseData(
        C.FinanceTitleListSchema,
        await browserApi.POST("/api/v1/finance/titles", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FinanceTitleCreateRequestSchema, input),
        }),
      ),
    updateTitle: async (id, input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.PATCH("/api/v1/finance/titles/{id}", {
          params: byId(id),
          body: parseInput(C.FinanceTitleUpdateRequestSchema, input),
        }),
      ),
    reviewTitle: async (id, input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.POST("/api/v1/finance/titles/{id}/review", { params: once(id), body: version(input) }),
      ),
    approveTitle: async (id, input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.POST("/api/v1/finance/titles/{id}/approve", { params: once(id), body: version(input) }),
      ),
    cancelTitle: async (id, input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.POST("/api/v1/finance/titles/{id}/cancel", {
          params: once(id),
          body: parseInput(C.FinanceTitleCancelRequestSchema, input),
        }),
      ),
    markTitleNotReceived: async (id, input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.POST("/api/v1/finance/titles/{id}/not-received", {
          params: once(id),
          body: parseInput(C.FinanceTitleNotReceivedRequestSchema, input),
        }),
      ),
    writeOffTitle: async (id, input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.POST("/api/v1/finance/titles/{id}/write-off", {
          params: once(id),
          body: parseInput(C.FinanceTitleWriteOffRequestSchema, input),
        }),
      ),
    authorizeTitleCharges: async (id, input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.POST("/api/v1/finance/titles/{id}/charges-authorization", {
          params: once(id),
          body: parseInput(C.FinanceTitleChargesAuthorizationRequestSchema, input),
        }),
      ),
    createReceivedTitle: async (input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.POST("/api/v1/finance/titles/received", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FinanceTitleSettledCreateRequestSchema, input),
        }),
      ),
    createPaidTitle: async (input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.POST("/api/v1/finance/titles/paid", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FinanceTitleSettledCreateRequestSchema, input),
        }),
      ),
    postReviewTitle: async (id, input) =>
      parseData(
        C.FinanceTitleSchema,
        await browserApi.POST("/api/v1/finance/titles/{id}/post-review", {
          params: once(id),
          body: parseInput(C.FinanceVersionRequestSchema, input),
        }),
      ),
    recurringPayables: async (query) =>
      parseData(
        C.FinanceRecurringPayablePageSchema,
        await browserApi.GET("/api/v1/finance/recurring-payables", {
          params: { query: queryOf(C.FinanceRecurringListQuerySchema, query), header },
        }),
      ),
    recurringPayable: async (id) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.GET("/api/v1/finance/recurring-payables/{id}", { params: byId(id) }),
      ),
    createRecurringPayable: async (input) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.POST("/api/v1/finance/recurring-payables", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FinanceRecurringCreateRequestSchema, input),
        }),
      ),
    updateRecurringPayable: async (id, input) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.PATCH("/api/v1/finance/recurring-payables/{id}", {
          params: byId(id),
          body: parseInput(C.FinanceRecurringUpdateRequestSchema, input),
        }),
      ),
    submitRecurringPayable: async (id, input) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.POST("/api/v1/finance/recurring-payables/{id}/submit", {
          params: once(id),
          body: parseInput(C.FinanceVersionRequestSchema, input),
        }),
      ),
    approveRecurringPayable: async (id, input) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.POST("/api/v1/finance/recurring-payables/{id}/approve", {
          params: once(id),
          body: parseInput(C.FinanceVersionRequestSchema, input),
        }),
      ),
    rejectRecurringPayable: async (id, input) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.POST("/api/v1/finance/recurring-payables/{id}/reject", {
          params: once(id),
          body: parseInput(C.FinanceRecurringReasonRequestSchema, input),
        }),
      ),
    endRecurringPayable: async (id, input) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.POST("/api/v1/finance/recurring-payables/{id}/end", {
          params: once(id),
          body: parseInput(C.FinanceRecurringReasonRequestSchema, input),
        }),
      ),
    cancelRecurringPayable: async (id, input) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.POST("/api/v1/finance/recurring-payables/{id}/cancel", {
          params: once(id),
          body: parseInput(C.FinanceRecurringReasonRequestSchema, input),
        }),
      ),
    pauseRecurringPayable: async (id, input) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.POST("/api/v1/finance/recurring-payables/{id}/pause", {
          params: once(id),
          body: parseInput(C.FinanceRecurringReasonRequestSchema, input),
        }),
      ),
    resumeRecurringPayable: async (id, input) =>
      parseData(
        C.FinanceRecurringPayableSchema,
        await browserApi.POST("/api/v1/finance/recurring-payables/{id}/resume", {
          params: once(id),
          body: version(input),
        }),
      ),

    searchTitles: async (query) =>
      parseData(
        C.FinanceTitlePageSchema,
        await browserApi.POST("/api/v1/finance/titles/search", {
          params: { header },
          body: parseInput(C.FinanceTitleSearchRequestSchema, query),
        }),
      ),
    titleSummary: async (query) =>
      parseData(
        C.FinanceTitleSummarySchema,
        await browserApi.GET("/api/v1/finance/titles/summary", {
          params: { query: queryOf(C.FinanceTitleSummaryQuerySchema, query), header },
        }),
      ),
    cashMovements: async (query) =>
      parseData(
        C.FinanceCashMovementPageSchema,
        await browserApi.GET("/api/v1/finance/movements", {
          params: { query: queryOf(C.FinanceCashMovementQuerySchema, query), header },
        }),
      ),
    advanceCustomers: async (query) =>
      parseData(
        C.CustomerAdvanceCustomerPageSchema,
        await browserApi.POST("/api/v1/finance/customer-advances/customers/search", {
          params: { header },
          body: parseInput(C.CustomerAdvanceCustomerSearchSchema, query),
        }),
      ),
    advanceStatement: async ({ kind, id }, query) =>
      parseData(
        C.CustomerAdvanceStatementSchema,
        await browserApi.GET("/api/v1/finance/customer-advances/customers/{kind}/{id}", {
          params: {
            path: { kind, id: pathId(id) },
            query: queryOf(C.CustomerAdvanceStatementQuerySchema, query),
            header,
          },
        }),
      ),
    offsetCredit: async (input) =>
      parseData(
        C.CustomerCreditOffsetSchema,
        await browserApi.POST("/api/v1/finance/customer-advances/offsets", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.CustomerCreditOffsetRequestSchema, input),
        }),
      ),

    revealPaymentKey: async (id) =>
      parseData(
        C.FinanceTitlePaymentKeySchema,
        await browserApi.POST("/api/v1/finance/titles/{id}/payment-key", { params: byId(id) }),
      ),

    createSettlement: async (input) =>
      parseData(
        C.SettlementBatchSchema,
        await browserApi.POST("/api/v1/finance/settlement-batches", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.SettlementBatchCreateRequestSchema, input),
        }),
      ),
    settlement: async (id) =>
      parseData(
        C.SettlementBatchSchema,
        await browserApi.GET("/api/v1/finance/settlement-batches/{id}", { params: byId(id) }),
      ),
    reverseSettlement: async (id, input) =>
      parseData(
        C.SettlementBatchSchema,
        await browserApi.POST("/api/v1/finance/settlements/{id}/reversal", {
          params: once(id),
          body: parseInput(C.SettlementReversalRequestSchema, input),
        }),
      ),

    transfers: async (query) =>
      parseData(
        C.FinanceTransferPageSchema,
        await browserApi.GET("/api/v1/finance/transfers", {
          params: { query: queryOf(C.FinanceTransferListQuerySchema, query), header },
        }),
      ),
    createTransfer: async (input) =>
      parseData(
        C.FinanceTransferSchema,
        await browserApi.POST("/api/v1/finance/transfers", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.FinanceTransferCreateRequestSchema, input),
        }),
      ),
    confirmDeposit: async (id, input) =>
      parseData(
        C.FinanceTransferSchema,
        await browserApi.POST("/api/v1/finance/transfers/{id}/confirm", {
          params: once(id),
          body: parseInput(C.FinanceDepositConfirmRequestSchema, input),
        }),
      ),
    reverseTransfer: async (id, input) =>
      parseData(
        C.FinanceTransferSchema,
        await browserApi.POST("/api/v1/finance/transfers/{id}/reversal", {
          params: once(id),
          body: parseInput(C.FinanceTransferReversalRequestSchema, input),
        }),
      ),
    statement: async (accountId, query) =>
      parseData(
        C.FinanceStatementSchema,
        await browserApi.GET("/api/v1/finance/accounts/{id}/movements", {
          params: { path: { id: pathId(accountId) }, query: queryOf(C.FinanceMovementListQuerySchema, query), header },
        }),
      ),

    cashFlow: async (query) =>
      parseData(
        C.CashFlowSchema,
        await browserApi.GET("/api/v1/finance/cash-flow", {
          params: { query: queryOf(C.CashFlowQuerySchema, query), header },
        }),
      ),
    alerts: async (query) =>
      parseData(
        C.FinanceAlertListSchema,
        await browserApi.GET("/api/v1/finance/alerts", {
          params: { query: queryOf(C.FinanceAlertQuerySchema, query), header },
        }),
      ),
    customerAdvances: async (query) =>
      parseData(
        C.CustomerAdvanceSummarySchema,
        await browserApi.GET("/api/v1/finance/customer-advances", {
          params: { query: queryOf(C.CustomerAdvanceQuerySchema, query), header },
        }),
      ),
    customerAdvanceSales: async (query) =>
      parseData(
        C.CustomerAdvanceSalePageSchema,
        await browserApi.GET("/api/v1/finance/customer-advances/sales", {
          params: { query: queryOf(C.CustomerAdvanceSaleQuerySchema, query), header },
        }),
      ),

    bankAccounts: async () =>
      parseData(
        C.BankReconciliationAccountListSchema,
        await browserApi.GET("/api/v1/finance/bank-reconciliation/accounts", { params: { header } }),
      ),
    bankStatements: async (query) =>
      parseData(
        C.BankStatementImportPageSchema,
        await browserApi.GET("/api/v1/finance/bank-reconciliation/statements", {
          params: { query: queryOf(C.BankStatementListQuerySchema, query), header },
        }),
      ),
    uploadBankStatement: async (accountId, file) => {
      if (file.size === 0 || file.size > C.BANK_STATEMENT_MAX_BYTES)
        throw new ProblemError(
          problemFromCode("finance.bank_statement_invalid", {
            detail: C.BANK_STATEMENT_FILE_PROBLEM_LABELS[file.size === 0 ? "not_ofx" : "too_large"],
          }),
        );
      return parseData(
        C.BankStatementUploadedSchema,
        await browserApi.POST("/api/v1/finance/bank-reconciliation/statements", {
          params: {
            query: { accountId: pathId(accountId) },
            header: { ...unitHeaders(session), "Content-Type": C.BANK_STATEMENT_FILE_TYPE } as never,
          },
          // O corpo vai como os próprios bytes do arquivo.
          body: file as never,
          bodySerializer: (body: unknown) => body as Blob,
        }),
      );
    },
    bankLines: async (query) =>
      parseData(
        C.BankStatementLinePageSchema,
        await browserApi.GET("/api/v1/finance/bank-reconciliation/lines", {
          params: { query: queryOf(C.BankStatementLineListQuerySchema, query), header },
        }),
      ),
    bankLineOptions: async (id) =>
      parseData(
        C.BankLineOptionsSchema,
        await browserApi.GET("/api/v1/finance/bank-reconciliation/lines/{id}/options", { params: byId(id) }),
      ),
    bankMovements: async (query) =>
      parseData(
        C.BankPendingMovementPageSchema,
        await browserApi.GET("/api/v1/finance/bank-reconciliation/movements", {
          params: { query: queryOf(C.BankPendingMovementListQuerySchema, query), header },
        }),
      ),
    bankSuggestions: async (accountId) =>
      parseData(
        C.BankSuggestionListSchema,
        await browserApi.GET("/api/v1/finance/bank-reconciliation/suggestions", {
          params: { query: queryOf(C.BankSuggestionQuerySchema, { accountId }), header },
        }),
      ),
    reconcileBank: async (input) =>
      parseData(
        C.BankReconciliationListSchema,
        await browserApi.POST("/api/v1/finance/bank-reconciliation/reconciliations", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.BankReconciliationCreateRequestSchema, input),
        }),
      ),
    bankReconciliation: async (id) =>
      parseData(
        C.BankReconciliationSchema,
        await browserApi.GET("/api/v1/finance/bank-reconciliation/reconciliations/{id}", { params: byId(id) }),
      ),
    undoBankReconciliation: async (id, input) =>
      parseData(
        C.BankReconciliationSchema,
        await browserApi.POST("/api/v1/finance/bank-reconciliation/reconciliations/{id}/undo", {
          params: once(id),
          body: parseInput(C.BankReconciliationUndoRequestSchema, input),
        }),
      ),
    cardReceivables: async (query) =>
      parseData(
        C.CardReceivablesReportSchema,
        await browserApi.GET("/api/v1/finance/card-receivables", {
          params: { query: queryOf(C.CardReceivablesQuerySchema, query), header },
        }),
      ),
    missingDocuments: async (query) =>
      parseData(
        C.MissingDocumentPageSchema,
        await browserApi.GET("/api/v1/finance/missing-documents", {
          params: { query: queryOf(C.MissingDocumentQuerySchema, query), header },
        }),
      ),
  };
}
