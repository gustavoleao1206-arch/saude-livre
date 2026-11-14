// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (Etapa 4a, M05 3.5). O Codex pode IMPORTAR, não editar.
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
// T-0012: esta fachada delega à API fictícia em memória `@/mocks/commerce/sales` (o Codex implementa).
// Na integração (C-15a), o Claude troca pela API real, como no M04.
import type * as C from "@sl/contracts";
import { createSalesMock } from "@/mocks/commerce/sales";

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
  /** `GET /sale-prices/history` (cursor; do mais novo para o mais antigo). */
  priceHistory(query: C.SalePriceHistoryQuery): Promise<C.SalePriceHistoryPage>;
  /** `POST /sale-prices` → 201 (vigência a partir de agora ou depois; nunca retroativa). */
  createPrice(input: C.SalePriceCreateRequest): Promise<C.SalePriceEntry>;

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
  pay(id: string, input: C.SalePaymentCreateRequest): Promise<C.Sale>;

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
  /** `GET /dose-entitlements` (cursor). */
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

export function createSalesData(session: C.SessionContext): SalesData {
  return createSalesMock(session);
}
