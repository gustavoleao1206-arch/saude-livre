import {
  type ContractPayer,
  contractPriceFor,
  type DiscountRequest,
  priceTableOn,
  type SaleAgreement,
} from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import {
  dosesOf,
  packageCompositions,
  type PriceLine,
  priceItemNames,
  priceTables,
  usableTables,
} from '../companies/contract-prices.js';
import {
  CONTRACT_SELECT,
  type ContractState,
  contractStates,
  inForceOn,
  payerOf,
  saleContract,
} from '../companies/contract-state.js';
import { type CurrentPrice, priceKey } from './sales-config.service.js';

/*
 * O preço do contrato na venda (ADR-0067). Há dois casos, e um contrato só serve a um deles:
 * - a venda à empresa, que ela paga pela fatura: só o que está na tabela do contrato;
 * - a venda à pessoa pelo convênio, que ela paga no caixa: o item da tabela sai pelo preço do convênio, sem outro
 *   desconto, e o que ficou fora segue a tabela da clínica.
 * Vale a tabela aprovada e vigente no dia, na unidade da venda.
 */

export interface ContractPricing {
  readonly contractId: string;
  readonly companyId: string;
  readonly payer: ContractPayer;
  readonly tableSequence: number;
  /** O preço do item, ou nulo quando ele está fora da tabela. */
  price(item: { readonly itemKind: string; readonly itemId: string }): string | null;
}
/** De onde saiu o preço do item: fica gravado na venda. */
export interface PriceSource {
  readonly contractId: string;
  readonly tableSequence: number;
  readonly regularPrice: string | null;
}

const isoDay = async (tx: TenantTransactionClient, unitId: string): Promise<string> =>
  (await unitToday(tx, unitId)).toISOString().slice(0, 10);

/**
 * O contrato que vai dar o preço: da unidade, ativo, na vigência (dia da unidade), com a empresa ativa e do tipo certo
 * de pagamento. Com `lock`, trava o contrato e a empresa para leitura até o fim da transação (o encerramento espera).
 */
export async function contractPricing(
  tx: TenantTransactionClient,
  input: {
    readonly contractId: string;
    readonly unitId: string;
    readonly payer: ContractPayer;
    readonly path: string;
    readonly lock: boolean;
  },
): Promise<ContractPricing> {
  const { contractId, unitId, payer, lock } = input;
  if (lock) await tx.$queryRaw`SELECT id FROM company_contracts WHERE id = ${contractId}::uuid FOR SHARE`;
  const day = await isoDay(tx, unitId);
  const contract = await saleContract(tx, contractId, day);
  if (!contract?.state.unitIds.includes(unitId))
    throw new ProblemException('validation_failed', {
      errors: [{ path: input.path, message: 'Selecione um contrato desta unidade' }],
    });
  const { state } = contract;
  const { companyId } = state.row;
  if (lock) await tx.$queryRaw`SELECT id FROM client_companies WHERE id = ${companyId}::uuid FOR SHARE`;
  const company = await tx.clientCompany.findUnique({ where: { id: companyId }, select: { status: true } });
  if (company?.status !== 'active') throw new ProblemException('company.inactive');
  if (!inForceOn(state, day)) throw new ProblemException('contract.inactive');
  if (payerOf(state) !== payer) throw new ProblemException('contract.payer_mismatch');
  const table = priceTableOn(contract.tables, day);
  if (!table)
    throw new ProblemException('contract.inactive', { detail: 'O contrato não tem tabela de preços valendo hoje.' });
  const usable = await sellable(tx, table.items);
  return {
    contractId,
    companyId,
    payer,
    tableSequence: table.sequence,
    price: (item) => contractPriceFor(usable, item, unitId)?.price ?? null,
  };
}

/** O preço combinado para "3 doses" não vale para um pacote que hoje tem outra composição. */
async function sellable(tx: TenantTransactionClient, lines: readonly PriceLine[]): Promise<PriceLine[]> {
  const packages = lines.filter((l) => l.itemKind === 'package').map((l) => l.itemId);
  if (packages.length === 0) return [...lines];
  const compositions = await packageCompositions(tx, packages);
  return lines.filter((l) => l.itemKind !== 'package' || dosesOf(compositions.get(l.itemId)) === l.quantity);
}

/** O preço do convênio já é o preço combinado: não acumula outro desconto. */
export function assertNoExtraDiscount(
  pricing: ContractPricing | null,
  items: readonly { readonly itemKind: string; readonly itemId: string; readonly discount?: DiscountRequest | null }[],
  saleDiscount: DiscountRequest | null,
): void {
  if (pricing?.payer !== 'beneficiary') return;
  const covered = items.map((item) => pricing.price(item) !== null);
  const errors = items.flatMap((item, i) =>
    covered[i] && item.discount
      ? [{ path: `items.${String(i)}.discount`, message: 'O preço do convênio não aceita outro desconto' }]
      : [],
  );
  if (saleDiscount && covered.includes(true))
    errors.push({ path: 'saleDiscount', message: 'Com item do convênio, dê o desconto só no item que está fora dele' });
  if (errors.length > 0) throw new ProblemException('contract.agreement_discount', { errors });
}

/** Os convênios que valem hoje na unidade para a pessoa que paga no caixa, com os preços dela. */
export async function unitAgreements(
  tx: TenantTransactionClient,
  unitId: string,
  regular: ReadonlyMap<string, CurrentPrice>,
): Promise<SaleAgreement[]> {
  const day = await isoDay(tx, unitId);
  const attended = await tx.companyContractUnit.findMany({ where: { unitId }, select: { contractId: true } });
  const rows = await tx.companyContract.findMany({
    where: { status: 'active', OR: [{ unitId }, { id: { in: attended.map((a) => a.contractId) } }] },
    orderBy: { number: 'asc' },
    select: CONTRACT_SELECT,
  });
  const states = await contractStates(tx, rows, () => day);
  const open = rows.flatMap((row): ContractState[] => {
    const state = states.get(row.id)!;
    return inForceOn(state, day) && payerOf(state) === 'beneficiary' && state.unitIds.includes(unitId) ? [state] : [];
  });
  if (open.length === 0) return [];
  const [companies, tables] = await Promise.all([
    tx.clientCompany.findMany({
      where: { id: { in: open.map((s) => s.row.companyId) }, status: 'active' },
      select: { id: true, cnpj: true, corporateName: true, tradeName: true },
    }),
    priceTables(
      tx,
      open.map((s) => s.row),
    ),
  ]);
  const company = new Map(companies.map((c) => [c.id, c]));
  const valid = open.flatMap((state) => {
    const holder = company.get(state.row.companyId);
    const table = priceTableOn(usableTables(tables.get(state.row.id) ?? [], state.row.status), day);
    return holder && table ? [{ state, holder, table }] : [];
  });
  const lines = await sellable(
    tx,
    valid.flatMap((v) => v.table.items),
  );
  const names = await priceItemNames(tx, lines);
  return valid.map(({ state, holder, table }): SaleAgreement => {
    const own = table.items.filter((l) => lines.includes(l));
    const seen = new Set<string>();
    return {
      contractId: state.row.id,
      contractNumber: state.row.number,
      companyName: holder.tradeName ?? holder.corporateName,
      cnpj: holder.cnpj,
      endsOn: state.values.endsOn ?? null,
      beneficiaries: state.values.beneficiaries ?? null,
      eligibility: state.values.eligibility ?? null,
      tableSequence: table.sequence,
      items: own.flatMap((l) => {
        const key = priceKey(l.itemKind, l.itemId);
        const price = contractPriceFor(own, l, unitId);
        const name = names.get(l.itemId);
        if (seen.has(key) || !price || !name) return [];
        seen.add(key);
        return [
          {
            itemKind: l.itemKind,
            itemId: l.itemId,
            itemName: name,
            price: price.price,
            quantity: price.quantity,
            regularPrice: regular.get(key)?.price ?? null,
          },
        ];
      }),
    };
  });
}
