import { afterEach, beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createCashMock } from "@/mocks/commerce/cash";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { getCommerceStore, balance, commerceMockControls, clone } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import { admin, reception, manager, reset, invariants, cid } from "./fixtures";
beforeEach(reset);
afterEach(invariants);
const db = () => getCommerceStore(admin());
const cash = () => createCashMock(reception());
const review = () => createCashMock(manager());
const finance = () => createFinanceMock(getMockSession("financeiro"));
const approve = () => createFinanceMock(admin());
const unitId = () => admin().activeUnitId!;
const expenseId = () => db().categories.find((c) => c.direction === "expense")!.id;
const incomeId = () => db().categories.find((c) => c.systemKey === "other_income")!.id;
const income = () => ({
  amount: "10.01",
  categoryId: incomeId(),
  description: "Receita sintética",
  documentNumber: "EX-001",
});
const settled = () => ({
  unitId: unitId(),
  counterparty: { kind: "other" as const, name: "Contraparte sintética" },
  categoryId: expenseId(),
  description: "Despesa sintética",
  amount: "10.01",
  accountId: cid(200),
  settledOn: "2026-11-14",
});
const recurring = () => ({
  ...settled(),
  firstDueOn: "2026-11-30",
  lastDueOn: "2027-03-31",
  expectedAccountId: cid(200),
});

it("receita extra valida limite, categoria e filhas de venda, dono, dia, saldo e duplicidade", async () => {
  const before = balance(db(), cid(100));
  await expect(cash().income(cid(600), { ...income(), amount: "500.01" })).rejects.toMatchObject({
    code: "cash.income_over_limit",
  });
  const sale = db().categories.find((c) => c.systemKey === C.SALE_INCOME_CATEGORY_KEYS[0])!;
  const child = { ...sale, id: cid(9990), systemKey: null, parentId: sale.id, parentName: sale.name };
  db().categories.push(child);
  for (const categoryId of [sale.id, child.id, expenseId()])
    await expect(cash().income(cid(600), { ...income(), categoryId })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [{ path: "categoryId" }] },
    });
  expect((await cash().options({ unitId: unitId() })).incomeCategories.some((c) => c.id === child.id)).toBe(false);
  await expect(createCashMock(admin()).income(cid(600), income())).rejects.toMatchObject({
    code: "cash.session_not_owner",
  });
  await cash().income(cid(600), income());
  const r = await cash().income(cid(600), income());
  expect(r.incomes.every((i) => i.duplicateDocument)).toBe(true);
  expect(balance(db(), cid(100))).toBe(before + 2002n);
  expect(db().audit.at(-1)?.action).toBe("cash.income");
  commerceMockControls.now = "2026-11-15T15:00:00Z";
  await expect(cash().income(cid(600), income())).rejects.toMatchObject({ code: "cash.session_day_over" });
});
it.each(["expense", "income", "withdrawal"] as const)(
  "estorno de %s exige outra pessoa e reverte o razão exatamente uma vez",
  async (target) => {
    const before = balance(db(), cid(100)),
      transit = balance(db(), cid(201));
    const r =
      target === "income"
        ? await cash().income(cid(600), income())
        : target === "expense"
          ? await cash().expense(cid(600), { ...income(), categoryId: expenseId() })
          : await cash().withdraw(cid(600), { amount: "10.01", note: "Sangria sintética" });
    const targetId =
      target === "expense"
        ? r.expenses.at(-1)!.id
        : target === "income"
          ? r.incomes.at(-1)!.id
          : r.withdrawals.at(-1)!.id;
    const pending = await cash().requestReversal(r.id, { target, targetId, reason: "Lançamento incorreto" });
    const q = pending.reversalRequests.at(-1)!;
    await expect(cash().requestReversal(r.id, { target, targetId, reason: "Pedido repetido" })).rejects.toMatchObject({
      code: "cash.reversal_pending",
    });
    await expect(cash().submit(r.id, { version: pending.version, countedAmount: "0" })).rejects.toMatchObject({
      code: "cash.reversal_pending",
    });
    await expect(
      review().forceClose(r.id, { version: pending.version, countedAmount: "0", note: "Fechamento forçado" }),
    ).rejects.toMatchObject({ code: "cash.reversal_pending" });
    if (target === "withdrawal")
      await expect(review().receiveTransfer(targetId, { receivedAmount: "10.01" })).rejects.toMatchObject({
        code: "cash.reversal_pending",
      });
    const own = createCashMock({ ...reception(), permissions: admin().permissions });
    await expect(own.approveReversal(q.id, {})).rejects.toMatchObject({ code: "cash.self_confirmation" });
    expect((await own.reversals({ unitId: unitId() })).items).toHaveLength(0);
    await review().approveReversal(q.id, {});
    expect(balance(db(), cid(100))).toBe(before);
    expect(balance(db(), cid(201))).toBe(transit);
    const result = (await cash().current({ unitId: unitId() })).session!;
    if (target === "withdrawal")
      expect(result.withdrawals.at(-1)).toMatchObject({
        status: "cancelled",
        cancelled: { userId: manager().user.id },
      });
    else expect((target === "expense" ? result.expenses : result.incomes).at(-1)?.reversed).toBe(true);
    await expect(review().approveReversal(q.id, {})).rejects.toMatchObject({ code: "finance.invalid_transition" });
    await expect(cash().requestReversal(r.id, { target, targetId, reason: "Já estornado" })).rejects.toMatchObject({
      code: "finance.invalid_transition",
    });
  },
);
it("recusa exige nota, permite novo pedido, retirada própria e bloqueia decisão com sessão fechada", async () => {
  const r = await cash().income(cid(600), income());
  const input = { target: "income" as const, targetId: r.incomes[0]!.id, reason: "Valor incorreto" };
  let current = await cash().requestReversal(r.id, input);
  let q = current.reversalRequests.at(-1)!;
  await expect(review().rejectReversal(q.id, {})).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "note" }] },
  });
  expect(await review().rejectReversal(q.id, { note: "Comprovante correto" })).toMatchObject({
    status: "rejected",
    decisionNote: "Comprovante correto",
  });
  current = await cash().requestReversal(r.id, input);
  q = current.reversalRequests.at(-1)!;
  await expect(createCashMock(admin()).withdrawReversal(q.id)).rejects.toMatchObject({
    code: "cash.session_not_owner",
  });
  expect((await cash().withdrawReversal(q.id)).reversalRequests.at(-1)?.status).toBe("withdrawn");
  current = await cash().requestReversal(r.id, input);
  q = current.reversalRequests.at(-1)!;
  db().sessions.find((s) => s.id === r.id)!.status = "closed";
  await expect(review().approveReversal(q.id, {})).rejects.toMatchObject({ code: "cash.session_not_open" });
});
it("retira suprimento sem dinheiro e recusa sangria já recebida", async () => {
  const before = clone(db().movements);
  let r = await cash().supply(cid(600), { amount: "1", note: "Pedido" });
  const supply = r.supplies.at(-1)!;
  await expect(createCashMock(admin()).cancelSupply(supply.id)).rejects.toMatchObject({
    code: "cash.session_not_owner",
  });
  expect((await cash().cancelSupply(supply.id)).supplies.at(-1)?.status).toBe("cancelled");
  expect(db().movements).toEqual(before);
  await expect(review().receiveTransfer(supply.id, { receivedAmount: "1" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
  r = await cash().withdraw(r.id, { amount: "1", note: "Sangria" });
  const withdrawal = r.withdrawals.at(-1)!;
  await review().receiveTransfer(withdrawal.id, { receivedAmount: "1" });
  await expect(
    cash().requestReversal(r.id, { target: "withdrawal", targetId: withdrawal.id, reason: "Erro" }),
  ).rejects.toMatchObject({ code: "finance.invalid_transition" });
});
it("sessão com receita exige conferência e relatório conserva receita estornada e pedido", async () => {
  const r = await cash().income(cid(600), income());
  const q = await cash().requestReversal(r.id, { target: "income", targetId: r.incomes[0]!.id, reason: "Erro" });
  await review().approveReversal(q.reversalRequests[0]!.id, {});
  const current = (await cash().current({ unitId: unitId() })).session!;
  const closed = await cash().submit(r.id, {
    version: current.version,
    countedAmount: C.centsToMoney(balance(db(), cid(100))),
  });
  expect(closed.status).toBe("submitted");
  const report = await review().report(r.id);
  expect(report.incomes[0]?.reversed).toBe(true);
  expect(report.reversalRequests[0]?.status).toBe("approved");
});
it.each(["receivable", "payable"] as const)(
  "%s em um passo usa baixa e razão; rollback em falha",
  async (direction) => {
    const input = { ...settled(), categoryId: direction === "receivable" ? incomeId() : expenseId() };
    const api = finance(),
      method = direction === "receivable" ? "createReceivedTitle" : "createPaidTitle";
    const before = balance(db(), cid(200));
    const t = await api[method](input);
    expect(t.status).toBe("settled");
    expect(t.settlements).toHaveLength(1);
    expect(t.openAmount).toBe("0.00");
    expect(balance(db(), cid(200))).toBe(before + (direction === "receivable" ? 1001n : -1001n));
    const snapshot = clone(db());
    for (const invalid of [
      { accountId: cid(100) },
      { accountId: cid(111) },
      { settledOn: "2026-11-15" },
      { categoryId: direction === "receivable" ? expenseId() : incomeId() },
    ]) {
      await expect(api[method]({ ...input, ...invalid })).rejects.toMatchObject({ code: "validation_failed" });
      expect(db()).toEqual(snapshot);
    }
  },
);
it("receita recebida exclui venda e descendentes; despesa não deixa o cofre negativo e conferência é de outra pessoa", async () => {
  const c = db().categories.find((c) => c.systemKey === C.SALE_INCOME_CATEGORY_KEYS[0])!;
  db().categories.push({ ...c, id: cid(9990), systemKey: null, parentId: c.id });
  for (const categoryId of [c.id, cid(9990)])
    await expect(finance().createReceivedTitle({ ...settled(), categoryId })).rejects.toMatchObject({
      code: "validation_failed",
      problem: { errors: [{ path: "categoryId" }] },
    });
  // Como na API: o cofre não fica negativo; a conta bancária pode.
  await expect(
    finance().createPaidTitle({ ...settled(), accountId: cid(101), amount: "9999999" }),
  ).rejects.toMatchObject({ code: "finance.insufficient_balance" });
  const t = await finance().createPaidTitle(settled());
  expect(t.flags).toEqual(expect.arrayContaining(["paid_upfront", "approval_waived"]));
  await expect(finance().postReviewTitle(t.id, { version: t.version })).rejects.toMatchObject({
    code: "finance.self_approval",
  });
  const reviewed = await approve().postReviewTitle(t.id, { version: t.version });
  expect(reviewed.postReviewed?.userId).toBe(admin().user.id);
  await expect(approve().postReviewTitle(t.id, { version: reviewed.version })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
});
it("modelo mensal: aprovação segregada, geração sem duplicar, alteração reaprovada e encerramento", async () => {
  let r = await finance().createRecurringPayable(recurring());
  expect(r.status).toBe("draft");
  r = await finance().submitRecurringPayable(r.id, { version: r.version });
  await expect(finance().approveRecurringPayable(r.id, { version: r.version })).rejects.toMatchObject({
    code: "finance.self_approval",
  });
  r = await approve().approveRecurringPayable(r.id, { version: r.version });
  expect(r).toMatchObject({ status: "active", generatedCount: 1, nextDueOn: "2026-12-30" });
  const t = db().titles.find((t) => t.meta?.recurringPayableId === r.id)!;
  expect(t).toMatchObject({
    status: "approved",
    dueOn: "2026-11-30",
    meta: { description: "Despesa sintética · 11/2026", flags: ["approval_waived"] },
  });
  await finance().recurringPayable(r.id);
  await finance().recurringPayables({});
  expect(db().titles.filter((t) => t.meta?.recurringPayableId === r.id)).toHaveLength(1);
  r = await approve().updateRecurringPayable(r.id, { version: r.version, amount: "20" });
  expect(r.status).toBe("pending_approval");
  expect(t.gross).toBe("10.01");
  await expect(approve().approveRecurringPayable(r.id, { version: r.version })).rejects.toMatchObject({
    code: "finance.self_approval",
  });
  const third = createFinanceMock({ ...admin(), user: { ...admin().user, id: cid(9991) } });
  r = await third.approveRecurringPayable(r.id, { version: r.version });
  expect(r.generatedCount).toBe(1);
  r = await finance().endRecurringPayable(r.id, { version: r.version, reason: "Contrato encerrado" });
  expect(r.status).toBe("ended");
  expect(r.nextDueOn).toBeNull();
  await expect(finance().updateRecurringPayable(r.id, { version: r.version, amount: "30" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
  expect(db().titles.find((x) => x.id === t.id)?.status).toBe("approved");
});
it("lista filtra conferência posterior antes de paginar e exclui conferidas, canceladas e sem paid_upfront", async () => {
  const input = { ...settled(), amount: "1.00" };
  const first = await finance().createPaidTitle(input);
  const reviewed = await finance().createPaidTitle(input);
  const stamp = (await approve().postReviewTitle(reviewed.id, { version: reviewed.version })).postReviewed;
  const cancelled = await finance().createPaidTitle(input);
  // Estado histórico cancelado: a consulta deve ignorá-lo mesmo com a marca paid_upfront.
  db().titles.find((t) => t.id === cancelled.id)!.status = "cancelled";
  const last = await finance().createPaidTitle(input);
  await finance().createReceivedTitle({ ...settled(), categoryId: incomeId() });
  const q = { postReviewPending: "true" as const, limit: 1 };
  const page1 = await finance().titles(q);
  const page2 = await finance().titles({ ...q, cursor: page1.nextCursor! });
  expect([page1.items[0]!.id, page2.items[0]!.id].sort()).toEqual([first.id, last.id].sort());
  expect(page2.nextCursor).toBeNull();
  expect(page1.items[0]).toMatchObject({ postReviewed: null, recurringPayableId: null });
  expect((await finance().titles({ ...q, direction: "receivable" })).items).toEqual([]);
  expect((await finance().titles({ ...q, status: "cancelled" })).items).toEqual([]);
  expect((await finance().titles({ postReviewPending: "false" })).items).toEqual((await finance().titles({})).items);
  expect((await finance().titles({})).items.find((t) => t.id === reviewed.id)?.postReviewed).toEqual(stamp);
});
it("lista filtra o modelo de despesa fixa antes de paginar e combina os filtros", async () => {
  let r = await finance().createRecurringPayable({ ...recurring(), firstDueOn: "2026-11-14" });
  r = await finance().submitRecurringPayable(r.id, { version: r.version });
  r = await approve().approveRecurringPayable(r.id, { version: r.version });
  expect(r.generatedCount).toBe(2);
  let other = await finance().createRecurringPayable(recurring());
  other = await finance().submitRecurringPayable(other.id, { version: other.version });
  await approve().approveRecurringPayable(other.id, { version: other.version });
  await finance().createPaidTitle(settled());
  const q = { recurringPayableId: r.id, limit: 1 };
  const first = await finance().titles(q);
  const second = await finance().titles({ ...q, cursor: first.nextCursor! });
  expect(first.items).toHaveLength(1);
  expect(second.items).toHaveLength(1);
  expect(first.items[0]!.id).not.toBe(second.items[0]!.id);
  expect(second.nextCursor).toBeNull();
  for (const t of [...first.items, ...second.items])
    expect(t).toMatchObject({ recurringPayableId: r.id, postReviewed: null });
  expect((await finance().titles({ ...q, postReviewPending: "true" })).items).toEqual([]);
  expect((await finance().titles({ recurringPayableId: cid(9999) })).items).toEqual([]);
});
it("modelo valida fim, versão, motivo de recusa/cancelamento, filtro, cursor e isolamento", async () => {
  await expect(finance().createRecurringPayable({ ...recurring(), lastDueOn: "2026-11-01" })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "lastDueOn" }] },
  });
  let r = await finance().createRecurringPayable(recurring());
  await expect(
    finance().updateRecurringPayable(r.id, { version: r.version, lastDueOn: "2026-11-01" }),
  ).rejects.toMatchObject({ code: "validation_failed", problem: { errors: [{ path: "lastDueOn" }] } });
  r = await finance().submitRecurringPayable(r.id, { version: r.version });
  await expect(finance().submitRecurringPayable(r.id, { version: 1 })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
  await expect(approve().rejectRecurringPayable(r.id, { version: r.version, reason: "" })).rejects.toMatchObject({
    code: "validation_failed",
  });
  r = await approve().rejectRecurringPayable(r.id, { version: r.version, reason: "Ajustar modelo" });
  expect(r).toMatchObject({ status: "draft", rejected: { reason: "Ajustar modelo" } });
  await expect(finance().cancelRecurringPayable(r.id, { version: r.version, reason: "" })).rejects.toMatchObject({
    code: "validation_failed",
  });
  r = await finance().cancelRecurringPayable(r.id, { version: r.version, reason: "Cadastro duplicado" });
  expect(r.status).toBe("cancelled");
  await finance().createRecurringPayable(recurring());
  expect((await finance().recurringPayables({ status: "cancelled" })).items.map((r) => r.id)).toEqual([r.id]);
  const first = await finance().recurringPayables({ limit: 1 });
  expect((await finance().recurringPayables({ cursor: first.nextCursor!, limit: 1 })).items[0]?.id).not.toBe(
    first.items[0]?.id,
  );
  const other = await finance().createRecurringPayable({
    ...recurring(),
    unitId: admin().units[1]!.id,
    expectedAccountId: null,
  });
  await expect(createFinanceMock(manager()).recurringPayable(other.id)).rejects.toMatchObject({
    code: "resource.not_found",
  });
});
it("dia 31 atravessa fevereiro sem perder a âncora e respeita o fim", async () => {
  commerceMockControls.now = "2027-01-31T15:00:00Z";
  let r = await finance().createRecurringPayable({ ...recurring(), firstDueOn: "2027-01-31" });
  r = await finance().submitRecurringPayable(r.id, { version: r.version });
  r = await approve().approveRecurringPayable(r.id, { version: r.version });
  expect(r.generatedCount).toBe(2);
  expect(r.nextDueOn).toBe("2027-03-31");
  commerceMockControls.now = "2027-03-01T15:00:00Z";
  r = await finance().recurringPayable(r.id);
  expect(r.generatedCount).toBe(3);
  expect(r.nextDueOn).toBeNull();
});

it("alterar o calendário atualiza o próximo vencimento sem gerar títulos antes da aprovação", async () => {
  let r = await finance().createRecurringPayable({ ...recurring(), firstDueOn: "2026-01-10", lastDueOn: null });
  expect(r.nextDueOn).toBe("2026-12-10");
  r = await finance().updateRecurringPayable(r.id, { version: r.version, firstDueOn: "2026-11-20" });
  expect(r.nextDueOn).toBe("2026-11-20");
  expect(r.generatedCount).toBe(0);
});
