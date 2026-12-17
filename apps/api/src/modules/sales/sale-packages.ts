import {
  centsToMoney,
  type DoseEntitlement,
  localDateTimeOf,
  moneyToCents,
  PACKAGE_DOSE_OVERDUE_DAYS,
  PACKAGE_STALLED_DAYS,
  packageAllocationCents,
  packageDueDates,
  packageUsableUntil,
  type SalesAlert,
} from '@sl/contracts';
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
  code: 'package.inactive' | 'package.vaccine_without_price' | 'package.term_missing' | 'validation_failed',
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

const invalidComposition =
  'Confira a composição do pacote. Todas as vacinas precisam estar ativas e ter linha do cartão.';

/**
 * O preço pode continuar vigente depois que uma vacina foi desativada ou perdeu sua linha do cartão.
 * Na venda, lê as composições de uma vez e mantém o cadastro estável até o fim da transação.
 * Só devolve versões completas e aptas. Não altera as doses de contratos existentes.
 */
async function eligibleCompositions(tx: TenantTransactionClient, versions: Map<string, string>) {
  const rows = await tx.$queryRaw<{ versionId: string; vaccineId: string; eligible: boolean }[]>`
    SELECT i.version_id AS "versionId", v.id AS "vaccineId",
           (v.status = 'active' AND v.card_group IS NOT NULL) AS eligible
      FROM vaccine_package_items i
      JOIN vaccines v ON v.tenant_id = i.tenant_id AND v.id = i.vaccine_id
     WHERE i.version_id = ANY (${[...versions.values()]}::uuid[])
     ORDER BY v.id FOR SHARE OF v`;
  const result = new Map<string, string[]>();
  const invalid = new Set<string>();
  for (const row of rows) {
    if (!row.eligible) invalid.add(row.versionId);
    const ids = result.get(row.versionId) ?? [];
    ids.push(row.vaccineId);
    result.set(row.versionId, ids);
  }
  for (const id of invalid) result.delete(id);
  return result;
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
  const compositions = await eligibleCompositions(tx, versions);
  const active = new Set(packages.filter((p) => p.status === 'active').map((p) => p.id));
  return items.map((item, i) => {
    if (item.itemKind !== 'package') return null;
    if (!active.has(item.itemId)) throw itemProblem('package.inactive', i, 'Selecione um pacote ativo');
    if (!termId) throw itemProblem('package.term_missing', i, 'Não há termo do pacote publicado');
    const versionId = versions.get(item.itemId);
    const vaccines = versionId && compositions.get(versionId);
    if (!versionId || !vaccines) throw itemProblem('validation_failed', i, invalidComposition);
    if (vaccines.some((id) => !prices.has(priceKey('vaccine', id)))) {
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
  if (
    !termId ||
    !own.every(
      (i) =>
        active.has(i.packageId!) && versions.get(i.packageId!) === i.packageVersionId && termId === i.packageTermId,
    )
  )
    return false;
  const compositions = await eligibleCompositions(tx, versions);
  if (own.some((i) => !compositions.has(i.packageVersionId!))) {
    throw new ProblemException('sale.price_changed', { detail: invalidComposition });
  }
  return true;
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
  /** Dia da confirmação no fuso da unidade da venda: o prazo de uso (Q2) conta a partir dele. */
  confirmedOn: string,
): Promise<Prisma.DoseEntitlementCreateManyInput[]> {
  const [composition, version] = await Promise.all([
    tx.vaccinePackageItem.findMany({
      where: { versionId: item.packageVersionId! },
      orderBy: { position: 'asc' },
    }),
    tx.vaccinePackageVersion.findUniqueOrThrow({
      where: { id: item.packageVersionId! },
      select: { usageMonths: true },
    }),
  ]);
  const until = packageUsableUntil(confirmedOn, version.usageMonths);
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
    // As condições da data da venda (Q2): o prazo fica na dose; mudar a versão depois não o altera.
    usableUntil: until ? new Date(`${until}T00:00:00Z`) : null,
  }));
}

const OPEN = ['pending', 'scheduled', 'reserved'];

/** Data (AAAA-MM-DD) de uma coluna DATE. */
const isoDate = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);

/** Situação de uso de uma dose numa unidade (M09, Q1 e Q2). */
export interface DoseUse {
  readonly isPackage: boolean;
  /**
   * Vendida nesta unidade ou noutra do mesmo CNPJ da venda (a avulsa em qualquer uma, a de pacote nas que a versão
   * autoriza). Com a chave da rede ligada (M10c, ADR-0030), também nas de outro CNPJ.
   */
  readonly allowedHere: boolean;
  readonly usableUntil: string | null;
}

/**
 * Onde e até quando cada dose pode ser usada (Q1, Q2): a venda continua da unidade de origem; a dose avulsa vale em
 * qualquer unidade do mesmo CNPJ da venda (M10-2) e a de pacote nas que a versão vendida autoriza. Entre CNPJs, só com a
 * chave da rede ligada (M10c, ADR-0030), que é a mesma regra da guarda do banco da dose do agendamento.
 */
export async function doseUseAt(
  tx: TenantTransactionClient,
  entitlementIds: readonly string[],
  unitId: string,
): Promise<Map<string, DoseUse>> {
  if (entitlementIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<{ id: string; isPackage: boolean; allowedHere: boolean; usableUntil: Date | null }[]>`
    SELECT e.id, (i.item_kind = 'package') AS "isPackage",
           (e.sold_unit_id = ${unitId}::uuid
             OR ((u.legal_entity_id = s.legal_entity_id OR intercompany_enabled(e.tenant_id))
                 AND (i.item_kind <> 'package' OR ${unitId}::uuid = ANY (v.unit_ids)))) IS TRUE AS "allowedHere",
           e.usable_until AS "usableUntil"
      FROM dose_entitlements e
      JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
      JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
      JOIN units u ON u.tenant_id = e.tenant_id AND u.id = ${unitId}::uuid
      LEFT JOIN vaccine_package_versions v ON v.tenant_id = i.tenant_id AND v.id = i.package_version_id
     WHERE e.id = ANY (${[...entitlementIds]}::uuid[])`;
  return new Map(
    rows.map((r) => [
      r.id,
      { isPackage: r.isPackage, allowedHere: r.allowedHere, usableUntil: isoDate(r.usableUntil) },
    ]),
  );
}

/**
 * Doses das pessoas vendidas em outra unidade e que valem nesta: a de pacote nas unidades autorizadas do mesmo CNPJ
 * (M09, Q1) e a avulsa em qualquer unidade do mesmo CNPJ (M10, decisão M10-2). Entram na lista da unidade com a pessoa
 * escolhida, para as unidades verem o mesmo saldo.
 */
export async function dosesUsableAt(
  tx: TenantTransactionClient,
  unitId: string,
  personIds: readonly string[],
): Promise<string[]> {
  if (personIds.length === 0) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT e.id
      FROM dose_entitlements e
      JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
      LEFT JOIN vaccine_package_versions v ON v.tenant_id = i.tenant_id AND v.id = i.package_version_id
      JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
      JOIN units u ON u.tenant_id = e.tenant_id AND u.id = ${unitId}::uuid
     WHERE e.beneficiary_person_id = ANY (${[...personIds]}::uuid[]) AND e.sold_unit_id <> ${unitId}::uuid
       AND (u.legal_entity_id = s.legal_entity_id OR intercompany_enabled(e.tenant_id))
       AND (i.item_kind <> 'package' OR ${unitId}::uuid = ANY (v.unit_ids))`;
  return rows.map((r) => r.id);
}

/** Prazo vencido (Q2): o dia de uso é o último; depois dele, a dose não é aplicada nem agendada. */
export const pastUsableUntil = (usableUntil: string | null, day: string): boolean =>
  usableUntil !== null && day > usableUntil;

interface PackageItemTimeline {
  readonly saleId: string;
  readonly saleNumber: number | null;
  readonly packageId: string;
  readonly packageName: string;
  /** A última atividade do pacote: a aplicação mais recente ou, sem nenhuma, a confirmação da venda. */
  readonly lastActivity: Date;
  readonly doses: readonly {
    readonly id: string;
    readonly status: string;
    readonly position: number;
    readonly vaccineDoses: number;
    readonly dueAt: string;
    readonly usableUntil: string | null;
    readonly expired: boolean;
  }[];
}

const OPEN_STATUSES = OPEN;

/** Doses de cada item de pacote com a previsão (`packageDueDates`) e a última atividade. */
async function timelines(
  tx: TenantTransactionClient,
  itemIds: readonly string[],
  now: Date,
): Promise<Map<string, PackageItemTimeline>> {
  const out = new Map<string, PackageItemTimeline>();
  if (itemIds.length === 0) return out;
  const [items, doses] = await Promise.all([
    tx.saleItem.findMany({
      where: { id: { in: [...itemIds] }, itemKind: 'package' },
      select: {
        id: true,
        saleId: true,
        packageId: true,
        packageVersionId: true,
        sale: { select: { number: true, confirmedAt: true, createdAt: true, unitId: true } },
      },
    }),
    tx.doseEntitlement.findMany({
      where: { saleItemId: { in: [...itemIds] }, packageItemPosition: { not: null } },
      select: {
        id: true,
        saleItemId: true,
        status: true,
        packageItemPosition: true,
        doseIndex: true,
        usableUntil: true,
      },
      orderBy: [{ packageItemPosition: 'asc' }, { doseIndex: 'asc' }],
    }),
  ]);
  const [composition, applications, packages, units] = await Promise.all([
    tx.vaccinePackageItem.findMany({
      where: { versionId: { in: [...new Set(items.map((i) => i.packageVersionId!))] } },
      select: { versionId: true, position: true, doses: true, intervalDays: true },
    }),
    // Um item pode ter 200 doses. Passe os itens em um só parâmetro, sem expandir a lista de doses.
    tx.$queryRaw<{ entitlementId: string; appliedAt: Date }[]>`
      SELECT a.entitlement_id AS "entitlementId", a.applied_at AS "appliedAt"
      FROM vaccine_applications a
      JOIN dose_entitlements d ON d.tenant_id = a.tenant_id AND d.id = a.entitlement_id
      WHERE a.reversed_at IS NULL AND d.sale_item_id = ANY(${[...itemIds]}::uuid[])
        AND d.package_item_position IS NOT NULL`,
    tx.vaccinePackage.findMany({
      where: { id: { in: [...new Set(items.map((i) => i.packageId!))] } },
      select: { id: true, name: true },
    }),
    tx.unit.findMany({
      where: { id: { in: [...new Set(items.map((i) => i.sale.unitId))] } },
      select: { id: true, timezone: true },
    }),
  ]);
  const dayByUnit = new Map(units.map((u) => [u.id, localDateTimeOf(now, u.timezone).date]));
  const step = new Map(composition.map((c) => [`${c.versionId}:${String(c.position)}`, c]));
  const applied = new Map(applications.map((a) => [a.entitlementId, a.appliedAt]));
  const name = new Map(packages.map((p) => [p.id, p.name]));
  const byItem = new Map<string, typeof doses>();
  for (const dose of doses) {
    const group = byItem.get(dose.saleItemId) ?? [];
    group.push(dose);
    byItem.set(dose.saleItemId, group);
  }
  for (const item of items) {
    const own = byItem.get(item.id) ?? [];
    const soldAt = item.sale.confirmedAt ?? item.sale.createdAt;
    // O prazo vence no fuso da unidade da venda.
    const today = dayByUnit.get(item.sale.unitId) ?? localDateTimeOf(now, 'America/Sao_Paulo').date;
    const timing = own.map((d) => {
      const c = step.get(`${item.packageVersionId!}:${String(d.packageItemPosition)}`);
      return {
        position: d.packageItemPosition!,
        doseIndex: d.doseIndex,
        intervalDays: c?.intervalDays ?? null,
        appliedAt: applied.get(d.id)?.toISOString() ?? null,
      };
    });
    const due = packageDueDates(soldAt.toISOString(), timing);
    const lastApplied = own
      .map((d) => applied.get(d.id))
      .filter((x): x is Date => !!x)
      .reduce<Date>((a, b) => (b > a ? b : a), soldAt);
    out.set(item.id, {
      saleId: item.saleId,
      saleNumber: item.sale.number,
      packageId: item.packageId!,
      packageName: name.get(item.packageId!) ?? '',
      lastActivity: lastApplied,
      doses: own.map((d, i) => ({
        id: d.id,
        status: d.status,
        position: d.packageItemPosition!,
        vaccineDoses: step.get(`${item.packageVersionId!}:${String(d.packageItemPosition)}`)?.doses ?? 1,
        dueAt: due[i]!,
        usableUntil: isoDate(d.usableUntil),
        expired: OPEN.includes(d.status) && pastUsableUntil(isoDate(d.usableUntil), today),
      })),
    });
  }
  return out;
}

/** Agenda de retorno para indicadores agregados, sem depender dos preços de registros antigos. */
export async function packageDueById(
  tx: TenantTransactionClient,
  rows: readonly { saleItemId: string }[],
  now: Date,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const ids = [...new Set(rows.map((r) => r.saleItemId))];
  const lines = await timelines(tx, ids, now);
  for (const line of lines.values()) {
    for (const d of line.doses) result.set(d.id, d.dueAt);
  }
  return result;
}

/** Dose de pacote na visão do direito de dose: o pacote, a posição da vacina, as doses dela, os valores e a previsão. */
export async function packageDoses(
  tx: TenantTransactionClient,
  rows: readonly {
    id: string;
    saleItemId: string;
    packageItemPosition: number | null;
    listPrice: { toFixed(d: number): string } | null;
    allocatedAmount: { toFixed(d: number): string } | null;
  }[],
  now: Date,
): Promise<Map<string, NonNullable<DoseEntitlement['package']>>> {
  const out = new Map<string, NonNullable<DoseEntitlement['package']>>();
  const own = rows.filter((r) => r.packageItemPosition !== null);
  const lines = await timelines(tx, [...new Set(own.map((r) => r.saleItemId))], now);
  for (const r of own) {
    const line = lines.get(r.saleItemId);
    const dose = line?.doses.find((d) => d.id === r.id);
    if (!line || !dose) continue;
    out.set(r.id, {
      packageId: line.packageId,
      packageName: line.packageName,
      position: dose.position,
      vaccineDoses: dose.vaccineDoses,
      listPrice: r.listPrice!.toFixed(2),
      allocatedAmount: r.allocatedAmount!.toFixed(2),
      dueAt: dose.dueAt,
      usableUntil: dose.usableUntil,
      expired: dose.expired,
    });
  }
  return out;
}

/**
 * Alertas do pacote na unidade (P3; M09 3.5): dose a aplicar com a previsão vencida há mais de 30 dias e pacote parado
 * (dose a aplicar e nenhuma aplicação há mais de 90 dias). Com prazo de uso (Q2): pacote vencido com dose a devolver
 * pelo cancelamento (P4), no lugar do atraso. Um alerta por item, sem o nome da pessoa.
 */
export async function packageAlerts(tx: TenantTransactionClient, unitId: string, now: Date): Promise<SalesAlert[]> {
  const open = await tx.doseEntitlement.findMany({
    where: { soldUnitId: unitId, packageItemPosition: { not: null }, status: { in: OPEN_STATUSES } },
    select: { saleItemId: true },
    distinct: ['saleItemId'],
    take: 500,
  });
  const lines = await timelines(
    tx,
    open.map((o) => o.saleItemId),
    now,
  );
  const DAY_MS = 24 * 60 * 60 * 1000;
  const out: SalesAlert[] = [];
  for (const line of lines.values()) {
    const sale = `Venda ${String(line.saleNumber ?? '')}`;
    const expired = line.doses.filter((d) => d.expired);
    if (expired.length) {
      out.push({
        kind: 'package_expired',
        unitId,
        refId: line.saleId,
        message: `${sale}: prazo de uso do ${line.packageName} vencido com ${String(expired.length)} dose(s) a devolver pelo cancelamento`,
        createdAt: `${expired[0]!.usableUntil!}T00:00:00.000Z`,
      });
    }
    const late = line.doses
      .filter((d) => OPEN_STATUSES.includes(d.status) && !d.expired)
      .map((d) => Date.parse(d.dueAt))
      .filter((due) => now.getTime() - due > PACKAGE_DOSE_OVERDUE_DAYS * DAY_MS)
      .sort((a, b) => a - b);
    if (late.length) {
      out.push({
        kind: 'package_dose_overdue',
        unitId,
        refId: line.saleId,
        message: `${sale}: dose do ${line.packageName} atrasada há mais de ${String(PACKAGE_DOSE_OVERDUE_DAYS)} dias`,
        createdAt: new Date(late[0]!).toISOString(),
      });
    }
    const usable = line.doses.some((d) => OPEN_STATUSES.includes(d.status) && !d.expired);
    if (usable && now.getTime() - line.lastActivity.getTime() > PACKAGE_STALLED_DAYS * DAY_MS) {
      out.push({
        kind: 'package_stalled',
        unitId,
        refId: line.saleId,
        message: `${sale}: ${line.packageName} sem aplicação há mais de ${String(PACKAGE_STALLED_DAYS)} dias`,
        createdAt: line.lastActivity.toISOString(),
      });
    }
  }
  return out;
}
