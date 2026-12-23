import { afterEach, beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createCompaniesMock } from "@/mocks/commerce/companies";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { createSalesMock } from "@/mocks/commerce/sales";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore, commerceMockControls, clone, balance, money, cents } from "@/mocks/commerce/store";
import { admin, manager, reception, reset, cid, invariants, input } from "./fixtures";
beforeEach(reset);
afterEach(invariants);
const fin = () => getMockSession("financeiro");
const db = () => getCommerceStore(admin());
const f = () => createFinanceMock(fin());
const a = () => createFinanceMock(admin());
const company = () => createCompaniesMock(admin());
const unitId = () => admin().activeUnitId!;
const bill = () => ({
  direction: "payable" as const,
  unitId: unitId(),
  counterparty: { kind: "company" as const, companyId: cid(1000) },
  categoryId: db().categories.find((c) => c.direction === "expense")!.id,
  description: "Serviço administrativo",
  dueOn: "2026-01-31",
  amount: "100.01",
  installments: 3,
});
const line = (titleId: string, principal: string) => ({ titleId, principal });
const settle = (lines: C.SettlementLineInput[], extra: Partial<C.SettlementBatchCreateRequest> = {}) =>
  f().createSettlement({ accountId: cid(200), settledOn: "2026-11-14", lines, ...extra });
it("sementes validadas, lista mínima, contato auditado e isolamento de contratos", async () => {
  const list = await company().companies({});
  C.ClientCompanyPageSchema.parse(list);
  expect(list.items).toHaveLength(2);
  expect(JSON.stringify(list)).not.toContain("Contato Sintético");
  expect(await createCompaniesMock(manager()).company(cid(1000))).toMatchObject({ contact: null, contactHidden: true });
  expect((await company().company(cid(1000))).contact?.name).toBe("Contato Sintético");
  expect(db().audit.at(-1)?.action).toBe("client_company.contact_viewed");
  expect(JSON.stringify(db().audit)).not.toContain("Contato Sintético");
  await expect(createCompaniesMock(reception()).companies({})).rejects.toMatchObject({ code: "access.forbidden" });
  const other = await company().createContract({
    companyId: cid(1000),
    unitId: admin().units[1]!.id,
    startsOn: "2026-01-01",
    paymentTermDays: 0,
  });
  await expect(createCompaniesMock(manager()).contract(other.id)).rejects.toMatchObject({ code: "resource.not_found" });
  expect((await createCompaniesMock(manager()).contracts({})).items.some((c) => c.id === other.id)).toBe(false);
});
it("CNPJ normalizado único inclusive alfanumérico; versão, endereço inteiro e situação", async () => {
  await expect(
    company().createCompany({ cnpj: "12.abc.345/01de-35", corporateName: "Duplicada Exemplo" }),
  ).rejects.toMatchObject({ code: "company.cnpj_duplicate", problem: { errors: [{ path: "cnpj" }] } });
  const c = await company().updateCompany(cid(1000), { version: 1, address: { street: "Rua Exemplo", number: "10" } });
  expect(c.address.street).toBe("Rua Exemplo");
  const updated = await company().updateCompany(c.id, { version: c.version, address: { city: "Maceió" } });
  expect(updated.address.street).toBeNull();
  await expect(company().deactivateCompany(c.id, { version: 1 })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
  const inactive = await company().deactivateCompany(c.id, { version: updated.version });
  expect(inactive.status).toBe("inactive");
  expect((await company().reactivateCompany(c.id, { version: inactive.version })).status).toBe("active");
});
it("preços só no rascunho, ativação exige preços e empresa ativa; encerramento não cancela doses", async () => {
  await expect(company().activateContract(cid(1010), { version: 1 })).rejects.toMatchObject({
    code: "contract.prices_required",
  });
  // O contrato de exemplo foi lançado pelo Financeiro, que também põe o preço.
  const author = createCompaniesMock(fin());
  let r = await author.updateContract(cid(1010), {
    version: 1,
    prices: [{ itemKind: "service", itemId: cid(500), price: "17.25" }],
  });
  await company().deactivateCompany(cid(1000), { version: 1 });
  await expect(company().activateContract(r.id, { version: r.version })).rejects.toMatchObject({
    code: "company.inactive",
  });
  await company().reactivateCompany(cid(1000), { version: 2 });
  // Quem lançou ou alterou o rascunho não ativa (ADR-0067, item 27): outra pessoa que cuida das empresas ativa.
  expect(r.activationNeedsOther).toBe(true);
  await expect(author.activateContract(r.id, { version: r.version })).rejects.toMatchObject({
    code: "contract.self_approval",
  });
  expect((await company().contract(r.id)).activationNeedsOther).toBe(false);
  r = await company().activateContract(r.id, { version: r.version });
  expect(r).toMatchObject({ status: "active", activationNeedsOther: false });
  await expect(company().updateContract(r.id, { version: r.version, prices: [] })).rejects.toMatchObject({
    code: "contract.invalid_transition",
  });
  const entitlements = clone(db().entitlements);
  r = await company().endContract(r.id, { version: r.version, reason: "Encerramento solicitado" });
  expect(r.ended?.reason).toBe("Encerramento solicitado");
  expect(db().entitlements).toEqual(entitlements);
  await expect(company().cancelContract(cid(1011), { version: 1, reason: "Cancelar contrato" })).rejects.toMatchObject({
    code: "contract.has_sales",
  });
});
async function companySale(extra: Partial<C.SaleCreateRequest> = {}) {
  const api = createSalesMock(manager());
  let sale = await api.create(
    input({
      customerKind: "company",
      payerPersonId: null,
      contractId: cid(1011),
      items: [{ itemKind: "service", itemId: cid(500), quantity: 1 }],
      ...extra,
    }),
  );
  sale = await api.confirm(sale.id, { version: sale.version });
  return sale;
}
it("venda à empresa usa preço do contrato, divide centavos e não aceita recebimento no balcão", async () => {
  const sale = await companySale();
  expect(sale.total).toBe("30.01");
  expect(sale.invoice.map((p) => p.amount)).toEqual(["10.01", "10.00", "10.00"]);
  expect(sale.invoice.map((p) => p.dueOn)).toEqual(["2026-11-14", "2026-12-14", "2027-01-14"]);
  expect(sale.payer).toBeNull();
  await expect(
    createSalesMock(manager()).pay(sale.id, { method: "cash", amount: "1", tendered: "1" }),
  ).rejects.toMatchObject({ code: "sale.invalid_transition" });
  await expect(
    createSalesMock(reception()).create(input({ customerKind: "company", payerPersonId: null, contractId: cid(1011) })),
  ).rejects.toMatchObject({ code: "access.forbidden" });
});
it("vigência usa dia da unidade, empresa inativa e item fora do contrato recusam", async () => {
  db().contracts.find((c) => c.id === cid(1011))!.endsOn = "2026-11-14";
  commerceMockControls.now = "2026-11-15T02:59:00Z";
  expect((await company().contract(cid(1011))).inForce).toBe(true);
  commerceMockControls.now = "2026-11-15T03:00:00Z";
  await expect(companySale()).rejects.toMatchObject({ code: "contract.inactive" });
  commerceMockControls.now = "2026-11-14T15:00:00Z";
  const outside = db().prices.find(
    (p) => p.itemKind === "vaccine" && !db().contracts[1]!.prices.some((v) => v.itemId === p.itemId),
  )!;
  await expect(
    companySale({ items: [{ itemKind: "vaccine", itemId: outside.itemId, quantity: 1, intent: "scheduled" }] }),
  ).rejects.toMatchObject({ code: "contract.item_not_covered" });
  await company().deactivateCompany(cid(1000), { version: 1 });
  await expect(companySale()).rejects.toMatchObject({ code: "company.inactive" });
});
it("beneficiário opcional; confirmação revalida contrato e cortesia não fatura", async () => {
  const vaccine = db().contracts[1]!.prices.find((p) => p.itemKind === "vaccine")!;
  const sale = await companySale({
    items: [{ itemKind: "vaccine", itemId: vaccine.itemId, quantity: 1, intent: "scheduled" }],
  });
  expect(db().entitlements.find((e) => e.saleId === sale.id)?.beneficiary).toBeNull();
  const sales = createSalesMock(manager());
  const courtesy = await sales.create(
    input({
      customerKind: "company",
      contractId: cid(1011),
      payerPersonId: null,
      items: [{ itemKind: "service", itemId: cid(500), quantity: 1 }],
      saleDiscount: { kind: "percent", value: "100" },
    }),
  );
  const waiting = await sales.confirm(courtesy.id, { version: courtesy.version });
  await createSalesMock(admin()).approveRequest(waiting.requests[0]!.id, { saleVersion: waiting.version });
  expect((await sales.get(courtesy.id)).invoice).toEqual([]);
});
it("baixa agrupada da fatura, estorno duplo e cancelamento com crédito antes da queda do total", async () => {
  const sale = await companySale({ items: [{ itemKind: "service", itemId: cid(500), quantity: 3 }] });
  const b = await settle(sale.invoice.map((p) => line(p.titleId, p.amount)));
  invariants();
  expect((await createSalesMock(admin()).get(sale.id)).paidTotal).toBe("90.03");
  await expect(f().reverseSettlement(b.lines[0]!.id, { reason: "Correção" })).rejects.toMatchObject({
    code: "finance.self_approval",
  });
  await a().reverseSettlement(b.lines[0]!.id, { reason: "Correção bancária" });
  invariants();
  const current = await createSalesMock(manager()).get(sale.id);
  const req = await createSalesMock(manager()).createRequest(sale.id, {
    kind: "cancellation",
    version: current.version,
    items: [{ itemId: current.items[0]!.id, quantity: 3 }],
    refundPlan: [],
    reason: "Cancelar compra",
  });
  await createSalesMock(admin()).approveRequest(req.id, { saleVersion: req.saleVersion });
  invariants();
  const cancelled = await createSalesMock(admin()).get(sale.id);
  expect(cancelled.total).toBe("0.00");
  expect(cancelled.refundPendingTotal).toBe("60.02");
  const credit = db().titles.find((t) => t.meta?.saleId === sale.id && t.origin === "sale_credit")!;
  await settle([line(credit.id, credit.gross)]);
  expect((await createSalesMock(admin()).get(sale.id)).refundedTotal).toBe("60.02");
});
it("cancelamento parcial substitui parcela final sem alterar seu valor; total sem baixa cancela fatura", async () => {
  const sale = await companySale({ items: [{ itemKind: "service", itemId: cid(500), quantity: 2 }] });
  const req = await createSalesMock(manager()).createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    refundPlan: [],
    reason: "Reduzir compra",
  });
  const original = clone(db().titles.filter((t) => t.meta?.saleId === sale.id));
  await createSalesMock(admin()).approveRequest(req.id, { saleVersion: req.saleVersion });
  expect((await createSalesMock(admin()).get(sale.id)).invoice.map((p) => p.amount)).toEqual(["20.02", "9.99"]);
  for (const t of original) expect(db().titles.find((r) => r.id === t.id)!.gross).toBe(t.gross);
  const another = await companySale();
  await createSalesMock(manager()).cancel(another.id, { version: another.version, reason: "Desistência" });
  expect((await createSalesMock(admin()).get(another.id)).invoice).toEqual([]);
});
it("manual mensal fecha centavos no primeiro, último dia do mês e categoria correta", async () => {
  const r = await f().createTitle(bill());
  expect(r.items.map((t) => t.amount)).toEqual(["33.35", "33.33", "33.33"]);
  expect(r.items.map((t) => t.dueOn)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
  await expect(f().createTitle({ ...bill(), direction: "receivable" })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "categoryId" }] },
  });
  await expect(f().createTitle({ ...bill(), amount: "0.01", installments: 2 })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "installments" }] },
  });
});
it("conferência única, valor só a conferir, aprovação por quem não criou nem conferiu", async () => {
  let t = await f().title(cid(1040));
  await expect(f().reviewTitle(t.id, { version: t.version })).rejects.toMatchObject({
    code: "finance.category_required",
  });
  t = await f().updateTitle(t.id, { version: t.version, categoryId: bill().categoryId, amount: "120.00" });
  t = await f().reviewTitle(t.id, { version: t.version });
  expect(t.status).toBe("open");
  await expect(f().approveTitle(t.id, { version: t.version })).rejects.toMatchObject({ code: "finance.self_approval" });
  await expect(f().updateTitle(t.id, { version: t.version, amount: "110" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
  t = await a().approveTitle(t.id, { version: t.version });
  expect(t.approved?.userId).toBe(admin().user.id);
  await expect(a().approveTitle(t.id, { version: t.version })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
});
it("aprovação dispensada na nota, estorno volta a aprovado; título manual sem aprovação não baixa", async () => {
  const note = await f().reviewTitle(cid(1041), { version: 1 });
  expect(note.status).toBe("approved");
  const b = await settle([line(note.id, note.amount)]);
  await a().reverseSettlement(b.lines[0]!.id, { reason: "Correção" });
  expect((await f().title(note.id)).status).toBe("approved");
  await expect(settle([line(cid(1042), "1")])).rejects.toMatchObject({ code: "finance.title_not_approved" });
});
it("cancelamento só manual ou legado sem baixa por outra pessoa; conflito não muda registro", async () => {
  const t = (await f().createTitle({ ...bill(), installments: 1 })).items[0]!;
  await expect(f().cancelTitle(t.id, { version: t.version, reason: "Correção" })).rejects.toMatchObject({
    code: "finance.self_approval",
  });
  await expect(a().cancelTitle(t.id, { version: 99, reason: "Correção" })).rejects.toMatchObject({
    code: "resource.version_conflict",
  });
  expect((await a().cancelTitle(t.id, { version: t.version, reason: "Correção" })).status).toBe("cancelled");
  await expect(a().cancelTitle(cid(1040), { version: 1, reason: "Correção" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
});
it("baixa: principal, juros, multa, desconto e retenções; excesso atômico e conta/CNPJ", async () => {
  const sale = await companySale();
  const p = sale.invoice[0]!;
  const before = clone(db());
  await expect(settle([line(p.titleId, "10000")])).rejects.toMatchObject({ code: "finance.settlement_exceeds_open" });
  expect(db()).toEqual(before);
  await expect(settle([line(p.titleId, "1")], { accountId: cid(210) })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "accountId" }] },
  });
  const b = await settle([
    {
      titleId: p.titleId,
      principal: "10.01",
      interest: "0.23",
      fine: "0.17",
      discount: "0.11",
      withheld: "0.03",
      withholdings: [{ tax: "iss", amount: "0.03" }],
    },
  ]);
  expect(b.amount).toBe("10.27");
  expect((await f().title(p.titleId)).settledAmount).toBe("10.01");
  db().accounts.find((a) => a.id === cid(200))!.status = "inactive";
  await expect(settle([line(sale.invoice[1]!.titleId, "1")])).rejects.toMatchObject({
    code: "validation_failed",
  });
  db().accounts.find((a) => a.id === cid(200))!.status = "active";
});
it("agrupamento rejeita contraparte/direção mista; adquirente abate débito e ajuste exige categoria e nota", async () => {
  await expect(settle([line(cid(1053), "1"), line(cid(1060), "1")])).rejects.toMatchObject({
    code: "validation_failed",
  });
  const lines = [line(cid(1060), "97.51"), line(cid(1061), "97.51"), line(cid(1062), "10")];
  const adjustment = { amount: "-1.01", categoryId: bill().categoryId };
  await expect(settle(lines, { adjustment })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "adjustment.note" }] },
  });
  const b = await settle(lines, { adjustment: { ...adjustment, note: "Diferença no extrato" } });
  expect(b.amount).toBe("184.01");
  expect(b.lines[2]!.amount).toBe("-10.00");
});
it("cofre nunca negativo: rollback inclui linhas, títulos e razão", async () => {
  const t = (await f().createTitle({ ...bill(), amount: "99999", installments: 1 })).items[0]!;
  await a().approveTitle(t.id, { version: t.version });
  const before = clone(db());
  await expect(settle([line(t.id, t.amount)], { accountId: cid(101) })).rejects.toMatchObject({
    code: "finance.insufficient_balance",
  });
  expect(db()).toEqual(before);
});
it("chave com titular auditada, pagamento integral conclui devolução e apaga chave; não estorna", async () => {
  const revealed = await f().revealPaymentKey(cid(1073));
  expect(revealed).toMatchObject({
    pixKey: "devolucao@example.test",
    holderName: db().sales.find((r) => r.id === cid(1070))!.payer!.name,
  });
  expect(JSON.stringify(db().audit)).not.toContain(revealed.pixKey);
  const b = await settle([line(cid(1073), "100")]);
  expect(db().paymentKeys[cid(1072)]).toBeUndefined();
  expect((await f().title(cid(1073))).paymentKeyMasked).toBeNull();
  await expect(a().reverseSettlement(b.lines[0]!.id, { reason: "Correção" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
  await expect(f().revealPaymentKey(cid(1073))).rejects.toMatchObject({ code: "finance.invalid_transition" });
});
it("não recebido cancela título, devolução e chave; anula pagamento, devolve saldo e exige outro recebedor", async () => {
  const sale = db().sales.find((s) => s.id === cid(1050))!;
  sale.refunds.push({
    ...clone(db().sales.find((s) => s.id === cid(1070))!.refunds[0]!),
    id: cid(1200),
    saleId: sale.id,
    paymentId: cid(1052),
    status: "pending",
    amount: "10.00",
  });
  db().paymentKeys[cid(1200)] = "sintetico@example.test";
  const own = { ...admin(), user: reception().user };
  await expect(
    createFinanceMock(own).markTitleNotReceived(cid(1053), { version: 1, reason: "PIX não chegou" }),
  ).rejects.toMatchObject({ code: "finance.self_approval" });
  const t = await a().markTitleNotReceived(cid(1053), { version: 1, reason: "PIX não chegou" });
  expect(t.flags).toContain("not_received");
  expect(t.status).toBe("cancelled");
  const updated = await createSalesMock(admin()).get(sale.id);
  expect(updated.openBalance).toBe("100.00");
  expect(updated.refunds[0]!.status).toBe("cancelled");
  expect(db().paymentKeys[cid(1200)]).toBeUndefined();
});
it("depósito atravessa trânsito, confirmação com centavos e nota obrigatória, sem caixa", async () => {
  const before = balance(db(), cid(101));
  const t = await f().createTransfer({
    kind: "deposit",
    fromAccountId: cid(101),
    toAccountId: cid(200),
    amount: "10.01",
  });
  expect(balance(db(), cid(101))).toBe(before - 1001n);
  invariants();
  await expect(f().confirmDeposit(t.id, { receivedAmount: "9.99" })).rejects.toMatchObject({
    code: "validation_failed",
    problem: { errors: [{ path: "note" }] },
  });
  await a().confirmDeposit(t.id, { receivedAmount: "9.99", note: "Diferença de contagem" });
  invariants();
  await expect(f().confirmDeposit(t.id, { receivedAmount: "9.99" })).rejects.toMatchObject({
    code: "finance.invalid_transition",
  });
  await expect(
    f().createTransfer({ kind: "transfer", fromAccountId: cid(100), toAccountId: cid(200), amount: "1" }),
  ).rejects.toMatchObject({ code: "validation_failed" });
});
it("extrato por unidade oculta saldo bancário e movimentos da outra unidade", async () => {
  const movement = await settle([line(cid(1060), "1")]);
  const local = await createFinanceMock(manager()).statement(cid(200), {});
  expect(local.balance).toBeNull();
  expect(local.items.some((m) => m.settlementBatchId === movement.id)).toBe(true);
  expect(local.items.every((m) => m.unitId === unitId())).toBe(true);
  expect((await f().statement(cid(200), {})).balance).toBe(money(balance(db(), cid(200))));
});
it("fluxo sem transferências, cartão pelo líquido, pessoas somente agregadas; nove tipos de alerta", async () => {
  const query = { from: "2026-11-14", to: "2026-11-30", groupBy: "day" as const };
  const flow = await f().cashFlow(query);
  C.CashFlowSchema.parse(flow);
  expect(flow.personSalesOpen).not.toBe("0.00");
  expect(JSON.stringify(flow)).not.toContain("personId");
  expect(cents(flow.overdueIn) > 0n).toBe(true);
  const before = flow.totals.realizedOut;
  await f().createTransfer({ kind: "transfer", fromAccountId: cid(200), toAccountId: cid(101), amount: "5" });
  expect((await f().cashFlow(query)).totals.realizedOut).toBe(before);
  await f().createPaidTitle({ ...bill(), amount: "1.00", accountId: cid(200), settledOn: "2026-11-14" });
  const recurring = await f().createRecurringPayable({ ...bill(), firstDueOn: "2026-12-01" });
  await f().submitRecurringPayable(recurring.id, { version: recurring.version });
  const kinds = new Set((await f().alerts({})).items.map((a) => a.kind));
  expect([...kinds]).toEqual(expect.arrayContaining(C.FINANCE_ALERT_KINDS.filter((k) => k !== "ledger_divergence")));
  const account = db().accounts[0]!;
  const original = account.balance;
  account.balance = "999.00";
  expect((await f().alerts({})).items.some((a) => a.kind === "ledger_divergence")).toBe(true);
  expect((await createFinanceMock(manager()).alerts({})).items.some((a) => a.kind === "ledger_divergence")).toBe(false);
  account.balance = original;
});
it("paginação de títulos ordena vencimentos e deixa sem data por último, filtros por id", async () => {
  const titles = await f().titles({ direction: "payable", limit: 2 });
  expect(titles.items).toHaveLength(2);
  expect(titles.nextCursor).toBeTruthy();
  const next = await f().titles({ direction: "payable", cursor: titles.nextCursor! });
  expect(next.items.every((t) => !titles.items.some((r) => r.id === t.id))).toBe(true);
  const all = [...titles.items, ...next.items];
  expect(all.at(-1)!.dueOn).toBeNull();
  const filtered = await f().titles({ companyId: cid(1000) });
  expect(filtered.items.every((t) => t.counterparty.id === cid(1000))).toBe(true);
});
it("edição sem alteração não incrementa a versão de empresa ou contrato", async () => {
  const c = await company().company(cid(1000));
  await expect(
    company().updateCompany(c.id, { version: c.version, corporateName: c.corporateName }),
  ).rejects.toMatchObject({ code: "validation_failed" });
  expect((await company().company(c.id)).version).toBe(c.version);
  const contract = await company().contract(cid(1010));
  await expect(
    company().updateContract(contract.id, {
      version: contract.version,
      startsOn: contract.startsOn,
      prices: contract.prices,
    }),
  ).rejects.toMatchObject({ code: "validation_failed" });
});
it("movimentos de transferência e estorno usam o dia da unidade, inclusive antes da meia-noite", async () => {
  const session = fin();
  session.units.find((u) => u.id === session.activeUnitId)!.timezone = "America/Manaus";
  const api = createFinanceMock(session);
  commerceMockControls.now = "2026-11-15T03:30:00Z";
  const t = await api.createTransfer({
    kind: "transfer",
    fromAccountId: cid(200),
    toAccountId: cid(101),
    amount: "1.01",
  });
  expect(
    db()
      .movements.filter((m) => m.refId === t.id)
      .map((m) => m.businessDate),
  ).toEqual(["2026-11-14", "2026-11-14"]);
  const other = { ...session, user: admin().user };
  await createFinanceMock(other).reverseSettlement(cid(1031), { reason: "Corrigir lançamento" });
  expect(db().movements.find((m) => m.kind === "settlement_reversal" && m.refId === cid(1031))?.businessDate).toBe(
    "2026-11-14",
  );
});
it("alerta do razão detecta divergência de lote e de total da fatura sem reparar o dado", async () => {
  const batch = db().batches[0]!,
    original = batch.amount;
  batch.amount = "0.01";
  expect((await f().alerts({})).items.some((a) => a.kind === "ledger_divergence")).toBe(true);
  expect(batch.amount).toBe("0.01");
  batch.amount = original;
  const sale = db().sales.find((s) => s.customerKind === "company")!,
    paid = sale.paidTotal;
  sale.paidTotal = "999.99";
  expect((await f().alerts({})).items.some((a) => a.kind === "ledger_divergence")).toBe(true);
  sale.paidTotal = paid;
});
