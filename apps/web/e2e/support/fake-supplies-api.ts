// Rotas de SUPRIMENTOS E ESTOQUE da API fictícia dos E2E com mocks (somente testes; ver fake-api.ts):
// catálogo, fornecedores, compras e alçadas, estoque e cadeia de frio (M03/M04 4.1–4.3). Mesmas
// rotas, métodos e status da API real. As regras e a massa vêm da API fictícia em memória
// `src/mocks/supplies/*`, a mesma dos testes de componente.
//
// Massa por MUNDO, não por sessão: o fluxo do estoque troca de perfil no meio do teste (o Aplicador
// registra a perda e o Gerente aprova). `useProfile` põe no token um identificador do contexto do
// navegador (env.ts), e os perfis do mesmo contexto veem a mesma loja. Testes em paralelo não se
// misturam.
//
// Como a API real:
// - `X-Unit-Id` precisa ser uma unidade da sessão (`access.unit_not_allowed`) e vira a unidade da
//   requisição;
// - `Idempotency-Key` é obrigatório nas criações (`validation_failed`); a repetição não é simulada;
// - (ADR-0045 etapa 4) o download do arquivo sanitário pede o cabeçalho CSRF também na leitura e volta como anexo
//   (`Content-Disposition: attachment`, `nosniff`, `no-store`); (etapa 5) os CSV dos relatórios programados e do
//   histórico também.
import { randomUUID } from "node:crypto";
import { CSRF_HEADER_VALUE, type SessionContext } from "@sl/contracts";
import type { CatalogData } from "../../src/features/catalog/data";
import type { CatalogWorkspaceData } from "../../src/features/catalog/workspace/data";
import type { PurchasesData } from "../../src/features/purchases/data";
import type { PurchaseQuotesData } from "../../src/features/purchases/quotes-data";
import type { ColdChainData } from "../../src/features/stock/cold-chain-data";
import type { StockData } from "../../src/features/stock/data";
import type { StockTransfersData } from "../../src/features/stock/transfers-data";
import type { SuppliersData } from "../../src/features/suppliers/data";
import { ProblemError, problemFromCode } from "../../src/lib/api/problem";
import { createCatalogMock } from "../../src/mocks/supplies/catalog";
import { seedCatalogDemo } from "../../src/mocks/supplies/catalog-demo";
import { createCatalogWorkspaceMock } from "../../src/mocks/supplies/catalog-workspace";
import { createColdChainMock } from "../../src/mocks/supplies/cold-chain";
import { createNfeDocumentsMock } from "../../src/mocks/fiscal/nfe";
import type { NfeDocumentsData } from "../../src/features/fiscal/data";
import { createPurchaseQuotesMock } from "../../src/mocks/supplies/purchase-quotes";
import { createPurchasesMock } from "../../src/mocks/supplies/purchases";
import { createStockMock } from "../../src/mocks/supplies/stock";
import { createStockTransfersMock } from "../../src/mocks/supplies/stock-transfers";
import { suppliesMockControls } from "../../src/mocks/supplies/store";
import { createSuppliersMock } from "../../src/mocks/supplies/suppliers";

interface Apis {
  catalog: CatalogData;
  /** (ADR-0060) O catálogo novo: lista, indicadores, ficha, comparação e informação clínica. */
  workspace: CatalogWorkspaceData;
  /** (ADR-0060) Só destes testes: a massa sintética maior do catálogo. */
  catalogDemo: () => Record<string, string>;
  suppliers: SuppliersData;
  purchases: PurchasesData;
  quotes: PurchaseQuotesData;
  stock: StockData;
  cold: ColdChainData;
  nfe: NfeDocumentsData;
  transfers: Pick<StockTransfersData, "units" | "list" | "get" | "dispatchDirect" | "receive" | "resolve" | "cancel">;
  /**
   * (0.57.0) Só destes testes: outra pessoa sintética, com as mesmas permissões, para aprovar o que o perfil pediu
   * numa unidade em que só o administrador tem o ajuste (POST /api/v1/e2e/stock-requests/:id/approve-as-other).
   */
  stockAsOther: StockData;
}
type Query = Record<string, string>;
/** O corpo cru das rotas que recebem o próprio arquivo (`RAW_BODY_PATHS` em fake-api.ts). */
export interface RawBody {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly type: string;
}
type Handler = (api: Apis, ids: string[], query: Query, body: never, idempotencyKey?: string) => Promise<unknown>;
/** O arquivo que a rota devolve como binário (o download do arquivo sanitário). */
interface FileResult {
  readonly blob: Blob;
  readonly fileName: string;
}
/** A resposta binária: o servidor fictício escreve os bytes com o tipo e os cabeçalhos dados. */
export interface BinaryResult {
  readonly status: number;
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly headers: Record<string, string>;
}

const ID = "([0-9a-fA-F-]{36})";
/** (0.57.0) A segunda pessoa sintética que aprova nos E2E (`stockAsOther`). */
const OTHER_PERSON_ID = "10000000-0000-4000-8000-000000000998";
const route = (
  method: string,
  path: string,
  status: number,
  handler: Handler,
  idempotent = false,
  options: { binary?: boolean } = {},
) =>
  ({
    method,
    pattern: new RegExp(`^/api/v1/${path.replaceAll(":id", ID)}$`),
    status,
    handler,
    idempotent,
    binary: options.binary ?? false,
  }) as const;

/** O `Content-Disposition` da API real (`attachmentDisposition`): o nome ASCII e o nome completo em UTF-8. */
function attachmentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\w. -]/g, "_").slice(0, 120) || "arquivo";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

const ROUTES = [
  // --- catálogo (4.1)
  route("GET", "vaccines", 200, (a, _i, q) => a.catalog.listVaccines(q)),
  route("POST", "vaccines", 201, (a, _i, _q, b) => a.catalog.createVaccine(b), true),
  route("GET", "vaccines/:id", 200, (a, [id]) => a.catalog.getVaccine(id!)),
  route("PATCH", "vaccines/:id", 200, (a, [id], _q, b) => a.catalog.updateVaccine(id!, b)),
  route("POST", "vaccines/:id/deactivate", 200, (a, [id], _q, b) => a.catalog.deactivateVaccine(id!, b)),
  route("POST", "vaccines/:id/reactivate", 200, (a, [id], _q, b) => a.catalog.reactivateVaccine(id!, b)),
  route("GET", "vaccine-products", 200, (a, _i, q) => a.catalog.listProducts(q)),
  route("POST", "vaccine-products", 201, (a, _i, _q, b) => a.catalog.createProduct(b), true),
  route("GET", "vaccine-products/:id", 200, (a, [id]) => a.catalog.getProduct(id!)),
  route("GET", "vaccine-products/:id/note-hint", 200, (a, [id]) => a.catalog.productNoteHint(id!)),
  route("PATCH", "vaccine-products/:id", 200, (a, [id], _q, b) => a.catalog.updateProduct(id!, b)),
  route("POST", "vaccine-products/:id/deactivate", 200, (a, [id], _q, b) => a.catalog.deactivateProduct(id!, b)),
  route("POST", "vaccine-products/:id/reactivate", 200, (a, [id], _q, b) => a.catalog.reactivateProduct(id!, b)),
  // ADR-0054 §11 (0.70.0): os insumos da rede.
  // --- catálogo novo (ADR-0060)
  route("POST", "e2e/catalog-demo", 200, async (a) => a.catalogDemo()),
  route("GET", "catalog/vaccines", 200, (a, _i, q) => a.workspace.vaccines(q as never)),
  route("GET", "catalog/products", 200, (a, _i, q) => a.workspace.products(q as never)),
  route("GET", "catalog/indicators", 200, (a, _i, q) => a.workspace.indicators(q as never)),
  route("GET", "catalog/compare", 200, (a, _i, q) => a.workspace.compare(q as never)),
  route("GET", "catalog/similar", 200, (a, _i, q) => a.workspace.similar(q as never)),
  route("GET", "catalog/vaccines/:id", 200, (a, [id], q) => a.workspace.detail(id!, q as never)),
  route("GET", "catalog/vaccines/:id/stock", 200, (a, [id], q) => a.workspace.stock(id!, q as never)),
  route("GET", "catalog/vaccines/:id/commercial", 200, (a, [id], q) => a.workspace.commercial(id!, q as never)),
  route("GET", "catalog/vaccines/:id/integrations", 200, (a, [id], q) => a.workspace.integrations(id!, q as never)),
  route("GET", "catalog/vaccines/:id/clinical", 200, (a, [id], q) => a.workspace.clinical(id!, q as never)),
  route("GET", "catalog/vaccines/:id/history", 200, (a, [id], q) => a.workspace.history(id!, q as never)),
  route("PUT", "catalog/vaccines/:id/aliases", 200, (a, [id], _q, b) => a.workspace.updateAliases(id!, b)),
  route("PUT", "catalog/products/:id/image", 200, (a, [id], q, b: RawBody) =>
    a.workspace.uploadImage(id!, new Blob([b.bytes], { type: b.type }), q as never),
  ),
  route("DELETE", "catalog/products/:id/image", 204, (a, [id], q) => a.workspace.removeImage(id!, q as never)),
  route("PUT", "catalog/products/:id/leaflet", 200, (a, [id], _q, b) => a.workspace.saveLeaflet(id!, b)),
  route("DELETE", "catalog/products/:id/leaflet", 204, (a, [id], q) => a.workspace.removeLeaflet(id!, q as never)),
  route("POST", "catalog/vaccines/:id/clinical-sheets", 201, (a, [id], _q, b) => a.workspace.createSheet(id!, b), true),
  route("PATCH", "catalog/clinical-sheets/:id", 200, (a, [id], _q, b) => a.workspace.updateSheet(id!, b)),
  route("POST", "catalog/clinical-sheets/:id/submit", 200, (a, [id], _q, b) => a.workspace.submitSheet(id!, b)),
  route("POST", "catalog/clinical-sheets/:id/return", 200, (a, [id], _q, b) => a.workspace.returnSheet(id!, b)),
  route("POST", "catalog/clinical-sheets/:id/publish", 200, (a, [id], _q, b) => a.workspace.publishSheet(id!, b)),
  route("POST", "catalog/clinical-sheets/:id/discard", 200, (a, [id], _q, b) => a.workspace.discardSheet(id!, b)),
  // --- insumos
  route("GET", "consumables", 200, (a, _i, q) => a.catalog.listConsumables(q)),
  route("POST", "consumables", 201, (a, _i, _q, b) => a.catalog.createConsumable(b), true),
  route("GET", "consumables/:id", 200, (a, [id]) => a.catalog.getConsumable(id!)),
  route("GET", "consumables/:id/note-hint", 200, (a, [id]) => a.catalog.consumableNoteHint(id!)),
  route("PATCH", "consumables/:id", 200, (a, [id], _q, b) => a.catalog.updateConsumable(id!, b)),
  route("POST", "consumables/:id/deactivate", 200, (a, [id], _q, b) => a.catalog.deactivateConsumable(id!, b)),
  route("POST", "consumables/:id/reactivate", 200, (a, [id], _q, b) => a.catalog.reactivateConsumable(id!, b)),
  // --- fornecedores (4.1)
  route("GET", "suppliers", 200, (a, _i, q) => a.suppliers.list(q)),
  route("POST", "suppliers", 201, (a, _i, _q, b) => a.suppliers.create(b), true),
  route("POST", "suppliers/cnpj-lookup", 200, (a, _i, _q, b) => a.suppliers.lookupCnpj((b as { cnpj: string }).cnpj)),
  route("GET", "suppliers/:id", 200, (a, [id]) => a.suppliers.get(id!)),
  route("GET", "suppliers/:id/note-hint", 200, (a, [id]) => a.suppliers.noteHint(id!)),
  route("PATCH", "suppliers/:id", 200, (a, [id], _q, b) => a.suppliers.update(id!, b)),
  route("POST", "suppliers/:id/deactivate", 200, (a, [id], _q, b) => a.suppliers.deactivate(id!, b)),
  route("POST", "suppliers/:id/reactivate", 200, (a, [id], _q, b) => a.suppliers.reactivate(id!, b)),
  // --- compras (4.2)
  route("GET", "purchase-orders", 200, (a, _i, q) => a.purchases.list(q)),
  route("POST", "purchase-orders", 201, (a, _i, _q, b) => a.purchases.create(b), true),
  route("GET", "purchase-orders/:id", 200, (a, [id]) => a.purchases.get(id!)),
  route("PATCH", "purchase-orders/:id", 200, (a, [id], _q, b) => a.purchases.update(id!, b)),
  route("POST", "purchase-orders/:id/submit", 200, (a, [id], _q, b) => a.purchases.submit(id!, b)),
  route("POST", "purchase-orders/:id/approve", 200, (a, [id], _q, b) => a.purchases.approve(id!, b)),
  route("POST", "purchase-orders/:id/reject", 200, (a, [id], _q, b) => a.purchases.reject(id!, b)),
  route("POST", "purchase-orders/:id/send", 200, (a, [id], _q, b) => a.purchases.send(id!, b)),
  route("POST", "purchase-orders/:id/cancel", 200, (a, [id], _q, b) => a.purchases.cancel(id!, b)),
  route("POST", "purchase-orders/:id/close", 200, (a, [id], _q, b) => a.purchases.close(id!, b)),
  // ADR-0045 etapa 3 (0.53.0): cotações de compra.
  route("GET", "purchase-quotes", 200, (a, _i, q) => a.quotes.list(q)),
  route("POST", "purchase-quotes", 201, (a, _i, _q, b) => a.quotes.create(b), true),
  route("GET", "purchase-quotes/:id", 200, (a, [id]) => a.quotes.get(id!)),
  route("PUT", "purchase-quotes/:id/responses/:id", 200, (a, [id, supplierId], _q, b) =>
    a.quotes.registerResponse(id!, supplierId!, b),
  ),
  route("POST", "purchase-quotes/:id/orders", 200, (a, [id], _q, b) => a.quotes.placeOrders(id!, b)),
  route("POST", "purchase-quotes/:id/cancel", 200, (a, [id], _q, b) => a.quotes.cancel(id!, b)),
  route("GET", "settings/purchase-approval-limits", 200, (a) => a.purchases.approvalLimits()),
  route("PUT", "settings/purchase-approval-limits", 200, (a, _i, _q, b) => a.purchases.updateApprovalLimits(b)),
  // --- estoque (4.3)
  route("GET", "stock/summary", 200, (a, _i, q) => a.stock.summary(q as never)),
  route("GET", "stock/balances", 200, (a, _i, q) => a.stock.balances(q as never)),
  route("GET", "stock/balances/network", 200, (a) => a.stock.networkSummary()),
  route("GET", "stock/movements", 200, (a, _i, q) => a.stock.movements(q as never)),
  route("GET", "stock/alerts", 200, (a, _i, q) => a.stock.alerts(q)),
  // ADR-0045 (0.50.0): a central do estoque.
  route("GET", "stock/center", 200, (a, _i, q) => a.stock.center(q)),
  route("GET", "stock/center/lots", 200, (a, _i, q) => a.stock.centerLots(q)),
  // ADR-0045 etapa 2 (0.51.0): automação operacional.
  route("POST", "stock/scan", 200, (a, _i, _q, b) => a.stock.scan(b)),
  route("POST", "stock/receipts/match", 200, (a, _i, _q, b) => a.stock.matchReceiptItems(b)),
  route("GET", "stock/supplier-codes", 200, (a, _i, q) => a.stock.supplierCodes(q)),
  route("DELETE", "stock/supplier-codes/:id", 204, (a, [id]) => a.stock.removeSupplierCode(id!)),
  route("GET", "stock/reservations", 200, (a, _i, q) => a.stock.reservations(q)),
  route("GET", "stock/outflows", 200, (a, _i, q) => a.stock.outflows(q)),
  // ADR-0045 etapa 3 (0.53.0): inteligência comercial e financeira.
  route("GET", "stock/minimums/suggestions", 200, (a, _i, q) => a.stock.minimumSuggestions(q as never)),
  // Transferências: o pedido do destino e a pendência fiscal ficam no E2E contra a API real.
  route("GET", "stock/transfers/units", 200, (a) => a.transfers.units()),
  route("GET", "stock/transfers", 200, (a, _i, q) => a.transfers.list(q as never)),
  route("POST", "stock/transfers", 201, (a, _i, _q, b) => a.transfers.dispatchDirect(b), true),
  route("GET", "stock/transfers/:id", 200, (a, [id]) => a.transfers.get(id!)),
  route("POST", "stock/transfers/:id/receive", 200, (a, [id], _q, b) => a.transfers.receive(id!, b), true),
  route("POST", "stock/transfers/:id/resolve", 200, (a, [id], _q, b) => a.transfers.resolve(id!, b)),
  route("POST", "stock/transfers/:id/cancel", 200, (a, [id], _q, b) => a.transfers.cancel(id!, b)),
  route("GET", "stock/transfer-suggestions", 200, (a, _i, q) => a.stock.transferSuggestions(q)),
  route("GET", "stock/supplier-comparison", 200, (a, _i, q) => a.stock.supplierComparison(q)),
  // (ADR-0053; 0.67.0) O custo médio e o custo informado depois.
  // ADR-0054 §11 (0.70.0): saldo, saídas, contagem e histórico dos insumos.
  route("GET", "stock/consumables", 200, (a, _i, q) => a.stock.consumableStock(q as never)),
  route("GET", "stock/consumables/movements", 200, (a, _i, q) => a.stock.consumableMovements(q as never)),
  route("POST", "stock/consumables/outputs", 201, (a, _i, _q, b) => a.stock.recordConsumableOutput(b), true),
  route("POST", "stock/consumables/openings", 201, (a, _i, _q, b) => a.stock.openConsumables(b), true),
  route("POST", "stock/consumables/counts", 201, (a, _i, _q, b) => a.stock.countConsumables(b), true),
  route(
    "POST",
    "stock/consumables/movements/:id/reverse",
    201,
    (a, [id], _q, b) => a.stock.reverseConsumableMovement(id!, b),
    true,
  ),
  route("GET", "stock/costs", 200, (a, _i, q) => a.stock.costs(q)),
  route("POST", "stock/costs/inform", 201, (a, _i, _q, b) => a.stock.informCost(b), true),
  route("GET", "stock/margin-settings", 200, (a) => a.stock.marginSettings()),
  route("PUT", "stock/margin-settings/:id", 200, (a, [id], _q, b) => a.stock.updateMarginSettings(id!, b)),
  route("GET", "stock/profitability", 200, (a, _i, q) => a.stock.profitability(q)),
  route("GET", "stock/abc", 200, (a, _i, q) => a.stock.abc(q)),
  route("GET", "stock/receipts", 200, (a, _i, q) => a.stock.receipts(q)),
  route("POST", "stock/receipts", 201, (a, _i, _q, b, key) => a.stock.createReceipt(b, key), true),
  // ADR-0061 (0.81.0): a conferência da nota em andamento.
  route("GET", "stock/receipt-drafts", 200, (a, _i, q) => a.stock.receiptDrafts(q as never)),
  route("POST", "stock/receipt-drafts", 201, (a, _i, _q, b, key) => a.stock.createReceiptDraft(b, key), true),
  route("GET", "stock/receipt-drafts/:id", 200, (a, [id]) => a.stock.receiptDraft(id!)),
  route("PUT", "stock/receipt-drafts/:id", 200, (a, [id], _q, b) => a.stock.updateReceiptDraft(id!, b)),
  route("DELETE", "stock/receipt-drafts/:id", 204, (a, [id], q) => a.stock.discardReceiptDraft(id!, Number(q.version))),
  // (ADR-0037, etapa 2) O corpo é o próprio arquivo: o servidor fictício o entrega como `{ bytes, type }`.
  route("POST", "stock/receipts/read-document", 200, (a, _i, _q, b: RawBody) =>
    a.stock.readReceiptDocument(new File([b.bytes], "documento", { type: b.type })),
  ),
  route("GET", "stock/receipts/read-document/status", 200, (a) => a.stock.receiptDocumentStatus()),
  route("GET", "stock/receipts/options", 200, (a, _i, q) => a.stock.receiptOptions(q as never)),
  route("GET", "stock/receipts/:id", 200, (a, [id]) => a.stock.receipt(id!)),
  route("POST", "stock/receipts/:id/reversal", 201, (a, [id], _q, b) => a.stock.requestReversal(id!, b), true),
  route("POST", "stock/returns", 201, (a, _i, _q, b) => a.stock.requestReturn(b), true),
  route("POST", "stock/openings", 201, (a, _i, _q, b) => a.stock.requestOpening(b), true),
  route(
    "POST",
    "stock/lots/:id/expiry-correction",
    201,
    (a, [id], _q, b) => a.stock.requestExpiryCorrection(id!, b),
    true,
  ),
  route("GET", "stock/requests", 200, (a, _i, q) => a.stock.requests(q)),
  route("POST", "stock/requests/:id/approve", 200, (a, [id], _q, b) => a.stock.approveRequest(id!, b)),
  route("POST", "stock/requests/:id/reject", 200, (a, [id], _q, b) => a.stock.rejectRequest(id!, b)),
  // (0.57.0) Cadastro pendente do saldo inicial.
  route("GET", "stock/pending-items", 200, (a, _i, q) => a.stock.pendingItems(q)),
  // Rota só deste servidor (não existe na API real): a segunda pessoa aprova o pedido do estoque.
  route("POST", "e2e/stock-requests/:id/approve-as-other", 200, (a, [id]) => a.stockAsOther.approveRequest(id!, {})),
  route("GET", "stock/pending-items/:id", 200, (a, [id]) => a.stock.pendingItem(id!)),
  route(
    "POST",
    "stock/pending-items/:id/completion",
    201,
    (a, [id], _q, b) => a.stock.requestPendingCompletion(id!, b),
    true,
  ),
  route("POST", "stock/losses", 201, (a, _i, _q, b) => a.stock.recordLoss(b), true),
  route("GET", "stock/blocks", 200, (a, _i, q) => a.stock.blocks(q)),
  route("POST", "stock/blocks", 201, (a, _i, _q, b) => a.stock.createBlock(b), true),
  route("POST", "stock/blocks/:id/release", 200, (a, [id], _q, b) => a.stock.releaseBlock(id!, b), true),
  // --- gestão sanitária (ADR-0045 etapa 4, 0.54.0)
  route("GET", "stock/blocks/:id", 200, (a, [id]) => a.stock.blockDetail(id!)),
  route("POST", "stock/blocks/:id/evaluations", 201, (a, [id], _q, b) => a.stock.evaluateBlock(id!, b), true),
  route("PUT", "stock/lot-locations", 200, (a, _i, _q, b) => a.stock.setLotLocation(b)),
  route("GET", "stock/losses/summary", 200, (a, _i, q) => a.stock.lossSummary(q as never)),
  // `disposals/pending` vem antes de `disposals` (como na API real).
  route("GET", "stock/disposals/pending", 200, (a, _i, q) => a.stock.pendingDisposals(q as never)),
  route("GET", "stock/disposals", 200, (a, _i, q) => a.stock.disposals(q)),
  route("POST", "stock/disposals", 201, (a, _i, _q, b) => a.stock.createDisposal(b), true),
  route("POST", "stock/disposals/:id/cancel", 200, (a, [id], _q, b) => a.stock.cancelDisposal(id!, b), true),
  route("GET", "stock/lots/:id/trace", 200, (a, [id]) => a.stock.lotTrace(id!)),
  route("GET", "stock/recalls/:id/report", 200, (a, [id]) => a.stock.recallReport(id!)),
  route("GET", "stock/attachments", 200, (a, _i, q) => a.stock.attachments(q as never)),
  // O corpo é o próprio arquivo (`RAW_BODY_PATHS` em fake-api.ts); o nome vem na consulta.
  route(
    "POST",
    "stock/attachments",
    201,
    (a, _i, q, b: RawBody) =>
      a.stock.uploadAttachment(
        { ownerType: q.ownerType as never, ownerId: q.ownerId ?? "" },
        new File([b.bytes], q.fileName ?? "", { type: b.type }),
      ),
    true,
  ),
  route("GET", "stock/attachments/:id/file", 200, (a, [id]) => a.stock.downloadAttachment(id!), false, {
    binary: true,
  }),
  // --- notas de entrada em XML (ADR-0054, 0.68.0). O corpo é o próprio arquivo (`RAW_BODY_PATHS` em fake-api.ts).
  route("POST", "fiscal/nfe-documents", 201, (a, _i, q, b: RawBody) =>
    a.nfe.storeNfe(q.unitId ?? "", new File([b.bytes], "nota.xml", { type: b.type })),
  ),
  route("GET", "fiscal/nfe-documents", 200, (a, _i, q) => a.nfe.nfeDocuments(q as never)),
  route("GET", "fiscal/nfe-documents/pending", 200, (a, _i, q) => a.nfe.nfePending(q)),
  route("GET", "fiscal/nfe-documents/:id", 200, (a, [id]) => a.nfe.nfeDocument(id!)),
  route("POST", "fiscal/nfe-documents/:id/payable", 201, (a, [id]) => a.nfe.createNfePayables(id!), true),
  route("GET", "fiscal/nfe-documents/:id/xml", 200, (a, [id]) => a.nfe.downloadNfeXml(id!), false, { binary: true }),
  // --- inteligência gerencial (ADR-0045 etapa 5, 0.55.0); o tipo e a rotina vão no caminho.
  route("GET", "stock/alert-rules", 200, (a) => a.stock.alertRules()),
  route("PUT", "stock/alert-rules/([a-z_]+)", 200, (a, [kind], _q, b) => a.stock.updateAlertRule(kind as never, b)),
  route("GET", "stock/routines", 200, (a) => a.stock.routines()),
  route("GET", "stock/routines/runs", 200, (a, _i, q) => a.stock.routineRuns(q as never)),
  route("POST", "stock/routines/([a-z_]+)/run", 200, (a, [routine]) => a.stock.runRoutine(routine as never)),
  route("GET", "stock/daily-summary", 200, (a, _i, q) => a.stock.dailySummary(q)),
  route("GET", "stock/scheduled-reports", 200, (a, _i, q) => a.stock.scheduledReports(q as never)),
  route("GET", "stock/scheduled-reports/:id", 200, (a, [id]) => a.stock.scheduledReport(id!)),
  route("GET", "stock/scheduled-reports/:id/export", 200, (a, [id]) => a.stock.exportScheduledReport(id!), false, {
    binary: true,
  }),
  route("GET", "stock/audit/movements", 200, (a, _i, q) => a.stock.auditMovements(q as never)),
  route("GET", "stock/audit/movements/export", 200, (a, _i, q) => a.stock.exportAuditMovements(q as never), false, {
    binary: true,
  }),
  // Gráficos e assistente sem IA (seções 44 e 45); a pergunta vai no caminho.
  route("GET", "stock/insights", 200, (a, _i, q) => a.stock.insights(q as never)),
  route("GET", "stock/assistant/([a-z0-9_]+)", 200, (a, [question], q) =>
    a.stock.assistantAnswer(question as never, q),
  ),
  route("GET", "stock/recalls", 200, (a, _i, q) => a.stock.recalls(q)),
  route("POST", "stock/recalls", 201, (a, _i, _q, b) => a.stock.createRecall(b), true),
  route("POST", "stock/recalls/:id/end", 200, (a, [id], _q, b) => a.stock.endRecall(id!, b)),
  route("GET", "stock/inventories", 200, (a, _i, q) => a.stock.inventories(q)),
  route("POST", "stock/inventories", 201, (a, _i, _q, b) => a.stock.openInventory(b), true),
  route("GET", "stock/inventories/:id", 200, (a, [id]) => a.stock.inventory(id!)),
  route("PUT", "stock/inventories/:id/counts", 200, (a, [id], _q, b) => a.stock.saveCounts(id!, b)),
  route("POST", "stock/inventories/:id/submit", 200, (a, [id], _q, b) => a.stock.submitInventory(id!, b)),
  route("POST", "stock/inventories/:id/approve", 200, (a, [id], _q, b) => a.stock.approveInventory(id!, b)),
  route("POST", "stock/inventories/:id/cancel", 200, (a, [id], _q, b) => a.stock.cancelInventory(id!, b)),
  route("GET", "stock/open-vials", 200, (a, _i, q) => a.stock.openVials(q)),
  route("GET", "stock/minimums", 200, (a, _i, q) => a.stock.minimums(q as never)),
  route("PUT", "stock/minimums", 200, (a, _i, _q, b) => a.stock.updateMinimums(b)),
  // --- cadeia de frio (4.3)
  route("GET", "cold-equipments", 200, (a, _i, q) => a.cold.equipments(q as never)),
  route("POST", "cold-equipments", 201, (a, _i, _q, b) => a.cold.createEquipment(b), true),
  route("PATCH", "cold-equipments/:id", 200, (a, [id], _q, b) => a.cold.updateEquipment(id!, b)),
  route("POST", "cold-equipments/:id/deactivate", 200, (a, [id], _q, b) => a.cold.deactivateEquipment(id!, b)),
  route("POST", "cold-equipments/:id/reactivate", 200, (a, [id], _q, b) => a.cold.reactivateEquipment(id!, b)),
  route("GET", "cold-equipments/:id/readings", 200, (a, [id], q) => a.cold.readings(id!, q)),
  route("POST", "cold-equipments/:id/readings", 201, (a, [id], _q, b) => a.cold.recordReading(id!, b), true),
  route(
    "POST",
    "cold-equipments/:id/readings/:id/correction",
    201,
    (a, [id, reading], _q, b) => a.cold.correctReading(id!, reading!, b),
    true,
  ),
  // (ADR-0045 etapa 4) Ocorrências do equipamento e os lotes guardados nele.
  route("GET", "cold-equipments/:id/events", 200, (a, [id], q) => a.cold.events(id!, q)),
  route("POST", "cold-equipments/:id/events", 201, (a, [id], _q, b) => a.cold.recordEvent(id!, b), true),
  route("GET", "cold-equipments/:id/lots", 200, (a, [id]) => a.cold.equipmentLots(id!)),
  route("POST", "cold-equipments/:id/readings/:id/confirm", 200, (a, [id, reading]) =>
    a.cold.confirmCorrection(id!, reading!),
  ),
];

/** Mesmo formato aceito pela API real (8–255 caracteres ASCII visíveis). */
const IDEMPOTENCY_KEY = /^[!-~]{8,255}$/;

export interface SuppliesRequest {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
  unitHeader: string | null;
  idempotencyKey: string | null;
  /** O cabeçalho CSRF (o download do arquivo pede também na leitura). */
  csrfHeader: string | null;
}

export function createFakeSuppliesApi() {
  // Sem espera artificial: a latência do mock é para a navegação no navegador, não para os E2E.
  suppliesMockControls.latencyMs = 0;
  /** Um tenant fictício por mundo (contexto do navegador): o mock guarda a massa por tenant. */
  const tenants = new Map<string, string>();
  /** O tenant do mundo; a API fictícia da 4a usa o mesmo (a venda lê as vacinas do catálogo fictício). */
  function tenantOf(world: string): string {
    let tenantId = tenants.get(world);
    if (!tenantId) tenants.set(world, (tenantId = randomUUID()));
    return tenantId;
  }

  const matches = (path: string) => ROUTES.some((r) => r.pattern.test(path));

  async function handle(
    world: string,
    session: SessionContext,
    request: SuppliesRequest,
  ): Promise<{ status: number; body: unknown } | BinaryResult | null> {
    // `receipts/options` vem antes de `receipts/:id` na tabela (como na API real).
    const found = ROUTES.map((r) => ({ r, match: r.pattern.exec(request.path) })).find(
      ({ r, match }) => r.method === request.method && match,
    );
    if (!found) return null;
    if (request.unitHeader !== null) {
      const unit = request.unitHeader.toLowerCase();
      if (!session.units.some((u) => u.id === unit)) throw new ProblemError(problemFromCode("access.unit_not_allowed"));
      session = { ...session, activeUnitId: unit };
    }
    if (found.r.binary && request.csrfHeader !== CSRF_HEADER_VALUE)
      throw new ProblemError(problemFromCode("auth.csrf_failed"));
    if (found.r.idempotent && (request.idempotencyKey === null || !IDEMPOTENCY_KEY.test(request.idempotencyKey))) {
      throw new ProblemError(
        problemFromCode("validation_failed", {
          errors: [{ path: "Idempotency-Key", message: "Envie o cabeçalho Idempotency-Key" }],
        }),
      );
    }
    const scoped: SessionContext = { ...session, tenant: { ...session.tenant, id: tenantOf(world) } };
    const apis: Apis = {
      catalog: createCatalogMock(scoped),
      workspace: createCatalogWorkspaceMock(scoped),
      catalogDemo: () => seedCatalogDemo(scoped),
      suppliers: createSuppliersMock(scoped),
      purchases: createPurchasesMock(scoped),
      quotes: createPurchaseQuotesMock(scoped),
      stock: createStockMock(scoped),
      cold: createColdChainMock(scoped),
      nfe: createNfeDocumentsMock(scoped),
      transfers: createStockTransfersMock(scoped),
      stockAsOther: createStockMock({
        ...scoped,
        user: { ...scoped.user, id: OTHER_PERSON_ID, name: "Segunda pessoa sintética" },
      }),
    };
    const ids = found.match!.slice(1).filter((v): v is string => v !== undefined);
    const query = Object.fromEntries(request.search);
    const result = await found.r.handler(apis, ids, query, request.body as never, request.idempotencyKey ?? undefined);
    if (found.r.binary) {
      const file = result as FileResult;
      return {
        status: found.r.status,
        body: new Uint8Array(await file.blob.arrayBuffer()),
        contentType: file.blob.type,
        headers: {
          "content-disposition": attachmentDisposition(file.fileName),
          "x-content-type-options": "nosniff",
        },
      };
    }
    return { status: found.r.status, body: result };
  }

  return { matches, handle, tenantOf };
}
