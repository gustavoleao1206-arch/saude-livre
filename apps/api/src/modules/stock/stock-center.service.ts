import { expiredDosesByLot } from './lot-eligibility.js';
import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  coverageDaysOf,
  expiryBandOf,
  expiryRiskOf,
  moneyToCents,
  splitDoses,
  STOCK_CENTER_RULES,
  STOCK_EXPIRY_BANDS,
  stockLevelOf,
  ticksToUnitPrice,
  unitPriceToTicks,
  type StockBlockOrigin,
  type StockCenter,
  type StockWorkspace,
  type StockCenterLot,
  type StockCenterLotList,
  type StockCenterLotsQueryParsed,
  type StockCenterQueryParsed,
  type StockCenterRow,
  type StockExpiryBand,
  type StockFlag,
  type StockLotOriginKind,
} from '@sl/contracts';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { type CurrentPrice, currentPrices, priceKey } from '../sales/sales-config.service.js';
import { requireUnit } from './stock-reads.service.js';
import { dateOf, daysBetween, LOT_SELECT, type LotRow, todayIn, toLotRef, userNames } from './stock-views.js';

const DAY_MS = 86_400_000;
/** Pedidos de compra que ainda vão chegar. */
const OPEN_ORDER_STATUSES = ['approved', 'sent', 'partially_received'];
/** Transferências que ainda pedem ação de alguém. */
const OPEN_TRANSFER_STATUSES = ['requested', 'in_transit', 'discrepancy'];

interface Scope {
  readonly units: readonly AccessibleUnit[];
  readonly financial: boolean;
  readonly now: Date;
  readonly since: Date;
  readonly periodDays: number;
  readonly today: string;
  readonly from: string;
}

/** Saldo de um lote numa unidade, já com a situação de cada dose. */
interface LotBalance {
  readonly unitId: string;
  readonly lot: LotRow;
  readonly onHand: number;
  readonly reservedRaw: number;
  readonly blockedRaw: number;
  readonly daysToExpiry: number;
  readonly available: number;
  readonly reserved: number;
  readonly quarantine: number;
  readonly expired: number;
}

/** Origem conhecida do lote (o recebimento mais recente que o trouxe). */
interface LotOrigin {
  readonly receiptId: string;
  readonly unitId: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly invoiceNumber: number;
  readonly invoiceKey: string;
  readonly issuedOn: Date;
  readonly receivedAt: Date;
  readonly receivedBy: string;
}

/** Acumulador de uma linha unidade × vacina. */
interface RowAcc {
  unitId: string | null;
  unitName: string;
  vaccineId: string;
  vaccineName: string;
  manufacturers: Set<string>;
  suppliers: Map<string, string>;
  physical: number;
  available: number;
  reserved: number;
  quarantine: number;
  expired: number;
  /** (0.57.0) Doses com cadastro pendente: no físico e no valor, fora do disponível. */
  pendingRegistration: number;
  inTransit: number;
  transferRequested: number;
  onOrder: number;
  minimum: number | null;
  ideal: number | null;
  maximum: number | null;
  outflow: number;
  lossDoses: number;
  /** Soma de todas as variações do físico desde o início do período (para o físico do início). */
  deltaSince: number;
  nextExpiry: StockCenterRow['nextExpiry'];
  lastOutflowAt: Date | null;
  lastEntryAt: Date | null;
  // dinheiro (centavos e décimos de milésimo)
  costCents: bigint;
  knownCostDoses: number;
  unknownCostDoses: number;
  usable: number;
  usableKnownCostCents: bigint;
  usableKnownCostDoses: number;
  quarantineCostCents: bigint;
  expiredCostCents: bigint;
  pendingCostCents: bigint;
  reservedCostCents: bigint;
  expiringCostCents: bigint;
  lossCostCents: bigint;
  priceCents: bigint | null;
  /** No consolidado: as unidades têm preços diferentes (ou só algumas têm preço). */
  priceMixed: boolean;
  /** No consolidado: quantas linhas de unidade já entraram. */
  merged: number;
  /** Valor de venda das doses usáveis (preço vigente de cada unidade). */
  saleCents: bigint;
  lastCostTicks: bigint | null;
}

const newAcc = (unitId: string | null, unitName: string, vaccineId: string, vaccineName: string): RowAcc => ({
  unitId,
  unitName,
  vaccineId,
  vaccineName,
  manufacturers: new Set(),
  suppliers: new Map(),
  physical: 0,
  available: 0,
  reserved: 0,
  quarantine: 0,
  expired: 0,
  pendingRegistration: 0,
  inTransit: 0,
  transferRequested: 0,
  onOrder: 0,
  minimum: null,
  ideal: null,
  maximum: null,
  outflow: 0,
  lossDoses: 0,
  deltaSince: 0,
  nextExpiry: null,
  lastOutflowAt: null,
  lastEntryAt: null,
  costCents: 0n,
  knownCostDoses: 0,
  unknownCostDoses: 0,
  usable: 0,
  usableKnownCostCents: 0n,
  usableKnownCostDoses: 0,
  quarantineCostCents: 0n,
  expiredCostCents: 0n,
  pendingCostCents: 0n,
  reservedCostCents: 0n,
  expiringCostCents: 0n,
  lossCostCents: 0n,
  priceCents: null,
  priceMixed: false,
  merged: 0,
  saleCents: 0n,
  lastCostTicks: null,
});

/** doses × custo por dose (décimos de milésimo) → centavos, arredondado. */
const valueCents = (doses: number, ticks: bigint): bigint => (BigInt(doses) * ticks + 50n) / 100n;

/** O custo pendente é arredondado por unidade e vacina em pendingByUnitVaccine.
 * Cada origem leva a diferença dos acumulados, sem perder nem duplicar centavos. */
export function pendingCostShares() {
  const totals = new Map<string, bigint>();
  return (group: string, ticks: bigint): bigint => {
    const before = totals.get(group) ?? 0n;
    const after = before + ticks;
    totals.set(group, after);
    return (after + 50n) / 100n - (before + 50n) / 100n;
  };
}

const money = (cents: bigint): string => centsToMoney(cents < 0n ? 0n : cents);
const signedMoney = (cents: bigint): string => (cents < 0n ? `-${centsToMoney(-cents)}` : centsToMoney(cents));
const oneDecimal = (value: number): number => Math.round(value * 10) / 10;
const pct = (part: bigint, whole: bigint): number | null =>
  whole > 0n ? oneDecimal(Number((part * 10_000n) / whole) / 100) : null;
const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const later = (a: Date | null, b: Date | null): Date | null => (!a ? b : !b ? a : a > b ? a : b);

/**
 * Central do estoque (ADR-0045, etapa 1): uma leitura que junta o saldo, o razão, o trânsito, as compras em aberto,
 * o custo de cada lote e o preço de venda vigente. Só leitura; `stock.read` em cada unidade consultada, e os valores
 * em dinheiro só com `stock.costs.read` em todas elas.
 */
@Injectable()
export class StockCenterService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  private scope(auth: RequestAuth, unitId: string | undefined, periodDays: string): Scope {
    const now = this.clock.now();
    let units: AccessibleUnit[];
    if (unitId) units = [requireUnit(auth, unitId, 'stock.read')];
    else {
      units = auth.units
        .filter((u) => hasAt(auth.grants, u.id, 'stock.read'))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      if (units.length === 0) throw new ProblemException('access.forbidden');
    }
    const days = Number(periodDays);
    const since = new Date(now.getTime() - days * DAY_MS);
    const timezone = units[0]!.timezone;
    return {
      units,
      financial: units.every((u) => hasAt(auth.grants, u.id, 'stock.costs.read')),
      now,
      since,
      periodDays: days,
      today: todayIn(timezone, now),
      from: todayIn(timezone, since),
    };
  }

  // ------------------------------------------------------------------ leituras de apoio

  private async lotBalances(tx: TenantTransactionClient, scope: Scope): Promise<LotBalance[]> {
    const unitIds = scope.units.map((u) => u.id);
    const rows = await tx.stockBalance.findMany({
      where: { unitId: { in: unitIds }, onHand: { gt: 0 } },
      select: { unitId: true, onHand: true, reserved: true, blocked: true, lot: { select: LOT_SELECT } },
      orderBy: [{ lot: { expiresOn: 'asc' } }, { lotId: 'asc' }],
    });
    const todayOf = new Map(scope.units.map((u) => [u.id, todayIn(u.timezone, scope.now)]));
    const expiredOf = await expiredDosesByLot(tx, unitIds, scope.now);
    return rows.map((r) => {
      const daysToExpiry = daysBetween(todayOf.get(r.unitId) ?? scope.today, dateOf(r.lot.expiresOn));
      const split = splitDoses({
        onHand: r.onHand,
        reserved: r.reserved,
        blocked: r.blocked,
        expired: daysToExpiry < 0,
        expiredVialDoses: expiredOf(r.unitId, r.lot.id),
      });
      return {
        unitId: r.unitId,
        lot: r.lot,
        onHand: r.onHand,
        reservedRaw: r.reserved,
        blockedRaw: r.blocked,
        daysToExpiry,
        ...split,
      };
    });
  }

  /**
   * Custo por dose de cada lote (décimos de milésimo): a média ponderada dos recebimentos não estornados que o trouxeram;
   * sem recebimento, o custo informado no saldo inicial aprovado. Lote sem nenhum dos dois fica sem custo.
   */
  private async lotCosts(tx: TenantTransactionClient, lots: readonly LotRow[]): Promise<Map<string, bigint>> {
    const costs = new Map<string, bigint>();
    if (lots.length === 0) return costs;
    const ids = [...new Set(lots.map((l) => l.id))];
    const received = await tx.stockReceiptItemLot.findMany({
      where: { lotId: { in: ids }, receiptItem: { receipt: { reversedAt: null } } },
      select: { lotId: true, doses: true, receiptItem: { select: { unitCostPerDose: true } } },
    });
    const sums = new Map<string, { ticks: bigint; doses: bigint }>();
    for (const r of received) {
      const s = sums.get(r.lotId) ?? { ticks: 0n, doses: 0n };
      s.ticks += BigInt(r.doses) * unitPriceToTicks(r.receiptItem.unitCostPerDose.toFixed(4));
      s.doses += BigInt(r.doses);
      sums.set(r.lotId, s);
    }
    for (const [lotId, s] of sums) if (s.doses > 0n) costs.set(lotId, (s.ticks + s.doses / 2n) / s.doses);
    const missing = lots.filter((l) => !costs.has(l.id));
    if (missing.length > 0) {
      const openings = await tx.stockRequest.findMany({
        // (0.57.0) O cadastro pendente completado leva o custo do pendente para o lote real.
        where: { kind: { in: ['opening', 'pending_completion'] }, status: 'approved' },
        select: { lines: true },
        orderBy: { decidedAt: 'desc' },
      });
      const wanted = new Map(missing.map((l) => [`${l.product.id}:${l.lotNumber}`, l.id]));
      for (const o of openings) {
        const lines = Array.isArray(o.lines) ? (o.lines as Record<string, unknown>[]) : [];
        for (const line of lines) {
          const lotId = wanted.get(`${String(line.productId)}:${String(line.lotNumber)}`);
          const cost = line.unitCostPerDose;
          if (!lotId || costs.has(lotId) || typeof cost !== 'string' || cost === '') continue;
          costs.set(lotId, unitPriceToTicks(Number(cost).toFixed(4)));
        }
      }
    }
    return costs;
  }

  /** O recebimento mais recente (não estornado) de cada lote: fornecedor, nota e quem recebeu. */
  private async lotOrigins(tx: TenantTransactionClient, lotIds: readonly string[]): Promise<Map<string, LotOrigin>> {
    const out = new Map<string, LotOrigin>();
    if (lotIds.length === 0) return out;
    const rows = await tx.stockReceiptItemLot.findMany({
      where: { lotId: { in: [...new Set(lotIds)] }, receiptItem: { receipt: { reversedAt: null } } },
      select: {
        lotId: true,
        receiptItem: {
          select: {
            receipt: {
              select: {
                id: true,
                unitId: true,
                supplierId: true,
                invoiceNumber: true,
                invoiceKey: true,
                issuedOn: true,
                receivedAt: true,
                receivedBy: true,
                supplier: { select: { corporateName: true, tradeName: true } },
              },
            },
          },
        },
      },
    });
    for (const r of rows) {
      const rc = r.receiptItem.receipt;
      const current = out.get(r.lotId);
      if (current && current.receivedAt >= rc.receivedAt) continue;
      out.set(r.lotId, {
        receiptId: rc.id,
        unitId: rc.unitId,
        supplierId: rc.supplierId,
        supplierName: rc.supplier.tradeName ?? rc.supplier.corporateName,
        invoiceNumber: rc.invoiceNumber,
        invoiceKey: rc.invoiceKey,
        issuedOn: rc.issuedOn,
        receivedAt: rc.receivedAt,
        receivedBy: rc.receivedBy,
      });
    }
    return out;
  }

  /** Custo por dose do último recebimento de cada vacina (na rede, sem bonificação). */
  private async lastCosts(
    tx: TenantTransactionClient,
    vaccineIds: readonly string[],
    allowedUnits: string[],
  ): Promise<Map<string, bigint>> {
    const out = new Map<string, bigint>();
    if (vaccineIds.length === 0) return out;
    const rows = await tx.$queryRaw<{ vaccine_id: string; cost: string }[]>`
      SELECT DISTINCT ON (p.vaccine_id) p.vaccine_id::text AS vaccine_id, ri.unit_cost_per_dose::text AS cost
        FROM stock_receipt_items ri
        JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
        JOIN vaccine_products p ON p.tenant_id = ri.tenant_id AND p.id = ri.product_id
       WHERE p.vaccine_id = ANY(${[...new Set(vaccineIds)]}::uuid[]) AND r.reversed_at IS NULL AND NOT ri.is_bonus AND r.unit_id = ANY(${allowedUnits}::uuid[])
       ORDER BY p.vaccine_id, r.received_at DESC, ri.id DESC`;
    for (const r of rows) out.set(r.vaccine_id, unitPriceToTicks(Number(r.cost).toFixed(4)));
    return out;
  }

  /** Movimentos do período por unidade × lote × tipo, e as datas da última saída e da última entrada. */
  private async ledger(tx: TenantTransactionClient, scope: Scope) {
    const unitIds = scope.units.map((u) => u.id);
    const period = await tx.stockMovement.groupBy({
      by: ['unitId', 'lotId', 'kind'],
      where: { unitId: { in: unitIds }, recordedAt: { gte: scope.since } },
      _sum: { onHandDelta: true },
    });
    const lastOut = await tx.stockMovement.groupBy({
      by: ['unitId', 'lotId'],
      where: { unitId: { in: unitIds }, kind: 'consume' },
      _max: { recordedAt: true },
    });
    const lastIn = await tx.stockMovement.groupBy({
      by: ['unitId', 'lotId'],
      where: { unitId: { in: unitIds }, kind: { in: ['entry', 'opening', 'transfer_in'] } },
      _max: { recordedAt: true },
    });
    return { period, lastOut, lastIn };
  }

  private async lotsByIds(tx: TenantTransactionClient, ids: readonly string[]): Promise<Map<string, LotRow>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.stockLot.findMany({ where: { id: { in: [...new Set(ids)] } }, select: LOT_SELECT });
    return new Map(rows.map((l) => [l.id, l]));
  }

  // ------------------------------------------------------------------ central

  /** Projeção da mesma posição de estoque. Sem uma consulta por vacina ou por lote. */
  private async details(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    scope: Scope,
    balances: LotBalance[],
    costs: Map<string, bigint>,
  ): Promise<StockWorkspace> {
    const units = auth.units
      .filter((u) => hasAt(auth.grants, u.id, 'stock.read'))
      .map(({ id, name }) => ({ id, name }));
    const catalog = await tx.vaccine.findMany({
      where: { status: 'active' },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const products = await tx.vaccineProduct.findMany({
      where: { OR: [{ status: 'active' }, { id: { in: [...new Set(balances.map((b) => b.lot.product.id))] } }] },
      select: {
        id: true,
        vaccineId: true,
        tradeName: true,
        manufacturer: true,
        gtin: true,
        dosesPerVial: true,
        vialsPerPack: true,
        supplierCodes: { select: { code: true } },
      },
    });
    const today = new Map(scope.units.map((u) => [u.id, todayIn(u.timezone, scope.now)]));
    const pending = await tx.stockPendingItem.findMany({
      where: { unitId: { in: [...today.keys()] }, dosesRemaining: { gt: 0 } },
      select: {
        id: true,
        unitId: true,
        vaccineId: true,
        lotNumber: true,
        expiresOn: true,
        dosesRemaining: true,
        unitCostPerDose: scope.financial,
      },
      orderBy: { id: 'asc' },
    });
    const share = pendingCostShares();
    return {
      units,
      catalog,
      products: products.map(({ supplierCodes, ...p }) => ({ ...p, codes: supplierCodes.map((c) => c.code) })),
      lots: balances.map((b) => {
        const ticks = costs.get(b.lot.id);
        return {
          unitId: b.unitId,
          lot: toLotRef(b.lot),
          physical: b.onHand,
          available: b.available,
          reserved: b.reserved,
          quarantine: b.quarantine,
          expired: b.expired,
          daysToExpiry: b.daysToExpiry,
          money: scope.financial
            ? {
                costValue: ticks === undefined ? null : money(valueCents(b.onHand, ticks)),
                unitCost: ticks === undefined ? null : ticksToUnitPrice(ticks),
              }
            : null,
        };
      }),
      pending: pending.map((p) => {
        const expiresOn = p.expiresOn ? dateOf(p.expiresOn) : null;
        return {
          id: p.id,
          unitId: p.unitId,
          vaccineId: p.vaccineId,
          lotNumber: p.lotNumber,
          expiresOn,
          daysToExpiry: expiresOn ? daysBetween(today.get(p.unitId)!, expiresOn) : null,
          doses: p.dosesRemaining,
          money: scope.financial
            ? {
                costValue:
                  p.unitCostPerDose === null || p.unitCostPerDose === undefined
                    ? null
                    : money(
                        share(
                          `${p.unitId}:${p.vaccineId}`,
                          BigInt(p.dosesRemaining) * unitPriceToTicks(p.unitCostPerDose.toFixed(4)),
                        ),
                      ),
              }
            : null,
        };
      }),
    };
  }

  async center(auth: RequestAuth, query: StockCenterQueryParsed): Promise<StockCenter> {
    const scope = this.scope(auth, query.unitId, query.periodDays);
    const unitIds = scope.units.map((u) => u.id);
    const unitName = new Map(scope.units.map((u) => [u.id, u.name]));
    return this.db.run(
      async (tx) => {
        const balances = await this.lotBalances(tx, scope);
        const minimums = await tx.stockMinimum.findMany({
          where: { unitId: { in: unitIds } },
          select: {
            unitId: true,
            vaccineId: true,
            minDoses: true,
            idealDoses: true,
            maxDoses: true,
            vaccine: { select: { name: true } },
          },
        });
        const { period, lastOut, lastIn } = await this.ledger(tx, scope);
        const inTransit = await tx.stockTransferLine.findMany({
          where: { transfer: { status: 'in_transit', toUnitId: { in: unitIds } } },
          select: { lotId: true, dosesSent: true, dosesReceived: true, transfer: { select: { toUnitId: true } } },
        });
        const requested = await tx.stockTransferItem.findMany({
          where: { transfer: { status: 'requested', fromUnitId: { in: unitIds } } },
          select: { doses: true, productId: true, transfer: { select: { fromUnitId: true } } },
        });
        const requestedProducts = new Map(
          (
            await tx.vaccineProduct.findMany({
              where: { id: { in: [...new Set(requested.map((r) => r.productId))] } },
              select: { id: true, vaccineId: true, vaccine: { select: { name: true } } },
            })
          ).map((p) => [p.id, p]),
        );
        const pendingTransfers = await tx.stockTransfer.count({
          where: {
            status: { in: OPEN_TRANSFER_STATUSES },
            OR: [{ fromUnitId: { in: unitIds } }, { toUnitId: { in: unitIds } }],
          },
        });
        const orders = await tx.purchaseOrder.findMany({
          where: { unitId: { in: unitIds }, status: { in: OPEN_ORDER_STATUSES } },
          select: {
            unitId: true,
            items: {
              select: {
                id: true,
                doses: true,
                product: { select: { vaccineId: true, vaccine: { select: { name: true } } } },
              },
            },
          },
        });
        const received = await this.receivedByOrderItem(
          tx,
          orders.flatMap((o) => o.items.map((i) => i.id)),
        );
        const activeVaccines = await tx.vaccine.count({ where: { status: 'active' } });

        // Lotes que aparecem só no razão (zerados hoje) ou no trânsito: vacina de cada um.
        const knownLots = new Map(balances.map((b) => [b.lot.id, b.lot]));
        const extraIds = [
          ...period.map((p) => p.lotId),
          ...lastOut.map((p) => p.lotId),
          ...lastIn.map((p) => p.lotId),
          ...inTransit.map((t) => t.lotId),
        ].filter((id) => !knownLots.has(id));
        for (const [id, lot] of await this.lotsByIds(tx, extraIds)) knownLots.set(id, lot);

        const lossLots = period
          .filter((p) => p.kind === 'loss')
          .map((p) => knownLots.get(p.lotId))
          .filter((l): l is LotRow => !!l);
        const costs = scope.financial
          ? await this.lotCosts(tx, [...balances.map((b) => b.lot), ...lossLots])
          : new Map<string, bigint>();
        const origins = await this.lotOrigins(
          tx,
          balances.map((b) => b.lot.id),
        );
        const prices = new Map<string, Map<string, CurrentPrice>>();
        if (scope.financial) for (const u of scope.units) prices.set(u.id, await currentPrices(tx, u.id, scope.now));
        const priceOf = (unitId: string, vaccineId: string): bigint | null => {
          const price = prices.get(unitId)?.get(priceKey('vaccine', vaccineId));
          return price ? moneyToCents(price.price) : null;
        };

        // ---- linhas por unidade × vacina
        const rows = new Map<string, RowAcc>();
        const accOf = (unitId: string, vaccineId: string, vaccineName: string): RowAcc => {
          const key = `${unitId}:${vaccineId}`;
          let acc = rows.get(key);
          if (!acc) {
            acc = newAcc(unitId, unitName.get(unitId) ?? '', vaccineId, vaccineName);
            rows.set(key, acc);
          }
          return acc;
        };
        const expiringDays = STOCK_CENTER_RULES.expiringDays;
        const bands = new Map<StockExpiryBand, { doses: number; lots: number; cost: bigint; sale: bigint }>(
          STOCK_EXPIRY_BANDS.map((b) => [b, { doses: 0, lots: 0, cost: 0n, sale: 0n }]),
        );
        let unpricedDoses = 0;
        let grossProfitCents = 0n;
        let grossSaleCents = 0n;
        for (const b of balances) {
          const acc = accOf(b.unitId, b.lot.product.vaccine.id, b.lot.product.vaccine.name);
          acc.manufacturers.add(b.lot.product.manufacturer);
          const origin = origins.get(b.lot.id);
          if (origin) acc.suppliers.set(origin.supplierId, origin.supplierName);
          acc.physical += b.onHand;
          acc.available += b.available;
          acc.reserved += b.reserved;
          acc.quarantine += b.quarantine;
          acc.expired += b.expired;
          const usable = b.available + b.reserved;
          acc.usable += usable;
          if (
            b.onHand > b.expired &&
            b.daysToExpiry >= 0 &&
            (acc.nextExpiry === null || b.daysToExpiry < acc.nextExpiry.daysToExpiry)
          ) {
            acc.nextExpiry = {
              lotId: b.lot.id,
              lotNumber: b.lot.lotNumber,
              expiresOn: dateOf(b.lot.expiresOn),
              daysToExpiry: b.daysToExpiry,
              doses: b.onHand - b.expired,
            };
          }
          const band = bands.get(expiryBandOf(b.daysToExpiry))!;
          band.doses += b.onHand;
          band.lots += 1;
          if (!scope.financial) continue;
          const priceCents = priceOf(b.unitId, b.lot.product.vaccine.id);
          if (priceCents === null) unpricedDoses += usable;
          else {
            band.sale += BigInt(usable) * priceCents;
            acc.saleCents += BigInt(usable) * priceCents;
          }
          const ticks = costs.get(b.lot.id);
          if (ticks === undefined) {
            acc.unknownCostDoses += b.onHand;
            continue;
          }
          const cost = valueCents(b.onHand, ticks);
          acc.costCents += cost;
          acc.knownCostDoses += b.onHand;
          acc.quarantineCostCents += valueCents(b.quarantine, ticks);
          acc.expiredCostCents += valueCents(b.expired, ticks);
          acc.reservedCostCents += valueCents(b.reserved, ticks);
          if (b.daysToExpiry >= 0 && b.daysToExpiry <= expiringDays)
            acc.expiringCostCents += valueCents(b.onHand - b.expired, ticks);
          band.cost += cost;
          acc.usableKnownCostCents += valueCents(usable, ticks);
          acc.usableKnownCostDoses += usable;
          if (priceCents !== null && usable > 0) {
            grossSaleCents += BigInt(usable) * priceCents;
            grossProfitCents += BigInt(usable) * priceCents - valueCents(usable, ticks);
          }
        }
        // (0.57.0) O cadastro pendente: no físico e no valor da unidade, numa coluna própria (bloqueado: não é lote, não
        // está disponível nem entra nas faixas de validade).
        const pending = await pendingByUnitVaccine(tx, unitIds, scope.since);
        for (const p of pending) {
          const acc = accOf(p.unitId, p.vaccineId, p.vaccineName);
          acc.deltaSince += p.deltaSince;
          if (p.doses === 0) continue;
          acc.physical += p.doses;
          acc.pendingRegistration += p.doses;
          if (!scope.financial) continue;
          acc.unknownCostDoses += p.unknownCostDoses;
          acc.knownCostDoses += p.doses - p.unknownCostDoses;
          acc.costCents += p.costCents;
          acc.pendingCostCents += p.costCents;
        }
        for (const m of minimums) {
          const acc = accOf(m.unitId, m.vaccineId, m.vaccine.name);
          acc.minimum = m.minDoses;
          acc.ideal = m.idealDoses;
          acc.maximum = m.maxDoses;
        }
        for (const p of period) {
          const lot = knownLots.get(p.lotId);
          if (!lot) continue;
          const delta = p._sum.onHandDelta ?? 0;
          const acc = accOf(p.unitId, lot.product.vaccine.id, lot.product.vaccine.name);
          acc.deltaSince += delta;
          if (p.kind === 'consume' || p.kind === 'application_reversal') acc.outflow -= delta;
          if (p.kind === 'loss') {
            acc.lossDoses -= delta;
            const ticks = costs.get(p.lotId);
            if (ticks !== undefined) acc.lossCostCents += valueCents(-delta, ticks);
          }
        }
        for (const m of lastOut) {
          const lot = knownLots.get(m.lotId);
          if (!lot) continue;
          const acc = rows.get(`${m.unitId}:${lot.product.vaccine.id}`);
          if (acc) acc.lastOutflowAt = later(acc.lastOutflowAt, m._max.recordedAt);
        }
        for (const m of lastIn) {
          const lot = knownLots.get(m.lotId);
          if (!lot) continue;
          const acc = rows.get(`${m.unitId}:${lot.product.vaccine.id}`);
          if (acc) acc.lastEntryAt = later(acc.lastEntryAt, m._max.recordedAt);
        }
        for (const t of inTransit) {
          const lot = knownLots.get(t.lotId);
          if (!lot) continue;
          accOf(t.transfer.toUnitId, lot.product.vaccine.id, lot.product.vaccine.name).inTransit +=
            t.dosesSent - (t.dosesReceived ?? 0);
        }
        for (const r of requested) {
          const product = requestedProducts.get(r.productId);
          if (!product) continue;
          accOf(r.transfer.fromUnitId, product.vaccineId, product.vaccine.name).transferRequested += r.doses;
        }
        let pendingPurchaseOrders = 0;
        let pendingPurchaseDoses = 0;
        for (const o of orders) {
          let open = 0;
          for (const item of o.items) {
            const missing = Math.max(0, item.doses - (received.get(item.id) ?? 0));
            if (missing === 0) continue;
            open += missing;
            accOf(o.unitId, item.product.vaccineId, item.product.vaccine.name).onOrder += missing;
          }
          if (open > 0) {
            pendingPurchaseOrders += 1;
            pendingPurchaseDoses += open;
          }
        }
        // Preço vigente e último custo da vacina (rede).
        if (scope.financial) {
          for (const acc of rows.values()) acc.priceCents = priceOf(acc.unitId!, acc.vaccineId);
          const last = await this.lastCosts(
            tx,
            [...rows.values()].map((r) => r.vaccineId),
            auth.units
              .filter((u) => hasAt(auth.grants, u.id, 'stock.read') && hasAt(auth.grants, u.id, 'stock.costs.read'))
              .map((u) => u.id),
          );
          for (const acc of rows.values()) acc.lastCostTicks = last.get(acc.vaccineId) ?? null;
        }

        const unitRows = [...rows.values()].sort(
          (a, b) =>
            a.vaccineName.localeCompare(b.vaccineName, 'pt-BR') || a.unitName.localeCompare(b.unitName, 'pt-BR'),
        );
        const finished = unitRows.map((acc) => this.finish(acc, scope));

        // ---- consolidado por vacina (mais de uma unidade)
        let vaccines: StockCenterRow[] = [];
        if (scope.units.length > 1) {
          const byVaccine = new Map<string, RowAcc>();
          for (const acc of unitRows) {
            const v = byVaccine.get(acc.vaccineId) ?? newAcc(null, 'Todas as unidades', acc.vaccineId, acc.vaccineName);
            mergeInto(v, acc);
            byVaccine.set(acc.vaccineId, v);
          }
          vaccines = [...byVaccine.values()].map((acc) => this.finish(acc, scope));
        }

        // ---- indicadores
        const levelCount = (level: string) => finished.filter((r) => r.level === level).length;
        const sum = (pick: (r: RowAcc) => number) => unitRows.reduce((s, r) => s + pick(r), 0);
        const sumBig = (pick: (r: RowAcc) => bigint) => unitRows.reduce((s, r) => s + pick(r), 0n);
        const outflowTotal = sum((r) => r.outflow);
        const lossTotal = sum((r) => r.lossDoses);
        const availableTotal = sum((r) => r.available);
        const physicalTotal = sum((r) => r.physical);
        const startPhysical = physicalTotal - sum((r) => r.deltaSince);
        const averagePhysical = (startPhysical + physicalTotal) / 2;
        const expiringSoon = balances
          .filter((b) => b.daysToExpiry >= 0 && b.daysToExpiry <= expiringDays)
          .reduce((s, b) => s + b.onHand - b.expired, 0);
        const noMovementRows = finished.filter((r) => r.flags.includes('no_movement'));
        const ruptureLimit = addDays(scope.today, STOCK_CENTER_RULES.ruptureSoonDays);
        const outflowByVaccine = new Map<
          string,
          { vaccineId: string; vaccineName: string; doses: number; physical: number }
        >();
        for (const r of unitRows) {
          const v = outflowByVaccine.get(r.vaccineId) ?? {
            vaccineId: r.vaccineId,
            vaccineName: r.vaccineName,
            doses: 0,
            physical: 0,
          };
          v.doses += r.outflow;
          v.physical += r.physical;
          outflowByVaccine.set(r.vaccineId, v);
        }
        const ranked = [...outflowByVaccine.values()];
        const topOutflow = ranked
          .filter((v) => v.doses > 0)
          .sort((a, b) => b.doses - a.doses || a.vaccineName.localeCompare(b.vaccineName, 'pt-BR'))
          .slice(0, 5)
          .map(({ vaccineId, vaccineName, doses }) => ({ vaccineId, vaccineName, doses }));
        const bottomOutflow = ranked
          .filter((v) => v.physical > 0)
          .sort((a, b) => a.doses - b.doses || a.vaccineName.localeCompare(b.vaccineName, 'pt-BR'))
          .slice(0, 5)
          .map(({ vaccineId, vaccineName, doses }) => ({ vaccineId, vaccineName, doses }));
        const immobilizedCents =
          sumBig((r) => r.quarantineCostCents + r.expiredCostCents + r.pendingCostCents) +
          unitRows.filter((r) => r.physical > 0 && r.outflow <= 0).reduce((s, r) => s + r.usableKnownCostCents, 0n);

        const kpis: StockCenter['kpis'] = {
          quantity: {
            vaccines: activeVaccines,
            physical: physicalTotal,
            available: availableTotal,
            reserved: sum((r) => r.reserved),
            quarantine: sum((r) => r.quarantine),
            inTransit: sum((r) => r.inTransit),
            expired: sum((r) => r.expired),
            pendingRegistration: sum((r) => r.pendingRegistration),
            expiringSoon,
            out: levelCount('out'),
            critical: levelCount('critical'),
            low: levelCount('low'),
            excess: levelCount('excess'),
          },
          money: scope.financial
            ? {
                costValue: money(sumBig((r) => r.costCents)),
                saleValue: money([...bands.values()].reduce((s, b) => s + b.sale, 0n)),
                immobilizedValue: money(immobilizedCents),
                grossProfit: signedMoney(grossProfitCents),
                weightedMarginPct: pct(grossProfitCents, grossSaleCents),
                contributionMarginPct: null,
                reservedValue: money(sumBig((r) => r.reservedCostCents)),
                expiringValue: money(sumBig((r) => r.expiringCostCents)),
                quarantineValue: money(sumBig((r) => r.quarantineCostCents)),
                expiredValue: money(sumBig((r) => r.expiredCostCents)),
                lossValue: money(sumBig((r) => r.lossCostCents)),
                unknownCostDoses: sum((r) => r.unknownCostDoses),
                unpricedDoses,
              }
            : null,
          management: {
            turnover: averagePhysical > 0 ? oneDecimal(outflowTotal / averagePhysical) : null,
            coverageDays: coverageDaysOf(availableTotal, outflowTotal / scope.periodDays),
            ruptureSoon: finished.filter(
              (r) => r.outflowDoses > 0 && (r.available === 0 || (r.ruptureOn !== null && r.ruptureOn <= ruptureLimit)),
            ).length,
            topOutflow,
            bottomOutflow,
            noMovement: noMovementRows.length,
            pendingPurchaseOrders,
            pendingPurchaseDoses,
            pendingTransfers,
            lossDoses: lossTotal,
            lossIndexPct:
              outflowTotal + lossTotal > 0 ? oneDecimal((lossTotal / (outflowTotal + lossTotal)) * 100) : null,
          },
        };

        const units: StockCenter['units'] = scope.units.map((u) => {
          const mine = unitRows.filter((r) => r.unitId === u.id);
          const mineFinished = finished.filter((r) => r.unitId === u.id);
          const s = (pick: (r: RowAcc) => number) => mine.reduce((acc, r) => acc + pick(r), 0);
          const physical = s((r) => r.physical);
          const avg = (physical - s((r) => r.deltaSince) + physical) / 2;
          return {
            unitId: u.id,
            unitName: u.name,
            physical,
            available: s((r) => r.available),
            reserved: s((r) => r.reserved),
            quarantine: s((r) => r.quarantine),
            expired: s((r) => r.expired),
            outflowDoses: s((r) => r.outflow),
            lossDoses: s((r) => r.lossDoses),
            turnover: avg > 0 ? oneDecimal(s((r) => r.outflow) / avg) : null,
            needsRestock: mineFinished.filter((r) => ['out', 'critical', 'low'].includes(r.level)).length,
            costValue: scope.financial ? money(mine.reduce((acc, r) => acc + r.costCents, 0n)) : null,
            saleValue: scope.financial ? money(mine.reduce((acc, r) => acc + r.saleCents, 0n)) : null,
          };
        });

        return {
          ...(query.detail === 'workspace' ? { workspace: await this.details(tx, auth, scope, balances, costs) } : {}),
          scope: {
            units: scope.units.map((u) => ({ id: u.id, name: u.name })),
            consolidated: scope.units.length > 1,
            periodDays: scope.periodDays,
            from: scope.from,
            to: scope.today,
            financial: scope.financial,
            generatedAt: scope.now.toISOString(),
          },
          kpis,
          rows: finished,
          vaccines,
          expiryBands: STOCK_EXPIRY_BANDS.map((band) => {
            const b = bands.get(band)!;
            return {
              band,
              doses: b.doses,
              lots: b.lots,
              costValue: scope.financial ? money(b.cost) : null,
              saleValue: scope.financial ? money(b.sale) : null,
            };
          }),
          units,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** Fecha a linha: cobertura, ruptura, nível, marcas e dinheiro. */
  private finish(acc: RowAcc, scope: Scope): StockCenterRow {
    const daily = acc.outflow > 0 ? acc.outflow / scope.periodDays : 0;
    const coverage = coverageDaysOf(acc.available, daily);
    const level = stockLevelOf({
      available: acc.available,
      minimum: acc.minimum,
      maximum: acc.maximum,
      dailyOutflow: daily,
    });
    const flags: StockFlag[] = [];
    if (acc.nextExpiry && acc.nextExpiry.daysToExpiry <= STOCK_CENTER_RULES.expiringDays) flags.push('expiring');
    if (acc.expired > 0) flags.push('expired');
    if (acc.quarantine > 0) flags.push('quarantine');
    // O pendente não é lote: não conta como estoque parado (ele tem a própria marca).
    if (acc.physical - acc.pendingRegistration > 0 && acc.outflow <= 0) flags.push('no_movement');
    if (acc.pendingRegistration > 0) flags.push('registration_pending');
    // Em inteiros (doses × dias ÷ saída), sem o erro de arredondamento da divisão pela média diária.
    let ruptureOn: string | null = null;
    if (acc.outflow > 0) ruptureOn = addDays(scope.today, Math.floor((acc.available * scope.periodDays) / acc.outflow));
    const averageTicks =
      acc.knownCostDoses > 0
        ? (acc.costCents * 100n + BigInt(acc.knownCostDoses) / 2n) / BigInt(acc.knownCostDoses)
        : null;
    const price = acc.priceMixed ? null : acc.priceCents;
    return {
      unitId: acc.unitId,
      unitName: acc.unitName,
      vaccineId: acc.vaccineId,
      vaccineName: acc.vaccineName,
      manufacturers: [...acc.manufacturers].sort((a, b) => a.localeCompare(b, 'pt-BR')),
      suppliers: [...acc.suppliers]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
      physical: acc.physical,
      available: acc.available,
      reserved: acc.reserved,
      quarantine: acc.quarantine,
      expired: acc.expired,
      pendingRegistration: acc.pendingRegistration,
      inTransit: acc.inTransit,
      transferRequested: acc.transferRequested,
      onOrder: acc.onOrder,
      minimum: acc.minimum,
      ideal: acc.ideal,
      maximum: acc.maximum,
      outflowDoses: acc.outflow,
      monthlyOutflow: oneDecimal(acc.outflow > 0 ? (acc.outflow / scope.periodDays) * 30 : 0),
      coverageDays: coverage,
      ruptureOn,
      nextExpiry: acc.nextExpiry,
      lastOutflowAt: acc.lastOutflowAt?.toISOString() ?? null,
      lastEntryAt: acc.lastEntryAt?.toISOString() ?? null,
      level,
      flags,
      money: scope.financial
        ? {
            averageCost: averageTicks !== null ? ticksToUnitPrice(averageTicks) : null,
            lastCost: acc.lastCostTicks !== null ? ticksToUnitPrice(acc.lastCostTicks) : null,
            salePrice: price !== null ? centsToMoney(price) : null,
            grossMarginPct:
              price !== null && price > 0n && averageTicks !== null
                ? oneDecimal(Number(((price * 100n - averageTicks) * 10_000n) / (price * 100n)) / 100)
                : null,
            costValue: money(acc.costCents),
            saleValue: acc.priceCents !== null ? money(acc.saleCents) : null,
            unknownCostDoses: acc.unknownCostDoses,
          }
        : null,
    };
  }

  private async receivedByOrderItem(
    tx: TenantTransactionClient,
    itemIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (itemIds.length === 0) return new Map();
    const rows = await tx.$queryRaw<{ id: string; doses: number }[]>`
      SELECT ri.order_item_id::text AS id, sum(ri.doses)::int AS doses
        FROM stock_receipt_items ri
        JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
       WHERE ri.order_item_id = ANY(${[...itemIds]}::uuid[]) AND r.reversed_at IS NULL
       GROUP BY ri.order_item_id`;
    return new Map(rows.map((r) => [r.id, r.doses]));
  }

  // ------------------------------------------------------------------ lotes e vencimentos

  async lots(auth: RequestAuth, query: StockCenterLotsQueryParsed): Promise<StockCenterLotList> {
    const scope = this.scope(auth, query.unitId, query.periodDays);
    const unitName = new Map(scope.units.map((u) => [u.id, u.name]));
    return this.db.run(async (tx) => {
      const all = await this.lotBalances(tx, scope);
      const { period } = await this.ledger(tx, scope);
      const lotVaccine = new Map(all.map((b) => [b.lot.id, b.lot.product.vaccine.id]));
      for (const [id, lot] of await this.lotsByIds(
        tx,
        period.map((p) => p.lotId).filter((id) => !lotVaccine.has(id)),
      ))
        lotVaccine.set(id, lot.product.vaccine.id);
      // Saída média por unidade × vacina (para o risco de perda).
      const outflow = new Map<string, number>();
      for (const p of period) {
        if (p.kind !== 'consume' && p.kind !== 'application_reversal') continue;
        const vaccineId = lotVaccine.get(p.lotId);
        if (!vaccineId) continue;
        const key = `${p.unitId}:${vaccineId}`;
        outflow.set(key, (outflow.get(key) ?? 0) - (p._sum.onHandDelta ?? 0));
      }
      // Risco pelo FEFO, calculado sobre TODOS os lotes da unidade × vacina (antes do filtro).
      const risk = new Map<string, number>();
      const groups = new Map<string, LotBalance[]>();
      for (const b of all) {
        const key = `${b.unitId}:${b.lot.product.vaccine.id}`;
        groups.set(key, [...(groups.get(key) ?? []), b]);
      }
      for (const [key, lots] of groups) {
        const daily = Math.max(0, outflow.get(key) ?? 0) / scope.periodDays;
        const values = expiryRiskOf(
          lots.map((l) => ({ doses: l.available + l.reserved, daysToExpiry: l.daysToExpiry })),
          daily,
        );
        lots.forEach((l, i) => risk.set(`${l.unitId}:${l.lot.id}`, values[i] ?? 0));
      }
      const selected = all.filter(
        (b) =>
          (!query.vaccineId || b.lot.product.vaccine.id === query.vaccineId) &&
          (!query.band || expiryBandOf(b.daysToExpiry) === query.band),
      );
      const lotIds = selected.map((b) => b.lot.id);
      const unitIds = scope.units.map((u) => u.id);
      const sums = lotIds.length
        ? await tx.stockMovement.groupBy({
            by: ['unitId', 'lotId', 'kind'],
            where: { unitId: { in: unitIds }, lotId: { in: [...new Set(lotIds)] } },
            _sum: { onHandDelta: true },
          })
        : [];
      const ledgerOf = new Map<string, Map<string, number>>();
      for (const s of sums) {
        const key = `${s.unitId}:${s.lotId}`;
        const m = ledgerOf.get(key) ?? new Map<string, number>();
        m.set(s.kind, s._sum.onHandDelta ?? 0);
        ledgerOf.set(key, m);
      }
      const blocks = lotIds.length
        ? await tx.stockBlock.findMany({
            where: {
              unitId: { in: unitIds },
              lotId: { in: [...new Set(lotIds)] },
              endedAt: null,
              dosesRemaining: { gt: 0 },
            },
            select: { unitId: true, lotId: true, origin: true },
          })
        : [];
      const blockOf = new Map<string, Set<StockBlockOrigin>>();
      for (const bl of blocks) {
        const key = `${bl.unitId}:${bl.lotId}`;
        blockOf.set(key, (blockOf.get(key) ?? new Set()).add(bl.origin as StockBlockOrigin));
      }
      const origins = await this.lotOrigins(tx, lotIds);
      const names = await userNames(
        tx,
        [...origins.values()].map((o) => o.receivedBy),
      );
      const costs = scope.financial
        ? await this.lotCosts(
            tx,
            selected.map((b) => b.lot),
          )
        : new Map<string, bigint>();
      const prices = new Map<string, Map<string, CurrentPrice>>();
      if (scope.financial) for (const u of scope.units) prices.set(u.id, await currentPrices(tx, u.id, scope.now));

      const items: StockCenterLot[] = selected.map((b) => {
        const key = `${b.unitId}:${b.lot.id}`;
        const k = ledgerOf.get(key) ?? new Map<string, number>();
        const get = (kind: string) => k.get(kind) ?? 0;
        const origin = origins.get(b.lot.id);
        let kind: StockLotOriginKind = 'unknown';
        if (origin && origin.unitId === b.unitId) kind = 'receipt';
        else if (get('transfer_in') > 0) kind = 'transfer';
        else if (get('opening') > 0) kind = 'opening';
        else if (origin) kind = 'receipt';
        const vaccineKey = `${b.unitId}:${b.lot.product.vaccine.id}`;
        const riskDoses = risk.get(key) ?? 0;
        const ticks = costs.get(b.lot.id);
        const price = prices.get(b.unitId)?.get(priceKey('vaccine', b.lot.product.vaccine.id));
        const priceCents = price ? moneyToCents(price.price) : null;
        return {
          unitId: b.unitId,
          unitName: unitName.get(b.unitId) ?? '',
          lot: toLotRef(b.lot),
          band: expiryBandOf(b.daysToExpiry),
          daysToExpiry: b.daysToExpiry,
          physical: b.onHand,
          available: b.available,
          reserved: b.reserved,
          quarantine: b.quarantine,
          expired: b.expired,
          blockOrigins: [...(blockOf.get(key) ?? [])].sort(),
          origin: {
            kind,
            receiptId: origin?.receiptId ?? null,
            supplierId: origin?.supplierId ?? null,
            supplierName: origin?.supplierName ?? null,
            invoiceNumber: origin ? String(origin.invoiceNumber) : null,
            accessKey: origin?.invoiceKey ?? null,
            issuedOn: origin ? dateOf(origin.issuedOn) : null,
            receivedAt: origin?.receivedAt.toISOString() ?? null,
            receivedBy: origin ? (names.get(origin.receivedBy) ?? 'Usuário') : null,
          },
          ledger: {
            received: get('entry') + get('opening'),
            applied: -(get('consume') + get('application_reversal')),
            transferredOut: -get('transfer_out'),
            transferredIn: get('transfer_in'),
            lost: -get('loss'),
            adjusted: get('adjust_in') + get('adjust_out'),
            returned: -(get('return_to_supplier') + get('reversal')),
          },
          monthlyOutflow: oneDecimal((Math.max(0, outflow.get(vaccineKey) ?? 0) / scope.periodDays) * 30),
          riskDoses,
          money: scope.financial
            ? {
                unitCost: ticks !== undefined ? ticksToUnitPrice(ticks) : null,
                costValue: ticks !== undefined ? money(valueCents(b.onHand, ticks)) : null,
                saleValue: priceCents !== null ? money(BigInt(b.available + b.reserved) * priceCents) : null,
                riskValue: ticks !== undefined ? money(valueCents(riskDoses, ticks)) : null,
              }
            : null,
        };
      });
      return { items, financial: scope.financial };
    });
  }
}

/**
 * (0.57.0, ADR-0045) O cadastro pendente por unidade × vacina: as doses restantes, o custo conhecido (centavos) e as
 * doses sem custo, e a variação desde o início do período (para o físico do início: a saída do pendente ao completar é
 * compensada pela entrada `opening` do lote real).
 */
export async function pendingByUnitVaccine(
  tx: TenantTransactionClient,
  unitIds: readonly string[],
  since: Date,
): Promise<
  {
    unitId: string;
    vaccineId: string;
    vaccineName: string;
    doses: number;
    costCents: bigint;
    unknownCostDoses: number;
    deltaSince: number;
  }[]
> {
  if (unitIds.length === 0) return [];
  const rows = await tx.$queryRaw<
    {
      unitId: string;
      vaccineId: string;
      vaccineName: string;
      doses: number;
      costTicks: string;
      unknown: number;
      delta: number;
    }[]
  >`
    SELECT i.unit_id AS "unitId", i.vaccine_id AS "vaccineId", v.name AS "vaccineName",
           sum(i.doses_remaining)::int AS doses,
           coalesce(sum(i.doses_remaining * round(i.unit_cost_per_dose * 10000)), 0)::text AS "costTicks",
           coalesce(sum(i.doses_remaining) FILTER (WHERE i.unit_cost_per_dose IS NULL), 0)::int AS unknown,
           coalesce((SELECT sum(m.doses_delta) FROM stock_pending_movements m
                      JOIN stock_pending_items i2 ON i2.tenant_id = m.tenant_id AND i2.id = m.pending_item_id
                     WHERE i2.unit_id = i.unit_id AND i2.vaccine_id = i.vaccine_id AND m.recorded_at >= ${since}), 0)::int
             AS delta
      FROM stock_pending_items i
      JOIN vaccines v ON v.tenant_id = i.tenant_id AND v.id = i.vaccine_id
     WHERE i.unit_id = ANY(${[...unitIds]}::uuid[])
     GROUP BY i.unit_id, i.vaccine_id, v.name`;
  // Cada item: doses × custo (décimos de milésimo) → centavos, arredondado pela soma (a mesma conta de `valueCents`).
  return rows
    .filter((r) => r.doses > 0 || r.delta !== 0)
    .map((r) => ({
      unitId: r.unitId,
      vaccineId: r.vaccineId,
      vaccineName: r.vaccineName,
      doses: r.doses,
      costCents: (BigInt(r.costTicks) + 50n) / 100n,
      unknownCostDoses: r.unknown,
      deltaSince: r.delta,
    }));
}

/** Soma uma linha de unidade na linha consolidada da vacina. */
function mergeInto(v: RowAcc, acc: RowAcc): void {
  for (const m of acc.manufacturers) v.manufacturers.add(m);
  for (const [id, name] of acc.suppliers) v.suppliers.set(id, name);
  v.physical += acc.physical;
  v.available += acc.available;
  v.reserved += acc.reserved;
  v.quarantine += acc.quarantine;
  v.expired += acc.expired;
  v.pendingRegistration += acc.pendingRegistration;
  v.inTransit += acc.inTransit;
  v.transferRequested += acc.transferRequested;
  v.onOrder += acc.onOrder;
  const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
  v.minimum = add(v.minimum, acc.minimum);
  v.ideal = add(v.ideal, acc.ideal);
  v.maximum = add(v.maximum, acc.maximum);
  v.outflow += acc.outflow;
  v.lossDoses += acc.lossDoses;
  v.deltaSince += acc.deltaSince;
  if (acc.nextExpiry && (!v.nextExpiry || acc.nextExpiry.daysToExpiry < v.nextExpiry.daysToExpiry))
    v.nextExpiry = acc.nextExpiry;
  v.lastOutflowAt = later(v.lastOutflowAt, acc.lastOutflowAt);
  v.lastEntryAt = later(v.lastEntryAt, acc.lastEntryAt);
  v.costCents += acc.costCents;
  v.knownCostDoses += acc.knownCostDoses;
  v.unknownCostDoses += acc.unknownCostDoses;
  v.usable += acc.usable;
  v.usableKnownCostCents += acc.usableKnownCostCents;
  v.usableKnownCostDoses += acc.usableKnownCostDoses;
  v.quarantineCostCents += acc.quarantineCostCents;
  v.expiredCostCents += acc.expiredCostCents;
  v.pendingCostCents += acc.pendingCostCents;
  v.reservedCostCents += acc.reservedCostCents;
  v.expiringCostCents += acc.expiringCostCents;
  v.lossCostCents += acc.lossCostCents;
  v.saleCents += acc.saleCents;
  if (v.merged === 0) v.priceCents = acc.priceCents;
  else if (v.priceCents !== acc.priceCents) v.priceMixed = true;
  v.merged += 1;
  v.lastCostTicks = v.lastCostTicks ?? acc.lastCostTicks;
}
