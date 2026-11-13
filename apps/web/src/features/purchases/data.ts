// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M03/M04 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados de pedidos de compra (M03 2.4.4, rotas da seção 4.2). Ler: `purchases.read`;
// escrever: `purchases.write`; aprovar: `purchases.approve` (MFA), nunca por quem criou, editou ou
// submeteu, e dentro da alçada do papel. Alçadas: `admin.settings.manage` de rede.
//
// - As transições seguem `PURCHASE_ORDER_TRANSITIONS` (rascunho → submetido → aprovado → enviado →
//   recebido em parte/recebido; rejeição volta a rascunho; cancelamento antes do primeiro
//   recebimento; encerramento do saldo pendente). O pedido traz `allowedActions` para o usuário
//   atual e `approvalBlockedBy` explica por que ele não pode aprovar.
// - Toda ação envia a `version` lida (`resource.version_conflict`).
// - Valores em reais como TEXTO decimal com ponto ("1234.50"); nunca `number`.
//
// Integração (C-11): pela API real, com o cliente do navegador (cookies first-party, anti-CSRF,
// erros como `ProblemError`), `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova em cada
// criação. Corpos e filtros passam pelo esquema do contrato antes da rede; ids fora do formato
// UUID viram `resource.not_found` sem chamar a API. Nos testes de componente, `src/test/setup.ts`
// troca esta fachada pela API fictícia em memória `@/mocks/supplies/*`; nos E2E com mocks, a mesma
// API fictícia responde por HTTP (`e2e/support/fake-supplies-api.ts`).
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface PurchasesData {
  /** `GET /purchase-orders` (cursor; situação, fornecedor, unidade, período, `awaitingMyApproval`). */
  list(query: C.PurchaseOrderListQuery): Promise<C.PurchaseOrderPage>;
  /** `GET /purchase-orders/:id`. */
  get(id: string): Promise<C.PurchaseOrder>;
  /** `POST /purchase-orders` → 201 rascunho (`supplier.inactive`, `supplier.license_expired`, `catalog.product_inactive`). */
  create(input: C.PurchaseOrderCreateRequest): Promise<C.PurchaseOrder>;
  /** `PATCH /purchase-orders/:id` (só no rascunho; `items` substitui a lista inteira). */
  update(id: string, input: C.PurchaseOrderUpdateRequest): Promise<C.PurchaseOrder>;
  /** `POST /purchase-orders/:id/submit`. */
  submit(id: string, input: C.PurchaseOrderTransitionRequest): Promise<C.PurchaseOrder>;
  /** `POST /purchase-orders/:id/approve` (`purchase.self_approval`, `purchase.over_limit`, `purchase.no_limit_configured`). */
  approve(id: string, input: C.PurchaseOrderTransitionRequest): Promise<C.PurchaseOrder>;
  /** `POST /purchase-orders/:id/reject` (motivo; volta a rascunho). */
  reject(id: string, input: C.PurchaseOrderReasonRequest): Promise<C.PurchaseOrder>;
  /** `POST /purchase-orders/:id/send`. */
  send(id: string, input: C.PurchaseOrderTransitionRequest): Promise<C.PurchaseOrder>;
  /** `POST /purchase-orders/:id/cancel` (motivo; antes do primeiro recebimento). */
  cancel(id: string, input: C.PurchaseOrderReasonRequest): Promise<C.PurchaseOrder>;
  /** `POST /purchase-orders/:id/close` (motivo; termina o saldo pendente de um pedido recebido em parte). */
  close(id: string, input: C.PurchaseOrderReasonRequest): Promise<C.PurchaseOrder>;

  // --- Alçadas (decisão 4) ---
  /** `GET /settings/purchase-approval-limits`: papéis com `purchases.approve` e a alçada de cada um. */
  approvalLimits(): Promise<C.PurchaseApprovalLimitList>;
  /** `PUT /settings/purchase-approval-limits`: substitui a tabela (papel fora da lista fica sem alçada). */
  updateApprovalLimits(input: C.PurchaseApprovalLimitsUpdateRequest): Promise<C.PurchaseApprovalLimitList>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createPurchasesData(session: C.SessionContext): PurchasesData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  return {
    list: async (query) =>
      parseData(
        C.PurchaseOrderPageSchema,
        await browserApi.GET("/api/v1/purchase-orders", {
          params: { query: queryOf(C.PurchaseOrderListQuerySchema, query), header },
        }),
      ),
    get: async (id) =>
      parseData(C.PurchaseOrderSchema, await browserApi.GET("/api/v1/purchase-orders/{id}", { params: byId(id) })),
    create: async (input) =>
      parseData(
        C.PurchaseOrderSchema,
        await browserApi.POST("/api/v1/purchase-orders", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.PurchaseOrderCreateRequestSchema, input),
        }),
      ),
    update: async (id, input) =>
      parseData(
        C.PurchaseOrderSchema,
        await browserApi.PATCH("/api/v1/purchase-orders/{id}", {
          params: byId(id),
          body: parseInput(C.PurchaseOrderUpdateRequestSchema, input),
        }),
      ),
    submit: async (id, input) =>
      parseData(
        C.PurchaseOrderSchema,
        await browserApi.POST("/api/v1/purchase-orders/{id}/submit", {
          params: byId(id),
          body: parseInput(C.PurchaseOrderTransitionRequestSchema, input),
        }),
      ),
    approve: async (id, input) =>
      parseData(
        C.PurchaseOrderSchema,
        await browserApi.POST("/api/v1/purchase-orders/{id}/approve", {
          params: byId(id),
          body: parseInput(C.PurchaseOrderTransitionRequestSchema, input),
        }),
      ),
    reject: async (id, input) =>
      parseData(
        C.PurchaseOrderSchema,
        await browserApi.POST("/api/v1/purchase-orders/{id}/reject", {
          params: byId(id),
          body: parseInput(C.PurchaseOrderReasonRequestSchema, input),
        }),
      ),
    send: async (id, input) =>
      parseData(
        C.PurchaseOrderSchema,
        await browserApi.POST("/api/v1/purchase-orders/{id}/send", {
          params: byId(id),
          body: parseInput(C.PurchaseOrderTransitionRequestSchema, input),
        }),
      ),
    cancel: async (id, input) =>
      parseData(
        C.PurchaseOrderSchema,
        await browserApi.POST("/api/v1/purchase-orders/{id}/cancel", {
          params: byId(id),
          body: parseInput(C.PurchaseOrderReasonRequestSchema, input),
        }),
      ),
    close: async (id, input) =>
      parseData(
        C.PurchaseOrderSchema,
        await browserApi.POST("/api/v1/purchase-orders/{id}/close", {
          params: byId(id),
          body: parseInput(C.PurchaseOrderReasonRequestSchema, input),
        }),
      ),

    approvalLimits: async () =>
      parseData(
        C.PurchaseApprovalLimitListSchema,
        await browserApi.GET("/api/v1/settings/purchase-approval-limits", { params: { header } }),
      ),
    updateApprovalLimits: async (input) =>
      parseData(
        C.PurchaseApprovalLimitListSchema,
        await browserApi.PUT("/api/v1/settings/purchase-approval-limits", {
          params: { header },
          body: parseInput(C.PurchaseApprovalLimitsUpdateRequestSchema, input),
        }),
      ),
  };
}
