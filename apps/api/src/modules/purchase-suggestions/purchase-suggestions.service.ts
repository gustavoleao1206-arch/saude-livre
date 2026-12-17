import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  ticksToUnitPrice,
  type PurchaseSuggestion,
  type PurchaseSuggestionList,
  type PurchaseSuggestionQueryParsed,
  STOCK_EXPIRY_LOSS_WARNING_PERCENT,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { intercompanyConfig } from '../finance/intercompany-ledger.js';
import { hasAt } from '../purchases/purchase-rules.js';
import {
  lastReceipts,
  leadTimeOf,
  leadTimeSamples,
  loadPlanning,
  planOf,
  planKey,
  transferPlan,
} from '../stock/stock-planning.js';
import { daysBetween, todayIn } from '../stock/stock-views.js';

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * Sugestão de compra (M14b, decisão M14-2; ADR-0045, etapa 3), sem IA: por vacina, a demanda da cobertura (a maior entre
 * a saída média líquida × dias e o comprometido — agenda de hoje em diante e vendidas dentro do prazo), mais o mínimo,
 * menos as doses que dá para usar antes de vencer, os pedidos em aberto, as transferências a chegar e o que outras
 * unidades podem mandar. Só leitura: o rascunho do pedido é criado pela tela, com a rota de pedidos de sempre.
 */
@Injectable()
export class PurchaseSuggestionsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth, query: PurchaseSuggestionQueryParsed): Promise<PurchaseSuggestionList> {
    const unit = auth.units.find((u) => u.id === query.unitId);
    if (!unit || !hasAt(auth.grants, unit.id, 'purchases.write')) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você faz pedidos de compra' }],
      });
    }
    const now = this.clock.now();
    const today = todayIn(unit.timezone, now);
    const financial = hasAt(auth.grants, unit.id, 'stock.costs.read');
    const coverage = query.coverageDays;
    // A transferência possível olha as unidades em que o usuário lê o estoque (a própria sempre entra).
    const readable = auth.units.filter((u) => u.id === unit.id || hasAt(auth.grants, u.id, 'stock.read'));
    return this.db.run(async (tx) => {
      const raw = await loadPlanning(tx, readable, now, coverage, undefined, true);
      const days = new Map(readable.map((u) => [u.id, todayIn(u.timezone, now)]));
      const plans = [...raw.values()].map((r) => planOf(r, days.get(r.unitId)!, coverage));
      const byKey = new Map(plans.map((p) => [planKey(p.unitId, p.vaccineId), p]));
      const entityOf = new Map(readable.map((u) => [u.id, u.legalEntityId]));
      const cross = (await intercompanyConfig(tx)).enabled;
      const transfers = transferPlan(plans, entityOf, cross).items.filter((t) => t.to.unitId === unit.id);
      const byOrigin = new Map(transfers.map((t) => [planKey(t.from.unitId, t.vaccineId), t.doses]));
      const mine = plans.filter((p) => p.unitId === unit.id);
      const sourceIds = readable
        .filter((u) => !financial || hasAt(auth.grants, u.id, 'stock.costs.read'))
        .map((u) => u.id);
      const vaccineIds = mine.map((p) => p.vaccineId);
      // (ADR-0045 etapa 4) A perda por vencimento dos últimos 90 dias na unidade, por vacina (só informação).
      const since = new Date(now.getTime() - 90 * 86_400_000);
      const expiryLosses = new Map(
        (
          await tx.$queryRaw<{ vaccineId: string; doses: number }[]>`
            SELECT p.vaccine_id AS "vaccineId", (-sum(m.on_hand_delta))::int AS doses
              FROM stock_movements m
              JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
              JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
             WHERE m.unit_id = ${unit.id}::uuid AND m.kind = 'loss' AND m.reason = 'expired'
               AND m.recorded_at >= ${since}
             GROUP BY p.vaccine_id`
        ).map((r) => [r.vaccineId, Math.max(0, r.doses)]),
      );
      const [products, last, samples] = await Promise.all([
        tx.vaccineProduct.findMany({
          where: { vaccineId: { in: vaccineIds }, status: 'active' },
          select: {
            id: true,
            vaccineId: true,
            tradeName: true,
            manufacturer: true,
            dosesPerVial: true,
            vialsPerPack: true,
          },
          orderBy: [{ tradeName: 'asc' }, { id: 'asc' }],
        }),
        lastReceipts(tx, vaccineIds, sourceIds),
        leadTimeSamples(
          tx,
          now,
          readable.map((u) => u.id),
        ),
      ]);
      const items: PurchaseSuggestion[] = mine.map((p) => {
        const coverageNeed = p.dailyAverage > 0 ? Math.ceil(p.dailyAverage * coverage - 1e-9) : 0;
        const before = p.shortage;
        const units = readable.map((u) => {
          const key = planKey(u.id, p.vaccineId);
          const row = byKey.get(key)!;
          return {
            unitId: u.id,
            unitName: u.name,
            today: row.today,
            history: row.history,
            physical: row.available + row.blocked + row.expired,
            free: row.free,
            blocked: row.blocked,
            reserved: row.reserved,
            scheduledReserved: row.scheduledReserved,
            expired: row.expired,
            usable: row.usable,
            demand: row.demand,
            minimum: row.minimum,
            ideal: row.ideal,
            maximum: row.maximum,
            transferable: byOrigin.get(key) ?? 0,
            coverageDays: row.coverageDays,
            ruptureOn: row.ruptureOn,
          };
        });
        const canTransfer = Math.min(
          before,
          units.reduce((sum, u) => sum + u.transferable, 0),
        );
        const suggestedDoses = Math.max(0, before - canTransfer);
        const lr = last.get(p.vaccineId) ?? null;
        const lead = leadTimeOf(samples, lr?.supplierId ?? null, p.vaccineId);
        const leadDays = lead ? Math.ceil(lead.days) : null;
        const ruptureRisk = p.ruptureOn !== null && leadDays !== null && daysBetween(today, p.ruptureOn) < leadDays;
        const buyBy =
          p.ruptureOn !== null && leadDays !== null
            ? (() => {
                const d = addDays(p.ruptureOn, -leadDays);
                return d < today ? today : d;
              })()
            : null;
        const projectedDoses = p.usable + p.incoming + p.onOrder + canTransfer + suggestedDoses;
        const coverageAfterDays = p.rate > 0 ? Math.floor(projectedDoses / p.rate) : null;
        const ticks = financial && lr ? lr.ticks : null;
        const lost = expiryLosses.get(p.vaccineId) ?? 0;
        const lossPercent = lost + p.d90 > 0 ? Math.round((lost / (lost + p.d90)) * 1000) / 10 : null;
        return {
          vaccineId: p.vaccineId,
          vaccineName: p.vaccineName,
          planning: {
            unitId: unit.id,
            historyFrom: todayIn(unit.timezone, since),
            horizonUntil: todayIn(unit.timezone, new Date(now.getTime() + coverage * DAY_MS)),
            projectedDoses,
            aboveMaximum: p.maximum !== null && projectedDoses > p.maximum,
            belowIdeal: p.ideal !== null && projectedDoses < p.ideal,
            units,
          },
          usedLast90Days: p.d90,
          outflow: { d30: p.d30, d60: p.d60, d90: p.d90, d365: p.d365 },
          historyDays: p.historyDays,
          history: p.history,
          dailyAverage: p.dailyAverage,
          lastYearSamePeriod: p.lastYearSamePeriod,
          coverageNeed,
          scheduled: p.scheduled,
          pendingDoses: p.pending,
          demand: p.demand,
          minimum: p.minimum,
          available: p.available,
          expiringBeforeUse: p.expiringBeforeUse,
          usable: p.usable,
          openOrders: p.onOrder,
          incomingTransfers: p.incoming,
          expiryLoss: {
            doses: lost,
            percent: lossPercent,
            warning: lossPercent !== null && lossPercent > STOCK_EXPIRY_LOSS_WARNING_PERCENT,
          },
          transferable: canTransfer,
          suggestedBeforeTransfers: before,
          suggestedDoses,
          ruptureOn: p.ruptureOn,
          ruptureRisk,
          buyBy,
          coverageAfterDays,
          supplier: lr ? { id: lr.supplierId, name: lr.supplierName } : null,
          leadTime: lead ? { days: lead.days, samples: lead.samples, basis: lead.basis } : null,
          lastCostPerDose: ticks !== null ? ticksToUnitPrice(ticks) : null,
          estimatedCost: ticks !== null ? centsToMoney((BigInt(suggestedDoses) * ticks + 50n) / 100n) : null,
          products: products
            .filter((x) => x.vaccineId === p.vaccineId)
            .map((x) => {
              const dosesPerPack = x.dosesPerVial * x.vialsPerPack;
              return {
                id: x.id,
                tradeName: x.tradeName,
                manufacturer: x.manufacturer,
                dosesPerPack,
                suggestedPacks: Math.ceil(suggestedDoses / dosesPerPack),
              };
            }),
        };
      });
      items.sort(
        (a, b) =>
          Number(b.ruptureRisk) - Number(a.ruptureRisk) ||
          b.suggestedDoses - a.suggestedDoses ||
          a.vaccineName.localeCompare(b.vaccineName),
      );
      return { coverageDays: coverage, today, financial, items };
    });
  }
}
