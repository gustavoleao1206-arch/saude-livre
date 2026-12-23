import * as C from "@sl/contracts";
import type { FinanceData } from "@/features/finance/data";
import { getAccountingStore } from "@/mocks/accounting/data";
import { getStockState } from "@/mocks/supplies/stock-state";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { recordSettlement } from "./settlements";
import { installmentPreview } from "@/features/finance/calculations";
import { orderedWithholdings, withholdingsLeft } from "./withholdings";
import {
  atomic,
  authorize,
  balance,
  cents,
  clone,
  day,
  fail,
  find,
  getCommerceStore,
  id,
  money,
  now,
  page,
  parse,
  stamp,
  sum,
  unit,
  version,
  type CommerceStore,
  type Title,
} from "./store";

export function settledCents(db: CommerceStore, t: Title) {
  return sum(
    db.batches
      .flatMap((b) => b.lines)
      .filter((l) => l.titleId === t.id && !l.reversed)
      .map((l) => l.principal),
  );
}
/** ADR-0057 §3: a conta da apuração também pede a aprovação de outra pessoa, e só muda no que é do pagamento. */
const paymentOnly = (t: Title) => C.FINANCE_TITLE_PAYMENT_ONLY_ORIGINS.some((origin) => origin === t.origin);
const needsApproval = (t: Title) =>
  t.direction === "payable" && (C.FINANCE_TITLE_EDITABLE_ORIGINS.some((o) => o === t.origin) || paymentOnly(t));
/** O que falta reter na conta a pagar, ou a sugestão do contrato sobre o saldo da fatura da empresa. */
function withholdingsOf(
  db: CommerceStore,
  t: Title,
  contract: C.CompanyContract | undefined,
  open: bigint,
  today: string,
): C.TitleWithholdings | null {
  if (open <= 0n || !C.FINANCE_TITLE_OPEN_STATUSES.includes(t.status)) return null;
  const items =
    t.direction === "payable"
      ? withholdingsLeft(
          t.planned ?? [],
          db.batches
            .flatMap((b) => b.lines)
            .filter((l) => l.titleId === t.id && !l.reversed)
            .map((l) => l.withholdings),
        )
      : contract?.withholding
        ? C.suggestWithholdings(money(open), contract.withholding.rates, today)
        : [];
  return items.length ? { source: t.direction === "payable" ? "title" : "contract", items } : null;
}
/** Como na API: lançou, conferiu ou mudou o valor da conta, ou lançou ou mudou o valor de outra parcela dela. */
function involved(db: CommerceStore, s: C.SessionContext, t: Title): boolean {
  const me = s.user.id;
  const wrote = (v: Title) => v.meta?.created?.userId === me || v.amountChangedBy === me;
  const group = t.meta?.groupId;
  return (
    wrote(t) ||
    t.meta?.reviewed?.userId === me ||
    (!!group && db.titles.some((v) => v.meta?.groupId === group && wrote(v)))
  );
}
export function titleView(db: CommerceStore, s: C.SessionContext, t: Title): C.FinanceTitle {
  const sale = db.sales.find(
    (r) =>
      r.id === t.meta?.saleId ||
      r.payments.some((p) => p.id === t.paymentId) ||
      r.refunds.some((f) => f.id === t.refundId),
  );
  const payment = sale?.payments.find((p) => p.id === t.paymentId);
  const refund = sale?.refunds.find((f) => f.id === t.refundId);
  const u = s.units.find((u) => u.id === t.unitId)!;
  const account = db.accounts.find((a) => a.id === t.accountId);
  const acquirer = db.acquirers.find((a) => a.id === payment?.acquirerId);
  const settled = settledCents(db, t),
    remaining = cents(t.net) - settled - cents(t.meta?.writtenOff?.amount ?? "0"),
    open = t.status === "cancelled" || remaining < 0n ? 0n : remaining;
  const created = t.origin === "acquirer_debit" ? refund?.executed : (payment?.received ?? refund?.created);
  const contract = t.origin === "sale_invoice" ? db.contracts.find((c) => c.id === t.contractId) : undefined;
  const flags = t.meta?.flags ?? [];
  const approvalRequired =
    ["to_review", "open"].includes(t.status) &&
    needsApproval(t) &&
    !t.meta?.approved &&
    !flags.includes("approval_waived");
  return parse(C.FinanceTitleSchema, {
    id: t.id,
    direction: t.direction,
    origin: t.origin,
    unitId: t.unitId,
    unitName: u.name,
    legalEntityId: u.legalEntityId,
    saleId: sale?.id ?? null,
    saleNumber: sale?.number ?? null,
    counterparty:
      t.counterparty ??
      (acquirer
        ? { kind: "acquirer", id: acquirer.id, name: acquirer.name }
        : { kind: "bank", id: null, name: "Banco" }),
    documentNumber: payment?.pixE2eId ?? payment?.bankReference ?? null,
    description: `${C.FINANCE_TITLE_ORIGIN_LABELS[t.origin]}${sale ? ` · venda nº ${sale.number}` : ""}`,
    category: null,
    expectedAccount: account ? { id: account.id, name: account.name } : null,
    issuedOn: day(s, t.unitId, created?.at ?? now()),
    competence: day(s, t.unitId, created?.at ?? now()).slice(0, 7),
    dueOn: t.dueOn,
    feeAmount: t.origin === "card" ? t.fee : null,
    netAmount: t.origin === "card" ? t.net : null,
    installment: t.installment,
    installments:
      db.titles.filter((v) => !!t.paymentId && v.paymentId === t.paymentId && v.origin === t.origin).length || 1,
    groupId: null,
    flags,
    version: 1,
    createdAt: created?.at ?? now(),
    paymentKeyMasked: refund?.pixKeyMasked ?? null,
    created: created ?? null,
    reviewed: null,
    approved: null,
    cancelled: null,
    writtenOff: null,
    chargesAuthorization: null,
    postReviewed: null,
    recurringPayableId: null,
    amountChangedBy: null,
    paymentCode: null,
    note: null,
    ...t.meta,
    settlements: db.batches
      .flatMap((b) =>
        b.lines
          .filter((l) => l.titleId === t.id)
          .map((l) => ({
            ...l,
            batchId: b.id,
            settledOn: b.settledOn,
            account: b.account,
            recorded: b.recorded,
            linkKind: b.link?.kind ?? null,
          })),
      )
      .sort((a, b) => a.recorded.at.localeCompare(b.recorded.at) || a.id.localeCompare(b.id)),
    withholdingAmount: C.centsToMoney(C.withholdingsCents(t.planned ?? [])),
    withholdings: withholdingsOf(db, t, contract, open, day(s, t.unitId)),
    lateCharges: contract
      ? { finePercent: contract.lateFinePercent, interestPercentPerMonth: contract.lateInterestPercent }
      : null,
    status: t.status,
    amount: t.gross,
    settledAmount: money(settled),
    openAmount: money(open),
    overdue: C.FINANCE_TITLE_OPEN_STATUSES.includes(t.status) && !!t.dueOn && t.dueOn < day(s, t.unitId) && open > 0n,
    approvalRequired,
    approvalNeedsOther: approvalRequired && involved(db, s, t),
  });
}
export function newTitle(
  db: CommerceStore,
  s: C.SessionContext,
  values: Partial<C.FinanceTitle> &
    Pick<C.FinanceTitle, "unitId" | "direction" | "origin" | "amount" | "description" | "counterparty">,
  contractId?: string,
  planned: readonly C.Withholding[] = [],
) {
  const u = s.units.find((u) => u.id === values.unitId)!;
  const r = parse(C.FinanceTitleSchema, {
    id: id(),
    status: "open",
    unitName: u.name,
    legalEntityId: u.legalEntityId,
    saleId: null,
    saleNumber: null,
    documentNumber: null,
    category: null,
    expectedAccount: null,
    issuedOn: day(s, u.id),
    // ADR-0056: sem competência informada, a do vencimento na despesa fixa e a da emissão nas demais.
    competence: ((values.recurringPayableId && values.dueOn) || day(s, u.id)).slice(0, 7),
    dueOn: null,
    feeAmount: null,
    netAmount: null,
    settledAmount: "0.00",
    openAmount: values.amount,
    installment: 1,
    installments: 1,
    groupId: null,
    flags: [],
    overdue: false,
    approvalRequired: false,
    approvalNeedsOther: false,
    version: 1,
    createdAt: now(),
    paymentKeyMasked: null,
    created: stamp(s),
    reviewed: null,
    approved: null,
    cancelled: null,
    writtenOff: null,
    chargesAuthorization: null,
    postReviewed: null,
    recurringPayableId: null,
    amountChangedBy: null,
    paymentCode: null,
    note: null,
    withholdingAmount: "0.00",
    withholdings: null,
    settlements: [],
    lateCharges: null,
    ...values,
  });
  const t: Title = {
    id: r.id,
    unitId: r.unitId,
    paymentId: null,
    refundId: null,
    accountId: r.expectedAccount?.id ?? null,
    origin: r.origin,
    direction: r.direction,
    counterparty: r.counterparty,
    installment: r.installment,
    gross: r.amount,
    fee: r.feeAmount ?? "0.00",
    net: r.netAmount ?? r.amount,
    remaining: r.netAmount ?? r.amount,
    status: r.status,
    dueOn: r.dueOn,
    feeRule: null,
    planned: orderedWithholdings(planned),
    meta: r,
    contractId,
  };
  db.titles.push(t);
  return t;
}
export function refreshTitle(db: CommerceStore, t: Title) {
  if (t.status === "cancelled") return;
  const paid = settledCents(db, t);
  t.remaining = money(cents(t.net) - paid);
  t.status =
    paid === cents(t.net)
      ? "settled"
      : paid > 0n
        ? "partially_settled"
        : t.status === "to_review"
          ? "to_review"
          : t.meta?.approved || t.meta?.flags.includes("approval_waived")
            ? "approved"
            : "open";
  if (t.meta) t.meta.version++;
}
export function categoryFor(db: CommerceStore, key: string, direction: C.FinanceTitleDirection, path = "categoryId") {
  const c = db.categories.find((c) => c.id === key);
  if (!c || c.status !== "active" || c.direction !== (direction === "receivable" ? "income" : "expense"))
    fail(
      "validation_failed",
      path,
      `Selecione uma categoria de ${direction === "receivable" ? "receita" : "despesa"} ativa.`,
    );
  const root = db.categories.find((p) => p.id === c.parentId);
  if (C.AUTOMATIC_EXPENSE_CATEGORY_KEYS.some((k) => k === c.systemKey || k === root?.systemKey))
    fail(
      "validation_failed",
      path,
      "A conta de CBS e IBS nasce quando a apuração do mês é fechada. Selecione outra categoria",
    );
  return { id: c.id, name: c.name };
}
export function extraIncomeCategory(db: CommerceStore, key: string): boolean {
  const c = db.categories.find((c) => c.id === key);
  return (
    !!c &&
    c.direction === "income" &&
    !C.SALE_INCOME_CATEGORY_KEYS.some((k) => k === c.systemKey) &&
    (!c.parentId || extraIncomeCategory(db, c.parentId))
  );
}
function counterpartyFor(
  db: CommerceStore,
  s: C.SessionContext,
  input: C.FinanceManualCounterparty,
): C.FinanceCounterparty {
  if (input.kind === "other") return { kind: "other", id: null, name: input.name };
  const r =
    input.kind === "company"
      ? find(db.companies, input.companyId)
      : find(getSuppliesStore(s).suppliers, input.supplierId);
  if (r.status !== "active") fail("validation_failed", `counterparty.${input.kind}Id`, "Selecione um cadastro ativo.");
  return { kind: input.kind, id: r.id, name: r.corporateName };
}
/** Month arithmetic always anchored to the first due day, including February and day 31. */
function recurringDate(first: string, offset: number) {
  const [y, m, d] = first.split("-").map(Number);
  const start = new Date(Date.UTC(y!, m! - 1 + offset, 1));
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  start.setUTCDate(Math.min(d!, end));
  return start.toISOString().slice(0, 10);
}
function nextRecurringDue(db: CommerceStore, s: C.SessionContext, r: C.FinanceRecurringPayable) {
  if (r.status === "ended" || r.status === "cancelled") return null;
  const today = day(s, r.unitId);
  const [year, month] = today.split("-").map(Number);
  const [firstYear, firstMonth] = r.firstDueOn.split("-").map(Number);
  let offset = Math.max(0, (year! - firstYear!) * 12 + month! - firstMonth!);
  let due = recurringDate(r.firstDueOn, offset);
  while (due < today || db.titles.some((t) => t.meta?.recurringPayableId === r.id && t.dueOn === due)) {
    due = recurringDate(r.firstDueOn, ++offset);
  }
  return r.lastDueOn && due > r.lastDueOn ? null : due;
}
export function generateRecurring(db: CommerceStore, s: C.SessionContext, r: C.FinanceRecurringPayable) {
  if (r.status !== "active") return;
  const today = day(s, r.unitId);
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + C.FINANCE_RECURRING_LEAD_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  const [y, m] = today.split("-").map(Number),
    [fy, fm] = r.firstDueOn.split("-").map(Number);
  let offset = Math.max(0, (y! - fy!) * 12 + m! - fm!);
  let due = recurringDate(r.firstDueOn, offset);
  if (due < today) due = recurringDate(r.firstDueOn, ++offset);
  while (due <= until && (!r.lastDueOn || due <= r.lastDueOn)) {
    if (!db.titles.some((t) => t.meta?.recurringPayableId === r.id && t.dueOn === due)) {
      const t = newTitle(db, s, {
        unitId: r.unitId,
        direction: "payable",
        origin: "manual",
        counterparty: r.counterparty,
        category: r.category,
        description: `${r.description} · ${due.slice(5, 7)}/${due.slice(0, 4)}`,
        documentNumber: r.documentNumber,
        amount: r.amount,
        dueOn: due,
        expectedAccount: r.expectedAccount,
        status: "approved",
        flags: ["approval_waived"],
        recurringPayableId: r.id,
      });
      db.audit.push({ action: "finance.recurring_generated", refId: t.id, actor: stamp(s) });
    }
    due = recurringDate(r.firstDueOn, ++offset);
  }
  r.generatedCount = db.titles.filter((t) => t.meta?.recurringPayableId === r.id).length;
  r.nextDueOn = nextRecurringDue(db, s, r);
}
/** O título e a baixa juntos (`POST /finance/titles/paid` e `/received`), usados também pela conciliação do extrato. */
export function recordSettledTitle(
  s: C.SessionContext,
  input: C.FinanceTitleSettledCreateRequest,
  direction: C.FinanceTitleDirection,
): C.FinanceTitle {
  const db = getCommerceStore(s);
  const v = parse(C.FinanceTitleSettledCreateRequestSchema, input);
  return atomic(db, () => {
    const u = unit(s, v.unitId, "finance.write"),
      category = categoryFor(db, v.categoryId, direction);
    if (direction === "receivable" && !extraIncomeCategory(db, v.categoryId))
      fail("validation_failed", "categoryId", "Escolha uma categoria de receita extra, sem venda.");
    const a = db.accounts.find((a) => a.id === v.accountId);
    if (
      !a ||
      a.status !== "active" ||
      !["bank", "safe"].includes(a.kind) ||
      a.legalEntityId !== u.legalEntityId ||
      (a.unitId && a.unitId !== u.id)
    )
      fail("validation_failed", "accountId", "Selecione um banco ou cofre ativo do mesmo CNPJ e unidade.");
    if (v.settledOn > day(s, u.id)) fail("validation_failed", "settledOn", "A data não pode ser futura.");
    // O banco pode ficar negativo; o cofre, não.
    if (direction === "payable" && C.NON_NEGATIVE_ACCOUNT_KINDS.includes(a.kind) && balance(db, a.id) < cents(v.amount))
      fail("finance.insufficient_balance");
    const t = newTitle(db, s, {
      ...v,
      competence: v.competence ?? v.settledOn.slice(0, 7),
      amount: money(cents(v.amount)),
      direction,
      origin: "manual",
      category,
      counterparty: counterpartyFor(db, s, v.counterparty),
      dueOn: v.settledOn,
      expectedAccount: { id: a.id, name: a.name },
      status: direction === "payable" ? "approved" : "open",
      flags: direction === "payable" ? ["approval_waived", "paid_upfront"] : [],
    });
    recordSettlement(s, {
      accountId: a.id,
      settledOn: v.settledOn,
      reference: v.documentNumber,
      lines: [{ titleId: t.id, principal: v.amount }],
    });
    db.audit.push({ action: "finance.title_created", refId: t.id, actor: stamp(s) });
    return titleView(db, s, t);
  });
}
/** Sem acento nem maiúscula, como a busca da API. */
export const plain = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
const isOpenTitle = (t: C.FinanceTitle) => C.FINANCE_TITLE_OPEN_STATUSES.includes(t.status);
/** A janela de vencimento pelo dia da unidade: uma, e só uma, para cada título. */
export function dueWindow(s: C.SessionContext, t: Pick<C.FinanceTitle, "dueOn" | "unitId">): C.FinanceDueWindow {
  if (!t.dueOn) return "no_due";
  const today = day(s, t.unitId);
  const limit = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
  if (t.dueOn < today) return "overdue";
  return t.dueOn === today ? "today" : t.dueOn <= limit ? "next7" : "later";
}
export type TitleOperations = Pick<
  FinanceData,
  | "titles"
  | "searchTitles"
  | "titleSummary"
  | "title"
  | "createTitle"
  | "updateTitle"
  | "reviewTitle"
  | "approveTitle"
  | "cancelTitle"
  | "markTitleNotReceived"
  | "revealPaymentKey"
  | "writeOffTitle"
  | "authorizeTitleCharges"
  | "createReceivedTitle"
  | "createPaidTitle"
  | "postReviewTitle"
  | "recurringPayables"
  | "recurringPayable"
  | "createRecurringPayable"
  | "updateRecurringPayable"
  | "submitRecurringPayable"
  | "approveRecurringPayable"
  | "rejectRecurringPayable"
  | "endRecurringPayable"
  | "cancelRecurringPayable"
  | "pauseRecurringPayable"
  | "resumeRecurringPayable"
>;
export function createTitleOperations(s: C.SessionContext): TitleOperations {
  const db = () => getCommerceStore(s);
  const get = (key: string, p: C.PermissionCode = "finance.read") => {
    const t = find(db().titles, key);
    unit(s, t.unitId, p, false);
    return t;
  };
  const metadata = (t: Title) => t.meta ?? (t.meta = titleView(db(), s, t));
  const account = (key: string | null, unitId: string) => {
    if (!key) return null;
    const a = find(db().accounts, key),
      u = s.units.find((u) => u.id === unitId)!;
    if (
      a.status !== "active" ||
      a.kind === "transit" ||
      a.legalEntityId !== u.legalEntityId ||
      (a.unitId && a.unitId !== unitId)
    )
      fail("validation_failed", "expectedAccountId", "Selecione uma conta ativa do mesmo CNPJ e da mesma unidade.");
    return { id: a.id, name: a.name };
  };
  const audit = (action: string, refId: string) => db().audit.push({ action, refId, actor: stamp(s) });
  const getRecurring = (key: string, permission: C.PermissionCode) => {
    const r = find(db().recurring, key);
    unit(s, r.unitId, permission, false);
    return r;
  };
  const readableTitles = (unitId?: string | null) =>
    db()
      .titles.filter((t) =>
        unitId ? t.unitId === unitId : s.networkPermissions.includes("finance.read") || t.unitId === s.activeUnitId,
      )
      .map((t) => titleView(db(), s, t));
  const createSettled = async (input: C.FinanceTitleSettledCreateRequest, direction: C.FinanceTitleDirection) => {
    await authorize(s, "finance.write");
    return recordSettledTitle(s, input, direction);
  };
  const recurringAction = async (
    key: string,
    input: C.FinanceVersionRequest | C.FinanceRecurringReasonRequest,
    action: "submit" | "approve" | "reject" | "end" | "cancel" | "pause" | "resume",
  ) => {
    const permission = action === "approve" || action === "reject" ? "finance.approve" : "finance.write";
    await authorize(s, permission, permission === "finance.approve");
    const v =
      action === "submit" || action === "approve" || action === "resume"
        ? parse(C.FinanceVersionRequestSchema, input)
        : parse(C.FinanceRecurringReasonRequestSchema, input);
    return atomic(db(), () => {
      const r = getRecurring(key, permission);
      version(r, v);
      const allowed = {
        submit: ["draft"],
        approve: ["pending_approval"],
        reject: ["pending_approval"],
        end: ["active", "paused"],
        pause: ["active"],
        resume: ["paused"],
        cancel: ["draft", "pending_approval"],
      };
      if (!allowed[action].includes(r.status)) fail("finance.invalid_transition");
      if (permission === "finance.approve" && (r.created.userId === s.user.id || r.updated?.userId === s.user.id))
        fail("finance.self_approval");
      const reason = "reason" in v ? String(v.reason) : "";
      if (action === "submit") r.status = "pending_approval";
      if (action === "approve") {
        r.status = "active";
        r.approved = stamp(s);
        generateRecurring(db(), s, r);
      }
      if (action === "reject") {
        r.status = "draft";
        r.rejected = { ...stamp(s), reason };
      }
      if (action === "pause") {
        r.status = "paused";
        r.paused = { ...stamp(s), reason };
      }
      if (action === "resume") {
        r.status = "active";
        r.resumed = stamp(s);
        generateRecurring(db(), s, r);
      }
      if (action === "end") {
        r.status = "ended";
        r.ended = { ...stamp(s), reason };
        r.nextDueOn = null;
      }
      if (action === "cancel") {
        r.status = "cancelled";
        r.cancelled = { ...stamp(s), reason };
        r.nextDueOn = null;
      }
      r.version++;
      const actions = {
        submit: "submitted",
        approve: "approved",
        reject: "rejected",
        end: "ended",
        pause: "paused",
        resume: "resumed",
        cancel: "cancelled",
      };
      audit(`finance.recurring_${actions[action]}`, r.id);
      return parse(C.FinanceRecurringPayableSchema, r);
    });
  };
  const action = async (
    key: string,
    input: C.FinanceVersionRequest | C.FinanceTitleCancelRequest,
    kind: "review" | "approve" | "cancel" | "not_received",
  ) => {
    const permission = kind === "review" ? "finance.write" : "finance.approve";
    await authorize(s, permission, permission === "finance.approve");
    const v =
      kind === "cancel" || kind === "not_received"
        ? parse(C.FinanceTitleCancelRequestSchema, input)
        : parse(C.FinanceVersionRequestSchema, input);
    return atomic(db(), () => {
      const t = get(key, permission),
        m = metadata(t);
      version(m, v);
      const reason = "reason" in v ? String(v.reason) : "";
      if (kind === "review") {
        if (t.status !== "to_review") fail("finance.invalid_transition");
        if (!m.category) fail("finance.category_required", "categoryId");
        m.reviewed = stamp(s);
        t.status = m.flags.includes("approval_waived") ? "approved" : "open";
      }
      if (kind === "approve") {
        if (!needsApproval(t) || t.status !== "open") fail("finance.invalid_transition");
        if (involved(db(), s, t)) fail("finance.self_approval");
        m.approved = stamp(s);
        t.status = "approved";
      }
      if (kind === "cancel") {
        if (
          !C.FINANCE_TITLE_CANCELLABLE_ORIGINS.some((origin) => origin === t.origin) ||
          !["to_review", "open", "approved"].includes(t.status) ||
          settledCents(db(), t) > 0n
        )
          fail(
            "finance.invalid_transition",
            undefined,
            "Título de venda, devolução, cartão ou nota se cancela pela origem. Título com baixa não pode ser cancelado.",
          );
        if (m.created?.userId === s.user.id) fail("finance.self_approval");
        t.status = "cancelled";
        m.cancelled = { ...stamp(s), reason };
      }
      if (kind === "not_received") {
        if (
          !["counter_pix", "counter_transfer"].includes(t.origin) ||
          t.status !== "open" ||
          settledCents(db(), t) > 0n
        )
          fail("finance.invalid_transition");
        const sale = db().sales.find((r) => r.payments.some((p) => p.id === t.paymentId)) ?? fail("resource.not_found"),
          p = find(sale.payments, t.paymentId!);
        if (p.received.userId === s.user.id) fail("finance.self_approval");
        if (p.corrected) fail("finance.invalid_transition");
        const refunds = sale.refunds.filter(
          (f) => f.paymentId === p.id && ["pending", "sent_to_finance", "done"].includes(f.status),
        );
        const refundTitles = db().titles.filter(
          (rt) => rt.origin === "refund" && refunds.some((f) => f.id === rt.refundId),
        );
        if (refunds.some((f) => f.status === "done") || refundTitles.some((rt) => settledCents(db(), rt) > 0n))
          fail(
            "finance.invalid_transition",
            undefined,
            "A devolução sobre este pagamento já foi paga ao cliente. O pagamento não pode ser anulado; registre a cobrança como conta a receber.",
          );
        for (const rt of refundTitles) {
          if (rt.status === "cancelled") continue;
          const rm = metadata(rt);
          rt.status = "cancelled";
          rm.cancelled = { ...stamp(s), reason: `Não recebido: ${reason}`.slice(0, 300) };
          rm.flags = [...rm.flags, "not_received"];
          rm.paymentKeyMasked = null;
          rm.version++;
        }
        t.status = "cancelled";
        m.cancelled = { ...stamp(s), reason: `Não recebido: ${reason}`.slice(0, 300) };
        m.flags.push("not_received");
        p.corrected = { ...stamp(s), reason: `PIX ou transferência não recebido: ${reason}`.slice(0, 300) };
        for (const f of sale.refunds.filter(
          (f) => f.paymentId === p.id && ["pending", "sent_to_finance"].includes(f.status),
        )) {
          f.status = "cancelled";
          f.pixKeyMasked = null;
          delete db().paymentKeys[f.id];
          for (const rt of db().titles.filter((r) => r.refundId === f.id)) {
            rt.status = "cancelled";
            if (rt.meta) rt.meta.paymentKeyMasked = null;
          }
        }
        sale.version++;
        db().audit.push({ action: "finance.payment_not_received", refId: t.id, actor: stamp(s) });
      }
      m.version++;
      return titleView(db(), s, t);
    });
  };
  return {
    async titles(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceTitleListQuerySchema, input);

      const rows = db()
        .titles.filter((t) => s.networkPermissions.includes("finance.read") || t.unitId === s.activeUnitId)
        .map((t) => titleView(db(), s, t))
        .filter(
          (t) =>
            (!q.direction || t.direction === q.direction) &&
            (!q.status || t.status === q.status) &&
            (q.openOnly !== "true" || C.FINANCE_TITLE_OPEN_STATUSES.includes(t.status)) &&
            (q.overdue !== "true" || t.overdue) &&
            (q.postReviewPending !== "true" ||
              (t.direction === "payable" &&
                t.flags.includes("paid_upfront") &&
                !t.postReviewed &&
                t.status !== "cancelled")) &&
            (!q.recurringPayableId || t.recurringPayableId === q.recurringPayableId) &&
            (!q.origin || t.origin === q.origin) &&
            (!q.unitId || t.unitId === q.unitId) &&
            (!q.dueFrom || (t.dueOn !== null && t.dueOn >= q.dueFrom)) &&
            (!q.dueTo || (t.dueOn !== null && t.dueOn <= q.dueTo)) &&
            (!q.saleId || t.saleId === q.saleId) &&
            (!q.companyId || (t.counterparty.kind === "company" && t.counterparty.id === q.companyId)) &&
            (!q.supplierId || (t.counterparty.kind === "supplier" && t.counterparty.id === q.supplierId)) &&
            (!q.acquirerId || (t.counterparty.kind === "acquirer" && t.counterparty.id === q.acquirerId)),
        )
        .sort((a, b) => (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999") || a.id.localeCompare(b.id));
      return page(
        rows.map((t) => parse(C.FinanceTitleListItemSchema, t)),
        q,
      );
    },
    async searchTitles(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceTitleSearchRequestSchema, input);
      if (q.unitId) unit(s, q.unitId, "finance.read");
      const text = plain(q.search);
      const rows = readableTitles(q.unitId)
        .filter(
          (t) =>
            t.direction === q.direction &&
            (!q.status || t.status === q.status) &&
            ((!q.openOnly && !q.due) || isOpenTitle(t)) &&
            (!q.due || dueWindow(s, t) === q.due) &&
            (!q.dueFrom || (t.dueOn !== null && t.dueOn >= q.dueFrom)) &&
            (!q.dueTo || (t.dueOn !== null && t.dueOn <= q.dueTo)) &&
            (!q.origin || t.origin === q.origin) &&
            (!q.companyId || (t.counterparty.kind === "company" && t.counterparty.id === q.companyId)) &&
            (!q.supplierId || (t.counterparty.kind === "supplier" && t.counterparty.id === q.supplierId)) &&
            (!q.acquirerId || (t.counterparty.kind === "acquirer" && t.counterparty.id === q.acquirerId)) &&
            (!q.recurringPayableId || t.recurringPayableId === q.recurringPayableId) &&
            (!q.approvalPending || (t.status === "open" && t.approvalRequired)) &&
            (!q.postReviewPending ||
              (t.flags.includes("paid_upfront") && !t.postReviewed && t.status !== "cancelled")) &&
            (!text ||
              [t.counterparty.name, t.description, t.documentNumber ?? ""].some((v) => plain(v).includes(text)) ||
              String(t.saleNumber) === text),
        )
        .sort((a, b) => {
          // Sem vencimento fica sempre no fim, como na API.
          if (!a.dueOn || !b.dueOn) return a.dueOn ? -1 : b.dueOn ? 1 : a.id.localeCompare(b.id);
          return (a.dueOn.localeCompare(b.dueOn) || a.id.localeCompare(b.id)) * (q.order === "due_desc" ? -1 : 1);
        });
      return page(
        rows.map((t) => parse(C.FinanceTitleListItemSchema, t)),
        q,
      );
    },
    async titleSummary(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceTitleSummaryQuerySchema, input);
      if (q.unitId) unit(s, q.unitId, "finance.read");
      const open = readableTitles(q.unitId).filter((t) => t.direction === q.direction && isOpenTitle(t));
      const bucket = (rows: C.FinanceTitle[]) => ({
        count: rows.length,
        amount: money(sum(rows.map((t) => t.openAmount))),
      });
      return parse(C.FinanceTitleSummarySchema, {
        direction: q.direction,
        unitId: q.unitId ?? null,
        today: day(s, q.unitId),
        open: bucket(open),
        due: Object.fromEntries(
          C.FINANCE_DUE_WINDOWS.map((w) => [w, bucket(open.filter((t) => dueWindow(s, t) === w))]),
        ),
        toReview: bucket(open.filter((t) => t.status === "to_review")),
        toApprove: bucket(open.filter((t) => t.status === "open" && t.approvalRequired)),
        accounts: new Set(open.map((t) => t.groupId ?? t.id)).size,
      });
    },
    async title(key) {
      await authorize(s, "finance.read");
      return titleView(db(), s, get(key));
    },
    async createTitle(input) {
      await authorize(s, "finance.write");
      const { withholdings, ...v } = parse(C.FinanceTitleCreateRequestSchema, input);
      return atomic(db(), () => {
        unit(s, v.unitId, "finance.write");
        const category = categoryFor(db(), v.categoryId, v.direction),
          expectedAccount = account(v.expectedAccountId, v.unitId);
        let counterparty: C.FinanceCounterparty;
        if (v.counterparty.kind === "other") counterparty = { kind: "other", id: null, name: v.counterparty.name };
        else {
          const key = v.counterparty.kind === "company" ? v.counterparty.companyId : v.counterparty.supplierId;
          const r =
            v.counterparty.kind === "company" ? find(db().companies, key) : find(getSuppliesStore(s).suppliers, key);
          if (r.status !== "active")
            fail("validation_failed", `counterparty.${v.counterparty.kind}Id`, "Selecione um cadastro ativo.");
          counterparty = { kind: v.counterparty.kind, id: r.id, name: r.corporateName };
        }
        const { parcels, issuedOn, ...values } = v;
        const parts: { installment: number; dueOn: string; amount: string; paymentCode?: string | null }[] =
          parcels.length > 1
            ? parcels.map((p, i) => ({ installment: i + 1, ...p }))
            : installmentPreview(v.amount, v.installments, v.dueOn);
        if (parts.some((p) => cents(p.amount) <= 0n))
          fail("validation_failed", "installments", "Cada parcela precisa de ao menos R$ 0,01.");
        const groupId = v.installments > 1 ? id() : null;
        return {
          items: parts.map((p) =>
            titleView(
              db(),
              s,
              newTitle(
                db(),
                s,
                {
                  ...values,
                  ...p,
                  ...(issuedOn ? { issuedOn } : {}),
                  competence: v.competence ?? (issuedOn ?? day(s, v.unitId)).slice(0, 7),
                  origin: "manual",
                  counterparty,
                  category,
                  expectedAccount,
                  groupId,
                  description:
                    v.installments > 1
                      ? `${v.description} · parcela ${p.installment}/${v.installments}`.slice(0, 300)
                      : v.description,
                },
                undefined,
                withholdings,
              ),
            ),
          ),
        };
      });
    },
    async updateTitle(key, input) {
      await authorize(s, "finance.write");
      const v = parse(C.FinanceTitleUpdateRequestSchema, input);
      return atomic(db(), () => {
        const t = get(key, "finance.write"),
          m = metadata(t);
        version(m, v);
        if (
          (!C.FINANCE_TITLE_EDITABLE_ORIGINS.some((origin) => origin === t.origin) && !paymentOnly(t)) ||
          t.status === "cancelled"
        )
          fail("finance.invalid_transition");
        if (v.amount !== undefined && cents(v.amount) !== cents(t.gross) && t.status !== "to_review")
          fail("finance.invalid_transition", "amount", "O valor só muda na conferência.");
        const current = titleView(db(), s, t);
        const changes = Object.entries(v).filter(([key, value]) => {
          if (key === "version") return false;
          if (key === "categoryId") return value !== current.category?.id;
          if (key === "expectedAccountId") return value !== (current.expectedAccount?.id ?? null);
          if (key === "amount") return cents(String(value)) !== cents(current.amount);
          if (key === "withholdings")
            return JSON.stringify(orderedWithholdings(v.withholdings ?? [])) !== JSON.stringify(t.planned ?? []);
          return value !== current[key as keyof C.FinanceTitle];
        });
        if (!changes.length) fail("validation_failed", undefined, "Nenhuma alteração foi informada.");
        if (
          paymentOnly(t) &&
          changes.some(([key]) => !["dueOn", "expectedAccountId", "documentNumber", "paymentCode"].includes(key))
        )
          fail(
            "finance.invalid_transition",
            undefined,
            "A conta da apuração só muda no vencimento, na conta prevista, no documento e no código de pagamento.",
          );
        const planned = v.withholdings && orderedWithholdings(v.withholdings);
        const changesPlanned = changes.some(([key]) => key === "withholdings");
        const items = planned ?? t.planned ?? [];
        if (items.length && (changesPlanned || v.amount !== undefined)) {
          if (t.direction !== "payable")
            fail("validation_failed", "withholdings", "A retenção prevista é só da conta a pagar");
          if (!["to_review", "open"].includes(t.status))
            fail("finance.invalid_transition", undefined, "A retenção se informa antes da aprovação da conta.");
          if (C.withholdingsCents(items) >= cents(v.amount ?? t.gross))
            fail("validation_failed", "withholdings", "As retenções precisam ser menores que o valor da conta");
        }
        // ADR-0056: depois da baixa, só a competência e o número do documento que faltava.
        const late = ([key]: [string, unknown]) =>
          key === "competence" || (key === "documentNumber" && current.documentNumber === null);
        if (settledCents(db(), t) > 0n && !changes.every(late)) fail("finance.invalid_transition");
        if (v.competence !== undefined && v.competence !== current.competence) {
          const closed = getAccountingStore(s).closings.some((c) => !c.reopened && c.month >= current.competence);
          if (closed) fail("accounting.month_closed");
          m.competence = v.competence;
        }
        if (v.categoryId) m.category = categoryFor(db(), v.categoryId, t.direction);
        if (v.expectedAccountId !== undefined) {
          m.expectedAccount = account(v.expectedAccountId, t.unitId);
          t.accountId = v.expectedAccountId;
        }
        if (v.amount !== undefined && cents(v.amount) !== cents(t.gross)) {
          if (t.origin === "stock_receipt") {
            const receipt = getStockState(s).receipts.find((r) => r.id === t.stockReceiptId);
            const total = receipt?.invoice.total ?? t.invoiceTotal;
            const siblings = t.stockReceiptId
              ? db().titles.filter(
                  (r) => r.id !== t.id && r.stockReceiptId === t.stockReceiptId && r.status !== "cancelled",
                )
              : [];
            if (total && sum(siblings.map((r) => r.gross)) + cents(v.amount) > cents(total) + 5n)
              fail("finance.installments_mismatch", "amount", "Os títulos da nota passariam do total dela");
          }
          m.flags = m.flags.filter((f) => f !== "approval_waived");
          t.amountChangedBy = s.user.id;
          m.amountChangedBy = { userId: s.user.id, name: s.user.name };
          t.gross = t.net = t.remaining = money(cents(v.amount));
        }
        if (planned && changesPlanned) {
          t.planned = planned;
          t.amountChangedBy = s.user.id;
          m.amountChangedBy = { userId: s.user.id, name: s.user.name };
        }
        if (v.dueOn !== undefined) t.dueOn = m.dueOn = v.dueOn;
        if (v.description !== undefined) m.description = v.description;
        if (v.documentNumber !== undefined) m.documentNumber = v.documentNumber;
        // (0.39.0, ADR-0037) O código de pagamento só na conta a pagar; nulo apaga.
        if (v.paymentCode !== undefined) {
          if (t.direction !== "payable")
            fail("validation_failed", "paymentCode", "O código de pagamento é só da conta a pagar");
          m.paymentCode = v.paymentCode;
        }
        m.version++;
        return titleView(db(), s, t);
      });
    },
    reviewTitle: (k, v) => action(k, v, "review"),
    approveTitle: (k, v) => action(k, v, "approve"),
    cancelTitle: (k, v) => action(k, v, "cancel"),
    markTitleNotReceived: (k, v) => action(k, v, "not_received"),
    async writeOffTitle(key, input) {
      await authorize(s, "finance.approve", true);
      const v = parse(C.FinanceTitleWriteOffRequestSchema, input);
      return atomic(db(), () => {
        const t = get(key, "finance.approve"),
          m = metadata(t);
        version(m, v);
        if (!C.FINANCE_TITLE_EDITABLE_ORIGINS.some((origin) => origin === t.origin))
          fail(
            "finance.invalid_transition",
            undefined,
            "O abatimento vale para os títulos do Financeiro (manual, nota e sistema anterior).",
          );
        const open = cents(titleView(db(), s, t).openAmount);
        if (t.status !== "partially_settled" || open <= 0n)
          fail("finance.invalid_transition", undefined, "O abatimento encerra o saldo de um título pago em parte.");
        if (
          m.created?.userId === s.user.id ||
          db().batches.some(
            (b) => b.recorded.userId === s.user.id && b.lines.some((l) => l.titleId === key && !l.reversed),
          )
        )
          fail("finance.self_approval");
        m.writtenOff = { ...stamp(s), amount: money(open), reason: v.reason };
        t.status = "settled";
        t.remaining = "0.00";
        m.version++;
        return titleView(db(), s, t);
      });
    },
    async authorizeTitleCharges(key, input) {
      await authorize(s, "finance.approve", true);
      const v = parse(C.FinanceTitleChargesAuthorizationRequestSchema, input);
      return atomic(db(), () => {
        const t = get(key, "finance.approve"),
          m = metadata(t);
        version(m, v);
        if (!["open", "approved", "partially_settled"].includes(t.status) || t.origin === "acquirer_debit")
          fail("finance.invalid_transition");
        if (["refund", "sale_credit"].includes(t.origin))
          fail(
            "finance.invalid_transition",
            undefined,
            "A devolução e o crédito saem pelo valor, sem encargos nem descontos.",
          );
        m.chargesAuthorization = { ...stamp(s), amount: money(cents(v.amount)), reason: v.reason };
        m.version++;
        return titleView(db(), s, t);
      });
    },
    async revealPaymentKey(key) {
      await authorize(s, "finance.write");
      const t = get(key, "finance.write"),
        v = titleView(db(), s, t);
      const pixKey = t.refundId ? db().paymentKeys[t.refundId] : undefined;
      if (!pixKey) fail("finance.invalid_transition", undefined, "Esta devolução não tem chave PIX.");
      db().audit.push({ action: "finance.payment_key_viewed", refId: key, actor: stamp(s) });
      return clone({ titleId: key, pixKey, holderName: v.counterparty.name });
    },
    createReceivedTitle: (input) => createSettled(input, "receivable"),
    createPaidTitle: (input) => createSettled(input, "payable"),
    async postReviewTitle(key, input) {
      await authorize(s, "finance.approve", true);
      const v = parse(C.FinanceVersionRequestSchema, input);
      return atomic(db(), () => {
        const t = get(key, "finance.approve"),
          m = metadata(t);
        version(m, v);
        if (!m.flags.includes("paid_upfront") || m.postReviewed) fail("finance.invalid_transition");
        if (m.created?.userId === s.user.id) fail("finance.self_approval");
        m.postReviewed = stamp(s);
        m.version++;
        audit("finance.title_post_reviewed", t.id);
        return titleView(db(), s, t);
      });
    },
    async recurringPayables(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceRecurringListQuerySchema, input);
      if (q.unitId) unit(s, q.unitId, "finance.read");
      return atomic(db(), () => {
        const rows = db().recurring.filter(
          (r) =>
            (s.networkPermissions.includes("finance.read") || r.unitId === s.activeUnitId) &&
            (!q.unitId || r.unitId === q.unitId),
        );
        rows.forEach((r) => generateRecurring(db(), s, r));
        return page(
          rows.filter((r) => !q.status || r.status === q.status),
          q,
        );
      });
    },
    async recurringPayable(key) {
      await authorize(s, "finance.read");
      return atomic(db(), () => {
        const r = getRecurring(key, "finance.read");
        generateRecurring(db(), s, r);
        return parse(C.FinanceRecurringPayableSchema, r);
      });
    },
    async createRecurringPayable(input) {
      await authorize(s, "finance.write");
      const v = parse(C.FinanceRecurringCreateRequestSchema, input);
      return atomic(db(), () => {
        const u = unit(s, v.unitId, "finance.write");
        const r = parse(C.FinanceRecurringPayableSchema, {
          ...v,
          amount: money(cents(v.amount)),
          id: id(),
          unitName: u.name,
          counterparty: counterpartyFor(db(), s, v.counterparty),
          category: categoryFor(db(), v.categoryId, "payable"),
          expectedAccount: account(v.expectedAccountId, u.id),
          status: "draft",
          nextDueOn: v.firstDueOn,
          generatedCount: 0,
          created: stamp(s),
          updated: null,
          approved: null,
          rejected: null,
          ended: null,
          cancelled: null,
          paused: null,
          resumed: null,
          version: 1,
        });
        r.nextDueOn = nextRecurringDue(db(), s, r);
        db().recurring.push(r);
        audit("finance.recurring_created", r.id);
        return r;
      });
    },
    async updateRecurringPayable(key, input) {
      await authorize(s, "finance.write");
      const v = parse(C.FinanceRecurringUpdateRequestSchema, input);
      return atomic(db(), () => {
        const r = getRecurring(key, "finance.write");
        version(r, v);
        if (!["draft", "pending_approval", "active", "paused"].includes(r.status)) fail("finance.invalid_transition");
        const first = v.firstDueOn ?? r.firstDueOn,
          last = v.lastDueOn === undefined ? r.lastDueOn : v.lastDueOn;
        if (last && last < first)
          fail("validation_failed", "lastDueOn", "O último vencimento é igual ou posterior ao primeiro.");
        if (v.categoryId) r.category = categoryFor(db(), v.categoryId, "payable");
        if (v.counterparty) r.counterparty = counterpartyFor(db(), s, v.counterparty);
        if (v.expectedAccountId !== undefined) r.expectedAccount = account(v.expectedAccountId, r.unitId);
        if (v.description !== undefined) r.description = v.description;
        if (v.documentNumber !== undefined) r.documentNumber = v.documentNumber;
        if (v.amount !== undefined) r.amount = money(cents(v.amount));
        r.firstDueOn = first;
        r.lastDueOn = last;
        if (["active", "paused"].includes(r.status)) r.status = "pending_approval";
        r.nextDueOn = nextRecurringDue(db(), s, r);
        r.updated = stamp(s);
        r.version++;
        audit("finance.recurring_updated", r.id);
        return parse(C.FinanceRecurringPayableSchema, r);
      });
    },
    submitRecurringPayable: (k, v) => recurringAction(k, v, "submit"),
    approveRecurringPayable: (k, v) => recurringAction(k, v, "approve"),
    rejectRecurringPayable: (k, v) => recurringAction(k, v, "reject"),
    endRecurringPayable: (k, v) => recurringAction(k, v, "end"),
    cancelRecurringPayable: (k, v) => recurringAction(k, v, "cancel"),
    pauseRecurringPayable: (k, v) => recurringAction(k, v, "pause"),
    resumeRecurringPayable: (k, v) => recurringAction(k, v, "resume"),
  };
}
