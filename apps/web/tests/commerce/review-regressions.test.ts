import { beforeEach, afterEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createCashMock } from "@/mocks/commerce/cash";
import { getCommerceStore, commerceMockControls, fail, balance } from "@/mocks/commerce/store";
import { settlementDate } from "@/mocks/commerce/sale-rules";
import { supplyId } from "@/mocks/supplies/store";
import { admin, reception, manager, reset, input, payer, confirmed, invariants, cid } from "./fixtures";
beforeEach(reset);
afterEach(invariants);

it("pedido guarda a versão: pagar saldo é permitido e torna a aprovação desatualizada", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const request = await api.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    refundPlan: [],
    reason: "Reduzir pedido",
  });
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  expect(paid.version).toBeGreaterThan(request.saleVersion);
  const reviewer = createSalesMock(manager());
  expect((await reviewer.requests({ unitId: sale.unitId })).items.find((r) => r.id === request.id)?.saleVersion).toBe(
    sale.version,
  );
  for (const saleVersion of [request.saleVersion, paid.version])
    await expect(reviewer.approveRequest(request.id, { saleVersion })).rejects.toMatchObject({
      code: "resource.version_conflict",
    });
  await reviewer.rejectRequest(request.id, { reason: "Pagamento posterior: faça novo pedido" });
});
it("troca de beneficiário não bloqueia por pedido pendente", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed(reception(), {
    items: [
      { itemKind: "vaccine", itemId: supplyId(1), beneficiaryPersonId: payer().id, quantity: 2, intent: "scheduled" },
    ],
  });
  const request = await api.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    refundPlan: [],
    reason: "Uma dose",
  });
  const entitlement = (await api.entitlements({ unitId: sale.unitId, saleId: sale.id })).items[0]!;
  await expect(
    api.changeBeneficiary(entitlement.id, { beneficiaryPersonId: payer().id, reason: "Confirmar responsável" }),
  ).resolves.toMatchObject({ id: entitlement.id });
  await expect(
    createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion }),
  ).rejects.toMatchObject({ code: "resource.version_conflict" });
});
it("troca calcula alçada apenas dos itens novos, inclusive novos itens gratuitos", async () => {
  const api = createSalesMock(reception());
  let sale = await confirmed(reception(), { saleDiscount: { kind: "percent", value: "15" } });
  await createSalesMock(manager()).approveRequest(sale.requests[0]!.id, { saleVersion: sale.version });
  sale = await api.get(sale.id);
  sale = await api.exchange(sale.id, {
    version: sale.version,
    cancel: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    add: [{ itemKind: "service", itemId: cid(500), quantity: 1 }],
    reason: "Novo item sem desconto",
  });
  expect(sale.total).toBe("92.50");
  await expect(
    api.exchange(sale.id, {
      version: sale.version,
      cancel: [{ itemId: sale.items[1]!.id, quantity: 1 }],
      add: [{ itemKind: "service", itemId: cid(500), quantity: 1, discount: { kind: "percent", value: "100" } }],
      reason: "Novo item grátis",
    }),
  ).rejects.toMatchObject({ code: "sale.over_discount_limit" });
});
it.each(["pix", "debit_card"] as const)("correção libera comprovante %s para relançamento", async (method) => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const payment: C.SalePaymentCreateRequest =
    method === "pix"
      ? { method, amount: "50", pixE2eId: `E${"8".repeat(31)}` }
      : { method, amount: "50", nsu: "REUSE001", acquirerId: cid(450), cardBrand: "visa" };
  const paid = await api.pay(sale.id, payment);
  const request = await api.createRequest(sale.id, {
    kind: "payment_correction",
    version: paid.version,
    paymentId: paid.payments[0]!.id,
    reason: "Erro no valor",
  });
  await createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion });
  expect((await api.pay(sale.id, payment)).paidTotal).toBe("50.00");
});
it("NSU é único por adquirente e dia", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const payment = {
    method: "debit_card" as const,
    amount: "10",
    nsu: "SAME001",
    acquirerId: cid(450),
    cardBrand: "visa" as const,
  };
  await api.pay(sale.id, payment);
  const db = getCommerceStore(admin());
  db.acquirers.push({ ...structuredClone(db.acquirers[0]!), id: cid(999), name: "Outra adquirente" });
  await expect(api.pay(sale.id, { ...payment, acquirerId: cid(999) })).resolves.toHaveProperty("paidTotal", "20.00");
  commerceMockControls.now = "2026-11-15T15:00:00Z";
  const cash = createCashMock(reception());
  const current = (await cash.current({ unitId: sale.unitId })).session!;
  await cash.submit(current.id, { version: current.version, countedAmount: "300" });
  await cash.open({ unitId: sale.unitId, registerId: cid(102), countedAmount: "0" });
  await expect(api.pay(sale.id, payment)).resolves.toHaveProperty("paidTotal", "30.00");
});
it("autoaprovação da correção é recusada mesmo com sales.approve", async () => {
  const api = createSalesMock(admin());
  await createCashMock(admin()).open({ unitId: admin().activeUnitId!, registerId: cid(102), countedAmount: "0" });
  const sale = await confirmed(admin());
  const paid = await api.pay(sale.id, { method: "cash", amount: "10", tendered: "10" });
  const req = await api.createRequest(sale.id, {
    kind: "payment_correction",
    version: paid.version,
    paymentId: paid.payments[0]!.id,
    reason: "Pagamento incorreto",
  });
  await expect(api.approveRequest(req.id, { saleVersion: req.saleVersion })).rejects.toMatchObject({
    code: "sale.self_approval",
  });
});
it("cancelamento direto recusa pedido pendente e aceita pagamento corrigido", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await api.pay(sale.id, { method: "cash", amount: "10", tendered: "10" });
  const req = await api.createRequest(sale.id, {
    kind: "payment_correction",
    version: paid.version,
    paymentId: paid.payments[0]!.id,
    reason: "Pagamento incorreto",
  });
  await expect(api.cancel(sale.id, { version: paid.version, reason: "Desistência" })).rejects.toMatchObject({
    code: "sale.invalid_transition",
  });
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: req.saleVersion });
  const current = await api.get(sale.id);
  expect(
    await createSalesMock(manager()).cancel(sale.id, { version: current.version, reason: "Desistência" }),
  ).toHaveProperty("status", "cancelled");
});
it("erros de desconto, beneficiário, taxa, conta e plano usam os caminhos da API", async () => {
  const api = createSalesMock(reception());
  const error = (path: string, code = "validation_failed") => ({
    code,
    problem: { errors: [expect.objectContaining({ path })] },
  });
  await expect(
    api.create(
      input({
        items: [{ itemKind: "service", itemId: cid(500), quantity: 1, discount: { kind: "amount", value: "51" } }],
      }),
    ),
  ).rejects.toMatchObject(error("items.0.discount"));
  await expect(api.create(input({ saleDiscount: { kind: "amount", value: "101" } }))).rejects.toMatchObject(
    error("saleDiscount"),
  );
  const person = payer();
  person.isPatient = false;
  await expect(
    api.create(
      input({
        items: [
          {
            itemKind: "vaccine",
            itemId: supplyId(1),
            beneficiaryPersonId: person.id,
            quantity: 1,
            intent: "scheduled",
          },
        ],
      }),
    ),
  ).rejects.toMatchObject(error("items.0.beneficiaryPersonId", "sale.beneficiary_required"));
  person.isPatient = true;
  const sale = await confirmed();
  const db = getCommerceStore(admin());
  db.acquirers[0]!.feeRules = [];
  await expect(
    api.pay(sale.id, { method: "debit_card", amount: "1", acquirerId: cid(450), nsu: "NOTAX01", cardBrand: "visa" }),
  ).rejects.toMatchObject(error("acquirerId"));
  await expect(
    api.pay(sale.id, {
      method: "credit_card",
      amount: "1",
      acquirerId: cid(450),
      nsu: "NOTAX01",
      cardBrand: "visa",
      cardMode: "credit",
      installments: 1,
    }),
  ).rejects.toMatchObject(error("installments"));
  db.settings.find((s) => s.unitId === sale.unitId)!.receivingAccount = null;
  await expect(api.pay(sale.id, { method: "bank_transfer", amount: "1" })).rejects.toMatchObject(error("method"));
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  await expect(
    api.createRequest(sale.id, {
      kind: "cancellation",
      version: paid.version,
      items: [{ itemId: paid.items[0]!.id, quantity: 2 }],
      refundPlan: [{ paymentId: paid.payments[0]!.id, method: "card_reversal", amount: "100" }],
      reason: "Forma errada",
    }),
  ).rejects.toMatchObject(error("refundPlan.0.method"));
  try {
    fail("sale.payment_exceeds_balance");
  } catch (e) {
    expect(e).toMatchObject(error("amount", "sale.payment_exceeds_balance"));
  }
});
it("recibos preservam data e operador originais e exigem sales.write", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  const req = await api.createRequest(sale.id, {
    kind: "cancellation",
    version: paid.version,
    items: [{ itemId: paid.items[0]!.id, quantity: 1 }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: "50" }],
    reason: "Uma dose",
  });
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: req.saleVersion });
  const refund = (await api.get(sale.id)).refunds[0]!;
  const executed = await api.executeRefund(refund.id, {});
  commerceMockControls.now = "2026-11-15T15:00:00Z";
  const reader = createSalesMock(getMockSession("auditor"));
  await expect(reader.printPaymentReceipt(sale.id, paid.payments[0]!.id)).rejects.toMatchObject({
    code: "access.forbidden",
  });
  await expect(reader.printRefundReceipt(refund.id)).rejects.toMatchObject({ code: "access.forbidden" });
  expect(await api.printPaymentReceipt(sale.id, paid.payments[0]!.id)).toMatchObject({
    items: [{ quantity: 1, total: "50.00" }],
    issuedAt: paid.payments[0]!.received.at,
    operatorName: reception().user.name,
  });
  expect(await api.printRefundReceipt(refund.id)).toMatchObject({
    issuedAt: executed.executed!.at,
    operatorName: reception().user.name,
    items: [{ quantity: 1 }],
  });
});
it("autor, solicitante e aprovador não trocam forma; uma terceira pessoa pode", async () => {
  const api = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await api.pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
  const req = await createSalesMock(manager()).createRequest(sale.id, {
    kind: "cancellation",
    version: paid.version,
    items: [{ itemId: paid.items[0]!.id, quantity: 2 }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: "100" }],
    reason: "Cancelamento do gerente",
  });
  await createSalesMock(admin()).approveRequest(req.id, { saleVersion: req.saleVersion });
  const refund = (await api.get(sale.id)).refunds[0]!;
  const input = { method: "pix" as const, pixKey: "sintetico@example.test", reason: "Troca da devolução" };
  const author = reception();
  author.permissions.push("sales.approve");
  for (const session of [author, manager(), admin()])
    await expect(createSalesMock(session).rerouteRefund(refund.id, input)).rejects.toMatchObject({
      code: "sale.self_approval",
    });
  const third = { ...admin(), user: { ...admin().user, id: cid(998) } };
  const rerouted = await createSalesMock(third).rerouteRefund(refund.id, input);
  expect(rerouted.status).toBe("pending");
  const cash = await createSalesMock(third).rerouteRefund(rerouted.id, {
    method: "cash",
    reason: "Cliente voltou ao caixa",
  });
  expect(cash.pixKeyMasked).toBeNull();
});
it("fila sem sales.approve é vazia", async () => {
  expect(
    await createSalesMock(reception()).requests({ unitId: reception().activeUnitId!, awaitingMyApproval: "true" }),
  ).toEqual({ items: [], nextCursor: null });
});
it.each([
  ["2026-02-16", "2026-02-18"],
  ["2026-02-17", "2026-02-18"],
  ["2026-06-04", "2026-06-05"],
])("previsão bancária pula %s", (from, to) => {
  expect(settlementDate(from!, 0)).toBe(to);
});
it("sessão submetida permite outro caixa e pagamento usa a sessão aberta", async () => {
  const s = reception(),
    cash = createCashMock(s);
  await cash.submit(cid(600), {
    version: (await cash.current({ unitId: s.activeUnitId! })).session!.version,
    countedAmount: "0",
  });
  const opened = await cash.open({ unitId: s.activeUnitId!, registerId: cid(102), countedAmount: "0" });
  expect((await cash.current({ unitId: s.activeUnitId! })).session?.id).toBe(opened.id);
  const sale = await confirmed();
  expect(
    (await createSalesMock(s).pay(sale.id, { method: "cash", amount: "10", tendered: "10" })).payments[0]!.sessionId,
  ).toBe(opened.id);
});
it("fechar à força recusa sessão submetida e não sobrescreve contagem", async () => {
  const cash = createCashMock(reception());
  const submitted = await cash.submit(cid(600), {
    version: (await cash.current({ unitId: reception().activeUnitId! })).session!.version,
    countedAmount: "290",
  });
  await expect(
    createCashMock(manager()).forceClose(submitted.id, {
      version: submitted.version,
      countedAmount: "300",
      note: "Contagem forçada",
    }),
  ).rejects.toMatchObject({ code: "cash.session_not_open" });
  expect((await createCashMock(manager()).session(submitted.id)).closingCounted).toBe("290.00");
});
it("revisão da abertura conserva as duas contagens e diferença original", async () => {
  const cash = createCashMock(admin());
  const opened = await cash.open({ unitId: admin().activeUnitId!, registerId: cid(102), countedAmount: "10" });
  await createCashMock(manager()).reviewOpening(opened.id, {
    version: opened.version,
    countedAmount: "12",
    note: "Recontagem",
  });
  const row = getCommerceStore(admin()).sessions.find((s) => s.id === opened.id)!;
  expect(row).toMatchObject({ openingCounted: "10.00", openingReviewedCounted: "12.00", openingDifference: "10.00" });
  expect(balance(getCommerceStore(admin()), cid(102))).toBe(1200n);
});
it("Financeiro lê sessões, relatório e recebe sangria, mas não confere sua sessão", async () => {
  const s = getMockSession("financeiro"),
    cash = createCashMock(s);
  expect((await cash.sessions({ unitId: s.activeUnitId! })).items.length).toBeGreaterThan(0);
  await expect(cash.report(cid(600))).rejects.toMatchObject({ code: "cash.session_active" });
  const current = (await createCashMock(reception()).current({ unitId: s.activeUnitId! })).session!;
  await createCashMock(reception()).submit(current.id, { version: current.version, countedAmount: "290" });
  expect((await cash.report(cid(600))).session.id).toBe(cid(600));
  const transfer = (await cash.transfers({ unitId: s.activeUnitId!, status: "pending_receipt" })).items[0]!;
  await expect(cash.receiveTransfer(transfer.id, { receivedAmount: transfer.amount })).resolves.toHaveProperty(
    "status",
    "done",
  );
  getCommerceStore(admin()).sessions.find((r) => r.id === cid(600))!.operator.userId = s.user.id;
  expect((await cash.sessions({ unitId: s.activeUnitId! })).items.some((r) => r.id === cid(600))).toBe(false);
  await expect(cash.report(cid(600))).rejects.toMatchObject({ code: "cash.self_confirmation" });
});
it("novo estorno após baixa não cancela débito do adquirente de uma devolução anterior", async () => {
  const api = createSalesMock(reception());
  const draft = await confirmed();
  let sale = await api.pay(draft.id, {
    method: "credit_card",
    amount: "100",
    acquirerId: cid(450),
    cardBrand: "visa",
    nsu: "SETTLED01",
    cardMode: "credit",
    installments: 1,
  });
  const db = getCommerceStore(admin());
  for (let n = 0; n < 2; n++) {
    const req = await api.createRequest(sale.id, {
      kind: "cancellation",
      version: sale.version,
      items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      refundPlan: [{ paymentId: sale.payments[0]!.id, method: "card_reversal", amount: "50" }],
      reason: "Uma unidade cancelada",
    });
    await createSalesMock(manager()).approveRequest(req.id, { saleVersion: req.saleVersion });
    sale = await api.get(sale.id);
    await api.executeRefund(sale.refunds.at(-1)!.id, { reversalNsu: `SETTLEDREV${n}` });
    for (const t of db.titles.filter((t) => t.paymentId === sale.payments[0]!.id && t.origin === "card")) {
      t.status = "settled";
      t.remaining = "0.00";
    }
    sale = await api.get(sale.id);
  }
  expect(
    db.titles
      .filter((t) => t.paymentId === sale.payments[0]!.id && t.origin === "acquirer_debit")
      .map((t) => [t.gross, t.status]),
  ).toEqual([
    ["50.00", "open"],
    ["50.00", "open"],
  ]);
});
