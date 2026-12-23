import {
  type ContractAmendmentStatus,
  type ContractDeadlineInput,
  type ContractPayer,
  type ContractRenewal,
  isContractInForce,
  type CompanyContractStatus,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { type PriceTableRow, priceTables, usableTables } from './contract-prices.js';
import {
  type AmendmentChanges,
  amendedUnits,
  amendmentChanges,
  contractValues,
  type TermsRow,
  valuesOn,
} from './contract-values.js';
import { groupBy } from './group-by.js';

export const CONTRACT_SELECT = {
  id: true,
  number: true,
  companyId: true,
  unitId: true,
  startsOn: true,
  endsOn: true,
  paymentTermDays: true,
  installments: true,
  lateFinePercent: true,
  lateInterestPercent: true,
  modality: true,
  status: true,
  notes: true,
  activatedAt: true,
  activatedBy: true,
  endedAt: true,
  endedBy: true,
  endReason: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelReason: true,
  version: true,
  createdAt: true,
  createdBy: true,
  editorIds: true,
  updatedAt: true,
  updatedBy: true,
} as const satisfies Prisma.CompanyContractSelect;
export type ContractRow = Prisma.CompanyContractGetPayload<{ select: typeof CONTRACT_SELECT }>;

/** Quem lançou ou alterou o rascunho não ativa (ADR-0067, item 27; a mesma regra do gatilho). */
export const isDraftAuthor = (
  row: Pick<ContractRow, 'createdBy' | 'updatedBy' | 'editorIds'>,
  userId: string,
): boolean => row.createdBy === userId || row.updatedBy === userId || row.editorIds.includes(userId);

/** Quem entra na lista numa alteração: quem altera e quem alterou antes (o rascunho anterior à lista só tem o último). */
export const newEditors = (row: Pick<ContractRow, 'createdBy' | 'updatedBy' | 'editorIds'>, userId: string): string[] =>
  [...new Set([row.updatedBy, userId])].filter(
    (id): id is string => id !== null && id !== row.createdBy && !row.editorIds.includes(id),
  );

type AmendmentDbRow = Prisma.CompanyContractAmendmentGetPayload<object>;
export interface AmendmentRow extends Omit<AmendmentDbRow, 'effectiveOn' | 'signedOn' | 'changes' | 'status'> {
  readonly status: ContractAmendmentStatus;
  readonly effectiveOn: string;
  readonly signedOn: string | null;
  readonly changes: AmendmentChanges;
}

export interface ContractState {
  readonly row: ContractRow;
  readonly terms: TermsRow | null;
  readonly amendments: readonly AmendmentRow[];
  /** O que está nas colunas, já com os aditivos aprovados que ainda não começaram a valer. */
  readonly latest: Readonly<Record<string, string | null>>;
  /** O que vale no dia. */
  readonly values: Readonly<Record<string, string | null>>;
  readonly unitIds: readonly string[];
}

const iso = (value: Date): string => value.toISOString().slice(0, 10);

/** Termos, unidades e aditivos de cada contrato, no dia de cada um (o dia é o da unidade responsável). */
export async function contractStates(
  tx: TenantTransactionClient,
  rows: readonly ContractRow[],
  dayOf: (unitId: string) => string,
): Promise<Map<string, ContractState>> {
  if (rows.length === 0) return new Map();
  const where = { contractId: { in: rows.map((r) => r.id) } };
  const [terms, units, amendments] = await Promise.all([
    tx.companyContractTerms.findMany({ where }),
    tx.companyContractUnit.findMany({ where, orderBy: { id: 'asc' }, select: { contractId: true, unitId: true } }),
    tx.companyContractAmendment.findMany({ where, orderBy: { sequence: 'desc' } }),
  ]);
  const termsBy = new Map(terms.map((t) => [t.contractId, t]));
  const unitsBy = groupBy(units, (u) => u.contractId);
  const amendmentsBy = groupBy(amendments, (a) => a.contractId);
  return new Map(
    rows.map((row) => {
      const own = termsBy.get(row.id) ?? null;
      const list = (amendmentsBy.get(row.id) ?? []).map((a): AmendmentRow => ({
        ...a,
        status: a.status as ContractAmendmentStatus,
        effectiveOn: iso(a.effectiveOn),
        signedOn: a.signedOn ? iso(a.signedOn) : null,
        changes: amendmentChanges(a.changes),
      }));
      // A unidade que um aditivo tirou continua gravada, porque só sai na data dele: vale a lista do aditivo.
      const units = amendedUnits(list)?.split(',') ?? (unitsBy.get(row.id) ?? []).map((u) => u.unitId);
      const latest = contractValues(row, own, units);
      const values = valuesOn(latest, list, dayOf(row.unitId));
      return [
        row.id,
        { row, terms: own, amendments: list, latest, values, unitIds: (values.unitIds ?? row.unitId).split(',') },
      ];
    }),
  );
}

/**
 * Os termos de quando a conta foi lançada: o aditivo que vale depois da emissão, ou que só foi aprovado depois do
 * lançamento, não muda a multa nem os juros dela.
 */
export const valuesAtIssue = (state: ContractState, issuedOn: string, createdAt: Date) =>
  valuesOn(
    state.latest,
    state.amendments.map((a) => (a.approvedAt && a.approvedAt > createdAt ? { ...a, effectiveOn: '9999-12-31' } : a)),
    issuedOn,
  );

/** O dia da tabela que a tela mostra como a atual: hoje, dentro da vigência do contrato. */
export function displayDay(state: ContractState, today: string): string {
  const { startsOn, endsOn } = state.values;
  const day = startsOn && today < startsOn ? startsOn : today;
  return endsOn && day > endsOn ? endsOn : day;
}

export const deadlineInput = (state: ContractState): ContractDeadlineInput => {
  const v = state.values;
  return {
    status: state.row.status,
    startsOn: v.startsOn!,
    endsOn: v.endsOn ?? null,
    renewal: (v.renewal ?? null) as ContractRenewal | null,
    renewalNoticeDays: v.renewalNoticeDays ? Number(v.renewalNoticeDays) : null,
    renewalNeedsPriceTable: v.renewalNeedsPriceTable === 'true',
    nextAdjustmentOn: v.nextAdjustmentOn ?? null,
  };
};

export const payerOf = (state: ContractState): ContractPayer => (state.values.payer ?? 'company') as ContractPayer;

/** Valendo no dia, com os termos daquele dia. */
export const inForceOn = (state: ContractState, day: string): boolean =>
  isContractInForce(
    {
      status: state.row.status as CompanyContractStatus,
      startsOn: state.values.startsOn!,
      endsOn: state.values.endsOn ?? null,
    },
    day,
  );

export interface SaleContract {
  readonly state: ContractState;
  readonly tables: readonly PriceTableRow[];
}

/** O contrato como a venda o vê num dia: os termos daquele dia e as tabelas já aprovadas. */
export async function saleContract(
  tx: TenantTransactionClient,
  contractId: string,
  day: string,
): Promise<SaleContract | null> {
  const row = await tx.companyContract.findUnique({ where: { id: contractId }, select: CONTRACT_SELECT });
  if (!row) return null;
  const state = (await contractStates(tx, [row], () => day)).get(row.id)!;
  const tables = (await priceTables(tx, [row])).get(row.id) ?? [];
  return { state, tables: usableTables(tables, row.status) };
}
