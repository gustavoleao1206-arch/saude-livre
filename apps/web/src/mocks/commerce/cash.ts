import * as C from "@sl/contracts";
import type { CashData } from "@/features/cash/data";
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
  post,
  settings,
  stamp,
  sum,
  unit,
  version,
  type CommerceStore,
  type StoredSession,
} from "./store";

function expenses(db: CommerceStore, session: StoredSession): C.CashExpense[] {
  const all = db.sessions.filter((r) => r.unitId === session.unitId).flatMap((r) => r.expenses);
  return session.expenses.map((expense) => ({
    ...expense,
    duplicateDocument: all.some(
      (other) =>
        other.id !== expense.id &&
        other.documentNumber.trim().toUpperCase() === expense.documentNumber.trim().toUpperCase(),
    ),
  }));
}
export function mine(db: CommerceStore, s: C.SessionContext, r: StoredSession): C.CashSessionMine {
  return parse(C.CashSessionMineSchema, {
    ...r,
    expenses: expenses(db, r),
    dayOver: r.businessDate !== day(s, r.unitId),
    withdrawals: db.transfers.filter((t) => t.sessionId === r.id && t.kind === "cash_withdrawal"),
    supplies: db.transfers.filter((t) => t.sessionId === r.id && t.kind === "cash_supply"),
    // 0.16.0: receita extra e pedidos de estorno — a regra no mock vem na T-0033.
    incomes: [],
    reversalRequests: [],
  });
}
function view(r: StoredSession): C.CashSession {
  return parse(C.CashSessionSchema, {
    ...r,
    closingExpected: ["open", "recount"].includes(r.status) ? null : r.closingExpected,
    difference: ["open", "recount"].includes(r.status) ? null : r.difference,
  });
}
export function createCashMock(s: C.SessionContext): CashData {
  const db = () => getCommerceStore(s);
  const reviewPermission = s.permissions.includes("sales.approve") ? "sales.approve" : "finance.read";
  const transferPermission = s.permissions.includes("sales.approve") ? "sales.approve" : "finance.write";
  const get = (key: string, permission: C.PermissionCode = "sales.approve") => {
    const r = find(db().sessions, key);
    unit(s, r.unitId, permission, false);
    return r;
  };
  const owner = (key: string, allowDayOver = false, recount = false) => {
    const r = find(db().sessions, key);
    unit(s, r.unitId, "sales.cash.operate", false);
    if (r.operator.userId !== s.user.id) fail("cash.session_not_owner");
    if (r.status !== "open" && !(recount && r.status === "recount")) fail("cash.session_not_open");
    if (!allowDayOver && r.businessDate !== day(s, r.unitId)) fail("cash.session_day_over");
    return r;
  };
  const other = (r: StoredSession) => {
    if (r.operator.userId === s.user.id) fail("cash.self_confirmation");
  };
  const noPendingSupply = (r: StoredSession) => {
    if (db().transfers.some((t) => t.sessionId === r.id && t.kind === "cash_supply" && t.status === "pending_receipt"))
      fail("cash.supply_pending");
  };
  const close = (r: StoredSession, kind: C.CashCloseKind, note: string | null) => {
    r.closingExpected = money(balance(db(), r.register.id));
    r.difference = money(cents(r.closingCounted!) - balance(db(), r.register.id));
    post(db(), "closing_difference", r.id);
    r.status = "closed";
    r.closeKind = kind;
    r.confirmationNote = note;
    r.closed = stamp(s);
    r.version++;
  };
  async function transfer(sessionId: string, input: C.CashTransferCreateRequest, kind: C.CashTransferKind) {
    await authorize(s, "sales.cash.operate");
    const v = parse(C.CashTransferCreateRequestSchema, input);
    return atomic(db(), () => {
      const r = owner(sessionId, kind === "cash_withdrawal");
      const t: C.CashTransfer = {
        id: id(),
        kind,
        sessionId,
        unitId: r.unitId,
        amount: money(cents(v.amount)),
        receivedAmount: null,
        status: "pending_receipt",
        note: v.note,
        created: stamp(s),
        received: null,
        cancelled: null,
      };
      db().transfers.push(t);
      if (kind === "cash_withdrawal") post(db(), "dispatch", t.id);
      r.version++;
      return mine(db(), s, r);
    });
  }
  return {
    async options(input) {
      await authorize(s, s.permissions.includes("sales.cash.operate") ? "sales.cash.operate" : "sales.write");
      const q = parse(C.CashOptionsQuerySchema, input);
      unit(s, q.unitId, "sales.write");
      return parse(C.CashOptionsSchema, {
        registers: db()
          .accounts.filter((a) => a.unitId === q.unitId && a.kind === "cash_register" && a.status === "active")
          .map((a) => ({
            id: a.id,
            name: a.name,
            busy: db().sessions.some((r) => r.register.id === a.id && r.status !== "closed"),
          })),
        acquirers: db()
          .acquirers.filter((a) => a.status === "active")
          .map((a) => ({ id: a.id, name: a.name })),
        expenseCategories: db()
          .categories.filter((c) => c.direction === "expense" && c.status === "active")
          .map((c) => ({ id: c.id, name: c.name, parentName: c.parentName })),
        cashExpenseLimit: settings(db(), s, q.unitId).cashExpenseLimit,
        incomeCategories: db()
          .categories.filter(
            (c) =>
              c.direction === "income" &&
              c.status === "active" &&
              !C.SALE_INCOME_CATEGORY_KEYS.some((k) => k === c.systemKey),
          )
          .map((c) => ({ id: c.id, name: c.name, parentName: c.parentName })),
        cashIncomeLimit: settings(db(), s, q.unitId).cashIncomeLimit,
        pixReceivingConfigured: !!settings(db(), s, q.unitId).receivingAccount,
      });
    },
    async current(input) {
      await authorize(s, s.permissions.includes("sales.cash.operate") ? "sales.cash.operate" : "sales.read");
      const q = parse(C.CashSessionCurrentQuerySchema, input);
      unit(s, q.unitId, "sales.read");
      const r = db()
        .sessions.filter((r) => r.status !== "closed")
        .reverse()
        .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
        .find((r) => r.unitId === q.unitId && r.operator.userId === s.user.id && r.status !== "closed");
      return { session: r ? mine(db(), s, r) : null };
    },
    async open(input) {
      await authorize(s, "sales.cash.operate");
      const v = parse(C.CashSessionOpenRequestSchema, input);
      const u = unit(s, v.unitId, "sales.cash.operate");
      return atomic(db(), () => {
        if (
          db().sessions.some(
            (r) =>
              r.unitId === u.id &&
              r.operator.userId === s.user.id &&
              ["opening_review", "open", "recount"].includes(r.status),
          )
        )
          fail("cash.session_already_open");
        const a = find(db().accounts, v.registerId);
        if (a.unitId !== u.id || a.kind !== "cash_register" || a.status !== "active")
          fail("validation_failed", "registerId", "Selecione um caixa ativo desta unidade.");
        if (db().sessions.some((r) => r.register.id === a.id && r.status !== "closed"))
          fail("cash.register_busy", "registerId");
        const expected = balance(db(), a.id),
          counted = cents(v.countedAmount);
        const r: StoredSession = {
          id: id(),
          unitId: u.id,
          register: { id: a.id, name: a.name },
          operator: { userId: s.user.id, name: s.user.name },
          businessDate: day(s, u.id),
          status: expected === counted ? "open" : "opening_review",
          openingCounted: money(counted),
          openingExpected: money(expected),
          openingDifference: money(counted - expected),
          openingReview: null,
          closingCounted: null,
          closingExpected: money(expected),
          difference: null,
          closeKind: null,
          confirmationNote: null,
          openedAt: now(),
          submittedAt: null,
          closed: null,
          version: 1,
          expenses: [],
        };
        db().sessions.push(r);
        return mine(db(), s, r);
      });
    },
    withdraw: (key, v) => transfer(key, v, "cash_withdrawal"),
    supply: (key, v) => transfer(key, v, "cash_supply"),
    async expense(key, input) {
      await authorize(s, "sales.cash.operate");
      const v = parse(C.CashExpenseCreateRequestSchema, input);
      return atomic(db(), () => {
        const r = owner(key),
          c = find(db().categories, v.categoryId);
        if (c.status !== "active" || c.direction !== "expense")
          fail("validation_failed", "categoryId", "Escolha uma categoria ativa de despesa.");
        const limit = settings(db(), s, r.unitId).cashExpenseLimit;
        if (cents(v.amount) > cents(limit))
          fail(
            "cash.expense_over_limit",
            undefined,
            `O limite por lançamento desta unidade é R$ ${limit.replace(".", ",")}.`,
          );
        const cap = cents(limit) * 3n;
        if (sum(r.expenses.map((e) => e.amount)) + cents(v.amount) > cap)
          fail(
            "cash.expense_over_limit",
            undefined,
            `As despesas desta sessão passariam do teto de R$ ${money(cap).replace(".", ",")} (3× o limite por lançamento).`,
          );
        const expense = {
          id: id(),
          amount: money(cents(v.amount)),
          categoryName: c.name,
          description: v.description,
          documentNumber: v.documentNumber,
          duplicateDocument: false,
          reversed: false,
          created: stamp(s),
        };
        r.expenses.push(expense);
        post(db(), "expense", expense.id);
        r.version++;
        return mine(db(), s, r);
      });
    },
    async submit(key, input) {
      await authorize(s, "sales.cash.operate");
      const v = parse(C.CashSessionSubmitRequestSchema, input);
      return atomic(db(), () => {
        const r = owner(key, true, true);
        version(r, v);
        noPendingSupply(r);
        r.closingCounted = money(cents(v.countedAmount));
        r.closingExpected = money(balance(db(), r.register.id));
        const diff = cents(v.countedAmount) - balance(db(), r.register.id);
        r.difference = money(diff);
        r.submittedAt = now();
        r.status = "submitted";
        r.version++;
        if ((diff < 0n ? -diff : diff) <= cents(settings(db(), s, r.unitId).cashTolerance) && !r.expenses.length)
          close(r, "auto", null);
        return mine(db(), s, r);
      });
    },
    async sessions(input) {
      await authorize(s, reviewPermission);
      const q = parse(C.CashSessionListQuerySchema, input);
      unit(s, q.unitId, reviewPermission);
      // A manager who also operates a register cannot use this route to see their own expected amount.
      return page(
        db()
          .sessions.filter(
            (r) =>
              r.unitId === q.unitId &&
              r.operator.userId !== s.user.id &&
              (!q.status || r.status === q.status) &&
              (!q.operatorId || r.operator.userId === q.operatorId) &&
              (!q.from || r.businessDate >= q.from) &&
              (!q.to || r.businessDate <= q.to),
          )
          .map((r) => view(r)),
        q,
      );
    },
    async session(key) {
      await authorize(s, reviewPermission);
      const r = get(key, reviewPermission);
      other(r);
      return view(r);
    },
    async report(key) {
      await authorize(s, reviewPermission);
      const r = get(key, reviewPermission);
      other(r);
      if (["open", "recount"].includes(r.status)) fail("cash.session_active");
      const payments = db()
        .sales.flatMap((s) => s.payments)
        .filter((p) => p.sessionId === key);
      return parse(C.CashSessionReportSchema, {
        session: view(r),
        byMethod: C.PAYMENT_METHODS.map((method) => {
          const rows = payments.filter((p) => p.method === method && !p.corrected);
          return { method, count: rows.length, total: money(sum(rows.map((p) => p.amount))) };
        }),
        refundsCash: money(
          sum(
            db()
              .sales.flatMap((s) => s.refunds)
              .filter((f) => f.method === "cash" && f.status === "done" && db().refundSessions[f.id] === key)
              .map((f) => f.amount),
          ),
        ),
        withdrawals: db().transfers.filter((t) => t.sessionId === key && t.kind === "cash_withdrawal"),
        supplies: db().transfers.filter((t) => t.sessionId === key && t.kind === "cash_supply"),
        incomes: [],
        reversalRequests: [],
        expenses: expenses(db(), r),
        corrections: payments.filter((p) => p.corrected).length,
      });
    },
    async reviewOpening(key, input) {
      await authorize(s, "sales.approve");
      const v = parse(C.CashOpeningReviewRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        other(r);
        version(r, v);
        if (r.status !== "opening_review") fail("cash.session_not_open");
        r.openingReviewedCounted = money(cents(v.countedAmount));
        r.openingReview = {
          counted: r.openingReviewedCounted,
          note: v.note,
          reviewed: { at: now(), userId: s.user.id, name: s.user.name },
        };
        post(db(), "opening_difference", r.id);
        r.status = "open";
        r.confirmationNote = v.note;
        r.version++;
        return view(r);
      });
    },
    async confirm(key, input) {
      await authorize(s, "sales.approve");
      const v = parse(C.CashSessionDecisionRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        other(r);
        version(r, v);
        if (r.status !== "submitted") fail("cash.session_not_open");
        close(r, "confirmed", v.note);
        return view(r);
      });
    },
    async recount(key, input) {
      await authorize(s, "sales.approve");
      const v = parse(C.CashSessionDecisionRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        other(r);
        version(r, v);
        if (r.status !== "submitted") fail("cash.session_not_open");
        if (
          db().sessions.some(
            (other) =>
              other.id !== r.id &&
              other.operator.userId === r.operator.userId &&
              ["opening_review", "open", "recount"].includes(other.status),
          )
        )
          fail(
            "cash.session_already_open",
            undefined,
            "O operador já abriu outro caixa. Confira o fechamento desta sessão sem pedir recontagem.",
          );
        r.status = "recount";
        r.closingCounted = null;
        r.difference = null;
        r.confirmationNote = v.note;
        r.version++;
        return view(r);
      });
    },
    async forceClose(key, input) {
      await authorize(s, "sales.approve");
      const v = parse(C.CashSessionForceCloseRequestSchema, input);
      return atomic(db(), () => {
        const r = get(key);
        other(r);
        version(r, v);
        if (!["open", "recount"].includes(r.status)) fail("cash.session_not_open");
        if (r.businessDate >= day(s, r.unitId)) {
          const activity = [
            r.openedAt,
            ...db()
              .sales.flatMap((sale) => sale.payments)
              .filter((p) => p.sessionId === r.id)
              .map((p) => p.received.at),
            ...db()
              .transfers.filter((t) => t.sessionId === r.id)
              .map((t) => t.created.at),
            ...r.expenses.map((e) => e.created.at),
            ...db()
              .sales.flatMap((sale) => sale.refunds)
              .filter((f) => db().refundSessions[f.id] === r.id && f.executed)
              .map((f) => f.executed!.at),
          ];
          if (Date.parse(now()) - Math.max(...activity.map(Date.parse)) < 2 * 60 * 60 * 1000)
            fail("cash.session_active");
        }
        noPendingSupply(r);
        r.submittedAt = now();
        r.closingCounted = money(cents(v.countedAmount));
        close(r, "forced", v.note);
        return view(r);
      });
    },
    async transfers(input) {
      await authorize(s, transferPermission);
      const q = parse(C.CashTransferListQuerySchema, input);
      unit(s, q.unitId, transferPermission);
      return page(
        db().transfers.filter((t) => t.unitId === q.unitId && (!q.status || t.status === q.status)),
        q,
      );
    },
    async receiveTransfer(key, input) {
      await authorize(s, s.permissions.includes("sales.approve") ? "sales.approve" : "finance.write");
      const v = parse(C.CashTransferReceiveRequestSchema, input);
      return atomic(db(), () => {
        const t = find(db().transfers, key);
        unit(s, t.unitId, s.permissions.includes("sales.approve") ? "sales.approve" : "finance.write", false);
        if (t.created.userId === s.user.id || find(db().sessions, t.sessionId).operator.userId === s.user.id)
          fail("cash.self_confirmation");
        if (t.status !== "pending_receipt") fail("finance.invalid_transition");
        if (t.kind === "cash_supply") {
          if (cents(v.receivedAmount) !== 0n && cents(v.receivedAmount) !== cents(t.amount))
            fail("validation_failed", "receivedAmount", "Entregue o valor pedido ou recuse com R$ 0,00");
          if (cents(v.receivedAmount) === 0n && !v.note)
            fail("validation_failed", "note", "Explique por que o suprimento foi recusado");
          if (cents(v.receivedAmount) > 0n) {
            const session = find(db().sessions, t.sessionId);
            if (session.status !== "open") fail("cash.session_not_open");
            if (session.businessDate !== day(s, t.unitId)) fail("cash.session_day_over");
          }
        }
        if (cents(v.receivedAmount) > cents(t.amount))
          fail("validation_failed", "receivedAmount", "O valor recebido não pode ultrapassar o enviado.");
        if (cents(v.receivedAmount) !== cents(t.amount) && !v.note)
          fail("validation_failed", "note", "Explique a diferença entre o valor enviado e o recebido.");
        t.receivedAmount = money(cents(v.receivedAmount));
        t.received = stamp(s);
        t.status = "done";
        t.note = v.note ?? t.note;
        if (t.kind === "cash_withdrawal") post(db(), "receive", t.id);
        else if (cents(t.receivedAmount) > 0n) post(db(), "supply", t.id);
        return clone(t);
      });
    },
    // ------------------------------------------------------------ 0.16.0 (decisões 35 e 36)
    // A regra destas operações no mock (receita extra, pedido de estorno e retirada do suprimento) vem na
    // T-0033, espelhando a API: `.ai/architecture/M06-revisao-financeiro.md`, 4.1 e 4.2.
    async income() {
      return fail("resource.not_found");
    },
    async requestReversal() {
      return fail("resource.not_found");
    },
    async withdrawReversal() {
      return fail("resource.not_found");
    },
    async cancelSupply() {
      return fail("resource.not_found");
    },
    async reversals(input) {
      await authorize(s, "sales.approve");
      const q = parse(C.CashReversalListQuerySchema, input);
      unit(s, q.unitId, "sales.approve");
      return page([] as C.CashReversalRequest[], q);
    },
    async reversal() {
      return fail("resource.not_found");
    },
    async approveReversal() {
      return fail("resource.not_found");
    },
    async rejectReversal() {
      return fail("resource.not_found");
    },
  };
}
