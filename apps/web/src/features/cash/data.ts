// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (Etapa 4a, M05 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados do CAIXA da unidade (2.4.7 e rotas da seção 4.3 de
// `.ai/architecture/M05-M06-vendas-financeiro.md`). Erros chegam como `ProblemError` (`cash.*`, …).
//
// Permissões (2.3): operar a própria sessão `sales.cash.operate`; conferir, recontar, fechar à força e
// confirmar a sangria no cofre `sales.approve` (outra pessoa, nunca quem operou a sessão).
//
// CONTAGEM CEGA (S1): o operador nunca vê o esperado da sessão aberta — nem pelo saldo do caixa, nem
// pelo relatório, nem pelo resumo de vendas por forma. `current()` devolve `CashSessionMine`, sem esses
// campos; `sessions()`, `session()` e `report()` são só para quem confere.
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

export interface CashData {
  /**
   * `GET /cash/options?unitId=` (`sales.write` ou `sales.cash.operate`): o que o balcão precisa sem ler o
   * financeiro — caixas da unidade (sem saldo), maquininhas, categorias de despesa e o limite da despesa.
   */
  options(query: C.CashOptionsQuery): Promise<C.CashOptions>;
  /** `GET /cash/sessions/current?unitId=`: a minha sessão não fechada, sem o esperado. */
  current(query: C.CashSessionCurrentQuery): Promise<C.CashSessionCurrent>;
  /** `POST /cash/sessions`: abre com o valor contado; diferente do saldo → revisão da abertura. */
  open(input: C.CashSessionOpenRequest): Promise<C.CashSessionMine>;
  /** `POST /cash/sessions/:id/withdrawals`: sangria para o cofre (fica a receber até outra pessoa confirmar). */
  withdraw(sessionId: string, input: C.CashTransferCreateRequest): Promise<C.CashSessionMine>;
  /** `POST /cash/sessions/:id/supplies`: suprimento do cofre. */
  supply(sessionId: string, input: C.CashTransferCreateRequest): Promise<C.CashSessionMine>;
  /** `POST /cash/sessions/:id/expenses`: despesa paga pelo caixa (até o limite da unidade). */
  expense(sessionId: string, input: C.CashExpenseCreateRequest): Promise<C.CashSessionMine>;
  /** `POST /cash/sessions/:id/submit`: fechamento cego (fecha sozinho dentro da tolerância). */
  submit(sessionId: string, input: C.CashSessionSubmitRequest): Promise<C.CashSessionMine>;
  /**
   * (0.16.0, decisão 36) `POST /cash/sessions/:id/incomes`: receita extra em dinheiro (até o limite da unidade;
   * categoria de receita que não é de venda). A sessão com receita extra vai para a conferência.
   */
  income(sessionId: string, input: C.CashIncomeCreateRequest): Promise<C.CashSessionMine>;
  /**
   * (0.16.0, decisão 35) `POST /cash/sessions/:id/reversal-requests`: pede o estorno da despesa, da receita extra
   * ou da sangria ainda a receber; outra pessoa decide. O fechamento espera a decisão (`cash.reversal_pending`).
   */
  requestReversal(sessionId: string, input: C.CashReversalRequestCreate): Promise<C.CashSessionMine>;
  /** (0.16.0) `POST /cash/reversal-requests/:id/withdraw`: o operador retira o próprio pedido pendente. */
  withdrawReversal(id: string): Promise<C.CashSessionMine>;
  /** (0.16.0) `POST /cash/transfers/:id/cancel`: o operador retira o pedido de suprimento ainda não entregue. */
  cancelSupply(transferId: string): Promise<C.CashSessionMine>;

  // --- Quem confere (`sales.approve`) ---
  /** `GET /cash/sessions` (cursor). */
  sessions(query: C.CashSessionListQuery): Promise<C.CashSessionPage>;
  /** `GET /cash/sessions/:id`. */
  session(id: string): Promise<C.CashSession>;
  /** `GET /cash/sessions/:id/report`: totais por forma, sangrias, suprimentos, despesas e diferença. */
  report(id: string): Promise<C.CashSessionReport>;
  /** `POST /cash/sessions/:id/opening-review`: reconta a abertura com diferença e abre a sessão. */
  reviewOpening(id: string, input: C.CashOpeningReviewRequest): Promise<C.CashSession>;
  /** `POST /cash/sessions/:id/confirm`: confere o fechamento submetido (justificativa). */
  confirm(id: string, input: C.CashSessionDecisionRequest): Promise<C.CashSession>;
  /** `POST /cash/sessions/:id/recount`: devolve ao operador só para contar de novo. */
  recount(id: string, input: C.CashSessionDecisionRequest): Promise<C.CashSession>;
  /** `POST /cash/sessions/:id/force-close`: fecha a sessão de quem saiu sem fechar, contando o caixa. */
  forceClose(id: string, input: C.CashSessionForceCloseRequest): Promise<C.CashSession>;
  /** `GET /cash/transfers` (cursor): sangrias a receber no cofre. */
  transfers(query: C.CashTransferListQuery): Promise<C.CashTransferPage>;
  /** `POST /cash/transfers/:id/receive`: confirma o valor que chegou no cofre (outra pessoa). */
  receiveTransfer(id: string, input: C.CashTransferReceiveRequest): Promise<C.CashTransfer>;
  /** (0.16.0) `GET /cash/reversal-requests` (cursor): pedidos de estorno da unidade, menos os próprios. */
  reversals(query: C.CashReversalListQuery): Promise<C.CashReversalRequestPage>;
  /** (0.16.0) `GET /cash/reversal-requests/:id`: para quem confere ou para quem pediu. */
  reversal(id: string): Promise<C.CashReversalRequest>;
  /** (0.16.0) `POST /cash/reversal-requests/:id/approve`: outra pessoa aprova; o estorno é lançado. */
  approveReversal(id: string, input: C.CashReversalDecisionRequest): Promise<C.CashReversalRequest>;
  /** (0.16.0) `POST /cash/reversal-requests/:id/reject`: outra pessoa recusa, com motivo. */
  rejectReversal(id: string, input: C.CashReversalDecisionRequest): Promise<C.CashReversalRequest>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createCashData(session: C.SessionContext): CashData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  /** Rotas com `Idempotency-Key` obrigatória: uma chave nova a cada envio. */
  const once = (id: string) => ({ path: { id: pathId(id) }, header: creationHeaders(session) });
  return {
    options: async (query) =>
      parseData(
        C.CashOptionsSchema,
        await browserApi.GET("/api/v1/cash/options", {
          params: { query: queryOf(C.CashOptionsQuerySchema, query), header },
        }),
      ),
    current: async (query) =>
      parseData(
        C.CashSessionCurrentSchema,
        await browserApi.GET("/api/v1/cash/sessions/current", {
          params: { query: queryOf(C.CashSessionCurrentQuerySchema, query), header },
        }),
      ),
    open: async (input) =>
      parseData(
        C.CashSessionMineSchema,
        await browserApi.POST("/api/v1/cash/sessions", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.CashSessionOpenRequestSchema, input),
        }),
      ),
    withdraw: async (sessionId, input) =>
      parseData(
        C.CashSessionMineSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/withdrawals", {
          params: once(sessionId),
          body: parseInput(C.CashTransferCreateRequestSchema, input),
        }),
      ),
    supply: async (sessionId, input) =>
      parseData(
        C.CashSessionMineSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/supplies", {
          params: once(sessionId),
          body: parseInput(C.CashTransferCreateRequestSchema, input),
        }),
      ),
    expense: async (sessionId, input) =>
      parseData(
        C.CashSessionMineSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/expenses", {
          params: once(sessionId),
          body: parseInput(C.CashExpenseCreateRequestSchema, input),
        }),
      ),
    submit: async (sessionId, input) =>
      parseData(
        C.CashSessionMineSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/submit", {
          params: once(sessionId),
          body: parseInput(C.CashSessionSubmitRequestSchema, input),
        }),
      ),
    income: async (sessionId, input) =>
      parseData(
        C.CashSessionMineSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/incomes", {
          params: once(sessionId),
          body: parseInput(C.CashIncomeCreateRequestSchema, input),
        }),
      ),
    requestReversal: async (sessionId, input) =>
      parseData(
        C.CashSessionMineSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/reversal-requests", {
          params: once(sessionId),
          body: parseInput(C.CashReversalRequestCreateSchema, input),
        }),
      ),
    withdrawReversal: async (id) =>
      parseData(
        C.CashSessionMineSchema,
        await browserApi.POST("/api/v1/cash/reversal-requests/{id}/withdraw", { params: once(id) }),
      ),
    cancelSupply: async (transferId) =>
      parseData(
        C.CashSessionMineSchema,
        await browserApi.POST("/api/v1/cash/transfers/{id}/cancel", { params: once(transferId) }),
      ),

    sessions: async (query) =>
      parseData(
        C.CashSessionPageSchema,
        await browserApi.GET("/api/v1/cash/sessions", {
          params: { query: queryOf(C.CashSessionListQuerySchema, query), header },
        }),
      ),
    session: async (id) =>
      parseData(C.CashSessionSchema, await browserApi.GET("/api/v1/cash/sessions/{id}", { params: byId(id) })),
    report: async (id) =>
      parseData(
        C.CashSessionReportSchema,
        await browserApi.GET("/api/v1/cash/sessions/{id}/report", { params: byId(id) }),
      ),
    reviewOpening: async (id, input) =>
      parseData(
        C.CashSessionSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/opening-review", {
          params: once(id),
          body: parseInput(C.CashOpeningReviewRequestSchema, input),
        }),
      ),
    confirm: async (id, input) =>
      parseData(
        C.CashSessionSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/confirm", {
          params: once(id),
          body: parseInput(C.CashSessionDecisionRequestSchema, input),
        }),
      ),
    recount: async (id, input) =>
      parseData(
        C.CashSessionSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/recount", {
          params: once(id),
          body: parseInput(C.CashSessionDecisionRequestSchema, input),
        }),
      ),
    forceClose: async (id, input) =>
      parseData(
        C.CashSessionSchema,
        await browserApi.POST("/api/v1/cash/sessions/{id}/force-close", {
          params: once(id),
          body: parseInput(C.CashSessionForceCloseRequestSchema, input),
        }),
      ),
    transfers: async (query) =>
      parseData(
        C.CashTransferPageSchema,
        await browserApi.GET("/api/v1/cash/transfers", {
          params: { query: queryOf(C.CashTransferListQuerySchema, query), header },
        }),
      ),
    receiveTransfer: async (id, input) =>
      parseData(
        C.CashTransferSchema,
        await browserApi.POST("/api/v1/cash/transfers/{id}/receive", {
          params: once(id),
          body: parseInput(C.CashTransferReceiveRequestSchema, input),
        }),
      ),
    reversals: async (query) =>
      parseData(
        C.CashReversalRequestPageSchema,
        await browserApi.GET("/api/v1/cash/reversal-requests", {
          params: { query: queryOf(C.CashReversalListQuerySchema, query), header },
        }),
      ),
    reversal: async (id) =>
      parseData(
        C.CashReversalRequestSchema,
        await browserApi.GET("/api/v1/cash/reversal-requests/{id}", { params: byId(id) }),
      ),
    approveReversal: async (id, input) =>
      parseData(
        C.CashReversalRequestSchema,
        await browserApi.POST("/api/v1/cash/reversal-requests/{id}/approve", {
          params: once(id),
          body: parseInput(C.CashReversalDecisionRequestSchema, input),
        }),
      ),
    rejectReversal: async (id, input) =>
      parseData(
        C.CashReversalRequestSchema,
        await browserApi.POST("/api/v1/cash/reversal-requests/{id}/reject", {
          params: once(id),
          body: parseInput(C.CashReversalDecisionRequestSchema, input),
        }),
      ),
  };
}
