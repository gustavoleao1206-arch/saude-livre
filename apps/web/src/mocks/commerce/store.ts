import * as C from "@sl/contracts";
import type { z } from "zod";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getPatientStore } from "@/mocks/patients/store";
import { getSuppliesStore } from "@/mocks/supplies/store";
import type { StoredTermDocument, StoredTermSettings } from "@/mocks/packages/terms";
import type { StoredImport } from "./contract-imports";
import type { StoredAmendment } from "./contract-terms";
import { seedCommerce } from "./seed";

export const commerceId = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const roleIds = {
  network_admin: commerceId(901),
  unit_manager: commerceId(902),
  reception: commerceId(904),
  cashier: commerceId(905),
};
export const commerceMockControls = {
  latencyMs: 100,
  now: undefined as string | undefined,
  memberships: {} as Record<string, { roleId: string; unitId: string | null }[]>,
};
export const now = () => new Date(commerceMockControls.now ?? Date.now()).toISOString();
export const clone = <T>(v: T): T => structuredClone(v);
export const id = () => crypto.randomUUID();
export const money = C.centsToMoney;
export const cents = C.moneyToCents;
export const sum = (values: string[]) => values.reduce((a, v) => a + cents(v), 0n);
export const stamp = (s: C.SessionContext): C.PersonStamp => ({ userId: s.user.id, name: s.user.name, at: now() });
export function fail(code: C.ProblemCode, path?: string, detail?: string): never {
  const info = C.problemCodeInfo(code);
  path ??= "field" in info ? info.field : undefined;
  throw new ProblemError(
    problemFromCode(code, {
      detail,
      ...(path ? { errors: [{ path, message: detail ?? C.problemCodeInfo(code).message }] } : {}),
    }),
  );
}
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new ProblemError(
      problemFromCode("validation_failed", {
        errors: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      }),
    );
  return result.data;
}
export async function authorize(s: C.SessionContext, permission: C.PermissionCode, network = false) {
  if (commerceMockControls.latencyMs) await new Promise((r) => setTimeout(r, commerceMockControls.latencyMs));
  const moduleRead = permission.startsWith("sales.")
    ? "sales.read"
    : permission.startsWith("finance.")
      ? "finance.read"
      : permission.startsWith("companies.")
        ? "companies.read"
        : permission;
  if (!s.permissions.includes(moduleRead) || !(network ? s.networkPermissions : s.permissions).includes(permission))
    fail("access.forbidden");
}
export function unit(s: C.SessionContext, unitId: string, permission: C.PermissionCode, filter = true) {
  const row = s.units.find((u) => u.id === unitId);
  if (!row || (!s.networkPermissions.includes(permission) && unitId !== s.activeUnitId))
    fail(
      filter ? "validation_failed" : "resource.not_found",
      filter ? "unitId" : undefined,
      "Selecione uma unidade em que você tem esta permissão.",
    );
  return row;
}
export function day(s: C.SessionContext, unitId = s.activeUnitId!, at = now()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: s.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(at));
}
export function version(row: { version: number }, v: { version: number }) {
  if (row.version !== v.version)
    fail(
      "resource.version_conflict",
      "version",
      "O registro mudou. Recarregue, confira os dados atuais e confirme novamente.",
    );
}
export function find<T extends { id: string }>(rows: T[], key: string): T {
  return rows.find((r) => r.id === key) ?? fail("resource.not_found");
}
export function page<T extends { id: string }>(rows: T[], q: { cursor?: string; limit?: number }) {
  const start = q.cursor ? rows.findIndex((r) => r.id === q.cursor) + 1 : 0;
  if (q.cursor && !start) fail("validation_failed", "cursor");
  const items = rows.slice(start, start + (q.limit ?? 30));
  return clone({ items, nextCursor: start + items.length < rows.length ? items.at(-1)!.id : null });
}
export const matches = (q: string | undefined, name: string) =>
  !q || name.toLocaleLowerCase("pt-BR").includes(q.toLocaleLowerCase("pt-BR"));
export type Movement = {
  id: string;
  accountId: string;
  unitId: string | null;
  kind: C.FinanceMovementKind;
  amount: string;
  refId: string;
  reversesId: string | null;
  at: string;
  businessDate?: string;
  recorded?: C.PersonStamp;
};
export type Title = {
  id: string;
  paymentId: string | null;
  refundId: string | null;
  accountId: string | null;
  unitId: string;
  origin: C.FinanceTitleOrigin;
  direction: "receivable" | "payable";
  counterparty?: C.FinanceCounterparty;
  installment: number;
  gross: string;
  fee: string;
  net: string;
  remaining: string;
  status: C.FinanceTitleStatus;
  dueOn: string | null;
  meta?: Omit<C.FinanceTitle, "status" | "amount" | "settledAmount" | "openAmount" | "overdue" | "approvalRequired">;
  contractId?: string;
  amountChangedBy?: string;
  stockReceiptId?: string;
  invoiceTotal?: string;
  /** ADR-0057: o que será retido do fornecedor, previsto na conta a pagar. */
  planned?: C.Withholding[];
  feeRule: C.CardFeeRule | null;
};
export type StoredSession = C.CashSession & { expenses: C.CashExpense[]; openingReviewedCounted?: string };
export type StoredSale = Omit<C.Sale, "payments" | "refunds"> & {
  payments: (C.SalePayment & { acquirerId?: string })[];
  refunds: (C.SaleRefund & { requestId?: string })[];
  authorIds: string[];
  draftInput: C.SaleCreateRequest;
};
/** ADR-0059: o extrato enviado, os lançamentos do banco e o destino de cada um. */
export interface BankStore {
  imports: (Omit<C.BankStatementImport, "beforeOpening"> & { content: string })[];
  lines: {
    id: string;
    importId: string;
    accountId: string;
    postedOn: string;
    amount: string;
    fitId: string;
    memo: string;
    reference: string | null;
  }[];
  reconciliations: C.BankReconciliation[];
}
export interface CommerceStore {
  bank: BankStore;
  packages: C.VaccinePackageDetail[];
  packageTerms: C.PackageTerm[];
  packageSnapshots: Record<string, string[]>;
  packageCancellationDoses: Record<string, Record<string, string[]>>;
  /** (ADR-0065) O que foi conferido em cada contratação, os termos enviados e os dados de cada unidade. */
  packageReviews: Record<string, Record<string, string>>;
  packageTermDocuments: StoredTermDocument[];
  packageTermSettings: Record<string, StoredTermSettings>;

  companies: C.ClientCompany[];
  contracts: C.CompanyContract[];
  /** (ADR-0067) As importações de contrato e o que cada aditivo pendente muda. */
  imports: StoredImport[];
  amendmentDrafts: Record<string, StoredAmendment>;
  /** Quem alterou o rascunho de cada contrato: não ativa. */
  contractEditors: Record<string, string[]>;
  batches: C.SettlementBatch[];
  financeTransfers: C.FinanceTransfer[];
  paymentKeys: Record<string, string>;
  incomes: (C.CashIncome & { sessionId: string; unitId: string })[];
  reversals: C.CashReversalRequest[];
  recurring: C.FinanceRecurringPayable[];
  audit: { action: string; refId: string; actor: C.PersonStamp }[];
  accounts: C.FinanceAccount[];
  movements: Movement[];
  openings: C.FinanceOpening[];
  settings: C.FinanceUnitSettings[];
  acquirers: C.CardAcquirer[];
  categories: C.FinanceCategory[];
  services: C.SaleService[];
  prices: C.SalePriceEntry[];
  limits: C.SaleDiscountLimit[];
  sales: StoredSale[];
  sessions: StoredSession[];
  transfers: C.CashTransfer[];
  entitlements: C.DoseEntitlement[];
  titles: Title[];
  printed: string[];
  requestMasks: Record<string, string>;
  refundSessions: Record<string, string>;
}
const stores = new Map<string, CommerceStore>();
export function getCommerceStore(s: C.SessionContext) {
  let db = stores.get(s.tenant.id);
  if (!db) {
    db = seedCommerce(s);
    stores.set(s.tenant.id, db);
  }
  return db;
}
export function resetCommerceStore() {
  stores.clear();
  commerceMockControls.now = undefined;
  commerceMockControls.memberships = {};
}
/** All mutation bodies are synchronous, after authorization. Roll back the entire transaction on error. */
export function atomic<T>(db: CommerceStore, operation: () => T): T {
  const before = clone(db);
  try {
    const result = operation();
    reconcile(db);
    return clone(result);
  } catch (error) {
    Object.assign(db, before);
    throw error;
  }
}
export function balance(db: CommerceStore, accountId: string) {
  return db.movements
    .filter((m) => m.accountId === accountId)
    .reduce((a, m) => a + (m.amount.startsWith("-") ? -cents(m.amount.slice(1)) : cents(m.amount)), 0n);
}
/** O lançamento que o estorno desfaz: pelo próprio registro ou pela linha da baixa. */
export function reversedMovement(db: CommerceStore, m: Pick<Movement, "kind" | "refId" | "reversesId">): string | null {
  if (m.kind === "reversal") return m.reversesId;
  if (m.kind !== "settlement_reversal") return null;
  const batch = db.batches.find((b) => b.lines.some((l) => l.id === m.refId));
  return db.movements.find((o) => o.kind === "settlement" && o.refId === batch?.id)?.id ?? null;
}
function append(
  db: CommerceStore,
  accountId: string,
  kind: C.FinanceMovementKind,
  value: bigint,
  refId: string,
  reversesId: string | null = null,
  context?: { unitId: string | null; businessDate: string; recorded: C.PersonStamp },
) {
  if (value === 0n) return;
  const account = find(db.accounts, accountId);
  if (account.status !== "active") fail("finance.account_inactive");
  // ADR-0059 §7: o lançamento conciliado com o extrato só se estorna depois de desfeita a conciliação.
  const reversed = reversedMovement(db, { kind, refId, reversesId });
  if (reversed && db.bank.reconciliations.some((r) => !r.undone && r.movements.some((m) => m.id === reversed)))
    fail("finance.movement_reconciled");
  if (
    db.movements.some(
      (m) =>
        m.accountId === accountId &&
        m.kind === kind &&
        m.refId === refId &&
        (kind !== "reversal" || m.reversesId === reversesId),
    )
  )
    fail("finance.invalid_transition");
  const sign = C.FINANCE_MOVEMENT_SIGNS[kind];
  if ((sign === "+" && value < 0n) || (sign === "-" && value > 0n)) throw new Error("Sinal inválido no razão");
  if (C.NON_NEGATIVE_ACCOUNT_KINDS.includes(account.kind) && balance(db, accountId) + value < 0n)
    fail(
      account.kind === "cash_register" && !db.financeTransfers.some((t) => t.id === refId)
        ? "cash.insufficient_balance"
        : "finance.insufficient_balance",
      "amount",
    );
  db.movements.push({
    id: id(),
    accountId,
    unitId: account.unitId,
    kind,
    amount: money(value),
    refId,
    reversesId,
    at: now(),
    ...context,
  });
}
/** Single writer. Monetary amounts and account identifiers are derived from business records. */
export function post(
  db: CommerceStore,
  kind:
    | "opening"
    | "payment"
    | "refund"
    | "income"
    | "cash_reversal"
    | "expense"
    | "dispatch"
    | "receive"
    | "supply"
    | "opening_difference"
    | "closing_difference"
    | "reversal"
    | "settlement"
    | "settlement_reversal"
    | "transfer_direct"
    | "transfer_dispatch"
    | "transfer_receive"
    | "transfer_reversal",
  refId: string,
  actorSession?: C.SessionContext,
) {
  if (kind === "settlement" || kind === "settlement_reversal") {
    const batch =
      kind === "settlement"
        ? find(db.batches, refId)
        : (db.batches.find((b) => b.lines.some((l) => l.id === refId)) ?? fail("resource.not_found"));
    const account = find(db.accounts, batch.account.id);
    const units = [...new Set(batch.lines.map((l) => find(db.titles, l.titleId).unitId))];
    const line = kind === "settlement_reversal" ? find(batch.lines, refId) : null;
    if (line && !line.reversed) fail("finance.invalid_transition");
    const actor = line?.reversed ?? batch.recorded;
    const unitId = account.unitId ?? (units.length === 1 ? units[0]! : null);
    const date = new Intl.DateTimeFormat("en-CA", {
      timeZone: actorSession?.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(actor.at));
    // O ajuste da adquirente volta com a última linha (ADR-0059 §3.6): a baixa estornada por inteiro soma zero.
    const adjustment = line && batch.lines.every((l) => l.reversed) ? cents(batch.adjustment?.amount ?? "0") : 0n;
    const value =
      cents(line?.amount ?? batch.amount) * (batch.direction === "receivable" ? 1n : -1n) * (line ? -1n : 1n) -
      adjustment;
    append(db, account.id, kind, value, refId, null, {
      unitId,
      businessDate: line ? date : batch.settledOn,
      recorded: actor,
    });
    return;
  }
  if (kind === "transfer_reversal") {
    const transfer = find(db.financeTransfers, refId);
    if (!transfer.reversed || !actorSession) fail("finance.invalid_transition");
    // A ordem inversa repõe a saída do trânsito antes de retirar a entrada.
    const originals = db.movements
      .filter((m) => (m.refId === refId || m.refId === `${refId}:receive`) && m.kind !== "reversal")
      .slice()
      .reverse();
    for (const movement of originals) {
      append(db, movement.accountId, "reversal", -cents(movement.amount), refId, movement.id, {
        unitId: movement.unitId,
        businessDate: day(actorSession, movement.unitId ?? actorSession.activeUnitId!),
        recorded: transfer.reversed,
      });
    }
    return;
  }
  if (["transfer_direct", "transfer_dispatch", "transfer_receive"].includes(kind)) {
    const t = find(db.financeTransfers, refId),
      from = find(db.accounts, t.from.id),
      to = find(db.accounts, t.to.id);
    if (from.legalEntityId !== to.legalEntityId) fail("finance.entity_mismatch");
    const transit =
      db.accounts.find((a) => a.kind === "transit" && a.legalEntityId === from.legalEntityId) ??
      fail("resource.not_found");
    const actor = t.received ?? t.recorded;
    const businessDate = kind === "transfer_receive" ? t.receivedOn! : t.movedOn;
    const unitId = from.kind === "safe" ? from.unitId : to.kind === "safe" ? to.unitId : (from.unitId ?? to.unitId);
    const context = { unitId, businessDate, recorded: actor };
    if (kind === "transfer_receive") {
      if (t.status !== "done" || t.receivedAmount === null) fail("finance.invalid_transition");
      const received = cents(t.receivedAmount);
      append(db, transit.id, "cash_difference", received - cents(t.amount), refId + ":receive", null, context);
      append(db, transit.id, "transfer_out", -received, refId, null, context);
      append(db, to.id, "transfer_in", received, refId, null, context);
    } else {
      append(db, from.id, "transfer_out", -cents(t.amount), refId, null, context);
      append(
        db,
        kind === "transfer_dispatch" ? transit.id : to.id,
        "transfer_in",
        cents(t.amount),
        refId,
        null,
        context,
      );
    }
    return;
  }
  if (kind === "opening") {
    const r = find(db.openings, refId);
    if (r.status !== "approved" || db.movements.some((m) => m.accountId === r.account.id))
      fail("finance.opening_closed");
    append(db, r.account.id, "opening", cents(r.amount), r.id);
    return;
  }
  if (kind === "payment" || kind === "reversal") {
    const p = db.sales.flatMap((s) => s.payments).find((p) => p.id === refId) ?? fail("resource.not_found");
    const session = find(db.sessions, p.sessionId);
    if (kind === "payment") {
      append(db, session.register.id, "sale_payment", cents(p.amount), refId);
      return;
    }
    const original =
      db.movements.find((m) => m.kind === "sale_payment" && m.refId === p.id) ?? fail("resource.not_found");
    if (!p.corrected) fail("finance.invalid_transition");
    append(db, original.accountId, "reversal", -cents(original.amount), p.id, original.id);
    return;
  }
  if (kind === "refund") {
    const r = db.sales.flatMap((s) => s.refunds).find((r) => r.id === refId) ?? fail("resource.not_found");
    const session = find(db.sessions, db.refundSessions[r.id]!);
    append(db, session.register.id, "sale_refund", -cents(r.amount), refId);
    return;
  }
  if (kind === "income") {
    const income = find(db.incomes, refId);
    const session = find(db.sessions, income.sessionId);
    append(db, session.register.id, "cash_income", cents(income.amount), refId);
    return;
  }
  if (kind === "cash_reversal") {
    const request = find(db.reversals, refId);
    if (request.status !== "approved") fail("finance.invalid_transition");
    const originals = db.movements.filter((m) => m.refId === request.targetId && m.kind !== "reversal");
    if (!originals.length) fail("finance.invalid_transition");
    for (const m of originals) {
      const value = m.amount.startsWith("-") ? cents(m.amount.slice(1)) : -cents(m.amount);
      append(db, m.accountId, "reversal", value, refId, m.id);
    }
    return;
  }
  if (kind === "expense") {
    const session = db.sessions.find((s) => s.expenses.some((e) => e.id === refId)) ?? fail("resource.not_found");
    append(db, session.register.id, "cash_expense", -cents(find(session.expenses, refId).amount), refId);
    return;
  }
  if (kind === "opening_difference" || kind === "closing_difference") {
    const s = find(db.sessions, refId);
    const counted = kind === "opening_difference" ? (s.openingReviewedCounted ?? s.openingCounted) : s.closingCounted!;
    append(db, s.register.id, "cash_difference", cents(counted) - balance(db, s.register.id), `${refId}:${kind}`);
    return;
  }
  const t = find(db.transfers, refId),
    session = find(db.sessions, t.sessionId);
  const register = find(db.accounts, session.register.id);
  const safe =
    db.accounts.find((a) => a.unitId === t.unitId && a.kind === "safe" && a.status === "active") ??
    fail("cash.no_safe");
  const transit =
    db.accounts.find((a) => a.kind === "transit" && a.legalEntityId === register.legalEntityId) ??
    fail("resource.not_found");
  if (kind === "dispatch") {
    append(db, register.id, "transfer_out", -cents(t.amount), refId);
    append(db, transit.id, "transfer_in", cents(t.amount), refId);
  } else if (kind === "supply") {
    append(db, safe.id, "transfer_out", -cents(t.amount), refId);
    append(db, register.id, "transfer_in", cents(t.amount), refId);
  } else {
    const received = cents(t.receivedAmount!);
    // Clear exactly the dispatched amount; variance belongs to this transfer, never another transfer.
    append(db, transit.id, "cash_difference", received - cents(t.amount), `${refId}:receive`);
    append(db, transit.id, "transfer_out", -received, refId);
    append(db, safe.id, "transfer_in", received, refId);
  }
}
export function settings(db: CommerceStore, s: C.SessionContext, unitId: string): C.FinanceUnitSettings {
  return (
    db.settings.find((r) => r.unitId === unitId) ?? {
      unitId,
      unitName: s.units.find((u) => u.id === unitId)?.name ?? "Unidade",
      receivingAccount: null,
      cashTolerance: C.DEFAULT_CASH_TOLERANCE,
      cashExpenseLimit: C.DEFAULT_CASH_EXPENSE_LIMIT,
      cashIncomeLimit: C.DEFAULT_CASH_INCOME_LIMIT,
      version: 1,
    }
  );
}
export function ownSession(db: CommerceStore, s: C.SessionContext, unitId: string, allowDayOver = false) {
  if (unitId !== s.activeUnitId) fail("sale.unit_mismatch", "unitId");
  const r =
    db.sessions.find((r) => r.unitId === unitId && r.operator.userId === s.user.id && r.status === "open") ??
    fail(
      db.sessions.some((r) => r.unitId === unitId && r.operator.userId === s.user.id && r.status !== "closed")
        ? "cash.session_not_open"
        : "cash.session_required",
    );
  if (!allowDayOver && r.businessDate !== day(s, unitId)) fail("cash.session_day_over");
  return r;
}
export function person(
  s: C.SessionContext,
  personId: string,
  beneficiary = false,
  validate = true,
  completePayer = true,
) {
  const db = getPatientStore(s.tenant.id);
  let p = find(db.people, personId);
  const seen = new Set<string>();
  while (p.inactivation?.reason === "duplicate" && p.inactivation.duplicateOfId && !seen.has(p.id)) {
    seen.add(p.id);
    p = find(db.people, p.inactivation.duplicateOfId);
  }
  if (validate && !beneficiary && p.status !== "active")
    fail("validation_failed", "payerPersonId", "Selecione um pagador ativo.");
  if (validate && beneficiary && (p.status !== "active" || !p.isPatient))
    fail("sale.beneficiary_required", "beneficiaryPersonId", "Escolha um paciente ativo.");
  if (validate && completePayer && !beneficiary && (!p.cpf || !p.phones.length))
    fail(
      "sale.payer_incomplete",
      "payerPersonId",
      "Complete CPF e telefone no cadastro de pacientes antes de confirmar a venda.",
    );
  return { personId: p.id, name: p.socialName ?? p.fullName };
}
export function itemName(db: CommerceStore, s: C.SessionContext, kind: C.SaleItemKind, itemId: string) {
  const row =
    kind === "package"
      ? find(db.packages, itemId)
      : kind === "service"
        ? find(db.services, itemId)
        : find(getSuppliesStore(s).vaccines, itemId);
  if (kind === "package" && row.status !== "active") fail("package.inactive", "itemId");
  if (row.status !== "active") fail("sale.price_not_found", "itemId", "O item está desativado.");
  return row.name;
}
export function currentPrice(
  db: CommerceStore,
  s: C.SessionContext,
  unitId: string,
  kind: C.SaleItemKind,
  itemId: string,
): C.SaleCurrentPrice {
  const rows = db.prices
    .filter((p) => !p.cancelled && p.itemKind === kind && p.itemId === itemId && p.validFrom <= now())
    .sort((a, b) => b.validFrom.localeCompare(a.validFrom));
  const local = rows.find((p) => p.unitId === unitId),
    network = rows.find((p) => p.unitId === null),
    p = local ?? network;
  if (!p) fail("sale.price_not_found", "items", "Cadastre um preço vigente para o item antes de vender.");
  return {
    itemKind: kind,
    itemId,
    itemName: itemName(db, s, kind, itemId),
    price: p.price,
    source: local ? "unit" : "network",
    validFrom: p.validFrom,
    unitPriceOlderThanNetwork: !!local && !!network && local.validFrom < network.validFrom,
  };
}
export function discountLimit(db: CommerceStore, s: C.SessionContext, unitId = s.activeUnitId!) {
  const identities: Record<string, keyof typeof roleIds> = {
    "1": "network_admin",
    "2": "unit_manager",
    "4": "reception",
    "5": "cashier",
  };
  const role = identities[String(Number(s.user.id.slice(-12)))];
  const memberships =
    commerceMockControls.memberships[s.user.id] ??
    (role ? [{ roleId: roleIds[role], unitId: role === "network_admin" ? null : s.activeUnitId }] : []);
  return memberships
    .filter((m) => m.unitId === null || m.unitId === unitId)
    .reduce((max, m) => {
      const p = db.limits.find((l) => l.roleId === m.roleId)?.maxPercent ?? "0.00";
      return C.percentToBasisPoints(p) > C.percentToBasisPoints(max) ? p : max;
    }, "0.00");
}
export function recalc(db: CommerceStore, sale: StoredSale) {
  sale.total = money(sum(sale.items.map((i) => i.total)));
  sale.grossTotal = money(
    sale.items.reduce(
      (a, i) =>
        a +
        (i.package
          ? cents(i.total) + (i.cancelledQuantity ? 0n : cents(i.discountAmount))
          : cents(i.listPrice) * BigInt(i.quantity - i.cancelledQuantity)),
      0n,
    ),
  );
  sale.discountTotal = money(cents(sale.grossTotal) - cents(sale.total));
  sale.paidTotal = money(sum(sale.payments.filter((p) => !p.corrected).map((p) => p.amount)));
  sale.refundedTotal = money(sum(sale.refunds.filter((r) => r.status === "done").map((r) => r.amount)));
  sale.refundPendingTotal = money(
    sum(sale.refunds.filter((r) => r.status === "pending" || r.status === "sent_to_finance").map((r) => r.amount)),
  );
  if (sale.customerKind === "company") {
    const titles = db.titles.filter((t) => t.meta?.saleId === sale.id && t.status !== "cancelled");
    const invoices = titles.filter((t) => t.origin === "sale_invoice");
    const credits = titles.filter((t) => t.origin === "sale_credit");
    const settled = (t: Title) =>
      sum(
        db.batches
          .flatMap((b) => b.lines)
          .filter((l) => l.titleId === t.id && !l.reversed)
          .map((l) => l.principal),
      );
    sale.paidTotal = money(invoices.reduce((a, t) => a + settled(t), 0n));
    sale.refundedTotal = money(credits.reduce((a, t) => a + settled(t), 0n));
    sale.refundPendingTotal = money(credits.reduce((a, t) => a + cents(t.gross) - settled(t), 0n));
    sale.invoice = invoices
      .sort((a, b) => a.installment - b.installment)
      .map((t) => ({
        titleId: t.id,
        installment: t.installment,
        installments: t.meta?.installments ?? 1,
        dueOn: t.dueOn!,
        amount: t.gross,
        settledAmount: money(settled(t)),
        status: t.status,
      }));
  }
  for (const request of sale.requests) {
    request.invoice = sale.customerKind === "company" ? sale.invoice : [];
  }
  const net = cents(sale.paidTotal) - cents(sale.refundedTotal) - cents(sale.refundPendingTotal);
  if (net < 0n)
    fail("finance.invalid_transition", undefined, "O valor pago não pode ficar abaixo do devolvido e do pendente.");
  if (net > cents(sale.total)) throw new Error("Total pago excede venda sem devolução prevista");
  sale.openBalance = money(cents(sale.total) - net);
  sale.paymentStatus =
    sale.status === "cancelled"
      ? cents(sale.paidTotal) === 0n
        ? "unpaid"
        : net === 0n && cents(sale.refundPendingTotal) === 0n
          ? "refunded"
          : "partially_refunded"
      : net < cents(sale.total)
        ? net > 0n
          ? "partial"
          : "unpaid"
        : cents(sale.refundedTotal) > 0n
          ? net === 0n
            ? "refunded"
            : "partially_refunded"
          : "paid";
  const entitlements = db.entitlements.filter((e) => e.saleId === sale.id);
  sale.entitlements = {
    pending: entitlements.filter((e) => e.status === "pending").length,
    cancelled: entitlements.filter((e) => e.status === "cancelled").length,
    other: entitlements.filter((e) => e.status !== "pending" && e.status !== "cancelled").length,
  };
}
export function reconcile(db: CommerceStore) {
  db.sales.forEach((s) => recalc(db, s));
  for (const a of db.accounts) {
    const b = balance(db, a.id);
    if (C.NON_NEGATIVE_ACCOUNT_KINDS.includes(a.kind) && b < 0n) throw new Error("Saldo negativo");
    a.balance = money(b);
    a.hasMovements = db.movements.some((m) => m.accountId === a.id);
  }
}
export function saleView(db: CommerceStore, sale: StoredSale): C.Sale {
  recalc(db, sale);
  const result = parse(C.SaleSchema, clone(sale));
  for (const p of result.payments) {
    if (p.method === "cash") continue;
    const titles = db.titles.filter(
      (t) => t.paymentId === p.id && t.origin !== "acquirer_debit" && t.status !== "cancelled",
    );
    p.bankConfirmation = titles.length && titles.every((t) => t.status === "settled") ? "confirmed" : "pending";
  }
  return result;
}
