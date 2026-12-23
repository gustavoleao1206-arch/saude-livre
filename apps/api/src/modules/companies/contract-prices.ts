import type {
  ContractPriceItem,
  ContractPriceItemParsed,
  ContractPriceKind,
  ContractPriceOrigin,
  ContractPriceTable,
} from '@sl/contracts';
import { contractPriceKey } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { StoredPriceChange } from './contract-values.js';
import { groupBy } from './group-by.js';

const iso = (value: Date): string => value.toISOString().slice(0, 10);
const column = (value: string): Date => new Date(`${value}T00:00:00Z`);
const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);

/** Uma linha de preço como fica no banco, com o nome do item à parte. */
export interface PriceLine {
  readonly itemKind: ContractPriceKind;
  readonly itemId: string;
  readonly unitId: string | null;
  readonly quantity: number;
  readonly price: string;
  readonly listPrice: string | null;
  readonly discountPercent: string | null;
  readonly paymentMethod: string | null;
  readonly description: string | null;
  readonly documentId: string | null;
  readonly documentPage: number | null;
}

export interface PriceTableRow {
  /** Nulo na lista do cadastro manual (`company_contract_prices`), a de número 0. */
  readonly id: string | null;
  readonly sequence: number;
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly status: 'draft' | 'approved';
  readonly origin: ContractPriceOrigin;
  readonly amendmentId: string | null;
  readonly items: readonly PriceLine[];
  readonly createdAt: Date | null;
  readonly createdBy: string | null;
  readonly approvedAt: Date | null;
  readonly approvedBy: string | null;
}

interface ContractRef {
  readonly id: string;
  readonly startsOn: Date;
  readonly activatedAt: Date | null;
  readonly activatedBy: string | null;
}

export const itemColumns = (kind: ContractPriceKind, id: string) => ({
  vaccineId: kind === 'vaccine' ? id : null,
  serviceId: kind === 'service' ? id : null,
  packageId: kind === 'package' ? id : null,
});

/**
 * As tabelas de cada contrato, da mais nova para a mais antiga. A lista do cadastro manual entra como a tabela 0, válida
 * desde o início do contrato e aprovada com a ativação dele.
 */
export async function priceTables(
  tx: TenantTransactionClient,
  contracts: readonly ContractRef[],
): Promise<Map<string, PriceTableRow[]>> {
  const ids = contracts.map((c) => c.id);
  const out = new Map<string, PriceTableRow[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return out;
  const tables = await tx.companyContractPriceTable.findMany({
    where: { contractId: { in: ids } },
    orderBy: { sequence: 'desc' },
  });
  const [manual, items] = await Promise.all([
    tx.companyContractPrice.findMany({ where: { contractId: { in: ids } }, orderBy: { id: 'asc' } }),
    tables.length
      ? tx.companyContractPriceItem.findMany({
          where: { tableId: { in: tables.map((t) => t.id) } },
          orderBy: { position: 'asc' },
        })
      : [],
  ]);
  const byTable = groupBy(items, (i) => i.tableId);
  for (const t of tables) {
    out.get(t.contractId)!.push({
      id: t.id,
      sequence: t.sequence,
      validFrom: iso(t.validFrom),
      validTo: t.validTo ? iso(t.validTo) : null,
      status: t.status as PriceTableRow['status'],
      origin: t.origin as ContractPriceOrigin,
      amendmentId: t.amendmentId,
      items: (byTable.get(t.id) ?? []).map((i) => ({
        itemKind: i.itemKind as ContractPriceKind,
        itemId: (i.vaccineId ?? i.serviceId ?? i.packageId)!,
        unitId: i.unitId,
        quantity: i.quantity,
        price: m2(i.price),
        listPrice: i.listPrice ? m2(i.listPrice) : null,
        discountPercent: i.discountPercent ? m2(i.discountPercent) : null,
        paymentMethod: i.paymentMethod,
        description: i.description,
        documentId: i.documentId,
        documentPage: i.documentPage,
      })),
      createdAt: t.createdAt,
      createdBy: t.createdBy,
      approvedAt: t.approvedAt,
      approvedBy: t.approvedBy,
    });
  }
  const manualBy = groupBy(manual, (p) => p.contractId);
  for (const c of contracts) {
    const rows = manualBy.get(c.id);
    if (!rows) continue;
    out.get(c.id)!.push({
      id: null,
      sequence: 0,
      validFrom: iso(c.startsOn),
      validTo: null,
      status: c.activatedAt ? 'approved' : 'draft',
      origin: 'manual',
      amendmentId: null,
      items: rows.map((p) => ({
        itemKind: p.itemKind as ContractPriceKind,
        itemId: (p.vaccineId ?? p.serviceId)!,
        unitId: null,
        quantity: 1,
        price: m2(p.price),
        listPrice: null,
        discountPercent: null,
        paymentMethod: null,
        description: null,
        documentId: null,
        documentPage: null,
      })),
      createdAt: rows[0]!.createdAt,
      createdBy: rows[0]!.createdBy,
      approvedAt: c.activatedAt,
      approvedBy: c.activatedBy,
    });
  }
  return out;
}

/** Nome de cada item de preço pelo id (os ids são únicos entre as tabelas). */
export async function priceItemNames(
  tx: TenantTransactionClient,
  lines: readonly { itemKind: string; itemId: string }[],
): Promise<Map<string, string>> {
  const of = (kind: ContractPriceKind) => [...new Set(lines.filter((l) => l.itemKind === kind).map((l) => l.itemId))];
  const select = { id: true, name: true } as const;
  const [vaccines, services, packages] = await Promise.all([
    tx.vaccine.findMany({ where: { id: { in: of('vaccine') } }, select }),
    tx.saleService.findMany({ where: { id: { in: of('service') } }, select }),
    tx.vaccinePackage.findMany({ where: { id: { in: of('package') } }, select }),
  ]);
  return new Map([...vaccines, ...services, ...packages].map((x) => [x.id, x.name]));
}

const KIND_ORDER: Record<ContractPriceKind, number> = { vaccine: 0, service: 1, package: 2 };

export function priceItemViews(
  lines: readonly PriceLine[],
  names: ReadonlyMap<string, string>,
  unitNames: ReadonlyMap<string, string>,
): ContractPriceItem[] {
  return lines
    .map(({ documentId: _d, documentPage: _p, ...line }) => ({
      ...line,
      itemName: names.get(line.itemId) ?? '',
      unitName: line.unitId ? (unitNames.get(line.unitId) ?? '') : null,
    }))
    .sort(
      (a, b) =>
        KIND_ORDER[a.itemKind] - KIND_ORDER[b.itemKind] ||
        a.itemName.localeCompare(b.itemName, 'pt-BR') ||
        (a.unitName ?? '').localeCompare(b.unitName ?? '', 'pt-BR'),
    );
}

/** As tabelas que podem valer: as aprovadas e, no contrato em rascunho, a dele (que a ativação aprova). */
export const usableTables = (tables: readonly PriceTableRow[], contractStatus: string): PriceTableRow[] =>
  tables
    .filter((t) => t.status === 'approved' || (contractStatus === 'draft' && t.origin !== 'amendment'))
    .map((t) => ({ ...t, status: 'approved' }));

export const parsedToLine = (item: ContractPriceItemParsed): PriceLine => ({
  itemKind: item.itemKind,
  itemId: item.itemId,
  unitId: item.unitId,
  quantity: item.quantity,
  price: Number(item.price).toFixed(2),
  listPrice: item.listPrice === null ? null : Number(item.listPrice).toFixed(2),
  discountPercent: item.discountPercent === null ? null : Number(item.discountPercent).toFixed(2),
  paymentMethod: item.paymentMethod,
  description: item.description,
  documentId: null,
  documentPage: null,
});

/** Grava uma tabela nova, em rascunho, com os itens. */
export async function writePriceTable(
  tx: TenantTransactionClient,
  table: {
    readonly tenantId: string;
    readonly userId: string;
    readonly contractId: string;
    readonly sequence: number;
    readonly validFrom: string;
    readonly validTo: string | null;
    readonly origin: ContractPriceOrigin;
    readonly amendmentId?: string;
  },
  lines: readonly PriceLine[],
): Promise<string> {
  const { id } = await tx.companyContractPriceTable.create({
    data: {
      tenantId: table.tenantId,
      contractId: table.contractId,
      sequence: table.sequence,
      validFrom: column(table.validFrom),
      validTo: table.validTo ? column(table.validTo) : null,
      origin: table.origin,
      amendmentId: table.amendmentId ?? null,
      createdBy: table.userId,
    },
    select: { id: true },
  });
  await tx.companyContractPriceItem.createMany({
    data: lines.map(({ itemKind, itemId, ...line }, i) => ({
      tenantId: table.tenantId,
      tableId: id,
      position: i + 1,
      itemKind,
      ...itemColumns(itemKind, itemId),
      ...line,
    })),
  });
  return id;
}

/** Tira do rascunho a tabela versionada, com os itens. */
export async function dropDraftTable(tx: TenantTransactionClient, contractId: string): Promise<void> {
  const tables = await tx.companyContractPriceTable.findMany({
    where: { contractId, status: 'draft', amendmentId: null },
    select: { id: true },
  });
  const ids = tables.map((t) => t.id);
  if (ids.length === 0) return;
  await tx.companyContractPriceItem.deleteMany({ where: { tableId: { in: ids } } });
  await tx.companyContractPriceTable.deleteMany({ where: { id: { in: ids } } });
}

/** O que muda de uma tabela para a outra, item a item e por unidade. O pacote com outra quantidade também mudou. */
export function priceChanges(
  before: readonly PriceLine[],
  after: readonly PriceLine[],
): { changes: StoredPriceChange[]; kept: number } {
  const old = new Map(before.map((l) => [contractPriceKey(l), l]));
  const changes: StoredPriceChange[] = [];
  let kept = 0;
  const ref = (l: PriceLine) => ({ itemKind: l.itemKind, itemId: l.itemId, unitId: l.unitId });
  for (const line of after) {
    const key = contractPriceKey(line);
    const prev = old.get(key);
    old.delete(key);
    if (!prev) changes.push({ change: 'added', ...ref(line), before: null, after: line.price });
    else if (prev.price !== line.price || prev.quantity !== line.quantity)
      changes.push({ change: 'changed', ...ref(line), before: prev.price, after: line.price });
    else kept += 1;
  }
  for (const line of old.values()) changes.push({ change: 'removed', ...ref(line), before: line.price, after: null });
  return { changes, kept };
}

export function priceTableView(
  table: PriceTableRow,
  current: boolean,
  names: ReadonlyMap<string, string>,
  unitNames: ReadonlyMap<string, string>,
  userName: ReadonlyMap<string, string>,
  visible: (unitId: string) => boolean,
): ContractPriceTable {
  const stamp = (at: Date | null, by: string | null) =>
    at ? { at: at.toISOString(), userId: by, name: by ? (userName.get(by) ?? '') : '' } : null;
  return {
    sequence: table.sequence,
    validFrom: table.validFrom,
    validTo: table.validTo,
    status: table.status,
    origin: table.origin,
    current,
    items: priceItemViews(
      table.items.filter((i) => i.unitId === null || visible(i.unitId)),
      names,
      unitNames,
    ),
    created: stamp(table.createdAt, table.createdBy),
    approved: stamp(table.approvedAt, table.approvedBy),
  };
}

/** Doses da composição atual de cada pacote, por vacina. */
export async function packageCompositions(
  tx: TenantTransactionClient,
  packageIds: readonly string[],
): Promise<Map<string, { vaccineId: string; doses: number }[]>> {
  if (packageIds.length === 0) return new Map();
  const versions = await tx.vaccinePackageVersion.findMany({
    where: { packageId: { in: [...new Set(packageIds)] } },
    distinct: ['packageId'],
    orderBy: [{ packageId: 'asc' }, { number: 'desc' }],
    select: { id: true, packageId: true },
  });
  const packageOf = new Map(versions.map((v) => [v.id, v.packageId]));
  const items = await tx.vaccinePackageItem.findMany({
    where: { versionId: { in: versions.map((v) => v.id) } },
    orderBy: { position: 'asc' },
    select: { versionId: true, vaccineId: true, doses: true },
  });
  return groupBy(items, (i) => packageOf.get(i.versionId)!);
}
export const dosesOf = (composition: readonly { doses: number }[] | undefined): number =>
  (composition ?? []).reduce((sum, c) => sum + c.doses, 0);
