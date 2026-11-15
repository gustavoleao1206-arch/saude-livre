import { beforeEach, afterEach, expect, it } from "vitest";
import { createCashMock } from "@/mocks/commerce/cash";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { createSalesMock } from "@/mocks/commerce/sales";
import { balance, commerceMockControls, getCommerceStore } from "@/mocks/commerce/store";
import { settlementDate } from "@/mocks/commerce/sale-rules";
import { getPatientStore, patientId } from "@/mocks/patients/store";
import { supplyId } from "@/mocks/supplies/store";
import { getMockSession } from "@/mocks/session";
import { admin, reception, manager, reset, cid, confirmed, invariants, payer } from "./fixtures";

beforeEach(reset);
afterEach(invariants);
const current = async () => (await createCashMock(reception()).current({ unitId: reception().activeUnitId! })).session!;
const expense = (documentNumber: string, amount = "100") =>
  createCashMock(reception()).expense(cid(600), {
    amount,
    categoryId: cid(407),
    description: "Despesa sintética",
    documentNumber,
  });

it.each(["open", "recount"] as const)(
  "20: %s oculta esperado, diferença, relatório e saldo para todos os conferentes",
  async (status) => {
    const db = getCommerceStore(admin());
    db.sessions.find((r) => r.id === cid(600))!.status = status;
    for (const session of [admin(), manager(), getMockSession("financeiro")]) {
      const api = createCashMock(session);
      expect(await api.session(cid(600))).toMatchObject({ closingExpected: null, difference: null });
      expect(
        (await api.sessions({ unitId: session.activeUnitId! })).items.find((r) => r.id === cid(600))?.closingExpected,
      ).toBeNull();
      await expect(api.report(cid(600))).rejects.toMatchObject({ code: "cash.session_active" });
      expect((await createFinanceMock(session).account(cid(100))).balance).toBeNull();
    }
  },
);
it("20: atividade reinicia as duas horas; limite exato libera fechamento e resposta revela o resultado", async () => {
  await current();
  commerceMockControls.now = "2026-11-14T16:00:00Z";
  await expense("ATIVIDADE", "1");
  commerceMockControls.now = "2026-11-14T17:59:59Z";
  const r = await current();
  const api = createCashMock(manager());
  const input = { version: r.version, countedAmount: "298", note: "Contagem às cegas" };
  await expect(api.forceClose(r.id, input)).rejects.toMatchObject({ code: "cash.session_active" });
  commerceMockControls.now = "2026-11-14T18:00:00Z";
  expect(await api.forceClose(r.id, input)).toMatchObject({
    status: "closed",
    closingExpected: "299.00",
    closingCounted: "298.00",
    difference: "-1.00",
  });
});
it("20: virada do dia no fuso libera mesmo com movimento recente", async () => {
  commerceMockControls.now = "2026-11-15T02:59:00Z";
  const r = await current();
  commerceMockControls.now = "2026-11-15T03:01:00Z";
  expect((await current()).dayOver).toBe(true);
  expect(
    (
      await createCashMock(manager()).forceClose(r.id, {
        version: r.version,
        countedAmount: "300",
        note: "Dia anterior",
      })
    ).closeKind,
  ).toBe("forced");
});
it("21: pedido não move saldo; bloqueia fechamento, impede confirmação própria e entrega parcial; entrega única", async () => {
  const api = createCashMock(reception());
  const db = getCommerceStore(admin());
  const movements = structuredClone(db.movements);
  const r = await api.supply(cid(600), { amount: "20", note: "Fundo de troco" });
  const t = r.supplies.at(-1)!;
  expect(t).toMatchObject({ status: "pending_receipt", receivedAmount: null, received: null });
  expect(db.movements).toEqual(movements);
  await expect(api.submit(r.id, { version: r.version, countedAmount: "300" })).rejects.toMatchObject({
    code: "cash.supply_pending",
  });
  commerceMockControls.now = "2026-11-14T18:00:00Z";
  await expect(
    createCashMock(manager()).forceClose(r.id, { version: r.version, countedAmount: "300", note: "Sem movimento" }),
  ).rejects.toMatchObject({ code: "cash.supply_pending" });
  const elevated = { ...reception(), permissions: admin().permissions, networkPermissions: admin().networkPermissions };
  await expect(createCashMock(elevated).receiveTransfer(t.id, { receivedAmount: "20" })).rejects.toMatchObject({
    code: "cash.self_confirmation",
  });
  const reviewer = createCashMock(manager());
  await expect(reviewer.receiveTransfer(t.id, { receivedAmount: "10" })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "receivedAmount" }] },
  });
  expect((await createSalesMock(manager()).alerts({ unitId: r.unitId })).items).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: "cash_supply_to_confirm", refId: t.id })]),
  );
  const before = balance(db, cid(101));
  const results = await Promise.allSettled([
    reviewer.receiveTransfer(t.id, { receivedAmount: "20" }),
    reviewer.receiveTransfer(t.id, { receivedAmount: "20" }),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(balance(db, cid(101))).toBe(before - 2000n);
  expect(balance(db, cid(100))).toBe(32000n);
});
it("21: cofre insuficiente mantém pedido; recusa com nota não move dinheiro e libera fechamento", async () => {
  const api = createCashMock(reception());
  const r = await api.supply(cid(600), { amount: "99999", note: "Pedido acima do saldo" });
  const t = r.supplies.at(-1)!;
  const db = getCommerceStore(admin()),
    before = structuredClone(db);
  const reviewer = createCashMock(manager());
  await expect(reviewer.receiveTransfer(t.id, { receivedAmount: t.amount })).rejects.toMatchObject({
    code: "finance.insufficient_balance",
  });
  expect(db).toEqual(before);
  await expect(reviewer.receiveTransfer(t.id, { receivedAmount: "0" })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "note" }] },
  });
  expect(await reviewer.receiveTransfer(t.id, { receivedAmount: "0", note: "Cofre sem dinheiro" })).toMatchObject({
    status: "done",
    receivedAmount: "0.00",
    note: "Cofre sem dinheiro",
  });
  expect(db.movements).toEqual(before.movements);
  expect((await api.submit(r.id, { version: r.version, countedAmount: "300" })).status).toBe("closed");
});
it.each(["closed", "day_over"])("21: entrega recusa sessão %s, mas permite recusar o pedido", async (condition) => {
  const r = await createCashMock(reception()).supply(cid(600), { amount: "10", note: "Troco" });
  const t = r.supplies.at(-1)!;
  if (condition === "closed") getCommerceStore(admin()).sessions.find((r) => r.id === cid(600))!.status = "closed";
  else commerceMockControls.now = "2026-11-15T04:00:00Z";
  const api = createCashMock(manager());
  await expect(api.receiveTransfer(t.id, { receivedAmount: "10" })).rejects.toMatchObject({
    code: condition === "closed" ? "cash.session_not_open" : "cash.session_day_over",
  });
  expect((await api.receiveTransfer(t.id, { receivedAmount: "0", note: "Sessão indisponível" })).status).toBe("done");
});
it.each(["payment_correction", "cancellation"] as const)(
  "22: recebedor não aprova %s; terceira pessoa aprova",
  async (kind) => {
    const receiver = manager();
    await createCashMock(receiver).open({ unitId: receiver.activeUnitId!, registerId: cid(102), countedAmount: "0" });
    const sale = await confirmed();
    const paid = await createSalesMock(receiver).pay(sale.id, { method: "cash", amount: "100", tendered: "100" });
    const request = await createSalesMock(reception()).createRequest(
      sale.id,
      kind === "payment_correction"
        ? {
            kind,
            version: paid.version,
            paymentId: paid.payments[0]!.id,
            reason: "Corrigir forma",
          }
        : {
            kind,
            version: paid.version,
            items: [{ itemId: paid.items[0]!.id, quantity: 1 }],
            refundPlan: [{ paymentId: paid.payments[0]!.id, amount: "50", method: "cash" }],
            reason: "Cancelar dose",
          },
    );
    await expect(
      createSalesMock(receiver).approveRequest(request.id, { saleVersion: request.saleVersion }),
    ).rejects.toMatchObject({
      code: "sale.self_approval",
      problem: { detail: expect.stringContaining("Você recebeu este pagamento") },
    });
    expect(
      (await createSalesMock(admin()).approveRequest(request.id, { saleVersion: request.saleVersion })).status,
    ).toBe("approved");
  },
);
it("24: teto de 3× e comprovante repetido, inclusive em outra sessão da unidade", async () => {
  await expense("NF 1");
  await expense("nf 1");
  await expense("NF 3");
  await expect(expense("NF 4", "0.01")).rejects.toMatchObject({
    code: "cash.expense_over_limit",
    problem: { detail: expect.stringContaining("300,00") },
  });
  const r = await current();
  await createCashMock(reception()).submit(r.id, { version: r.version, countedAmount: "0" });
  const reviewer = createCashMock(manager());
  expect((await reviewer.report(r.id)).expenses.map((e) => e.duplicateDocument)).toEqual([true, true, false]);
  const other = await reviewer.open({ unitId: r.unitId, registerId: cid(102), countedAmount: "0" });
  const requested = await reviewer.supply(other.id, { amount: "1", note: "Pagar despesa" });
  await createCashMock(admin()).receiveTransfer(requested.supplies[0]!.id, { receivedAmount: "1" });
  await reviewer.expense(other.id, {
    amount: "1",
    categoryId: cid(407),
    description: "Outro caixa",
    documentNumber: "NF 3",
  });
  expect((await createCashMock(admin()).report(r.id)).expenses.every((e) => e.duplicateDocument)).toBe(true);
});
it.each([
  ["cashTolerance", "10.01"],
  ["cashExpenseLimit", "1000.01"],
] as const)("25: teto de %s exige administrador e aponta campo", async (field, value) => {
  const s = getMockSession("financeiro"),
    api = createFinanceMock(s);
  const r = await api.unitSettings(s.activeUnitId!);
  const input = {
    version: r.version,
    receivingAccountId: r.receivingAccount?.id ?? null,
    cashTolerance: "10",
    cashExpenseLimit: "1000",
    [field]: value,
  };
  await expect(api.updateUnitSettings(r.unitId, input)).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: field }] },
  });
  expect((await createFinanceMock(admin()).updateUnitSettings(r.unitId, input))[field]).toBe(value);
});
it.each(["payer", "dependent", "ended", "unrelated"])(
  "26: recibos de pagamento e devolução respeitam vínculo %s",
  async (relationship) => {
    const people = getPatientStore(admin().tenant.id);
    const beneficiary =
      relationship === "payer" ? payer().id : relationship === "unrelated" ? patientId(2) : patientId(3);
    if (relationship === "ended")
      people.links
        .filter((l) => l.patientId === beneficiary && l.guardianId === payer().id)
        .forEach((l) => {
          l.endedAt = "2026-11-13T12:00:00Z";
        });
    const sale = await confirmed(reception(), {
      items: [
        {
          itemKind: "vaccine",
          itemId: supplyId(1),
          beneficiaryPersonId: beneficiary,
          quantity: 1,
          intent: "scheduled",
        },
      ],
    });
    const api = createSalesMock(reception());
    const paid = await api.pay(sale.id, { method: "cash", amount: sale.total, tendered: sale.total });
    const payment = await api.printPaymentReceipt(sale.id, paid.payments[0]!.id);
    const hidden = ["ended", "unrelated"].includes(relationship);
    expect(payment.items[0]).toMatchObject({
      itemName: hidden ? "Vacina" : sale.items[0]!.itemName,
      beneficiaryName: hidden ? null : sale.items[0]!.beneficiary!.name,
    });
    const req = await api.createRequest(sale.id, {
      kind: "cancellation",
      version: paid.version,
      items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      refundPlan: [{ paymentId: paid.payments[0]!.id, method: "cash", amount: sale.total }],
      reason: "Cancelar vacina",
    });
    await createSalesMock(manager()).approveRequest(req.id, { saleVersion: req.saleVersion });
    const refund = await api.executeRefund((await api.get(sale.id)).refunds[0]!.id, {});
    expect((await api.printRefundReceipt(refund.id)).items).toEqual(payment.items);
  },
);
it.each([
  ["2026-12-24", "2026-12-28"],
  ["2026-12-31", "2027-01-04"],
])("27: %s não tem expediente bancário", (date, expected) => {
  expect(settlementDate(date!, 0)).toBe(expected);
});
