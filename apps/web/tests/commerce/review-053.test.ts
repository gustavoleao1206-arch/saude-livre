import { afterEach, beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createCashMock } from "@/mocks/commerce/cash";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { commerceMockControls, getCommerceStore } from "@/mocks/commerce/store";
import { admin, reception, manager, reset, confirmed, payer, invariants, cid } from "./fixtures";

beforeEach(reset);
afterEach(invariants);
const fieldError = (path: string) => ({
  code: "validation_failed",
  problem: { errors: expect.arrayContaining([expect.objectContaining({ path })]) },
});
const query = (groupBy: C.SalesSummaryGroup): C.SalesSummaryQuery => ({
  unitId: reception().activeUnitId!,
  from: "2026-11-14",
  to: "2026-11-14",
  groupBy,
});
async function paidCancellation(method: "cash" | "credit_card" | "pix" = "cash", quantity = 1) {
  const api = createSalesMock(reception());
  const draft = await confirmed();
  const sale = await api.pay(
    draft.id,
    method === "cash"
      ? { method, amount: "100", tendered: "100" }
      : method === "pix"
        ? { method, amount: "100", pixE2eId: `E${"1".repeat(31)}` }
        : {
            method,
            amount: "100",
            acquirerId: cid(450),
            cardBrand: "visa",
            nsu: "REVIEW053",
            cardMode: "credit",
            installments: 1,
          },
  );
  const request = await api.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity }],
    refundPlan: [
      {
        paymentId: sale.payments[0]!.id,
        method: method === "credit_card" ? "card_reversal" : method,
        amount: String(quantity * 50),
      },
    ],
    pixKey: method === "pix" ? "SINTETICO@EXAMPLE.TEST" : undefined,
    reason: "Cancelamento sintético",
  });
  return { api, sale, request };
}

it("resumo usa confirmação para vendido, data do dinheiro para recebido e quantidade de itens", async () => {
  const db = getCommerceStore(admin());
  db.sales = [];
  const api = createSalesMock(reception());
  const sale = await confirmed();
  commerceMockControls.now = "2026-11-15T15:00:00Z";
  db.sessions.find((r) => r.id === cid(600))!.businessDate = "2026-11-15";
  await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  const reports = createSalesMock(manager());
  expect(await reports.summary(query("day"))).toMatchObject({
    total: "100.00",
    rows: [{ label: "14/11/2026", count: 1, refunded: null }],
  });
  expect(await reports.summary(query("item"))).toMatchObject({ rows: [{ count: 2, total: "100.00", refunded: null }] });
  expect((await reports.summary(query("method"))).rows).toEqual([]);
  expect(await reports.summary({ ...query("method"), from: "2026-11-15", to: "2026-11-15" })).toMatchObject({
    total: "100.00",
    rows: [{ key: "cash", count: 1, refunded: "0.00" }],
  });
  expect((await createSalesMock(admin()).summary(query("day"))).total).toBe("100.00");
  const reader = { ...reception(), user: manager().user };
  expect((await createSalesMock(reader).summary(query("day"))).rows).toEqual([]);
});
it.each(["operator", "method", "cancellations", "cash_differences"] as const)(
  "agrupamento %s exige aprovação",
  async (group) => {
    await expect(createSalesMock(reception()).summary(query(group))).rejects.toMatchObject({
      code: "access.forbidden",
    });
  },
);
it("resumo valida período e inclui no máximo 366 dias", async () => {
  const api = createSalesMock(manager());
  await expect(api.summary({ ...query("day"), to: "2026-11-13" })).rejects.toMatchObject(fieldError("to"));
  await expect(api.summary({ ...query("day"), from: "2025-11-13" })).rejects.toMatchObject(fieldError("from"));
  await expect(api.summary({ ...query("day"), from: "2025-11-14" })).resolves.toHaveProperty("groupBy", "day");
});
it.each(["cash", "credit_card"] as const)(
  "devolução %s entra por executor e forma original, inclusive sem recebido no período",
  async (method) => {
    getCommerceStore(admin()).sales = [];
    const { api, sale, request } = await paidCancellation(method);
    await createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion });
    const refund = (await api.get(sale.id)).refunds[0]!;
    commerceMockControls.now = "2026-11-15T15:00:00Z";
    getCommerceStore(admin()).sessions.find((r) => r.id === cid(600))!.businessDate = "2026-11-15";
    await api.executeRefund(refund.id, method === "cash" ? {} : { reversalNsu: "REVERSE053" });
    const reports = createSalesMock(manager());
    for (const groupBy of ["method", "operator"] as const) {
      const summary = await reports.summary({ ...query(groupBy), to: "2026-11-15" });
      expect(summary.rows).toEqual([
        expect.objectContaining({
          key: groupBy === "method" ? method : reception().user.id,
          count: 1,
          total: "100.00",
          refunded: "50.00",
        }),
      ]);
      expect(await reports.summary({ ...query(groupBy), from: "2026-11-15", to: "2026-11-15" })).toMatchObject({
        total: "0.00",
        rows: [{ count: 0, refunded: "50.00" }],
      });
    }
  },
);
it("contagem cega exclui recebido e devolvido da própria sessão não fechada sem recusar consulta", async () => {
  getCommerceStore(admin()).sales = [];
  const { api, sale, request } = await paidCancellation();
  await createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion });
  await api.executeRefund((await api.get(sale.id)).refunds[0]!.id, {});
  const elevated = { ...reception(), permissions: admin().permissions };
  for (const groupBy of ["method", "operator"] as const) {
    expect((await createSalesMock(elevated).summary(query(groupBy))).rows).toEqual([]);
    expect((await createSalesMock(manager()).summary(query(groupBy))).rows[0]).toMatchObject({
      total: "100.00",
      refunded: "50.00",
    });
  }
  getCommerceStore(admin()).sessions.find((r) => r.id === cid(600))!.status = "closed";
  expect((await createSalesMock(elevated).summary(query("method"))).rows[0]).toMatchObject({
    total: "100.00",
    refunded: "50.00",
  });
});
it("cancelamentos aprovados e diretos agrupam quem pediu; diferenças só de sessões fechadas", async () => {
  const db = getCommerceStore(admin());
  db.sales = [];
  const { api, request } = await paidCancellation("cash", 2);
  await createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion });
  const direct = await confirmed(reception(), { saleDiscount: { kind: "percent", value: "5" } });
  expect(await api.cancel(direct.id, { version: direct.version, reason: "Desistência" })).toMatchObject({
    paymentStatus: "unpaid",
  });
  const reports = createSalesMock(manager());
  expect(await reports.summary(query("cancellations"))).toMatchObject({
    total: "195.00",
    rows: [{ key: reception().user.id, count: 2, total: "195.00", refunded: null }],
  });
  expect((await reports.summary(query("day"))).rows).toEqual([]);
  const session = db.sessions.find((r) => r.id === cid(600))!;
  session.difference = "-5.00";
  expect((await reports.summary(query("cash_differences"))).rows).toEqual([]);
  session.status = "closed";
  expect(await reports.summary(query("cash_differences"))).toMatchObject({
    total: "-5.00",
    rows: [{ count: 1, total: "-5.00", refunded: null }],
  });
});
it("recibo de devolução lista itens cancelados mesmo no cancelamento total e pagamento corrigido não imprime", async () => {
  const { api, sale, request } = await paidCancellation("cash", 2);
  await createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion });
  const refund = (await api.get(sale.id)).refunds[0]!;
  await api.executeRefund(refund.id, {});
  expect(await api.printRefundReceipt(refund.id)).toMatchObject({
    items: [{ itemName: sale.items[0]!.itemName, quantity: 2, total: "100.00" }],
  });
  const another = await confirmed();
  const paid = await api.pay(another.id, { method: "cash", amount: "10", tendered: "10" });
  const correction = await api.createRequest(paid.id, {
    kind: "payment_correction",
    version: paid.version,
    paymentId: paid.payments[0]!.id,
    reason: "Valor errado",
  });
  await createSalesMock(manager()).approveRequest(correction.id, { saleVersion: correction.saleVersion });
  await expect(api.printPaymentReceipt(paid.id, paid.payments[0]!.id)).rejects.toMatchObject({
    code: "sale.invalid_transition",
  });
});
it.each(["withdraw", "supply"] as const)("%s exige nota de 3 a 200 caracteres", async (action) => {
  for (const note of [undefined, "ab", "a".repeat(201)])
    await expect(
      createCashMock(reception())[action](cid(600), { amount: "1", note } as C.CashTransferCreateRequest),
    ).rejects.toMatchObject(fieldError("note"));
});
it("cofre não recebe além do enviado; conta com transferência pendente não desativa mesmo zerada", async () => {
  const db = getCommerceStore(admin());
  db.sales = [];
  const t = db.transfers[0]!;
  await expect(
    createCashMock(manager()).receiveTransfer(t.id, { receivedAmount: "9999", note: "Conferência" }),
  ).rejects.toMatchObject(fieldError("receivedAmount"));
  for (const accountId of [cid(100), cid(101)]) {
    db.movements = db.movements.filter((m) => m.accountId !== accountId);
    db.sessions
      .filter((r) => r.register.id === accountId)
      .forEach((r) => {
        r.status = "closed";
      });
    const account = db.accounts.find((a) => a.id === accountId)!;
    account.balance = "0.00";
    await expect(
      createFinanceMock(admin()).deactivateAccount(account.id, { version: account.version }),
    ).rejects.toMatchObject({ code: "finance.account_has_balance" });
  }
});
it.each(["opening_review", "open", "recount"] as const)(
  "recontagem recusa outra sessão %s do operador",
  async (status) => {
    const db = getCommerceStore(admin());
    const old = db.sessions.find((r) => r.id === cid(600))!;
    old.status = "submitted";
    db.sessions.push({ ...structuredClone(old), id: cid(999), status });
    await expect(
      createCashMock(manager()).recount(old.id, { version: old.version, note: "Recontar" }),
    ).rejects.toMatchObject({
      code: "cash.session_already_open",
      problem: { detail: expect.stringContaining("outro caixa") },
    });
  },
);
it.each(["approve", "reject", "withdraw"] as const)(
  "decisão %s apaga chave do pedido normalizada",
  async (decision) => {
    const { api, sale, request } = await paidCancellation("pix");
    expect(request.hasPixKey).toBe(true);
    expect(getCommerceStore(admin()).requestMasks[request.id]).toBe("•••• test");
    const reviewer = createSalesMock(manager());
    const decided =
      decision === "approve"
        ? await reviewer.approveRequest(request.id, { saleVersion: request.saleVersion })
        : decision === "reject"
          ? await reviewer.rejectRequest(request.id, { reason: "Rejeitar pedido" })
          : await api.withdrawRequest(request.id);
    expect(decided.hasPixKey).toBe(false);
    expect(getCommerceStore(admin()).requestMasks[request.id]).toBeUndefined();
    if (decision === "approve") {
      const refund = (await api.get(sale.id)).refunds[0]!;
      expect(refund.pixKeyMasked).toBe("•••• test");
      await createSalesMock(admin()).rerouteRefund(refund.id, { method: "cash", reason: "Cliente no balcão" });
      expect((await api.get(sale.id)).refunds[0]!.pixKeyMasked).toBeNull();
    }
  },
);
it("mock valida PIX pelo contrato e aponta pixKey", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await api.pay(sale.id, { method: "pix", amount: "100", pixE2eId: `E${"2".repeat(31)}` });
  await expect(
    api.createRequest(sale.id, {
      kind: "cancellation",
      version: paid.version,
      items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      refundPlan: [{ paymentId: paid.payments[0]!.id, method: "pix", amount: "50" }],
      pixKey: "texto livre",
      reason: "Cancelar unidade",
    }),
  ).rejects.toMatchObject(fieldError("pixKey"));
});
it("aprovação revalida tabela e pessoas; alçada não arredonda 15,01 sobre 300", async () => {
  const sale = await confirmed(reception(), {
    items: [{ itemKind: "service", itemId: cid(500), quantity: 6 }],
    saleDiscount: { kind: "amount", value: "15.01" },
  });
  expect(sale.status).toBe("awaiting_approval");
  const reviewer = createSalesMock(manager());
  const db = getCommerceStore(admin());
  db.prices
    .filter((p) => p.itemId === cid(500))
    .forEach((p) => {
      p.price = "60.00";
    });
  await expect(reviewer.approveRequest(sale.requests[0]!.id, { saleVersion: sale.version })).rejects.toMatchObject({
    code: "sale.price_changed",
  });
  db.prices
    .filter((p) => p.itemId === cid(500))
    .forEach((p) => {
      p.price = "50.00";
    });
  payer().status = "inactive";
  await expect(reviewer.approveRequest(sale.requests[0]!.id, { saleVersion: sale.version })).rejects.toMatchObject(
    fieldError("payerPersonId"),
  );
});
it("cartão recusa parcela de zero no campo installments sem criar pagamento", async () => {
  const sale = await confirmed();
  await expect(
    createSalesMock(reception()).pay(sale.id, {
      method: "credit_card",
      amount: "0.01",
      acquirerId: cid(450),
      cardBrand: "visa",
      nsu: "TINY053",
      cardMode: "installment_merchant",
      installments: 3,
    }),
  ).rejects.toMatchObject(fieldError("installments"));
  expect((await createSalesMock(reception()).get(sale.id)).payments).toHaveLength(0);
});
it("saldo em aberto tem precedência após devolução e troca de 150 para 200", async () => {
  const api = createSalesMock(reception());
  const db = getCommerceStore(admin());
  db.prices
    .filter((p) => p.itemId === cid(500))
    .forEach((p) => {
      p.price = "150.00";
    });
  const sale = await confirmed(reception(), { items: [{ itemKind: "service", itemId: cid(500), quantity: 2 }] });
  const paid = await api.pay(sale.id, { method: "cash", amount: "300", tendered: "300" });
  const req = await api.createRequest(sale.id, {
    kind: "cancellation",
    version: paid.version,
    items: [{ itemId: paid.items[0]!.id, quantity: 1 }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: "150" }],
    reason: "Uma unidade",
  });
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: req.saleVersion });
  await api.executeRefund((await api.get(sale.id)).refunds[0]!.id, {});
  const refunded = await api.get(sale.id);
  expect(refunded.paymentStatus).toBe("partially_refunded");
  db.prices
    .filter((p) => p.itemId === cid(500))
    .forEach((p) => {
      p.price = "50.00";
    });
  const exchanged = await api.exchange(sale.id, {
    version: refunded.version,
    cancel: [{ itemId: refunded.items[0]!.id, quantity: 1 }],
    add: [{ itemKind: "service", itemId: cid(500), quantity: 4 }],
    reason: "Troca de serviço",
  });
  expect(exchanged).toMatchObject({ total: "200.00", openBalance: "50.00", paymentStatus: "partial" });
});

it.each([
  "529.982.247-25",
  "11.222.333/0001-81",
  "+55 (82) 99999-0000",
  "SINTETICO@EXAMPLE.TEST",
  "A0000000-0000-4000-8000-000000000ABC",
])("chave DICT %s é normalizada antes da máscara", async (pixKey) => {
  const { api, sale, request } = await paidCancellation("pix");
  await api.withdrawRequest(request.id);
  const current = await api.get(sale.id);
  const next = await api.createRequest(sale.id, {
    kind: "cancellation",
    version: current.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    refundPlan: [{ paymentId: sale.payments[0]!.id, method: "pix", amount: "50" }],
    pixKey,
    reason: "Cancelar unidade",
  });
  expect(C.isPixKey(C.normalizePixKey(pixKey))).toBe(true);
  await createSalesMock(manager()).approveRequest(next.id, { saleVersion: next.saleVersion });
  expect((await api.get(sale.id)).refunds[0]!.pixKeyMasked).toBe(`•••• ${C.normalizePixKey(pixKey).slice(-4)}`);
});

it("cancelamento direto após troca preserva os valores originais dos itens no relatório", async () => {
  getCommerceStore(admin()).sales = [];
  const api = createSalesMock(reception());
  const sale = await confirmed(reception(), { saleDiscount: { kind: "percent", value: "5" } });
  const exchanged = await api.exchange(sale.id, {
    version: sale.version,
    cancel: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    add: [{ itemKind: "service", itemId: cid(500), quantity: 1 }],
    reason: "Troca de serviço antes do pagamento",
  });
  expect(exchanged.total).toBe("97.50");
  await api.cancel(sale.id, { version: exchanged.version, reason: "Desistência após troca" });
  expect(await createSalesMock(manager()).summary(query("cancellations"))).toMatchObject({
    total: "145.00",
    rows: [{ count: 1, total: "145.00" }],
  });
});
