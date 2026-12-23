// Referência: Etapa 4a, M05 3.5.
//
// Fachada de dados das VENDAS (M05, rotas da seção 4.1 e 4.2 de
// `.ai/architecture/M05-M06-vendas-financeiro.md`). Venda, pagamento e direito de dose são eventos
// distintos (2.4.1). Erros chegam como `ProblemError` (`sale.*`, `cash.*`, `resource.version_conflict`, …).
//
// Permissões (2.3): ler `sales.read`; vender, receber, trocar e pedir `sales.write` (o pagamento exige a
// própria sessão de caixa aberta); aprovar `sales.approve` (nunca a própria venda nem o próprio pedido);
// serviços e preços `sales.prices.manage` (rede); alçadas `admin.settings.manage` (rede).
//
// LGPD (2.4.16): a venda liga a pessoa à vacina (dado de saúde). Pessoa só por id nos filtros; nada de
// CPF nas respostas; a chave PIX da devolução vai no corpo do pedido e nunca volta inteira.
//
// Integração (C-15a): pela API real, com o cliente do navegador (cookies first-party, anti-CSRF, erros
// como `ProblemError`), `X-Unit-Id` da unidade ativa e `Idempotency-Key` nova a cada envio nas rotas
// que a exigem (criações e ações). Corpos e filtros passam pelo esquema do contrato antes da rede; ids
// fora do formato UUID viram `resource.not_found` sem chamar a API. Nos testes de componente,
// `src/test/setup.ts` troca esta fachada pela API fictícia em memória `@/mocks/commerce/*`; nos E2E com
// mocks, a mesma API fictícia responde por HTTP (`e2e/support/fake-commerce-api.ts`).
import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { creationHeaders, pathId, queryOf, unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export interface SalesData {
  // --- Serviços vendáveis (2.1.1) ---
  /** `GET /sale-services` (cursor; busca por nome). */
  services(query: C.SaleServiceListQuery): Promise<C.SaleServicePage>;
  /** `GET /sale-services/:id`. */
  service(id: string): Promise<C.SaleService>;
  /** `POST /sale-services` → 201 (`Idempotency-Key`; nome único → `finance.name_duplicate`). */
  createService(input: C.SaleServiceCreateRequest): Promise<C.SaleService>;
  /** `PATCH /sale-services/:id` com `version`. */
  updateService(id: string, input: C.SaleServiceUpdateRequest): Promise<C.SaleService>;
  /** `POST /sale-services/:id/deactivate|reactivate` com `version`. */
  deactivateService(id: string, input: C.SaleVersionRequest): Promise<C.SaleService>;
  reactivateService(id: string, input: C.SaleVersionRequest): Promise<C.SaleService>;

  // --- Preços (2.4.2, decisão 1) ---
  /** `GET /sale-prices/current?unitId=`: o preço da unidade, se houver; senão, o da rede. */
  currentPrices(query: C.SaleCurrentPriceQuery): Promise<C.SaleCurrentPriceList>;
  /** (0.89.0, ADR-0067) `GET /sales/agreements?unitId=`: os convênios que valem hoje na unidade, com os preços deles. */
  agreements(query: C.SaleAgreementQuery): Promise<C.SaleAgreementList>;
  /**
   * (0.83.0, ADR-0062) `GET /sale-prices/table?unitId=`: a tabela da tela de preços, com o vigente (a mesma regra da
   * venda), a próxima troca agendada e os nomes que a busca procura.
   */
  priceTable(query: C.SalePriceTableQuery): Promise<C.SalePriceTable>;
  /** `GET /sale-prices/history` (cursor; do mais novo para o mais antigo). */
  priceHistory(query: C.SalePriceHistoryQuery): Promise<C.SalePriceHistoryPage>;
  /** `POST /sale-prices` → 201 (vigência a partir de agora ou depois; nunca retroativa). */
  createPrice(input: C.SalePriceCreateRequest): Promise<C.SalePriceEntry>;
  /**
   * (0.23.0) `POST /sale-prices/:id/cancel` (`sales.prices.manage` de rede): cancela o preço agendado, antes da
   * vigência (`sale.price_in_effect` depois). Repetir devolve o mesmo preço; ele fica no histórico com `cancelled`.
   */
  cancelPrice(id: string): Promise<C.SalePriceEntry>;

  // --- Alçadas de desconto (decisão 2) ---
  /** `GET /settings/sale-discount-limits`. */
  discountLimits(): Promise<C.SaleDiscountLimitList>;
  /** `PUT /settings/sale-discount-limits` (substitui a tabela inteira). */
  updateDiscountLimits(input: C.SaleDiscountLimitsUpdateRequest): Promise<C.SaleDiscountLimitList>;

  // --- Venda (2.4.2 a 2.4.5) ---
  /** `GET /sales` (cursor; unidade obrigatória; pessoa só por id). */
  list(query: C.SaleListQuery): Promise<C.SalePage>;
  /** `GET /sales/:id`. */
  get(id: string): Promise<C.Sale>;
  /** `POST /sales` → 201 (rascunho; o item não traz preço: o servidor usa a tabela vigente). */
  create(input: C.SaleCreateRequest): Promise<C.Sale>;
  /** `PATCH /sales/:id` (só rascunho) com `version`. */
  update(id: string, input: C.SaleUpdateRequest): Promise<C.Sale>;
  /**
   * `POST /sales/:id/confirm` com `version`: dentro da alçada → confirmada (número, direitos de dose);
   * acima da alçada ou cortesia → aguardando aprovação; tabela mudou → `sale.price_changed`.
   */
  confirm(id: string, input: C.SaleVersionRequest): Promise<C.Sale>;
  /** `POST /sales/:id/discard`: descarta o rascunho. */
  discard(id: string, input: C.SaleVersionRequest): Promise<C.Sale>;
  /** `POST /sales/:id/cancel`: cancela venda confirmada sem pagamento nem dose consumida, com motivo. */
  cancel(id: string, input: C.SaleCancelRequest): Promise<C.Sale>;

  // --- Pagamento no balcão (2.4.6) ---
  /** `POST /sales/:id/payments` → venda atualizada (sessão de caixa aberta da pessoa, no dia). */
  /**
   * `key`: a chave da tentativa (ADR-0063). Repetir o mesmo pagamento com a mesma chave devolve o resultado gravado. Sem
   * ela, uma chave nova a cada envio.
   */
  pay(id: string, input: C.SalePaymentCreateRequest, key?: string): Promise<C.Sale>;

  // --- Troca, beneficiário e pedidos (2.4.8) ---
  /** `POST /sales/:id/exchanges`: troca sem devolução (`sale.exchange_requires_refund` se houver). */
  exchange(id: string, input: C.SaleExchangeRequest): Promise<C.Sale>;
  /** `POST /dose-entitlements/:id/beneficiary`: troca o beneficiário de uma dose pendente. */
  changeBeneficiary(entitlementId: string, input: C.EntitlementBeneficiaryRequest): Promise<C.DoseEntitlement>;
  /** `POST /sales/:id/requests`: correção de pagamento ou cancelamento com devolução. */
  createRequest(saleId: string, input: C.SaleRequestCreateRequest): Promise<C.SaleRequest>;
  /** `GET /sale-requests` (cursor; `awaitingMyApproval`). */
  requests(query: C.SaleRequestListQuery): Promise<C.SaleRequestPage>;
  /** `POST /sale-requests/:id/approve` com `saleVersion` (outra pessoa; `sale.self_approval`). */
  approveRequest(id: string, input: C.SaleRequestApproveRequest): Promise<C.SaleRequest>;
  /** `POST /sale-requests/:id/reject` com motivo. */
  rejectRequest(id: string, input: C.SaleRequestRejectRequest): Promise<C.SaleRequest>;
  /** `POST /sale-requests/:id/withdraw`: o autor retira o pedido. */
  withdrawRequest(id: string): Promise<C.SaleRequest>;

  // --- Devoluções ---
  /** `GET /sale-refunds` (cursor; situação). */
  refunds(query: C.SaleRefundListQuery): Promise<C.SaleRefundPage>;
  /** `POST /sale-refunds/:id/execute`: dinheiro sai do caixa da sessão aberta; cartão com o NSU do estorno. */
  executeRefund(id: string, input: C.SaleRefundExecuteRequest): Promise<C.SaleRefund>;
  /** `POST /sale-refunds/:id/reroute` (`sales.approve`): troca a forma de uma devolução pendente. */
  rerouteRefund(id: string, input: C.SaleRefundRerouteRequest): Promise<C.SaleRefund>;

  // --- Direitos de dose, recibos, resumo e alertas ---
  /**
   * `GET /dose-entitlements` (cursor; `sales.read` ou `applications.write`, a fila do M08). (0.37.0) Com
   * `entitlementId`, só aquela dose, se ela vale na unidade (também a vendida em outra unidade); senão, página vazia.
   */
  entitlements(query: C.DoseEntitlementListQuery): Promise<C.DoseEntitlementPage>;
  /** `POST /sales/:id/receipts/:paymentId/print`: recibo do pagamento (2ª via marcada em `copy`). */
  printPaymentReceipt(saleId: string, paymentId: string): Promise<C.SaleReceipt>;
  /** `POST /sale-refunds/:id/receipt/print`: comprovante da devolução, para a assinatura do cliente. */
  printRefundReceipt(refundId: string): Promise<C.SaleReceipt>;
  /** `GET /sales/summary` (por operador e forma: só `sales.approve`). */
  summary(query: C.SalesSummaryQuery): Promise<C.SalesSummary>;
  /** `GET /sales/alerts?unitId=`. */
  alerts(query: C.SalesAlertQuery): Promise<C.SalesAlertList>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createSalesData(session: C.SessionContext): SalesData {
  const header = unitHeaders(session);
  const byId = (id: string) => ({ path: { id: pathId(id) }, header });
  /** Rotas com `Idempotency-Key` obrigatória: uma chave nova a cada envio. */
  const once = (id: string) => ({ path: { id: pathId(id) }, header: creationHeaders(session) });
  return {
    services: async (query) =>
      parseData(
        C.SaleServicePageSchema,
        await browserApi.GET("/api/v1/sale-services", {
          params: { query: queryOf(C.SaleServiceListQuerySchema, query), header },
        }),
      ),
    service: async (id) =>
      parseData(C.SaleServiceSchema, await browserApi.GET("/api/v1/sale-services/{id}", { params: byId(id) })),
    createService: async (input) =>
      parseData(
        C.SaleServiceSchema,
        await browserApi.POST("/api/v1/sale-services", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.SaleServiceCreateRequestSchema, input),
        }),
      ),
    updateService: async (id, input) =>
      parseData(
        C.SaleServiceSchema,
        await browserApi.PATCH("/api/v1/sale-services/{id}", {
          params: byId(id),
          body: parseInput(C.SaleServiceUpdateRequestSchema, input),
        }),
      ),
    deactivateService: async (id, input) =>
      parseData(
        C.SaleServiceSchema,
        await browserApi.POST("/api/v1/sale-services/{id}/deactivate", {
          params: byId(id),
          body: parseInput(C.SaleVersionRequestSchema, input),
        }),
      ),
    reactivateService: async (id, input) =>
      parseData(
        C.SaleServiceSchema,
        await browserApi.POST("/api/v1/sale-services/{id}/reactivate", {
          params: byId(id),
          body: parseInput(C.SaleVersionRequestSchema, input),
        }),
      ),

    currentPrices: async (query) =>
      parseData(
        C.SaleCurrentPriceListSchema,
        await browserApi.GET("/api/v1/sale-prices/current", {
          params: { query: queryOf(C.SaleCurrentPriceQuerySchema, query), header },
        }),
      ),
    agreements: async (query) =>
      parseData(
        C.SaleAgreementListSchema,
        await browserApi.GET("/api/v1/sales/agreements", {
          params: { query: queryOf(C.SaleAgreementQuerySchema, query), header },
        }),
      ),
    priceTable: async (query) =>
      parseData(
        C.SalePriceTableSchema,
        await browserApi.GET("/api/v1/sale-prices/table", {
          params: { query: queryOf(C.SalePriceTableQuerySchema, query), header },
        }),
      ),
    priceHistory: async (query) =>
      parseData(
        C.SalePriceHistoryPageSchema,
        await browserApi.GET("/api/v1/sale-prices/history", {
          params: { query: queryOf(C.SalePriceHistoryQuerySchema, query), header },
        }),
      ),
    createPrice: async (input) =>
      parseData(
        C.SalePriceEntrySchema,
        await browserApi.POST("/api/v1/sale-prices", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.SalePriceCreateRequestSchema, input),
        }),
      ),
    cancelPrice: async (id) =>
      parseData(C.SalePriceEntrySchema, await browserApi.POST("/api/v1/sale-prices/{id}/cancel", { params: byId(id) })),

    discountLimits: async () =>
      parseData(
        C.SaleDiscountLimitListSchema,
        await browserApi.GET("/api/v1/settings/sale-discount-limits", { params: { header } }),
      ),
    updateDiscountLimits: async (input) =>
      parseData(
        C.SaleDiscountLimitListSchema,
        await browserApi.PUT("/api/v1/settings/sale-discount-limits", {
          params: { header },
          body: parseInput(C.SaleDiscountLimitsUpdateRequestSchema, input),
        }),
      ),

    list: async (query) =>
      parseData(
        C.SalePageSchema,
        await browserApi.GET("/api/v1/sales", { params: { query: queryOf(C.SaleListQuerySchema, query), header } }),
      ),
    get: async (id) => parseData(C.SaleSchema, await browserApi.GET("/api/v1/sales/{id}", { params: byId(id) })),
    create: async (input) =>
      parseData(
        C.SaleSchema,
        await browserApi.POST("/api/v1/sales", {
          params: { header: creationHeaders(session) },
          body: parseInput(C.SaleCreateRequestSchema, input),
        }),
      ),
    update: async (id, input) =>
      parseData(
        C.SaleSchema,
        await browserApi.PATCH("/api/v1/sales/{id}", {
          params: byId(id),
          body: parseInput(C.SaleUpdateRequestSchema, input),
        }),
      ),
    confirm: async (id, input) =>
      parseData(
        C.SaleSchema,
        await browserApi.POST("/api/v1/sales/{id}/confirm", {
          params: once(id),
          body: parseInput(C.SaleVersionRequestSchema, input),
        }),
      ),
    discard: async (id, input) =>
      parseData(
        C.SaleSchema,
        await browserApi.POST("/api/v1/sales/{id}/discard", {
          params: once(id),
          body: parseInput(C.SaleVersionRequestSchema, input),
        }),
      ),
    cancel: async (id, input) =>
      parseData(
        C.SaleSchema,
        await browserApi.POST("/api/v1/sales/{id}/cancel", {
          params: once(id),
          body: parseInput(C.SaleCancelRequestSchema, input),
        }),
      ),

    pay: async (id, input, key) =>
      parseData(
        C.SaleSchema,
        await browserApi.POST("/api/v1/sales/{id}/payments", {
          params: key ? { path: { id: pathId(id) }, header: { ...header, "Idempotency-Key": key } } : once(id),
          body: parseInput(C.SalePaymentCreateRequestSchema, input),
        }),
      ),

    exchange: async (id, input) =>
      parseData(
        C.SaleSchema,
        await browserApi.POST("/api/v1/sales/{id}/exchanges", {
          params: once(id),
          body: parseInput(C.SaleExchangeRequestSchema, input),
        }),
      ),
    changeBeneficiary: async (entitlementId, input) =>
      parseData(
        C.DoseEntitlementSchema,
        await browserApi.POST("/api/v1/dose-entitlements/{id}/beneficiary", {
          params: once(entitlementId),
          body: parseInput(C.EntitlementBeneficiaryRequestSchema, input),
        }),
      ),
    createRequest: async (saleId, input) =>
      parseData(
        C.SaleRequestSchema,
        await browserApi.POST("/api/v1/sales/{id}/requests", {
          params: once(saleId),
          body: parseInput(C.SaleRequestCreateRequestSchema, input),
        }),
      ),
    requests: async (query) =>
      parseData(
        C.SaleRequestPageSchema,
        await browserApi.GET("/api/v1/sale-requests", {
          params: { query: queryOf(C.SaleRequestListQuerySchema, query), header },
        }),
      ),
    approveRequest: async (id, input) =>
      parseData(
        C.SaleRequestSchema,
        await browserApi.POST("/api/v1/sale-requests/{id}/approve", {
          params: once(id),
          body: parseInput(C.SaleRequestApproveRequestSchema, input),
        }),
      ),
    rejectRequest: async (id, input) =>
      parseData(
        C.SaleRequestSchema,
        await browserApi.POST("/api/v1/sale-requests/{id}/reject", {
          params: once(id),
          body: parseInput(C.SaleRequestRejectRequestSchema, input),
        }),
      ),
    withdrawRequest: async (id) =>
      parseData(
        C.SaleRequestSchema,
        await browserApi.POST("/api/v1/sale-requests/{id}/withdraw", { params: once(id) }),
      ),

    refunds: async (query) =>
      parseData(
        C.SaleRefundPageSchema,
        await browserApi.GET("/api/v1/sale-refunds", {
          params: { query: queryOf(C.SaleRefundListQuerySchema, query), header },
        }),
      ),
    executeRefund: async (id, input) =>
      parseData(
        C.SaleRefundSchema,
        await browserApi.POST("/api/v1/sale-refunds/{id}/execute", {
          params: once(id),
          body: parseInput(C.SaleRefundExecuteRequestSchema, input),
        }),
      ),
    rerouteRefund: async (id, input) =>
      parseData(
        C.SaleRefundSchema,
        await browserApi.POST("/api/v1/sale-refunds/{id}/reroute", {
          params: once(id),
          body: parseInput(C.SaleRefundRerouteRequestSchema, input),
        }),
      ),

    entitlements: async (query) =>
      parseData(
        C.DoseEntitlementPageSchema,
        await browserApi.GET("/api/v1/dose-entitlements", {
          params: { query: queryOf(C.DoseEntitlementListQuerySchema, query), header },
        }),
      ),
    printPaymentReceipt: async (saleId, paymentId) =>
      parseData(
        C.SaleReceiptSchema,
        await browserApi.POST("/api/v1/sales/{id}/receipts/{paymentId}/print", {
          params: { path: { id: pathId(saleId), paymentId: pathId(paymentId) }, header },
        }),
      ),
    printRefundReceipt: async (refundId) =>
      parseData(
        C.SaleReceiptSchema,
        await browserApi.POST("/api/v1/sale-refunds/{id}/receipt/print", { params: byId(refundId) }),
      ),
    summary: async (query) =>
      parseData(
        C.SalesSummarySchema,
        await browserApi.GET("/api/v1/sales/summary", {
          params: { query: queryOf(C.SalesSummaryQuerySchema, query), header },
        }),
      ),
    alerts: async (query) =>
      parseData(
        C.SalesAlertListSchema,
        await browserApi.GET("/api/v1/sales/alerts", {
          params: { query: queryOf(C.SalesAlertQuerySchema, query), header },
        }),
      ),
  };
}
