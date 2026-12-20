import { afterEach, beforeEach, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { bankLedgerBalance } from "@/mocks/commerce/bank-reconciliation";
import { getCommerceStore } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import { admin, cid, invariants, manager, reception, reset } from "../commerce/fixtures";
import { ofxFile } from "../support/ofx";

// O relógio dos testes está em 14/11/2026; o extrato da semente cobre de 25/10 a 13/11.
beforeEach(reset);
afterEach(invariants);
const BANK = cid(200);
const fin = () => getMockSession("financeiro");
const f = () => createFinanceMock(fin());
const db = () => getCommerceStore(admin());
const lineOf = async (memo: string) => {
  const { items } = await f().bankLines({ accountId: BANK, limit: 100 });
  return items.find((l) => l.memo === memo)!;
};
const pendings = async () => (await f().bankLines({ accountId: BANK, status: "pending" })).items;
const expense = () => db().categories.find((c) => c.direction === "expense" && !c.systemKey?.includes("tax"))!.id;
const reconcile = (lineIds: string[], resolution: C.BankResolution) =>
  f().reconcileBank({ accountId: BANK, items: [{ lineIds, resolution }] });

it("sugere só os pares sem dúvida e concilia todos de uma vez, com a data do banco", async () => {
  const { items, total } = await f().bankSuggestions(BANK);
  expect(total).toBe(3);
  expect(items.map((i) => [i.line.memo, i.kind])).toEqual([
    ["PAGAMENTO DE BOLETO", "title"],
    ["DEPOSITO EM DINHEIRO", "deposit"],
    ["PIX RECEBIDO", "title"],
  ]);
  const done = await f().reconcileBank({
    accountId: BANK,
    items: items.map((i) => ({ lineIds: [i.line.id], resolution: i.resolution })),
  });
  expect(done.items.map((r) => r.kind)).toEqual(["settlement", "deposit", "settlement"]);
  for (const r of done.items) expect(r.movements.map((m) => m.businessDate)).toEqual(r.lines.map((l) => l.postedOn));
  expect((await f().title(cid(1053))).status).toBe("settled");
  expect((await f().title(cid(1043))).settlements[0]!.settledOn).toBe("2026-11-13");
  expect(db().financeTransfers.find((t) => t.id === cid(1080))).toMatchObject({
    status: "done",
    movedOn: "2026-11-11",
    receivedOn: "2026-11-12",
  });
  expect((await f().bankSuggestions(BANK)).total).toBe(0);
  expect(await pendings()).toHaveLength(4);
});

it("explica a diferença entre o saldo do banco e o do CRM", async () => {
  const [account] = (await f().bankAccounts()).items;
  expect(account).toMatchObject({
    canWrite: true,
    pending: { count: 7, inflow: "730.00", outflow: "233.35" },
    coverage: { from: "2026-10-25", to: "2026-11-13", gaps: [] },
    balance: { bank: "496.65", crm: "0.00", difference: "496.65", pendingLines: "496.65", unexplained: "0.00" },
  });
  const { items } = await f().bankSuggestions(BANK);
  await f().reconcileBank({
    accountId: BANK,
    items: items.map((i) => ({ lineIds: [i.line.id], resolution: i.resolution })),
  });
  const after = (await f().bankAccounts()).items[0]!.balance!;
  expect(after).toMatchObject({ crm: "176.55", difference: "320.10", pendingLines: "320.10", unexplained: "0.00" });
});

it("a tarifa vira despesa paga no dia do banco e entra na lista de documentos que faltam", async () => {
  const fee = await lineOf("TARIFA PACOTE DE SERVICOS");
  const { items } = await reconcile([fee.id], {
    kind: "entry",
    unitId: admin().activeUnitId!,
    categoryId: expense(),
    counterparty: { kind: "other", name: "Banco sintético" },
    description: "Tarifa do pacote de serviços",
  });
  expect(items[0]).toMatchObject({ kind: "entry", movements: [{ amount: "-29.90", businessDate: "2026-11-12" }] });
  const missing = await f().missingDocuments({ month: "2026-11" });
  expect(missing).toMatchObject({
    count: 1,
    total: "29.90",
    items: [{ description: "Tarifa do pacote de serviços", paid: true }],
  });
  expect((await f().missingDocuments({ month: "2026-10" })).count).toBe(0);
});

it("anula o crédito estornado, ignora com motivo e transfere entre contas do mesmo CNPJ", async () => {
  const [credit, reversal, partner] = [
    await lineOf("TED RECEBIDA CLIENTE EXEMPLO"),
    await lineOf("ESTORNO TED RECEBIDA"),
    await lineOf("CREDITO EM CONTA PARCEIRO EXEMPLO"),
  ];
  await expect(reconcile([credit.id, partner.id], { kind: "offset" })).rejects.toMatchObject({
    code: "finance.reconciliation_mismatch",
  });
  await reconcile([credit.id, reversal.id], { kind: "offset" });
  await expect(reconcile([partner.id], { kind: "ignored", reason: "other" })).rejects.toMatchObject({
    code: "validation_failed",
  });
  const { items } = await reconcile([partner.id], { kind: "ignored", reason: "other", note: "Crédito de terceiros" });
  expect((await f().bankLines({ accountId: BANK, status: "ignored" })).items).toHaveLength(1);
  await f().undoBankReconciliation(items[0]!.id, { reason: "Motivo errado" });
  await expect(f().undoBankReconciliation(items[0]!.id, { reason: "De novo" })).rejects.toMatchObject({
    code: "finance.reconciliation_undone",
  });
  expect((await pendings()).map((l) => l.id)).toContain(partner.id);
  const safe = db().accounts.find((a) => a.kind === "safe" && a.legalEntityId === admin().units[0]!.legalEntityId)!;
  // O cofre tem saldo inicial de hoje: antes disso, o dinheiro já está contado nele.
  const fee = await lineOf("TARIFA PACOTE DE SERVICOS");
  await expect(reconcile([fee.id], { kind: "transfer", accountId: safe.id })).rejects.toMatchObject({
    problem: { errors: [{ path: "items.0.resolution.movedOn" }] },
  });
  const today = "2026-11-14";
  await f().uploadBankStatement(
    BANK,
    ofxFile({ from: today, to: today, lines: [{ on: today, amount: "-50.00", memo: "SAQUE" }] }),
  );
  const cash = await lineOf("SAQUE");
  expect((await f().bankLineOptions(cash.id)).accounts.map((a) => a.id)).toContain(safe.id);
  const before = bankLedgerBalance(admin(), safe.id);
  await reconcile([cash.id], { kind: "transfer", accountId: safe.id });
  expect(C.moneyToCents(bankLedgerBalance(admin(), safe.id)) - C.moneyToCents(before)).toBe(5000n);
});

it("liga o lançamento que já existe, segura o estorno enquanto há conciliação e solta depois de desfeita", async () => {
  const today = "2026-11-14";
  await f().uploadBankStatement(
    BANK,
    ofxFile({ from: today, to: today, lines: [{ on: today, amount: "30.01", memo: "PAGAMENTO EMPRESA EXEMPLO" }] }),
  );
  const [suggestion] = (await f().bankSuggestions(BANK)).items;
  expect(suggestion).toMatchObject({ kind: "movement", resolution: { kind: "match" } });
  const { items } = await reconcile([suggestion!.line.id], suggestion!.resolution);
  const approver = createFinanceMock(admin());
  await expect(approver.reverseSettlement(cid(1031), { reason: "Baixa errada" })).rejects.toMatchObject({
    code: "finance.movement_reconciled",
  });
  await f().undoBankReconciliation(items[0]!.id, { reason: "Par errado" });
  await approver.reverseSettlement(cid(1031), { reason: "Baixa errada" });
  expect((await f().bankMovements({ accountId: BANK })).items).toEqual([]);
  await expect(reconcile([suggestion!.line.id], suggestion!.resolution)).rejects.toMatchObject({
    code: "resource.not_found",
  });
});

it("o mesmo arquivo não duplica, o mês reenviado só traz o que faltava e o de outra conta é recusado", async () => {
  const lines = [
    { on: "2026-11-10", amount: "-15.00", memo: "TARIFA PIX" },
    { on: "2026-11-10", amount: "-15.00", memo: "TARIFA PIX" },
  ];
  const file = () => ofxFile({ from: "2026-11-01", to: "2026-11-14", lines, balance: "400.00" });
  expect(await f().uploadBankStatement(BANK, file())).toMatchObject({ created: true, lines: 2, added: 2 });
  expect(await f().uploadBankStatement(BANK, file())).toMatchObject({ created: false });
  const more = [...lines, { on: "2026-11-14", amount: "9.00", memo: "RENDIMENTO" }];
  expect(
    await f().uploadBankStatement(BANK, ofxFile({ from: "2026-11-01", to: "2026-11-14", lines: more })),
  ).toMatchObject({ lines: 3, added: 1 });
  expect((await f().bankStatements({ accountId: BANK })).items).toHaveLength(3);
  for (const other of [{ bank: "341" }, { account: "99999-9" }])
    await expect(
      f().uploadBankStatement(BANK, ofxFile({ from: "2026-11-01", to: "2026-11-14", lines, ...other })),
    ).rejects.toMatchObject({ code: "finance.bank_statement_other_account" });
  await expect(f().uploadBankStatement(BANK, new File(["não é extrato"], "x.ofx"))).rejects.toMatchObject({
    code: "finance.bank_statement_invalid",
  });
});

it("o erro de um item volta com a posição dele, e nada do envio fica gravado", async () => {
  const [deposit, pix] = [await lineOf("DEPOSITO EM DINHEIRO"), await lineOf("PIX RECEBIDO")];
  const error = await f()
    .reconcileBank({
      accountId: BANK,
      items: [
        { lineIds: [deposit.id], resolution: { kind: "deposit", transferId: cid(1080) } },
        {
          lineIds: [pix.id],
          resolution: { kind: "settlement", titles: [{ titleId: cid(1053), principal: "150.00" }] },
        },
      ],
    })
    .catch((e: unknown) => e);
  expect(error).toMatchObject({
    code: "finance.settlement_exceeds_open",
    problem: { errors: [{ path: "items.1.resolution.titles.0.principal" }] },
  });
  expect(await pendings()).toHaveLength(7);
  expect(db().financeTransfers.find((t) => t.id === cid(1080))!.status).toBe("in_transit");
});

it("cartões: o mês por adquirente, a taxa do cadastro e a de fato", async () => {
  const before = await f().cardReceivables({ month: "2026-11" });
  expect(before).toMatchObject({
    acquirers: [{ name: "Maquininha sintética", due: { titles: 2, gross: "200.00", fee: "4.98", net: "195.02" } }],
    total: { received: { amount: "0.00", contractedPercent: null } },
    days: [{ dueOn: "2026-11-14", status: "upcoming", open: "195.02" }],
  });
  const adjustment = db().categories.find((c) => c.systemKey === "card_fees")!.id;
  await f().createSettlement({
    accountId: BANK,
    settledOn: "2026-11-14",
    lines: [cid(1060), cid(1061)].map((titleId) => ({ titleId, principal: "97.51" })),
    adjustment: { amount: "-1.00", categoryId: adjustment },
  });
  expect(await f().cardReceivables({ month: "2026-11" })).toMatchObject({
    total: {
      received: { gross: "200.00", fee: "4.98", adjustments: "-1.00", amount: "194.02" },
    },
    acquirers: [{ received: { contractedPercent: "2.49", effectivePercent: "2.99" } }],
    days: [{ status: "received" }],
  });
});

it("a conta da rede é só de quem lê a rede; sem o financeiro, nada abre", async () => {
  expect((await createFinanceMock(manager()).bankAccounts()).items).toEqual([]);
  await expect(createFinanceMock(manager()).bankLines({ accountId: BANK })).rejects.toMatchObject({
    code: "resource.not_found",
  });
  await expect(createFinanceMock(reception()).bankAccounts()).rejects.toMatchObject({ code: "access.forbidden" });
});
