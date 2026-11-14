import { beforeEach, afterEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createCashMock } from "@/mocks/commerce/cash";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { createSalesMock } from "@/mocks/commerce/sales";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore, balance, commerceMockControls } from "@/mocks/commerce/store";
import { admin, reception, manager, reset, invariants, cid } from "./fixtures";
beforeEach(reset);
afterEach(invariants);
it("abre caixa sem saldo com contagem zero; concorrência impede caixa/operador duplicados", async () => {
  const s = admin(),
    api = createCashMock(s),
    v = { unitId: s.activeUnitId!, registerId: cid(102), countedAmount: "0" };
  const results = await Promise.allSettled([api.open(v), api.open(v)]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await expect(createCashMock(manager()).open(v)).rejects.toMatchObject({ code: "cash.register_busy" });
  await expect(api.open({ ...v, registerId: cid(100) })).rejects.toMatchObject({ code: "cash.session_already_open" });
});
it("abertura divergente fica em revisão, outra pessoa reconta e lança diferença", async () => {
  const s = admin(),
    api = createCashMock(s),
    r = await api.open({ unitId: s.activeUnitId!, registerId: cid(102), countedAmount: "10.01" });
  expect(r.status).toBe("opening_review");
  await expect(
    api.reviewOpening(r.id, { version: r.version, countedAmount: "10.01", note: "Conferido" }),
  ).rejects.toMatchObject({ code: "cash.self_confirmation" });
  await createCashMock(manager()).reviewOpening(r.id, {
    version: r.version,
    countedAmount: "10.01",
    note: "Contagem conferida",
  });
  expect(balance(getCommerceStore(s), cid(102))).toBe(1001n);
  expect((await api.current({ unitId: s.activeUnitId! })).session?.status).toBe("open");
});
it("operador não obtém esperado em current, options, report, resumo ou saldo financeiro", async () => {
  const s = reception(),
    api = createCashMock(s),
    unitId = s.activeUnitId!;
  const mine = (await api.current({ unitId })).session!;
  expect(Object.keys(mine)).not.toEqual(expect.arrayContaining(["closingExpected"]));
  expect(JSON.stringify(mine)).not.toMatch(/openingExpected|closingExpected|difference|byMethod|balance/);
  const options = await api.options({ unitId });
  expect(options.registers.every((r) => Object.keys(r).sort().join() === "busy,id,name")).toBe(true);
  await expect(api.report(mine.id)).rejects.toMatchObject({ code: "access.forbidden" });
  await expect(
    createSalesMock(s).summary({ unitId, from: "2026-11-14", to: "2026-11-14", groupBy: "method" }),
  ).rejects.toMatchObject({ code: "access.forbidden" });
  const elevated = { ...s, permissions: admin().permissions, networkPermissions: admin().networkPermissions };
  await expect(createCashMock(elevated).report(mine.id)).rejects.toMatchObject({ code: "cash.self_confirmation" });
  const accounts = await createFinanceMock(elevated).accounts({ unitId });
  expect(
    accounts.items.filter((a) => a.kind === "cash_register" || a.kind === "safe").every((a) => a.balance === null),
  ).toBe(true);
});
it("sangria passa por trânsito, recebimento diferente requer nota e outra pessoa", async () => {
  const s = reception(),
    api = createCashMock(s),
    db = getCommerceStore(s),
    before = balance(db, cid(100)),
    safe = balance(db, cid(101)),
    transit = balance(db, cid(201));
  await api.withdraw(cid(600), { amount: "50", note: "Sangria de teste" });
  invariants();
  const t = db.transfers.at(-1)!;
  expect(balance(db, cid(100))).toBe(before - 5000n);
  expect(balance(db, cid(101))).toBe(safe);
  expect(balance(db, cid(201))).toBe(transit + 5000n);
  const reviewer = createCashMock(manager());
  await expect(reviewer.receiveTransfer(t.id, { receivedAmount: "49" })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "note" }] },
  });
  await reviewer.receiveTransfer(t.id, { receivedAmount: "49", note: "Faltou um real na conferência" });
  expect(balance(db, cid(201))).toBe(transit);
  expect(balance(db, cid(101))).toBe(safe + 4900n);
  await expect(reviewer.receiveTransfer(t.id, { receivedAmount: "49", note: "Conferido" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
});
it("saldo insuficiente faz rollback sem transferência parcial", async () => {
  const s = reception(),
    db = getCommerceStore(s),
    before = structuredClone(db);
  await expect(createCashMock(s).withdraw(cid(600), { amount: "999999", note: "Sangria" })).rejects.toMatchObject({
    code: "cash.insufficient_balance",
  });
  expect(db.movements).toEqual(before.movements);
  expect(db.transfers).toEqual(before.transfers);
});
it("suprimento só move dinheiro depois da entrega por outra pessoa", async () => {
  const db = getCommerceStore(admin()),
    safe = balance(db, cid(101)),
    register = balance(db, cid(100));
  await createCashMock(reception()).supply(cid(600), { amount: "12.34", note: "Fundo de troco" });
  expect(balance(db, cid(101))).toBe(safe);
  expect(balance(db, cid(100))).toBe(register);
  await createCashMock(manager()).receiveTransfer(db.transfers.at(-1)!.id, { receivedAmount: "12.34" });
  expect(balance(db, cid(101))).toBe(safe - 1234n);
  expect(balance(db, cid(100))).toBe(register + 1234n);
  await expect(
    createCashMock(manager()).withdraw(cid(600), { amount: "1", note: "Nota sintética" }),
  ).rejects.toMatchObject({
    code: "cash.session_not_owner",
  });
});
it("limita despesa por lançamento; qualquer despesa exige conferência", async () => {
  const s = reception(),
    api = createCashMock(s),
    unitId = s.activeUnitId!;
  await expect(
    api.expense(cid(600), { amount: "100.01", categoryId: cid(407), description: "Motoboy", documentNumber: "R1" }),
  ).rejects.toMatchObject({ code: "cash.expense_over_limit" });
  const r = await api.expense(cid(600), {
    amount: "10",
    categoryId: cid(407),
    description: "Motoboy",
    documentNumber: "R1",
  });
  const current = (await api.current({ unitId })).session!;
  expect(r.expenses[0]).toMatchObject({ amount: "10.00", documentNumber: "R1" });
  const counted = C.centsToMoney(balance(getCommerceStore(s), cid(100)));
  const submitted = await api.submit(r.id, { version: current.version, countedAmount: counted });
  expect(submitted.status).toBe("submitted");
  await createCashMock(manager()).confirm(r.id, { version: submitted.version, note: "Comprovante conferido" });
  expect(getCommerceStore(s).sessions.find((r) => r.id === cid(600))!.status).toBe("closed");
});
it("fecha dentro da tolerância e lança diferença; recontagem mantém caixa travado", async () => {
  const s = reception(),
    api = createCashMock(s),
    r = (await api.current({ unitId: s.activeUnitId! })).session!,
    expected = balance(getCommerceStore(s), r.register.id);
  const done = await api.submit(r.id, { version: r.version, countedAmount: C.centsToMoney(expected - 100n) });
  expect(done.status).toBe("closed");
  expect(balance(getCommerceStore(s), r.register.id)).toBe(expected - 100n);
  const a = admin(),
    second = await createCashMock(a).open({ unitId: a.activeUnitId!, registerId: cid(102), countedAmount: "0" });
  const submitted = await createCashMock(a).submit(second.id, { version: second.version, countedAmount: "5" });
  expect(submitted.status).toBe("submitted");
  const recount = await createCashMock(manager()).recount(second.id, {
    version: submitted.version,
    note: "Confira novamente",
  });
  expect(recount.status).toBe("recount");
  await expect(createCashMock(a).supply(second.id, { amount: "1", note: "Nota sintética" })).rejects.toMatchObject({
    code: "cash.session_not_open",
  });
  expect((await createCashMock(a).submit(second.id, { version: recount.version, countedAmount: "0" })).status).toBe(
    "closed",
  );
});
it("dia encerrado só permite sangria e fechamento; fechamento forçado é de outra pessoa", async () => {
  const s = reception(),
    api = createCashMock(s);
  getCommerceStore(s);
  commerceMockControls.now = "2026-11-15T03:01:00Z";
  expect((await api.current({ unitId: s.activeUnitId! })).session?.dayOver).toBe(true);
  await expect(api.supply(cid(600), { amount: "1", note: "Nota sintética" })).rejects.toMatchObject({
    code: "cash.session_day_over",
  });
  const r = await api.withdraw(cid(600), { amount: "1", note: "Nota sintética" });
  const result = await createCashMock(manager()).forceClose(r.id, {
    version: r.version,
    countedAmount: "20",
    note: "Operador saiu sem fechar",
  });
  expect(result.closeKind).toBe("forced");
  expect(balance(getCommerceStore(s), cid(100))).toBe(2000n);
});
it("relatório mostra pagamentos, despesas e transferências ao conferente", async () => {
  await createCashMock(reception()).submit(cid(600), {
    version: getCommerceStore(admin()).sessions[0]!.version,
    countedAmount: "290",
  });
  const report = await createCashMock(manager()).report(cid(600));
  expect(report.byMethod.find((m) => m.method === "cash")?.total).toBe("250.00");
  expect(report.withdrawals).toHaveLength(1);
  expect(report.session.closingExpected).toBe("300.00");
});
it("financeiro da unidade vê só contas da unidade e banco com saldo nulo", async () => {
  const a = admin(),
    api = createFinanceMock(a);
  await api.createAccount({
    kind: "bank",
    name: "Banco da unidade",
    legalEntityId: a.units[0]!.legalEntityId,
    unitId: a.activeUnitId!,
    bankCode: "001",
    branch: "1234",
    accountNumber: "12345-6",
  });
  const rows = (await createFinanceMock(manager()).accounts({})).items;
  expect(rows.every((r) => r.unitId === a.activeUnitId)).toBe(true);
  expect(rows.find((r) => r.kind === "bank")!.balance).toBeNull();
  await expect(createFinanceMock(manager()).account(cid(110))).rejects.toMatchObject({ code: "resource.not_found" });
  await expect(api.accounts({ unitId: cid(999) })).rejects.toMatchObject({ code: "validation_failed" });
});
it("um cofre ativo por unidade e conta em uso/saldo não desativa", async () => {
  const s = admin(),
    api = createFinanceMock(s);
  await expect(api.createAccount({ kind: "safe", name: "Outro cofre", unitId: s.activeUnitId! })).rejects.toMatchObject(
    { code: "validation_failed", problem: { errors: [{ path: "unitId" }] } },
  );
  await expect(api.deactivateAccount(cid(100), { version: 1 })).rejects.toMatchObject({
    code: "finance.account_has_balance",
  });
  const a = await api.createAccount({ kind: "cash_register", name: "Caixa novo", unitId: s.activeUnitId! });
  const off = await api.deactivateAccount(a.id, { version: a.version });
  expect(off.status).toBe("inactive");
  expect((await api.reactivateAccount(a.id, { version: off.version })).status).toBe("active");
});
it("saldo inicial é duplo, só antes do primeiro movimento, concorrência aprova uma vez", async () => {
  const s = admin(),
    api = createFinanceMock(s),
    a = await api.createAccount({ kind: "cash_register", name: "Implantação", unitId: s.activeUnitId! });
  const r = await api.requestOpening({ accountId: a.id, amount: "0.01", note: "Centavo inicial" });
  await expect(api.approveOpening(r.id)).rejects.toMatchObject({ code: "finance.self_approval" });
  await expect(api.requestOpening({ accountId: a.id, amount: "1" })).rejects.toMatchObject({
    code: "finance.opening_closed",
  });
  const f = createFinanceMock(getMockSession("financeiro"));
  const results = await Promise.allSettled([f.approveOpening(r.id), f.approveOpening(r.id)]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(balance(getCommerceStore(s), a.id)).toBe(1n);
  await expect(api.requestOpening({ accountId: a.id, amount: "2" })).rejects.toMatchObject({
    code: "finance.opening_closed",
  });
});
it("configurações sem linha usam padrões e versão 1; primeira gravação nasce 2", async () => {
  const s = admin(),
    api = createFinanceMock(s);
  getCommerceStore(s).settings = [];
  const r = await api.unitSettings(s.activeUnitId!);
  expect(r).toMatchObject({
    version: 1,
    cashTolerance: C.DEFAULT_CASH_TOLERANCE,
    cashExpenseLimit: C.DEFAULT_CASH_EXPENSE_LIMIT,
    receivingAccount: null,
  });
  const updated = await api.updateUnitSettings(r.unitId, {
    version: 1,
    receivingAccountId: cid(200),
    cashTolerance: "2.5",
    cashExpenseLimit: "200",
  });
  expect(updated).toMatchObject({ version: 2, cashTolerance: "2.50", cashExpenseLimit: "200.00" });
  await expect(
    api.updateUnitSettings(r.unitId, {
      version: 1,
      receivingAccountId: null,
      cashTolerance: "1",
      cashExpenseLimit: "100",
    }),
  ).rejects.toMatchObject({ code: "resource.version_conflict" });
  await expect(
    api.updateUnitSettings(r.unitId, {
      version: 2,
      receivingAccountId: cid(210),
      cashTolerance: "1",
      cashExpenseLimit: "100",
    }),
  ).rejects.toMatchObject({ code: "finance.entity_mismatch" });
});
it("taxa não retroage e faixas do mesmo modo/vigência não se sobrepõem", async () => {
  const api = createFinanceMock(admin()),
    v = {
      mode: "installment_merchant" as const,
      installmentsFrom: 2,
      installmentsTo: 6,
      feePercent: "2.49",
      firstSettlementDays: 30,
      intervalDays: 30,
      validFrom: "2026-12-01T12:00:00Z",
    };
  await api.createFeeRule(cid(450), v);
  await expect(api.createFeeRule(cid(450), { ...v, installmentsFrom: 5, installmentsTo: 12 })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "installmentsFrom" }] },
  });
  await expect(api.createFeeRule(cid(450), { ...v, validFrom: "2026-01-01T00:00:00Z" })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "validFrom" }] },
  });
  await expect(api.createFeeRule(cid(450), { ...v, installmentsFrom: 7, installmentsTo: 12 })).resolves.toHaveProperty(
    "feeRules",
  );
});
it("categorias do sistema são imutáveis e hierarquia tem só dois níveis do mesmo tipo", async () => {
  const api = createFinanceMock(admin());
  await expect(api.updateCategory(cid(400), { version: 1, name: "Alterar sistema" })).rejects.toMatchObject({
    code: "finance.category_system",
  });
  await expect(api.deactivateCategory(cid(400), { version: 1 })).rejects.toMatchObject({
    code: "finance.category_system",
  });
  const parent = await api.createCategory({ direction: "expense", name: "Administrativo" }),
    child = await api.createCategory({ direction: "expense", name: "Material", parentId: parent.id });
  await expect(api.createCategory({ direction: "expense", name: "Caneta", parentId: child.id })).rejects.toMatchObject({
    code: "validation_failed",
  });
  await expect(api.createCategory({ direction: "income", name: "Receita", parentId: parent.id })).rejects.toMatchObject(
    { code: "validation_failed" },
  );
  await api.updateCategory(parent.id, { version: parent.version, name: "Despesas administrativas" });
  expect((await api.categories({})).items.find((c) => c.id === child.id)?.parentName).toBe("Despesas administrativas");
});
it("permissões de rede não são substituídas pela permissão ativa", async () => {
  const s = manager();
  s.permissions.push("finance.settings.manage", "finance.approve", "sales.prices.manage");
  await expect(createFinanceMock(s).createCategory({ direction: "expense", name: "Tentativa" })).rejects.toMatchObject({
    code: "access.forbidden",
  });
  await expect(createSalesMock(s).createService({ name: "Tentativa" })).rejects.toMatchObject({
    code: "access.forbidden",
  });
});
it("isolamento de tenant e unidade é mantido em leituras e mutações", async () => {
  const s = admin(),
    other = { ...s, tenant: { ...s.tenant, id: cid(888) } };
  const a = await createFinanceMock(s).createAccount({
    kind: "cash_register",
    name: "Exclusiva",
    unitId: s.activeUnitId!,
  });
  await expect(createFinanceMock(other).account(a.id)).rejects.toMatchObject({ code: "resource.not_found" });
  await expect(createCashMock(manager()).sessions({ unitId: s.units[1]!.id })).rejects.toMatchObject({
    code: "validation_failed",
  });
});
