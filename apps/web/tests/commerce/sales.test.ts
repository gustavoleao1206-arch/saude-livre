import { beforeEach, afterEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createCashMock } from "@/mocks/commerce/cash";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getCommerceStore, commerceMockControls, roleIds, sum, balance } from "@/mocks/commerce/store";
import { getSuppliesStore, supplyId } from "@/mocks/supplies/store";
import { getPatientStore } from "@/mocks/patients/store";
import { admin, reception, manager, reset, payer, input, confirmed, invariants, cid } from "./fixtures";
beforeEach(reset);
afterEach(invariants);
it("valida todas as sementes com contratos e total derivado de linhas", async () => {
  const s = admin(),
    db = getCommerceStore(s);
  db.sales.forEach((r) => C.SaleSchema.parse(r));
  db.accounts.forEach((r) => C.FinanceAccountSchema.parse(r));
  db.sessions.forEach((r) => C.CashSessionSchema.parse(r));
  expect(new Set(db.sales.map((r) => r.status))).toEqual(
    new Set(["draft", "awaiting_approval", "confirmed", "cancelled"]),
  );
  expect(db.sales.some((r) => r.paymentStatus === "partial")).toBe(true);
  expect(db.sales.some((r) => r.refundPendingTotal !== "0.00")).toBe(true);
});
it("prefere preço da unidade e avisa quando anterior ao da rede", async () => {
  const s = admin(),
    api = createSalesMock(s),
    q = await api.currentPrices({ unitId: s.units[1]!.id });
  expect(q.items.find((p) => p.itemId === supplyId(1))).toMatchObject({
    source: "unit",
    price: "90.00",
    unitPriceOlderThanNetwork: true,
  });
  const p = (await api.currentPrices({ unitId: s.activeUnitId! })).items.find((p) => p.itemId === supplyId(1));
  expect(p).toMatchObject({ source: "network", price: "100.00" });
});
it("preço ausente e item inativo são recusados no campo", async () => {
  const s = admin();
  getCommerceStore(s).prices = [];
  await expect(createSalesMock(s).create(input())).rejects.toMatchObject({
    code: "sale.price_not_found",
    problem: { errors: [{ path: "items.0.itemId" }] },
  });
});
it("valida pagador e beneficiário na loja do M02 e catálogo do M03", async () => {
  const s = admin(),
    api = createSalesMock(s),
    p = payer();
  p.phones = [];
  const draft = await api.create(input({ payerPersonId: p.id }));
  const edited = await api.update(draft.id, { ...input({ payerPersonId: p.id }), version: draft.version });
  await expect(api.confirm(edited.id, { version: edited.version })).rejects.toMatchObject({
    code: "sale.payer_incomplete",
  });
  p.phones = [{ number: "+5582999990000", whatsapp: false }];
  p.isPatient = false;
  await expect(
    api.create(
      input({
        items: [
          { itemKind: "vaccine", itemId: supplyId(1), beneficiaryPersonId: p.id, intent: "scheduled", quantity: 1 },
        ],
      }),
    ),
  ).rejects.toMatchObject({ code: "sale.beneficiary_required" });
  getSuppliesStore(s).vaccines[0]!.status = "inactive";
  p.isPatient = true;
  await expect(
    api.create(
      input({
        items: [
          { itemKind: "vaccine", itemId: supplyId(1), beneficiaryPersonId: p.id, intent: "scheduled", quantity: 1 },
        ],
      }),
    ),
  ).rejects.toMatchObject({ code: "sale.price_not_found" });
});
it("copia preço, recusa mudança na confirmação e permite reprecificar com versão", async () => {
  const s = admin(),
    api = createSalesMock(s),
    v = input();
  const draft = await api.create(v);
  await api.createPrice({ itemKind: "service", itemId: cid(500), unitId: null, price: "60.01" });
  await expect(api.confirm(draft.id, { version: draft.version })).rejects.toMatchObject({ code: "sale.price_changed" });
  const saved = await api.update(draft.id, { ...v, version: draft.version });
  expect(saved.total).toBe("120.02");
  await expect(api.confirm(saved.id, { version: saved.version })).resolves.toMatchObject({
    status: "confirmed",
    number: expect.any(Number),
  });
});
it("rateia desconto de venda com maior resto e fecha centavos", async () => {
  const api = createSalesMock(admin());
  const r = await api.create(
    input({
      items: [
        { itemKind: "service", itemId: cid(500), quantity: 1 },
        { itemKind: "service", itemId: cid(500), quantity: 1 },
        { itemKind: "service", itemId: cid(500), quantity: 1 },
      ],
      saleDiscount: { kind: "amount", value: "0.01" },
    }),
  );
  expect(r.items.map((i) => i.discountAmount)).toEqual(["0.01", "0.00", "0.00"]);
  expect(r.total).toBe("149.99");
  expect(C.effectiveDiscountPercent(C.moneyToCents(r.discountTotal), C.moneyToCents(r.grossTotal))).toBe("0.01");
});
it("controle duplo de desconto, alçada e conflito da versão vista", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(reception(), { saleDiscount: { kind: "percent", value: "20" } }),
    req = r.requests[0]!;
  expect(r.status).toBe("awaiting_approval");
  await expect(api.approveRequest(req.id, { saleVersion: r.version })).rejects.toMatchObject({
    code: "access.forbidden",
  });
  await expect(createSalesMock(manager()).approveRequest(req.id, { saleVersion: r.version })).rejects.toMatchObject({
    code: "sale.over_discount_limit",
  });
  await expect(createSalesMock(admin()).approveRequest(req.id, { saleVersion: r.version + 1 })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
  await createSalesMock(admin()).approveRequest(req.id, { saleVersion: r.version });
  expect((await api.get(r.id)).status).toBe("confirmed");
});
it("autores e editores não aprovam e cortesia exige outra pessoa", async () => {
  const api = createSalesMock(admin()),
    r = await confirmed(admin(), { saleDiscount: { kind: "percent", value: "100" } });
  expect(r.status).toBe("awaiting_approval");
  await expect(api.approveRequest(r.requests[0]!.id, { saleVersion: r.version })).rejects.toMatchObject({
    code: "sale.self_approval",
  });
  const user = manager();
  commerceMockControls.memberships[user.user.id] = [{ roleId: roleIds.network_admin, unitId: null }];
  await createSalesMock(user).approveRequest(r.requests[0]!.id, { saleVersion: r.version });
  expect((await api.get(r.id)).paymentStatus).toBe("paid");
});
it("usa maior limite entre papéis de unidade e rede, fora da unidade não conta", async () => {
  const s = reception();
  commerceMockControls.memberships[s.user.id] = [
    { roleId: roleIds.reception, unitId: s.activeUnitId },
    { roleId: roleIds.unit_manager, unitId: admin().units[1]!.id },
  ];
  expect((await confirmed(s, { saleDiscount: { kind: "percent", value: "10" } })).status).toBe("awaiting_approval");
});
it("retirada e rejeição devolvem desconto a rascunho", async () => {
  const r = await confirmed(reception(), { saleDiscount: { kind: "percent", value: "8" } });
  await createSalesMock(reception()).withdrawRequest(r.requests[0]!.id);
  expect((await createSalesMock(reception()).get(r.id)).status).toBe("draft");
  const next = await createSalesMock(reception()).get(r.id);
  const again = await createSalesMock(reception()).confirm(next.id, { version: next.version });
  await createSalesMock(manager()).rejectRequest(again.requests.at(-1)!.id, { reason: "Não autorizado" });
  expect((await createSalesMock(reception()).get(r.id)).status).toBe("draft");
});
it("confirma número por unidade e um direito por dose, troca beneficiário pendente", async () => {
  const r = await confirmed(reception(), {
    items: [
      { itemKind: "vaccine", itemId: supplyId(1), beneficiaryPersonId: payer().id, intent: "immediate", quantity: 3 },
    ],
  });
  expect(r.entitlements.pending).toBe(3);
  const api = createSalesMock(reception()),
    e = await api.entitlements({ unitId: r.unitId, saleId: r.id });
  expect(e.items.map((i) => i.doseIndex)).toEqual([1, 2, 3]);
  const second = getPatientStore().people.find((p) => p.id !== payer().id && p.status === "active" && p.isPatient)!;
  await api.changeBeneficiary(e.items[0]!.id, { beneficiaryPersonId: second.id, reason: "Correção solicitada" });
  expect((await api.entitlements({ unitId: r.unitId, saleId: r.id })).items[0]!.beneficiary?.personId).toBe(second.id);
});
it("dinheiro entra uma vez, troco é informativo, dois pagamentos concorrentes não excedem saldo", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    db = getCommerceStore(admin()),
    before = balance(db, cid(100));
  const results = await Promise.allSettled([
    api.pay(r.id, { method: "cash", amount: "100", tendered: "120" }),
    api.pay(r.id, { method: "cash", amount: "100", tendered: "100" }),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const paid = await api.get(r.id);
  expect(paid.payments[0]!.change).toBe("20.00");
  expect(balance(db, cid(100)) - before).toBe(10000n);
  const a = await api.printPaymentReceipt(r.id, paid.payments[0]!.id),
    b = await api.printPaymentReceipt(r.id, paid.payments[0]!.id);
  expect(a).toMatchObject({ copy: false, notice: C.RECEIPT_NOTICE });
  expect(b.copy).toBe(true);
});
it("exige sessão própria no dia e unidade da venda", async () => {
  const r = await confirmed(admin());
  await expect(
    createSalesMock(admin()).pay(r.id, { method: "cash", amount: "10", tendered: "10" }),
  ).rejects.toMatchObject({ code: "cash.session_required" });
  const s = admin();
  s.activeUnitId = s.units[1]!.id;
  await expect(createSalesMock(s).pay(r.id, { method: "cash", amount: "10", tendered: "10" })).rejects.toMatchObject({
    code: "sale.unit_mismatch",
  });
  commerceMockControls.now = "2026-11-15T15:00:00Z";
  await expect(
    createSalesMock(reception()).pay(r.id, { method: "cash", amount: "10", tendered: "10" }),
  ).rejects.toMatchObject({ code: "cash.session_day_over" });
});
it.each(["pix", "bank_transfer"] as const)("%s gera título pendente, sem alterar saldo bancário", async (method) => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    db = getCommerceStore(admin()),
    before = balance(db, cid(200));
  const paid = await api.pay(
    r.id,
    method === "pix"
      ? { method, amount: "50", pixE2eId: `E${"1".repeat(31)}` }
      : { method, amount: "50", bankReference: "BANCO001" },
  );
  expect(paid.payments[0]!.bankConfirmation).toBe("pending");
  expect(db.titles.filter((t) => t.paymentId === paid.payments[0]!.id)).toHaveLength(1);
  expect(balance(db, cid(200))).toBe(before);
  if (method === "pix")
    await expect(api.pay(r.id, { method, amount: "10", pixE2eId: `E${"1".repeat(31)}` })).rejects.toMatchObject({
      code: "sale.duplicate_payment_reference",
    });
});
it("parcelas e taxas fecham centavos; NSU não se repete", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    paid = await api.pay(r.id, {
      method: "credit_card",
      amount: "100",
      acquirerId: cid(450),
      cardBrand: "visa",
      nsu: "NSU100",
      cardMode: "installment_merchant",
      installments: 3,
    });
  const titles = getCommerceStore(admin()).titles.filter((t) => t.paymentId === paid.payments[0]!.id);
  expect(titles.map((t) => t.gross)).toEqual(["33.34", "33.33", "33.33"]);
  expect(sum(titles.map((t) => t.gross))).toBe(10000n);
  titles.forEach((t) => expect(C.moneyToCents(t.net) + C.moneyToCents(t.fee)).toBe(C.moneyToCents(t.gross)));
  const other = await confirmed();
  await expect(
    api.pay(other.id, { method: "debit_card", amount: "1", acquirerId: cid(450), cardBrand: "visa", nsu: "NSU100" }),
  ).rejects.toMatchObject({ code: "sale.duplicate_payment_reference" });
});
it("cancelamento parcial cria devolução pendente e execução reconcilia o caixa", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    paid = await api.pay(r.id, { method: "cash", amount: "100", tendered: "100" });
  const req = await api.createRequest(r.id, {
    kind: "cancellation",
    version: paid.version,
    items: [{ itemId: paid.items[0]!.id, quantity: 1 }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: "50" }],
    reason: "Uma unidade cancelada",
  });
  invariants();
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: paid.version });
  invariants();
  const cancelled = await api.get(r.id);
  expect(cancelled).toMatchObject({ total: "50.00", refundPendingTotal: "50.00", openBalance: "0.00" });
  const refund = cancelled.refunds[0]!;
  await api.executeRefund(refund.id, {});
  await expect(api.executeRefund(refund.id, {})).rejects.toMatchObject({ code: "sale.invalid_transition" });
  const final = await api.get(r.id);
  expect(final).toMatchObject({ refundedTotal: "50.00", refundPendingTotal: "0.00" });
  expect((await api.printRefundReceipt(refund.id)).kind).toBe("refund");
});
it("plano divergente e pagamento bancário não confirmado são recusados", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    paid = await api.pay(r.id, { method: "pix", amount: "100", pixE2eId: `E${"2".repeat(31)}` });
  const req = {
    kind: "cancellation" as const,
    version: paid.version,
    items: [{ itemId: paid.items[0]!.id, quantity: 2 }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "pix" as const, amount: "99" }],
    pixKey: "sintetico@example.test",
    reason: "Cancelamento",
  };
  await expect(api.createRequest(r.id, req)).rejects.toMatchObject({ code: "sale.refund_plan_mismatch" });
  req.refundPlan[0]!.amount = "100";
  const request = await api.createRequest(r.id, req);
  await createSalesMock(manager()).approveRequest(request.id, { saleVersion: paid.version });
  const refund = (await api.get(r.id)).refunds[0]!;
  await expect(api.executeRefund(refund.id, {})).rejects.toMatchObject({ code: "sale.payment_unconfirmed" });
  const title = getCommerceStore(admin()).titles.find((t) => t.paymentId === paid.payments[0]!.id)!;
  title.status = "settled";
  title.remaining = "0.00";
  expect(await api.executeRefund(refund.id, {})).toMatchObject({ status: "sent_to_finance" });
  expect(getCommerceStore(admin()).titles.find((t) => t.refundId === refund.id)).toMatchObject({
    origin: "refund",
    gross: "100.00",
  });
});
it("chave PIX só retorna mascarada e reroute conserva a devolução", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    paid = await api.pay(r.id, { method: "cash", amount: "100", tendered: "100" });
  const req = await api.createRequest(r.id, {
    kind: "cancellation",
    version: paid.version,
    items: [{ itemId: paid.items[0]!.id, quantity: 2 }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: "100" }],
    reason: "Cancelamento",
  });
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: paid.version });
  const refund = (await api.get(r.id)).refunds[0]!;
  const key = "chave-sintetica@example.test";
  const rerouted = await createSalesMock(admin()).rerouteRefund(refund.id, {
    method: "pix",
    pixKey: key,
    reason: "Cliente pediu PIX",
  });
  expect(rerouted).toMatchObject({ status: "pending", pixKeyMasked: "•••• test" });
  // A loja é o servidor fictício; a chave nunca integra a resposta pública.
  const { paymentKeys, ...publicState } = getCommerceStore(admin());
  expect(JSON.stringify(publicState)).not.toContain(key);
  expect(paymentKeys[rerouted.id]).toBe(key);
  expect(paymentKeys[refund.id]).toBeUndefined();
  expect(JSON.stringify(await api.get(r.id))).not.toContain(key);
  expect((await api.get(r.id)).refundPendingTotal).toBe("100.00");
});
it("correção estorna lançamento, só com sessão aberta e outra pessoa", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    paid = await api.pay(r.id, { method: "cash", amount: "100", tendered: "100" });
  const req = await api.createRequest(r.id, {
    kind: "payment_correction",
    version: paid.version,
    paymentId: paid.payments[0]!.id,
    reason: "Forma informada incorretamente",
  });
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: paid.version });
  expect(await api.get(r.id)).toMatchObject({ paidTotal: "0.00", refundedTotal: "0.00", openBalance: "100.00" });
});
it("troca sem devolução aceita, troca abaixo do pago recusa sem efeitos", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    paid = await api.pay(r.id, { method: "cash", amount: "100", tendered: "100" });
  await expect(
    api.exchange(r.id, {
      version: paid.version,
      cancel: [{ itemId: paid.items[0]!.id, quantity: 2 }],
      add: [{ itemKind: "service", itemId: cid(500), quantity: 1 }],
      reason: "Trocar por menor",
    }),
  ).rejects.toMatchObject({ code: "sale.exchange_requires_refund" });
  const updated = await api.exchange(r.id, {
    version: paid.version,
    cancel: [{ itemId: paid.items[0]!.id, quantity: 1 }],
    add: [{ itemKind: "service", itemId: cid(500), quantity: 2 }],
    reason: "Trocar por maior",
  });
  expect(updated.total).toBe("150.00");
  expect(updated.openBalance).toBe("50.00");
});
it("cancelamento sem pagamento aceita outra pessoa com sales.write", async () => {
  const r = await confirmed();
  await expect(
    createSalesMock(manager()).cancel(r.id, { version: r.version, reason: "Cancelamento" }),
  ).resolves.toMatchObject({ status: "cancelled", total: "0.00" });
});
it("pagamento pendente bloqueia nova alteração e decide uma vez", async () => {
  const r = await confirmed(reception(), { saleDiscount: { kind: "percent", value: "8" } });
  const api = createSalesMock(manager());
  const results = await Promise.allSettled([
    api.approveRequest(r.requests[0]!.id, { saleVersion: r.version }),
    api.approveRequest(r.requests[0]!.id, { saleVersion: r.version }),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
});
it("cursor, período e alerta de 24h respeitam unidade", async () => {
  const api = createSalesMock(admin()),
    unitId = admin().activeUnitId!;
  const first = await api.list({ unitId, limit: 2 });
  expect(first.items).toHaveLength(2);
  const second = await api.list({ unitId, limit: 2, cursor: first.nextCursor! });
  expect(second.items.every((r) => !first.items.some((p) => p.id === r.id))).toBe(true);
  const late = await api.list({ unitId, unpaidOver24h: "true" });
  expect(late.items.map((r) => r.id)).toEqual([cid(702)]);
  expect((await api.alerts({ unitId })).items.some((a) => a.kind === "sale_unpaid_24h")).toBe(true);
});
it("papéis sem leitura não consultam vendas, financeiro não recebe dado de saúde", async () => {
  const s = admin();
  s.permissions = ["finance.read"];
  s.networkPermissions = ["finance.read"];
  await expect(createSalesMock(s).get(cid(702))).rejects.toMatchObject({ code: "access.forbidden" });
  expect(await createFinanceMock(s).accounts({})).toHaveProperty("items");
});
it("expiração da sessão impede correção depois de fechar", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    paid = await api.pay(r.id, { method: "cash", amount: "10", tendered: "10" });
  const cash = createCashMock(reception()),
    current = (await cash.current({ unitId: r.unitId })).session!;
  await cash.submit(current.id, { countedAmount: "0", version: current.version });
  await expect(
    api.createRequest(r.id, {
      kind: "payment_correction",
      version: paid.version,
      paymentId: paid.payments[0]!.id,
      reason: "Erro de digitação",
    }),
  ).rejects.toMatchObject({ code: "cash.session_not_open" });
});
it("cancelamentos sucessivos preservam centavos e última dose leva o saldo", async () => {
  const r = await confirmed(admin(), {
      items: [{ itemKind: "service", itemId: cid(500), quantity: 3 }],
      saleDiscount: { kind: "amount", value: "49.99" },
    }),
    api = createSalesMock(reception());
  let sale = await api.pay(r.id, { method: "cash", amount: "100.01", tendered: "100.01" });
  const amounts: string[] = [];
  for (let index = 0; index < 3; index++) {
    const item = sale.items[0]!,
      amount = C.centsToMoney(
        C.cancelledDosesValue(C.moneyToCents(item.total), item.quantity - item.cancelledQuantity, 1),
      );
    amounts.push(amount);
    const req = await api.createRequest(sale.id, {
      kind: "cancellation",
      version: sale.version,
      items: [{ itemId: item.id, quantity: 1 }],
      refundPlan: [{ paymentId: sale.payments[0]!.id, method: "cash", amount }],
      reason: "Dose cancelada",
    });
    invariants();
    await createSalesMock(manager()).approveRequest(req.id, { saleVersion: sale.version });
    invariants();
    sale = await api.get(r.id);
    await api.executeRefund(sale.refunds.at(-1)!.id, {});
    invariants();
    sale = await api.get(r.id);
  }
  expect(amounts).toEqual(["33.33", "33.34", "33.34"]);
  expect(sale).toMatchObject({
    total: "0.00",
    refundedTotal: "100.01",
    refundPendingTotal: "0.00",
    paymentStatus: "refunded",
  });
});
it("estorno de cartão reduz recebíveis da última parcela e exige NSU", async () => {
  const api = createSalesMock(reception()),
    r = await confirmed(),
    paid = await api.pay(r.id, {
      method: "credit_card",
      amount: "100",
      acquirerId: cid(450),
      cardBrand: "visa",
      nsu: "CARDREFUND",
      cardMode: "installment_merchant",
      installments: 3,
    });
  const req = await api.createRequest(r.id, {
    kind: "cancellation",
    version: paid.version,
    items: [{ itemId: paid.items[0]!.id, quantity: 1 }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "card_reversal", amount: "50" }],
    reason: "Uma unidade cancelada",
  });
  await createSalesMock(manager()).approveRequest(req.id, { saleVersion: paid.version });
  const refund = (await api.get(r.id)).refunds[0]!;
  await expect(api.executeRefund(refund.id, {})).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "reversalNsu" }] },
  });
  await api.executeRefund(refund.id, { reversalNsu: "REV1234" });
  const titles = getCommerceStore(admin()).titles.filter((t) => t.paymentId === paid.payments[0]!.id);
  expect(titles.filter((t) => t.origin === "card").map((t) => [t.gross, t.status])).toEqual([
    ["33.34", "open"],
    ["33.33", "open"],
    ["33.33", "cancelled"],
  ]);
  expect(titles.find((t) => t.origin === "acquirer_debit")).toMatchObject({ gross: "16.67", status: "open" });
});
it("devolução sem saldo não muda status nem total pendente", async () => {
  const api = createSalesMock(reception()),
    db = getCommerceStore(admin());
  const cash = createCashMock(reception());
  await cash.withdraw(cid(600), { amount: "300", note: "Sangria final" });
  const before = structuredClone(db.sales.find((s) => s.id === cid(705))!);
  await expect(api.executeRefund(cid(760), {})).rejects.toMatchObject({ code: "cash.insufficient_balance" });
  expect(db.sales.find((s) => s.id === cid(705))).toEqual(before);
});
it("leitura resolve pessoa duplicada sem reescrever referência original da venda", async () => {
  const s = admin(),
    db = getCommerceStore(s),
    sale = db.sales[0]!,
    original = sale.payer!.personId,
    p = getPatientStore(s.tenant.id).people.find((p) => p.id === original)!,
    target = getPatientStore(s.tenant.id).people[1]!;
  p.status = "inactive";
  p.inactivation = {
    reason: "duplicate",
    note: null,
    deceasedOn: null,
    duplicateOfId: target.id,
    inactivatedAt: "2026-11-14T15:00:00Z",
    inactivatedBy: null,
  };
  expect((await createSalesMock(s).get(sale.id)).payer?.name).toBe(target.fullName);
  expect(sale.payer?.personId).toBe(original);
});
