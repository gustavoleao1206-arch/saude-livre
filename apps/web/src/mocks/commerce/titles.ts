import * as C from "@sl/contracts";
import type { FinanceData } from "@/features/finance/data";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { installmentPreview } from "@/features/finance/calculations";
import {
  atomic,
  authorize,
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
    remaining = cents(t.net) - settled,
    open = t.status === "cancelled" || remaining < 0n ? 0n : remaining;
  const created = t.origin === "acquirer_debit" ? refund?.executed : (payment?.received ?? refund?.created);
  const contract = t.origin === "sale_invoice" ? db.contracts.find((c) => c.id === t.contractId) : undefined;
  const flags = t.meta?.flags ?? [];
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
    ...t.meta,
    settlements: db.batches.flatMap((b) => b.lines.filter((l) => l.titleId === t.id).map((l) => ({
      ...l, batchId: b.id, settledOn: b.settledOn, account: b.account, recorded: b.recorded,
    }))).sort((a, b) => a.recorded.at.localeCompare(b.recorded.at) || a.id.localeCompare(b.id)),
    lateCharges: contract ? { finePercent: contract.lateFinePercent, interestPercentPerMonth: contract.lateInterestPercent } : null,
    status: t.status,
    amount: t.gross,
    settledAmount: money(settled),
    openAmount: money(open),
    overdue: C.FINANCE_TITLE_OPEN_STATUSES.includes(t.status) && !!t.dueOn && t.dueOn < day(s, t.unitId) && open > 0n,
    approvalRequired:
      ["to_review", "open"].includes(t.status) &&
      t.direction === "payable" &&
      ["manual", "stock_receipt", "legacy"].includes(t.origin) &&
      !t.meta?.approved &&
      !flags.includes("approval_waived"),
  });
}
export function newTitle(
  db: CommerceStore,
  s: C.SessionContext,
  values: Partial<C.FinanceTitle> &
    Pick<C.FinanceTitle, "unitId" | "direction" | "origin" | "amount" | "description" | "counterparty">,
  contractId?: string,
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
    version: 1,
    createdAt: now(),
    paymentKeyMasked: null,
    created: stamp(s),
    reviewed: null,
    approved: null,
    cancelled: null,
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
  return { id: c.id, name: c.name };
}
export type TitleOperations = Pick<
  FinanceData,
  | "titles"
  | "title"
  | "createTitle"
  | "updateTitle"
  | "reviewTitle"
  | "approveTitle"
  | "cancelTitle"
  | "markTitleNotReceived"
  | "revealPaymentKey"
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
        if (
          t.direction !== "payable" ||
          !["manual", "stock_receipt", "legacy"].includes(t.origin) ||
          t.status !== "open"
        )
          fail("finance.invalid_transition");
        if (m.created?.userId === s.user.id || m.reviewed?.userId === s.user.id) fail("finance.self_approval");
        m.approved = stamp(s);
        t.status = "approved";
      }
      if (kind === "cancel") {
        if (
          !["manual", "legacy"].includes(t.origin) ||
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
        t.status = "cancelled";
        m.cancelled = { ...stamp(s), reason: `Não recebido: ${reason}`.slice(0, 300) };
        m.flags.push("not_received");
        p.corrected = { ...stamp(s), reason };
        for (const f of sale.refunds.filter(
          (f) => f.paymentId === p.id && f.status === "pending",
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
    async title(key) {
      await authorize(s, "finance.read");
      return titleView(db(), s, get(key));
    },
    async createTitle(input) {
      await authorize(s, "finance.write");
      const v = parse(C.FinanceTitleCreateRequestSchema, input);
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
        const parts = installmentPreview(v.amount, v.installments, v.dueOn);
        if (parts.some((p) => cents(p.amount) <= 0n))
          fail("validation_failed", "installments", "Cada parcela precisa de ao menos R$ 0,01.");
        const groupId = v.installments > 1 ? id() : null;
        return {
          items: parts.map((p) =>
            titleView(
              db(),
              s,
              newTitle(db(), s, {
                ...v,
                ...p,
                origin: "manual",
                counterparty,
                category,
                expectedAccount,
                groupId,
                description:
                  v.installments > 1
                    ? `${v.description} · parcela ${p.installment}/${v.installments}`.slice(0, 300)
                    : v.description,
              }),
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
          !["manual", "stock_receipt", "legacy"].includes(t.origin) ||
          t.status === "cancelled" ||
          settledCents(db(), t) > 0n
        )
          fail("finance.invalid_transition");
        if (v.amount !== undefined && cents(v.amount) !== cents(t.gross) && t.status !== "to_review")
          fail("finance.invalid_transition", "amount", "O valor só muda na conferência.");
        const current = titleView(db(), s, t);
        const changed = Object.entries(v).some(([key, value]) => {
          if (key === "version") return false;
          if (key === "categoryId") return value !== current.category?.id;
          if (key === "expectedAccountId") return value !== (current.expectedAccount?.id ?? null);
          if (key === "amount") return cents(String(value)) !== cents(current.amount);
          return value !== current[key as keyof C.FinanceTitle];
        });
        if (!changed) fail("validation_failed", undefined, "Nenhuma alteração foi informada.");
        if (v.categoryId) m.category = categoryFor(db(), v.categoryId, t.direction);
        if (v.expectedAccountId !== undefined) {
          m.expectedAccount = account(v.expectedAccountId, t.unitId);
          t.accountId = v.expectedAccountId;
        }
        if (v.amount !== undefined) t.gross = t.net = t.remaining = money(cents(v.amount));
        if (v.dueOn !== undefined) t.dueOn = m.dueOn = v.dueOn;
        if (v.description !== undefined) m.description = v.description;
        if (v.documentNumber !== undefined) m.documentNumber = v.documentNumber;
        m.version++;
        return titleView(db(), s, t);
      });
    },
    reviewTitle: (k, v) => action(k, v, "review"),
    approveTitle: (k, v) => action(k, v, "approve"),
    cancelTitle: (k, v) => action(k, v, "cancel"),
    markTitleNotReceived: (k, v) => action(k, v, "not_received"),
    async revealPaymentKey(key) {
      await authorize(s, "finance.write");
      const t = get(key, "finance.write"),
        v = titleView(db(), s, t);
      const pixKey = t.refundId ? db().paymentKeys[t.refundId] : undefined;
      if (t.origin !== "refund" || !pixKey || t.status === "settled" || t.status === "cancelled")
        fail("finance.invalid_transition");
      db().audit.push({ action: "finance.payment_key_viewed", refId: key, actor: stamp(s) });
      return clone({ titleId: key, pixKey, holderName: v.counterparty.name });
    },
  };
}
