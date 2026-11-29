import * as C from "@sl/contracts";
import type { FinanceData } from "@/features/finance/data";
import {
  authorize,
  balance,
  cents,
  day,
  find,
  getCommerceStore,
  money,
  now,
  parse,
  sum,
  unit,
  type CommerceStore,
} from "./store";
import { titleView } from "./titles";
/** Independent reconciliation: never repairs the records while checking them. */
function ledgerDiverges(db: CommerceStore) {
  if (db.accounts.some((a) => a.balance !== money(balance(db, a.id)))) return true;
  for (const t of db.titles.filter((t) => t.meta && t.status !== "cancelled")) {
    const paid = sum(
      db.batches
        .flatMap((b) => b.lines)
        .filter((l) => l.titleId === t.id && !l.reversed)
        .map((l) => l.principal),
    );
    if (cents(t.net) - cents(t.remaining) - cents(t.meta?.writtenOff?.amount ?? "0") !== paid) return true;
  }
  for (const b of db.batches) {
    const total = sum(b.lines.map((l) => l.amount)) + cents(b.adjustment?.amount ?? "0.00");
    const movements = db.movements.filter((m) => m.kind === "settlement" && m.refId === b.id);
    if (
      total !== cents(b.amount) ||
      movements.length !== 1 ||
      cents(movements[0]!.amount) !== total * (b.direction === "receivable" ? 1n : -1n)
    )
      return true;
  }
  for (const sale of db.sales.filter((r) => r.customerKind === "company")) {
    const ids = new Set(
      db.titles
        .filter((t) => t.origin === "sale_invoice" && t.meta?.saleId === sale.id && t.status !== "cancelled")
        .map((t) => t.id),
    );
    const paid = sum(
      db.batches
        .flatMap((b) => b.lines)
        .filter((l) => ids.has(l.titleId) && !l.reversed)
        .map((l) => l.principal),
    );
    if (paid !== cents(sale.paidTotal)) return true;
  }
  return false;
}
export function createReportOperations(s: C.SessionContext): Pick<FinanceData, "cashFlow" | "alerts"> {
  const db = () => getCommerceStore(s);
  const scope = (unitId?: string) => {
    if (unitId) unit(s, unitId, "finance.read");
    return (key: string | null) =>
      unitId ? key === unitId : s.networkPermissions.includes("finance.read") || key === s.activeUnitId;
  };
  const bucket = (date: string, group: C.CashFlowGroup) => {
    if (group === "day") return date;
    if (group === "month") return date.slice(0, 7) + "-01";
    const d = new Date(date + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  return {
    async cashFlow(input) {
      await authorize(s, "finance.read");
      const q = parse(C.CashFlowQuerySchema, input),
        visible = scope(q.unitId);
      const empty = () => ({ realizedIn: 0n, realizedOut: 0n, forecastIn: 0n, forecastOut: 0n });
      const rows = new Map<string, ReturnType<typeof empty>>();
      for (let d = bucket(q.from, q.groupBy); d <= q.to;) {
        rows.set(d, empty());
        const next = new Date(d + "T00:00:00Z");
        if (q.groupBy === "month") next.setUTCMonth(next.getUTCMonth() + 1);
        else next.setUTCDate(next.getUTCDate() + (q.groupBy === "week" ? 7 : 1));
        d = next.toISOString().slice(0, 10);
      }
      const add = (date: string, key: keyof ReturnType<typeof empty>, value: bigint) => {
        if (date < q.from || date > q.to) return;
        const r = rows.get(bucket(date, q.groupBy));
        if (r) r[key] += value;
      };
      const movementsById = new Map(db().movements.map((movement) => [movement.id, movement]));
      const transferIds = new Set([...db().financeTransfers, ...db().transfers].map((transfer) => transfer.id));
      for (const m of db().movements) {
        const original = m.reversesId ? movementsById.get(m.reversesId) : undefined;
        const differenceReversal = m.kind === "reversal" && original?.kind === "cash_difference";
        if (
          !visible(m.unitId) ||
          ["transfer_in", "transfer_out", "opening"].includes(m.kind) ||
          (m.kind === "reversal" &&
            (transferIds.has(m.refId) || (original && transferIds.has(original.refId))) &&
            !differenceReversal) ||
          (find(db().accounts, m.accountId).kind === "transit" && m.kind !== "cash_difference" && !differenceReversal)
        )
          continue;
        const value = cents(m.amount);
        add(
          m.businessDate ?? day(s, m.unitId ?? s.activeUnitId!, m.at),
          value < 0n ? "realizedOut" : "realizedIn",
          value < 0n ? -value : value,
        );
      }
      let overdueIn = 0n,
        overdueOut = 0n,
        noDueIn = 0n,
        noDueOut = 0n;
      for (const t of db().titles.filter(
        (t) => visible(t.unitId) && C.FINANCE_TITLE_OPEN_STATUSES.includes(t.status),
      )) {
        const r = titleView(db(), s, t);
        const value = cents(r.openAmount);
        if (!r.dueOn) {
          if (r.direction === "receivable") noDueIn += value;
          else noDueOut += value;
          continue;
        }
        add(r.dueOn, r.direction === "receivable" ? "forecastIn" : "forecastOut", value);
        if (r.dueOn < q.from) {
          if (r.direction === "receivable") overdueIn += value;
          else overdueOut += value;
        }
      }
      const serialized = (r: ReturnType<typeof empty>) => ({
        realizedIn: money(r.realizedIn),
        realizedOut: money(r.realizedOut),
        forecastIn: money(r.forecastIn),
        forecastOut: money(r.forecastOut),
        net: money(r.realizedIn + r.forecastIn - r.realizedOut - r.forecastOut),
      });
      const totals = empty();
      for (const r of rows.values())
        for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += r[key];
      const transit =
        sum(
          db()
            .financeTransfers.filter((t) => t.status === "in_transit" && visible(find(db().accounts, t.from.id).unitId))
            .map((t) => t.amount),
        ) +
        sum(
          db()
            .transfers.filter(
              (t) => t.kind === "cash_withdrawal" && t.status === "pending_receipt" && visible(t.unitId),
            )
            .map((t) => t.amount),
        );
      return parse(C.CashFlowSchema, {
        ...q,
        unitId: q.unitId ?? null,
        rows: [...rows].map(([period, r]) => ({ period, ...serialized(r) })),
        totals: serialized(totals),
        noDueIn: money(noDueIn),
        noDueOut: money(noDueOut),
        overdueIn: money(overdueIn),
        overdueOut: money(overdueOut),
        inTransit: money(transit),
        personSalesOpen: money(
          sum(
            db()
              .sales.filter((r) => r.customerKind === "person" && r.status === "confirmed" && visible(r.unitId))
              .map((r) => r.openBalance),
          ),
        ),
        asOf: now(),
      });
    },
    async alerts(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceAlertQuerySchema, input),
        visible = scope(q.unitId);
      const items: C.FinanceAlert[] = [];
      const candidates = db()
        .titles.filter((t) => visible(t.unitId))
        .map((t) => titleView(db(), s, t))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const isOpen = (t: C.FinanceTitle) => C.FINANCE_TITLE_OPEN_STATUSES.includes(t.status);
      const older = (t: C.FinanceTitle, days: number) => Date.parse(now()) - Date.parse(t.createdAt) > days * 86400000;
      const groups = [
        candidates.filter((t) => t.status === "to_review"),
        candidates.filter((t) => t.status === "open" && t.approvalRequired),
        candidates.filter(
          (t) => isOpen(t) && t.dueOn && t.dueOn < new Date(Date.parse(now()) + 86400000).toISOString().slice(0, 10),
        ),
        candidates.filter((t) => isOpen(t) && t.flags.length),
        candidates.filter(
          (t) =>
            ["partially_settled", "settled"].includes(t.status) &&
            t.flags.some((f) => ["receipt_reversed_paid", "supplier_return"].includes(f)),
        ),
        candidates.filter((t) => isOpen(t) && t.origin === "refund"),
        candidates.filter((t) => isOpen(t) && ["counter_pix", "counter_transfer"].includes(t.origin) && older(t, 3)),
        candidates.filter((t) => isOpen(t) && t.origin === "acquirer_debit" && older(t, 30)),
      ];
      for (const t of new Map(groups.flatMap((g) => g.slice(0, 200)).map((t) => [t.id, t])).values()) {
        const r = t,
          age = (Date.parse(now()) - Date.parse(r.createdAt)) / 86400000;
        const add = (kind: C.FinanceAlertKind, message: string) =>
          items.push({
            kind,
            message: `${r.description}: ${message}`,
            unitId: r.unitId,
            refId: r.id,
            createdAt: r.createdAt,
          });
        for (const f of r.flags.filter(
          (f) => f !== "approval_waived" && (isOpen(r) || ["receipt_reversed_paid", "supplier_return"].includes(f)),
        ))
          add("title_flagged", C.FINANCE_TITLE_FLAG_LABELS[f]);
        if (!isOpen(r)) continue;
        if (r.status === "to_review") add("title_to_review", "conferir valores e vencimentos");
        if (r.status === "open" && r.approvalRequired) add("payable_to_approve", "esperando aprovação");
        if (r.overdue) add("title_overdue", `vencido, falta R$ ${r.openAmount.replace(".", ",")}`);
        if (r.origin === "refund" && r.direction === "payable")
          add("refund_to_pay", `pagar R$ ${r.openAmount.replace(".", ",")}`);
        if (["counter_pix", "counter_transfer"].includes(r.origin) && age > 3)
          add("counter_pix_unconfirmed", "sem baixa há mais de 3 dias; confira o extrato");
        if (r.origin === "acquirer_debit" && age > 30)
          add("acquirer_debit_open", "débito em aberto há mais de 30 dias");
      }
      for (const t of [
        ...db()
          .financeTransfers.filter((t) => t.status === "in_transit")
          .map((t) => ({
            id: t.id,
            unitId: find(db().accounts, t.from.id).unitId,
            at: t.recorded.at,
            amount: t.amount,
            label: "Depósito",
          })),
        ...db()
          .transfers.filter((t) => t.kind === "cash_withdrawal" && t.status === "pending_receipt")
          .map((t) => ({ id: t.id, unitId: t.unitId, at: t.created.at, amount: t.amount, label: "Sangria" })),
      ]
        .filter((t) => visible(t.unitId) && Date.parse(now()) - Date.parse(t.at) > 2 * 86400000)
        .slice(0, 100))
        items.push({
          kind: "deposit_in_transit",
          unitId: t.unitId,
          refId: t.id,
          createdAt: t.at,
          message: `${t.label} de R$ ${money(cents(t.amount)).replace(".", ",")} em trânsito há mais de 2 dias`,
        });
      if (!q.unitId && s.networkPermissions.includes("finance.read") && ledgerDiverges(db()))
        items.push({
          kind: "ledger_divergence",
          unitId: null,
          refId: null,
          createdAt: now(),
          message: "A conferência do razão encontrou diferença de saldo.",
        });
      return parse(C.FinanceAlertListSchema, { items });
    },
  };
}
