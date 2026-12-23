import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { emptyAddress } from "./companies";
import { contractDefaults } from "./contract-terms";
import { issueInvoice } from "./invoice";
import { newTitle, refreshTitle, titleView } from "./titles";
import { clone, commerceId as cid, day, money, now, post, stamp, type CommerceStore } from "./store";
/** Extrato sintético até ontem: o PIX do balcão, o depósito e a conta de hoje já têm o par no CRM; o resto, não. */
function seedBank(db: CommerceStore, on: (daysAgo: number) => string, imported: C.PersonStamp) {
  const importId = cid(1100);
  const rows: [daysAgo: number, amount: string, memo: string][] = [
    [6, "80.00", "TED RECEBIDA CLIENTE EXEMPLO"],
    [6, "-80.00", "ESTORNO TED RECEBIDA"],
    [5, "350.00", "CREDITO EM CONTA PARCEIRO EXEMPLO"],
    [3, "100.00", "PIX RECEBIDO"],
    [2, "200.00", "DEPOSITO EM DINHEIRO"],
    [2, "-29.90", "TARIFA PACOTE DE SERVICOS"],
    [1, "-123.45", "PAGAMENTO DE BOLETO"],
  ];
  db.bank.lines = rows.map(([daysAgo, amount, memo], i) => ({
    id: cid(1101 + i),
    importId,
    accountId: cid(200),
    postedOn: on(daysAgo),
    amount,
    fitId: `S${i + 1}`,
    memo,
    reference: null,
  }));
  db.bank.imports = [
    {
      id: importId,
      accountId: cid(200),
      periodStart: on(20),
      periodEnd: on(1),
      lines: rows.length,
      added: rows.length,
      balance: { amount: "496.65", on: on(1) },
      imported,
      content: "semente",
    },
  ];
}
const plainItem = {
  unitId: null,
  unitName: null,
  quantity: 1,
  listPrice: null,
  discountPercent: null,
  paymentMethod: null,
  description: null,
};
const contracted = (vaccine: { id: string; name: string }) => [
  { itemKind: "vaccine", itemId: vaccine.id, itemName: vaccine.name, price: "90.00" },
  { itemKind: "service", itemId: cid(500), itemName: "Taxa domiciliar sintética", price: "30.01" },
];
export function seed4b(db: CommerceStore, s: C.SessionContext) {
  const admin = getMockSession("admin"),
    finance = getMockSession("financeiro"),
    u = admin.units[0]!;
  const before = (days: number) => new Date(Date.parse(now()) - days * 86400000).toISOString();
  for (let i = 0; i < 2; i++)
    db.companies.push(
      C.ClientCompanySchema.parse({
        id: cid(1000 + i),
        cnpj: i ? "12ABC34501DE35" : "11222333000181",
        corporateName: i ? "Horizonte Inativa Exemplo Ltda." : "Aurora Serviços Exemplo Ltda.",
        tradeName: i ? "Horizonte Exemplo" : "Aurora Exemplo",
        stateRegistration: "ISENTO",
        municipalRegistration: null,
        billingEmail: "cobranca@example.test",
        address: emptyAddress,
        contact: { name: "Contato Sintético", email: "contato@example.test", phone: "+5582999990000" },
        contactHidden: false,
        activeContracts: 0,
        status: i ? "inactive" : "active",
        version: 1,
        createdAt: now(),
        updatedAt: now(),
      }),
    );
  const vaccine = getSuppliesStore(s).vaccines.find((v) => v.status === "active")!;
  for (const [i, status] of (["draft", "active", "ended"] as const).entries())
    db.contracts.push(
      C.CompanyContractSchema.parse({
        ...contractDefaults(u),
        id: cid(1010 + i),
        number: i + 1,
        company: db.companies[0],
        startsOn: "2026-01-01",
        endsOn: "2030-12-31",
        paymentTermDays: 0,
        installments: 3,
        lateFinePercent: "2.00",
        lateInterestPercent: "1.00",
        modality: "prepaid",
        status,
        createdAt: now(),
        updatedAt: now(),
        notes: "Contrato sintético de demonstração",
        prices: status === "draft" ? [] : contracted(vaccine),
        priceTables:
          status === "draft"
            ? []
            : [
                {
                  sequence: 0,
                  validFrom: "2026-01-01",
                  validTo: null,
                  status: "approved",
                  origin: "manual",
                  current: true,
                  items: contracted(vaccine).map((item) => ({ ...plainItem, ...item })),
                  created: stamp(finance),
                  approved: stamp(admin),
                },
              ],
        created: stamp(finance),
        activated: status === "draft" ? null : stamp(admin),
        ended: status === "ended" ? { ...stamp(admin), reason: "Vigência encerrada por solicitação" } : null,
        cancelled: null,
      }),
    );
  const sale = clone(db.sales.find((r) => r.status === "confirmed" && r.payments.length === 0)!);
  sale.id = cid(1020);
  sale.number = 20;
  sale.customerKind = "company";
  sale.billing = "invoice";
  sale.payer = null;
  sale.company = {
    companyId: cid(1000),
    corporateName: db.companies[0]!.corporateName,
    tradeName: db.companies[0]!.tradeName,
    cnpj: db.companies[0]!.cnpj,
    contractId: cid(1011),
    contractNumber: 2,
  };
  sale.items = [
    {
      ...sale.items[0]!,
      id: cid(1021),
      itemKind: "service",
      itemId: cid(500),
      itemName: "Taxa domiciliar sintética",
      beneficiary: null,
      intent: null,
      listPrice: "30.01",
      quantity: 3,
      total: "90.03",
      discount: null,
      discountAmount: "0.00",
      cancelledQuantity: 0,
    },
  ];
  sale.total = "90.03";
  sale.grossTotal = "90.03";
  sale.payments = [];
  sale.refunds = [];
  sale.requests = [];
  sale.draftInput = {
    unitId: u.id,
    customerKind: "company",
    contractId: cid(1011),
    payerPersonId: null,
    items: [{ itemKind: "service", itemId: cid(500), quantity: 3 }],
  };
  db.sales.push(sale);
  issueInvoice(db, admin, sale);
  const invoice = db.titles.filter((t) => t.meta?.saleId === sale.id);
  invoice[0]!.dueOn = day(admin, u.id, before(8));
  invoice[0]!.meta!.dueOn = invoice[0]!.dueOn;
  const t = invoice[1]!,
    v = titleView(db, admin, t);
  const batch: C.SettlementBatch = {
    id: cid(1030),
    direction: "receivable",
    account: { id: cid(200), name: "Banco sintético 1" },
    settledOn: day(admin),
    amount: t.gross,
    adjustment: null,
    reference: "Baixa sintética",
    recorded: stamp(finance),
    link: null,
    lines: [
      {
        id: cid(1031),
        titleId: t.id,
        titleDescription: v.description,
        direction: "receivable",
        principal: t.gross,
        interest: "0.00",
        fine: "0.00",
        discount: "0.00",
        withheld: "0.00",
        withholdings: [],
        amount: t.gross,
        reversed: null,
      },
    ],
  };
  db.batches.push(batch);
  post(db, "settlement", batch.id, s);
  refreshTitle(db, t);
  const supplier = getSuppliesStore(s).suppliers.find((v) => v.status === "active")!;
  const expense = db.categories.find((c) => c.direction === "expense")!;
  const payable = (
    i: number,
    origin: C.FinanceTitleOrigin,
    status: C.FinanceTitleStatus,
    flags: C.FinanceTitleFlag[],
  ) =>
    newTitle(db, finance, {
      id: cid(1040 + i),
      unitId: u.id,
      direction: "payable",
      origin,
      status,
      flags,
      amount: "123.45",
      dueOn: i === 0 ? null : day(admin),
      description: origin === "stock_receipt" ? `Nota fiscal nº ${100 + i} (série 1)` : `Conta administrativa ${i}`,
      documentNumber: String(100 + i),
      counterparty: { kind: "supplier", id: supplier.id, name: supplier.corporateName },
      category: i === 0 ? null : { id: expense.id, name: expense.name },
      approved: status === "approved" ? stamp(admin) : null,
    });
  payable(0, "stock_receipt", "to_review", ["duplicates_mismatch", "door_refusal"]).invoiceTotal = "123.45";
  payable(1, "stock_receipt", "to_review", ["approval_waived"]).invoiceTotal = "123.45";
  payable(2, "manual", "open", []);
  payable(3, "manual", "approved", []);
  // Independent synthetic counter sale: no cash movement for PIX/card until settlement.
  const counter = clone(db.sales.find((r) => r.id === cid(702))!);
  counter.id = cid(1050);
  counter.number = 21;
  counter.items = counter.items.map((i) => ({ ...i, id: cid(1051) }));
  counter.total = "100.00";
  counter.payments = [
    {
      ...db.sales.find((r) => r.payments.length)!.payments[0]!,
      id: cid(1052),
      method: "pix",
      amount: "100.00",
      tendered: null,
      change: null,
      pixE2eId: "E00000000202611110000SINTETICO00001",
      bankConfirmation: "pending",
      received: { ...stamp(getMockSession("recepcao")), at: before(4) },
    },
  ];
  db.sales.push(counter);
  const pix = newTitle(db, admin, {
    id: cid(1053),
    unitId: u.id,
    direction: "receivable",
    origin: "counter_pix",
    amount: "100.00",
    issuedOn: day(admin, u.id, before(4)),
    dueOn: day(admin, u.id, before(4)),
    saleId: counter.id,
    saleNumber: counter.number,
    description: "PIX a confirmar · venda nº 21",
    counterparty: { kind: "bank", id: null, name: "Banco" },
    documentNumber: counter.payments[0]!.pixE2eId,
    created: counter.payments[0]!.received,
    createdAt: before(4),
  });
  pix.paymentId = cid(1052);
  pix.accountId = cid(200);
  const acquirer = db.acquirers[0]!;
  for (let i = 0; i < 2; i++) {
    const card = newTitle(db, admin, {
      id: cid(1060 + i),
      unitId: u.id,
      direction: "receivable",
      origin: "card",
      amount: "100.00",
      feeAmount: "2.49",
      netAmount: "97.51",
      dueOn: day(admin),
      description: `Recebível de cartão · parcela ${i + 1}/2`,
      counterparty: { kind: "acquirer", id: acquirer.id, name: acquirer.name },
      installment: i + 1,
      installments: 2,
    });
    card.feeRule = clone(acquirer.feeRules[1]!);
    card.accountId = cid(200);
  }
  newTitle(db, admin, {
    id: cid(1062),
    unitId: u.id,
    direction: "payable",
    origin: "acquirer_debit",
    amount: "10.00",
    dueOn: day(admin, u.id, before(31)),
    createdAt: before(31),
    description: "Débito do adquirente · estorno sintético",
    counterparty: { kind: "acquirer", id: acquirer.id, name: acquirer.name },
  });
  const refundSale = clone(db.sales.find((r) => r.id === cid(705))!);
  refundSale.id = cid(1070);
  refundSale.number = 22;
  refundSale.payments = refundSale.payments.map((p) => ({
    ...p,
    id: cid(1071),
    method: "pix",
    tendered: null,
    change: null,
    pixE2eId: "E00000000202611110000SINTETICO00002",
    bankConfirmation: "confirmed",
  }));
  refundSale.refunds = refundSale.refunds.map((f) => ({
    ...f,
    id: cid(1072),
    saleId: refundSale.id,
    saleNumber: 22,
    paymentId: cid(1071),
    paymentMethod: "pix",
    method: "pix",
    status: "sent_to_finance",
    pixKeyMasked: "•••• test",
  }));
  db.sales.push(refundSale);
  db.paymentKeys[cid(1072)] = "devolucao@example.test";
  const refund = newTitle(db, admin, {
    id: cid(1073),
    unitId: u.id,
    direction: "payable",
    origin: "refund",
    amount: "100.00",
    dueOn: day(admin),
    description: "Devolução · venda nº 22",
    saleId: refundSale.id,
    saleNumber: 22,
    counterparty: { kind: "person", id: refundSale.payer!.personId, name: refundSale.payer!.name },
    paymentKeyMasked: "•••• test",
  });
  refund.refundId = cid(1072);
  const transfer: C.FinanceTransfer = {
    id: cid(1080),
    kind: "deposit",
    status: "in_transit",
    from: { id: cid(101), name: db.accounts.find((a) => a.id === cid(101))!.name, kind: "safe" },
    to: { id: cid(200), name: "Banco sintético 1", kind: "bank" },
    amount: money(20000n),
    receivedAmount: null,
    note: "Depósito sintético",
    receiveNote: null,
    movedOn: day(admin, u.id, before(3)),
    receivedOn: null,
    recorded: { ...stamp(finance), at: before(3) },
    received: null,
    reversed: null,
    fee: null,
  };
  db.financeTransfers.push(transfer);
  post(db, "transfer_dispatch", transfer.id);
  seedBank(db, (days) => day(admin, u.id, before(days)), { ...stamp(finance), at: before(1) });
}
