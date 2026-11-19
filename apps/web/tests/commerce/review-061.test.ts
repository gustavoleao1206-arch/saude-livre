import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createCompaniesMock } from "@/mocks/commerce/companies";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore, commerceMockControls, clone, recalc } from "@/mocks/commerce/store";
import { admin, manager, reception, cid, reset, input, confirmed } from "./fixtures";
beforeEach(reset);
const db = () => getCommerceStore(admin());
const finance = () => createFinanceMock(getMockSession("financeiro"));
const api = () => createFinanceMock(admin());
const fieldError = (path: string) => ({ code: "validation_failed", problem: { errors: [{ path }] } });
const settle = (titleId: string, principal = "1", extra: Partial<C.SettlementBatchCreateRequest> = {}) =>
  finance().createSettlement({
    accountId: cid(200),
    settledOn: "2026-11-14",
    lines: [{ titleId, principal }],
    ...extra,
  });
const invoice = () => db().titles.find((t) => t.origin === "sale_invoice" && t.status === "open")!;

it("3.5: detalhe ordena todas as baixas, mantém estorno e encargos; lista permanece mínima", async () => {
  const title = invoice();
  const b = await settle(title.id);
  commerceMockControls.now = "2026-11-15T15:00:00Z";
  const second = await settle(title.id);
  await api().reverseSettlement(b.lines[0]!.id, { reason: "Registro duplicado" });
  const detail = await api().title(title.id);
  expect(detail.settlements.map((l) => l.id)).toEqual([b.lines[0]!.id, second.lines[0]!.id]);
  expect(detail.settlements[0]).toMatchObject({
    batchId: b.id,
    account: b.account,
    recorded: b.recorded,
    reversed: { reason: "Registro duplicado" },
  });
  expect(detail.lateCharges).toEqual({ finePercent: "2.00", interestPercentPerMonth: "1.00" });
  expect((await api().title(cid(1042))).lateCharges).toBeNull();
  const list = await api().titles({});
  expect(list.items.every((t) => !("settlements" in t) && !("lateCharges" in t))).toBe(true);
});
it("4.1/4.7: crédito copia conta/descrição e impede estorno que tornaria pago menor que pendente", async () => {
  const sales = createSalesMock(admin());
  const sale = await sales.get(cid(1020));
  const request = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 3 }],
    refundPlan: [],
    reason: "Cancelamento solicitado",
  });
  await createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion });
  const credit = (await api().titles({ origin: "sale_credit" })).items[0]!;
  expect(credit.description).toBe("Crédito do cancelamento da venda nº 20");
  expect(credit.expectedAccount).toEqual({ id: cid(200), name: "Banco sintético 1" });
  const before = clone(db());
  await expect(api().reverseSettlement(cid(1031), { reason: "Estorno indevido" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
    problem: { detail: "A venda já tem crédito ou devolução sobre este valor; resolva-os antes de estornar a baixa." },
  });
  expect(db()).toEqual(before);
  await settle(credit.id, credit.amount);
  await expect(api().reverseSettlement(cid(1031), { reason: "Crédito já pago" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
});
it("4.1: recálculo recusa pago abaixo do devolvido e pendente", () => {
  const sale = db().sales.find((s) => s.id === cid(1070))!;
  sale.payments = [];
  expect(() => recalc(db(), sale)).toThrow();
});
it("4.2/4.10: não recebido cancela pending e enviada sem baixa, e grava prefixo", async () => {
  const sale = db().sales.find((s) => s.id === cid(1050))!;
  const original = clone(db().sales.find((s) => s.id === cid(1070))!.refunds[0]!);
  sale.refunds = [
    {
      ...original,
      id: cid(1201),
      saleId: sale.id,
      paymentId: sale.payments[0]!.id,
      amount: "100.00",
      status: "pending",
    },
    // A decisão 28 estendida cancela também a enviada ainda sem baixa.
    {
      ...original,
      id: cid(1202),
      saleId: sale.id,
      paymentId: sale.payments[0]!.id,
      amount: "0.00",
      status: "sent_to_finance",
    },
  ];
  db().paymentKeys[cid(1201)] = "pendente@example.test";
  db().paymentKeys[cid(1202)] = "enviada@example.test";
  const title = await finance().markTitleNotReceived(cid(1053), { version: 1, reason: "Não chegou ao banco" });
  expect(title.cancelled?.reason).toBe("Não recebido: Não chegou ao banco");
  expect(sale.refunds.map((r) => r.status)).toEqual(["cancelled", "cancelled"]);
  expect(db().paymentKeys[cid(1201)]).toBeUndefined();
  expect(db().paymentKeys[cid(1202)]).toBeUndefined();
});
it.each(["cancel", "discard", "createRequest"] as const)("4.3: %s exige companies.read", async (operation) => {
  const s = manager();
  const good = createSalesMock(s);
  const sale =
    operation === "discard"
      ? await good.create(input({ customerKind: "company", payerPersonId: null, contractId: cid(1011) }))
      : await good.get(cid(1020));
  const restricted = createSalesMock({ ...s, permissions: s.permissions.filter((p) => p !== "companies.read") });
  const call =
    operation === "createRequest"
      ? restricted.createRequest(sale.id, {
          kind: "cancellation",
          version: sale.version,
          items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
          refundPlan: [],
          reason: "Cancelar item",
        })
      : restricted[operation](sale.id, { version: sale.version, reason: "Cancelar venda" });
  await expect(call).rejects.toMatchObject({ code: "access.forbidden" });
});
it("4.3: aprovação de desconto dispensa companies.read", async () => {
  const sales = createSalesMock(manager());
  let sale = await sales.create(
    input({
      customerKind: "company",
      payerPersonId: null,
      contractId: cid(1011),
      saleDiscount: { kind: "percent", value: "100" },
    }),
  );
  sale = await sales.confirm(sale.id, { version: sale.version });
  const s = admin();
  const approver = createSalesMock({
    ...s,
    permissions: s.permissions.filter((p) => p !== "companies.read"),
    networkPermissions: s.networkPermissions.filter((p) => p !== "companies.read"),
  });
  await approver.approveRequest(sale.requests[0]!.id, { saleVersion: sale.version });
  expect((await sales.get(sale.id)).status).toBe("confirmed");
});
it("4.4: débito do adquirente usa data e pessoa que executou a devolução", async () => {
  const sales = createSalesMock(reception());
  const sale = await confirmed();
  const paid = await sales.pay(sale.id, {
    method: "credit_card",
    amount: "100",
    acquirerId: cid(450),
    cardBrand: "visa",
    nsu: "ORIGINAL",
    cardMode: "installment_merchant",
    installments: 3,
  });
  const request = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: paid.version,
    items: [{ itemId: paid.items[0]!.id, quantity: 1 }],
    refundPlan: [{ paymentId: paid.payments[0]!.id, method: "card_reversal", amount: "50" }],
    reason: "Cancelar unidade",
  });
  await createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion });
  commerceMockControls.now = "2026-12-10T15:00:00.000Z";
  const refund = (await sales.get(sale.id)).refunds[0]!;
  await createSalesMock(admin()).executeRefund(refund.id, { reversalNsu: "ESTORNO" });
  const debit = (await api().titles({ origin: "acquirer_debit", saleId: sale.id })).items[0]!;
  const detail = await api().title(debit.id);
  expect(detail).toMatchObject({
    issuedOn: "2026-12-10",
    createdAt: "2026-12-10T15:00:00.000Z",
    created: { userId: admin().user.id, at: "2026-12-10T15:00:00.000Z" },
  });
  expect((await api().alerts({})).items.some((a) => a.kind === "acquirer_debit_open" && a.refId === debit.id)).toBe(
    false,
  );
});
it("4.5: valor negativo aponta lines.N.discount e não altera o razão", async () => {
  const before = clone(db());
  await expect(
    settle(invoice().id, "1", { lines: [{ titleId: invoice().id, principal: "1", discount: "2" }] }),
  ).rejects.toMatchObject({
    ...fieldError("lines.0.discount"),
    problem: {
      errors: [{ path: "lines.0.discount", message: "Desconto e retenções não podem passar do valor da linha" }],
    },
  });
  expect(db()).toEqual(before);
});
it("4.6: cancelado tem saldo zero e aprovação só a conferir ou aberto", async () => {
  const t = await api().cancelTitle(cid(1042), { version: 1, reason: "Lançamento indevido" });
  expect(t).toMatchObject({ openAmount: "0.00", approvalRequired: false });
  const raw = db().titles.find((t) => t.id === cid(1042))!;
  raw.net = "-1.00";
  raw.status = "open";
  expect((await api().title(raw.id)).openAmount).toBe("0.00");
  for (const status of ["to_review", "open", "approved", "partially_settled", "settled", "cancelled"] as const) {
    raw.status = status;
    expect((await api().title(raw.id)).approvalRequired).toBe(["to_review", "open"].includes(status));
  }
});
it.each(["entity", "inactive", "permission"])("4.8: baixa valida %s no campo da API", async (kind) => {
  const s = admin();
  if (kind === "inactive") db().accounts.find((a) => a.id === cid(200))!.status = "inactive";
  if (kind === "permission") {
    const title = invoice();
    title.unitId = s.units[1]!.id;
    title.meta!.unitId = title.unitId;
    db().accounts.find((a) => a.id === cid(200))!.unitId = s.activeUnitId;
  }
  const call = createFinanceMock(
    kind === "permission" ? { ...s, networkPermissions: s.networkPermissions.filter((p) => p !== "finance.write") } : s,
  );
  await expect(
    call.createSettlement({
      accountId: kind === "entity" ? cid(210) : cid(200),
      settledOn: "2026-11-14",
      lines: [{ titleId: invoice().id, principal: "1" }],
    }),
  ).rejects.toMatchObject(fieldError(kind === "permission" ? "lines.0.titleId" : "accountId"));
});
it("4.8: plano e correção de pagamento na empresa usam os erros da API", async () => {
  const sales = createSalesMock(admin());
  const sale = await sales.get(cid(1020));
  await expect(
    sales.createRequest(sale.id, {
      kind: "cancellation",
      version: sale.version,
      reason: "Cancelar item",
      items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      refundPlan: [{ paymentId: cid(1052), method: "cash", amount: "1" }],
    }),
  ).rejects.toMatchObject(fieldError("refundPlan"));
  await expect(
    sales.createRequest(sale.id, {
      kind: "payment_correction",
      version: sale.version,
      reason: "Corrigir pagamento",
      paymentId: cid(1052),
    }),
  ).rejects.toMatchObject({ code: "sale.invalid_transition" });
});
it("4.8: contrato/empresa inexistente e edição sem mudanças", async () => {
  await expect(
    createSalesMock(admin()).create(input({ customerKind: "company", payerPersonId: null, contractId: cid(9999) })),
  ).rejects.toMatchObject(fieldError("contractId"));
  await expect(
    createCompaniesMock(admin()).createContract({
      companyId: cid(9999),
      unitId: admin().activeUnitId!,
      startsOn: "2026-01-01",
      paymentTermDays: 0,
    }),
  ).rejects.toMatchObject(fieldError("companyId"));
  const t = await api().title(cid(1042));
  await expect(
    api().updateTitle(t.id, { version: t.version, description: t.description, amount: t.amount }),
  ).rejects.toMatchObject({ code: "validation_failed" });
});
it("4.8: listas com unidade sem acesso retornam vazias", async () => {
  const s = { ...admin(), networkPermissions: [] };
  const unitId = s.units[1]!.id;
  expect((await createFinanceMock(s).titles({ unitId })).items).toEqual([]);
  expect((await createFinanceMock(s).accounts({ unitId })).items).toEqual([]);
  expect((await createCompaniesMock(s).contracts({ unitId })).items).toEqual([]);
});
it.each(["fromAccountId", "toAccountId"] as const)("4.8: transferência valida unidade em %s", async (path) => {
  const s = { ...admin(), networkPermissions: [] };
  await expect(
    createFinanceMock(s).createTransfer({
      kind: "transfer",
      fromAccountId: cid(101),
      toAccountId: cid(200),
      [path]: cid(210),
      amount: "1",
      note: "Transferência sintética",
    }),
  ).rejects.toMatchObject(fieldError(path));
});
it("4.8: transferência comum não tem confirmação de depósito", async () => {
  const t = await api().createTransfer({
    kind: "transfer",
    fromAccountId: cid(200),
    toAccountId: cid(101),
    amount: "1",
    note: "Transferência sintética",
  });
  await expect(api().confirmDeposit(t.id, { receivedAmount: "1" })).rejects.toMatchObject({
    code: "resource.not_found",
  });
});
it("4.9: só true liga filtros de aberto e vencido", async () => {
  const all = await api().titles({});
  expect(await api().titles({ openOnly: "false", overdue: "false" })).toEqual(all);
  expect(
    (await api().titles({ openOnly: "true" })).items.every((t) => C.FINANCE_TITLE_OPEN_STATUSES.includes(t.status)),
  ).toBe(true);
  expect((await api().titles({ overdue: "true" })).items.every((t) => t.overdue)).toBe(true);
});
it("3.3/3.4: Financeiro consulta serviços e lista traz razão social nos dois nomes", async () => {
  expect((await createSalesMock(getMockSession("financeiro")).services({})).items.length).toBeGreaterThan(0);
  const sale = (await createSalesMock(admin()).list({ unitId: admin().activeUnitId! })).items.find(
    (s) => s.id === cid(1020),
  )!;
  expect(sale.companyName).toBe("Aurora Serviços Exemplo Ltda.");
  expect(sale.payerName).toBe(sale.companyName);
});
it.each(["direct", "request"])("4.10: prefixo do cancelamento %s fica no título", async (kind) => {
  const sales = createSalesMock(manager());
  let sale = await sales.create(input({ customerKind: "company", payerPersonId: null, contractId: cid(1011) }));
  sale = await sales.confirm(sale.id, { version: sale.version });
  const titleId = sale.invoice.at(-1)!.titleId;
  if (kind === "direct") await sales.cancel(sale.id, { version: sale.version, reason: "Solicitação da empresa" });
  else {
    const req = await sales.createRequest(sale.id, {
      kind: "cancellation",
      version: sale.version,
      items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
      refundPlan: [],
      reason: "Solicitação da empresa",
    });
    await createSalesMock(admin()).approveRequest(req.id, { saleVersion: req.saleVersion });
  }
  expect((await api().title(titleId)).cancelled?.reason).toBe(
    `${kind === "direct" ? "Venda cancelada" : "Cancelamento aprovado"}: Solicitação da empresa`,
  );
});
