import * as C from "@sl/contracts";
import type { AccountingData } from "@/features/accounting/data";
import { type AssetStore, createAssetMock, seedAssets } from "./assets";
import { clone, commerceId, day, fail, find, id, now, page, parse, stamp, version } from "@/mocks/commerce/store";

/*
 * Contábil (ADR-0056) na API fictícia, com as regras da API: o mês aberto é calculado dos fatos, o fechado é gravado, e tudo
 * é da rede. Os fatos são uma massa fictícia própria, de dois meses: o anterior (a fechar) e o corrente. O mapa de estados do
 * teste (`getAccountingStore`) permite mudar a massa.
 */

// [código, nome, seção, chave, dedutível, automática]; sem chave: grupo.
type Seed = [string, string, C.AccountingSection, string | null, boolean?, boolean?];
const CHART: Seed[] = [
  ["1", "Ativo", "asset", null],
  ["1.1", "Ativo circulante", "asset", null],
  ["1.1.01", "Caixa", "asset", "cash", true, true],
  ["1.1.02", "Bancos conta movimento", "asset", "bank", true, true],
  ["1.1.09", "Estoque de vacinas", "asset", "stock_vaccines", true, true],
  ["1.2", "Ativo não circulante", "asset", null],
  ["1.2.01", "Imobilizado", "asset", "fixed_assets", true, true],
  ["2", "Passivo e patrimônio líquido", "liability", null],
  ["2.1", "Passivo circulante", "liability", null],
  ["2.1.01", "Fornecedores", "liability", "suppliers", true, true],
  ["2.1.02", "Adiantamento de clientes", "liability", "customer_advances", true, true],
  ["2.3", "Patrimônio líquido", "equity", null],
  ["2.3.02", "Saldos de implantação", "equity", "opening_equity", true, true],
  ["3", "Receitas", "revenue", null],
  ["3.1", "Receita bruta", "revenue", null],
  ["3.1.01", "Vacinação particular", "revenue", "revenue_private", true, true],
  ["3.1.02", "Pacotes de vacinação", "revenue", "revenue_packages", true, true],
  ["3.2", "Deduções da receita", "deduction", null],
  ["3.2.01", "ISS sobre serviços", "deduction", "tax_iss"],
  ["4", "Custos", "cost", null],
  ["4.1", "Custo dos serviços prestados", "cost", null],
  ["4.1.01", "Vacinas aplicadas", "cost", "cost_vaccines", true, true],
  ["4.3", "Perdas de estoque", "cost", null],
  ["4.3.01", "Perdas comprovadas por laudo", "cost", "loss_deductible", true, true],
  ["4.3.02", "Perdas sem laudo", "cost", "loss_nondeductible", false, true],
  ["5", "Despesas", "expense", null],
  ["5.2", "Ocupação", "expense", null],
  ["5.2.01", "Aluguel, condomínio e IPTU", "expense", "rent"],
  ["5.2.02", "Energia elétrica", "expense", "utilities_power"],
  ["5.3", "Administrativas", "expense", null],
  ["5.3.03", "Sistemas e assinaturas", "expense", "software"],
  ["5.3.99", "Despesas a classificar", "expense", "expense_unclassified", false, true],
  ["5.4", "Comerciais", "expense", null],
  ["5.4.02", "Taxas de cartão", "expense", "card_fees", true, true],
  ["5.4.03", "Brindes e doações", "expense", "gifts", false],
];
type Account = C.AccountingAccount & { key: string | null };
/** `rule`: a chave da conta, `category:<id>` ou `finance:<id>`, traduzida pelos vínculos na hora. */
export interface MockEntry {
  id: string;
  on: string;
  factOn: string | null;
  kind: C.AccountingEntryKind;
  legalEntityId: string;
  unitId: string;
  description: string;
  document: string | null;
  /** O título da despesa, para a cobrança do documento. */
  titleId: string | null;
  lines: { rule: string; cents: bigint }[];
}
type Category = { id: string; name: string; parentName: string | null; direction: "income" | "expense" };
type FinanceAccount = { id: string; name: string; kind: "bank" | "safe"; legalEntityId: string };
export interface AccountingStore {
  startMonth: string;
  accounts: Account[];
  centers: C.AccountingCostCenter[];
  categories: Category[];
  financeAccounts: FinanceAccount[];
  mappings: Record<string, { accountId: string; costCenterId: string | null }>;
  entries: MockEntry[];
  /** O que foi gravado em cada fechamento valendo: as linhas já com a conta e o número. */
  closed: Record<string, { entries: Posted[]; closingId: string }>;
  closings: Omit<C.AccountingClosing, "canReopen">[];
  waivers: (C.AccountingDocumentWaiver & { revoked: boolean })[];
  losses: (Omit<C.AccountingLoss, "situation"> & { legalEntityId: string })[];
  /** (ADR-0058) O imobilizado, com as compras que o Contas a pagar já lançou. */
  fixed: AssetStore;
  /** Controle de teste: avisos a mais no fechamento. */
  extraIssues: C.AccountingClosingIssue[];
}
interface Posted extends Omit<MockEntry, "lines"> {
  number: number | null;
  lines: { account: Account; centerId: string; cents: bigint }[];
}

const stores = new Map<string, AccountingStore>();
export function resetAccountingStore() {
  stores.clear();
}
export const accountingMonthOf = (s: C.SessionContext) => day(s).slice(0, 7);
export const previousAccountingMonth = (month: string) => {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  return mon === 1 ? `${year - 1}-12` : `${year}-${String(mon - 1).padStart(2, "0")}`;
};

function seed(s: C.SessionContext): AccountingStore {
  const current = accountingMonthOf(s);
  const start = previousAccountingMonth(current);
  const [first, , third] = s.units;
  const second = third ?? first!;
  const byCode = new Map<string, string>();
  const accounts: Account[] = CHART.map(([code, name, section, key, deductible = true, automatic = false], i) => {
    const accountId = commerceId(7100 + i);
    byCode.set(code, accountId);
    return {
      id: accountId,
      code,
      name,
      section,
      key,
      parentId: byCode.get(code.slice(0, Math.max(0, code.lastIndexOf(".")))) ?? null,
      postable: key !== null,
      deductible,
      automatic,
      unclassified: key === "expense_unclassified",
      acceptsAccounts: key === null && code.includes(".") && code !== "1.2",
      status: "active",
      version: 1,
    };
  });
  const category = (n: number, name: string, direction: "income" | "expense" = "expense"): Category => ({
    id: commerceId(7200 + n),
    name,
    parentName: null,
    direction,
  });
  const categories = [category(1, "Aluguel"), category(2, "Energia elétrica"), category(3, "Café da equipe")];
  const [rent, power, coffee] = categories as [Category, Category, Category];
  const bank = {
    id: commerceId(7301),
    name: "Banco Exemplo",
    kind: "bank" as const,
    legalEntityId: first!.legalEntityId,
  };
  let n = 0;
  const entry = (
    on: string,
    kind: C.AccountingEntryKind,
    description: string,
    document: string | null,
    unit: C.SessionContext["units"][number],
    lines: [string, number][],
  ): MockEntry => ({
    id: commerceId(7400 + (n += 1)),
    on,
    factOn: null,
    kind,
    legalEntityId: unit.legalEntityId,
    unitId: unit.id,
    description,
    document,
    titleId: kind === "title" ? commerceId(7500 + n) : null,
    lines: lines.map(([rule, reais]) => ({ rule, cents: BigInt(Math.round(reais * 100)) })),
  });
  const bankRule = `finance:${bank.id}`;
  const days = (month: string, unit = first!) => [
    entry(`${month}-01`, "sale_payment", "Venda nº 101: recebimento em PIX", null, unit, [
      [bankRule, 900],
      ["customer_advances", -900],
    ]),
    entry(`${month}-01`, "sale_revenue", "Venda nº 101: Vacina Exemplo aplicada", "NFS-e 501", unit, [
      ["customer_advances", 600],
      ["revenue_private", -600],
    ]),
    entry(`${month}-01`, "stock_movement", "Vacina Exemplo, lote EX-01: 2 doses aplicadas", null, unit, [
      ["cost_vaccines", 240],
      ["stock_vaccines", -240],
    ]),
    entry(`${month}-01`, "title", "Aluguel da unidade", "REC-77", unit, [
      [`category:${rent.id}`, 150],
      ["suppliers", -150],
    ]),
  ];
  const entries = [
    ...days(start),
    entry(`${start}-02`, "title", "Conta de luz", null, first!, [
      [`category:${power.id}`, 80],
      ["suppliers", -80],
    ]),
    entry(`${start}-02`, "title", "Café e água da equipe", "NF 12", first!, [
      [`category:${coffee.id}`, 30],
      ["suppliers", -30],
    ]),
    entry(`${start}-03`, "stock_movement", "Vacina Exemplo, lote EX-02: 1 dose perdida", null, first!, [
      ["loss_nondeductible", 120],
      ["stock_vaccines", -120],
    ]),
    entry(`${start}-03`, "sale_revenue", "Venda nº 102: Vacina Exemplo aplicada", "NFS-e 502", second, [
      ["customer_advances", 300],
      ["revenue_packages", -300],
    ]),
    ...days(current),
  ];
  const attachment = (disposalId: string, document: C.StockAttachmentDocument): C.StockAttachment => ({
    id: id(),
    ownerType: "disposal",
    ownerId: disposalId,
    fileName: document === "sanitary_report" ? "Laudo fictício.pdf" : "Prova fictícia.pdf",
    contentType: "application/pdf",
    sizeBytes: 2048,
    document,
    created: stamp(s),
  });
  const loss = (
    key: number,
    lotNumber: string,
    documents: C.StockAttachmentDocument[] | null,
    reason: C.StockLossReason = "expired",
  ): AccountingStore["losses"][number] => {
    const disposalId = commerceId(7700 + key);
    return {
      movementId: commerceId(7600 + key),
      legalEntityId: first!.legalEntityId,
      occurredOn: `${start}-0${4 - key}`,
      unit: { id: first!.id, name: first!.name },
      vaccineName: "Vacina Exemplo",
      lotNumber,
      doses: 1,
      amount: "120.00",
      reason,
      disposal: documents && {
        id: disposalId,
        disposedOn: `${start}-05`,
        destination: "health_authority",
        companyName: "Coleta Fictícia",
        manifestNumber: "MTR-1",
        doses: 1,
        attachments: documents.map((d) => attachment(disposalId, d)),
        review: null,
      },
    };
  };
  return {
    startMonth: start,
    accounts,
    centers: [{ id: commerceId(7801), name: "Administrativo", unitId: null, status: "active", version: 1 }],
    categories,
    financeAccounts: [bank],
    mappings: { [rent.id]: { accountId: accounts.find((a) => a.key === "rent")!.id, costCenterId: null } },
    entries,
    closed: {},
    closings: [],
    waivers: [],
    losses: [
      loss(1, "EX-02", ["sanitary_report", "destruction_proof"]),
      loss(2, "EX-03", ["sanitary_report"]),
      loss(3, "EX-04", null),
    ],
    fixed: seedAssets(s, start),
    extraIssues: [],
  };
}
export function getAccountingStore(session: C.SessionContext): AccountingStore {
  let store = stores.get(session.tenant.id);
  if (!store) {
    store = seed(session);
    stores.set(session.tenant.id, store);
  }
  return store;
}

const situationOf = (loss: AccountingStore["losses"][number]): C.AccountingLossSituation => {
  if (!loss.disposal) return "no_disposal";
  const { review, attachments } = loss.disposal;
  if (review) return review.decision === "deductible" ? "deductible" : "kept_nondeductible";
  const types = new Set(attachments.map((a) => a.document));
  return types.has("sanitary_report") && types.has("destruction_proof") ? "to_review" : "missing_documents";
};
const PENDING: C.AccountingLossSituation[] = ["no_disposal", "missing_documents", "to_review"];
const money = C.centsToMoney;
const total = (values: readonly bigint[]) => values.reduce((a, b) => a + b, 0n);

export function createAccountingMock(session: C.SessionContext): AccountingData {
  const db = () => getAccountingStore(session);
  const allow = (code: C.PermissionCode) => {
    if (!session.networkPermissions.includes(code)) fail("access.forbidden");
  };
  const ref = (a: Account): C.AccountingAccountRef => ({ id: a.id, code: a.code, name: a.name });
  const view = (a: Account): C.AccountingAccount => C.AccountingAccountSchema.parse(a);
  const byKey = (key: string) => db().accounts.find((a) => a.key === key)!;
  const entities = (): C.AccountingLegalEntity[] => {
    const seen = new Map(session.units.map((u) => [u.legalEntityId, u]));
    return [...seen.values()].map((u) => ({
      id: u.legalEntityId,
      cnpj: u.legalEntityCnpj,
      name: u.legalEntityName,
      branch: u.legalEntityCnpj.slice(8, 12) === "0001" ? "matriz" : "filial",
    }));
  };
  const scope = (q: { legalEntityId?: string; company?: string }) => {
    const found = entities().filter((e) =>
      q.legalEntityId ? e.id === q.legalEntityId : e.cnpj.slice(0, 8) === q.company,
    );
    return found.length ? found : fail("resource.not_found");
  };
  const lastClosing = () => db().closings.find((c) => !c.reopened);
  const openMonth = () => {
    const last = lastClosing();
    return last ? C.nextAccountingMonth(last.month) : db().startMonth;
  };
  const centers = (): C.AccountingCostCenter[] => [
    ...session.units.map((u) => ({ id: u.id, name: u.name, unitId: u.id, status: "active" as const, version: 1 })),
    ...db().centers,
  ];
  const effective = (rule: string): { account: Account; centerId: string | null } => {
    const [kind, key] = rule.split(":") as [string, string | undefined];
    if (!key) return { account: byKey(kind), centerId: null };
    const mapped = db().mappings[key];
    if (mapped) return { account: find(db().accounts, mapped.accountId), centerId: mapped.costCenterId };
    return { account: byKey(kind === "category" ? "expense_unclassified" : "bank"), centerId: null };
  };
  const posted = (): Posted[] => {
    const open = openMonth();
    const stored = Object.values(db().closed).flatMap((c) => c.entries);
    const live = db()
      .entries.filter((e) => e.on.slice(0, 7) >= open)
      .map((e) => ({
        ...e,
        number: null,
        lines: e.lines.map((l) => {
          const { account, centerId } = effective(l.rule);
          return { account, centerId: centerId ?? e.unitId, cents: l.cents };
        }),
      }));
    return [...stored, ...live];
  };
  const context = (): C.AccountingContext => {
    const companies = new Map<string, C.AccountingContext["companies"][number]>();
    for (const e of entities()) {
      const root = e.cnpj.slice(0, 8);
      const company = companies.get(root) ?? { root, name: e.name, legalEntities: [] };
      company.legalEntities.push(e);
      companies.set(root, company);
    }
    return parse(C.AccountingContextSchema, {
      startMonth: db().startMonth,
      startLocked: !!lastClosing(),
      firstOpenMonth: openMonth(),
      lastClosedMonth: lastClosing()?.month ?? null,
      currentMonth: accountingMonthOf(session),
      companies: [...companies.values()],
      costCenters: centers(),
    });
  };

  const missingDocument = () =>
    posted().filter(
      (e) => e.number === null && e.on.slice(0, 7) === openMonth() && e.kind === "title" && e.titleId && !e.document,
    );
  const issues = (): C.AccountingClosingIssue[] => {
    const month = openMonth();
    const entries = posted().filter((e) => e.number === null && e.on.slice(0, 7) === month);
    const issue = (
      key: C.AccountingClosingIssueKey,
      items: C.AccountingClosingIssue["items"],
    ): C.AccountingClosingIssue[] => {
      if (!items.length) return [];
      const { severity, label } = C.ACCOUNTING_CLOSING_ISSUES.find((i) => i.key === key)!;
      const amount = C.sumAccountingMoney(items.map((i) => i.amount ?? "0.00"));
      return [{ key, severity, label, count: items.length, amount, items: items.slice(0, C.ACCOUNTING_CLOSING_ITEMS) }];
    };
    const unclassified = db().categories.flatMap((c) => {
      const rows = db().entries.filter(
        (e) => e.on.slice(0, 7) === month && e.lines.some((l) => l.rule === `category:${c.id}`),
      );
      if (!rows.length || !effective(`category:${c.id}`).account.unclassified) return [];
      const sum = total(rows.flatMap((e) => e.lines.filter((l) => l.rule === `category:${c.id}`).map((l) => l.cents)));
      const owner = entities().find((e) => e.id === rows[0]!.legalEntityId)!;
      return [
        { target: "account" as const, id: c.id, label: `${c.name} · ${owner.name}`, on: null, amount: money(sum) },
      ];
    });
    const waived = new Set(
      db()
        .waivers.filter((w) => !w.revoked)
        .map((w) => w.titleId),
    );
    return [
      ...issue("unclassified", unclassified),
      ...issue(
        "missing_documents",
        missingDocument()
          .filter((e) => !waived.has(e.titleId!))
          .map((e) => ({
            target: "title" as const,
            id: e.titleId,
            label: e.description,
            on: e.on,
            amount: money(total(e.lines.filter((l) => l.cents > 0n).map((l) => l.cents))),
          })),
      ),
      ...issue(
        "losses_without_report",
        entries
          .filter((e) => e.lines.some((l) => l.account.key === "loss_nondeductible"))
          .map((e) => ({
            target: "disposal" as const,
            id: db().losses[0]?.disposal?.id ?? null,
            label: e.description,
            on: e.on,
            amount: money(e.lines[0]!.cents),
          })),
      ),
      ...db().extraIssues,
    ];
  };
  const overview = (): C.AccountingClosingOverview => {
    const found = issues();
    const month = openMonth();
    const last = lastClosing();
    return parse(C.AccountingClosingOverviewSchema, {
      month,
      state:
        month >= accountingMonthOf(session)
          ? "running"
          : found.some((i) => i.severity === "blocking")
            ? "blocked"
            : "ready",
      issues: found,
      waivers: db().waivers.filter((w) => !w.revoked && missingDocument().some((e) => e.titleId === w.titleId)),
      closings: db().closings.map((c) => ({ ...c, canReopen: c.id === last?.id })),
    });
  };
  const assertAccount = (key: string, path: string) => {
    const account = db().accounts.find((a) => a.id === key);
    if (!account?.postable || account.status !== "active")
      fail("validation_failed", path, "Escolha uma conta ativa que recebe lançamento.");
    return account!;
  };
  const mappings = (): C.AccountingMappings => {
    const chosen = (key: string, rule: string) => {
      const row = db().mappings[key];
      return {
        account: row ? ref(find(db().accounts, row.accountId)) : null,
        effective: ref(effective(rule).account),
        costCenter: row?.costCenterId ? (({ id, name }) => ({ id, name }))(find(centers(), row.costCenterId)) : null,
      };
    };
    return parse(C.AccountingMappingsSchema, {
      categories: db().categories.map((c) => {
        const key = C.suggestAccountingKey(c.name);
        const suggestion = key ? db().accounts.find((a) => a.key === key) : undefined;
        return {
          ...c,
          status: "active",
          ...chosen(c.id, `category:${c.id}`),
          unclassified: effective(`category:${c.id}`).account.unclassified,
          suggestion: suggestion && !db().mappings[c.id] ? ref(suggestion) : null,
        };
      }),
      financeAccounts: db().financeAccounts.map((f) => {
        const { account, effective } = chosen(f.id, `finance:${f.id}`);
        return {
          id: f.id,
          name: f.name,
          kind: f.kind,
          legalEntityName: entities().find((e) => e.id === f.legalEntityId)!.name,
          status: "active",
          account,
          effective,
        };
      }),
    });
  };

  return {
    ...createAssetMock(session, { db: () => db().fixed, allow, scope }),
    async context() {
      allow("accounting.read");
      return context();
    },
    async updateSettings(input) {
      allow("accounting.manage");
      const v = parse(C.AccountingSettingsUpdateRequestSchema, input);
      if (lastClosing()) fail("accounting.month_closed");
      if (v.startMonth === db().startMonth) fail("validation_failed", "startMonth", "Nenhuma alteração para salvar.");
      db().startMonth = v.startMonth;
      return context();
    },
    async accounts() {
      allow("accounting.read");
      return { items: [...db().accounts].sort((a, b) => C.compareAccountingCodes(a.code, b.code)).map(view) };
    },
    async createAccount(input) {
      allow("accounting.manage");
      const v = parse(C.AccountingAccountCreateRequestSchema, input);
      const parent = db().accounts.find((a) => a.id === v.parentId);
      if (!parent || parent.postable || !parent.parentId)
        fail("validation_failed", "parentId", "Escolha um grupo do segundo nível do plano");
      if (!parent!.acceptsAccounts)
        fail(
          "validation_failed",
          "parentId",
          "Este grupo usa só a conta Imobilizado, que acompanha o cadastro dos bens. Ligue a categoria a ela",
        );
      if (db().accounts.some((a) => a.code === v.code)) fail("accounting.code_taken");
      const account: Account = {
        ...v,
        id: id(),
        key: null,
        section: parent!.section,
        postable: true,
        automatic: false,
        unclassified: false,
        acceptsAccounts: false,
        status: "active",
        version: 1,
      };
      db().accounts.push(account);
      return view(account);
    },
    async updateAccount(key, input) {
      allow("accounting.manage");
      const v = parse(C.AccountingAccountUpdateRequestSchema, input);
      const account = find(db().accounts, key);
      version(account, v);
      const used = Object.values(db().mappings).some((m) => m.accountId === key);
      if (v.status === "inactive" && (account.automatic || !account.postable || used))
        fail("accounting.account_in_use");
      if (v.code && db().accounts.some((a) => a.id !== key && a.code === v.code)) fail("accounting.code_taken");
      Object.assign(account, JSON.parse(JSON.stringify(v)), { version: account.version + 1 });
      return view(account);
    },
    async costCenters() {
      allow("accounting.read");
      return clone({ items: centers() });
    },
    async createCostCenter(input) {
      allow("accounting.manage");
      const v = parse(C.AccountingCostCenterCreateRequestSchema, input);
      if (centers().some((c) => c.name.toLowerCase() === v.name.toLowerCase())) fail("accounting.name_taken");
      const center: C.AccountingCostCenter = { id: id(), name: v.name, unitId: null, status: "active", version: 1 };
      db().centers.push(center);
      return clone(center);
    },
    async updateCostCenter(key, input) {
      allow("accounting.manage");
      const v = parse(C.AccountingCostCenterUpdateRequestSchema, input);
      if (session.units.some((u) => u.id === key)) fail("accounting.cost_center_in_use");
      const center = find(db().centers, key);
      version(center, v);
      if (v.status === "inactive" && Object.values(db().mappings).some((m) => m.costCenterId === key))
        fail("accounting.cost_center_in_use");
      if (v.name && centers().some((c) => c.id !== key && c.name.toLowerCase() === v.name!.toLowerCase()))
        fail("accounting.name_taken");
      Object.assign(center, JSON.parse(JSON.stringify(v)), { version: center.version + 1 });
      return clone(center);
    },
    async mappings() {
      allow("accounting.read");
      return mappings();
    },
    async updateMappings(input) {
      allow("accounting.manage");
      const v = parse(C.AccountingMappingsUpdateRequestSchema, input);
      v.items.forEach((item, i) => {
        const rows: { id: string }[] = item.target === "category" ? db().categories : db().financeAccounts;
        if (!rows.some((r) => r.id === item.id)) fail("validation_failed", `items.${i}.id`);
        if (!item.accountId) return;
        const account = assertAccount(item.accountId, `items.${i}.accountId`);
        const control = account.automatic && (account.section === "asset" || account.section === "liability");
        if (
          item.target === "category" &&
          (account.unclassified || (control && !C.ACCOUNTING_CATEGORY_CONTROL_KEYS.includes(account.key ?? "")))
        )
          fail(
            "validation_failed",
            `items.${i}.accountId`,
            "Escolha uma conta ativa que não seja de controle do sistema",
          );
      });
      for (const item of v.items) {
        if (item.accountId) db().mappings[item.id] = { accountId: item.accountId, costCenterId: item.costCenterId };
        else delete db().mappings[item.id];
      }
      return mappings();
    },
    async statement(query) {
      allow("accounting.read");
      const q = parse(C.AccountingStatementQuerySchema, query);
      const ids = scope(q).map((e) => e.id);
      const months = C.accountingMonths(q.from, q.to);
      const rows = posted()
        .filter((e) => ids.includes(e.legalEntityId))
        .flatMap((e) =>
          e.lines
            .filter((l) => !q.costCenterId || l.centerId === q.costCenterId)
            .map((l) => ({
              account: { ...ref(l.account), section: l.account.section, deductible: l.account.deductible },
              month: e.on.slice(0, 7),
              balance: l.cents,
            })),
        );
      return parse(
        C.AccountingStatementSchema,
        C.buildAccountingStatement(rows, months, months.at(-1)! >= openMonth()),
      );
    },
    async entries(query) {
      allow("accounting.read");
      const q = parse(C.AccountingEntryQuerySchema, query);
      const owners = new Map(scope(q).map((e) => [e.id, e]));
      const text = q.search?.toLowerCase();
      const names = new Map(centers().map((c) => [c.id, c.name]));
      const rows = posted()
        .filter(
          (e) =>
            owners.has(e.legalEntityId) &&
            e.on.slice(0, 7) === q.month &&
            (!q.kind || e.kind === q.kind) &&
            (!q.accountId || e.lines.some((l) => l.account.id === q.accountId)) &&
            (!q.costCenterId || e.lines.some((l) => l.centerId === q.costCenterId)) &&
            (!text || `${e.description} ${e.document ?? ""}`.toLowerCase().includes(text)),
        )
        .sort((a, b) => a.on.localeCompare(b.on) || a.id.localeCompare(b.id));
      const found = page(rows, q);
      return parse(C.AccountingEntryPageSchema, {
        nextCursor: found.nextCursor,
        items: found.items.map((e) => ({
          key: e.id,
          number: e.number,
          kind: e.kind,
          postedOn: e.on,
          factOn: e.factOn,
          legalEntity: owners.get(e.legalEntityId)!,
          description: e.description,
          document: e.document,
          total: money(total(e.lines.filter((l) => l.cents > 0n).map((l) => l.cents))),
          lines: e.lines.map((l) => ({
            account: ref(l.account),
            costCenter: { id: l.centerId, name: names.get(l.centerId)! },
            debit: l.cents > 0n ? money(l.cents) : null,
            credit: l.cents < 0n ? money(-l.cents) : null,
          })),
        })),
      });
    },
    async trialBalance(query) {
      allow("accounting.read");
      const q = parse(C.AccountingTrialBalanceQuerySchema, query);
      const ids = scope(q).map((e) => e.id);
      const lines = posted()
        .filter((e) => ids.includes(e.legalEntityId))
        .flatMap((e) => e.lines.map((l) => ({ ...l, month: e.on.slice(0, 7) })));
      const under = (a: Account, code: string) => code === a.code || code.startsWith(`${a.code}.`);
      const sums = (a: Account) => {
        const mine = lines.filter((l) => under(a, l.account.code));
        const of = (rows: typeof mine, sign: 1 | -1) =>
          total(rows.filter((l) => (sign === 1 ? l.cents > 0n : l.cents < 0n)).map((l) => l.cents));
        const before = total(mine.filter((l) => l.month < q.month).map((l) => l.cents));
        const inMonth = mine.filter((l) => l.month === q.month);
        return { before, debit: of(inMonth, 1), credit: -of(inMonth, -1), any: mine.length > 0 };
      };
      const month = lines.filter((l) => l.month === q.month);
      return parse(C.AccountingTrialBalanceSchema, {
        month: q.month,
        provisional: q.month >= openMonth(),
        rows: [...db().accounts]
          .sort((a, b) => C.compareAccountingCodes(a.code, b.code))
          .flatMap((a) => {
            const { before, debit, credit, any } = sums(a);
            if (!any) return [];
            return [
              {
                ...ref(a),
                section: a.section,
                postable: a.postable,
                level: a.code.split(".").length,
                opening: money(before),
                debit: money(debit),
                credit: money(credit),
                closing: money(before + debit - credit),
              },
            ];
          }),
        totals: {
          debit: money(total(month.filter((l) => l.cents > 0n).map((l) => l.cents))),
          credit: money(-total(month.filter((l) => l.cents < 0n).map((l) => l.cents))),
        },
      });
    },
    async downloadJournal(query) {
      allow("fiscal.export");
      const q = parse(C.AccountingJournalExportQuerySchema, query);
      const [first] = scope(q);
      return {
        fileName: C.accountingExportFileName(q.company ?? first!.cnpj, q.month, q.format, q.month >= openMonth()),
        blob: new Blob([C.ACCOUNTING_EXPORT_COLUMNS.join(";")], { type: "text/csv" }),
      };
    },
    async closings() {
      allow("accounting.read");
      return overview();
    },
    async close(input) {
      allow("accounting.close");
      const v = parse(C.AccountingClosingCreateRequestSchema, input);
      const before = overview();
      if (v.month !== before.month || before.state !== "ready") fail("accounting.closing_blocked");
      const keys = before.issues.map((i) => i.key).sort();
      if (keys.join() !== [...v.acknowledged].sort().join()) fail("accounting.closing_changed");
      const closingId = id();
      const numbers = new Map<string, number>();
      const last = (legalEntityId: string) =>
        Object.values(db().closed)
          .flatMap((c) => c.entries)
          .filter((e) => e.legalEntityId === legalEntityId).length;
      const entries = posted()
        .filter((e) => e.number === null && e.on.slice(0, 7) === v.month)
        .map((e) => {
          const number = (numbers.get(e.legalEntityId) ?? last(e.legalEntityId)) + 1;
          numbers.set(e.legalEntityId, number);
          return { ...e, number, lines: e.lines.map((l) => ({ ...l, account: { ...l.account } })) };
        });
      db().closed[v.month] = { entries, closingId };
      db().closings.unshift({
        id: closingId,
        month: v.month,
        closed: stamp(session),
        note: v.note,
        entries: entries.length,
        warnings: before.issues.map((i) => ({ key: i.key, count: i.count })),
        reopened: null,
      });
      return overview();
    },
    async reopen(key, input) {
      allow("accounting.close");
      const v = parse(C.AccountingClosingReopenRequestSchema, input);
      const closing = find(db().closings, key);
      if (closing.id !== lastClosing()?.id) fail("accounting.closing_not_last");
      closing.reopened = { ...stamp(session), reason: v.reason };
      delete db().closed[closing.month];
      return overview();
    },
    async waiveDocument(input) {
      allow("accounting.manage");
      const v = parse(C.AccountingDocumentWaiverCreateRequestSchema, input);
      const entry = db().entries.find((e) => e.titleId === v.titleId) ?? fail("resource.not_found");
      if (entry.document || db().waivers.some((w) => !w.revoked && w.titleId === v.titleId))
        fail("accounting.document_present");
      db().waivers.push({
        id: id(),
        titleId: v.titleId,
        label: entry.description,
        amount: money(entry.lines[0]!.cents),
        waived: { ...stamp(session), reason: v.reason },
        revoked: false,
      });
      return overview();
    },
    async revokeWaiver(key) {
      allow("accounting.manage");
      const waiver = find(db().waivers, key);
      if (waiver.revoked) fail("resource.not_found");
      waiver.revoked = true;
      return overview();
    },
    async losses(query) {
      allow("accounting.read");
      const q = parse(C.AccountingLossQuerySchema, query);
      const ids = scope(q).map((e) => e.id);
      const all = db()
        .losses.filter(
          (l) =>
            ids.includes(l.legalEntityId) &&
            l.occurredOn.slice(0, 7) >= db().startMonth &&
            (!q.month || l.occurredOn.slice(0, 7) === q.month),
        )
        .map((l) => ({ ...l, id: l.movementId, situation: situationOf(l) }));
      const found = page(q.pending === "true" ? all.filter((l) => PENDING.includes(l.situation)) : all, q);
      const sum = (deductible: boolean) =>
        C.sumAccountingMoney(all.filter((l) => (l.situation === "deductible") === deductible).map((l) => l.amount));
      return parse(C.AccountingLossPageSchema, {
        ...found,
        summary: { deductible: sum(true), nondeductible: sum(false) },
      });
    },
    async reviewDisposal(key, input) {
      allow("accounting.manage");
      const v = parse(C.AccountingLossReviewRequestSchema, input);
      const losses = db().losses.filter((l) => l.disposal?.id === key);
      if (!losses.length) fail("resource.not_found");
      const types = new Set(losses[0]!.disposal!.attachments.map((a) => a.document));
      const kept = v.decision === "deductible";
      if (kept && !(types.has("sanitary_report") && types.has("destruction_proof")))
        fail("accounting.loss_documents_missing");
      const review: C.AccountingLossReview = {
        id: id(),
        decision: v.decision,
        reportNumber: kept ? v.reportNumber : null,
        reportOn: kept ? v.reportOn : null,
        authority: kept ? v.authority : null,
        note: v.note,
        reviewed: { ...stamp(session), at: now() },
      };
      for (const l of losses) l.disposal!.review = review;
      return clone(review);
    },
  };
}
