// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M13, ADR-0049 etapa 2). O Codex pode IMPORTAR, não editar.
//
// API fictícia da tabela do IBPT por CNPJ (contratos 0.63.0). Os percentuais daqui são inventados e só existem nos
// testes: a versão "00.0.X" não é de nenhuma tabela oficial. O token não é guardado, só se foi informado.
//
// Simplificações (a API real faz mais): não há rotina diária, e o CSV é lido só pelas colunas da tabela oficial.
import * as C from "@sl/contracts";
import type { FiscalData } from "@/features/fiscal/data";
import { clone, fail, id, now, parse, stamp, version } from "@/mocks/commerce/store";

type Table = Pick<
  C.FiscalIbptQuote,
  "federal" | "state" | "municipal" | "validFrom" | "validTo" | "tableVersion" | "tableKey"
>;
type Failure = Exclude<C.FiscalIbptResult, "updated" | "unchanged">;

interface IbptEntry {
  enabled: boolean;
  tokenUpdatedAt: string | null;
  lastCheckedAt: string | null;
  lastResult: C.FiscalIbptResult | null;
  nextCheckAt: string | null;
  version: number;
  updated: C.PersonStamp | null;
  /** Da mais nova para a mais antiga. */
  rates: C.FiscalIbptRate[];
}

/** O pedaço do estado do mock fiscal que estas funções usam (fica em `FiscalStore`). */
export interface FiscalIbptStore {
  settings: C.FiscalSettings[];
  ibpt: Record<string, IbptEntry>;
  /** Controle de teste por CNPJ: o que o IBPT fictício responde. Sem entrada, `ibptMockTable()`. */
  ibptAnswers: Record<string, Table | Failure>;
}

export type FiscalIbptData = Pick<
  FiscalData,
  "ibpt" | "updateIbpt" | "syncIbpt" | "importIbptTable" | "saveIbptRate" | "restoreIbpt"
>;

const PROBLEM_OF = {
  token_rejected: "fiscal.ibpt_token_rejected",
  code_not_found: "fiscal.ibpt_code_not_found",
  expired_table: "fiscal.ibpt_table_expired",
  invalid_response: "fiscal.ibpt_unavailable",
  unavailable: "fiscal.ibpt_unavailable",
} as const satisfies Record<Failure, C.ProblemCode>;

const DAY_MS = 86_400_000;
/** A data de hoje mais `days` dias. */
export const ibptMockDay = (days = 0) => new Date(Date.parse(now()) + days * DAY_MS).toISOString().slice(0, 10);

/** A tabela fictícia que o IBPT de mentira responde. */
export const ibptMockTable = (change: Partial<Table> = {}): Table => ({
  federal: "11.11",
  state: "0.00",
  municipal: "2.22",
  validFrom: ibptMockDay(-30),
  validTo: ibptMockDay(30),
  tableVersion: "00.0.X",
  tableKey: "FICT",
  ...change,
});

const covers = (r: { validFrom: string; validTo: string }, day: string) => r.validFrom <= day && r.validTo >= day;

function targetOf(settings: C.FiscalSettings | undefined) {
  const uf = C.ufOfMunicipality(settings?.municipalityCode);
  const serviceCode = settings?.national?.nbsCode ?? null;
  return uf && serviceCode ? { uf, serviceCode } : null;
}

/** As cargas em uso para o serviço e o estado do CNPJ: a manual primeiro, depois a mais nova (como a API). */
function inUse(store: FiscalIbptStore, settings: C.FiscalSettings): C.FiscalIbptRate[] {
  const target = targetOf(settings);
  if (!target) return [];
  const rows = (store.ibpt[settings.legalEntityId]?.rates ?? []).filter(
    (r) => !r.revoked && r.uf === target.uf && r.serviceCode === target.serviceCode,
  );
  return [...rows.filter((r) => r.source === "manual"), ...rows.filter((r) => r.source !== "manual")];
}

/** Os tributos aproximados da nota de hoje: a tabela do IBPT ou, sem ela, os percentuais digitados na configuração. */
export function ibptApproximateRates(
  store: FiscalIbptStore,
  settings: C.FiscalSettings,
): Parameters<typeof C.approximateTaxesText>[1] | null {
  const rate = inUse(store, settings).find((r) => covers(r, ibptMockDay()));
  if (rate)
    return {
      federal: rate.federal,
      state: rate.state,
      municipal: rate.municipal,
      source: rate.source === "manual" ? "tabela informada pelo administrador" : "IBPT",
      version: rate.tableVersion,
    };
  const typed = settings.national?.approximateTaxes ?? null;
  return typed && { ...typed, source: "tabela informada pelo administrador", version: null };
}

/** A situação da tabela hoje, a linha em uso e até quando as cargas cobrem sem falha. */
export function ibptSituation(store: FiscalIbptStore, settings: C.FiscalSettings) {
  const rows = inUse(store, settings);
  const today = ibptMockDay();
  const current = rows.find((r) => covers(r, today)) ?? null;
  let until = current?.validTo ?? null;
  for (let grew = until !== null; grew;) {
    const after = new Date(Date.parse(until!) + DAY_MS).toISOString().slice(0, 10);
    const next = rows.find((r) => r.validFrom <= after && r.validTo > until!);
    grew = next !== undefined;
    if (next) until = next.validTo;
  }
  const status: C.FiscalIbptStatus = until
    ? until <= ibptMockDay(C.FISCAL_IBPT_EXPIRING_DAYS)
      ? "expiring"
      : "valid"
    : rows.some((r) => r.validTo < today)
      ? "expired"
      : "missing";
  return { status, current, until, enabled: store.ibpt[settings.legalEntityId]?.enabled ?? false };
}

const isoOf = (value: string) => {
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  return br ? `${br[3]}-${br[2]}-${br[1]}` : /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
};

/** A linha do NBS no CSV fictício (as colunas da tabela oficial, com ponto e vírgula). */
function tableOfCsv(text: string, serviceCode: string): Table {
  const [head = "", ...lines] = text.trim().split(/\r?\n/);
  const columns = head.split(";").map((c) => c.trim().toLowerCase());
  const rows = lines
    .map((line) => Object.fromEntries(line.split(";").map((cell, i) => [columns[i] ?? "", cell.trim()])))
    .filter((r) => r.tipo === "1");
  if (!columns.includes("nacionalfederal")) fail("fiscal.ibpt_file_invalid");
  const row = rows.find((r) => r.codigo === serviceCode) ?? fail("fiscal.ibpt_code_not_found");
  const percent = (value: string | undefined) => {
    const n = Number((value ?? "").replace(",", "."));
    return value && n >= 0 && n <= 100 ? n.toFixed(2) : fail("fiscal.ibpt_file_invalid");
  };
  return {
    federal: percent(row.nacionalfederal),
    state: percent(row.estadual),
    municipal: percent(row.municipal),
    validFrom: isoOf(row.vigenciainicio ?? "") ?? fail("fiscal.ibpt_file_invalid"),
    validTo: isoOf(row.vigenciafim ?? "") ?? fail("fiscal.ibpt_file_invalid"),
    tableVersion: row.versao || fail("fiscal.ibpt_file_invalid"),
    tableKey: row.chave || null,
  };
}

export function createFiscalIbptMock(session: C.SessionContext, db: () => FiscalIbptStore): FiscalIbptData {
  function open(legalEntityId: string) {
    if (!session.networkPermissions.includes("fiscal.settings.manage")) fail("access.forbidden");
    const settings = db().settings.find((s) => s.legalEntityId === legalEntityId) ?? fail("resource.not_found");
    const entry = (db().ibpt[legalEntityId] ??= {
      enabled: false,
      tokenUpdatedAt: null,
      lastCheckedAt: null,
      lastResult: null,
      nextCheckAt: null,
      version: 0,
      updated: null,
      rates: [],
    });
    const target = () => targetOf(settings) ?? fail("fiscal.ibpt_config_incomplete");
    return { settings, entry, target };
  }

  function view(legalEntityId: string): C.FiscalIbptState {
    const { settings, entry } = open(legalEntityId);
    const { status, current } = ibptSituation(db(), settings);
    const { rates, ...rest } = entry;
    return parse(
      C.FiscalIbptStateSchema,
      clone({
        ...rest,
        legalEntityId,
        tokenConfigured: entry.tokenUpdatedAt !== null,
        serviceCode: settings.national?.nbsCode ?? null,
        uf: C.ufOfMunicipality(settings.municipalityCode),
        municipalityCode: settings.municipalityCode,
        status,
        current,
        history: rates.slice(0, 30),
      }),
    );
  }

  function save(legalEntityId: string, source: "api" | "csv", table: Table): "updated" | "unchanged" {
    const { settings, entry, target } = open(legalEntityId);
    const latest = inUse(db(), settings).find((r) => r.source !== "manual");
    if (latest && (Object.keys(table) as (keyof Table)[]).every((key) => latest[key] === table[key]))
      return "unchanged";
    entry.rates.unshift({
      id: id(),
      source,
      ...target(),
      ...table,
      reason: null,
      created: stamp(session),
      revoked: null,
    });
    return "updated";
  }

  function endManual(legalEntityId: string, reason: string) {
    const row = open(legalEntityId).entry.rates.find((r) => r.source === "manual" && !r.revoked);
    if (row) row.revoked = { ...stamp(session), reason };
    return row;
  }

  return {
    ibpt: async (legalEntityId) => view(legalEntityId),
    updateIbpt: async (legalEntityId, input) => {
      const { entry } = open(legalEntityId);
      const value = parse(C.FiscalIbptUpdateSchema, input);
      version(entry, value);
      const hasToken = value.token === undefined ? entry.tokenUpdatedAt !== null : value.token !== null;
      if (value.enabled && !hasToken) fail("fiscal.ibpt_token_required", "token");
      if (value.token !== undefined) entry.tokenUpdatedAt = value.token === null ? null : now();
      entry.enabled = value.enabled;
      entry.nextCheckAt = value.enabled ? now() : null;
      entry.version += 1;
      entry.updated = stamp(session);
      return view(legalEntityId);
    },
    syncIbpt: async (legalEntityId, mode) => {
      const { entry, target } = open(legalEntityId);
      const { mode: chosen } = parse(C.FiscalIbptSyncRequestSchema, { mode });
      const quote = target();
      if (entry.tokenUpdatedAt === null) fail("fiscal.ibpt_token_required", "token");
      const told = db().ibptAnswers[legalEntityId] ?? ibptMockTable();
      const answer = typeof told !== "string" && told.validTo < ibptMockDay() ? "expired_table" : told;
      const failed = typeof answer === "string";
      const result = failed || chosen === "test" ? null : save(legalEntityId, "api", answer);
      if (chosen === "sync") {
        entry.lastCheckedAt = now();
        entry.lastResult = failed ? answer : result;
        entry.nextCheckAt = entry.enabled ? new Date(Date.parse(now()) + DAY_MS).toISOString() : null;
      }
      if (failed) fail(PROBLEM_OF[answer]);
      return parse(
        C.FiscalIbptSyncSchema,
        clone({ outcome: result ?? "tested", quote: { ...quote, ...answer }, state: view(legalEntityId) }),
      );
    },
    importIbptTable: async (legalEntityId, file) => {
      const { target } = open(legalEntityId);
      if (file.size === 0 || file.size > C.FISCAL_IBPT_FILE_MAX_BYTES) fail("fiscal.ibpt_file_invalid");
      const quote = target();
      if (C.ufOfIbptFileName(file.name) !== quote.uf) fail("fiscal.ibpt_file_other_uf");
      const table = tableOfCsv(await file.text(), quote.serviceCode);
      if (table.validTo < ibptMockDay()) fail("fiscal.ibpt_table_expired");
      const outcome = save(legalEntityId, "csv", table);
      return parse(
        C.FiscalIbptSyncSchema,
        clone({ outcome, quote: { ...quote, ...table }, state: view(legalEntityId) }),
      );
    },
    saveIbptRate: async (legalEntityId, input) => {
      const { entry, target } = open(legalEntityId);
      const value = parse(C.FiscalIbptManualRateSchema, input);
      const quote = target();
      if (value.validTo < ibptMockDay()) fail("fiscal.ibpt_table_expired", "validTo");
      endManual(legalEntityId, "Substituído por outro preenchimento manual");
      entry.rates.unshift({
        id: id(),
        source: "manual",
        ...quote,
        ...value,
        federal: Number(value.federal).toFixed(2),
        state: Number(value.state).toFixed(2),
        municipal: Number(value.municipal).toFixed(2),
        tableKey: null,
        created: stamp(session),
        revoked: null,
      });
      return view(legalEntityId);
    },
    restoreIbpt: async (legalEntityId, input) => {
      open(legalEntityId);
      const { reason } = parse(C.FiscalIbptRestoreSchema, input);
      if (!endManual(legalEntityId, reason)) fail("fiscal.ibpt_no_manual_rate");
      return view(legalEntityId);
    },
  };
}
