// Camada de dados REAL de vendas, caixa e configuração do financeiro (C-15a) contra um fetch simulado.
// Confere em cada operação:
// - rota, método e filtros na URL;
// - X-Unit-Id da unidade ativa e o cabeçalho anti-CSRF;
// - Idempotency-Key nova nas rotas que a exigem (e só nelas);
// - corpo pelo esquema do contrato, ids fora do formato UUID e validação da resposta.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { createCashData } from "@/features/cash/data";
import { createFinanceData } from "@/features/finance/data";
import { createSalesData } from "@/features/sales/data";
import { getMockSession } from "@/mocks/session";

// O setup troca as fachadas pela API fictícia em memória; aqui valem as fachadas reais.
vi.unmock("@/features/sales/data");
vi.unmock("@/features/cash/data");
vi.unmock("@/features/finance/data");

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

  // --- configuração do financeiro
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
];

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("fachadas de vendas, caixa e financeiro (API real)", () => {
  it("cobre exatamente as operações das três fachadas", () => {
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
