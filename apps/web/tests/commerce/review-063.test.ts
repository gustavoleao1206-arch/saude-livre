import { beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createCompaniesMock } from "@/mocks/commerce/companies";
import { getMockSession } from "@/mocks/session";
import { clone, getCommerceStore, stamp } from "@/mocks/commerce/store";
import { newTitle } from "@/mocks/commerce/titles";
import { admin, manager, cid, reset } from "./fixtures";

beforeEach(reset);
const db = () => getCommerceStore(admin());
const a = () => createFinanceMock(admin());
const fin = () => getMockSession("financeiro");
const f = () => createFinanceMock(fin());
const raw = (id: string) => db().titles.find((t) => t.id === id)!;
const field = (code: C.ProblemCode, path: string) => ({ code, problem: { errors: [{ path }] } });
const settle = (titleId: string, principal: string, extra: Partial<C.SettlementLineInput> = {}, session = fin()) =>
  createFinanceMock(session).createSettlement({
    accountId: cid(200),
    settledOn: "2026-11-14",
    lines: [{ titleId, principal, ...extra }],
  });
function refundFixture(status: C.RefundStatus = "sent_to_finance") {
  const sale = db().sales.find((s) => s.id === cid(1050))!;
  const refund = {
    ...clone(db().sales.find((s) => s.id === cid(1070))!.refunds[0]!),
    id: cid(1201),
    saleId: sale.id,
    paymentId: cid(1052),
    status,
  };
  sale.refunds.push(refund);
  db().paymentKeys[refund.id] = "sintetico@example.test";
  const title = newTitle(db(), fin(), {
    unitId: sale.unitId,
    direction: "payable",
    origin: "refund",
    amount: "100.00",
    description: "Devolução sintética",
    counterparty: { kind: "person", id: sale.payer!.personId, name: sale.payer!.name },
    paymentKeyMasked: "•••• test",
  });
  title.refundId = refund.id;
  return { sale, refund, title };
}
it.each(["pending", "sent_to_finance"] as const)(
  "28: não recebido cancela devolução %s, título e chave atomicamente",
  async (status) => {
    const { refund, title } = refundFixture(status);
    const result = await a().markTitleNotReceived(cid(1053), { version: 1, reason: "Sem crédito no extrato" });
    expect(result.status).toBe("cancelled");
    expect(await a().title(title.id)).toMatchObject({
      status: "cancelled",
      openAmount: "0.00",
      flags: ["not_received"],
      paymentKeyMasked: null,
      cancelled: { reason: "Não recebido: Sem crédito no extrato" },
    });
    expect(refund).toMatchObject({ status: "cancelled", pixKeyMasked: null });
    expect(db().paymentKeys[refund.id]).toBeUndefined();
    expect((await createSalesMock(admin()).get(cid(1050))).payments[0]!.corrected?.reason).toBe(
      "PIX ou transferência não recebido: Sem crédito no extrato",
    );
  },
);
it.each(["done", "partial"])("28: devolução %s recusa anulação sem modificar nada", async (kind) => {
  const { refund, title } = refundFixture();
  const confirmation = await settle(cid(1053), "100");
  await settle(title.id, kind === "done" ? "100" : "1");
  // Estado anterior à proteção da revisão: a confirmação foi estornada antes da marcação.
  confirmation.lines[0]!.reversed = { ...stamp(admin()), reason: "Histórico sintético" };
  db().batches.find((b) => b.id === confirmation.id)!.lines[0]!.reversed = confirmation.lines[0]!.reversed;
  raw(cid(1053)).status = "open";
  const before = clone(db());
  await expect(
    a().markTitleNotReceived(cid(1053), { version: raw(cid(1053)).meta!.version, reason: "Não consta" }),
  ).rejects.toMatchObject({
    code: "finance.invalid_transition",
    problem: {
      detail:
        "A devolução sobre este pagamento já foi paga ao cliente. O pagamento não pode ser anulado; registre a cobrança como conta a receber.",
    },
  });
  expect(db()).toEqual(before);
  expect(refund.status).toBe(kind === "done" ? "done" : "sent_to_finance");
});
it.each(["open", "recount", "submitted"] as const)("4b: extrato de caixa %s protege contagem cega", async (status) => {
  const cs = db().sessions.find((s) => s.id === cid(600))!;
  cs.status = status;
  const session = {
    ...admin(),
    user: cs.operator.userId === admin().user.id ? admin().user : { ...admin().user, id: cs.operator.userId! },
  };
  await expect(createFinanceMock(session).statement(cs.register.id, {})).rejects.toMatchObject({
    code: "cash.session_active",
  });
});
it("4b: trânsito esconde saldo da unidade e revela somente à rede", async () => {
  const transit = db().accounts.find((a) => a.kind === "transit")!;
  expect((await createFinanceMock(manager()).statement(transit.id, {})).balance).toBeNull();
  expect((await a().statement(transit.id, {})).balance).not.toBeNull();
});
it("4b: mudança de valor remove dispensa e impede aprovação por quem alterou", async () => {
  let title = await a().updateTitle(cid(1041), { version: 1, amount: "120" });
  expect(title.flags).not.toContain("approval_waived");
  expect(title.approvalRequired).toBe(true);
  title = await f().reviewTitle(title.id, { version: title.version });
  expect(title.status).toBe("open");
  await expect(a().approveTitle(title.id, { version: title.version })).rejects.toMatchObject({
    code: "finance.self_approval",
  });
});
it("4b: conferência sem mudança preserva dispensa e respeita soma da nota + cinco centavos", async () => {
  expect((await f().reviewTitle(cid(1041), { version: 1 })).status).toBe("approved");
  const title = raw(cid(1040));
  title.stockReceiptId = cid(9990);
  title.invoiceTotal = "200.00";
  const sibling = newTitle(db(), fin(), {
    unitId: title.unitId,
    direction: "payable",
    origin: "stock_receipt",
    status: "to_review",
    amount: "80.00",
    description: "Segunda duplicata",
    counterparty: title.counterparty!,
  });
  sibling.stockReceiptId = title.stockReceiptId;
  const before = clone(db());
  await expect(a().updateTitle(title.id, { version: 1, amount: "120.06" })).rejects.toMatchObject(
    field("finance.installments_mismatch", "amount"),
  );
  expect(db()).toEqual(before);
  expect((await a().updateTitle(title.id, { version: 1, amount: "120.05" })).amount).toBe("120.05");
});
it("4b: cancelamento que atingiria parcela paga em parte é recusado no pedido e na aprovação", async () => {
  const sales = createSalesMock(admin());
  let sale = await sales.get(cid(1020));
  const last = sale.invoice.at(-1)!;
  const request = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 3 }],
    refundPlan: [],
    reason: "Desistência",
  });
  await settle(last.titleId, "1");
  sale = await sales.get(sale.id);
  const before = clone(db());
  await expect(
    createSalesMock(manager()).approveRequest(request.id, { saleVersion: sale.version }),
  ).rejects.toMatchObject({
    code: "sale.invalid_transition",
    problem: {
      detail: `A parcela ${last.installment} da fatura está paga em parte: conclua ou estorne a baixa dela antes de cancelar.`,
    },
  });
  expect(db()).toEqual(before);
  await sales.withdrawRequest(request.id);
  sale = await sales.get(sale.id);
  await expect(
    sales.createRequest(sale.id, {
      kind: "cancellation",
      version: sale.version,
      items: [{ itemId: sale.items[0]!.id, quantity: 3 }],
      refundPlan: [],
      reason: "Desistência",
    }),
  ).rejects.toMatchObject({ code: "sale.invalid_transition" });
});
it.each(["pix", "bank_transfer", "cash"] as const)("4b: execução %s sobre PIX requer confirmação", async (method) => {
  const { refund } = refundFixture("pending");
  refund.method = method;
  await expect(createSalesMock(admin()).executeRefund(refund.id, {})).rejects.toMatchObject({
    code: "sale.payment_unconfirmed",
  });
});
it("4b: devolução não baixa após estorno da origem; confirmação não estorna depois de paga", async () => {
  const { title } = refundFixture();
  const first = await settle(cid(1053), "100");
  await a().reverseSettlement(first.lines[0]!.id, { reason: "Crédito não identificado" });
  await expect(settle(title.id, "100")).rejects.toMatchObject(field("finance.invalid_transition", "lines.0.titleId"));
  const second = await settle(cid(1053), "100");
  await settle(title.id, "100");
  await expect(
    a().reverseSettlement(second.lines[0]!.id, { reason: "Crédito não identificado" }),
  ).rejects.toMatchObject({
    code: "finance.invalid_transition",
    problem: { detail: "A devolução sobre este pagamento já foi paga ao cliente: a confirmação não se estorna." },
  });
});
it.each(["1", "2"])("4b: desconto %s não permite linha zero ou negativa", async (discount) => {
  await expect(settle(cid(1060), "1", { discount })).rejects.toMatchObject(
    field("validation_failed", "lines.0.discount"),
  );
});
it.each(["refund", "sale_credit"] as const)("4b: %s sai sem encargos nem desconto", async (origin) => {
  const t = raw(cid(1073));
  t.origin = origin;
  t.meta!.origin = origin;
  for (const key of ["interest", "fine", "discount"] as const)
    await expect(settle(t.id, "100", { [key]: "1" })).rejects.toMatchObject(
      field("validation_failed", "lines.0.discount"),
    );
});
it("4b: conta inexistente e sem escrita retornam a mesma recusa, inclusive banco de rede", async () => {
  const local = createFinanceMock({ ...admin(), networkPermissions: [] });
  const request = { settledOn: "2026-11-14", lines: [{ titleId: cid(1060), principal: "1" }] };
  const missing = await local.createSettlement({ ...request, accountId: cid(9999) }).catch((e: unknown) => e);
  const restricted = await local.createSettlement({ ...request, accountId: cid(200) }).catch((e: unknown) => e);
  expect(missing).toMatchObject(field("validation_failed", "accountId"));
  expect(restricted).toMatchObject({ problem: (missing as { problem: unknown }).problem });
  db().accounts.find((a) => a.id === cid(200))!.unitId = admin().units[1]!.id;
  await expect(local.createSettlement({ ...request, accountId: cid(200) })).rejects.toMatchObject(
    field("validation_failed", "accountId"),
  );
});
it("4b/30: cofre → banco exige depósito; diferença exige outra pessoa", async () => {
  const input = { fromAccountId: cid(101), toAccountId: cid(200), amount: "10" };
  await expect(a().createTransfer({ ...input, kind: "transfer" })).rejects.toMatchObject(
    field("validation_failed", "kind"),
  );
  const deposit = await a().createTransfer({ ...input, kind: "deposit" });
  await expect(a().confirmDeposit(deposit.id, { receivedAmount: "9", note: "Diferença" })).rejects.toMatchObject({
    code: "finance.self_approval",
  });
  expect((await f().confirmDeposit(deposit.id, { receivedAmount: "9", note: "Diferença" })).status).toBe("done");
  const same = await a().createTransfer({ ...input, kind: "deposit" });
  expect((await a().confirmDeposit(same.id, { receivedAmount: "10" })).status).toBe("done");
});
it("4b: estorno da última baixa de nota estornada cancela título", async () => {
  const title = await f().reviewTitle(cid(1041), { version: 1 });
  const batch = await settle(title.id, title.amount);
  raw(title.id).meta!.flags.push("receipt_reversed_paid");
  expect((await a().alerts({})).items).toContainEqual(
    expect.objectContaining({ kind: "title_flagged", refId: title.id }),
  );
  await a().reverseSettlement(batch.lines[0]!.id, { reason: "Recebimento estornado" });
  expect(await a().title(title.id)).toMatchObject({ status: "cancelled", openAmount: "0.00" });
});
it("4b: alertas buscam por tipo com limite independente e incluem pagos com marcas", async () => {
  for (let i = 0; i < 501; i++)
    newTitle(db(), admin(), {
      unitId: admin().activeUnitId!,
      direction: "payable",
      origin: "manual",
      amount: "1.00",
      description: "Conta sintética",
      counterparty: { kind: "other", id: null, name: "Teste" },
      createdAt: "2020-01-01T00:00:00.000Z",
    });
  const paid = raw(cid(1043));
  paid.status = "settled";
  paid.meta!.flags.push("supplier_return");
  const items = (await a().alerts({})).items;
  expect(items.filter((i) => i.kind === "payable_to_approve" && i.message.startsWith("Conta sintética:"))).toHaveLength(
    200,
  );
  expect(items).toContainEqual(expect.objectContaining({ kind: "title_flagged", refId: paid.id }));
  expect(items.some((i) => i.kind === "refund_to_pay")).toBe(true);
});
it("4b/0.6.3: fluxo exclui abertura, inclui diferença de trânsito e soma sem vencimento à parte", async () => {
  const query = { from: "2026-11-14", to: "2026-11-14" };
  const before = await a().cashFlow(query);
  db().movements.push({
    ...db().movements[0]!,
    id: cid(9900),
    kind: "opening",
    amount: "999.00",
    at: "2026-11-14T15:00:00.000Z",
    businessDate: "2026-11-14",
  });
  expect((await a().cashFlow(query)).totals).toEqual(before.totals);
  const deposit = await a().createTransfer({
    kind: "deposit",
    fromAccountId: cid(101),
    toAccountId: cid(200),
    amount: "10",
  });
  await f().confirmDeposit(deposit.id, { receivedAmount: "9", note: "Diferença de chegada" });
  const after = await a().cashFlow(query);
  expect(C.moneyToCents(after.totals.realizedOut) - C.moneyToCents(before.totals.realizedOut)).toBe(100n);
  const missing = db().titles.filter((t) => C.FINANCE_TITLE_OPEN_STATUSES.includes(t.status) && t.dueOn === null);
  for (const direction of ["receivable", "payable"] as const) {
    const views = await Promise.all(missing.filter((t) => t.direction === direction).map((t) => a().title(t.id)));
    expect(after[direction === "receivable" ? "noDueIn" : "noDueOut"]).toBe(
      C.centsToMoney(views.reduce((sum, t) => sum + C.moneyToCents(t.openAmount), 0n)),
    );
  }
});
it("29: juros e multa exigem autorização suficiente, de outra pessoa", async () => {
  const id = cid(1043);
  await expect(settle(id, "60", { interest: "2" })).rejects.toMatchObject(
    field("finance.charges_not_authorized", "lines.0.interest"),
  );
  const title = await a().authorizeTitleCharges(id, { version: 1, amount: "5", reason: "Atraso combinado" });
  expect(title.chargesAuthorization).toMatchObject({
    amount: "5.00",
    userId: admin().user.id,
    reason: "Atraso combinado",
  });
  await expect(settle(id, "60", { interest: "2" }, admin())).rejects.toMatchObject(
    field("finance.charges_not_authorized", "lines.0.interest"),
  );
  await expect(settle(id, "60", { interest: "4", fine: "2" })).rejects.toMatchObject(
    field("finance.charges_not_authorized", "lines.0.interest"),
  );
  expect((await settle(id, "60", { interest: "2", fine: "3" })).amount).toBe("65.00");
});
/** A retenção de um tributo só, com o total igual. */
const withheld = (amount: string) => ({ withheld: amount, withholdings: [{ tax: "iss" as const, amount }] });
it("29: desconto + retenções até 5 % livre; teto autorizado é o total, não o excedente", async () => {
  const id = cid(1060);
  await settle(id, "50", { discount: "1", ...withheld("1.50") });
  await expect(settle(id, "10", { discount: "0.25", ...withheld("0.26") })).rejects.toMatchObject(
    field("finance.charges_not_authorized", "lines.0.discount"),
  );
  await a().authorizeTitleCharges(id, {
    version: (await a().title(id)).version,
    amount: "3.50",
    reason: "Condição acordada",
  });
  await expect(settle(id, "10", { discount: "1.01" })).rejects.toMatchObject(
    field("finance.charges_not_authorized", "lines.0.discount"),
  );
  expect((await settle(id, "10", { discount: "0.75", ...withheld("0.25") })).amount).toBe("9.00");
});
it.each(["manual", "stock_receipt", "legacy"] as const)(
  "31: abate saldo de %s com motivo, dupla conferência e sem reabrir",
  async (origin) => {
    const t = raw(cid(1043));
    t.origin = origin;
    t.meta!.origin = origin;
    const batch = await settle(t.id, "60");
    const version = (await a().title(t.id)).version;
    await expect(f().writeOffTitle(t.id, { version, reason: "Perdoado" })).rejects.toMatchObject({
      code: "finance.self_approval",
    });
    await expect(a().writeOffTitle(t.id, { version, reason: "" })).rejects.toMatchObject({ code: "validation_failed" });
    const movements = clone(db().movements);
    const result = await a().writeOffTitle(t.id, { version, reason: "Saldo perdoado pelo fornecedor" });
    expect(result).toMatchObject({
      status: "settled",
      openAmount: "0.00",
      settledAmount: "60.00",
      writtenOff: { amount: "63.45", userId: admin().user.id, reason: "Saldo perdoado pelo fornecedor" },
    });
    expect(db().movements).toEqual(movements);
    await expect(a().reverseSettlement(batch.lines[0]!.id, { reason: "Engano" })).rejects.toMatchObject({
      code: "finance.invalid_transition",
    });
    expect((await a().alerts({})).items.some((i) => i.kind === "ledger_divergence")).toBe(false);
  },
);
it("29/31: operações exigem rede, versão atual e origens permitidas", async () => {
  const local = createFinanceMock({ ...admin(), networkPermissions: [] });
  for (const op of ["authorizeTitleCharges", "writeOffTitle"] as const) {
    await expect(local[op](cid(1043), { version: 1, amount: "1", reason: "Teste" })).rejects.toMatchObject({
      code: "access.forbidden",
    });
    await expect(a()[op](cid(1043), { version: 99, amount: "1", reason: "Teste" })).rejects.toMatchObject({
      code: "resource.version_conflict",
    });
    await expect(a()[op](cid(1073), { version: 1, amount: "1", reason: "Teste" })).rejects.toMatchObject({
      code: "finance.invalid_transition",
    });
  }
});
it("32: busca de empresa aplica q separado dos filtros, inclusive texto sem dígitos", async () => {
  const api = createCompaniesMock(admin());
  expect((await api.companies({ q: "Aurora" })).items.map((c) => c.id)).toEqual([cid(1000)]);
  expect((await api.companies({ q: "Empresa inexistente" })).items).toEqual([]);
  expect((await api.companies({ q: "Aurora", status: "inactive" })).items).toEqual([]);
});

it.each(["receivable", "payable"] as const)(
  "0.6.5: desconto de %s soma baixas anteriores e exige autorização de outra pessoa",
  async (direction) => {
    const title = newTitle(db(), fin(), {
      unitId: fin().activeUnitId!,
      direction,
      origin: "manual",
      status: "approved",
      amount: "300.00",
      description: "Título sintético para teto somado",
      counterparty: { kind: "other", id: null, name: "Contraparte sintética" },
    });
    const denied = {
      code: "finance.charges_not_authorized",
      problem: { errors: [{ path: "lines.0.discount", message: "Passa do que foi autorizado para este título" }] },
    };
    expect((await settle(title.id, "100.00", { discount: "5.00" })).amount).toBe("95.00");
    const before = clone(db());
    await expect(settle(title.id, "50.00", { discount: "2.51" })).rejects.toMatchObject(denied);
    await expect(settle(title.id, "100.00", { discount: "99.99" })).rejects.toMatchObject(denied);
    expect(db()).toEqual(before);
    await a().authorizeTitleCharges(title.id, {
      version: (await a().title(title.id)).version,
      amount: "7.50",
      reason: "Limite total combinado",
    });
    await expect(settle(title.id, "50.00", { discount: "2.51" })).rejects.toMatchObject(denied);
    await a().authorizeTitleCharges(title.id, {
      version: (await a().title(title.id)).version,
      amount: "10.00",
      reason: "Novo limite total combinado",
    });
    await expect(settle(title.id, "50.00", { discount: "2.51" }, admin())).rejects.toMatchObject({
      code: "finance.charges_not_authorized",
      problem: { errors: [{ path: "lines.0.discount", message: "Quem autorizou não registra esta baixa" }] },
    });
    expect((await settle(title.id, "50.00", { discount: "2.51" })).amount).toBe("47.49");
  },
);
it.each(["interest", "fine"] as const)("0.6.5: %s a pagar soma o teto e ignora linha estornada", async (charge) => {
  const id = cid(1043);
  await a().authorizeTitleCharges(id, { version: 1, amount: "5.00", reason: "Encargos combinados" });
  const first = await settle(id, "60.00", { [charge]: "2.00" });
  const before = clone(db());
  await expect(settle(id, "10.00", { [charge]: "3.01" })).rejects.toMatchObject({
    code: "finance.charges_not_authorized",
    problem: { errors: [{ path: "lines.0.interest", message: "Passa do que foi autorizado para este título" }] },
  });
  expect(db()).toEqual(before);
  await a().reverseSettlement(first.lines[0]!.id, { reason: "Baixa lançada por engano" });
  expect((await settle(id, "10.00", { [charge]: "3.01" })).amount).toBe("13.01");
});
it("0.6.5: desconto e principal de linha estornada saem do teto livre", async () => {
  const id = cid(1060);
  const first = await settle(id, "60.00", { discount: "0.00" });
  await a().reverseSettlement(first.lines[0]!.id, { reason: "Baixa lançada por engano" });
  await expect(settle(id, "50.00", { discount: "2.51" })).rejects.toMatchObject(
    field("finance.charges_not_authorized", "lines.0.discount"),
  );
});
