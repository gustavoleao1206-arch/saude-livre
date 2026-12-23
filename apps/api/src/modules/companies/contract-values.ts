import type { ContractTermChange, ContractTermsInput, ImportFieldKey } from '@sl/contracts';
import { importFieldInfo, importFieldText } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';

/**
 * (ADR-0067) Os termos do contrato como texto, na mesma forma da revisão da importação: datas AAAA-MM-DD, percentuais
 * "2.00", sim/não "true"/"false" e unidades separadas por vírgula. É o que a importação confere, o que o aditivo grava
 * como antes e depois e o que a volta no tempo desfaz.
 */
export type ContractValues = Partial<Record<ImportFieldKey, string | null>>;

/** Colunas de `company_contracts`. */
const CONTRACT_KEYS = [
  'startsOn',
  'endsOn',
  'paymentTermDays',
  'installments',
  'lateFinePercent',
  'lateInterestPercent',
  'notes',
] as const satisfies readonly ImportFieldKey[];
/** Colunas de `company_contract_terms`. */
export const TERM_KEYS = [
  'externalNumber',
  'kind',
  'object',
  'signedOn',
  'indefinite',
  'representativeName',
  'representativeRole',
  'payer',
  'receivingUnitId',
  'paymentMethod',
  'paymentTermEvent',
  'discountNotes',
  'adjustmentIndex',
  'adjustmentMonths',
  'nextAdjustmentOn',
  'renewal',
  'renewalNoticeDays',
  'renewalNeedsPriceTable',
  'terminationNoticeDays',
  'terminationNotes',
  'beneficiaries',
  'eligibility',
  'responsibleUserId',
] as const satisfies readonly (ImportFieldKey & keyof ContractTermsInput)[];

/** O que um aditivo pode mudar. O número, o tipo, a unidade responsável e quem recebe os avisos são do contrato. */
export const AMENDABLE_KEYS = [
  'endsOn',
  'indefinite',
  'unitIds',
  'object',
  'beneficiaries',
  'eligibility',
  'notes',
  'payer',
  'receivingUnitId',
  'paymentMethod',
  'paymentTermDays',
  'paymentTermEvent',
  'installments',
  'lateFinePercent',
  'lateInterestPercent',
  'discountNotes',
  'adjustmentIndex',
  'adjustmentMonths',
  'nextAdjustmentOn',
  'renewal',
  'renewalNoticeDays',
  'renewalNeedsPriceTable',
  'terminationNoticeDays',
  'terminationNotes',
  'representativeName',
  'representativeRole',
] as const satisfies readonly ImportFieldKey[];

/** Os padrões de um contrato sem linha de condições. */
const TERM_DEFAULTS: ContractValues = {
  kind: 'corporate',
  indefinite: 'false',
  payer: 'company',
  renewalNeedsPriceTable: 'false',
};

const iso = (value: Date): string => value.toISOString().slice(0, 10);
const column = (value: string): Date => new Date(`${value}T00:00:00Z`);
const hasFixed = (value: unknown): value is { toFixed(d: number): string } =>
  typeof value === 'object' && value !== null && 'toFixed' in value;

/** Um valor da coluna em texto. */
function textOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return iso(value);
  if (hasFixed(value)) return value.toFixed(2);
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** O texto de volta para o tipo da coluna. */
function columnValue(key: ImportFieldKey, value: string | null): string | number | boolean | Date | null {
  const type = importFieldInfo(key).type;
  if (type === 'boolean') return value === 'true';
  if (value === null) return null;
  if (type === 'date') return column(value);
  if (type === 'integer') return Number(value);
  return value;
}

export type TermsRow = Prisma.CompanyContractTermsGetPayload<object>;
type ContractColumns = Pick<
  Prisma.CompanyContractGetPayload<object>,
  | 'startsOn'
  | 'endsOn'
  | 'paymentTermDays'
  | 'installments'
  | 'lateFinePercent'
  | 'lateInterestPercent'
  | 'notes'
  | 'unitId'
>;

/** A responsável primeiro; as outras na ordem recebida, sem repetir. */
export const servedUnits = (unitId: string, others: readonly string[]): string[] => [
  unitId,
  ...new Set(others.filter((id) => id !== unitId)),
];

/** Os termos de hoje nas colunas. `unitIds` são as unidades atendidas, a responsável primeiro. */
export function contractValues(
  contract: ContractColumns,
  terms: TermsRow | null,
  unitIds: readonly string[],
): Record<string, string | null> {
  const out: Record<string, string | null> = {
    unitId: contract.unitId,
    unitIds: servedUnits(contract.unitId, unitIds).join(','),
  };
  for (const key of CONTRACT_KEYS) out[key] = textOf(contract[key]);
  for (const key of TERM_KEYS) out[key] = terms ? textOf(terms[key]) : (TERM_DEFAULTS[key] ?? null);
  return out;
}

export const contractColumns = (values: ContractValues): Prisma.CompanyContractUncheckedUpdateInput =>
  Object.fromEntries(CONTRACT_KEYS.filter((k) => values[k] !== undefined).map((k) => [k, columnValue(k, values[k]!)]));

export const termColumns = (values: ContractValues): Prisma.CompanyContractTermsUncheckedUpdateInput =>
  Object.fromEntries(TERM_KEYS.filter((k) => values[k] !== undefined).map((k) => [k, columnValue(k, values[k]!)]));

/** As condições da tela (`terms`) na forma de texto. Só as que vieram. */
export function termInputValues(input: ContractTermsInput): ContractValues {
  const out: ContractValues = {};
  for (const key of TERM_KEYS) {
    const value = input[key];
    if (value !== undefined) out[key] = value === null ? null : String(value);
  }
  return out;
}

// ---------------------------------------------------------------- aditivos

export interface StoredTermChange {
  readonly key: ImportFieldKey;
  readonly before: string | null;
  readonly after: string | null;
}
export interface StoredPriceChange {
  readonly change: 'added' | 'changed' | 'removed';
  readonly itemKind: string;
  readonly itemId: string;
  readonly unitId: string | null;
  readonly before: string | null;
  readonly after: string | null;
}
/** O conteúdo de `company_contract_amendments.changes`. */
export interface AmendmentChanges {
  readonly terms: readonly StoredTermChange[];
  readonly prices: readonly StoredPriceChange[];
  readonly keptPrices: number;
}
export function amendmentChanges(json: unknown): AmendmentChanges {
  const c = (json ?? {}) as Partial<AmendmentChanges>;
  return { terms: c.terms ?? [], prices: c.prices ?? [], keptPrices: c.keptPrices ?? 0 };
}

export interface AppliedAmendment {
  readonly sequence: number;
  readonly status: string;
  readonly effectiveOn: string;
  readonly changes: AmendmentChanges;
}

/** Os aprovados, do mais novo para o mais antigo. */
const approvedOf = <T extends AppliedAmendment>(amendments: readonly T[]): T[] =>
  amendments.filter((a) => a.status === 'approved').sort((a, b) => b.sequence - a.sequence);

/** As unidades do último aditivo que as mudou. Nulo: nenhum mudou, e valem as gravadas. */
export const amendedUnits = (amendments: readonly AppliedAmendment[]): string | null =>
  approvedOf(amendments)
    .flatMap((a) => a.changes.terms)
    .find((t) => t.key === 'unitIds')?.after ?? null;

/**
 * Por que o aditivo não pode valer nesse dia. Os aditivos valem na ordem em que foram aprovados: um mais novo com data
 * anterior seria desfeito, ou coberto, pelo que começa depois dele. Nulo: pode.
 */
export function amendmentDateProblem(
  input: { readonly effectiveOn: string; readonly tableFrom: string | null },
  startsOn: string,
  amendments: readonly AppliedAmendment[],
  tables: readonly { readonly status: string; readonly validFrom: string }[],
): { readonly key: 'effectiveOn' | 'tableValidFrom'; readonly message: string } | null {
  const br = (day: string): string => day.split('-').reverse().join('/');
  if (input.effectiveOn < startsOn)
    return { key: 'effectiveOn', message: `O aditivo não pode valer antes do início do contrato (${br(startsOn)}).` };
  const last = approvedOf(amendments)
    .map((a) => a.effectiveOn)
    .sort()
    .at(-1);
  if (last && input.effectiveOn < last)
    return {
      key: 'effectiveOn',
      message: `Já existe um aditivo aprovado que vale a partir de ${br(last)}. Este só pode valer dessa data em diante.`,
    };
  const table = tables
    .filter((t) => t.status === 'approved')
    .map((t) => t.validFrom)
    .sort()
    .at(-1);
  if (input.tableFrom && table && input.tableFrom < table)
    return {
      key: 'tableValidFrom',
      message: `Já existe uma tabela de preços aprovada que vale a partir de ${br(table)}. A nova só pode valer dessa data em diante.`,
    };
  return null;
}

/**
 * Os termos que valem num dia. A aprovação grava o termo novo na coluna; o aditivo que só vale depois do dia pedido é
 * desfeito, do mais novo para o mais antigo. A prorrogação vale desde a aprovação: um contrato já prorrogado não aparece
 * como vencendo. As unidades vêm do último aditivo que as mudou, porque a retirada de uma unidade só vale na data dela.
 */
export function valuesOn(
  current: Readonly<Record<string, string | null>>,
  amendments: readonly AppliedAmendment[],
  day: string,
): Record<string, string | null> {
  const out = { ...current };
  out.unitIds = amendedUnits(amendments) ?? out.unitIds ?? null;
  for (const amendment of approvedOf(amendments)) {
    if (amendment.effectiveOn <= day) continue;
    const extends_ = amendment.changes.terms.some(
      (t) =>
        (t.key === 'endsOn' && t.before !== null && (t.after === null || t.after > t.before)) ||
        (t.key === 'indefinite' && t.after === 'true'),
    );
    for (const t of amendment.changes.terms) {
      if (extends_ && (t.key === 'endsOn' || t.key === 'indefinite')) continue;
      out[t.key] = t.before;
    }
  }
  return out;
}

export const termChangeView = (
  change: StoredTermChange,
  names: Readonly<Record<string, string>>,
): ContractTermChange => ({
  field: change.key,
  label: importFieldInfo(change.key).label,
  before: importFieldText(change.key, change.before, names),
  after: importFieldText(change.key, change.after, names),
});
