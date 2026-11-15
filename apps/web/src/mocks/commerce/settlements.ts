import * as C from "@sl/contracts";
import type { FinanceData } from "@/features/finance/data";
import { groupingIssue } from "@/features/finance/calculations";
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
  recalc,
  stamp,
  unit,
} from "./store";
import { categoryFor, refreshTitle, titleView } from "./titles";
export type SettlementOperations = Pick<
  FinanceData,
  | "createSettlement"
  | "settlement"
  | "reverseSettlement"
  | "transfers"
  | "createTransfer"
  | "confirmDeposit"
  | "statement"
>;
export function createSettlementOperations(s: C.SessionContext): SettlementOperations {
  const db = () => getCommerceStore(s);
  const network = (p: C.PermissionCode) => s.networkPermissions.includes(p);
  const readable = (unitId: string | null) =>
    unitId ? network("finance.read") || unitId === s.activeUnitId : network("finance.read");
  const transferUnit = (t: C.FinanceTransfer) => {
    const f = find(db().accounts, t.from.id),
      to = find(db().accounts, t.to.id);
    return f.kind === "safe" ? f.unitId : to.kind === "safe" ? to.unitId : (f.unitId ?? to.unitId);
  };
  const getBatch = (key: string) => {
    const b = find(db().batches, key);
    b.lines.forEach((l) => unit(s, find(db().titles, l.titleId).unitId, "finance.read", false));
    return b;
  };
  return {
    async createSettlement(input) {
      await authorize(s, "finance.write");
      const v = parse(C.SettlementBatchCreateRequestSchema, input);
      return atomic(db(), () => {
        const account = find(db().accounts, v.accountId);
        if (account.status !== "active") fail("validation_failed", "accountId");
        if (!["bank", "safe"].includes(account.kind))
          fail("validation_failed", "accountId", "Selecione um banco ou cofre ativo.");
        const titles = v.lines.map((l) => find(db().titles, l.titleId)),
          views = titles.map((t) => titleView(db(), s, t));
        const issue = groupingIssue(views);
        if (issue) fail("validation_failed", "lines", issue);
        const direction = titles.find((t) => t.origin !== "acquirer_debit")!.direction;
        const lines = v.lines.map((l, i) => {
          const t = titles[i]!,
            r = views[i]!,
            path = `lines.${i}`;
          if (!network("finance.write") && (t.unitId !== s.activeUnitId || !s.permissions.includes("finance.write"))) fail("validation_failed", `${path}.titleId`);
          if (!["open", "approved", "partially_settled"].includes(t.status))
            fail("finance.invalid_transition", `${path}.titleId`, "O título precisa estar conferido e em aberto.");
          if (r.approvalRequired) fail("finance.title_not_approved", `${path}.titleId`);
          if (cents(l.principal) > cents(r.openAmount))
            fail(
              "finance.settlement_exceeds_open",
              `${path}.principal`,
              `Falta baixar R$ ${r.openAmount.replace(".", ",")}.`,
            );
          if (account.legalEntityId !== r.legalEntityId) fail("validation_failed", "accountId");
          if (account.unitId && account.unitId !== t.unitId)
            fail("validation_failed", "accountId", "O cofre só baixa títulos da própria unidade.");
          if (t.direction === "payable" && cents(l.withheld) > 0n)
            fail("validation_failed", `${path}.withheld`, "Retenção só na conta a receber.");
          if (t.origin === "acquirer_debit" && [l.interest, l.fine, l.discount, l.withheld].some((x) => cents(x) > 0n))
            fail("validation_failed", `${path}.principal`, "O débito do adquirente entra só com o principal.");
          const amount = C.settlementLineCents(l, t.origin === "acquirer_debit");
          if (t.origin !== "acquirer_debit" && amount < 0n)
            fail("validation_failed", `${path}.discount`, "Desconto e retenções não podem passar do valor da linha");
          return parse(C.SettlementSchema, {
            ...l,
            id: id(),
            titleDescription: r.description,
            direction: t.direction,
            amount: money(amount),
            reversed: null,
            principal: money(cents(l.principal)),
            interest: money(cents(l.interest)),
            fine: money(cents(l.fine)),
            discount: money(cents(l.discount)),
            withheld: money(cents(l.withheld)),
          });
        });
        let adjustment: C.SettlementBatch["adjustment"] = null;
        if (v.adjustment) {
          if (
            direction !== "receivable" ||
            !views.every((t) => t.counterparty.kind === "acquirer" && t.counterparty.id === views[0]!.counterparty.id)
          )
            fail("validation_failed", "adjustment", "O ajuste é só da baixa do adquirente.");
          const amount = cents(v.adjustment.amount);
          if ((amount > 100n || amount < -100n) && !v.adjustment.note)
            fail("validation_failed", "adjustment.note", "Justifique o ajuste acima de R$ 1,00.");
          adjustment = {
            amount: money(amount),
            category: categoryFor(
              db(),
              v.adjustment.categoryId,
              amount < 0n ? "payable" : "receivable",
              "adjustment.categoryId",
            ),
            note: v.adjustment.note,
          };
        }
        const total = lines.reduce((n, l) => n + cents(l.amount), 0n) + cents(adjustment?.amount ?? "0");
        if (total <= 0n) fail("validation_failed", "lines", "O total da baixa precisa ser maior que zero.");
        if (v.settledOn > day(s, titles[0]!.unitId))
          fail("validation_failed", "settledOn", "A data da baixa não pode ser no futuro.");
        const b = parse(C.SettlementBatchSchema, {
          id: id(),
          direction,
          account: { id: account.id, name: account.name },
          settledOn: v.settledOn,
          amount: money(total),
          adjustment,
          reference: v.reference,
          lines,
          recorded: stamp(s),
        });
        db().batches.push(b);
        post(db(), "settlement", b.id, s);
        titles.forEach((t) => {
          refreshTitle(db(), t);
          if (t.origin === "refund" && t.status === "settled") {
            const refund = db()
              .sales.flatMap((r) => r.refunds)
              .find((f) => f.id === t.refundId);
            if (refund) {
              refund.status = "done";
              refund.executed = stamp(s);
              refund.pixKeyMasked = null;
              delete db().paymentKeys[refund.id];
            }
            if (t.meta) t.meta.paymentKeyMasked = null;
          }
        });
        return b;
      });
    },
    async settlement(key) {
      await authorize(s, "finance.read");
      return clone(getBatch(key));
    },
    async reverseSettlement(key, input) {
      await authorize(s, "finance.approve", true);
      const v = parse(C.SettlementReversalRequestSchema, input);
      return atomic(db(), () => {
        const b = db().batches.find((b) => b.lines.some((l) => l.id === key)) ?? fail("resource.not_found");
        getBatch(b.id);
        const l = find(b.lines, key),
          t = find(db().titles, l.titleId);
        if (l.reversed) fail("finance.invalid_transition");
        if (t.origin === "refund") fail("finance.invalid_transition", undefined, "A devolução já paga não se estorna.");
        if (b.recorded.userId === s.user.id) fail("finance.self_approval");
        const sale = db().sales.find((sale) => sale.id === t.meta?.saleId || sale.payments.some((p) => p.id === t.paymentId));
        if (sale && t.origin === "sale_invoice") {
          recalc(db(), sale);
          if (cents(sale.paidTotal) - cents(l.principal) - cents(sale.refundedTotal) - cents(sale.refundPendingTotal) < 0n)
            fail("finance.invalid_transition", undefined, "A venda já tem crédito ou devolução sobre este valor; resolva-os antes de estornar a baixa.");
        }
        l.reversed = { ...stamp(s), reason: v.reason };
        post(db(), "settlement_reversal", key, s);
        refreshTitle(db(), t);
        return b;
      });
    },
    async transfers(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceTransferListQuerySchema, input);
      return page(
        db()
          .financeTransfers.filter(
            (t) => readable(transferUnit(t)) && (!q.kind || t.kind === q.kind) && (!q.status || t.status === q.status),
          )
          .sort((a, b) => b.recorded.at.localeCompare(a.recorded.at) || b.id.localeCompare(a.id)),
        q,
      );
    },
    async createTransfer(input) {
      await authorize(s, "finance.write");
      const v = parse(C.FinanceTransferCreateRequestSchema, input);
      return atomic(db(), () => {
        const from = find(db().accounts, v.fromAccountId),
          to = find(db().accounts, v.toAccountId);
        for (const [path, a] of [
          ["fromAccountId", from],
          ["toAccountId", to],
        ] as const) {
          if (a.status !== "active") fail("validation_failed", path);
          if (!["bank", "safe"].includes(a.kind))
            fail("validation_failed", path, "Escolha um banco ou cofre. O caixa se movimenta pela sessão.");
          if (!network("finance.write") && (!a.unitId || a.unitId !== s.activeUnitId || !s.permissions.includes("finance.write"))) fail("validation_failed", path);
        }
        if (from.legalEntityId !== to.legalEntityId) fail("finance.entity_mismatch", "toAccountId");
        if (v.kind === "deposit" && (from.kind !== "safe" || to.kind !== "bank"))
          fail("validation_failed", "kind", "O depósito é do cofre para o banco.");
        const t = parse(C.FinanceTransferSchema, {
          id: id(),
          kind: v.kind,
          status: v.kind === "deposit" ? "in_transit" : "done",
          from,
          to,
          amount: money(cents(v.amount)),
          receivedAmount: null,
          note: v.note,
          receiveNote: null,
          recorded: stamp(s),
          received: null,
        });
        db().financeTransfers.push(t);
        post(db(), v.kind === "deposit" ? "transfer_dispatch" : "transfer_direct", t.id, s);
        return t;
      });
    },
    async confirmDeposit(key, input) {
      await authorize(s, "finance.write");
      const v = parse(C.FinanceDepositConfirmRequestSchema, input);
      return atomic(db(), () => {
        const t = find(db().financeTransfers, key);
        const to = find(db().accounts, t.to.id);
        if (t.kind !== "deposit" || (!network("finance.write") && (to.unitId !== s.activeUnitId && transferUnit(t) !== s.activeUnitId))) fail("resource.not_found");
        if (t.status !== "in_transit") fail("finance.invalid_transition");
        if (cents(v.receivedAmount) !== cents(t.amount) && !v.note)
          fail("validation_failed", "note", "Explique a diferença entre o enviado e o recebido.");
        t.receivedAmount = money(cents(v.receivedAmount));
        t.received = stamp(s);
        t.receiveNote = v.note;
        t.status = "done";
        post(db(), "transfer_receive", key, s);
        return t;
      });
    },
    async statement(key, input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceMovementListQuerySchema, input),
        account = find(db().accounts, key);
      if (account.unitId && !readable(account.unitId)) fail("resource.not_found");
      const rows = db()
        .movements.filter(
          (m) =>
            m.accountId === key &&
            readable(m.unitId) &&
            (!q.from || (m.businessDate ?? day(s, m.unitId ?? s.activeUnitId!, m.at)) >= q.from) &&
            (!q.to || (m.businessDate ?? day(s, m.unitId ?? s.activeUnitId!, m.at)) <= q.to),
        )
        .slice()
        .reverse()
        .map((m) => {
          const b = db().batches.find((b) => b.id === m.refId || b.lines.some((l) => l.id === m.refId));
          const t = db().financeTransfers.find((t) => t.id === m.refId);
          return parse(C.FinanceMovementSchema, {
            id: m.id,
            kind: m.kind,
            amount: m.amount,
            businessDate: m.businessDate ?? day(s, m.unitId ?? s.activeUnitId!, m.at),
            unitId: m.unitId,
            unitName: s.units.find((u) => u.id === m.unitId)?.name ?? null,
            description: C.FINANCE_MOVEMENT_KIND_LABELS[m.kind],
            settlementBatchId: b?.id ?? null,
            transferId: t?.id ?? null,
            sessionId: db().sessions.find((r) => r.id === m.refId)?.id ?? null,
            recorded: m.recorded ?? { at: m.at, userId: null, name: "Sistema" },
          });
        });
      return {
        ...page(rows, q),
        balance: network("finance.read") || account.kind !== "bank" ? money(balance(db(), key)) : null,
        asOf: now(),
      };
    },
  };
}
