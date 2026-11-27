import { centsToMoney, type DoseEntitlement, moneyToCents, packageAllocationCents } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { type CurrentPrice, priceKey } from './sales-config.service.js';

/*
 * M09 Pacotes, C-19a (ADR-0016; `.ai/architecture/M09-pacotes.md`, 3.2): o pacote como item da venda a pessoa.
 * - No rascunho, o item grava a versão atual da composição e a versão publicada do termo.
 * - Na confirmação, cada dose vira um direito de dose com o preço avulso da vacina na unidade e a parte do total do
 *   item (rateio pelo preço avulso, maior resto). Sem preço avulso de alguma vacina, o pacote não é vendido (P4).
 */

/** Versão da composição e termo gravados no item do pacote. */
export interface PackageRef {
  readonly versionId: string;
  readonly termId: string;
}

const itemProblem = (
  code: 'package.inactive' | 'package.vaccine_without_price' | 'package.term_missing',
  i: number,
  message: string,
) => new ProblemException(code, { errors: [{ path: `items.${String(i)}.itemId`, message }] });

/** Versão mais nova de cada pacote. */
async function currentVersions(tx: TenantTransactionClient, packageIds: readonly string[]) {
  const rows = await tx.vaccinePackageVersion.findMany({
    where: { packageId: { in: [...packageIds] } },
    orderBy: [{ packageId: 'asc' }, { number: 'desc' }],
    select: { id: true, packageId: true },
  });
  const out = new Map<string, string>();
  for (const r of rows) if (!out.has(r.packageId)) out.set(r.packageId, r.id);
  return out;
}

/** Termo do pacote publicado mais novo (o que a venda grava). */
async function currentTerm(tx: TenantTransactionClient): Promise<string | null> {
  const row = await tx.packageTerm.findFirst({
    where: { status: 'published' },
    orderBy: { version: 'desc' },
    select: { id: true },
  });
  return row?.id ?? null;
}

/**
 * Para cada item de pacote do rascunho: o pacote está ativo, há termo publicado e todas as vacinas da composição têm
 * preço avulso na unidade. Devolve a versão e o termo a gravar (nulo nos outros itens).
 */
export async function resolvePackages(
  tx: TenantTransactionClient,
  items: readonly { itemKind: string; itemId: string }[],
  prices: ReadonlyMap<string, CurrentPrice>,
): Promise<(PackageRef | null)[]> {
  const packageIds = items.filter((i) => i.itemKind === 'package').map((i) => i.itemId);
  if (packageIds.length === 0) return items.map(() => null);
  const [packages, versions, termId] = await Promise.all([
    tx.vaccinePackage.findMany({ where: { id: { in: packageIds } }, select: { id: true, status: true } }),
    currentVersions(tx, packageIds),
    currentTerm(tx),
  ]);
  const compositions = await tx.vaccinePackageItem.findMany({
    where: { versionId: { in: [...versions.values()] } },
    select: { versionId: true, vaccineId: true },
  });
  const active = new Set(packages.filter((p) => p.status === 'active').map((p) => p.id));
  return items.map((item, i) => {
    if (item.itemKind !== 'package') return null;
    if (!active.has(item.itemId)) throw itemProblem('package.inactive', i, 'Selecione um pacote ativo');
    if (!termId) throw itemProblem('package.term_missing', i, 'Não há termo do pacote publicado');
    const versionId = versions.get(item.itemId)!;
    const missing = compositions.filter(
      (c) => c.versionId === versionId && !prices.has(priceKey('vaccine', c.vaccineId)),
    );
    if (missing.length) {
      throw itemProblem('package.vaccine_without_price', i, 'Uma vacina do pacote está sem preço avulso nesta unidade');
    }
    return { versionId, termId };
  });
}

/** O item de pacote ainda é o vigente: pacote ativo, mesma versão da composição e mesmo termo publicado. */
export async function packagesStillCurrent(
  tx: TenantTransactionClient,
  items: readonly {
    itemKind: string;
    packageId: string | null;
    packageVersionId: string | null;
    packageTermId: string | null;
  }[],
): Promise<boolean> {
  const own = items.filter((i) => i.itemKind === 'package');
  if (own.length === 0) return true;
  const ids = own.map((i) => i.packageId!);
  const [packages, versions, termId] = await Promise.all([
    tx.vaccinePackage.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } }),
    currentVersions(tx, ids),
    currentTerm(tx),
  ]);
  const active = new Set(packages.filter((p) => p.status === 'active').map((p) => p.id));
  return own.every(
    (i) => active.has(i.packageId!) && versions.get(i.packageId!) === i.packageVersionId && termId === i.packageTermId,
  );
}

/**
 * Direitos de dose de um item de pacote, na ordem da composição: a dose é contada por vacina, com o preço avulso da
 * vacina na unidade e a parte do total do item (o banco confere que as partes somam o total).
 */
export async function packageEntitlementRows(
  tx: TenantTransactionClient,
  sale: { tenantId: string; id: string; unitId: string },
  item: {
    id: string;
    packageVersionId: string | null;
    beneficiaryPersonId: string | null;
    total: { toFixed(d: number): string };
  },
  prices: ReadonlyMap<string, CurrentPrice>,
): Promise<Prisma.DoseEntitlementCreateManyInput[]> {
  const composition = await tx.vaccinePackageItem.findMany({
    where: { versionId: item.packageVersionId! },
    orderBy: { position: 'asc' },
  });
  const doses = composition.flatMap((c) =>
    Array.from({ length: c.doses }, (_, d) => {
      const price = prices.get(priceKey('vaccine', c.vaccineId));
      if (!price) {
        throw new ProblemException('package.vaccine_without_price', {
          errors: [{ path: 'items', message: 'Uma vacina do pacote está sem preço avulso nesta unidade' }],
        });
      }
      return {
        position: c.position,
        vaccineId: c.vaccineId,
        doseIndex: d + 1,
        listPriceCents: moneyToCents(price.price),
      };
    }),
  );
  const parts = packageAllocationCents(
    moneyToCents(item.total.toFixed(2)),
    doses.map((d) => d.listPriceCents),
  );
  return doses.map((d, i) => ({
    tenantId: sale.tenantId,
    saleId: sale.id,
    saleItemId: item.id,
    vaccineId: d.vaccineId,
    beneficiaryPersonId: item.beneficiaryPersonId,
    doseIndex: d.doseIndex,
    // As doses do pacote nascem "agendar" (ADR-0016); a 1ª só é aplicada com o pacote pago (P2).
    intent: 'scheduled',
    soldUnitId: sale.unitId,
    packageItemPosition: d.position,
    listPrice: centsToMoney(d.listPriceCents),
    allocatedAmount: centsToMoney(parts[i]!),
  }));
}

/** Dose de pacote na visão do direito de dose: o pacote, a posição da vacina, quantas doses ela tem e os valores. */
export async function packageDoses(
  tx: TenantTransactionClient,
  rows: readonly {
    id: string;
    saleItemId: string;
    packageItemPosition: number | null;
    listPrice: { toFixed(d: number): string } | null;
    allocatedAmount: { toFixed(d: number): string } | null;
  }[],
): Promise<Map<string, NonNullable<DoseEntitlement['package']>>> {
  const out = new Map<string, NonNullable<DoseEntitlement['package']>>();
  const own = rows.filter((r) => r.packageItemPosition !== null);
  if (own.length === 0) return out;
  const items = await tx.saleItem.findMany({
    where: { id: { in: [...new Set(own.map((r) => r.saleItemId))] } },
    select: { id: true, packageId: true, packageVersionId: true },
  });
  const [packages, composition] = await Promise.all([
    tx.vaccinePackage.findMany({
      where: { id: { in: items.map((i) => i.packageId!).filter(Boolean) } },
      select: { id: true, name: true },
    }),
    tx.vaccinePackageItem.findMany({
      where: { versionId: { in: items.map((i) => i.packageVersionId!).filter(Boolean) } },
      select: { versionId: true, position: true, doses: true },
    }),
  ]);
  const item = new Map(items.map((i) => [i.id, i]));
  const name = new Map(packages.map((p) => [p.id, p.name]));
  const doses = new Map(composition.map((c) => [`${c.versionId}:${String(c.position)}`, c.doses]));
  for (const r of own) {
    const it = item.get(r.saleItemId);
    if (!it?.packageId || !it.packageVersionId) continue;
    out.set(r.id, {
      packageId: it.packageId,
      packageName: name.get(it.packageId) ?? '',
      position: r.packageItemPosition!,
      vaccineDoses: doses.get(`${it.packageVersionId}:${String(r.packageItemPosition)}`) ?? 1,
      listPrice: r.listPrice!.toFixed(2),
      allocatedAmount: r.allocatedAmount!.toFixed(2),
    });
  }
  return out;
}
