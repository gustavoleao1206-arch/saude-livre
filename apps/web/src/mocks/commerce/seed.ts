import { seed4b } from "./seed-4b";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { getPatientStore } from "@/mocks/patients/store";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { commerceId as cid, now, day, roleIds, post, reconcile, type CommerceStore, type StoredSale } from "./store";

export function seedCommerce(session: C.SessionContext): CommerceStore {
  const units = getMockSession().units;
  const base = { status: "active" as const, version: 1, createdAt: now(), updatedAt: now() };
  const actor = { userId: getMockSession("recepcao").user.id, name: "Davi Exemplo", at: now() };
  const approver = { userId: getMockSession("gerente").user.id, name: "Bruno Modelo", at: now() };
  const db: CommerceStore = {
    bank: { imports: [], lines: [], reconciliations: [] },
    packages: [],
    packageTerms: [],
    packageSnapshots: {},
    packageCancellationDoses: {},
    packageReviews: {},
    packageTermDocuments: [],
    packageTermSettings: {},
    companies: [],
    contracts: [],
    imports: [],
    amendmentDrafts: {},
    contractEditors: {},
    batches: [],
    financeTransfers: [],
    paymentKeys: {},
    incomes: [],
    reversals: [],
    recurring: [],
    audit: [],
    accounts: [],
    movements: [],
    openings: [],
    settings: [],
    acquirers: [],
    categories: [],
    services: [],
    prices: [],
    limits: [],
    sales: [],
    sessions: [],
    transfers: [],
    entitlements: [],
    titles: [],
    printed: [],
    requestMasks: {},
    refundSessions: {},
  };
  units.forEach((u, i) => {
    for (const [offset, kind, name] of [
      [0, "cash_register", "Caixa 1"],
      [1, "safe", "Cofre"],
      [2, "cash_register", "Caixa 2"],
    ] as const)
      db.accounts.push({
        ...base,
        id: cid(100 + i * 10 + offset),
        kind,
        name: `${name} · ${u.name}`,
        legalEntityId: u.legalEntityId,
        legalEntityName: u.legalEntityName,
        unitId: u.id,
        unitName: u.name,
        bankCode: null,
        branch: null,
        accountNumber: null,
        balance: "0.00",
        hasMovements: false,
      });
  });
  [...new Set(units.map((u) => u.legalEntityId))].forEach((entity, i) => {
    const u = units.find((u) => u.legalEntityId === entity)!;
    for (const kind of ["bank", "transit"] as const)
      db.accounts.push({
        ...base,
        id: cid(200 + i * 10 + (kind === "bank" ? 0 : 1)),
        kind,
        name: kind === "bank" ? `Banco sintético ${i + 1}` : `Trânsito ${i + 1}`,
        legalEntityId: entity,
        legalEntityName: u.legalEntityName,
        unitId: null,
        unitName: null,
        bankCode: kind === "bank" ? "001" : null,
        branch: kind === "bank" ? "1234" : null,
        accountNumber: kind === "bank" ? "12345-6" : null,
        balance: "0.00",
        hasMovements: false,
      });
  });
  db.accounts
    .filter((a) => a.kind === "safe" || a.id === cid(100) || a.id === cid(110))
    .forEach((a, i) => {
      const opening: C.FinanceOpening = {
        id: cid(300 + i),
        account: { id: a.id, name: a.name, kind: a.kind, unitName: a.unitName },
        amount: a.kind === "safe" ? "2000.00" : "100.00",
        note: "Implantação sintética",
        status: "approved",
        requested: actor,
        decided: approver,
        rejected: null,
      };
      db.openings.push(opening);
      post(db, "opening", opening.id);
    });
  units.forEach((u) => {
    const bank = db.accounts.find((a) => a.kind === "bank" && a.legalEntityId === u.legalEntityId)!;
    db.settings.push({
      unitId: u.id,
      unitName: u.name,
      receivingAccount: { id: bank.id, name: bank.name },
      cashTolerance: "1.00",
      cashExpenseLimit: "100.00",
      cashIncomeLimit: "500.00",
      version: 1,
    });
  });
  db.categories = C.FINANCE_SYSTEM_CATEGORIES.map((c, i) => ({
    id: cid(400 + i),
    direction: c.direction,
    name: c.name,
    parentId: null,
    parentName: null,
    systemKey: c.key,
    status: "active",
    version: 1,
  }));
  db.acquirers.push({
    id: cid(450),
    name: "Maquininha sintética",
    settlementAccount: { id: cid(200), name: "Banco sintético 1", legalEntityName: units[0]!.legalEntityName },
    status: "active",
    version: 1,
    feeRules: C.CARD_MODES.map((mode, i) => ({
      id: cid(460 + i),
      mode,
      installmentsFrom: mode === "installment_merchant" ? 2 : 1,
      installmentsTo: mode === "installment_merchant" ? 12 : 1,
      feePercent: mode === "debit" ? "1.50" : "2.49",
      firstSettlementDays: mode === "debit" ? 1 : 30,
      intervalDays: 30,
      validFrom: "2026-01-01T00:00:00Z",
      created: approver,
    })),
  });
  db.services.push({
    ...base,
    id: cid(500),
    name: "Taxa domiciliar sintética",
    description: "Atendimento em domicílio",
  });
  const vaccines = getSuppliesStore(session).vaccines.filter((v) => v.status === "active");
  [
    ...vaccines.map((v) => ({ itemKind: "vaccine" as const, itemId: v.id })),
    { itemKind: "service" as const, itemId: cid(500) },
  ].forEach((r, i) =>
    db.prices.push({
      ...r,
      id: cid(510 + i),
      unitId: null,
      unitName: null,
      price: i === 3 ? "50.00" : "100.00",
      validFrom: "2026-01-01T00:00:00Z",
      created: approver,
      cancelled: null,
    }),
  );
  db.prices.push({
    id: cid(520),
    itemKind: "vaccine",
    itemId: vaccines[0]!.id,
    unitId: units[1]!.id,
    unitName: units[1]!.name,
    price: "90.00",
    validFrom: "2025-12-01T00:00:00Z",
    created: approver,
    cancelled: null,
  });
  db.limits = Object.entries(roleIds).map(([key, roleId]) => ({
    roleId,
    roleName: (
      { network_admin: "Administrador", unit_manager: "Gerente", reception: "Recepção", cashier: "Caixa" } as Record<
        string,
        string
      >
    )[key]!,
    scope: key === "network_admin" ? "network" : "unit",
    configured: true,
    maxPercent: C.DEFAULT_SALE_DISCOUNT_LIMITS[key]!,
  }));
  for (const [i, status] of [
    [0, "open"],
    [1, "submitted"],
  ] as const) {
    const u = units[i]!;
    db.sessions.push({
      id: cid(600 + i),
      unitId: u.id,
      register: { id: cid(100 + i * 10), name: `Caixa 1 · ${u.name}` },
      operator: actor,
      businessDate: day(session, u.id),
      status,
      openingCounted: "100.00",
      openingExpected: "100.00",
      openingDifference: "0.00",
      openingReview: null,
      closingCounted: status === "submitted" ? "95.00" : null,
      closingExpected: "100.00",
      difference: status === "submitted" ? "-5.00" : null,
      closeKind: null,
      confirmationNote: null,
      openedAt: now(),
      submittedAt: status === "submitted" ? now() : null,
      closed: null,
      version: 1,
      expenses: [],
    });
  }
  const people = getPatientStore(session.tenant.id).people;
  const p = people.find((p) => p.status === "active" && p.cpf && p.phones.length && p.isPatient)!;
  const payer = { personId: p.id, name: p.socialName ?? p.fullName };
  for (let i = 0; i < 7; i++) {
    const u = units[i === 6 ? 1 : 0]!;
    const status = i === 0 ? "draft" : i === 1 ? "awaiting_approval" : "confirmed";
    const paid = i >= 3 && i < 6 ? (i === 3 ? "50.00" : "100.00") : "0.00";
    const item: C.SaleItem = {
      id: cid(710 + i),
      itemKind: "vaccine",
      itemId: vaccines[0]!.id,
      itemName: vaccines[0]!.name,
      beneficiary: payer,
      quantity: 1,
      cancelledQuantity: i === 5 ? 1 : 0,
      intent: "scheduled",
      listPrice: u.id === units[1]!.id ? "90.00" : "100.00",
      discount: i === 1 ? { kind: "amount", value: "20.00" } : null,
      discountAmount: i === 1 ? "20.00" : "0.00",
      total: i === 5 ? "0.00" : i === 1 ? "80.00" : u.id === units[1]!.id ? "90.00" : "100.00",
    };
    const sale: StoredSale = {
      id: cid(700 + i),
      unitId: u.id,
      unitName: u.name,
      legalEntityId: u.legalEntityId,
      number: status === "confirmed" ? i + 1 : null,
      customerKind: "person",
      payer,
      company: null,
      billing: "counter",
      invoice: [],
      status,
      paymentStatus: "unpaid",
      grossTotal: "100.00",
      discountTotal: "0.00",
      total: item.total,
      paidTotal: "0.00",
      refundedTotal: "0.00",
      refundPendingTotal: "0.00",
      openBalance: item.total,
      saleDiscount: i === 1 ? { kind: "percent", value: "20.00" } : null,
      items: [item],
      payments: [],
      refunds: [],
      requests: [],
      entitlements: { pending: 0, cancelled: 0, other: 0 },
      notes: "Venda sintética",
      created: actor,
      confirmed:
        status === "confirmed"
          ? { ...actor, at: i === 2 ? new Date(Date.parse(now()) - 25 * 3600000).toISOString() : now() }
          : null,
      cancelled: null,
      version: 1,
      authorIds: [actor.userId],
      draftInput: {
        unitId: u.id,
        payerPersonId: p.id,
        items: [
          { itemKind: "vaccine", itemId: item.itemId, beneficiaryPersonId: p.id, quantity: 1, intent: "scheduled" },
        ],
        saleDiscount: i === 1 ? { kind: "percent", value: "20.00" } : null,
      },
    };
    db.sales.push(sale);
    if (paid !== "0.00") {
      sale.payments.push({
        id: cid(730 + i),
        method: "cash",
        amount: paid,
        tendered: paid,
        change: "0.00",
        acquirerName: null,
        cardBrand: null,
        cardMode: null,
        installments: null,
        nsu: null,
        pixE2eId: null,
        bankReference: null,
        receiptNumber: i,
        unitId: u.id,
        sessionId: cid(600),
        received: actor,
        bankConfirmation: "not_applicable",
        corrected: null,
      });
      post(db, "payment", cid(730 + i));
    }
    if (status === "confirmed")
      db.entitlements.push({
        id: cid(750 + i),
        saleId: sale.id,
        saleNumber: sale.number!,
        saleItemId: item.id,
        soldUnitId: u.id,
        vaccineId: item.itemId,
        vaccineName: item.itemName,
        beneficiary: payer,
        doseIndex: 1,
        intent: "scheduled",
        status: i === 5 ? "cancelled" : "pending",
        applicationUnitId: null,
        createdAt: now(),
        cancelledAt: i === 5 ? now() : null,
      });
    if (i === 5) {
      sale.status = "cancelled";
      sale.cancelled = { ...approver, reason: "Pedido sintético aprovado" };
      sale.refunds.push({
        id: cid(760),
        saleId: sale.id,
        saleNumber: sale.number!,
        unitId: u.id,
        paymentId: cid(735),
        paymentMethod: "cash",
        method: "cash",
        amount: "100.00",
        status: "pending",
        pixKeyMasked: null,
        reversalNsu: null,
        receiptNumber: null,
        created: approver,
        executed: null,
        rerouted: null,
      });
    }
    if (i === 1)
      sale.requests.push({
        id: cid(770),
        saleId: sale.id,
        saleNumber: null,
        unitId: u.id,
        kind: "discount",
        status: "pending",
        saleVersion: 1,
        customerKind: "person",
        invoice: [],
        payerName: payer.name,
        grossTotal: "100.00",
        discountTotal: "20.00",
        total: "80.00",
        discountPercent: "20.00",
        courtesy: false,
        payment: null,
        items: [],
        newTotal: null,
        refundPlan: [],
        refundTotal: "0.00",
        hasPixKey: false,
        reason: "Desconto solicitado no balcão",
        requested: actor,
        decided: null,
        decisionNote: null,
      });
  }
  db.transfers.push({
    id: cid(780),
    kind: "cash_withdrawal",
    sessionId: cid(600),
    unitId: units[0]!.id,
    amount: "50.00",
    receivedAmount: null,
    status: "pending_receipt",
    note: "Sangria sintética",
    created: actor,
    received: null,
    cancelled: null,
  });
  post(db, "dispatch", cid(780));
  seed4b(db, session);
  reconcile(db);
  return db;
}
