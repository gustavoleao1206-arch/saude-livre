// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M03/M04 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados de pedidos de compra (M03 2.4.4, rotas da seção 4.2). Ler: `purchases.read`;
// escrever: `purchases.write`; aprovar: `purchases.approve` (MFA), nunca por quem criou, editou ou
// submeteu, e dentro da alçada do papel. Alçadas: `admin.settings.manage` de rede. Até a
// integração (C-11), delega à API fictícia em memória `@/mocks/supplies/purchases` (T-0008).
//
// - As transições seguem `PURCHASE_ORDER_TRANSITIONS` (rascunho → submetido → aprovado → enviado →
//   recebido em parte/recebido; rejeição volta a rascunho; cancelamento antes do primeiro
//   recebimento; encerramento do saldo pendente). O pedido traz `allowedActions` para o usuário
//   atual e `approvalBlockedBy` explica por que ele não pode aprovar.
// - Toda ação envia a `version` lida (`resource.version_conflict`).
// - Valores em reais como TEXTO decimal com ponto ("1234.50"); nunca `number`.
import type * as C from "@sl/contracts";
import { createPurchasesMock } from "@/mocks/supplies/purchases";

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
  return createPurchasesMock(session);
}
