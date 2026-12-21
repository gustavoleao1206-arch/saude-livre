// Camada de dados REAL de suprimentos e estoque (C-11): catálogo, fornecedores, compras, estoque e
// cadeia de frio contra um fetch simulado. Confere em cada operação:
// - rota, método e filtros na URL;
// - X-Unit-Id da unidade ativa e o cabeçalho anti-CSRF;
// - Idempotency-Key nova em cada criação (e só nelas);
// - corpo pelo esquema do contrato, ids fora do formato UUID e validação da resposta.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createCatalogData } from "@/features/catalog/data";
import { createPurchasesData } from "@/features/purchases/data";
import { createPurchaseQuotesData } from "@/features/purchases/quotes-data";
import { createColdChainData } from "@/features/stock/cold-chain-data";
import { createStockData } from "@/features/stock/data";
import { blankReceipt, draftForm } from "@/features/stock/receiving/form";
import { createSuppliersData } from "@/features/suppliers/data";
import { createStockMock } from "@/mocks/supplies/stock";
import { getMockSession } from "@/mocks/session";

// O setup troca as fachadas pela API fictícia em memória; aqui valem as fachadas reais.
vi.unmock("@/features/catalog/data");
vi.unmock("@/features/suppliers/data");
vi.unmock("@/features/purchases/data");
vi.unmock("@/features/purchases/quotes-data");
vi.unmock("@/features/stock/data");
vi.unmock("@/features/stock/cold-chain-data");

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("gerente");
const unitId = session.activeUnitId;
const ID = "01890000-0000-7000-8000-000000000001";
const ID2 = "01890000-0000-7000-8000-000000000002";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const requests = () => fetchMock.mock.calls.map(([input]) => input as Request);
const last = () => requests().at(-1)!;

const apis = () => ({
  catalog: createCatalogData(session),
  suppliers: createSuppliersData(session),
  purchases: createPurchasesData(session),
  quotes: createPurchaseQuotesData(session),
  stock: createStockData(session),
  cold: createColdChainData(session),
});
type Apis = ReturnType<typeof apis>;

const SUPPLIER_CNPJ = "11444777000161";
const nfeKey = (cnpj: string, number: number) => {
  const first43 = `272611${cnpj}55001${String(number).padStart(9, "0")}112345678`;
  return first43 + String(C.nfeAccessKeyCheckDigit(first43));
};
const RECEIPT: C.StockReceiptCreateRequest = {
  unitId,
  supplierId: ID,
  invoice: {
    accessKey: nfeKey(SUPPLIER_CNPJ, 1001),
    number: 1001,
    series: 1,
    issuedOn: "2026-11-12",
    issuerCnpj: SUPPLIER_CNPJ,
    recipientCnpj: "11222333000181",
    total: "200.00",
  },
  arrivalTemperatureC: 5,
  withoutOrderReason: "Urgência sintética",
  items: [
    {
      productId: ID,
      commercialUnit: "vial",
      quantity: 2,
      costs: { product: "200.00" },
      lots: [{ lotNumber: "AB1", expiresOn: "2099-12-31", doses: 20 }],
    },
  ],
};

interface Case {
  readonly name: string;
  readonly call: (a: Apis) => Promise<unknown>;
  readonly method: string;
  readonly path: string;
  /** Filtros esperados na URL (na ordem que o cliente gera). */
  readonly query?: Record<string, string>;
  readonly creation?: true;
  readonly body?: unknown;
  /** 204 sem corpo: a fachada resolve sem valor (não há resposta para conferir). */
  readonly noContent?: true;
  /** O `limit` padrão quando o contrato da lista não usa o de 25. */
  readonly limit?: string;
  /** Resposta binária (o download do arquivo): a fachada entrega o arquivo, sem validar pelo contrato. */
  readonly binary?: true;
}

const reason = { reason: "Motivo sintético" };
/** A conferência em branco: o que importa aqui é a requisição. */
const RECEIPT_DRAFT: C.StockReceiptDraftCreateRequest = {
  unitId,
  source: null,
  fromXml: false,
  form: draftForm(blankReceipt(unitId, "11222333000181")),
  pendingCount: 2,
};
const CASES: readonly Case[] = [
  // --- catálogo
  {
    name: "catalog.listVaccines",
    call: (a) => a.catalog.listVaccines({ q: "hep", status: "active" }),
    method: "GET",
    path: "vaccines",
    query: { status: "active", q: "hep" },
  },
  { name: "catalog.getVaccine", call: (a) => a.catalog.getVaccine(ID), method: "GET", path: `vaccines/${ID}` },
  {
    name: "catalog.createVaccine",
    call: (a) => a.catalog.createVaccine({ name: "Hepatite B", route: "intramuscular" }),
    method: "POST",
    path: "vaccines",
    creation: true,
  },
  {
    name: "catalog.updateVaccine",
    call: (a) => a.catalog.updateVaccine(ID, { version: 1, name: "Hepatite B" }),
    method: "PATCH",
    path: `vaccines/${ID}`,
    body: { version: 1, name: "Hepatite B" },
  },
  {
    name: "catalog.deactivateVaccine",
    call: (a) => a.catalog.deactivateVaccine(ID, { version: 1 }),
    method: "POST",
    path: `vaccines/${ID}/deactivate`,
  },
  {
    name: "catalog.reactivateVaccine",
    call: (a) => a.catalog.reactivateVaccine(ID, { version: 1 }),
    method: "POST",
    path: `vaccines/${ID}/reactivate`,
  },
  {
    name: "catalog.listProducts",
    call: (a) => a.catalog.listProducts({ vaccineId: ID }),
    method: "GET",
    path: "vaccine-products",
    query: { vaccineId: ID },
  },
  { name: "catalog.getProduct", call: (a) => a.catalog.getProduct(ID), method: "GET", path: `vaccine-products/${ID}` },
  {
    name: "catalog.createProduct",
    call: (a) =>
      a.catalog.createProduct({
        vaccineId: ID,
        manufacturer: "Fabricante Fictício",
        tradeName: "Hepatite B 10 doses",
        anvisaRegistration: "1234567890123",
        dosesPerVial: 10,
        vialsPerPack: 1,
        openVialHours: 6,
      }),
    method: "POST",
    path: "vaccine-products",
    creation: true,
  },
  {
    name: "catalog.productNoteHint",
    call: (a) => a.catalog.productNoteHint(ID),
    method: "GET",
    path: `vaccine-products/${ID}/note-hint`,
  },
  {
    name: "catalog.updateProduct",
    call: (a) => a.catalog.updateProduct(ID, { version: 2, tradeName: "Hepatite B 20 doses" }),
    method: "PATCH",
    path: `vaccine-products/${ID}`,
  },
  {
    name: "catalog.deactivateProduct",
    call: (a) => a.catalog.deactivateProduct(ID, { version: 2 }),
    method: "POST",
    path: `vaccine-products/${ID}/deactivate`,
  },
  {
    name: "catalog.reactivateProduct",
    call: (a) => a.catalog.reactivateProduct(ID, { version: 2 }),
    method: "POST",
    path: `vaccine-products/${ID}/reactivate`,
  },
  {
    name: "catalog.listConsumables",
    call: (a) => a.catalog.listConsumables({ q: "seringa", category: "application", status: "active" }),
    method: "GET",
    path: "consumables",
    query: { category: "application", status: "active", q: "seringa" },
  },
  { name: "catalog.getConsumable", call: (a) => a.catalog.getConsumable(ID), method: "GET", path: `consumables/${ID}` },
  {
    name: "catalog.createConsumable",
    call: (a) => a.catalog.createConsumable({ name: "Seringa 3 mL", category: "application", unit: "unit", gtin: "" }),
    method: "POST",
    path: "consumables",
    creation: true,
    // O campo vazio do formulário vira nulo.
    body: {
      name: "Seringa 3 mL",
      category: "application",
      unit: "unit",
      gtin: null,
      ncm: null,
      cest: null,
      taxClassCode: null,
    },
  },
  {
    name: "catalog.consumableNoteHint",
    call: (a) => a.catalog.consumableNoteHint(ID),
    method: "GET",
    path: `consumables/${ID}/note-hint`,
  },
  {
    name: "catalog.updateConsumable",
    call: (a) => a.catalog.updateConsumable(ID, { version: 1, name: "Seringa 5 mL" }),
    method: "PATCH",
    path: `consumables/${ID}`,
    body: { version: 1, name: "Seringa 5 mL" },
  },
  {
    name: "catalog.deactivateConsumable",
    call: (a) => a.catalog.deactivateConsumable(ID, { version: 1 }),
    method: "POST",
    path: `consumables/${ID}/deactivate`,
  },
  {
    name: "catalog.reactivateConsumable",
    call: (a) => a.catalog.reactivateConsumable(ID, { version: 1 }),
    method: "POST",
    path: `consumables/${ID}/reactivate`,
  },
  // --- fornecedores
  {
    name: "suppliers.list",
    call: (a) => a.suppliers.list({ q: "11.444.777/0001-61" }),
    method: "GET",
    path: "suppliers",
  },
  { name: "suppliers.get", call: (a) => a.suppliers.get(ID), method: "GET", path: `suppliers/${ID}` },
  {
    name: "suppliers.noteHint",
    call: (a) => a.suppliers.noteHint(ID),
    method: "GET",
    path: `suppliers/${ID}/note-hint`,
  },
  {
    name: "suppliers.create",
    call: (a) => a.suppliers.create({ cnpj: SUPPLIER_CNPJ, corporateName: "Distribuidora Fictícia Ltda" }),
    method: "POST",
    path: "suppliers",
    creation: true,
  },
  {
    name: "suppliers.update",
    call: (a) => a.suppliers.update(ID, { version: 1, tradeName: "Fictícia" }),
    method: "PATCH",
    path: `suppliers/${ID}`,
  },
  {
    name: "suppliers.deactivate",
    call: (a) => a.suppliers.deactivate(ID, { version: 1 }),
    method: "POST",
    path: `suppliers/${ID}/deactivate`,
  },
  {
    name: "suppliers.reactivate",
    call: (a) => a.suppliers.reactivate(ID, { version: 1 }),
    method: "POST",
    path: `suppliers/${ID}/reactivate`,
  },
  {
    name: "suppliers.lookupCnpj",
    call: (a) => a.suppliers.lookupCnpj("11.444.777/0001-61"),
    method: "POST",
    path: "suppliers/cnpj-lookup",
  },
  // --- compras
  {
    name: "purchases.list",
    call: (a) => a.purchases.list({ awaitingMyApproval: "true", status: "submitted" }),
    method: "GET",
    path: "purchase-orders",
    query: { status: "submitted", awaitingMyApproval: "true" },
  },
  { name: "purchases.get", call: (a) => a.purchases.get(ID), method: "GET", path: `purchase-orders/${ID}` },
  {
    name: "purchases.create",
    call: (a) =>
      a.purchases.create({ unitId, supplierId: ID, items: [{ productId: ID2, packs: 3, packPrice: "100.00" }] }),
    method: "POST",
    path: "purchase-orders",
    creation: true,
  },
  {
    name: "purchases.update",
    call: (a) => a.purchases.update(ID, { version: 1, notes: "Entrega pela manhã" }),
    method: "PATCH",
    path: `purchase-orders/${ID}`,
  },
  {
    name: "purchases.submit",
    call: (a) => a.purchases.submit(ID, { version: 1 }),
    method: "POST",
    path: `purchase-orders/${ID}/submit`,
  },
  {
    name: "purchases.approve",
    call: (a) => a.purchases.approve(ID, { version: 2 }),
    method: "POST",
    path: `purchase-orders/${ID}/approve`,
  },
  {
    name: "purchases.reject",
    call: (a) => a.purchases.reject(ID, { version: 2, ...reason }),
    method: "POST",
    path: `purchase-orders/${ID}/reject`,
  },
  {
    name: "purchases.send",
    call: (a) => a.purchases.send(ID, { version: 3 }),
    method: "POST",
    path: `purchase-orders/${ID}/send`,
  },
  {
    name: "purchases.cancel",
    call: (a) => a.purchases.cancel(ID, { version: 3, ...reason }),
    method: "POST",
    path: `purchase-orders/${ID}/cancel`,
  },
  {
    name: "purchases.close",
    call: (a) => a.purchases.close(ID, { version: 4, ...reason }),
    method: "POST",
    path: `purchase-orders/${ID}/close`,
  },
  {
    name: "purchases.approvalLimits",
    call: (a) => a.purchases.approvalLimits(),
    method: "GET",
    path: "settings/purchase-approval-limits",
  },
  {
    name: "purchases.updateApprovalLimits",
    call: (a) => a.purchases.updateApprovalLimits({ limits: [{ roleId: ID, maxTotal: null }] }),
    method: "PUT",
    path: "settings/purchase-approval-limits",
  },
  // --- estoque: saldo e razão
  {
    name: "stock.summary",
    call: (a) => a.stock.summary({ unitId }),
    method: "GET",
    path: "stock/summary",
    query: { unitId },
  },
  {
    name: "stock.balances",
    call: (a) => a.stock.balances({ unitId, includeEmpty: "true", cursor: "abc" }),
    method: "GET",
    path: "stock/balances",
    query: { cursor: "abc", unitId, includeEmpty: "true" },
  },
  {
    name: "stock.networkSummary",
    call: (a) => a.stock.networkSummary(),
    method: "GET",
    path: "stock/balances/network",
  },
  {
    name: "stock.movements",
    call: (a) => a.stock.movements({ unitId, lotId: ID }),
    method: "GET",
    path: "stock/movements",
    query: { unitId, lotId: ID },
  },
  {
    name: "stock.alerts",
    call: (a) => a.stock.alerts({ unitId }),
    method: "GET",
    path: "stock/alerts",
    query: { unitId },
  },
  // --- central do estoque (0.50.0, ADR-0045)
  {
    name: "stock.center",
    call: (a) => a.stock.center({ unitId, periodDays: "30" }),
    method: "GET",
    path: "stock/center",
    query: { unitId, periodDays: "30" },
  },
  {
    name: "stock.centerLots",
    call: (a) => a.stock.centerLots({ unitId, vaccineId: ID, band: "d0_7" }),
    method: "GET",
    path: "stock/center/lots",
    // O período padrão do contrato (90 dias) vai junto.
    query: { unitId, vaccineId: ID, band: "d0_7", periodDays: "90" },
  },
  // --- automação operacional (0.51.0, ADR-0045 etapa 2)
  {
    name: "stock.scan",
    call: (a) => a.stock.scan({ unitId, code: "(01)07891234567895(10)AB1" }),
    method: "POST",
    path: "stock/scan",
    // O código vai no corpo (pode trazer o separador GS), nunca na URL.
    query: {},
    body: { unitId, code: "(01)07891234567895(10)AB1" },
  },
  {
    name: "stock.matchReceiptItems",
    call: (a) =>
      a.stock.matchReceiptItems({
        unitId,
        supplierId: ID,
        items: [{ supplierCode: "VAC-1", gtin: null, anvisaCode: null, description: "Vacina sintética" }],
      }),
    method: "POST",
    path: "stock/receipts/match",
  },
  {
    name: "stock.supplierCodes",
    call: (a) => a.stock.supplierCodes({ supplierId: ID }),
    method: "GET",
    path: "stock/supplier-codes",
    query: { supplierId: ID },
  },
  {
    name: "stock.removeSupplierCode",
    call: (a) => a.stock.removeSupplierCode(ID),
    method: "DELETE",
    path: `stock/supplier-codes/${ID}`,
    noContent: true,
  },
  {
    name: "stock.reservations",
    call: (a) => a.stock.reservations({ unitId, alert: "past_appointment" }),
    method: "GET",
    path: "stock/reservations",
    query: { unitId, alert: "past_appointment" },
  },
  {
    name: "stock.outflows",
    call: (a) => a.stock.outflows({ unitId, class: "loss", from: "2026-11-01", to: "2026-11-13" }),
    method: "GET",
    path: "stock/outflows",
    query: { unitId, class: "loss", from: "2026-11-01", to: "2026-11-13" },
    // As saídas são linhas do razão: página padrão de 50.
    limit: "50",
  },
  // --- recebimento
  // --- inteligência comercial e financeira (0.53.0, ADR-0045 etapa 3): só leitura, menos os parâmetros do CNPJ
  {
    name: "stock.minimumSuggestions",
    call: (a) => a.stock.minimumSuggestions({ unitId, leadTimeDays: 7 }),
    method: "GET",
    path: "stock/minimums/suggestions",
    // Os padrões do contrato (nível de serviço 95 %, ciclo de 30 dias) vão junto.
    query: { unitId, serviceLevel: "95", cycleDays: "30", leadTimeDays: "7", leadTimeOverride: "false" },
  },
  {
    name: "stock.transferSuggestions",
    call: (a) => a.stock.transferSuggestions({ vaccineId: ID }),
    method: "GET",
    path: "stock/transfer-suggestions",
    query: { horizonDays: "30", vaccineId: ID },
  },
  {
    name: "stock.supplierComparison",
    call: (a) => a.stock.supplierComparison({ months: 6 }),
    method: "GET",
    path: "stock/supplier-comparison",
    query: { months: "6" },
  },
  // --- custo médio por apresentação e CNPJ (0.67.0, ADR-0053)
  {
    name: "stock.consumableStock",
    call: (a) => a.stock.consumableStock({ unitId }),
    method: "GET",
    path: "stock/consumables",
    query: { unitId },
  },
  {
    name: "stock.consumableMovements",
    call: (a) => a.stock.consumableMovements({ unitId, kind: "loss" }),
    method: "GET",
    path: "stock/consumables/movements",
    query: { unitId, kind: "loss" },
  },
  {
    name: "stock.recordConsumableOutput",
    call: (a) =>
      a.stock.recordConsumableOutput({ unitId, kind: "consumption", lines: [{ consumableId: ID, quantity: 4 }] }),
    method: "POST",
    path: "stock/consumables/outputs",
    creation: true,
  },
  {
    name: "stock.openConsumables",
    call: (a) =>
      a.stock.openConsumables({ unitId, ...reason, lines: [{ consumableId: ID, quantity: 10, unitCost: "0.4525" }] }),
    method: "POST",
    path: "stock/consumables/openings",
    creation: true,
  },
  {
    name: "stock.countConsumables",
    call: (a) => a.stock.countConsumables({ unitId, lines: [{ consumableId: ID, counted: 8, expected: 10 }] }),
    method: "POST",
    path: "stock/consumables/counts",
    creation: true,
  },
  {
    name: "stock.reverseConsumableMovement",
    call: (a) => a.stock.reverseConsumableMovement(ID, reason),
    method: "POST",
    path: `stock/consumables/movements/${ID}/reverse`,
    creation: true,
  },
  {
    name: "stock.costs",
    call: (a) => a.stock.costs({ unitId }),
    method: "GET",
    path: "stock/costs",
    query: { unitId },
  },
  {
    name: "stock.informCost",
    call: (a) => a.stock.informCost({ unitId, lotId: ID, doses: 2, unitCost: "169.1234", ...reason }),
    method: "POST",
    path: "stock/costs/inform",
    creation: true,
  },
  { name: "stock.marginSettings", call: (a) => a.stock.marginSettings(), method: "GET", path: "stock/margin-settings" },
  {
    name: "stock.updateMarginSettings",
    call: (a) => a.stock.updateMarginSettings(ID, { version: 1, taxPct: "10", targetMarginPct: "" }),
    method: "PUT",
    path: `stock/margin-settings/${ID}`,
    // O campo vazio do formulário vira nulo; os padrões do contrato vão junto.
    body: {
      version: 1,
      taxPct: "10",
      commissionPct: "0",
      otherVariablePct: "0",
      targetMarginPct: null,
      minimumMarginPct: null,
      notes: null,
    },
  },
  {
    name: "stock.profitability",
    call: (a) => a.stock.profitability({ unitId }),
    method: "GET",
    path: "stock/profitability",
    query: { unitId, periodDays: C.STOCK_CENTER_DEFAULT_PERIOD },
  },
  {
    name: "stock.abc",
    call: (a) => a.stock.abc({ criterion: "capital" }),
    method: "GET",
    path: "stock/abc",
    query: { periodDays: C.STOCK_CENTER_DEFAULT_PERIOD, criterion: "capital" },
  },
  // --- cotações de compra (0.53.0, ADR-0045 etapa 3)
  {
    name: "quotes.list",
    call: (a) => a.quotes.list({ status: "open" }),
    method: "GET",
    path: "purchase-quotes",
    query: { status: "open" },
  },
  { name: "quotes.get", call: (a) => a.quotes.get(ID), method: "GET", path: `purchase-quotes/${ID}` },
  {
    name: "quotes.create",
    call: (a) => a.quotes.create({ unitId, items: [{ productId: ID, packs: 2 }], supplierIds: [ID2] }),
    method: "POST",
    path: "purchase-quotes",
    creation: true,
  },
  {
    name: "quotes.registerResponse",
    call: (a) => a.quotes.registerResponse(ID, ID2, { version: 1, status: "declined" }),
    method: "PUT",
    path: `purchase-quotes/${ID}/responses/${ID2}`,
  },
  {
    name: "quotes.placeOrders",
    call: (a) => a.quotes.placeOrders(ID, { version: 2, selections: [{ itemId: ID2, supplierId: ID }] }),
    method: "POST",
    path: `purchase-quotes/${ID}/orders`,
    body: { version: 2, selections: [{ itemId: ID2, supplierId: ID }] },
  },
  {
    name: "quotes.cancel",
    call: (a) => a.quotes.cancel(ID, { version: 2, ...reason }),
    method: "POST",
    path: `purchase-quotes/${ID}/cancel`,
  },
  {
    name: "stock.receipts",
    call: (a) => a.stock.receipts({ withoutOrder: "true" }),
    method: "GET",
    path: "stock/receipts",
    query: { withoutOrder: "true" },
  },
  { name: "stock.receipt", call: (a) => a.stock.receipt(ID), method: "GET", path: `stock/receipts/${ID}` },
  {
    name: "stock.receiptOptions",
    call: (a) => a.stock.receiptOptions({ unitId, issuerCnpj: "11.444.777/0001-61" }),
    method: "GET",
    path: "stock/receipts/options",
    query: { unitId, issuerCnpj: SUPPLIER_CNPJ },
  },
  {
    name: "stock.createReceipt",
    call: (a) => a.stock.createReceipt(RECEIPT),
    method: "POST",
    path: "stock/receipts",
    creation: true,
  },
  {
    name: "stock.receiptDrafts",
    call: (a) => a.stock.receiptDrafts({ unitId }),
    method: "GET",
    path: "stock/receipt-drafts",
    query: { unitId },
  },
  {
    name: "stock.receiptDraft",
    call: (a) => a.stock.receiptDraft(ID),
    method: "GET",
    path: `stock/receipt-drafts/${ID}`,
  },
  {
    name: "stock.createReceiptDraft",
    call: (a) => a.stock.createReceiptDraft(RECEIPT_DRAFT),
    method: "POST",
    path: "stock/receipt-drafts",
    creation: true,
    body: RECEIPT_DRAFT,
  },
  {
    name: "stock.updateReceiptDraft",
    call: (a) => a.stock.updateReceiptDraft(ID, { version: 3, form: RECEIPT_DRAFT.form, pendingCount: 1 }),
    method: "PUT",
    path: `stock/receipt-drafts/${ID}`,
    body: { version: 3, form: RECEIPT_DRAFT.form, pendingCount: 1 },
  },
  {
    name: "stock.discardReceiptDraft",
    call: (a) => a.stock.discardReceiptDraft(ID, 3),
    method: "DELETE",
    path: `stock/receipt-drafts/${ID}`,
    query: { version: "3" },
    noContent: true,
  },
  {
    name: "stock.readReceiptDocument",
    call: (a) => a.stock.readReceiptDocument(new File(["%PDF-1.4 sintético"], "nota.pdf", { type: "application/pdf" })),
    method: "POST",
    path: "stock/receipts/read-document",
  },
  {
    name: "stock.storeNfe",
    call: (a) => a.stock.storeNfe(new File(["<nfeProc/>"], "nota.xml", { type: "text/xml" })),
    method: "POST",
    path: "fiscal/nfe-documents",
    query: { unitId },
  },
  {
    name: "stock.receiptDocumentStatus",
    call: (a) => a.stock.receiptDocumentStatus(),
    method: "GET",
    path: "stock/receipts/read-document/status",
  },
  // --- pedidos do estoque
  {
    name: "stock.requestReversal",
    call: (a) => a.stock.requestReversal(ID, reason),
    method: "POST",
    path: `stock/receipts/${ID}/reversal`,
    creation: true,
  },
  {
    name: "stock.requestReturn",
    call: (a) =>
      a.stock.requestReturn({
        unitId,
        supplierId: ID,
        returnInvoiceKey: nfeKey(SUPPLIER_CNPJ, 2001),
        ...reason,
        lines: [{ lotId: ID2, doses: 2 }],
      }),
    method: "POST",
    path: "stock/returns",
    creation: true,
  },
  {
    name: "stock.requestOpening",
    call: (a) =>
      a.stock.requestOpening({
        unitId,
        ...reason,
        lines: [{ productId: ID, lotNumber: "AB1", expiresOn: "2099-12-31", doses: 10 }],
        // (0.57.0) Linha com cadastro pendente: a vacina, sem a apresentação.
        pendingLines: [{ vaccineId: ID2, sourceDescription: "Pneumo 20", doses: 9, unitCostPerDose: "399.00" }],
      }),
    method: "POST",
    path: "stock/openings",
    creation: true,
  },
  {
    name: "stock.requestExpiryCorrection",
    call: (a) => a.stock.requestExpiryCorrection(ID, { expiresOn: "2099-12-31", ...reason }),
    method: "POST",
    path: `stock/lots/${ID}/expiry-correction`,
    creation: true,
  },
  {
    name: "stock.requests",
    call: (a) => a.stock.requests({ awaitingMyDecision: "true" }),
    method: "GET",
    path: "stock/requests",
    query: { awaitingMyDecision: "true" },
  },
  {
    name: "stock.approveRequest",
    call: (a) => a.stock.approveRequest(ID, {}),
    method: "POST",
    path: `stock/requests/${ID}/approve`,
  },
  {
    name: "stock.rejectRequest",
    call: (a) => a.stock.rejectRequest(ID, reason),
    method: "POST",
    path: `stock/requests/${ID}/reject`,
  },
  // --- (0.57.0) cadastro pendente do saldo inicial
  {
    name: "stock.pendingItems",
    call: (a) => a.stock.pendingItems({ unitId, vaccineId: ID }),
    method: "GET",
    path: "stock/pending-items",
    query: { unitId, vaccineId: ID, status: "open" },
  },
  { name: "stock.pendingItem", call: (a) => a.stock.pendingItem(ID), method: "GET", path: `stock/pending-items/${ID}` },
  {
    name: "stock.requestPendingCompletion",
    call: (a) =>
      a.stock.requestPendingCompletion(ID, {
        ...reason,
        lines: [{ productId: ID2, lotNumber: "AB1", expiresOn: "2099-12-31", doses: 3 }],
      }),
    method: "POST",
    path: `stock/pending-items/${ID}/completion`,
    creation: true,
  },
  // --- perdas, bloqueios e recolhimentos
  {
    name: "stock.recordLoss",
    call: (a) => a.stock.recordLoss({ unitId, lotId: ID, doses: 2, reason: "broken" }),
    method: "POST",
    path: "stock/losses",
    creation: true,
  },
  {
    name: "stock.blocks",
    call: (a) => a.stock.blocks({ unitId, active: "true" }),
    method: "GET",
    path: "stock/blocks",
    query: { unitId, active: "true" },
  },
  {
    name: "stock.createBlock",
    call: (a) => a.stock.createBlock({ unitId, lotId: ID, doses: 2, ...reason }),
    method: "POST",
    path: "stock/blocks",
    creation: true,
  },
  {
    name: "stock.releaseBlock",
    call: (a) => a.stock.releaseBlock(ID, { doses: 2, note: "Conferida" }),
    method: "POST",
    path: `stock/blocks/${ID}/release`,
    creation: true,
  },
  // --- gestão sanitária (ADR-0045 etapa 4, 0.54.0)
  {
    name: "stock.blockDetail",
    call: (a) => a.stock.blockDetail(ID),
    method: "GET",
    path: `stock/blocks/${ID}`,
  },
  {
    name: "stock.evaluateBlock",
    call: (a) =>
      a.stock.evaluateBlock(ID, {
        decision: "discard",
        doses: 2,
        justification: "  Excursão longa demais para o laudo  ",
        evidence: "Laudo sintético 12",
        lossReason: "temperature_excursion",
      }),
    method: "POST",
    path: `stock/blocks/${ID}/evaluations`,
    creation: true,
    body: {
      decision: "discard",
      doses: 2,
      justification: "Excursão longa demais para o laudo",
      evidence: "Laudo sintético 12",
      lossReason: "temperature_excursion",
    },
  },
  {
    name: "stock.setLotLocation",
    call: (a) => a.stock.setLotLocation({ unitId, lotId: ID, equipmentId: ID2 }),
    method: "PUT",
    path: "stock/lot-locations",
    body: { unitId, lotId: ID, equipmentId: ID2 },
  },
  {
    name: "stock.lossSummary",
    call: (a) => a.stock.lossSummary({ unitId, from: "2026-01-01", to: "2026-11-13" }),
    method: "GET",
    path: "stock/losses/summary",
    query: { unitId, from: "2026-01-01", to: "2026-11-13" },
  },
  {
    name: "stock.pendingDisposals",
    call: (a) => a.stock.pendingDisposals({ unitId }),
    method: "GET",
    path: "stock/disposals/pending",
    query: { unitId, days: "180" },
  },
  {
    name: "stock.disposals",
    call: (a) => a.stock.disposals({ unitId, from: "2026-11-01" }),
    method: "GET",
    path: "stock/disposals",
    query: { unitId, from: "2026-11-01" },
  },
  {
    name: "stock.createDisposal",
    call: (a) =>
      a.stock.createDisposal({
        unitId,
        destination: "healthcare_waste_collection",
        companyName: "Coleta Fictícia Ltda",
        companyDocument: "11.444.777/0001-61",
        disposedOn: "2026-11-13",
        movementIds: [ID],
      }),
    method: "POST",
    path: "stock/disposals",
    creation: true,
    body: {
      unitId,
      destination: "healthcare_waste_collection",
      companyName: "Coleta Fictícia Ltda",
      companyDocument: SUPPLIER_CNPJ,
      manifestNumber: null,
      disposedOn: "2026-11-13",
      note: null,
      movementIds: [ID],
    },
  },
  {
    name: "stock.cancelDisposal",
    call: (a) => a.stock.cancelDisposal(ID, reason),
    method: "POST",
    path: `stock/disposals/${ID}/cancel`,
    creation: true,
    body: reason,
  },
  {
    name: "stock.lotTrace",
    call: (a) => a.stock.lotTrace(ID),
    method: "GET",
    path: `stock/lots/${ID}/trace`,
  },
  {
    name: "stock.recallReport",
    call: (a) => a.stock.recallReport(ID),
    method: "GET",
    path: `stock/recalls/${ID}/report`,
  },
  {
    name: "stock.attachments",
    call: (a) => a.stock.attachments({ ownerType: "disposal", ownerId: ID }),
    method: "GET",
    path: "stock/attachments",
    query: { ownerType: "disposal", ownerId: ID },
  },
  {
    name: "stock.uploadAttachment",
    call: (a) =>
      a.stock.uploadAttachment(
        { ownerType: "block_evaluation", ownerId: ID },
        new File(["%PDF-1.4 laudo sintético"], "laudo.pdf", { type: "application/pdf" }),
      ),
    method: "POST",
    path: "stock/attachments",
    query: { ownerType: "block_evaluation", ownerId: ID, fileName: "laudo.pdf" },
    creation: true,
  },
  {
    name: "stock.downloadAttachment",
    call: (a) => a.stock.downloadAttachment(ID),
    method: "GET",
    path: `stock/attachments/${ID}/file`,
    binary: true,
  },
  // --- inteligência gerencial (ADR-0045 etapa 5, 0.55.0)
  {
    name: "stock.alertRules",
    call: (a) => a.stock.alertRules(),
    method: "GET",
    path: "stock/alert-rules",
  },
  {
    name: "stock.updateAlertRule",
    call: (a) => a.stock.updateAlertRule("lot_expiring", { enabled: true, priority: "critical", threshold: 45 }),
    method: "PUT",
    path: "stock/alert-rules/lot_expiring",
    body: { enabled: true, priority: "critical", threshold: 45 },
  },
  {
    name: "stock.routines",
    call: (a) => a.stock.routines(),
    method: "GET",
    path: "stock/routines",
  },
  {
    name: "stock.routineRuns",
    call: (a) => a.stock.routineRuns({ routine: "daily_expiry" }),
    method: "GET",
    path: "stock/routines/runs",
    query: { routine: "daily_expiry" },
  },
  {
    name: "stock.runRoutine",
    call: (a) => a.stock.runRoutine("daily_integrity"),
    method: "POST",
    path: "stock/routines/daily_integrity/run",
  },
  {
    name: "stock.dailySummary",
    call: (a) => a.stock.dailySummary({ unitId }),
    method: "GET",
    path: "stock/daily-summary",
    query: { unitId },
  },
  {
    name: "stock.scheduledReports",
    call: (a) => a.stock.scheduledReports({ kind: "monthly_losses" }),
    method: "GET",
    path: "stock/scheduled-reports",
    query: { kind: "monthly_losses" },
  },
  {
    name: "stock.scheduledReport",
    call: (a) => a.stock.scheduledReport(ID),
    method: "GET",
    path: `stock/scheduled-reports/${ID}`,
  },
  {
    name: "stock.exportScheduledReport",
    call: (a) => a.stock.exportScheduledReport(ID),
    method: "GET",
    path: `stock/scheduled-reports/${ID}/export`,
    binary: true,
  },
  {
    name: "stock.auditMovements",
    call: (a) => a.stock.auditMovements({ unitId, from: "2026-11-01", to: "2026-11-13", kind: "loss" }),
    method: "GET",
    path: "stock/audit/movements",
    query: { unitId, from: "2026-11-01", to: "2026-11-13", kind: "loss" },
  },
  {
    name: "stock.exportAuditMovements",
    call: (a) => a.stock.exportAuditMovements({ unitId, from: "2026-11-01", to: "2026-11-13" }),
    method: "GET",
    path: "stock/audit/movements/export",
    query: { unitId, from: "2026-11-01", to: "2026-11-13" },
    binary: true,
  },
  {
    name: "stock.insights",
    call: (a) => a.stock.insights({ unitId, months: "6" }),
    method: "GET",
    path: "stock/insights",
    query: { unitId, months: "6" },
  },
  {
    name: "stock.assistantAnswer",
    call: (a) => a.stock.assistantAnswer("near_expiry", { unitId }),
    method: "GET",
    path: "stock/assistant/near_expiry",
    query: { unitId },
  },
  {
    name: "stock.recalls",
    call: (a) => a.stock.recalls({ active: "true" }),
    method: "GET",
    path: "stock/recalls",
    query: { active: "true" },
  },
  {
    name: "stock.createRecall",
    call: (a) => a.stock.createRecall({ manufacturer: "Fabricante Fictício", lotNumber: "AB1", ...reason }),
    method: "POST",
    path: "stock/recalls",
    creation: true,
  },
  {
    name: "stock.endRecall",
    call: (a) => a.stock.endRecall(ID, reason),
    method: "POST",
    path: `stock/recalls/${ID}/end`,
  },
  // --- inventário
  {
    name: "stock.inventories",
    call: (a) => a.stock.inventories({ unitId, status: "open" }),
    method: "GET",
    path: "stock/inventories",
    query: { unitId, status: "open" },
  },
  { name: "stock.inventory", call: (a) => a.stock.inventory(ID), method: "GET", path: `stock/inventories/${ID}` },
  {
    name: "stock.openInventory",
    call: (a) => a.stock.openInventory({ unitId, scope: "daily" }),
    method: "POST",
    path: "stock/inventories",
    creation: true,
    body: { unitId, scope: "daily" },
  },
  {
    name: "stock.saveCounts",
    call: (a) => a.stock.saveCounts(ID, { version: 1, counts: [{ lotId: ID2, countedDoses: 8 }] }),
    method: "PUT",
    path: `stock/inventories/${ID}/counts`,
  },
  {
    name: "stock.submitInventory",
    call: (a) => a.stock.submitInventory(ID, { version: 2 }),
    method: "POST",
    path: `stock/inventories/${ID}/submit`,
  },
  {
    name: "stock.approveInventory",
    call: (a) => a.stock.approveInventory(ID, { version: 3 }),
    method: "POST",
    path: `stock/inventories/${ID}/approve`,
  },
  {
    name: "stock.cancelInventory",
    call: (a) => a.stock.cancelInventory(ID, { version: 3, ...reason }),
    method: "POST",
    path: `stock/inventories/${ID}/cancel`,
  },
  {
    name: "stock.openVials",
    call: (a) => a.stock.openVials({ unitId, status: "discarded" }),
    method: "GET",
    path: "stock/open-vials",
    query: { unitId, status: "discarded" },
  },
  // --- mínimos
  {
    name: "stock.minimums",
    call: (a) => a.stock.minimums({ unitId }),
    method: "GET",
    path: "stock/minimums",
    query: { unitId },
  },
  {
    name: "stock.updateMinimums",
    call: (a) => a.stock.updateMinimums({ unitId, minimums: [{ vaccineId: ID, minDoses: 30 }] }),
    method: "PUT",
    path: "stock/minimums",
  },
  // --- cadeia de frio
  {
    name: "cold.equipments",
    call: (a) => a.cold.equipments({ unitId }),
    method: "GET",
    path: "cold-equipments",
    query: { unitId },
  },
  {
    name: "cold.createEquipment",
    call: (a) => a.cold.createEquipment({ unitId, name: "Câmara 1", kind: "refrigerator" }),
    method: "POST",
    path: "cold-equipments",
    creation: true,
  },
  {
    name: "cold.updateEquipment",
    call: (a) => a.cold.updateEquipment(ID, { version: 1, name: "Câmara 2" }),
    method: "PATCH",
    path: `cold-equipments/${ID}`,
  },
  {
    name: "cold.deactivateEquipment",
    call: (a) => a.cold.deactivateEquipment(ID, { version: 1 }),
    method: "POST",
    path: `cold-equipments/${ID}/deactivate`,
  },
  {
    name: "cold.reactivateEquipment",
    call: (a) => a.cold.reactivateEquipment(ID, { version: 1 }),
    method: "POST",
    path: `cold-equipments/${ID}/reactivate`,
  },
  {
    name: "cold.readings",
    call: (a) => a.cold.readings(ID, { outOfRange: "true" }),
    method: "GET",
    path: `cold-equipments/${ID}/readings`,
    query: { outOfRange: "true" },
  },
  {
    name: "cold.recordReading",
    call: (a) => a.cold.recordReading(ID, { currentC: 5, measuredAt: "2026-11-13T08:00:00.000Z" }),
    method: "POST",
    path: `cold-equipments/${ID}/readings`,
    creation: true,
  },
  {
    name: "cold.correctReading",
    call: (a) => a.cold.correctReading(ID, ID2, { currentC: 4.5, measuredAt: "2026-11-13T08:00:00.000Z", ...reason }),
    method: "POST",
    path: `cold-equipments/${ID}/readings/${ID2}/correction`,
    creation: true,
  },
  // (ADR-0045 etapa 4) ocorrências do equipamento e os lotes guardados nele
  {
    name: "cold.events",
    call: (a) => a.cold.events(ID, { kind: "maintenance" }),
    method: "GET",
    path: `cold-equipments/${ID}/events`,
    query: { kind: "maintenance" },
  },
  {
    name: "cold.recordEvent",
    call: (a) =>
      a.cold.recordEvent(ID, {
        kind: "calibration",
        startedAt: "2026-11-13T08:00:00.000Z",
        description: "Calibração anual sintética",
        nextDueOn: "2027-11-13",
        reference: "",
      }),
    method: "POST",
    path: `cold-equipments/${ID}/events`,
    creation: true,
    body: {
      kind: "calibration",
      startedAt: "2026-11-13T08:00:00.000Z",
      endedAt: null,
      description: "Calibração anual sintética",
      nextDueOn: "2027-11-13",
      reference: null,
    },
  },
  {
    name: "cold.equipmentLots",
    call: (a) => a.cold.equipmentLots(ID),
    method: "GET",
    path: `cold-equipments/${ID}/lots`,
  },
  {
    name: "cold.confirmCorrection",
    call: (a) => a.cold.confirmCorrection(ID, ID2),
    method: "POST",
    path: `cold-equipments/${ID}/readings/${ID2}/confirm`,
  },
];

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("fachadas de suprimentos e estoque (API real)", () => {
  it("cobre exatamente as operações das seis fachadas", () => {
    const operations = Object.entries(apis()).flatMap(([api, ops]) => Object.keys(ops).map((op) => `${api}.${op}`));
    expect(CASES.map((c) => c.name).sort()).toEqual(operations.sort());
  });

  it.each(CASES)("$name: rota, método, filtros, unidade, CSRF e idempotência", async (c) => {
    if (c.noContent) {
      fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
      await expect(c.call(apis())).resolves.toBeUndefined();
    } else if (c.binary) {
      // O arquivo não passa pelo contrato: sem `Content-Disposition`, o nome padrão.
      fetchMock.mockImplementation(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
      await expect(c.call(apis())).resolves.toMatchObject({ fileName: "arquivo" });
    } else {
      // Resposta fora do contrato: a fachada recusa (`internal_error`), mas a requisição já saiu.
      fetchMock.mockImplementation(async () => Response.json({ inesperado: true }, { status: c.creation ? 201 : 200 }));
      await expect(c.call(apis())).rejects.toMatchObject({ problem: { code: "internal_error" } });
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname]).toEqual([c.method, `/api/v1/${c.path}`]);
    // As listas com cursor levam o `limit` padrão do contrato (25).
    const { limit, ...filters } = Object.fromEntries(url.searchParams);
    if (c.query) expect(filters).toEqual(c.query);
    if (limit !== undefined) expect(limit).toBe(c.limit ?? "25");
    expect(request.headers.get(C.UNIT_HEADER)).toBe(unitId);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    if (c.creation) expect(request.headers.get("idempotency-key")).toMatch(uuid);
    else expect(request.headers.get("idempotency-key")).toBeNull();
    if (c.body !== undefined) expect(await request.clone().json()).toEqual(c.body);
  });

  it("cada criação leva uma Idempotency-Key nova", async () => {
    fetchMock.mockImplementation(async () => Response.json({}, { status: 201 }));
    const a = apis();
    await a.stock.recordLoss({ unitId, lotId: ID, doses: 2, reason: "broken" }).catch(() => undefined);
    await a.stock.recordLoss({ unitId, lotId: ID, doses: 2, reason: "broken" }).catch(() => undefined);
    const [first, second] = requests();
    expect(first!.headers.get("idempotency-key")).not.toBe(second!.headers.get("idempotency-key"));
  });

  it("corpo pelo contrato: normaliza antes da rede e recusa o inválido sem chamar a API", async () => {
    fetchMock.mockImplementation(async () => Response.json({}, { status: 201 }));
    await apis()
      .suppliers.create({ cnpj: "11.444.777/0001-61", corporateName: "  Distribuidora Fictícia Ltda " })
      .catch(() => undefined);
    expect(await last().clone().json()).toMatchObject({
      cnpj: SUPPLIER_CNPJ,
      corporateName: "Distribuidora Fictícia Ltda",
    });
    fetchMock.mockClear();
    await expect(apis().stock.recordLoss({ unitId, lotId: ID, doses: 0, reason: "broken" })).rejects.toMatchObject({
      problem: { code: "validation_failed", errors: [{ path: "doses" }] },
    });
    await expect(
      apis().purchases.create({ unitId, supplierId: ID, items: [{ productId: ID2, packs: 3, packPrice: "100,00" }] }),
    ).rejects.toMatchObject({ problem: { code: "validation_failed", errors: [{ path: "items.0.packPrice" }] } });
    await expect(apis().stock.receiptOptions({ unitId, issuerCnpj: "123" })).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("id fora do formato UUID vira resource.not_found sem chamar a API (nada além de um UUID no caminho)", async () => {
    const a = apis();
    for (const call of [
      () => a.stock.receipt("../../admin"),
      () => a.stock.releaseBlock("abc", { doses: 1, note: "Conferida" }),
      () => a.cold.correctReading(ID, "x", { currentC: 4, measuredAt: "2026-11-13T08:00:00.000Z", ...reason }),
      () => a.purchases.get("1 OR 1=1"),
    ]) {
      await expect(call()).rejects.toMatchObject({ problem: { code: "resource.not_found" } });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resposta válida do contrato chega à tela; erro da API vira ProblemError com o código", async () => {
    const mock = createStockMock({ ...session, tenant: { ...session.tenant, id: crypto.randomUUID() } });
    const summary = await mock.summary({ unitId });
    fetchMock.mockResolvedValueOnce(Response.json(summary));
    await expect(apis().stock.summary({ unitId })).resolves.toEqual(summary);

    fetchMock.mockResolvedValueOnce(
      Response.json(
        { type: "about:blank", title: "Lote em recolhimento", status: 409, code: "stock.lot_recalled" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    );
    await expect(apis().stock.releaseBlock(ID, { doses: 1, note: "Conferida" })).rejects.toMatchObject({
      problem: { code: "stock.lot_recalled" },
    });
  });

  // ADR-0045 etapa 4: o arquivo sanitário vai como os próprios bytes e volta como anexo.
  it("arquivo: envia os bytes intactos com o tipo, a chave e o nome sem caminho; recusa o tipo errado sem rede", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80]);
    const seen: Request[] = [];
    vi.stubGlobal("fetch", async (input: Request) => {
      seen.push(input.clone());
      return Response.json({ inesperado: true }, { status: 201 });
    });
    const file = new File([bytes], "C:\\fotos\\termômetro.png", { type: "image/png" });
    await expect(
      apis().stock.uploadAttachment({ ownerType: "equipment_event", ownerId: ID }, file),
    ).rejects.toMatchObject({ problem: { code: "internal_error" } });
    const request = seen[0]!;
    expect(request.headers.get("content-type")).toBe("image/png");
    expect(request.headers.get("idempotency-key")).toMatch(uuid);
    expect(request.headers.get(C.UNIT_HEADER)).toBe(unitId);
    expect(new URL(request.url).searchParams.get("fileName")).toBe("termômetro.png");
    expect(Array.from(new Uint8Array(await request.arrayBuffer()))).toEqual(Array.from(bytes));
    for (const wrong of [
      new File(["<svg/>"], "foto.svg", { type: "image/svg+xml" }),
      new File([], "vazio.pdf", { type: "application/pdf" }),
    ])
      await expect(apis().stock.uploadAttachment({ ownerType: "disposal", ownerId: ID }, wrong)).rejects.toMatchObject({
        problem: { code: "stock.attachment_invalid" },
      });
    expect(seen).toHaveLength(1);
  });

  it("arquivo: o download entrega os bytes e o nome do Content-Disposition (UTF-8 primeiro)", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.4 sintético");
    fetchMock.mockResolvedValueOnce(
      new Response(pdf, {
        headers: {
          "content-type": "application/pdf",
          "content-disposition": `attachment; filename="laudo_t_rmico.pdf"; filename*=UTF-8''${encodeURIComponent("laudo térmico.pdf")}`,
        },
      }),
    );
    const file = await apis().stock.downloadAttachment(ID);
    expect(file.fileName).toBe("laudo térmico.pdf");
    expect(new TextDecoder().decode(await file.blob.arrayBuffer())).toBe("%PDF-1.4 sintético");
    fetchMock.mockResolvedValueOnce(
      new Response(pdf, { headers: { "content-disposition": 'attachment; filename="laudo.pdf"' } }),
    );
    expect((await apis().stock.downloadAttachment(ID)).fileName).toBe("laudo.pdf");
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { type: "about:blank", title: "Não encontrado", status: 404, code: "resource.not_found" },
        { status: 404, headers: { "content-type": "application/problem+json" } },
      ),
    );
    await expect(apis().stock.downloadAttachment(ID)).rejects.toMatchObject({
      problem: { code: "resource.not_found" },
    });
  });
});
