import * as C from "@sl/contracts";
import type { FiscalCreditsData } from "@/features/fiscal/data";
import { clone, fail, find, id, page, parse, stamp, version } from "@/mocks/commerce/store";
import { companyOpenMonth, creditMonth } from "./assessments";
import type { FiscalDistributionStore } from "./distribution";
import { getNfeStore } from "./nfe-store";

/*
 * Créditos de CBS e IBS (ADR-0054 §14) na API fictícia, com as regras da API: a nota traz a sugestão, o Financeiro decide e o
 * saldo só muda por um lançamento no histórico. Notas, CNPJs e valores fictícios.
 */

export interface FiscalCreditMockStore {
  credits: C.FiscalCreditDetail[];
  /** Controle de teste: perdas de insumo com crédito confirmado (o estoque fictício não as liga às notas). */
  losses: C.FiscalCreditLoss[];
}
const stores = new Map<string, FiscalCreditMockStore>();
export function getCreditStore(session: C.SessionContext): FiscalCreditMockStore {
  let store = stores.get(session.tenant.id);
  if (!store) {
    store = { credits: [], losses: [] };
    stores.set(session.tenant.id, store);
  }
  return store;
}
export function resetCreditStore() {
  stores.clear();
}

const ZERO: C.FiscalCreditAmounts = { cbs: "0.00", ibs: "0.00" };
const cents = C.moneyToCents;
const sum = (rows: readonly { cbs: string | null; ibs: string | null }[]): C.FiscalCreditAmounts => ({
  cbs: C.centsToMoney(rows.reduce((total, r) => total + cents(r.cbs ?? "0.00"), 0n)),
  ibs: C.centsToMoney(rows.reduce((total, r) => total + cents(r.ibs ?? "0.00"), 0n)),
});

type NewCredit = Pick<
  C.FiscalCredit,
  "legalEntity" | "note" | "referenceOn" | "issuer" | "description" | "ncm" | "serviceCode" | "highlighted"
>;
function suggest(store: FiscalCreditMockStore, credit: NewCredit, simples: boolean) {
  const { note } = credit;
  const known = store.credits.some(
    (c) => c.note.type === note.type && c.note.id === note.id && c.note.itemNumber === note.itemNumber,
  );
  if (known || credit.referenceOn < C.FISCAL_CREDIT_SINCE) return;
  const rule = C.fiscalCreditRule({ ...credit, ...credit.highlighted, simples });
  const { suggestion } = C.FISCAL_CREDIT_RULE_INFO[rule];
  store.credits.push({
    ...credit,
    id: id(),
    rule,
    suggestion,
    status: C.FISCAL_CREDIT_INITIAL_STATUS[suggestion],
    balance: ZERO,
    noteCancelled: false,
    version: 1,
    openMonth: C.FISCAL_ASSESSMENT_START,
    entries: [],
  });
}

/** O papel da API ao guardar a nota e ao fim da busca: cada nota de compra ou recebida ganha a sugestão uma vez. */
function refresh(session: C.SessionContext, db: FiscalDistributionStore): FiscalCreditMockStore {
  const store = getCreditStore(session);
  const entity = (legalEntityId: string) => {
    const unit = session.units.find((u) => u.legalEntityId === legalEntityId)!;
    return { id: legalEntityId, cnpj: unit.legalEntityCnpj, name: unit.legalEntityName };
  };
  for (const { note } of getNfeStore(session).notes) {
    if (note.kind !== "purchase") continue;
    for (const item of note.items)
      suggest(
        store,
        {
          legalEntity: entity(note.recipient.legalEntityId),
          note: { type: "goods", id: note.id, number: String(note.number), itemNumber: item.itemNumber },
          referenceOn: note.issuedOn,
          issuer: note.issuer,
          description: item.description,
          ncm: item.ncm,
          serviceCode: null,
          highlighted: { cbs: item.ibsCbs?.cbsAmount ?? null, ibs: item.ibsCbs?.ibsAmount ?? null },
        },
        ["1", "4"].includes(note.issuerTaxRegime ?? ""),
      );
  }
  for (const note of db.distribution.notes) {
    const known = store.credits.find((c) => c.note.type === "service" && c.note.id === note.id);
    if (known) known.noteCancelled = note.status !== "active";
    else if (note.role === "received" && note.status === "active")
      suggest(
        store,
        {
          legalEntity: entity(note.legalEntityId),
          note: { type: "service", id: note.id, number: note.number, itemNumber: null },
          referenceOn: note.competence ?? note.issuedAt.slice(0, 10),
          issuer: { cnpj: note.counterparty.document, name: note.counterparty.name },
          description: "Serviço tomado",
          ncm: null,
          serviceCode: note.serviceCode,
          highlighted: { cbs: note.taxes?.cbs ?? null, ibs: note.taxes?.ibs ?? null },
        },
        note.taxes?.simples ?? false,
      );
  }
  return store;
}

export function createFiscalCreditsMock(
  session: C.SessionContext,
  db: () => FiscalDistributionStore,
): FiscalCreditsData {
  const entitiesWith = (code: C.PermissionCode) =>
    (session.networkPermissions.includes(code)
      ? session.units
      : session.units.filter((u) => u.id === session.activeUnitId && session.permissions.includes(code))
    ).map((u) => u.legalEntityId);
  const open = () => {
    if (!session.permissions.includes("fiscal.read")) fail("access.forbidden");
    return refresh(session, db());
  };
  const scoped = (q: { unitId?: string; from?: string; to?: string }) => {
    const store = open();
    const unit = q.unitId ? session.units.find((u) => u.id === q.unitId) : undefined;
    if (q.unitId && !unit) fail("validation_failed", "unitId");
    const entities = entitiesWith("fiscal.read");
    return store.credits.filter(
      (c) =>
        entities.includes(c.legalEntity.id) &&
        (!unit || c.legalEntity.id === unit.legalEntityId) &&
        (!q.from || c.referenceOn >= q.from) &&
        (!q.to || c.referenceOn <= q.to),
    );
  };
  const toReverse = (c: C.FiscalCredit) => c.status === "confirmed" && c.noteCancelled;
  const waiting = (c: C.FiscalCredit) => ["suggested", "review"].includes(c.status) || toReverse(c);
  const decidable = (creditId: string, v?: number) => {
    const credit = find(scoped({}), creditId);
    if (!entitiesWith("finance.write").includes(credit.legalEntity.id)) fail("access.forbidden");
    if (v !== undefined) version(credit, { version: v });
    return credit;
  };
  const detail = (credit: C.FiscalCreditDetail) =>
    parse(C.FiscalCreditDetailSchema, {
      ...clone(credit),
      openMonth: companyOpenMonth(session, credit.legalEntity.cnpj.slice(0, 8)),
    });
  const post = (
    credit: C.FiscalCreditDetail,
    status: C.FiscalCreditStatus,
    entry: Pick<C.FiscalCreditDetail["entries"][number], "kind" | "amounts" | "reason" | "note" | "month">,
    balance: C.FiscalCreditAmounts,
  ) => {
    credit.entries.unshift({ id: id(), ...entry, recorded: stamp(session) });
    Object.assign(credit, { status, balance: status === "confirmed" ? balance : ZERO, version: credit.version + 1 });
    return detail(credit);
  };
  const within = (amounts: C.FiscalCreditAmounts, limit: C.FiscalCreditAmounts) => {
    for (const field of ["cbs", "ibs"] as const)
      if (cents(amounts[field]) > cents(limit[field])) fail("validation_failed", field);
  };
  const confirm = (
    credit: C.FiscalCreditDetail,
    amounts: C.FiscalCreditAmounts,
    note: string | null,
    asked: string | null,
  ) => {
    if (credit.noteCancelled || ["ineligible", "confirmed"].includes(credit.status)) fail("fiscal.credit_state");
    const highlighted = sum([credit.highlighted]);
    within(amounts, highlighted);
    const differs = amounts.cbs !== highlighted.cbs || amounts.ibs !== highlighted.ibs;
    if (!note && (differs || credit.status === "refused" || credit.status === "reversed"))
      fail("validation_failed", "note");
    const month = creditMonth(session, {
      cnpj: credit.legalEntity.cnpj,
      first: credit.referenceOn.slice(0, 7),
      month: asked,
      kind: "confirmation",
    });
    return post(credit, "confirmed", { kind: "confirmation", amounts, reason: null, note, month }, amounts);
  };
  const reverse = (
    credit: C.FiscalCreditDetail,
    amounts: C.FiscalCreditAmounts,
    reason: C.FiscalCreditReversalReason,
    note: string | null,
    asked: string | null,
  ) => {
    if (credit.status !== "confirmed") fail("fiscal.credit_state");
    within(amounts, credit.balance);
    const left = {
      cbs: C.centsToMoney(cents(credit.balance.cbs) - cents(amounts.cbs)),
      ibs: C.centsToMoney(cents(credit.balance.ibs) - cents(amounts.ibs)),
    };
    const empty = cents(left.cbs) + cents(left.ibs) === 0n;
    if (reason === "correction" && !empty) fail("validation_failed", "cbs");
    const status = !empty
      ? "confirmed"
      : reason === "correction"
        ? C.FISCAL_CREDIT_INITIAL_STATUS[credit.suggestion]
        : "reversed";
    const month = creditMonth(session, {
      cnpj: credit.legalEntity.cnpj,
      first: credit.entries.find((e) => e.kind === "confirmation")!.month!,
      month: asked,
      kind: reason === "correction" ? "correction" : "reversal",
    });
    return post(credit, status, { kind: "reversal", amounts, reason, note, month }, left);
  };
  const losses = (unitId?: string): C.FiscalCreditLossList => {
    const store = open();
    const unit = session.units.find((u) => u.id === unitId);
    return parse(C.FiscalCreditLossListSchema, {
      items: clone(store.losses.filter((l) => !unit || l.unitName === unit.name)),
      truncated: false,
    });
  };
  return {
    credits: async (query) => {
      const q = parse(C.FiscalCreditListQuerySchema, query);
      const rows = scoped(q)
        .filter((c) => !q.status || (q.status === "pending" ? waiting(c) : c.status === q.status))
        .sort((a, b) => b.referenceOn.localeCompare(a.referenceOn) || b.id.localeCompare(a.id));
      return parse(C.FiscalCreditPageSchema, page(rows, q));
    },
    creditSummary: async (query) => {
      const rows = scoped(parse(C.FiscalCreditSummaryQuerySchema, query));
      const suggested = rows.filter((c) => c.status === "suggested" && !c.noteCancelled);
      return parse(C.FiscalCreditSummarySchema, {
        confirmed: sum(rows.map((c) => c.balance)),
        suggested: { ...sum(suggested.map((c) => c.highlighted)), count: suggested.length },
        review: rows.filter((c) => c.status === "review" && !c.noteCancelled).length,
        cancelledToReverse: rows.filter(toReverse).length,
        losses: losses(query.unitId).items.length,
      });
    },
    credit: async (creditId) => detail(find(scoped({}), creditId)),
    confirmCredits: async (input) => {
      const { credits, month } = parse(C.FiscalCreditBatchRequestSchema, input);
      const rows = credits.map((c) => decidable(c.id, c.version));
      if (rows.some((c) => c.status !== "suggested" || c.noteCancelled)) fail("resource.version_conflict");
      const total = sum(rows.map((c) => c.highlighted));
      for (const credit of rows) confirm(credit, sum([credit.highlighted]), null, month);
      return parse(C.FiscalCreditBatchResultSchema, { ...total, count: rows.length });
    },
    confirmCredit: async (creditId, input) => {
      const { cbs, ibs, note, month, version: v } = parse(C.FiscalCreditConfirmRequestSchema, input);
      return confirm(decidable(creditId, v), { cbs, ibs }, note, month);
    },
    refuseCredit: async (creditId, input) => {
      const { note, version: v } = parse(C.FiscalCreditRefuseRequestSchema, input);
      const credit = decidable(creditId, v);
      if (!["suggested", "review"].includes(credit.status)) fail("fiscal.credit_state");
      return post(credit, "refused", { kind: "refusal", amounts: ZERO, reason: null, note, month: null }, ZERO);
    },
    reverseCredit: async (creditId, input) => {
      const { cbs, ibs, reason, note, month, version: v } = parse(C.FiscalCreditReverseRequestSchema, input);
      return reverse(decidable(creditId, v), { cbs, ibs }, reason, note, month);
    },
    creditLosses: async (query = {}) => losses(query.unitId),
    reviewCreditLoss: async (source, lossId, input) => {
      const review = parse(C.FiscalCreditLossReviewRequestSchema, input);
      const store = open();
      const loss = store.losses.find((l) => l.source === source && l.id === lossId);
      if (!loss) return fail("fiscal.credit_loss_changed");
      const rows = loss.proposal.credits.map((part) => ({ part, credit: decidable(part.creditId) }));
      if (review.outcome === "reversed") {
        const { cbs, ibs } = review.expected;
        if (cbs !== loss.proposal.cbs || ibs !== loss.proposal.ibs) fail("fiscal.credit_loss_changed");
        for (const { part, credit } of rows) reverse(credit, { cbs: part.cbs, ibs: part.ibs }, "lost", null, null);
      }
      store.losses = store.losses.filter((l) => l !== loss);
      return losses();
    },
  };
}
