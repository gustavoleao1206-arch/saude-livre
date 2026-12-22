import { Injectable } from '@nestjs/common';
import {
  type ActiveStatus,
  normalizeCatalogName,
  type SaleCurrentPriceList,
  type SaleDiscountLimitList,
  type SaleDiscountLimitsUpdateRequestSchema,
  type SaleItemKind,
  type SalePriceCreateRequestSchema,
  type SalePriceEntry,
  type SalePriceHistoryPage,
  type SalePriceHistoryQuery,
  type SaleService,
  type SaleServiceCreateRequestSchema,
  type SaleServiceListQuerySchema,
  type SaleServicePage,
  type SaleServiceUpdateRequestSchema,
  type SalePriceTable,
  type SalePriceTableCatalog,
  type VaccineCardGroup,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf, diffFields } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { escapeLike } from '../../core/db/search.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitsWith } from '../purchases/purchase-rules.js';
import { discountLimitAt } from './sale-pricing.js';

export type SaleServiceCreateInput = z.output<typeof SaleServiceCreateRequestSchema>;
export type SaleServiceUpdateInput = z.output<typeof SaleServiceUpdateRequestSchema>;
export type SaleServiceListQueryParsed = z.output<typeof SaleServiceListQuerySchema>;
export type SalePriceCreateInput = z.output<typeof SalePriceCreateRequestSchema>;
export type SalePriceHistoryQueryParsed = SalePriceHistoryQuery & { limit: number };
export type SaleDiscountLimitsInput = z.output<typeof SaleDiscountLimitsUpdateRequestSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

type ServiceRow = Prisma.SaleServiceGetPayload<object>;
const toService = (row: ServiceRow): SaleService => ({
  id: row.id,
  name: row.name,
  description: row.description,
  status: row.status as ActiveStatus,
  version: row.version,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** Preço vigente de cada item numa unidade (2.4.2): o da unidade, se houver; senão, o da rede. */
export interface CurrentPrice {
  readonly itemKind: SaleItemKind;
  readonly itemId: string;
  readonly price: string;
  readonly source: 'unit' | 'network';
  readonly validFrom: Date;
  readonly unitPriceOlderThanNetwork: boolean;
}

interface PriceRow {
  readonly itemKind: string;
  readonly vaccineId: string | null;
  readonly serviceId: string | null;
  readonly packageId: string | null;
  readonly unitId: string | null;
  /** O `Prisma.Decimal` da linha; a escolha só lê o valor com duas casas. */
  readonly price: { toFixed(digits: number): string };
  readonly validFrom: Date;
}
export const PRICE_SELECT = {
  itemKind: true,
  vaccineId: true,
  serviceId: true,
  packageId: true,
  unitId: true,
  price: true,
  validFrom: true,
} as const satisfies Prisma.SalePriceSelect;
export const PRICE_ORDER = [
  { validFrom: 'desc' },
  { id: 'desc' },
] as const satisfies Prisma.SalePriceOrderByWithRelationInput[];

/**
 * Lê os preços vigentes de uma unidade (uso também pela venda, C-13). Sem trava: a confirmação da
 * venda confere de novo (`sale.price_changed`).
 */
export async function currentPrices(
  tx: TenantTransactionClient,
  unitId: string,
  now: Date,
): Promise<Map<string, CurrentPrice>> {
  const rows = await tx.salePrice.findMany({
    where: { validFrom: { lte: now }, cancelledAt: null, OR: [{ unitId }, { unitId: null }] },
    orderBy: [...PRICE_ORDER],
    select: PRICE_SELECT,
  });
  return pickCurrentPrices(rows);
}

/** A escolha do preço vigente: linhas já em vigor, de UMA unidade e da rede, da mais nova para a mais antiga. */
export function pickCurrentPrices(rows: readonly PriceRow[]): Map<string, CurrentPrice> {
  const network = new Map<string, PriceRow>();
  const unit = new Map<string, PriceRow>();
  for (const row of rows) {
    const key = `${row.itemKind}:${row.vaccineId ?? row.serviceId ?? row.packageId ?? ''}`;
    const target = row.unitId ? unit : network;
    if (!target.has(key)) target.set(key, row);
  }
  const out = new Map<string, CurrentPrice>();
  for (const key of new Set([...network.keys(), ...unit.keys()])) {
    const u = unit.get(key);
    const n = network.get(key);
    const chosen = (u ?? n)!;
    out.set(key, {
      itemKind: chosen.itemKind as SaleItemKind,
      itemId: (chosen.vaccineId ?? chosen.serviceId ?? chosen.packageId)!,
      price: chosen.price.toFixed(2),
      source: u ? 'unit' : 'network',
      validFrom: chosen.validFrom,
      unitPriceOlderThanNetwork: !!u && !!n && u.validFrom < n.validFrom,
    });
  }
  return out;
}

/**
 * (0.83.0, ADR-0062) A próxima troca do preço de cada item numa unidade: a MESMA escolha de `pickCurrentPrices`, feita
 * em cada instante em que começa um preço agendado. Assim um preço da rede agendado não troca nada numa unidade com
 * preço próprio. Basta partir do vigente de hoje (`current`, de `currentPrices`), porque a linha da unidade sempre vence
 * a da rede: as linhas antigas que perderam hoje não voltam a ganhar. `future` são as linhas não canceladas da unidade e
 * da rede que começam depois de agora, em `PRICE_ORDER`. Só conta o que muda o valor ou a origem: um preço agendado
 * igual ao de hoje não esconde a troca de verdade que vem depois.
 */
export function nextPriceChanges(
  current: ReadonlyMap<string, CurrentPrice>,
  future: readonly PriceRow[],
  unitId: string,
): Map<string, CurrentPrice> {
  const today: PriceRow[] = [...current.values()].map((p) => ({
    vaccineId: null,
    serviceId: null,
    packageId: null,
    ...itemColumn(p.itemKind, p.itemId),
    itemKind: p.itemKind,
    unitId: p.source === 'unit' ? unitId : null,
    price: { toFixed: () => p.price },
    validFrom: p.validFrom,
  }));
  const instants = [...new Set(future.map((r) => r.validFrom.getTime()))].sort((a, b) => a - b);
  const out = new Map<string, CurrentPrice>();
  for (const instant of instants) {
    const rows = [...future.filter((r) => r.validFrom.getTime() <= instant), ...today];
    for (const [key, next] of pickCurrentPrices(rows)) {
      if (out.has(key)) continue;
      const before = current.get(key);
      if (!before || before.price !== next.price || before.source !== next.source) out.set(key, next);
    }
  }
  return out;
}

export const priceKey = (itemKind: SaleItemKind, itemId: string): string => `${itemKind}:${itemId}`;

/** Coluna do item pelo tipo (vacina, serviço ou pacote, M09). */
export const itemColumn = (
  itemKind: SaleItemKind,
  itemId: string,
): { vaccineId: string } | { serviceId: string } | { packageId: string } =>
  itemKind === 'vaccine'
    ? { vaccineId: itemId }
    : itemKind === 'service'
      ? { serviceId: itemId }
      : { packageId: itemId };

/**
 * Configuração das vendas (Etapa 4a, C-12): serviços vendáveis, tabela de preços (rede e unidade) e
 * alçadas de desconto (decisões 1 e 2).
 */
@Injectable()
export class SalesConfigService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- serviços

  async listServices(auth: RequestAuth, query: SaleServiceListQueryParsed): Promise<SaleServicePage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('sale_services', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.SaleServiceWhereInput[] = [];
      if (query.status) filters.push({ status: query.status });
      if (query.q) {
        const key = normalizeCatalogName(query.q);
        if (key) filters.push({ nameKey: { contains: escapeLike(key) } });
      }
      if (after) filters.push({ OR: [{ nameKey: { gt: after.name } }, { nameKey: after.name, id: { gt: after.id } }] });
      const rows = await tx.saleService.findMany({
        where: { AND: filters },
        orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('sale_services', owner, { name: last.nameKey, id: last.id }),
      );
      return { items: page.items.map(toService), nextCursor: page.nextCursor };
    });
  }

  async getService(id: string): Promise<SaleService> {
    const row = await this.db.run((tx) => tx.saleService.findUnique({ where: { id } }));
    if (!row) throw new ProblemException('resource.not_found');
    return toService(row);
  }

  async createService(auth: RequestAuth, client: ClientInfo, input: SaleServiceCreateInput): Promise<SaleService> {
    return this.db.run(async (tx) => {
      let row: ServiceRow;
      try {
        row = await tx.saleService.create({
          data: {
            tenantId: auth.session.tenantId,
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            description: input.description,
            createdBy: auth.user.id,
            updatedBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('finance.name_duplicate');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'sale_service.created',
          entityType: 'sale_service',
          entityId: row.id,
          entityLabel: row.name,
          changes: { name: row.name },
        },
        tx,
      );
      return toService(row);
    });
  }

  async updateService(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: SaleServiceUpdateInput,
  ): Promise<SaleService> {
    return this.db.run(async (tx) => {
      // Trava antes de conferir a versão (revisão da 4a, D8): duas edições da mesma versão não passam juntas.
      await tx.$queryRaw`SELECT id FROM sale_services WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.saleService.findUnique({ where: { id } });
      if (!current) throw new ProblemException('resource.not_found');
      assertVersion(current, input.version);
      let row: ServiceRow;
      try {
        row = await tx.saleService.update({
          where: { id },
          data: {
            name: input.name,
            nameKey: normalizeCatalogName(input.name),
            description: input.description,
            version: { increment: 1 },
            updatedBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('finance.name_duplicate');
        throw error;
      }
      const changes = diffFields({ name: current.name }, { name: row.name });
      if (changes) {
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'sale_service.updated',
            entityType: 'sale_service',
            entityId: row.id,
            entityLabel: row.name,
            changes,
          },
          tx,
        );
      }
      return toService(row);
    });
  }

  async setServiceStatus(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    status: ActiveStatus,
  ): Promise<SaleService> {
    return this.db.run(async (tx) => {
      // Trava antes de conferir a versão (revisão da 4a, D8): duas edições da mesma versão não passam juntas.
      await tx.$queryRaw`SELECT id FROM sale_services WHERE id = ${id}::uuid FOR UPDATE`;
      const current = await tx.saleService.findUnique({ where: { id } });
      if (!current) throw new ProblemException('resource.not_found');
      assertVersion(current, version);
      const row = await tx.saleService.update({
        where: { id },
        data: { status, version: { increment: 1 }, updatedBy: auth.user.id },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: status === 'inactive' ? 'sale_service.deactivated' : 'sale_service.reactivated',
          entityType: 'sale_service',
          entityId: row.id,
          entityLabel: row.name,
        },
        tx,
      );
      return toService(row);
    });
  }

  // ---------------------------------------------------------------- preços (2.4.2)

  private assertReadableUnit(auth: RequestAuth, unitId: string): void {
    if (!unitsWith(auth.grants, auth.units, 'sales.read').includes(unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você consulta as vendas');
    }
  }

  async currentPriceList(auth: RequestAuth, unitId: string): Promise<SaleCurrentPriceList> {
    this.assertReadableUnit(auth, unitId);
    return this.db.run(async (tx) => {
      const prices = await currentPrices(tx, unitId, this.clock.now());
      const [vaccines, services, packages] = await Promise.all([
        tx.vaccine.findMany({ where: { status: 'active' }, select: { id: true, name: true } }),
        tx.saleService.findMany({ where: { status: 'active' }, select: { id: true, name: true } }),
        tx.vaccinePackage.findMany({ where: { status: 'active' }, select: { id: true, name: true } }),
      ]);
      const items = [
        ...vaccines.map((v) => ({ kind: 'vaccine' as const, ...v })),
        ...services.map((s) => ({ kind: 'service' as const, ...s })),
        ...packages.map((p) => ({ kind: 'package' as const, ...p })),
      ]
        .map((item) => ({ item, price: prices.get(priceKey(item.kind, item.id)) }))
        .filter((x): x is { item: (typeof x)['item']; price: CurrentPrice } => !!x.price)
        .sort((a, b) => a.item.name.localeCompare(b.item.name, 'pt-BR'));
      return {
        items: items.map(({ item, price }) => ({
          itemKind: item.kind,
          itemId: item.id,
          itemName: item.name,
          price: price.price,
          source: price.source,
          validFrom: price.validFrom.toISOString(),
          unitPriceOlderThanNetwork: price.unitPriceOlderThanNetwork,
        })),
        discountLimitPercent: await discountLimitAt(tx, auth, unitId),
      };
    });
  }

  /**
   * (0.83.0, ADR-0062) A tabela da tela de preços: o preço vigente vem de `currentPrices`, a mesma função da venda e do
   * caixa; a troca agendada, de `nextPriceChanges`. Entram os itens ativos com preço vigente ou agendado. Nas vacinas
   * vão também a sigla, os nomes alternativos e as apresentações ativas, para a busca da tela (nada de custo).
   */
  async priceTable(auth: RequestAuth, unitId: string): Promise<SalePriceTable> {
    this.assertReadableUnit(auth, unitId);
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const [current, future] = await Promise.all([
        currentPrices(tx, unitId, now),
        tx.salePrice.findMany({
          where: { validFrom: { gt: now }, cancelledAt: null, OR: [{ unitId }, { unitId: null }] },
          orderBy: [...PRICE_ORDER],
          select: PRICE_SELECT,
        }),
      ]);
      const scheduled = nextPriceChanges(current, future, unitId);
      const priced = (kind: SaleItemKind, id: string) =>
        current.has(priceKey(kind, id)) || scheduled.has(priceKey(kind, id));
      const [vaccines, services, packages] = await Promise.all([
        tx.vaccine.findMany({
          where: { status: 'active' },
          select: { id: true, name: true, abbreviation: true, cardGroup: true, sipniCode: true },
        }),
        tx.saleService.findMany({ where: { status: 'active' }, select: { id: true, name: true } }),
        tx.vaccinePackage.findMany({ where: { status: 'active' }, select: { id: true, name: true } }),
      ]);
      const vaccineIds = vaccines.filter((v) => priced('vaccine', v.id)).map((v) => v.id);
      const [aliases, products] = await Promise.all([
        tx.vaccineAlias.findMany({
          where: { vaccineId: { in: vaccineIds } },
          select: { vaccineId: true, alias: true },
          orderBy: [{ aliasKey: 'asc' }],
        }),
        tx.vaccineProduct.findMany({
          where: { vaccineId: { in: vaccineIds }, status: 'active' },
          select: {
            vaccineId: true,
            tradeName: true,
            manufacturer: true,
            gtin: true,
            anvisaRegistration: true,
            sipniCode: true,
          },
          orderBy: [{ tradeName: 'asc' }, { id: 'asc' }],
        }),
      ]);
      const catalogOf = (v: (typeof vaccines)[number]): SalePriceTableCatalog => ({
        abbreviation: v.abbreviation,
        aliases: aliases.filter((a) => a.vaccineId === v.id).map((a) => a.alias),
        cardGroup: v.cardGroup as VaccineCardGroup | null,
        sipniCode: v.sipniCode,
        products: products
          .filter((p) => p.vaccineId === v.id)
          .map(({ vaccineId: _, ...p }) => ({ ...p, anvisaRegistration: p.anvisaRegistration.trim() })),
      });
      const items = [
        ...vaccines.map((v) => ({ kind: 'vaccine' as const, id: v.id, name: v.name, catalog: catalogOf(v) })),
        ...services.map((s) => ({ kind: 'service' as const, id: s.id, name: s.name, catalog: null })),
        ...packages.map((p) => ({ kind: 'package' as const, id: p.id, name: p.name, catalog: null })),
      ]
        .filter((item) => priced(item.kind, item.id))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      const value = (p: CurrentPrice) => ({ price: p.price, source: p.source, validFrom: p.validFrom.toISOString() });
      return {
        unitId,
        evaluatedAt: now.toISOString(),
        items: items.map((item) => {
          const inEffect = current.get(priceKey(item.kind, item.id));
          const next = scheduled.get(priceKey(item.kind, item.id));
          return {
            itemKind: item.kind,
            itemId: item.id,
            itemName: item.name,
            current: inEffect
              ? { ...value(inEffect), unitPriceOlderThanNetwork: inEffect.unitPriceOlderThanNetwork }
              : null,
            scheduled: next ? value(next) : null,
            catalog: item.catalog,
          };
        }),
      };
    });
  }

  async priceHistory(auth: RequestAuth, query: SalePriceHistoryQueryParsed): Promise<SalePriceHistoryPage> {
    const network = networkPermissions(auth.grants).includes('sales.read');
    const readable = unitsWith(auth.grants, auth.units, 'sales.read');
    const allowed = network ? auth.units.some((u) => u.id === query.unitId) : readable.includes(query.unitId ?? '');
    if (query.unitId && !allowed) {
      throw fieldError('unitId', 'Selecione uma unidade em que você consulta as vendas');
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('sale_price_history', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const unitFilter: Prisma.SalePriceWhereInput = query.unitId
        ? { OR: [{ unitId: query.unitId }, { unitId: null }] }
        : network
          ? {}
          : { OR: [{ unitId: null }, { unitId: { in: readable } }] };
      const rows = await tx.salePrice.findMany({
        where: {
          itemKind: query.itemKind,
          ...itemColumn(query.itemKind, query.itemId),
          ...unitFilter,
          ...(after ? { id: { lt: after.id } } : {}),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('sale_price_history', owner, { name: last.id, id: last.id }),
      );
      return { items: await this.toPriceEntries(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  private async toPriceEntries(
    tx: TenantTransactionClient,
    rows: Prisma.SalePriceGetPayload<object>[],
  ): Promise<SalePriceEntry[]> {
    const [units, users] = await Promise.all([
      tx.unit.findMany({ select: { id: true, name: true } }),
      tx.user.findMany({
        where: {
          id: { in: [...new Set(rows.flatMap((r) => [r.createdBy, ...(r.cancelledBy ? [r.cancelledBy] : [])]))] },
        },
        select: { id: true, name: true },
      }),
    ]);
    const unit = new Map(units.map((u) => [u.id, u.name]));
    const user = new Map(users.map((u) => [u.id, u.name]));
    return rows.map((r) => ({
      id: r.id,
      itemKind: r.itemKind as SaleItemKind,
      itemId: (r.vaccineId ?? r.serviceId ?? r.packageId)!,
      unitId: r.unitId,
      unitName: r.unitId ? (unit.get(r.unitId) ?? null) : null,
      price: r.price.toFixed(2),
      validFrom: r.validFrom.toISOString(),
      created: { at: r.createdAt.toISOString(), userId: r.createdBy, name: user.get(r.createdBy) ?? '' },
      cancelled:
        r.cancelledAt && r.cancelledBy
          ? { at: r.cancelledAt.toISOString(), userId: r.cancelledBy, name: user.get(r.cancelledBy) ?? '' }
          : null,
    }));
  }

  async getPrice(id: string): Promise<SalePriceEntry> {
    return this.db.run(async (tx) => {
      const row = await tx.salePrice.findUnique({ where: { id } });
      if (!row) throw new ProblemException('resource.not_found');
      return (await this.toPriceEntries(tx, [row]))[0]!;
    });
  }

  /** Preço novo por inclusão (decisão 1): da rede ou da unidade, com vigência a partir de agora ou depois. */
  async createPrice(auth: RequestAuth, client: ClientInfo, input: SalePriceCreateInput): Promise<SalePriceEntry> {
    const now = this.clock.now();
    const validFrom = input.validFrom ? new Date(input.validFrom) : now;
    if (validFrom.getTime() < now.getTime() - 60_000) {
      throw fieldError('validFrom', 'A vigência começa agora ou depois (nunca retroativa)');
    }
    return this.db.run(async (tx) => {
      const select = { name: true, status: true } as const;
      const item =
        input.itemKind === 'vaccine'
          ? await tx.vaccine.findUnique({ where: { id: input.itemId }, select })
          : input.itemKind === 'service'
            ? await tx.saleService.findUnique({ where: { id: input.itemId }, select })
            : await tx.vaccinePackage.findUnique({ where: { id: input.itemId }, select });
      if (!item || item.status !== 'active') {
        throw fieldError('itemId', 'Selecione uma vacina, um serviço ou um pacote ativo');
      }
      if (input.unitId) {
        const unit = await tx.unit.findUnique({ where: { id: input.unitId }, select: { status: true } });
        if (!unit || unit.status !== 'active') throw fieldError('unitId', 'Selecione uma unidade ativa');
      }
      let row: Prisma.SalePriceGetPayload<object>;
      try {
        row = await tx.salePrice.create({
          data: {
            tenantId: auth.session.tenantId,
            itemKind: input.itemKind,
            vaccineId: null,
            serviceId: null,
            packageId: null,
            ...itemColumn(input.itemKind, input.itemId),
            unitId: input.unitId,
            price: input.price,
            validFrom,
            createdBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw fieldError('validFrom', 'Já há um preço com esta vigência');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          ...(input.unitId ? { unitId: input.unitId, unitName: null } : {}),
          action: 'sale_price.created',
          entityType: 'sale_price',
          entityId: row.id,
          entityLabel: item.name,
          changes: {
            itemKind: input.itemKind,
            itemId: input.itemId,
            unitId: input.unitId,
            price: row.price.toFixed(2),
            validFrom: validFrom.toISOString(),
          },
        },
        tx,
      );
      return (await this.toPriceEntries(tx, [row]))[0]!;
    });
  }

  /**
   * Cancela o preço agendado (0.23.0, C-23, G7): só antes da vigência; a linha fica com a marca e sai da
   * venda. Repetir devolve o mesmo preço.
   */
  async cancelPrice(auth: RequestAuth, client: ClientInfo, id: string): Promise<SalePriceEntry> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sale_prices WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.salePrice.findUnique({ where: { id } });
      if (!row) throw new ProblemException('resource.not_found');
      if (row.cancelledAt) return (await this.toPriceEntries(tx, [row]))[0]!;
      if (row.validFrom.getTime() <= now.getTime()) throw new ProblemException('sale.price_in_effect');
      const cancelled = await tx.salePrice.update({
        where: { id },
        data: { cancelledAt: now, cancelledBy: auth.user.id },
      });
      const itemId = (row.vaccineId ?? row.serviceId ?? row.packageId)!;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          ...(row.unitId ? { unitId: row.unitId, unitName: null } : {}),
          action: 'sale_price.cancelled',
          entityType: 'sale_price',
          entityId: row.id,
          entityLabel: null,
          changes: {
            itemKind: row.itemKind,
            itemId,
            unitId: row.unitId,
            price: row.price.toFixed(2),
            validFrom: row.validFrom.toISOString(),
          },
        },
        tx,
      );
      return (await this.toPriceEntries(tx, [cancelled]))[0]!;
    });
  }

  // ---------------------------------------------------------------- alçadas de desconto (decisão 2)

  async discountLimits(): Promise<SaleDiscountLimitList> {
    return this.db.run(async (tx) => {
      const roles = await tx.role.findMany({
        where: { permissions: { some: { permissionCode: { in: ['sales.write', 'sales.approve'] } } } },
        select: { id: true, name: true, scope: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      const limits = new Map(
        (await tx.saleDiscountLimit.findMany()).map((l) => [l.roleId, l.maxPercent.toFixed(2)] as const),
      );
      return {
        items: roles.map((r) => ({
          roleId: r.id,
          roleName: r.name,
          scope: r.scope as 'network' | 'unit',
          configured: limits.has(r.id),
          maxPercent: limits.get(r.id) ?? null,
        })),
      };
    });
  }

  async updateDiscountLimits(
    auth: RequestAuth,
    client: ClientInfo,
    input: SaleDiscountLimitsInput,
  ): Promise<SaleDiscountLimitList> {
    await this.db.run(async (tx) => {
      const sellers = new Set(
        (
          await tx.role.findMany({
            where: { permissions: { some: { permissionCode: { in: ['sales.write', 'sales.approve'] } } } },
            select: { id: true },
          })
        ).map((r) => r.id),
      );
      input.limits.forEach((limit, i) => {
        if (!sellers.has(limit.roleId)) {
          throw fieldError(`limits.${String(i)}.roleId`, 'Este papel não vende nem aprova vendas');
        }
      });
      await tx.$executeRaw`SELECT role_id FROM sale_discount_limits FOR UPDATE`;
      const keep = input.limits.map((l) => l.roleId);
      await tx.saleDiscountLimit.deleteMany({ where: { roleId: { notIn: keep } } });
      for (const limit of input.limits) {
        await tx.saleDiscountLimit.upsert({
          where: { tenantId_roleId: { tenantId: auth.session.tenantId, roleId: limit.roleId } },
          create: {
            tenantId: auth.session.tenantId,
            roleId: limit.roleId,
            maxPercent: limit.maxPercent,
            updatedBy: auth.user.id,
          },
          update: { maxPercent: limit.maxPercent, updatedBy: auth.user.id },
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'sale_discount_limit.updated',
          entityType: 'settings',
          entityLabel: 'Alçadas de desconto',
          changes: { limits: input.limits.map((l) => ({ roleId: l.roleId, maxPercent: l.maxPercent })) },
        },
        tx,
      );
    });
    return this.discountLimits();
  }
}
