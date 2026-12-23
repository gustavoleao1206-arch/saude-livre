import { Injectable, Logger } from '@nestjs/common';
import {
  type ActiveStatus,
  type CatalogFacts,
  type CatalogMode,
  type CatalogPriceFact,
  type CatalogProductFact,
  type CatalogSourceState,
  type CatalogVaccineFact,
  type ImmunizerType,
  type VaccineCardGroup,
  type VaccineRoute,
  contractPriceFor,
  priceTableOn,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { priceTables, usableTables } from '../companies/contract-prices.js';
import { CONTRACT_SELECT, contractStates, inForceOn } from '../companies/contract-state.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { saleLotSplit } from '../sales/sale-availability.js';
import { pickCurrentPrices, PRICE_ORDER, PRICE_SELECT } from '../sales/sales-config.service.js';
import { expiredVialDoses, lotUnderRecall } from '../stock/lot-eligibility.js';
import { pendingDosesByVaccine } from '../stock/stock-pending-rules.js';
import { dateOf, todayIn, unitOf } from '../stock/stock-views.js';

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

/** O que a pessoa pode ver na unidade da consulta e nas outras (ADR-0060 §2.4). */
export interface CatalogScope {
  readonly unit: RequestAuth['units'][number];
  readonly mode: CatalogMode;
  /** Unidades com `stock.read` ou `sales.read`: a disponibilidade. A da consulta vem primeiro. */
  readonly stockUnits: RequestAuth['units'];
  /** Unidades com `sales.read` ou `stock.costs.read`: os preços. */
  readonly priceUnits: RequestAuth['units'];
  /** Unidades com `stock.costs.read`: custo e margem. Vazio no Atendimento. */
  readonly costUnitIds: readonly string[];
  /** Unidades com `stock.read`: os lotes. Vazio no Atendimento. */
  readonly lotUnitIds: readonly string[];
  /**
   * Unidades com `applications.read`: os envios, só em números. Vazio no Atendimento e quando a da consulta não está
   * entre elas: contar só as outras pareceria dizer que nesta não há erro.
   */
  readonly deliveryUnitIds: readonly string[];
}

/**
 * A unidade e o modo da consulta. Unidade sem acesso responde como inexistente. A Gestão pede `stock.read`: trocar o
 * botão na tela (ou o parâmetro no endereço) não dá acesso a ninguém.
 */
export function catalogScope(auth: RequestAuth, unitId: string, mode: CatalogMode): CatalogScope {
  const anyOf = (codes: readonly string[]) => (u: { id: string }) => codes.some((c) => hasAt(auth.grants, u.id, c));
  const unit = unitOf(auth, unitId);
  if (!unit || !anyOf(['stock.read', 'sales.read'])(unit))
    throw fieldError('unitId', 'Selecione uma unidade em que você pode consultar o catálogo');
  if (mode === 'management' && !hasAt(auth.grants, unit.id, 'stock.read'))
    throw new ProblemException('access.forbidden');
  const first = (units: RequestAuth['units']) =>
    [...units].sort((a, b) => Number(b.id === unit.id) - Number(a.id === unit.id) || a.name.localeCompare(b.name));
  const only = (code: string) => (mode === 'management' ? auth.units.filter(anyOf([code])).map((u) => u.id) : []);
  const deliveryUnitIds = only('applications.read');
  return {
    unit,
    mode,
    stockUnits: first(auth.units.filter(anyOf(['stock.read', 'sales.read']))),
    priceUnits: first(auth.units.filter(anyOf(['sales.read', 'stock.costs.read']))),
    costUnitIds: only('stock.costs.read'),
    lotUnitIds: only('stock.read'),
    deliveryUnitIds: deliveryUnitIds.includes(unit.id) ? deliveryUnitIds : [],
  };
}

/** A foto pela própria API, com o resumo no endereço (o cache do navegador troca junto com a foto). */
export const imageVersion = (sha256: string): string => sha256.slice(0, 16);
export const productImageUrl = (productId: string, sha256: string): string =>
  `/api/v1/catalog/products/${productId}/image?v=${imageVersion(sha256)}`;

const VACCINE_FACT_SELECT = {
  id: true,
  name: true,
  abbreviation: true,
  route: true,
  immunizerType: true,
  cardGroup: true,
  alsoCovers: true,
  sipniCode: true,
  status: true,
  version: true,
  updatedAt: true,
  aliases: { select: { alias: true }, orderBy: { aliasKey: 'asc' } },
  products: {
    select: {
      id: true,
      tradeName: true,
      manufacturer: true,
      anvisaRegistration: true,
      gtin: true,
      sipniCode: true,
      rndsManufacturerCode: true,
      ncm: true,
      dosesPerVial: true,
      vialsPerPack: true,
      status: true,
      version: true,
      updatedAt: true,
      image: { select: { sha256: true } },
      leaflet: { select: { productId: true } },
    },
  },
} as const satisfies Prisma.VaccineSelect;
type VaccineFactRow = Prisma.VaccineGetPayload<{ select: typeof VACCINE_FACT_SELECT }>;

const toProductFact = (p: VaccineFactRow['products'][number]): CatalogProductFact => ({
  id: p.id,
  tradeName: p.tradeName,
  manufacturer: p.manufacturer,
  anvisaRegistration: p.anvisaRegistration,
  gtin: p.gtin,
  sipniCode: p.sipniCode,
  rndsManufacturerCode: p.rndsManufacturerCode,
  ncm: p.ncm,
  dosesPerVial: p.dosesPerVial,
  vialsPerPack: p.vialsPerPack,
  imageUrl: p.image ? productImageUrl(p.id, p.image.sha256) : null,
  hasLeaflet: p.leaflet !== null,
  status: p.status as ActiveStatus,
  version: p.version,
  updatedAt: p.updatedAt.toISOString(),
});
const toVaccineFact = (v: VaccineFactRow): CatalogVaccineFact => ({
  id: v.id,
  name: v.name,
  abbreviation: v.abbreviation,
  route: v.route as VaccineRoute,
  immunizerType: v.immunizerType as ImmunizerType | null,
  cardGroup: v.cardGroup as VaccineCardGroup | null,
  alsoCovers: v.alsoCovers as VaccineCardGroup[],
  sipniCode: v.sipniCode,
  status: v.status as ActiveStatus,
  version: v.version,
  updatedAt: v.updatedAt.toISOString(),
  aliases: v.aliases.map((a) => a.alias),
  products: v.products.map(toProductFact),
});

/** Um lote com saldo, já dividido pela mesma partição da venda e da Central do estoque. */
export interface CatalogLotFact {
  readonly unitId: string;
  readonly productId: string;
  readonly lotId: string;
  readonly lotNumber: string;
  readonly expiresOn: string;
  readonly recalled: boolean;
  readonly physical: number;
  readonly reserved: number;
  readonly blocked: number;
  readonly expired: number;
  readonly available: number;
}

interface LotRow {
  unitId: string;
  productId: string;
  lotId: string;
  lotNumber: string;
  expiresOn: Date;
  onHand: number;
  reserved: number;
  blocked: number;
  expiredVialDoses: number;
  recalled: boolean;
}

export interface FactsOptions {
  readonly contractId?: string | undefined;
  /** Só estas vacinas (ficha e comparação). */
  readonly vaccineIds?: readonly string[];
}

/**
 * As leituras do catálogo (ADR-0060 §2.2 e §2.3): um número fixo de consultas por conjunto, nunca uma por linha, e cada
 * fonte na transação dela. A fonte que falha volta como `unavailable` e as outras seguem; a que a pessoa não pode ver,
 * como `restricted`. Só lê.
 */
@Injectable()
export class CatalogFactsService {
  private readonly logger = new Logger('Catalog');

  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  /** Uma fonte: o valor e como ela está. A recusa de regra (`ProblemException`) segue para quem pediu. */
  async source<T>(
    name: string,
    allowed: boolean,
    empty: T,
    read: () => Promise<T>,
  ): Promise<{ state: CatalogSourceState; value: T }> {
    if (!allowed) return { state: 'restricted', value: empty };
    try {
      return { state: 'ok', value: await read() };
    } catch (error) {
      if (error instanceof ProblemException) throw error;
      // Só o nome da fonte e o tipo do erro: a mensagem do banco pode trazer valores.
      this.logger.warn(`Fonte do catálogo indisponível: ${name} (${error instanceof Error ? error.name : 'erro'})`);
      return { state: 'unavailable', value: empty };
    }
  }

  readVaccines(scope: CatalogScope, vaccineIds?: readonly string[]): Promise<CatalogVaccineFact[]> {
    const where: Prisma.VaccineWhereInput = {
      ...(vaccineIds ? { id: { in: [...vaccineIds] } } : {}),
      ...(scope.mode === 'attendance' ? { status: 'active' } : {}),
    };
    return this.db.run(async (tx) =>
      (await tx.vaccine.findMany({ where, select: VACCINE_FACT_SELECT })).map(toVaccineFact),
    );
  }

  /** O catálogo inteiro da rede, sem unidade: para conferir cadastros parecidos. */
  readAllVaccines(): Promise<CatalogVaccineFact[]> {
    return this.db.run(async (tx) => (await tx.vaccine.findMany({ select: VACCINE_FACT_SELECT })).map(toVaccineFact));
  }

  /** Os lotes com saldo das unidades, divididos como a venda divide. */
  readLots(units: RequestAuth['units'], vaccineIds?: readonly string[]): Promise<CatalogLotFact[]> {
    const now = this.clock.now();
    const ids = vaccineIds ? [...vaccineIds] : null;
    const today = new Map(units.map((u) => [u.id, todayIn(u.timezone, now)]));
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<LotRow[]>`
        SELECT b.unit_id::text AS "unitId", p.id::text AS "productId", l.id::text AS "lotId", l.lot_number AS "lotNumber",
               l.expires_on AS "expiresOn", b.on_hand AS "onHand", b.reserved, b.blocked,
               vencido.doses AS "expiredVialDoses", ${lotUnderRecall} AS recalled
          FROM stock_balances b
          JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
          JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
          ${expiredVialDoses(now)}
         WHERE b.unit_id = ANY (${units.map((u) => u.id)}::uuid[]) AND b.on_hand > 0
           AND (${ids}::uuid[] IS NULL OR p.vaccine_id = ANY (${ids}::uuid[]))
         ORDER BY l.expires_on, l.lot_number, l.id`;
      return rows.map((row) => {
        const expiresOn = dateOf(row.expiresOn);
        const split = saleLotSplit({
          ...row,
          vaccineId: '',
          expired: expiresOn < today.get(row.unitId)!,
          sanitary: 0,
          ownReserved: 0,
        });
        return {
          unitId: row.unitId,
          productId: row.productId,
          lotId: row.lotId,
          lotNumber: row.lotNumber,
          expiresOn,
          recalled: row.recalled,
          physical: row.onHand,
          reserved: split.reserved,
          blocked: split.blocked + split.quarantine + split.recalled,
          expired: split.expired,
          available: split.available,
        };
      });
    });
  }

  /** As doses do saldo inicial ainda sem apresentação: unidade → vacina. */
  async readPending(unitIds: readonly string[]): Promise<Map<string, Map<string, number>>> {
    const rows = await this.db.run((tx) => pendingDosesByVaccine(tx, unitIds));
    const out = new Map(unitIds.map((id) => [id, new Map<string, number>()]));
    for (const row of rows) out.get(row.unitId)!.set(row.vaccineId, row.doses);
    return out;
  }

  /** O preço vigente das vacinas em cada unidade, pela mesma escolha da venda, e os preços com início no futuro. */
  readPrices(unitIds: readonly string[], vaccineIds?: readonly string[]) {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const rows = await tx.salePrice.findMany({
        where: {
          itemKind: 'vaccine',
          cancelledAt: null,
          OR: [{ unitId: { in: [...unitIds] } }, { unitId: null }],
          ...(vaccineIds ? { vaccineId: { in: [...vaccineIds] } } : {}),
        },
        orderBy: [...PRICE_ORDER],
        select: PRICE_SELECT,
      });
      const at = (unitId: string) => rows.filter((r) => r.unitId === null || r.unitId === unitId);
      return new Map(
        unitIds.map((unitId) => {
          const current = [...pickCurrentPrices(at(unitId).filter((r) => r.validFrom <= now)).values()];
          return [
            unitId,
            {
              current: new Map<string, CatalogPriceFact & { olderThanNetwork: boolean }>(
                current.map((p) => [
                  p.itemId,
                  {
                    amount: p.price,
                    source: p.source,
                    validFrom: p.validFrom.toISOString(),
                    olderThanNetwork: p.unitPriceOlderThanNetwork,
                  },
                ]),
              ),
              scheduled: at(unitId)
                .filter((r) => r.validFrom > now)
                .reverse()
                .map((r) => ({
                  vaccineId: r.vaccineId!,
                  amount: r.price.toFixed(2),
                  source: r.unitId ? ('unit' as const) : ('network' as const),
                  validFrom: r.validFrom.toISOString(),
                })),
            },
          ] as const;
        }),
      );
    });
  }

  /** Os contratos em vigor hoje nas unidades, com o preço das vacinas. */
  readContracts(units: RequestAuth['units'], filter: { vaccineId?: string; contractId?: string }) {
    const now = this.clock.now();
    const today = new Map(units.map((u) => [u.id, todayIn(u.timezone, now)]));
    return this.db.run(async (tx) => {
      const unitIds = units.map((u) => u.id);
      const attended = await tx.companyContractUnit.findMany({
        where: { unitId: { in: unitIds } },
        select: { contractId: true },
      });
      const contracts = await tx.companyContract.findMany({
        where: {
          status: 'active',
          OR: [{ unitId: { in: unitIds } }, { id: { in: attended.map((a) => a.contractId) } }],
          ...(filter.contractId ? { id: filter.contractId } : {}),
        },
        orderBy: { number: 'asc' },
        select: CONTRACT_SELECT,
      });
      const [companies, tables] = await Promise.all([
        tx.clientCompany.findMany({
          where: { id: { in: contracts.map((c) => c.companyId) } },
          select: { id: true, corporateName: true, tradeName: true },
        }),
        priceTables(tx, contracts),
      ]);
      const out = [];
      // Um contrato que atende duas unidades aparece em cada uma, com a tabela e o preço de lá.
      for (const unit of units) {
        const day = today.get(unit.id)!;
        const states = await contractStates(tx, contracts, () => day);
        for (const contract of contracts) {
          const state = states.get(contract.id)!;
          if (!state.unitIds.includes(unit.id) || !inForceOn(state, day)) continue;
          const table = priceTableOn(usableTables(tables.get(contract.id) ?? [], contract.status), day);
          const company = companies.find((x) => x.id === contract.companyId);
          out.push({
            id: contract.id,
            number: contract.number,
            unitId: unit.id,
            companyName: company?.tradeName ?? company?.corporateName ?? '',
            endsOn: state.values.endsOn ?? null,
            prices: new Map(
              (table?.items ?? [])
                .filter((i) => i.itemKind === 'vaccine' && (!filter.vaccineId || i.itemId === filter.vaccineId))
                .flatMap((i) => {
                  const price = contractPriceFor(table!.items, i, unit.id);
                  return price ? [[i.itemId, price.price] as const] : [];
                }),
            ),
          });
        }
      }
      return out.sort((a, b) => a.number - b.number);
    });
  }

  /** Quantos envios ao DataSUS estão com erro, por apresentação. Sem paciente e sem a mensagem do erro. */
  readFailedDeliveries(unitIds: readonly string[], vaccineIds?: readonly string[]): Promise<Map<string, number>> {
    const ids = vaccineIds ? [...vaccineIds] : null;
    return this.db.run(async (tx: TenantTransactionClient) => {
      const rows = await tx.$queryRaw<{ productId: string; total: number }[]>`
        SELECT a.product_id::text AS "productId", count(*)::int AS total
          FROM rnds_outbox o
          JOIN vaccine_applications a ON a.tenant_id = o.tenant_id AND a.id = o.application_id
         WHERE o.status = 'error' AND o.unit_id = ANY (${[...unitIds]}::uuid[])
           AND (${ids}::uuid[] IS NULL OR a.vaccine_id = ANY (${ids}::uuid[]))
         GROUP BY a.product_id`;
      return new Map(rows.map((r) => [r.productId, r.total]));
    });
  }

  /** Tudo o que a lista, os indicadores e o topo da ficha precisam, numa leitura por fonte. */
  async facts(auth: RequestAuth, scope: CatalogScope, options: FactsOptions = {}): Promise<CatalogFacts> {
    const { unit, mode, stockUnits, deliveryUnitIds } = scope;
    const { vaccineIds, contractId } = options;
    const vaccines = await this.readVaccines(scope, vaccineIds);
    const stock = await this.source(
      'estoque',
      true,
      { doses: new Map<string, Map<string, number>>(), pending: new Map<string, number>() },
      async () => {
        const lots = await this.readLots(stockUnits, vaccineIds);
        const doses = new Map(stockUnits.map((u) => [u.id, new Map<string, number>()]));
        for (const lot of lots) {
          const at = doses.get(lot.unitId)!;
          at.set(lot.productId, (at.get(lot.productId) ?? 0) + lot.available);
        }
        return { doses, pending: (await this.readPending([unit.id])).get(unit.id)! };
      },
    );
    const prices = await this.source<ReadonlyMap<string, CatalogPriceFact>>(
      'preços',
      contractId ? hasAt(auth.grants, unit.id, 'companies.read') : scope.priceUnits.some((u) => u.id === unit.id),
      new Map(),
      async () => {
        if (!contractId) return (await this.readPrices([unit.id], vaccineIds)).get(unit.id)!.current;
        const [contract] = await this.readContracts([unit], { contractId });
        if (!contract) throw fieldError('contractId', 'Selecione um contrato em vigor desta unidade');
        return new Map(
          [...contract.prices].map(([id, amount]) => [id, { amount, source: 'contract' as const, validFrom: null }]),
        );
      },
    );
    const deliveries = await this.source('envios', deliveryUnitIds.length > 0, new Map<string, number>(), () =>
      this.readFailedDeliveries(deliveryUnitIds, vaccineIds),
    );
    return {
      unitId: unit.id,
      mode,
      vaccines,
      units: stockUnits.map(({ id, name }) => ({ id, name })),
      sources: { stock: stock.state, prices: prices.state, deliveries: deliveries.state },
      doses: stock.value.doses,
      pendingDoses: stock.value.pending,
      prices: prices.value,
      failedDeliveries: deliveries.value,
    };
  }
}
