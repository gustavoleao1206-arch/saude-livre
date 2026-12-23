// Camada de dados REAL de vendas, caixa e financeiro (C-15a) e de empresas clientes e títulos, baixas,
// transferências, fluxo de caixa e alertas (Etapa 4b) contra um fetch simulado.
// Confere em cada operação:
// - rota, método e filtros na URL;
// - X-Unit-Id da unidade ativa e o cabeçalho anti-CSRF;
// - Idempotency-Key nova nas rotas que a exigem (e só nelas);
// - corpo pelo esquema do contrato, ids fora do formato UUID e validação da resposta.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createCashData } from "@/features/cash/data";
import { createCompaniesData } from "@/features/companies/data";
import { createFinanceData } from "@/features/finance/data";
import { createSalesData } from "@/features/sales/data";
import { getMockSession } from "@/mocks/session";

// O setup troca as fachadas pela API fictícia em memória; aqui valem as fachadas reais.
vi.unmock("@/features/sales/data");
vi.unmock("@/features/cash/data");
vi.unmock("@/features/finance/data");
vi.unmock("@/features/companies/data");

const fetchMock = vi.fn<typeof fetch>();
const session = getMockSession("gerente");
const unitId = session.activeUnitId;
const ID = "01890000-0000-7000-8000-000000000001";
const ID2 = "01890000-0000-7000-8000-000000000002";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const requests = () => fetchMock.mock.calls.map(([input]) => input as Request);
const last = () => requests().at(-1)!;

const apis = () => ({
  sales: createSalesData(session),
  cash: createCashData(session),
  finance: createFinanceData(session),
  companies: createCompaniesData(session),
});
type Apis = ReturnType<typeof apis>;

interface Case {
  readonly name: string;
  readonly call: (a: Apis) => Promise<unknown>;
  readonly method: string;
  readonly path: string;
  /** Filtros esperados na URL. */
  readonly query?: Record<string, string>;
  /** A rota exige `Idempotency-Key` (criações e ações). */
  readonly idem?: true;
  readonly status?: number;
  readonly body?: unknown;
}

const reason = { reason: "Motivo sintético" };
const v1 = { version: 1 };
const ITEM: C.SaleItemRequest = {
  itemKind: "vaccine",
  itemId: ID,
  beneficiaryPersonId: ID2,
  quantity: 2,
  intent: "scheduled",
  discount: { kind: "percent", value: "10" },
};
const SALE: C.SaleCreateRequest = { unitId, payerPersonId: ID2, items: [ITEM] };

const CASES: readonly Case[] = [
  // --- serviços e preços
  {
    name: "sales.services",
    call: (a) => a.sales.services({ q: "taxa", status: "active" }),
    method: "GET",
    path: "sale-services",
    query: { q: "taxa", status: "active" },
  },
  { name: "sales.service", call: (a) => a.sales.service(ID), method: "GET", path: `sale-services/${ID}` },
  {
    name: "sales.createService",
    call: (a) => a.sales.createService({ name: "Taxa domiciliar" }),
    method: "POST",
    path: "sale-services",
    idem: true,
    status: 201,
  },
  {
    name: "sales.updateService",
    call: (a) => a.sales.updateService(ID, { name: "Taxa domiciliar", version: 1 }),
    method: "PATCH",
    path: `sale-services/${ID}`,
  },
  {
    name: "sales.deactivateService",
    call: (a) => a.sales.deactivateService(ID, v1),
    method: "POST",
    path: `sale-services/${ID}/deactivate`,
    body: v1,
  },
  {
    name: "sales.reactivateService",
    call: (a) => a.sales.reactivateService(ID, v1),
    method: "POST",
    path: `sale-services/${ID}/reactivate`,
  },
  {
    name: "sales.currentPrices",
    call: (a) => a.sales.currentPrices({ unitId }),
    method: "GET",
    path: "sale-prices/current",
    query: { unitId },
  },
  {
    name: "sales.agreements",
    call: (a) => a.sales.agreements({ unitId }),
    method: "GET",
    path: "sales/agreements",
    query: { unitId },
  },
  {
    name: "sales.priceTable",
    call: (a) => a.sales.priceTable({ unitId }),
    method: "GET",
    path: "sale-prices/table",
    query: { unitId },
  },
  {
    name: "sales.priceHistory",
    call: (a) => a.sales.priceHistory({ itemKind: "vaccine", itemId: ID }),
    method: "GET",
    path: "sale-prices/history",
    query: { itemKind: "vaccine", itemId: ID },
  },
  {
    name: "sales.createPrice",
    call: (a) => a.sales.createPrice({ itemKind: "vaccine", itemId: ID, unitId: null, price: "150.00" }),
    method: "POST",
    path: "sale-prices",
    idem: true,
    status: 201,
  },
  // --- 0.23.0 (C-23): cancelar o preço agendado e estornar a transferência
  {
    name: "sales.cancelPrice",
    call: (a) => a.sales.cancelPrice(ID),
    method: "POST",
    path: `sale-prices/${ID}/cancel`,
  },
  {
    name: "sales.discountLimits",
    call: (a) => a.sales.discountLimits(),
    method: "GET",
    path: "settings/sale-discount-limits",
  },
  {
    name: "sales.updateDiscountLimits",
    call: (a) => a.sales.updateDiscountLimits({ limits: [{ roleId: ID, maxPercent: "10" }] }),
    method: "PUT",
    path: "settings/sale-discount-limits",
    body: { limits: [{ roleId: ID, maxPercent: "10" }] },
  },

  // --- venda
  {
    name: "sales.list",
    call: (a) => a.sales.list({ unitId, status: "confirmed", unpaidOver24h: "true" }),
    method: "GET",
    path: "sales",
    query: { unitId, status: "confirmed", unpaidOver24h: "true" },
  },
  { name: "sales.get", call: (a) => a.sales.get(ID), method: "GET", path: `sales/${ID}` },
  { name: "sales.create", call: (a) => a.sales.create(SALE), method: "POST", path: "sales", idem: true, status: 201 },
  {
    name: "sales.update",
    call: (a) => a.sales.update(ID, { payerPersonId: ID2, items: [ITEM], version: 1 }),
    method: "PATCH",
    path: `sales/${ID}`,
  },
  {
    name: "sales.confirm",
    call: (a) => a.sales.confirm(ID, v1),
    method: "POST",
    path: `sales/${ID}/confirm`,
    idem: true,
    body: v1,
  },
  {
    name: "sales.discard",
    call: (a) => a.sales.discard(ID, v1),
    method: "POST",
    path: `sales/${ID}/discard`,
    idem: true,
  },
  {
    name: "sales.cancel",
    call: (a) => a.sales.cancel(ID, { version: 1, ...reason }),
    method: "POST",
    path: `sales/${ID}/cancel`,
    idem: true,
  },
  {
    name: "sales.pay",
    call: (a) => a.sales.pay(ID, { method: "cash", amount: "100", tendered: "120" }),
    method: "POST",
    path: `sales/${ID}/payments`,
    idem: true,
    status: 201,
    body: { method: "cash", amount: "100", tendered: "120" },
  },
  {
    name: "sales.exchange",
    call: (a) => a.sales.exchange(ID, { version: 1, cancel: [{ itemId: ID2, quantity: 1 }], add: [ITEM], ...reason }),
    method: "POST",
    path: `sales/${ID}/exchanges`,
    idem: true,
  },
  {
    name: "sales.changeBeneficiary",
    call: (a) => a.sales.changeBeneficiary(ID, { beneficiaryPersonId: ID2, ...reason }),
    method: "POST",
    path: `dose-entitlements/${ID}/beneficiary`,
    idem: true,
  },
  {
    name: "sales.createRequest",
    call: (a) => a.sales.createRequest(ID, { kind: "payment_correction", version: 1, paymentId: ID2, ...reason }),
    method: "POST",
    path: `sales/${ID}/requests`,
    idem: true,
    status: 201,
  },
  {
    name: "sales.requests",
    call: (a) => a.sales.requests({ unitId, awaitingMyApproval: "true" }),
    method: "GET",
    path: "sale-requests",
    query: { unitId, awaitingMyApproval: "true" },
  },
  {
    name: "sales.approveRequest",
    call: (a) => a.sales.approveRequest(ID, { saleVersion: 3 }),
    method: "POST",
    path: `sale-requests/${ID}/approve`,
    idem: true,
  },
  {
    name: "sales.rejectRequest",
    call: (a) => a.sales.rejectRequest(ID, reason),
    method: "POST",
    path: `sale-requests/${ID}/reject`,
    idem: true,
  },
  {
    name: "sales.withdrawRequest",
    call: (a) => a.sales.withdrawRequest(ID),
    method: "POST",
    path: `sale-requests/${ID}/withdraw`,
    idem: true,
  },
  {
    name: "sales.refunds",
    call: (a) => a.sales.refunds({ unitId, status: "pending" }),
    method: "GET",
    path: "sale-refunds",
    query: { unitId, status: "pending" },
  },
  {
    name: "sales.executeRefund",
    call: (a) => a.sales.executeRefund(ID, { reversalNsu: "987654" }),
    method: "POST",
    path: `sale-refunds/${ID}/execute`,
    idem: true,
  },
  {
    name: "sales.rerouteRefund",
    call: (a) => a.sales.rerouteRefund(ID, { method: "cash", ...reason }),
    method: "POST",
    path: `sale-refunds/${ID}/reroute`,
    idem: true,
  },
  {
    name: "sales.entitlements",
    call: (a) => a.sales.entitlements({ unitId, personId: ID2 }),
    method: "GET",
    path: "dose-entitlements",
    query: { unitId, personId: ID2 },
  },
  {
    name: "sales.printPaymentReceipt",
    call: (a) => a.sales.printPaymentReceipt(ID, ID2),
    method: "POST",
    path: `sales/${ID}/receipts/${ID2}/print`,
  },
  {
    name: "sales.printRefundReceipt",
    call: (a) => a.sales.printRefundReceipt(ID),
    method: "POST",
    path: `sale-refunds/${ID}/receipt/print`,
  },
  {
    name: "sales.summary",
    call: (a) => a.sales.summary({ unitId, from: "2026-11-01", to: "2026-11-14", groupBy: "method" }),
    method: "GET",
    path: "sales/summary",
    query: { unitId, from: "2026-11-01", to: "2026-11-14", groupBy: "method" },
  },
  {
    name: "sales.alerts",
    call: (a) => a.sales.alerts({ unitId }),
    method: "GET",
    path: "sales/alerts",
    query: { unitId },
  },

  // --- caixa
  {
    name: "cash.options",
    call: (a) => a.cash.options({ unitId }),
    method: "GET",
    path: "cash/options",
    query: { unitId },
  },
  {
    name: "cash.current",
    call: (a) => a.cash.current({ unitId }),
    method: "GET",
    path: "cash/sessions/current",
    query: { unitId },
  },
  {
    name: "cash.open",
    call: (a) => a.cash.open({ unitId, registerId: ID, countedAmount: "100" }),
    method: "POST",
    path: "cash/sessions",
    idem: true,
    status: 201,
    body: { unitId, registerId: ID, countedAmount: "100" },
  },
  {
    name: "cash.withdraw",
    call: (a) => a.cash.withdraw(ID, { amount: "50.00", note: "Nota sintética" }),
    method: "POST",
    path: `cash/sessions/${ID}/withdrawals`,
    idem: true,
    status: 201,
  },
  {
    name: "cash.supply",
    call: (a) => a.cash.supply(ID, { amount: "50.00", note: "Nota sintética" }),
    method: "POST",
    path: `cash/sessions/${ID}/supplies`,
    idem: true,
    status: 201,
  },
  {
    name: "cash.expense",
    call: (a) =>
      a.cash.expense(ID, { amount: "12.00", categoryId: ID2, description: "Café", documentNumber: "NF 123" }),
    method: "POST",
    path: `cash/sessions/${ID}/expenses`,
    idem: true,
    status: 201,
  },
  {
    name: "cash.submit",
    call: (a) => a.cash.submit(ID, { countedAmount: "150.00", version: 2 }),
    method: "POST",
    path: `cash/sessions/${ID}/submit`,
    idem: true,
  },
  {
    name: "cash.sessions",
    call: (a) => a.cash.sessions({ unitId, status: "submitted" }),
    method: "GET",
    path: "cash/sessions",
    query: { unitId, status: "submitted" },
  },
  { name: "cash.session", call: (a) => a.cash.session(ID), method: "GET", path: `cash/sessions/${ID}` },
  { name: "cash.report", call: (a) => a.cash.report(ID), method: "GET", path: `cash/sessions/${ID}/report` },
  {
    name: "cash.reviewOpening",
    call: (a) => a.cash.reviewOpening(ID, { countedAmount: "110.00", note: "Recontado", version: 1 }),
    method: "POST",
    path: `cash/sessions/${ID}/opening-review`,
    idem: true,
  },
  {
    name: "cash.confirm",
    call: (a) => a.cash.confirm(ID, { note: "Conferido", version: 3 }),
    method: "POST",
    path: `cash/sessions/${ID}/confirm`,
    idem: true,
  },
  {
    name: "cash.recount",
    call: (a) => a.cash.recount(ID, { note: "Contar de novo", version: 3 }),
    method: "POST",
    path: `cash/sessions/${ID}/recount`,
    idem: true,
  },
  {
    name: "cash.forceClose",
    call: (a) => a.cash.forceClose(ID, { countedAmount: "80.00", note: "Saiu sem fechar", version: 3 }),
    method: "POST",
    path: `cash/sessions/${ID}/force-close`,
    idem: true,
  },
  {
    name: "cash.transfers",
    call: (a) => a.cash.transfers({ unitId, status: "pending_receipt" }),
    method: "GET",
    path: "cash/transfers",
    query: { unitId, status: "pending_receipt" },
  },
  {
    name: "cash.receiveTransfer",
    call: (a) => a.cash.receiveTransfer(ID, { receivedAmount: "50.00" }),
    method: "POST",
    path: `cash/transfers/${ID}/receive`,
    idem: true,
  },
  // --- 0.16.0 (decisões 35 e 36): receita extra, pedido de estorno e retirada do suprimento
  {
    name: "cash.income",
    call: (a) =>
      a.cash.income(ID, { amount: "40.00", categoryId: ID2, description: "Aluguel da sala", documentNumber: "R-1" }),
    method: "POST",
    path: `cash/sessions/${ID}/incomes`,
    idem: true,
    status: 201,
    body: { amount: "40.00", categoryId: ID2, description: "Aluguel da sala", documentNumber: "R-1" },
  },
  {
    name: "cash.requestReversal",
    call: (a) => a.cash.requestReversal(ID, { target: "expense", targetId: ID2, reason: "Lançada em dobro" }),
    method: "POST",
    path: `cash/sessions/${ID}/reversal-requests`,
    idem: true,
    status: 201,
    body: { target: "expense", targetId: ID2, reason: "Lançada em dobro" },
  },
  {
    name: "cash.withdrawReversal",
    call: (a) => a.cash.withdrawReversal(ID),
    method: "POST",
    path: `cash/reversal-requests/${ID}/withdraw`,
    idem: true,
  },
  {
    name: "cash.cancelSupply",
    call: (a) => a.cash.cancelSupply(ID),
    method: "POST",
    path: `cash/transfers/${ID}/cancel`,
    idem: true,
  },
  {
    name: "cash.reversals",
    call: (a) => a.cash.reversals({ unitId, status: "pending" }),
    method: "GET",
    path: "cash/reversal-requests",
    query: { unitId, status: "pending" },
  },
  { name: "cash.reversal", call: (a) => a.cash.reversal(ID), method: "GET", path: `cash/reversal-requests/${ID}` },
  {
    name: "cash.approveReversal",
    call: (a) => a.cash.approveReversal(ID, {}),
    method: "POST",
    path: `cash/reversal-requests/${ID}/approve`,
    idem: true,
    body: { note: null },
  },
  {
    name: "cash.rejectReversal",
    call: (a) => a.cash.rejectReversal(ID, { note: "Despesa conferida" }),
    method: "POST",
    path: `cash/reversal-requests/${ID}/reject`,
    idem: true,
    body: { note: "Despesa conferida" },
  },

  // --- configuração do financeiro
  {
    name: "finance.customerAdvances",
    call: (a) => a.finance.customerAdvances({ month: "2026-11" }),
    method: "GET",
    path: "finance/customer-advances",
    query: { month: "2026-11" },
  },
  {
    name: "finance.advanceCustomers",
    call: (a) => a.finance.advanceCustomers({ search: "Fulano Fictício" }),
    method: "POST",
    path: "finance/customer-advances/customers/search",
    body: { search: "Fulano Fictício", unitId: null, situation: "advance", limit: 25 },
  },
  {
    name: "finance.advanceStatement",
    call: (a) => a.finance.advanceStatement({ kind: "company", id: ID }, { unitId }),
    method: "GET",
    path: `finance/customer-advances/customers/company/${ID}`,
    query: { unitId: unitId! },
  },
  {
    name: "finance.offsetCredit",
    call: (a) => a.finance.offsetCredit({ creditTitleId: ID, invoiceTitleId: ID, amount: "150.00" }),
    method: "POST",
    path: "finance/customer-advances/offsets",
    idem: true,
    status: 201,
    body: { creditTitleId: ID, invoiceTitleId: ID, amount: "150.00" },
  },
  {
    name: "finance.customerAdvanceSales",
    call: (a) => a.finance.customerAdvanceSales({ month: "2026-11", situation: "expired" }),
    method: "GET",
    path: "finance/customer-advances/sales",
    query: { month: "2026-11", situation: "expired" },
  },
  // --- conciliação bancária e de cartões (ADR-0059)
  {
    name: "finance.bankAccounts",
    call: (a) => a.finance.bankAccounts(),
    method: "GET",
    path: "finance/bank-reconciliation/accounts",
  },
  {
    name: "finance.bankStatements",
    call: (a) => a.finance.bankStatements({ accountId: ID }),
    method: "GET",
    path: "finance/bank-reconciliation/statements",
    query: { accountId: ID },
  },
  {
    name: "finance.uploadBankStatement",
    call: (a) => a.finance.uploadBankStatement(ID, new File(["<OFX>"], "extrato de alguém.ofx")),
    method: "POST",
    path: "finance/bank-reconciliation/statements",
    query: { accountId: ID },
    status: 201,
  },
  {
    name: "finance.bankLines",
    call: (a) => a.finance.bankLines({ accountId: ID, status: "pending", from: "2026-11-01", amount: "29.90" }),
    method: "GET",
    path: "finance/bank-reconciliation/lines",
    query: { accountId: ID, status: "pending", from: "2026-11-01", amount: "29.90" },
  },
  {
    name: "finance.bankLineOptions",
    call: (a) => a.finance.bankLineOptions(ID),
    method: "GET",
    path: `finance/bank-reconciliation/lines/${ID}/options`,
  },
  {
    name: "finance.bankMovements",
    call: (a) => a.finance.bankMovements({ accountId: ID, covered: "true" }),
    method: "GET",
    path: "finance/bank-reconciliation/movements",
    query: { accountId: ID, covered: "true" },
  },
  {
    name: "finance.bankSuggestions",
    call: (a) => a.finance.bankSuggestions(ID),
    method: "GET",
    path: "finance/bank-reconciliation/suggestions",
    query: { accountId: ID },
  },
  {
    name: "finance.reconcileBank",
    call: (a) =>
      a.finance.reconcileBank({
        accountId: ID,
        items: [{ lineIds: [ID], resolution: { kind: "match", movementIds: [ID2] } }],
      }),
    method: "POST",
    path: "finance/bank-reconciliation/reconciliations",
    idem: true,
    status: 201,
    body: { accountId: ID, items: [{ lineIds: [ID], resolution: { kind: "match", movementIds: [ID2] } }] },
  },
  {
    name: "finance.bankReconciliation",
    call: (a) => a.finance.bankReconciliation(ID),
    method: "GET",
    path: `finance/bank-reconciliation/reconciliations/${ID}`,
  },
  {
    name: "finance.undoBankReconciliation",
    call: (a) => a.finance.undoBankReconciliation(ID, reason),
    method: "POST",
    path: `finance/bank-reconciliation/reconciliations/${ID}/undo`,
    idem: true,
    body: reason,
  },
  {
    name: "finance.cardReceivables",
    call: (a) => a.finance.cardReceivables({ month: "2026-11" }),
    method: "GET",
    path: "finance/card-receivables",
    query: { month: "2026-11" },
  },
  {
    name: "finance.missingDocuments",
    call: (a) => a.finance.missingDocuments({ month: "2026-11" }),
    method: "GET",
    path: "finance/missing-documents",
    query: { month: "2026-11" },
  },
  {
    name: "finance.accounts",
    call: (a) => a.finance.accounts({ unitId, kind: "cash_register" }),
    method: "GET",
    path: "finance/accounts",
    query: { unitId, kind: "cash_register" },
  },
  { name: "finance.account", call: (a) => a.finance.account(ID), method: "GET", path: `finance/accounts/${ID}` },
  {
    name: "finance.createAccount",
    call: (a) => a.finance.createAccount({ kind: "cash_register", name: "Caixa 2", unitId }),
    method: "POST",
    path: "finance/accounts",
    idem: true,
    status: 201,
  },
  {
    name: "finance.updateAccount",
    call: (a) => a.finance.updateAccount(ID, { name: "Caixa 2", version: 1 }),
    method: "PATCH",
    path: `finance/accounts/${ID}`,
  },
  {
    name: "finance.deactivateAccount",
    call: (a) => a.finance.deactivateAccount(ID, v1),
    method: "POST",
    path: `finance/accounts/${ID}/deactivate`,
  },
  {
    name: "finance.reactivateAccount",
    call: (a) => a.finance.reactivateAccount(ID, v1),
    method: "POST",
    path: `finance/accounts/${ID}/reactivate`,
  },
  {
    name: "finance.openings",
    call: (a) => a.finance.openings({ unitId, status: "pending" }),
    method: "GET",
    path: "finance/openings",
    query: { unitId, status: "pending" },
  },
  {
    name: "finance.requestOpening",
    call: (a) => a.finance.requestOpening({ accountId: ID, amount: "500.00" }),
    method: "POST",
    path: "finance/openings",
    idem: true,
    status: 201,
  },
  {
    name: "finance.approveOpening",
    call: (a) => a.finance.approveOpening(ID),
    method: "POST",
    path: `finance/openings/${ID}/approve`,
    idem: true,
  },
  {
    name: "finance.rejectOpening",
    call: (a) => a.finance.rejectOpening(ID, reason),
    method: "POST",
    path: `finance/openings/${ID}/reject`,
    idem: true,
  },
  {
    name: "finance.unitSettings",
    call: (a) => a.finance.unitSettings(unitId),
    method: "GET",
    path: `finance/unit-settings/${unitId}`,
  },
  {
    name: "finance.updateUnitSettings",
    call: (a) =>
      a.finance.updateUnitSettings(unitId, {
        receivingAccountId: ID,
        cashTolerance: "2.00",
        cashExpenseLimit: "1500.00",
        version: 1,
      }),
    method: "PUT",
    path: `finance/unit-settings/${unitId}`,
  },
  { name: "finance.acquirers", call: (a) => a.finance.acquirers(), method: "GET", path: "finance/acquirers" },
  {
    name: "finance.createAcquirer",
    call: (a) => a.finance.createAcquirer({ name: "Maquininha Fictícia", settlementAccountId: ID }),
    method: "POST",
    path: "finance/acquirers",
    idem: true,
    status: 201,
  },
  {
    name: "finance.updateAcquirer",
    call: (a) => a.finance.updateAcquirer(ID, { name: "Maquininha Fictícia", settlementAccountId: ID, version: 1 }),
    method: "PATCH",
    path: `finance/acquirers/${ID}`,
  },
  {
    name: "finance.deactivateAcquirer",
    call: (a) => a.finance.deactivateAcquirer(ID, v1),
    method: "POST",
    path: `finance/acquirers/${ID}/deactivate`,
  },
  {
    name: "finance.reactivateAcquirer",
    call: (a) => a.finance.reactivateAcquirer(ID, v1),
    method: "POST",
    path: `finance/acquirers/${ID}/reactivate`,
  },
  {
    name: "finance.createFeeRule",
    call: (a) =>
      a.finance.createFeeRule(ID, {
        mode: "debit",
        installmentsFrom: 1,
        installmentsTo: 1,
        feePercent: "1.99",
        firstSettlementDays: 1,
        intervalDays: 30,
      }),
    method: "POST",
    path: `finance/acquirers/${ID}/fee-rules`,
    idem: true,
    status: 201,
  },
  {
    name: "finance.categories",
    call: (a) => a.finance.categories({ direction: "expense", status: "active" }),
    method: "GET",
    path: "finance/categories",
    query: { direction: "expense", status: "active" },
  },
  {
    name: "finance.createCategory",
    call: (a) => a.finance.createCategory({ direction: "expense", name: "Material de escritório" }),
    method: "POST",
    path: "finance/categories",
    idem: true,
    status: 201,
  },
  {
    name: "finance.updateCategory",
    call: (a) => a.finance.updateCategory(ID, { name: "Material de escritório", version: 1 }),
    method: "PATCH",
    path: `finance/categories/${ID}`,
  },
  {
    name: "finance.deactivateCategory",
    call: (a) => a.finance.deactivateCategory(ID, v1),
    method: "POST",
    path: `finance/categories/${ID}/deactivate`,
  },
  {
    name: "finance.reactivateCategory",
    call: (a) => a.finance.reactivateCategory(ID, v1),
    method: "POST",
    path: `finance/categories/${ID}/reactivate`,
  },
  // --- títulos (4b)
  {
    name: "finance.titles",
    call: (a) =>
      a.finance.titles({ direction: "payable", openOnly: "true", dueFrom: "2026-11-01", dueTo: "2026-11-30" }),
    method: "GET",
    path: "finance/titles",
    query: { direction: "payable", openOnly: "true", dueFrom: "2026-11-01", dueTo: "2026-11-30" },
  },
  { name: "finance.title", call: (a) => a.finance.title(ID), method: "GET", path: `finance/titles/${ID}` },
  {
    name: "finance.createTitle",
    call: (a) =>
      a.finance.createTitle({
        direction: "payable",
        unitId,
        counterparty: { kind: "other", name: "Concessionária Fictícia" },
        categoryId: ID,
        description: "Conta de energia",
        dueOn: "2026-11-30",
        amount: "300.00",
        installments: 3,
      }),
    method: "POST",
    path: "finance/titles",
    idem: true,
    status: 201,
    body: {
      competence: null,
      direction: "payable",
      unitId,
      counterparty: { kind: "other", name: "Concessionária Fictícia" },
      categoryId: ID,
      documentNumber: null,
      description: "Conta de energia",
      dueOn: "2026-11-30",
      amount: "300.00",
      installments: 3,
      expectedAccountId: null,
      paymentCode: null,
      withholdings: [],
      issuedOn: null,
      parcels: [],
      acknowledgeDuplicate: false,
    },
  },
  {
    // O texto da busca pode ser o nome de uma pessoa: vai no corpo, nunca na URL.
    name: "finance.searchTitles",
    call: (a) => a.finance.searchTitles({ direction: "receivable", search: " Fulano Fictício ", due: "overdue" }),
    method: "POST",
    path: "finance/titles/search",
    body: {
      direction: "receivable",
      search: "Fulano Fictício",
      unitId: null,
      status: null,
      openOnly: false,
      due: "overdue",
      dueFrom: null,
      dueTo: null,
      origin: null,
      companyId: null,
      supplierId: null,
      acquirerId: null,
      recurringPayableId: null,
      approvalPending: false,
      postReviewPending: false,
      order: "due_asc",
      limit: 25,
    },
  },
  {
    name: "finance.titleSummary",
    call: (a) => a.finance.titleSummary({ direction: "payable", unitId }),
    method: "GET",
    path: "finance/titles/summary",
    query: { direction: "payable", unitId: unitId! },
  },
  {
    name: "finance.cashMovements",
    call: (a) => a.finance.cashMovements({ from: "2026-11-01", to: "2026-11-30", side: "out" }),
    method: "GET",
    path: "finance/movements",
    query: { from: "2026-11-01", to: "2026-11-30", side: "out" },
  },
  {
    name: "finance.updateTitle",
    call: (a) => a.finance.updateTitle(ID, { version: 1, dueOn: "2026-12-05" }),
    method: "PATCH",
    path: `finance/titles/${ID}`,
  },
  {
    name: "finance.reviewTitle",
    call: (a) => a.finance.reviewTitle(ID, v1),
    method: "POST",
    path: `finance/titles/${ID}/review`,
    idem: true,
  },
  {
    name: "finance.approveTitle",
    call: (a) => a.finance.approveTitle(ID, v1),
    method: "POST",
    path: `finance/titles/${ID}/approve`,
    idem: true,
  },
  {
    name: "finance.cancelTitle",
    call: (a) => a.finance.cancelTitle(ID, { ...v1, ...reason }),
    method: "POST",
    path: `finance/titles/${ID}/cancel`,
    idem: true,
  },
  {
    name: "finance.markTitleNotReceived",
    call: (a) => a.finance.markTitleNotReceived(ID, { ...v1, ...reason }),
    method: "POST",
    path: `finance/titles/${ID}/not-received`,
    idem: true,
  },
  {
    name: "finance.writeOffTitle",
    call: (a) => a.finance.writeOffTitle(ID, { ...v1, ...reason }),
    method: "POST",
    path: `finance/titles/${ID}/write-off`,
    idem: true,
  },
  {
    name: "finance.authorizeTitleCharges",
    call: (a) => a.finance.authorizeTitleCharges(ID, { ...v1, amount: "5.00", ...reason }),
    method: "POST",
    path: `finance/titles/${ID}/charges-authorization`,
    idem: true,
  },
  // --- 0.16.1 (decisões 36 e 37): lançamento já baixado, conferência posterior e despesa fixa
  {
    name: "finance.createReceivedTitle",
    call: (a) =>
      a.finance.createReceivedTitle({
        unitId,
        counterparty: { kind: "other", name: "Concessionária Fictícia" },
        categoryId: ID,
        description: "Conta de água",
        amount: "80.00",
        accountId: ID2,
        settledOn: "2026-11-27",
      }),
    method: "POST",
    path: "finance/titles/received",
    idem: true,
    status: 201,
    body: {
      competence: null,
      unitId,
      counterparty: { kind: "other", name: "Concessionária Fictícia" },
      categoryId: ID,
      documentNumber: null,
      description: "Conta de água",
      amount: "80.00",
      accountId: ID2,
      settledOn: "2026-11-27",
      acknowledgeDuplicate: false,
    },
  },
  {
    name: "finance.createPaidTitle",
    call: (a) =>
      a.finance.createPaidTitle({
        unitId,
        counterparty: { kind: "other", name: "Concessionária Fictícia" },
        categoryId: ID,
        description: "Conta de água",
        amount: "80.00",
        accountId: ID2,
        settledOn: "2026-11-27",
      }),
    method: "POST",
    path: "finance/titles/paid",
    idem: true,
    status: 201,
    body: {
      competence: null,
      unitId,
      counterparty: { kind: "other", name: "Concessionária Fictícia" },
      categoryId: ID,
      documentNumber: null,
      description: "Conta de água",
      amount: "80.00",
      accountId: ID2,
      settledOn: "2026-11-27",
      acknowledgeDuplicate: false,
    },
  },
  {
    name: "finance.postReviewTitle",
    call: (a) => a.finance.postReviewTitle(ID, v1),
    method: "POST",
    path: `finance/titles/${ID}/post-review`,
    idem: true,
    body: v1,
  },
  {
    name: "finance.recurringPayables",
    call: (a) => a.finance.recurringPayables({ unitId, status: "active" }),
    method: "GET",
    path: "finance/recurring-payables",
    query: { unitId, status: "active" },
  },
  {
    name: "finance.recurringPayable",
    call: (a) => a.finance.recurringPayable(ID),
    method: "GET",
    path: `finance/recurring-payables/${ID}`,
  },
  {
    name: "finance.createRecurringPayable",
    call: (a) =>
      a.finance.createRecurringPayable({
        unitId,
        counterparty: { kind: "other", name: "Imobiliária Fictícia" },
        categoryId: ID,
        description: "Aluguel",
        amount: "2500.00",
        firstDueOn: "2026-12-10",
      }),
    method: "POST",
    path: "finance/recurring-payables",
    idem: true,
    status: 201,
    body: {
      unitId,
      counterparty: { kind: "other", name: "Imobiliária Fictícia" },
      categoryId: ID,
      description: "Aluguel",
      documentNumber: null,
      amount: "2500.00",
      firstDueOn: "2026-12-10",
      lastDueOn: null,
      expectedAccountId: null,
    },
  },
  {
    name: "finance.updateRecurringPayable",
    call: (a) => a.finance.updateRecurringPayable(ID, { ...v1, amount: "2600.00" }),
    method: "PATCH",
    path: `finance/recurring-payables/${ID}`,
    body: { ...v1, amount: "2600.00" },
  },
  {
    name: "finance.submitRecurringPayable",
    call: (a) => a.finance.submitRecurringPayable(ID, v1),
    method: "POST",
    path: `finance/recurring-payables/${ID}/submit`,
    idem: true,
  },
  {
    name: "finance.approveRecurringPayable",
    call: (a) => a.finance.approveRecurringPayable(ID, v1),
    method: "POST",
    path: `finance/recurring-payables/${ID}/approve`,
    idem: true,
  },
  {
    name: "finance.rejectRecurringPayable",
    call: (a) => a.finance.rejectRecurringPayable(ID, { ...v1, ...reason }),
    method: "POST",
    path: `finance/recurring-payables/${ID}/reject`,
    idem: true,
  },
  {
    name: "finance.pauseRecurringPayable",
    call: (a) => a.finance.pauseRecurringPayable(ID, { ...v1, ...reason }),
    method: "POST",
    path: `finance/recurring-payables/${ID}/pause`,
    idem: true,
  },
  {
    name: "finance.resumeRecurringPayable",
    call: (a) => a.finance.resumeRecurringPayable(ID, v1),
    method: "POST",
    path: `finance/recurring-payables/${ID}/resume`,
    idem: true,
  },
  {
    name: "finance.endRecurringPayable",
    call: (a) => a.finance.endRecurringPayable(ID, { ...v1, ...reason }),
    method: "POST",
    path: `finance/recurring-payables/${ID}/end`,
    idem: true,
  },
  {
    name: "finance.cancelRecurringPayable",
    call: (a) => a.finance.cancelRecurringPayable(ID, { ...v1, ...reason }),
    method: "POST",
    path: `finance/recurring-payables/${ID}/cancel`,
    idem: true,
  },
  {
    name: "finance.revealPaymentKey",
    call: (a) => a.finance.revealPaymentKey(ID),
    method: "POST",
    path: `finance/titles/${ID}/payment-key`,
  },
  // --- baixas (4b)
  {
    name: "finance.createSettlement",
    call: (a) =>
      a.finance.createSettlement({
        accountId: ID,
        settledOn: "2026-11-14",
        lines: [{ titleId: ID2, principal: "97.50" }],
        adjustment: { amount: "-0.50", categoryId: ID },
      }),
    method: "POST",
    path: "finance/settlement-batches",
    idem: true,
    status: 201,
    body: {
      accountId: ID,
      settledOn: "2026-11-14",
      lines: [
        { titleId: ID2, principal: "97.50", interest: "0", fine: "0", discount: "0", withheld: "0", withholdings: [] },
      ],
      adjustment: { amount: "-0.50", categoryId: ID, note: null },
      reference: null,
    },
  },
  {
    name: "finance.settlement",
    call: (a) => a.finance.settlement(ID),
    method: "GET",
    path: `finance/settlement-batches/${ID}`,
  },
  {
    name: "finance.reverseSettlement",
    call: (a) => a.finance.reverseSettlement(ID, reason),
    method: "POST",
    path: `finance/settlements/${ID}/reversal`,
    idem: true,
  },
  // --- transferências, depósitos e extrato (4b)
  {
    name: "finance.transfers",
    call: (a) => a.finance.transfers({ kind: "deposit", status: "in_transit" }),
    method: "GET",
    path: "finance/transfers",
    query: { kind: "deposit", status: "in_transit" },
  },
  {
    name: "finance.createTransfer",
    call: (a) => a.finance.createTransfer({ kind: "deposit", fromAccountId: ID, toAccountId: ID2, amount: "500.00" }),
    method: "POST",
    path: "finance/transfers",
    idem: true,
    status: 201,
  },
  {
    name: "finance.confirmDeposit",
    call: (a) => a.finance.confirmDeposit(ID, { receivedAmount: "500.00" }),
    method: "POST",
    path: `finance/transfers/${ID}/confirm`,
    idem: true,
  },
  {
    name: "finance.reverseTransfer",
    call: (a) => a.finance.reverseTransfer(ID, { reason: "Lançada na conta errada" }),
    method: "POST",
    path: `finance/transfers/${ID}/reversal`,
    idem: true,
    body: { reason: "Lançada na conta errada" },
  },
  {
    name: "finance.statement",
    call: (a) => a.finance.statement(ID, { from: "2026-11-01", to: "2026-11-14" }),
    method: "GET",
    path: `finance/accounts/${ID}/movements`,
    query: { from: "2026-11-01", to: "2026-11-14" },
  },
  // --- fluxo de caixa e alertas (4b)
  {
    name: "finance.cashFlow",
    call: (a) => a.finance.cashFlow({ unitId, from: "2026-11-01", to: "2026-12-31", groupBy: "week" }),
    method: "GET",
    path: "finance/cash-flow",
    query: { unitId, from: "2026-11-01", to: "2026-12-31", groupBy: "week" },
  },
  {
    name: "finance.alerts",
    call: (a) => a.finance.alerts({ unitId }),
    method: "GET",
    path: "finance/alerts",
    query: { unitId },
  },
  // --- empresas clientes e contratos (4b)
  {
    name: "companies.companies",
    call: (a) => a.companies.companies({ status: "active" }),
    method: "GET",
    path: "client-companies",
    query: { status: "active" },
  },
  { name: "companies.company", call: (a) => a.companies.company(ID), method: "GET", path: `client-companies/${ID}` },
  {
    name: "companies.createCompany",
    call: (a) => a.companies.createCompany({ cnpj: "11.222.333/0001-81", corporateName: "Indústria Fictícia Ltda" }),
    method: "POST",
    path: "client-companies",
    idem: true,
    status: 201,
  },
  {
    name: "companies.updateCompany",
    call: (a) => a.companies.updateCompany(ID, { version: 1, tradeName: "Fictícia" }),
    method: "PATCH",
    path: `client-companies/${ID}`,
  },
  {
    name: "companies.deactivateCompany",
    call: (a) => a.companies.deactivateCompany(ID, v1),
    method: "POST",
    path: `client-companies/${ID}/deactivate`,
    idem: true,
  },
  {
    name: "companies.reactivateCompany",
    call: (a) => a.companies.reactivateCompany(ID, v1),
    method: "POST",
    path: `client-companies/${ID}/reactivate`,
    idem: true,
  },
  {
    name: "companies.contracts",
    call: (a) => a.companies.contracts({ companyId: ID, status: "active" }),
    method: "GET",
    path: "company-contracts",
    query: { companyId: ID, status: "active" },
  },
  { name: "companies.contract", call: (a) => a.companies.contract(ID), method: "GET", path: `company-contracts/${ID}` },
  {
    name: "companies.createContract",
    call: (a) =>
      a.companies.createContract({
        companyId: ID,
        unitId,
        startsOn: "2026-11-15",
        paymentTermDays: 30,
        prices: [{ itemKind: "vaccine", itemId: ID2, price: "120.00" }],
      }),
    method: "POST",
    path: "company-contracts",
    idem: true,
    status: 201,
  },
  {
    name: "companies.updateContract",
    call: (a) => a.companies.updateContract(ID, { version: 1, paymentTermDays: 45 }),
    method: "PATCH",
    path: `company-contracts/${ID}`,
  },
  {
    name: "companies.updateWithholding",
    call: (a) =>
      a.companies.updateWithholding(ID, {
        sphere: "federal",
        onSite: false,
        rates: { irrf: "1.20", csll: "1.00", pis: "0", cofins: "0", iss: "0" },
        reason: "Órgão federal",
      }),
    method: "PUT",
    path: `company-contracts/${ID}/withholding`,
  },
  {
    name: "companies.activateContract",
    call: (a) => a.companies.activateContract(ID, v1),
    method: "POST",
    path: `company-contracts/${ID}/activate`,
    idem: true,
  },
  {
    name: "companies.endContract",
    call: (a) => a.companies.endContract(ID, { ...v1, ...reason }),
    method: "POST",
    path: `company-contracts/${ID}/end`,
    idem: true,
  },
  {
    name: "companies.cancelContract",
    call: (a) => a.companies.cancelContract(ID, { ...v1, ...reason }),
    method: "POST",
    path: `company-contracts/${ID}/cancel`,
    idem: true,
  },
  // --- 0.89.0 (ADR-0067): empresas e contratos, tela nova, e a importação do PDF
  {
    name: "companies.searchContracts",
    call: (a) => a.companies.searchContracts({ q: "Empresa Modelo", validity: "expiring" }),
    method: "POST",
    path: "company-contracts/search",
    body: { q: "Empresa Modelo", validity: "expiring", limit: 25 },
  },
  {
    name: "companies.summary",
    call: (a) => a.companies.summary(unitId),
    method: "GET",
    path: "company-contracts/summary",
    query: { unitId },
  },
  {
    name: "companies.responsibles",
    call: (a) => a.companies.responsibles(),
    method: "GET",
    path: "company-contracts/responsibles",
  },
  {
    name: "companies.companyHistory",
    call: (a) => a.companies.companyHistory(ID),
    method: "GET",
    path: `client-companies/${ID}/history`,
  },
  {
    name: "companies.contractHistory",
    call: (a) => a.companies.contractHistory(ID),
    method: "GET",
    path: `company-contracts/${ID}/history`,
  },
  {
    name: "companies.companyDocuments",
    call: (a) => a.companies.companyDocuments(ID),
    method: "GET",
    path: `client-companies/${ID}/documents`,
  },
  {
    name: "companies.contractDocuments",
    call: (a) => a.companies.contractDocuments(ID),
    method: "GET",
    path: `company-contracts/${ID}/documents`,
  },
  {
    name: "companies.documentFile",
    call: (a) => a.companies.documentFile(ID),
    method: "GET",
    path: `company-contracts/documents/${ID}/file`,
  },
  {
    name: "companies.setResponsible",
    call: (a) => a.companies.setResponsible(ID, { responsibleUserId: ID2 }),
    method: "PUT",
    path: `company-contracts/${ID}/responsible`,
    body: { responsibleUserId: ID2 },
  },
  {
    name: "companies.approveAmendment",
    call: (a) => a.companies.approveAmendment(ID, ID2, v1),
    method: "POST",
    path: `company-contracts/${ID}/amendments/${ID2}/approve`,
    body: v1,
  },
  {
    name: "companies.rejectAmendment",
    call: (a) => a.companies.rejectAmendment(ID, ID2, { ...v1, ...reason }),
    method: "POST",
    path: `company-contracts/${ID}/amendments/${ID2}/reject`,
  },
  {
    name: "companies.uploadContract",
    call: (a) =>
      a.companies.uploadContract(new File(["%PDF-1.7"], "contrato exemplo.pdf", { type: "application/pdf" }), {
        kind: "contract",
        companyId: ID,
      }),
    method: "POST",
    path: "company-contract-imports/files",
    query: { kind: "contract", companyId: ID },
  },
  {
    name: "companies.imports",
    call: (a) => a.companies.imports({ status: "open" }),
    method: "GET",
    path: "company-contract-imports",
    query: { status: "open" },
  },
  {
    name: "companies.contractImport",
    call: (a) => a.companies.contractImport(ID),
    method: "GET",
    path: `company-contract-imports/${ID}`,
  },
  {
    name: "companies.updateImport",
    call: (a) => a.companies.updateImport(ID, { ...v1, fields: { payer: "beneficiary" } }),
    method: "PATCH",
    path: `company-contract-imports/${ID}`,
    body: { ...v1, fields: { payer: "beneficiary" } },
  },
  {
    name: "companies.rereadImport",
    call: (a) => a.companies.rereadImport(ID, v1),
    method: "POST",
    path: `company-contract-imports/${ID}/reread`,
    body: v1,
  },
  {
    name: "companies.removeImportDocument",
    call: (a) => a.companies.removeImportDocument(ID, ID2, v1),
    method: "POST",
    path: `company-contract-imports/${ID}/documents/${ID2}/remove`,
    body: v1,
  },
  {
    name: "companies.discardImport",
    call: (a) => a.companies.discardImport(ID, v1),
    method: "POST",
    path: `company-contract-imports/${ID}/discard`,
    body: v1,
  },
  {
    name: "companies.confirmImport",
    call: (a) => a.companies.confirmImport(ID, v1),
    method: "POST",
    path: `company-contract-imports/${ID}/confirm`,
    idem: true,
    body: v1,
  },
];

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("fachadas de vendas, caixa, financeiro e empresas (API real)", () => {
  it("cobre exatamente as operações das quatro fachadas", () => {
    const operations = Object.entries(apis()).flatMap(([api, ops]) => Object.keys(ops).map((op) => `${api}.${op}`));
    expect(CASES.map((c) => c.name).sort()).toEqual(operations.sort());
  });

  it("as rotas com Idempotency-Key obrigatória no OpenAPI são exatamente as que a enviam", async () => {
    const spec = (await import("../../../../packages/contracts/openapi/openapi.json")).default as {
      paths: Record<string, Record<string, { parameters?: { name: string; required?: boolean }[] }>>;
    };
    const template = (path: string) => path.replace(/\{[^}]+\}/g, "{}");
    const required = new Set<string>();
    for (const [path, ops] of Object.entries(spec.paths))
      for (const [method, op] of Object.entries(ops))
        if (op.parameters?.some((p) => p.name === "Idempotency-Key" && p.required))
          required.add(`${method.toUpperCase()} ${template(path)}`);
    for (const c of CASES) {
      const key = `${c.method} ${template(`/api/v1/${c.path.replace(/[0-9a-f-]{36}/g, "{x}")}`)}`;
      expect([c.name, required.has(key)]).toEqual([c.name, Boolean(c.idem)]);
    }
  });

  it.each(CASES)("$name: rota, método, filtros, unidade, CSRF e idempotência", async (c) => {
    // Resposta fora do contrato: a fachada recusa (`internal_error`), mas a requisição já saiu.
    fetchMock.mockImplementation(async () => Response.json({ inesperado: true }, { status: c.status ?? 200 }));
    await expect(c.call(apis())).rejects.toMatchObject({ problem: { code: "internal_error" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname]).toEqual([c.method, `/api/v1/${c.path}`]);
    // As listas com cursor levam o `limit` padrão do contrato (25).
    const { limit, ...filters } = Object.fromEntries(url.searchParams);
    if (c.query) expect(filters).toEqual(c.query);
    else expect(filters).toEqual({});
    if (limit !== undefined) expect(limit).toBe("25");
    expect(request.headers.get(C.UNIT_HEADER)).toBe(unitId);
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    if (c.idem) expect(request.headers.get("idempotency-key")).toMatch(uuid);
    else expect(request.headers.get("idempotency-key")).toBeNull();
    if (c.body !== undefined) expect(await request.clone().json()).toEqual(c.body);
  });

  it("busca de empresa com texto vai no corpo do POST /client-companies/search, nunca na URL (decisão 32)", async () => {
    fetchMock.mockImplementation(async () => Response.json({ inesperado: true }));
    await expect(apis().companies.companies({ q: "Fulano MEI 123", status: "active" })).rejects.toMatchObject({
      problem: { code: "internal_error" },
    });
    const request = last();
    const url = new URL(request.url);
    expect([request.method, url.pathname, url.search]).toEqual(["POST", "/api/v1/client-companies/search", ""]);
    expect(await request.clone().json()).toMatchObject({ q: "Fulano MEI 123", status: "active" });
    expect(request.headers.get("idempotency-key")).toBeNull();
  });

  it("cada envio leva uma Idempotency-Key nova (o pagamento repetido não reaproveita a chave)", async () => {
    fetchMock.mockImplementation(async () => Response.json({}, { status: 201 }));
    const a = apis();
    const pay = () => a.sales.pay(ID, { method: "cash", amount: "100.00", tendered: "100.00" }).catch(() => undefined);
    await pay();
    await pay();
    const [first, second] = requests();
    expect(first!.headers.get("idempotency-key")).not.toBe(second!.headers.get("idempotency-key"));
  });

  it("corpo pelo contrato: padrões preenchidos antes da rede; o inválido é recusado sem chamar a API", async () => {
    fetchMock.mockImplementation(async () => Response.json({}, { status: 201 }));
    await apis()
      .sales.create(SALE)
      .catch(() => undefined);
    expect(await last().clone().json()).toEqual({
      ...SALE,
      // 0.6.0: venda a pessoa por padrão, sem contrato.
      customerKind: "person",
      contractId: null,
      items: [ITEM],
      saleDiscount: null,
      notes: null,
    });
    fetchMock.mockClear();
    const a = apis();
    await expect(a.sales.pay(ID, { method: "pix", amount: "10.00", pixE2eId: "E123" })).rejects.toMatchObject({
      problem: { code: "validation_failed", errors: [{ path: "pixE2eId" }] },
    });
    await expect(a.cash.open({ unitId, registerId: ID, countedAmount: "10,00" })).rejects.toMatchObject({
      problem: { code: "validation_failed", errors: [{ path: "countedAmount" }] },
    });
    await expect(a.sales.summary({ unitId, from: "ontem", to: "2026-11-14", groupBy: "day" })).rejects.toMatchObject({
      problem: { code: "validation_failed" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("id fora do formato UUID vira resource.not_found sem chamar a API (nada além de um UUID no caminho)", async () => {
    const a = apis();
    for (const call of [
      () => a.sales.get("../../admin"),
      () => a.sales.printPaymentReceipt(ID, "1 OR 1=1"),
      () => a.cash.report("abc"),
      () => a.finance.unitSettings("../units"),
      () => a.sales.executeRefund("x", {}),
      () => a.finance.statement("../accounts", {}),
      () => a.companies.contract("1;DROP"),
    ]) {
      await expect(call()).rejects.toMatchObject({ problem: { code: "resource.not_found" } });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("erro da API vira ProblemError com o código (a contagem cega chega como recusa, não como dado)", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { type: "about:blank", title: "Sessão de outro dia", status: 409, code: "cash.session_day_over" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    );
    await expect(apis().cash.supply(ID, { amount: "10.00", note: "Nota sintética" })).rejects.toMatchObject({
      problem: { code: "cash.session_day_over", status: 409 },
    });
  });
});
