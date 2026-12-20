import * as C from "@sl/contracts";
import type { FiscalAssessmentsData } from "@/features/fiscal/data";
import { day, fail, find, getCommerceStore, id, parse, stamp, type Title } from "@/mocks/commerce/store";
import { newTitle, settledCents, titleView } from "@/mocks/commerce/titles";
import { getCreditStore } from "./credits";

/*
 * Apuração mensal de CBS e IBS (ADR-0057 §2 e §3) na API fictícia, com as regras da API: o mês aberto é calculado, o fechado
 * fica gravado e gera as contas a pagar. Os débitos são uma massa fictícia; os créditos somam os confirmados na tela Créditos.
 */

interface MockFigures {
  readonly month: string;
  readonly legalEntityId: string;
  readonly cbs: { readonly debits: string; readonly credits: string };
  readonly ibs: { readonly debits: string; readonly credits: string };
}
type Amounts = Record<C.AssessmentTax, { debits: bigint; credits: bigint }>;
interface MockClosing {
  readonly view: Omit<C.AssessmentClosing, "canReopen">;
  readonly root: string;
  readonly figures: Record<C.AssessmentTax, C.AssessmentTaxFigures>;
  readonly entities: ReadonlyMap<string, Amounts>;
  readonly titles: { readonly tax: C.AssessmentTax; readonly id: string }[];
}
export interface AssessmentStore {
  figures: MockFigures[];
  adjustments: (C.AssessmentAdjustment & { root: string; month: string; revoked: boolean })[];
  official: (C.AssessmentOfficial & { root: string; month: string })[];
  closings: MockClosing[];
  /** Controle de teste: pendências a mais no mês aberto. */
  extraIssues: C.AssessmentIssue[];
  /** Controle de teste: as doses do mês na comparação com a vacina à parte. */
  doses: number;
}
const stores = new Map<string, AssessmentStore>();
export function resetAssessmentStore() {
  stores.clear();
}
export function getAssessmentStore(session: C.SessionContext): AssessmentStore {
  let store = stores.get(session.tenant.id);
  if (!store) {
    const current = day(session).slice(0, 7);
    const entities = [...new Set(session.units.map((u) => u.legalEntityId))];
    store = {
      figures: entities.flatMap((legalEntityId, i) =>
        [shift(current, -1), current].map((month) => ({
          month,
          legalEntityId,
          cbs: { debits: `${36 + i * 10}.00`, credits: "0.00" },
          ibs: { debits: `${4 + i}.00`, credits: "0.00" },
        })),
      ),
      adjustments: [],
      official: [],
      closings: [],
      extraIssues: [],
      doses: 10,
    };
    stores.set(session.tenant.id, store);
  }
  return store;
}

const cents = C.moneyToCents;
const money = C.centsToMoney;
const perTax = <T>(of: (tax: C.AssessmentTax) => T): Record<C.AssessmentTax, T> => ({ cbs: of("cbs"), ibs: of("ibs") });
const rootOf = (cnpj: string) => cnpj.slice(0, 8);
export function shift(month: string, by: number): string {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, mon - 1 + by, 1)).toISOString().slice(0, 7);
}
const START = C.FISCAL_ASSESSMENT_START;
/** "2027-01" vira "01/2027". */
const monthName = (month: string) => `${month.slice(5)}/${month.slice(0, 4)}`;
/** A data da estimativa enquanto não passou; depois dela, o vencimento do saldo. */
const dueOnAt = (f: { dueOn: string | null; estimateDueOn: string | null }, today: string) =>
  f.estimateDueOn && f.estimateDueOn >= today ? f.estimateDueOn : f.dueOn;
const later = (a: string, b: string) => (a > b ? a : b);
export const companyOpenMonth = (session: C.SessionContext, root: string): string => {
  const last = getAssessmentStore(session)
    .closings.filter((c) => c.root === root && !c.view.reopened)
    .map((c) => c.view.month)
    .sort()
    .at(-1);
  return last ? shift(last, 1) : START;
};
/** O último dia de semana do mês: a API também pula os feriados. */
const lastWorkday = (month: string): string => {
  const date = new Date(`${shift(month, 1)}-01T00:00:00Z`);
  do date.setUTCDate(date.getUTCDate() - 1);
  while ([0, 6].includes(date.getUTCDay()));
  return date.toISOString().slice(0, 10);
};
const dueOf = (tax: C.AssessmentTax, month: string) => {
  if (month < START) return { dueOn: null, estimateDueOn: null };
  const rule = C.assessmentDueRule(tax, month);
  const on = shift(month, rule.monthsAfter);
  return {
    dueOn: rule.day === "last" ? lastWorkday(on) : `${on}-15`,
    estimateDueOn: rule.estimate ? lastWorkday(shift(month, 1)) : null,
  };
};

export function createFiscalAssessmentsMock(session: C.SessionContext): FiscalAssessmentsData {
  const db = () => getAssessmentStore(session);
  const allow = (code: C.PermissionCode) => {
    if (!session.networkPermissions.includes(code)) fail("access.forbidden");
  };
  const entities = () => [
    ...new Map(
      session.units.map((u) => [
        u.legalEntityId,
        { id: u.legalEntityId, cnpj: u.legalEntityCnpj, name: u.legalEntityName },
      ]),
    ).values(),
  ];
  const companies = () =>
    [
      ...new Map(
        entities()
          .sort((a, b) => a.cnpj.localeCompare(b.cnpj))
          .reverse()
          .map((e) => [rootOf(e.cnpj), { root: rootOf(e.cnpj), name: e.name }]),
      ).values(),
    ].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  const ofCompany = (root: string) => entities().filter((e) => rootOf(e.cnpj) === root);
  const creditsOf = (legalEntityId: string, month: string, tax: C.AssessmentTax) =>
    getCreditStore(session)
      .credits.filter((c) => c.legalEntity.id === legalEntityId)
      .flatMap((c) => c.entries)
      .filter((e) => e.month === month && e.kind !== "refusal")
      .reduce((sum, e) => sum + (e.kind === "reversal" ? -1n : 1n) * cents(e.amounts[tax]), 0n);
  const amountsOf = (legalEntityId: string, month: string): Amounts => {
    const rows = db().figures.filter((f) => f.month === month && f.legalEntityId === legalEntityId);
    return perTax((tax) => ({
      debits: rows.reduce((sum, r) => sum + cents(r[tax].debits), 0n),
      credits: rows.reduce((sum, r) => sum + cents(r[tax].credits), 0n) + creditsOf(legalEntityId, month, tax),
    }));
  };
  const valid = (root: string) =>
    db()
      .closings.filter((c) => c.root === root && !c.view.reopened)
      .sort((a, b) => b.view.month.localeCompare(a.view.month));
  const adjustmentsOf = (root: string, month: string) =>
    db().adjustments.filter((a) => a.root === root && a.month === month && !a.revoked);
  function compute(root: string, month: string) {
    const rows = new Map(ofCompany(root).map((e) => [e.id, amountsOf(e.id, month)]));
    const from = month < START ? month : companyOpenMonth(session, root);
    let carried = perTax((tax) => (month < START ? 0n : cents(valid(root)[0]?.figures[tax].carriedOut ?? "0.00")));
    let figures!: Record<C.AssessmentTax, C.AssessmentTaxFigures>;
    for (let at = from; at <= month; at = shift(at, 1)) {
      figures = perTax((tax) => {
        const amounts = ofCompany(root).map((e) => amountsOf(e.id, at)[tax]);
        const parts = {
          carriedIn: carried[tax],
          debits: amounts.reduce((sum, a) => sum + a.debits, 0n),
          credits: amounts.reduce((sum, a) => sum + a.credits, 0n),
          adjustments: adjustmentsOf(root, at)
            .filter((a) => a.tax === tax)
            .reduce((sum, a) => sum + cents(a.amount), 0n),
        };
        const { payable, carriedOut } = C.assessTax(parts);
        return {
          carriedIn: money(parts.carriedIn),
          debits: money(parts.debits),
          credits: money(parts.credits),
          adjustments: money(parts.adjustments),
          payable: money(payable),
          carriedOut: money(carriedOut),
          ...dueOf(tax, at),
        };
      });
      carried = perTax((tax) => cents(figures[tax].carriedOut));
    }
    return { figures, rows };
  }
  const titleOf = (key: string): Title => find(getCommerceStore(session).titles, key);

  function read(q: C.FiscalAssessmentQuery): C.FiscalAssessment {
    allow("fiscal.assessment.read");
    const company = (q.company ? companies().find((c) => c.root === q.company) : companies()[0]) ?? null;
    if (!company) return fail("resource.not_found");
    const { root } = company;
    const now = day(session).slice(0, 7);
    const openMonth = companyOpenMonth(session, root);
    const month = q.month ?? (openMonth < now && now >= START ? openMonth : now);
    if (month > now) fail("validation_failed", "month", "Escolha o mês atual ou um anterior");
    const closing = valid(root).find((c) => c.view.month === month);
    const computed = closing ? { figures: closing.figures, rows: closing.entities } : compute(root, month);
    const test = month < START;
    const ended = month < now;
    const official =
      db()
        .official.filter((o) => o.root === root && o.month === month)
        .at(-1) ?? null;
    const issues: C.AssessmentIssue[] = [];
    const add = (key: C.AssessmentIssueKey, detail: Partial<C.AssessmentIssue> = {}) => {
      const { severity, label } = C.ASSESSMENT_ISSUES.find((i) => i.key === key)!;
      issues.push({ key, severity, label, count: null, amount: null, month: null, ...detail });
    };
    if (!closing && !test) issues.push(...db().extraIssues);
    if (!test && ended) {
      if (!official) add("official_missing");
      else {
        const difference = C.ASSESSMENT_TAXES.reduce((sum, tax) => {
          const value = cents(official[tax].balance) - cents(C.assessmentBalance(computed.figures[tax]));
          return sum + (value < 0n ? -value : value);
        }, 0n);
        if (difference > 0n) add("official_mismatch", { amount: money(difference) });
      }
    }
    const ofMonth = db().closings.filter((c) => c.root === root && c.view.month === month);
    const titles = ofMonth
      .flatMap((c) => c.titles)
      .map((t) => ({ tax: t.tax, title: titleView(getCommerceStore(session), session, titleOf(t.id)) }))
      .filter((t) => t.title.status !== "cancelled");
    const order = C.ASSESSMENT_ISSUES.map((i) => i.key);
    const last = valid(root)[0];
    return parse(C.FiscalAssessmentSchema, {
      companies: companies(),
      company,
      month,
      openMonth,
      state: test
        ? "test"
        : closing
          ? "closed"
          : !ended
            ? "running"
            : month > openMonth
              ? "later"
              : issues.some((i) => i.severity === "blocking")
                ? "blocked"
                : "ready",
      ...computed.figures,
      entities: ofCompany(root).map((e) => ({
        legalEntity: { ...e, branch: e.cnpj.slice(8, 12) === "0001" ? "matriz" : "filial" },
        ...perTax((tax) => {
          const a = computed.rows.get(e.id)?.[tax];
          return { debits: money(a?.debits ?? 0n), credits: money(a?.credits ?? 0n) };
        }),
      })),
      adjustments: adjustmentsOf(root, month),
      official,
      issues: issues.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)),
      titles: titles.map(({ tax, title: t }) => ({
        id: t.id,
        tax,
        status: t.status,
        amount: t.amount,
        dueOn: t.dueOn,
      })),
      closings: db()
        .closings.filter((c) => c.root === root)
        .sort((a, b) => b.view.month.localeCompare(a.view.month))
        .map((c) => ({ ...c.view, canReopen: c === last })),
    });
  }
  const titlesOf = (of: { company: string; month: string }) =>
    db()
      .closings.filter((c) => c.root === of.company && c.view.month === of.month)
      .flatMap((c) => c.titles);
  /** As contas do mês sem baixa saem, também as de um fechamento reaberto; a paga em parte impede. */
  const cancelUnpaid = (of: { company: string; month: string }, reason: string) => {
    const titles = titlesOf(of).map((t) => titleOf(t.id));
    if (titles.some((t) => t.status === "partially_settled")) fail("fiscal.assessment_title_partial");
    for (const title of titles.filter((t) => ["open", "approved"].includes(t.status))) {
      title.status = "cancelled";
      if (title.meta) title.meta.cancelled = { ...stamp(session), reason };
    }
  };
  /** Só o mês aberto, desde 2027. */
  const open = (root: string, month: string) => {
    if (month < START) fail("validation_failed", "month", "A apuração com recolhimento começa em janeiro de 2027");
    if (month < companyOpenMonth(session, root)) fail("fiscal.assessment_month_closed");
  };

  return {
    assessment: async (query) => read(parse(C.FiscalAssessmentQuerySchema, query)),
    closeAssessment: async (input) => {
      allow("fiscal.assessment.manage");
      const v = parse(C.AssessmentCloseRequestSchema, input);
      const before = read(v);
      if (before.state !== "ready") fail("fiscal.assessment_blocked");
      const keys = before.issues.map((i) => i.key).sort();
      if (
        JSON.stringify(keys) !== JSON.stringify([...v.acknowledged].sort()) ||
        C.ASSESSMENT_TAXES.some((tax) => cents(C.assessmentBalance(before[tax])) !== cents(v.expected[tax]))
      )
        fail("fiscal.assessment_changed");
      const head = session.units
        .filter((u) => rootOf(u.legalEntityCnpj) === v.company)
        .sort((a, b) => a.legalEntityCnpj.localeCompare(b.legalEntityCnpj))[0]!;
      const { figures, rows } = compute(v.company, v.month);
      cancelUnpaid(v, `Apuração de ${monthName(v.month)} fechada de novo`);
      const paid = (tax: C.AssessmentTax) =>
        titlesOf(v)
          .filter((t) => t.tax === tax)
          .reduce((sum, t) => sum + settledCents(getCommerceStore(session), titleOf(t.id)), 0n);
      const titles = C.ASSESSMENT_TAXES.flatMap((tax) => {
        const amount = cents(figures[tax].payable) - paid(tax);
        if (amount <= 0n) return [];
        const title = newTitle(getCommerceStore(session), session, {
          unitId: head.id,
          direction: "payable",
          origin: "tax_assessment",
          counterparty: { kind: "other", id: null, name: C.ASSESSMENT_TAX_PAYEES[tax] },
          description: `${C.ASSESSMENT_TAX_LABELS[tax]} de ${monthName(v.month)}`,
          competence: v.month,
          dueOn: dueOnAt(figures[tax], day(session)),
          amount: money(amount),
        });
        return [{ tax, id: title.id }];
      });
      db().closings.push({
        root: v.company,
        figures,
        entities: rows,
        titles,
        view: {
          id: id(),
          month: v.month,
          closed: stamp(session),
          note: v.note,
          ...perTax((tax) => ({ payable: figures[tax].payable, carriedOut: figures[tax].carriedOut })),
          warnings: before.issues.map((i) => i.key),
          reopened: null,
        },
      });
      return read(v);
    },
    reopenAssessment: async (key, input) => {
      allow("fiscal.assessment.manage");
      const { reason } = parse(C.AssessmentReopenRequestSchema, input);
      const closing = db().closings.find((c) => c.view.id === key);
      if (!closing) return fail("resource.not_found");
      if (valid(closing.root)[0] !== closing) fail("fiscal.assessment_not_last");
      const of = { company: closing.root, month: closing.view.month };
      cancelUnpaid(of, `Apuração de ${monthName(of.month)} reaberta: ${reason}`);
      closing.view.reopened = { ...stamp(session), reason };
      return read(of);
    },
    adjustAssessment: async (input) => {
      allow("fiscal.assessment.manage");
      const v = parse(C.AssessmentAdjustmentCreateRequestSchema, input);
      open(v.company, v.month);
      db().adjustments.push({
        id: id(),
        root: v.company,
        month: v.month,
        tax: v.tax,
        amount: money(cents(v.amount)),
        reason: v.reason,
        recorded: stamp(session),
        revoked: false,
      });
      return read(v);
    },
    revokeAssessmentAdjustment: async (key, input) => {
      allow("fiscal.assessment.manage");
      parse(C.AssessmentAdjustmentRevokeRequestSchema, input);
      const row = db().adjustments.find((a) => a.id === key && !a.revoked);
      if (!row) return fail("resource.not_found");
      open(row.root, row.month);
      row.revoked = true;
      return read({ company: row.root, month: row.month });
    },
    informOfficialAssessment: async (input) => {
      allow("fiscal.assessment.manage");
      const v = parse(C.AssessmentOfficialUpdateRequestSchema, input);
      if (v.month < START) fail("validation_failed", "month");
      const of = (tax: C.AssessmentTax) => ({
        debits: money(cents(v[tax].debits)),
        credits: money(cents(v[tax].credits)),
        balance: money(cents(v[tax].balance)),
      });
      db().official.push({ root: v.company, month: v.month, ...perTax(of), informed: stamp(session) });
      return read(v);
    },
    assessmentSplit: async (query) => {
      allow("fiscal.assessment.read");
      const q = parse(C.AssessmentSplitQuerySchema, query);
      // Preço fictício de R$ 100,00 por dose, com as alíquotas de vacinação de 2026: 0,36% e 0,04%.
      const doses = db().doses;
      const side = (base: bigint) => ({
        base: money(base),
        cbs: money((base * 36n) / 10_000n),
        ibs: money((base * 4n) / 10_000n),
      });
      const fee = cents(q.applicationFee) > 10_000n ? 10_000n : cents(q.applicationFee);
      return parse(C.AssessmentSplitSchema, {
        month: q.month,
        applicationFee: money(cents(q.applicationFee)),
        doses,
        together: side(BigInt(doses) * 10_000n),
        separate: side(BigInt(doses) * fee),
        withoutRule: "0.00",
      });
    },
  };
}

/**
 * O mês em que o crédito ou o estorno entra (ADR-0057 §2.3): o da nota ou o do crédito estornado em diante, nunca um mês já
 * fechado, e o de 2026 (ano de teste) fica em 2026.
 */
export function creditMonth(
  session: C.SessionContext,
  input: {
    readonly cnpj: string;
    readonly first: string;
    readonly month: string | null;
    readonly kind: "confirmation" | "correction" | "reversal";
  },
): string {
  const open = companyOpenMonth(session, rootOf(input.cnpj));
  const now = day(session).slice(0, 7);
  if (input.month && input.month > now) fail("validation_failed", "month", "Escolha o mês atual ou um anterior");
  const month =
    input.month ??
    (input.first < START
      ? input.first
      : later(later(input.first, open), input.kind === "reversal" ? now : input.first));
  if (month >= START && month < open) fail("fiscal.assessment_month_closed");
  if (month < input.first || input.first < START !== month < START)
    fail(
      "validation_failed",
      "month",
      "Use o mês da nota ou um depois. O crédito de 2026, ano de teste, fica em 2026.",
    );
  return month;
}
