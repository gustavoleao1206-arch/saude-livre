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
  type CommerceStore,
  type Movement,
} from "./store";
import { categoryFor, recordSettledTitle, refreshTitle, settledCents, titleView } from "./titles";
import { orderedWithholdings } from "./withholdings";
export type SettlementOperations = Pick<
  FinanceData,
  | "createSettlement"
  | "settlement"
  | "reverseSettlement"
  | "transfers"
  | "createTransfer"
  | "confirmDeposit"
  | "reverseTransfer"
  | "statement"
>;
export function createSettlementOperations(s: C.SessionContext): SettlementOperations {
  const db = () => getCommerceStore(s);
  const network = (p: C.PermissionCode) => s.networkPermissions.includes(p);
  const readable = (unitId: string | null) =>
    unitId ? network("finance.read") || unitId === s.activeUnitId : network("finance.read");
  const getBatch = (key: string) => {
    const b = find(db().batches, key);
    b.lines.forEach((l) => unit(s, find(db().titles, l.titleId).unitId, "finance.read", false));
    return b;
  };
  return {
    async createSettlement(input) {
      await authorize(s, "finance.write");
      return recordSettlement(s, input);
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
        const sale = db().sales.find(
          (sale) => sale.id === t.meta?.saleId || sale.payments.some((p) => p.id === t.paymentId),
        );
        if (sale && t.origin === "sale_invoice") {
          recalc(db(), sale);
          if (
            cents(sale.paidTotal) - cents(l.principal) - cents(sale.refundedTotal) - cents(sale.refundPendingTotal) <
            0n
          )
            fail(
              "finance.invalid_transition",
              undefined,
              "A venda já tem crédito ou devolução sobre este valor; resolva-os antes de estornar a baixa.",
            );
        }
        if (t.meta?.writtenOff)
          fail("finance.invalid_transition", undefined, "O título teve o saldo abatido: a baixa não se estorna.");
        if (
          ["counter_pix", "counter_transfer"].includes(t.origin) &&
          sale?.refunds.some((f) => f.paymentId === t.paymentId && f.status === "done")
        )
          fail(
            "finance.invalid_transition",
            undefined,
            "A devolução sobre este pagamento já foi paga ao cliente: a confirmação não se estorna.",
          );
        l.reversed = { ...stamp(s), reason: v.reason };
        post(db(), "settlement_reversal", key, s);
        refreshTitle(db(), t);
        // ADR-0064: a baixa ligada desfaz os dois lados juntos.
        const other = b.link && db().batches.find((x) => x.id === b.link!.batchId);
        for (const line of other ? other.lines.filter((x) => !x.reversed) : []) {
          line.reversed = { ...stamp(s), reason: v.reason };
          post(db(), "settlement_reversal", line.id, s);
          refreshTitle(db(), find(db().titles, line.titleId));
        }
        if (t.meta?.flags.includes("receipt_reversed_paid") && settledCents(db(), t) === 0n) {
          t.status = "cancelled";
          t.meta.cancelled = {
            ...stamp(s),
            reason: "Recebimento da nota estornado: o título sai com o estorno da baixa",
          };
        }
        return b;
      });
    },
    async transfers(input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceTransferListQuerySchema, input);
      return page(
        db()
          .financeTransfers.filter(
            (t) =>
              readable(transferUnit(db(), t)) &&
              (!q.kind || t.kind === q.kind) &&
              (!q.status || t.status === q.status) &&
              (!q.accountId || [t.from.id, t.to.id].includes(q.accountId)) &&
              (!q.from || t.movedOn >= q.from) &&
              (!q.to || t.movedOn <= q.to),
          )
          .sort((a, b) => b.recorded.at.localeCompare(a.recorded.at) || b.id.localeCompare(a.id)),
        q,
      );
    },
    async createTransfer(input) {
      await authorize(s, "finance.write");
      return atomic(db(), () => {
        const v = parse(C.FinanceTransferCreateRequestSchema, input);
        const paidBy = v.fee?.side === "to" ? v.toAccountId : v.fromAccountId;
        const payer = v.fee && db().accounts.find((a) => a.id === paidBy);
        if (v.fee && payer?.kind !== "bank")
          fail("validation_failed", "fee.side", "A tarifa sai de uma conta bancária");
        // ADR-0064: a tarifa nasce junto, como despesa já paga na conta de quem a pagou.
        const fee =
          v.fee &&
          recordSettledTitle(
            s,
            {
              unitId: v.fee.unitId,
              counterparty: { kind: "other", name: payer!.name },
              categoryId: v.fee.categoryId,
              description: "Tarifa bancária da transferência entre contas",
              amount: v.fee.amount,
              accountId: paidBy,
              settledOn: v.movedOn ?? day(s, v.fee.unitId),
            },
            "payable",
          );
        const t = recordTransfer(s, input);
        if (fee) find(db().financeTransfers, t.id).fee = { titleId: fee.id, amount: fee.amount };
        return clone(find(db().financeTransfers, t.id));
      });
    },
    async reverseTransfer(key, input) {
      await authorize(s, "finance.approve");
      const v = parse(C.FinanceTransferReversalRequestSchema, input);
      return atomic(db(), () => {
        const t = find(db().financeTransfers, key);
        for (const ref of [t.from, t.to]) {
          const account = find(db().accounts, ref.id);
          if (
            !network("finance.approve") &&
            !(account.unitId && account.unitId === s.activeUnitId && s.permissions.includes("finance.approve"))
          )
            fail("resource.not_found");
        }
        if (!(t.status === "done" || (t.kind === "deposit" && t.status === "in_transit")))
          fail("finance.invalid_transition");
        if (t.recorded.userId === s.user.id || t.received?.userId === s.user.id) fail("finance.self_approval");
        t.status = "reversed";
        t.reversed = { ...stamp(s), reason: v.reason };
        post(db(), "transfer_reversal", key, s);
        return t;
      });
    },
    async confirmDeposit(key, input) {
      await authorize(s, "finance.write");
      return receiveDeposit(s, key, input);
    },
    async statement(key, input) {
      await authorize(s, "finance.read");
      const q = parse(C.FinanceMovementListQuerySchema, input),
        account = find(db().accounts, key);
      if (account.unitId && !readable(account.unitId)) fail("resource.not_found");
      if (
        account.kind === "cash_register" &&
        db().sessions.some(
          (r) =>
            r.register.id === key &&
            (["open", "recount"].includes(r.status) || (r.operator.userId === s.user.id && r.status !== "closed")),
        )
      )
        fail(
          "cash.session_active",
          undefined,
          "O extrato do caixa fica indisponível enquanto há sessão aberta, em recontagem ou uma sessão sua ainda não fechada. Conclua a conferência para consultar.",
        );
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
        .map((m) => withTitles(db(), s, movementView(db(), s, m)));
      const seen = network("finance.read") || !["bank", "transit"].includes(account.kind);
      const on = (m: Movement) => m.businessDate ?? day(s, m.unitId ?? s.activeUnitId!, m.at);
      const own = db().movements.filter((m) => m.accountId === key);
      const total = (list: Movement[], test: (value: bigint) => boolean = () => true) =>
        list.map((m) => cents(m.amount)).reduce((a, v) => (test(v) ? a + v : a), 0n);
      const opening = total(own.filter((m) => q.from && on(m) < q.from));
      const within = own.filter((m) => (!q.from || on(m) >= q.from) && (!q.to || on(m) <= q.to));
      return {
        ...page(rows, q),
        balance: seen ? money(balance(db(), key)) : null,
        asOf: now(),
        period: seen
          ? {
              from: q.from ?? null,
              to: q.to ?? null,
              opening: money(opening),
              inflow: money(total(within, (v) => v > 0n)),
              outflow: money(-total(within, (v) => v < 0n)),
              closing: money(opening + total(within)),
            }
          : null,
      };
    },
  };
}

/** O lançamento do extrato, usado também pelos lançamentos do fluxo de caixa. */
export function movementView(db: CommerceStore, s: C.SessionContext, m: Movement): C.FinanceMovement {
  const b = db.batches.find((b) => b.id === m.refId || b.lines.some((l) => l.id === m.refId));
  const original = m.reversesId ? db.movements.find((r) => r.id === m.reversesId) : m;
  const t = db.financeTransfers.find((t) => t.id === original?.refId || `${t.id}:receive` === original?.refId);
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
    sessionId: db.sessions.find((r) => r.id === m.refId)?.id ?? null,
    recorded: m.recorded ?? { at: m.at, userId: null, name: "Sistema" },
  });
}

/** O movimento com as contas que ele baixou: o que o identifica no extrato e no fluxo. */
export function withTitles(db: CommerceStore, s: C.SessionContext, m: C.FinanceMovement): C.FinanceMovementWithTitles {
  const titles = (db.batches.find((b) => b.id === m.settlementBatchId)?.lines ?? [])
    .map((l) => titleView(db, s, find(db.titles, l.titleId)))
    .map((t) => ({ id: t.id, description: t.description, counterparty: t.counterparty }));
  return { ...m, titles: titles.slice(0, 3), titlesCount: titles.length };
}

/** A unidade do dinheiro que andou: a do cofre ou, sem cofre, a da conta de uma unidade. */
function transferUnit(db: CommerceStore, t: Pick<C.FinanceTransfer, "from" | "to">) {
  const from = find(db.accounts, t.from.id),
    to = find(db.accounts, t.to.id);
  return from.kind === "safe" ? from.unitId : to.kind === "safe" ? to.unitId : (from.unitId ?? to.unitId);
}
const brDay = (on: string) => on.split("-").reverse().join("/");
/** ADR-0059 §6: o dia informado não é futuro nem anterior ao saldo inicial das contas. */
function assertMoneyDay(
  db: CommerceStore,
  s: C.SessionContext,
  path: string,
  on: string | null,
  unitId: string | null,
  accounts: string[],
) {
  if (!on) return;
  if (on > day(s, unitId ?? s.activeUnitId!)) fail("validation_failed", path, "A data não pode ser no futuro");
  const opening = accounts
    .flatMap((account) => openedOn(db, s, account) ?? [])
    .sort()
    .at(-1);
  if (opening && on < opening)
    fail("validation_failed", path, `A data não pode ser anterior ao saldo inicial das contas (${brDay(opening)})`);
}
/** O dia do saldo inicial da conta; nulo sem saldo inicial. */
export function openedOn(db: CommerceStore, s: C.SessionContext, accountId: string): string | null {
  const opening = db.movements.find((m) => m.accountId === accountId && m.kind === "opening");
  return opening ? (opening.businessDate ?? day(s, opening.unitId ?? s.activeUnitId!, opening.at)) : null;
}
/** A transferência de `POST /finance/transfers`, usada também pela conciliação do extrato. */
export function recordTransfer(s: C.SessionContext, input: C.FinanceTransferCreateRequest): C.FinanceTransfer {
  const db = getCommerceStore(s);
  const network = s.networkPermissions.includes("finance.write");
  const v = parse(C.FinanceTransferCreateRequestSchema, input);
  return atomic(db, () => {
    const from = find(db.accounts, v.fromAccountId),
      to = find(db.accounts, v.toAccountId);
    for (const [path, a] of [
      ["fromAccountId", from],
      ["toAccountId", to],
    ] as const) {
      if (a.status !== "active") fail("validation_failed", path);
      if (!["bank", "safe"].includes(a.kind))
        fail("validation_failed", path, "Escolha um banco ou cofre. O caixa se movimenta pela sessão.");
      if (!network && (!a.unitId || a.unitId !== s.activeUnitId || !s.permissions.includes("finance.write")))
        fail("validation_failed", path);
    }
    if (from.legalEntityId !== to.legalEntityId) fail("finance.entity_mismatch", "toAccountId");
    if (v.kind === "deposit" && (from.kind !== "safe" || to.kind !== "bank"))
      fail("validation_failed", "kind", "O depósito é do cofre para o banco.");
    if (v.kind === "transfer" && from.kind === "safe" && to.kind === "bank")
      fail("validation_failed", "kind", "Do cofre para o banco, use o depósito.");
    const unitId = transferUnit(db, { from, to });
    assertMoneyDay(db, s, "movedOn", v.movedOn, unitId, [from.id, to.id]);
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
      movedOn: v.movedOn ?? day(s, unitId ?? s.activeUnitId!),
      receivedOn: null,
      recorded: stamp(s),
      received: null,
      reversed: null,
      fee: null,
    });
    // A transferência direta chega no mesmo dia em que sai.
    if (t.kind === "transfer") t.receivedOn = t.movedOn;
    db.financeTransfers.push(t);
    post(db, v.kind === "deposit" ? "transfer_dispatch" : "transfer_direct", t.id, s);
    return t;
  });
}
/** A confirmação de `POST /finance/transfers/:id/confirm`, usada também pela conciliação do extrato. */
export function receiveDeposit(
  s: C.SessionContext,
  key: string,
  input: C.FinanceDepositConfirmRequest,
): C.FinanceTransfer {
  const db = getCommerceStore(s);
  const v = parse(C.FinanceDepositConfirmRequestSchema, input);
  return atomic(db, () => {
    const t = find(db.financeTransfers, key);
    const to = find(db.accounts, t.to.id);
    const unitId = transferUnit(db, t);
    if (
      t.kind !== "deposit" ||
      (!s.networkPermissions.includes("finance.write") && to.unitId !== s.activeUnitId && unitId !== s.activeUnitId)
    )
      fail("resource.not_found");
    if (t.status !== "in_transit") fail("finance.invalid_transition");
    if (cents(v.receivedAmount) !== cents(t.amount) && !v.note)
      fail("validation_failed", "note", "Explique a diferença entre o enviado e o recebido.");
    if (cents(v.receivedAmount) !== cents(t.amount) && t.recorded.userId === s.user.id)
      fail(
        "finance.self_approval",
        undefined,
        "O depósito com diferença é confirmado por outra pessoa, que não o registrou.",
      );
    assertMoneyDay(db, s, "receivedOn", v.receivedOn, unitId, [to.id]);
    if (v.receivedOn && v.receivedOn < t.movedOn)
      fail("validation_failed", "receivedOn", `O depósito saiu do cofre em ${brDay(t.movedOn)}`);
    t.receivedAmount = money(cents(v.receivedAmount));
    t.receivedOn = v.receivedOn ?? day(s, unitId ?? s.activeUnitId!);
    t.received = stamp(s);
    t.receiveNote = v.note;
    t.status = "done";
    post(db, "transfer_receive", key, s);
    return t;
  });
}

/** Synchronous settlement path shared by the atomic title + settlement operation. */
export function recordSettlement(
  s: C.SessionContext,
  input: C.SettlementBatchCreateRequest,
  /** ADR-0064: só a baixa ligada usa a conta em trânsito. */
  link: C.SettlementBatch["link"] = null,
) {
  const db = () => getCommerceStore(s);
  const network = (p: C.PermissionCode) => s.networkPermissions.includes(p);
  const v = parse(C.SettlementBatchCreateRequestSchema, input);
  return atomic(db(), () => {
    const account = db().accounts.find((a) => a.id === v.accountId);
    if (
      !account ||
      (!network("finance.write") &&
        (!account.unitId || account.unitId !== s.activeUnitId || !s.permissions.includes("finance.write")))
    )
      fail("validation_failed", "accountId", "Selecione uma conta bancária ou um cofre ativo");
    if (account.status !== "active") fail("validation_failed", "accountId");
    if (!["bank", "safe"].includes(account.kind) && !(link && account.kind === "transit"))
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
      if (!network("finance.write") && (t.unitId !== s.activeUnitId || !s.permissions.includes("finance.write")))
        fail("validation_failed", `${path}.titleId`);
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
      // ADR-0057 §5: do fornecedor só se retém o previsto e aprovado na conta, tributo a tributo.
      for (const w of t.direction === "payable" ? l.withholdings : []) {
        const planned = r.withholdings?.items.find((x) => x.tax === w.tax)?.amount ?? "0.00";
        if (cents(w.amount) > cents(planned))
          fail(
            "finance.withholding_exceeds",
            `${path}.withheld`,
            `${C.WITHHOLDING_TAX_LABELS[w.tax]}: o previsto na conta ainda a reter é R$ ${planned.replace(".", ",")}`,
          );
      }
      if (t.origin === "acquirer_debit" && [l.interest, l.fine, l.discount, l.withheld].some((x) => cents(x) > 0n))
        fail("validation_failed", `${path}.principal`, "O débito do adquirente entra só com o principal.");
      const amount = C.settlementLineCents(l, t.origin === "acquirer_debit");
      if (t.origin !== "acquirer_debit" && amount <= 0n)
        fail("validation_failed", `${path}.discount`, "Desconto e retenções não podem passar do valor da linha");
      if (["refund", "sale_credit"].includes(t.origin) && [l.interest, l.fine, l.discount].some((v) => cents(v) > 0n))
        fail(
          "validation_failed",
          `${path}.discount`,
          "A devolução e o crédito saem pelo valor, sem juros, multa nem desconto",
        );
      if (t.origin === "refund") {
        const refund = db()
          .sales.flatMap((sale) => sale.refunds)
          .find((f) => f.id === t.refundId);
        if (
          refund &&
          db().titles.some(
            (pt) =>
              pt.paymentId === refund.paymentId &&
              ["counter_pix", "counter_transfer"].includes(pt.origin) &&
              pt.status !== "settled",
          )
        )
          fail(
            "finance.invalid_transition",
            `${path}.titleId`,
            "O PIX ou a transferência de origem ainda não foi confirmado pela baixa",
          );
      }
      if (t.origin !== "acquirer_debit") {
        const previous = db()
          .batches.flatMap((b) => b.lines)
          .filter((previous) => previous.titleId === t.id && !previous.reversed);
        const { used, free } = C.settlementTitleChargesCents(t.direction, [...previous, l]);
        const auth = r.chargesAuthorization;
        if (used > free && (!auth || used > cents(auth.amount) || auth.userId === s.user.id))
          fail(
            "finance.charges_not_authorized",
            `${path}.${t.direction === "payable" && cents(l.interest) + cents(l.fine) > 0n ? "interest" : "discount"}`,
            auth?.userId === s.user.id
              ? "Quem autorizou não registra esta baixa"
              : "Passa do que foi autorizado para este título",
          );
      }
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
        withholdings: orderedWithholdings(l.withholdings),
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
      link,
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
}
