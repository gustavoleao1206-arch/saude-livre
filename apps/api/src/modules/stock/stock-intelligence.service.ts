import { Injectable } from '@nestjs/common';
import {
  abcOf,
  ABC_MONEY_CRITERIA,
  centsToMoney,
  moneyToCents,
  PAYMENT_METHOD_LABELS,
  SERVICE_LEVEL_Z,
  simulatePrice,
  STOCK_PLANNING_RULES,
  stockLevelsOf,
  ticksToUnitPrice,
  unitPriceToTicks,
  type CardMode,
  type PaymentMethod,
  type StockAbc,
  type StockAbcQueryParsed,
  type StockMarginAlert,
  type StockMarginSettings,
  type StockMarginSettingsList,
  type StockMarginSettingsUpdateInput,
  type StockMarginStatus,
  type StockMinimumSuggestion,
  type StockMinimumSuggestionList,
  type StockMinimumSuggestionQueryParsed,
  type StockMinimumWarning,
  type StockProfitability,
  type StockProfitabilityQueryParsed,
  type StockProfitabilityRow,
  type StockRealized,
  type StockSupplierComparison,
  type StockSupplierComparisonQueryParsed,
  type StockSupplierOffer,
  type StockTransferSuggestionList,
  type StockTransferSuggestionQueryParsed,
  type SupplierCriterion,
} from '@sl/contracts';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { intercompanyConfig } from '../finance/intercompany-ledger.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { currentPrices } from '../sales/sales-config.service.js';
import { CURRENT_COST_SQL } from './stock-costs.js';
import { requireUnit } from './stock-reads.service.js';
import {
  lastReceipts,
  leadTimeOf,
  leadTimeSamples,
  loadPlanning,
  planOf,
  shelfLifeOnArrival,
  transferPlan,
} from './stock-planning.js';
import { todayIn, userNames } from './stock-views.js';

const DAY_MS = 86_400_000;
const round1 = (v: number): number => Math.round(v * 10) / 10;
const round2 = (v: number): number => Math.round(v * 100) / 100;
/** doses × custo por dose (décimos de milésimo) → centavos. */
const valueCents = (doses: number, ticks: bigint): bigint => (BigInt(doses) * ticks + 50n) / 100n;
const money = (cents: bigint): string => centsToMoney(cents < 0n ? 0n : cents);
const signed = (cents: bigint): string => (cents < 0n ? `-${centsToMoney(-cents)}` : centsToMoney(cents));
const pctOf = (part: bigint, whole: bigint): number | null =>
  whole > 0n ? round1(Number((part * 100_000n) / whole) / 1000) : null;
/** "12.50" → 1250 (centésimos de ponto percentual). */
const bp = (pct: string): bigint => BigInt(Math.round(Number(pct) * 100));
const share = (cents: bigint, bps: bigint): bigint => (cents * bps + 5_000n) / 10_000n;

interface MarginParams {
  taxBp: bigint;
  commissionBp: bigint;
  otherBp: bigint;
  target: number | null;
  minimum: number | null;
  raw: { taxPct: string; commissionPct: string; otherVariablePct: string };
}

interface Acc {
  doses: number;
  single: number;
  pkg: number;
  revenue: bigint;
  cmv: bigint;
  fees: bigint;
  taxes: bigint;
  commissions: bigint;
  other: bigint;
  missingSettings: boolean;
}
const newAcc = (): Acc => ({
  doses: 0,
  single: 0,
  pkg: 0,
  revenue: 0n,
  cmv: 0n,
  fees: 0n,
  taxes: 0n,
  commissions: 0n,
  other: 0n,
  missingSettings: false,
});

interface Scope {
  units: AccessibleUnit[];
  /** O último custo é referência da rede autorizada, independente do filtro do relatório. */
  costUnitIds: string[];
  consolidated: boolean;
  now: Date;
  since: Date;
  periodDays: number;
  from: string;
  to: string;
}

interface VaccineMetrics {
  vaccineId: string;
  vaccineName: string;
  manufacturers: string[];
  realized: Acc;
  applied: number;
  usable: number;
  capitalCents: bigint;
  knownCostDoses: number;
  stockSaleCents: bigint;
  priceMin: bigint | null;
  priceMax: bigint | null;
  lastTicks: bigint | null;
  avgTicks: bigint | null;
}

/**
 * Inteligência comercial e financeira do estoque (ADR-0045, etapa 3). Tudo é leitura, menos os parâmetros de
 * rentabilidade do CNPJ (informados pelo gestor, auditados). Nenhuma compra, preço, transferência ou mínimo muda aqui.
 */
@Injectable()
export class StockIntelligenceService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------------------------------------------ mínimo sugerido

  async minimumSuggestions(
    auth: RequestAuth,
    query: StockMinimumSuggestionQueryParsed,
  ): Promise<StockMinimumSuggestionList> {
    const unit = requireUnit(auth, query.unitId, 'stock.read');
    const now = this.clock.now();
    const today = todayIn(unit.timezone, now);
    const informed = query.leadTimeDays ?? null;
    const override = query.leadTimeOverride === 'true' && informed !== null;
    return this.db.run(async (tx) => {
      const raw = await loadPlanning(tx, [unit], now, query.cycleDays);
      const since = new Date(now.getTime() - STOCK_PLANNING_RULES.historyWindowDays * DAY_MS);
      const daily = await tx.$queryRaw<{ vaccine_id: string; d: string; n: number }[]>`
        SELECT p.vaccine_id::text, ((m.recorded_at AT TIME ZONE u.timezone)::date)::text AS d,
               sum(-m.on_hand_delta)::int AS n
          FROM stock_movements m
          JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
          JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
          JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         WHERE m.unit_id = ${unit.id}::uuid AND m.kind IN ('consume', 'application_reversal') AND m.recorded_at >= ${since}
         GROUP BY 1, 2`;
      const perDay = new Map<string, Map<string, number>>();
      for (const r of daily) {
        const m = perDay.get(r.vaccine_id) ?? new Map<string, number>();
        m.set(r.d, r.n);
        perDay.set(r.vaccine_id, m);
      }
      const rows = [...raw.values()].filter(
        (r) => r.d90 > 0 || r.minimum > 0 || r.ideal !== null || r.maximum !== null || r.lots.length > 0,
      );
      const vaccineIds = rows.map((r) => r.vaccineId);
      const readable = auth.units.filter((u) => hasAt(auth.grants, u.id, 'stock.read')).map((u) => u.id);
      const [samples, last, shelf] = await Promise.all([
        leadTimeSamples(tx, now, readable),
        lastReceipts(tx, vaccineIds, readable),
        shelfLifeOnArrival(tx, new Date(now.getTime() - STOCK_PLANNING_RULES.leadTimeWindowDays * DAY_MS), readable),
      ]);
      const shelfOf = new Map<string, number>();
      for (const v of new Set(shelf.map((s) => s.vaccineId))) {
        const list = shelf.filter((s) => s.vaccineId === v);
        const doses = list.reduce((s, x) => s + x.doses, 0);
        if (doses > 0) shelfOf.set(v, Math.round(list.reduce((s, x) => s + x.daysTotal, 0) / doses));
      }
      const items: StockMinimumSuggestion[] = rows.map((r) => {
        const historyDays = r.historyDays;
        const series: number[] = [];
        const days = perDay.get(r.vaccineId) ?? new Map<string, number>();
        for (let i = 0; i < historyDays; i += 1) {
          const d = new Date(Date.parse(`${today}T00:00:00Z`) - i * DAY_MS).toISOString().slice(0, 10);
          series.push(Math.max(0, days.get(d) ?? 0));
        }
        const outflowDays = series.filter((n) => n > 0).length;
        const mean = historyDays > 0 ? r.d90 / historyDays : 0;
        const variance = series.length > 1 ? series.reduce((s, v) => s + (v - mean) ** 2, 0) / (series.length - 1) : 0;
        const stdDev = Math.sqrt(variance);
        const measured = leadTimeOf(samples, last.get(r.vaccineId)?.supplierId ?? null, r.vaccineId);
        const useInformed = override || (!measured && informed !== null);
        const leadTimeUsed = useInformed ? informed : measured ? measured.days : null;
        const leadTimeStdDev = useInformed ? 0 : (measured?.stdDev ?? 0);
        const shelfLifeDays = shelfOf.get(r.vaccineId) ?? null;
        const warnings: StockMinimumWarning[] = [];
        if (r.scheduled > Math.ceil(mean * query.cycleDays)) warnings.push('schedule_above_average');
        let state: StockMinimumSuggestion['state'] = 'ok';
        if (r.d90 <= 0) state = 'no_outflow';
        else if (
          historyDays < STOCK_PLANNING_RULES.minHistoryDays ||
          outflowDays < STOCK_PLANNING_RULES.minOutflowDays
        ) {
          state = 'insufficient_history';
        } else if (leadTimeUsed === null) state = 'lead_time_unknown';
        let suggested: StockMinimumSuggestion['suggested'] = null;
        if (state === 'ok' && leadTimeUsed !== null) {
          const levels = stockLevelsOf({
            mean,
            stdDev,
            leadTimeDays: leadTimeUsed,
            leadTimeStdDev,
            serviceLevel: query.serviceLevel,
            cycleDays: query.cycleDays,
            shelfLifeCap:
              shelfLifeDays === null
                ? null
                : mean * Math.max(0, shelfLifeDays - STOCK_PLANNING_RULES.shelfLifeMarginDays),
          });
          suggested = {
            safety: levels.safety,
            minimum: levels.reorderPoint,
            ideal: levels.ideal,
            maximum: levels.maximum,
            cappedByShelfLife: levels.cappedByShelfLife,
          };
          if (levels.cappedByShelfLife) warnings.push('shelf_life_cap');
          if (!useInformed && measured?.samples === 1) warnings.push('single_lead_time_sample');
        }
        return {
          vaccineId: r.vaccineId,
          vaccineName: r.vaccineName,
          current: {
            minimum: r.minimum > 0 || r.ideal !== null || r.maximum !== null ? r.minimum : null,
            ideal: r.ideal,
            maximum: r.maximum,
          },
          state,
          inputs: {
            historyDays,
            outflowDays,
            outflow: r.d90,
            dailyMean: round2(mean),
            dailyStdDev: round2(stdDev),
            leadTime: measured ? { days: measured.days, samples: measured.samples, basis: measured.basis } : null,
            leadTimeStdDev: round2(leadTimeStdDev),
            leadTimeUsed,
            leadTimeSource: leadTimeUsed === null ? null : useInformed ? 'informed' : 'history',
            shelfLifeDays,
            scheduledNextCycle: r.scheduled,
          },
          suggested,
          warnings,
        };
      });
      items.sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, 'pt-BR'));
      return {
        unitId: unit.id,
        today,
        serviceLevel: query.serviceLevel,
        z: SERVICE_LEVEL_Z[query.serviceLevel],
        cycleDays: query.cycleDays,
        leadTimeInformed: informed,
        capacityKnown: false,
        canApply: hasAt(auth.grants, unit.id, 'stock.settings.manage'),
        items,
      };
    });
  }

  // ------------------------------------------------------------------ sugestão de transferência

  async transferSuggestions(
    auth: RequestAuth,
    query: StockTransferSuggestionQueryParsed,
  ): Promise<StockTransferSuggestionList> {
    const units = auth.units.filter((u) => hasAt(auth.grants, u.id, 'stock.read'));
    if (units.length === 0) throw new ProblemException('access.forbidden');
    if (query.toUnitId && !units.some((u) => u.id === query.toUnitId)) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'toUnitId', message: 'Selecione uma unidade em que você pode consultar o estoque' }],
      });
    }
    const now = this.clock.now();
    const today = todayIn(units[0]!.timezone, now);
    return this.db.run(async (tx) => {
      const raw = await loadPlanning(tx, units, now, query.horizonDays, query.vaccineId);
      const plans = [...raw.values()].map((r) => {
        const u = units.find((x) => x.id === r.unitId)!;
        return planOf(r, todayIn(u.timezone, now), query.horizonDays);
      });
      const entityOf = new Map(units.map((u) => [u.id, u.legalEntityId]));
      const crossEntityEnabled = (await intercompanyConfig(tx)).enabled;
      const plan = transferPlan(plans, entityOf, crossEntityEnabled);
      const list = plan.items.filter((i) => !query.toUnitId || i.to.unitId === query.toUnitId);
      const fin = (unitId: string) => hasAt(auth.grants, unitId, 'stock.costs.read');
      const costs = await lastReceipts(
        tx,
        list.map((i) => i.vaccineId),
        units.filter((u) => fin(u.id)).map((u) => u.id),
      );
      const nameOf = new Map(units.map((u) => [u.id, u.name]));
      return {
        horizonDays: query.horizonDays,
        today,
        crossEntityEnabled,
        skippedCrossEntity: plan.skippedCrossEntity,
        financial: units.every((u) => fin(u.id)),
        items: list.map((i) => {
          const ticks = costs.get(i.vaccineId)?.ticks ?? null;
          return {
            vaccineId: i.vaccineId,
            vaccineName: i.vaccineName,
            from: {
              unitId: i.from.unitId,
              unitName: nameOf.get(i.from.unitId) ?? '',
              usable: i.from.usable,
              demand: i.from.demand,
              minimum: i.from.minimum,
              dailyAverage: i.from.dailyAverage,
              ruptureOn: i.from.ruptureOn,
              atRisk: i.from.expiringBeforeUse,
              surplus: i.originSurplus,
            },
            to: {
              unitId: i.to.unitId,
              unitName: nameOf.get(i.to.unitId) ?? '',
              usable: i.to.usable,
              demand: i.to.demand,
              minimum: i.to.minimum,
              dailyAverage: i.to.dailyAverage,
              ruptureOn: i.to.ruptureOn,
              shortage: i.to.shortage,
              incoming: i.to.incoming,
              onOrder: i.to.onOrder,
            },
            doses: i.doses,
            reasons: i.reasons,
            lots: i.lots,
            crossEntity: i.crossEntity,
            avoidedPurchase:
              ticks !== null && fin(i.from.unitId) && fin(i.to.unitId) ? money(valueCents(i.doses, ticks)) : null,
            canRequest: hasAt(auth.grants, i.to.unitId, 'stock.transfer.request'),
            canDispatch: hasAt(auth.grants, i.from.unitId, 'stock.transfer'),
          };
        }),
      };
    });
  }

  // ------------------------------------------------------------------ comparativo de fornecedores

  async supplierComparison(
    auth: RequestAuth,
    query: StockSupplierComparisonQueryParsed,
  ): Promise<StockSupplierComparison> {
    const units = auth.units
      .filter((u) => hasAt(auth.grants, u.id, 'stock.costs.read'))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    if (units.length === 0) throw new ProblemException('access.forbidden');
    const unitIds = units.map((u) => u.id);
    const now = this.clock.now();
    const since = new Date(now.getTime() - query.months * 30 * DAY_MS);
    const tz = units[0]!.timezone;
    const vaccineFilter = query.vaccineId ?? null;
    return this.db.run(async (tx) => {
      const items = await tx.$queryRaw<
        {
          receipt_id: string;
          supplier_id: string;
          supplier_name: string;
          vaccine_id: string;
          vaccine_name: string;
          received_at: Date;
          month: string;
          out_of_range: boolean;
          doses: number;
          is_bonus: boolean;
          cost: string;
          freight: string;
          acquisition: string;
          variance: string | null;
        }[]
      >`
        SELECT r.id::text AS receipt_id, r.supplier_id::text, coalesce(s.trade_name, s.corporate_name) AS supplier_name,
               p.vaccine_id::text, v.name AS vaccine_name, r.received_at,
               to_char(r.received_at AT TIME ZONE u.timezone, 'YYYY-MM') AS month,
               r.arrival_out_of_range AS out_of_range, ri.doses, ri.is_bonus, ri.unit_cost_per_dose::text AS cost,
               ri.freight::text AS freight, ri.acquisition_cost::text AS acquisition,
               ri.price_variance_pct::text AS variance
          FROM stock_receipt_items ri
          JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
          JOIN units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
          JOIN suppliers s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id
          JOIN vaccine_products p ON p.tenant_id = ri.tenant_id AND p.id = ri.product_id
          JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id
         WHERE r.reversed_at IS NULL AND r.unit_id = ANY(${unitIds}::uuid[]) AND r.received_at >= ${since}
           AND (${vaccineFilter}::uuid IS NULL OR p.vaccine_id = ${vaccineFilter}::uuid)
         ORDER BY r.received_at, ri.id`;
      const receiptIds = [...new Set(items.map((i) => i.receipt_id))];
      const [refusals, returns, terms, shelf, samples] = await Promise.all([
        tx.$queryRaw<{ supplier_id: string; vaccine_id: string; n: number }[]>`
          SELECT r.supplier_id::text, p.vaccine_id::text, count(*)::int AS n
            FROM stock_receipt_refusals f
            JOIN stock_receipts r ON r.tenant_id = f.tenant_id AND r.id = f.receipt_id
            JOIN vaccine_products p ON p.tenant_id = f.tenant_id AND p.id = f.product_id
           WHERE r.id = ANY(${receiptIds}::uuid[])
           GROUP BY 1, 2`,
        tx.$queryRaw<{ supplier_id: string; vaccine_id: string; n: number }[]>`
          SELECT q.supplier_id::text, p.vaccine_id::text, sum((ln ->> 'doses')::int)::int AS n
            FROM stock_requests q
            CROSS JOIN LATERAL jsonb_array_elements(q.lines) AS ln
            JOIN vaccine_products p ON p.tenant_id = q.tenant_id AND p.id = (ln ->> 'productId')::uuid
           WHERE q.kind = 'supplier_return' AND q.status = 'approved' AND q.supplier_id IS NOT NULL
             AND q.unit_id = ANY(${unitIds}::uuid[]) AND q.decided_at >= ${since}
           GROUP BY 1, 2`,
        tx.$queryRaw<{ receipt_id: string; days: number }[]>`
          SELECT t.stock_receipt_id::text AS receipt_id,
                 (sum(t.amount * (t.due_on - (r.received_at AT TIME ZONE u.timezone)::date)) / NULLIF(sum(t.amount), 0))::float8
                   AS days
            FROM finance_titles t
            JOIN stock_receipts r ON r.tenant_id = t.tenant_id AND r.id = t.stock_receipt_id
            JOIN units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
           WHERE t.origin = 'stock_receipt' AND t.status <> 'cancelled' AND t.due_on IS NOT NULL
             AND t.stock_receipt_id = ANY(${receiptIds}::uuid[])
           GROUP BY 1`,
        shelfLifeOnArrival(tx, since, unitIds),
        leadTimeSamples(tx, now, unitIds),
      ]);
      const termOf = new Map(terms.filter((t) => t.days !== null).map((t) => [t.receipt_id, t.days]));
      const key = (s: string, v: string) => `${s}:${v}`;
      const refusalOf = new Map(refusals.map((r) => [key(r.supplier_id, r.vaccine_id), r.n]));
      const returnOf = new Map(returns.map((r) => [key(r.supplier_id, r.vaccine_id), r.n]));
      const shelfOf = new Map(
        shelf
          .filter((s) => s.doses > 0)
          .map((s) => [key(s.supplierId, s.vaccineId), Math.round(s.daysTotal / s.doses)]),
      );
      interface OfferAcc {
        supplierId: string;
        supplierName: string;
        vaccineId: string;
        vaccineName: string;
        receipts: Set<string>;
        doses: number;
        bonus: number;
        costTicksSum: bigint;
        last: { ticks: bigint; at: Date } | null;
        min: bigint | null;
        max: bigint | null;
        freight: bigint;
        acquisition: bigint;
        variance: number;
        outOfRange: Set<string>;
        termDays: number[];
        months: Map<string, { ticks: bigint; doses: number }>;
      }
      const offers = new Map<string, OfferAcc>();
      for (const i of items) {
        const k = key(i.supplier_id, i.vaccine_id);
        let o = offers.get(k);
        if (!o) {
          o = {
            supplierId: i.supplier_id,
            supplierName: i.supplier_name,
            vaccineId: i.vaccine_id,
            vaccineName: i.vaccine_name,
            receipts: new Set(),
            doses: 0,
            bonus: 0,
            costTicksSum: 0n,
            last: null,
            min: null,
            max: null,
            freight: 0n,
            acquisition: 0n,
            variance: 0,
            outOfRange: new Set(),
            termDays: [],
            months: new Map(),
          };
          offers.set(k, o);
        }
        if (!o.receipts.has(i.receipt_id)) {
          const term = termOf.get(i.receipt_id);
          if (term !== undefined) o.termDays.push(term);
        }
        o.receipts.add(i.receipt_id);
        if (i.out_of_range) o.outOfRange.add(i.receipt_id);
        if (i.is_bonus) {
          o.bonus += i.doses;
          continue;
        }
        const ticks = unitPriceToTicks(Number(i.cost).toFixed(4));
        o.doses += i.doses;
        o.costTicksSum += ticks * BigInt(i.doses);
        o.last = { ticks, at: i.received_at };
        o.min = o.min === null || ticks < o.min ? ticks : o.min;
        o.max = o.max === null || ticks > o.max ? ticks : o.max;
        o.freight += moneyToCents(i.freight);
        o.acquisition += moneyToCents(i.acquisition);
        if (i.variance !== null && Math.abs(Number(i.variance)) > STOCK_PLANNING_RULES.priceVarianceAlertPct) {
          o.variance += 1;
        }
        const m = o.months.get(i.month) ?? { ticks: 0n, doses: 0 };
        m.ticks += ticks * BigInt(i.doses);
        m.doses += i.doses;
        o.months.set(i.month, m);
      }
      const byVaccine = new Map<string, { vaccineId: string; vaccineName: string; suppliers: StockSupplierOffer[] }>();
      for (const o of offers.values()) {
        if (o.doses === 0 || !o.last || o.min === null || o.max === null) continue;
        const lead = leadTimeOf(
          samples.filter((s) => s.supplierId === o.supplierId && s.vaccineId === o.vaccineId),
          o.supplierId,
          o.vaccineId,
        );
        const offer: StockSupplierOffer = {
          supplierId: o.supplierId,
          supplierName: o.supplierName,
          receipts: o.receipts.size,
          doses: o.doses,
          bonusDoses: o.bonus,
          lastCost: ticksToUnitPrice(o.last.ticks),
          lastReceivedAt: o.last.at.toISOString(),
          minCost: ticksToUnitPrice(o.min),
          maxCost: ticksToUnitPrice(o.max),
          averageCost: ticksToUnitPrice((o.costTicksSum + BigInt(o.doses) / 2n) / BigInt(o.doses)),
          freightPct: pctOf(o.freight, o.acquisition),
          leadTime: lead ? { days: lead.days, samples: lead.samples, basis: lead.basis } : null,
          shelfLifeDays: shelfOf.get(key(o.supplierId, o.vaccineId)) ?? null,
          paymentTermDays:
            o.termDays.length > 0 ? Math.round(o.termDays.reduce((s, d) => s + d, 0) / o.termDays.length) : null,
          refusals: refusalOf.get(key(o.supplierId, o.vaccineId)) ?? 0,
          priceVarianceAlerts: o.variance,
          outOfRangeArrivals: o.outOfRange.size,
          returns: returnOf.get(key(o.supplierId, o.vaccineId)) ?? 0,
          monthly: [...o.months.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([month, m]) => ({
              month,
              averageCost: ticksToUnitPrice((m.ticks + BigInt(m.doses) / 2n) / BigInt(m.doses)),
              doses: m.doses,
            })),
          bestIn: [],
        };
        const v = byVaccine.get(o.vaccineId) ?? { vaccineId: o.vaccineId, vaccineName: o.vaccineName, suppliers: [] };
        v.suppliers.push(offer);
        byVaccine.set(o.vaccineId, v);
      }
      for (const v of byVaccine.values()) {
        v.suppliers.sort(
          (a, b) => Number(a.averageCost) - Number(b.averageCost) || a.supplierName.localeCompare(b.supplierName),
        );
        if (v.suppliers.length < 2) continue;
        const best = (crit: SupplierCriterion, valueOf: (o: StockSupplierOffer) => number | null, lower: boolean) => {
          const values = v.suppliers.map(valueOf).filter((x): x is number => x !== null);
          if (values.length < 2) return;
          const target = lower ? Math.min(...values) : Math.max(...values);
          for (const o of v.suppliers) if (valueOf(o) === target) o.bestIn.push(crit);
        };
        best('last_cost', (o) => Number(o.lastCost), true);
        best('average_cost', (o) => Number(o.averageCost), true);
        best('lead_time', (o) => o.leadTime?.days ?? null, true);
        best('shelf_life', (o) => o.shelfLifeDays, false);
        best('payment_term', (o) => o.paymentTermDays, false);
        best('issues', (o) => o.refusals + o.priceVarianceAlerts + o.outOfRangeArrivals + o.returns, true);
      }
      return {
        from: todayIn(tz, since),
        to: todayIn(tz, now),
        units: units.map((u) => ({ id: u.id, name: u.name })),
        vaccines: [...byVaccine.values()].sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, 'pt-BR')),
      };
    });
  }

  // ------------------------------------------------------------------ parâmetros de rentabilidade

  private canManageMargins(auth: RequestAuth): boolean {
    return networkPermissions(auth.grants).includes('sales.prices.manage');
  }

  private async settingsOf(tx: TenantTransactionClient, entityIds: readonly string[]): Promise<StockMarginSettings[]> {
    if (entityIds.length === 0) return [];
    const [entities, rows, fiscal] = await Promise.all([
      tx.legalEntity.findMany({
        where: { id: { in: [...entityIds] } },
        select: { id: true, cnpj: true, corporateName: true, tradeName: true },
      }),
      tx.stockMarginSettings.findMany({ where: { legalEntityId: { in: [...entityIds] } } }),
      tx.fiscalSettings.findMany({
        where: { legalEntityId: { in: [...entityIds] } },
        select: { legalEntityId: true, taxRegime: true, issRate: true, cbsRate: true, ibsRate: true },
      }),
    ]);
    const names = await userNames(
      tx,
      rows.map((r) => r.updatedBy),
    );
    return entities
      .map((e): StockMarginSettings => {
        const s = rows.find((r) => r.legalEntityId === e.id);
        const f = fiscal.find((x) => x.legalEntityId === e.id);
        return {
          legalEntityId: e.id,
          legalEntityName: e.tradeName ?? e.corporateName,
          cnpj: e.cnpj,
          settings: s
            ? {
                taxPct: s.taxPct.toFixed(2),
                commissionPct: s.commissionPct.toFixed(2),
                otherVariablePct: s.otherVariablePct.toFixed(2),
                targetMarginPct: s.targetMarginPct?.toFixed(2) ?? null,
                minimumMarginPct: s.minimumMarginPct?.toFixed(2) ?? null,
                notes: s.notes,
                version: s.version,
                updated: { at: s.updatedAt.toISOString(), userId: s.updatedBy, name: names.get(s.updatedBy) ?? '' },
              }
            : null,
          fiscal: f
            ? {
                taxRegime: f.taxRegime as 'lucro_real' | 'lucro_presumido' | 'simples_nacional',
                issRate: f.issRate.toFixed(2),
                cbsRate: f.cbsRate.toFixed(2),
                ibsRate: f.ibsRate.toFixed(2),
              }
            : null,
        };
      })
      .sort((a, b) => a.legalEntityName.localeCompare(b.legalEntityName, 'pt-BR'));
  }

  async marginSettings(auth: RequestAuth): Promise<StockMarginSettingsList> {
    const units = auth.units.filter((u) => hasAt(auth.grants, u.id, 'stock.costs.read'));
    const canManage = this.canManageMargins(auth);
    if (units.length === 0 && !canManage) throw new ProblemException('access.forbidden');
    const entityIds = [...new Set((canManage ? auth.units : units).map((u) => u.legalEntityId))];
    return this.db.run(async (tx) => ({ canManage, items: await this.settingsOf(tx, entityIds) }));
  }

  async updateMarginSettings(
    auth: RequestAuth,
    client: ClientInfo,
    legalEntityId: string,
    input: StockMarginSettingsUpdateInput,
  ): Promise<StockMarginSettings> {
    if (!this.canManageMargins(auth)) throw new ProblemException('access.forbidden');
    return this.db.run(async (tx) => {
      const entity = await tx.legalEntity.findUnique({
        where: { id: legalEntityId },
        select: { id: true, cnpj: true },
      });
      if (!entity) throw new ProblemException('resource.not_found');
      const rows = await tx.$queryRaw<{ version: number }[]>`
        SELECT version FROM stock_margin_settings WHERE legal_entity_id = ${legalEntityId}::uuid FOR UPDATE`;
      const before = await tx.stockMarginSettings.findUnique({
        where: { tenantId_legalEntityId: { tenantId: auth.session.tenantId, legalEntityId } },
      });
      const current = rows[0]?.version ?? null;
      if ((current === null) !== (input.version === undefined) || (current !== null && current !== input.version)) {
        throw new ProblemException('resource.version_conflict');
      }
      const data = {
        taxPct: input.taxPct,
        commissionPct: input.commissionPct,
        otherVariablePct: input.otherVariablePct,
        targetMarginPct: input.targetMarginPct,
        minimumMarginPct: input.minimumMarginPct,
        notes: input.notes,
        updatedAt: this.clock.now(),
        updatedBy: auth.user.id,
      };
      if (before) {
        await tx.stockMarginSettings.update({
          where: { tenantId_legalEntityId: { tenantId: auth.session.tenantId, legalEntityId } },
          data: { ...data, version: before.version + 1 },
        });
      } else {
        await tx.stockMarginSettings.create({ data: { tenantId: auth.session.tenantId, legalEntityId, ...data } });
      }
      const pct = (v: { toFixed(n: number): string } | null | undefined) => (v ? v.toFixed(2) : null);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'stock.margin_settings_changed',
          entityType: 'stock_margin_settings',
          entityId: legalEntityId,
          entityLabel: `CNPJ ${entity.cnpj}`,
          changes: {
            legalEntityId,
            before: before
              ? {
                  taxPct: pct(before.taxPct),
                  commissionPct: pct(before.commissionPct),
                  otherVariablePct: pct(before.otherVariablePct),
                  targetMarginPct: pct(before.targetMarginPct),
                  minimumMarginPct: pct(before.minimumMarginPct),
                }
              : null,
            after: {
              taxPct: Number(input.taxPct).toFixed(2),
              commissionPct: Number(input.commissionPct).toFixed(2),
              otherVariablePct: Number(input.otherVariablePct).toFixed(2),
              targetMarginPct: input.targetMarginPct === null ? null : Number(input.targetMarginPct).toFixed(2),
              minimumMarginPct: input.minimumMarginPct === null ? null : Number(input.minimumMarginPct).toFixed(2),
            },
          },
        },
        tx,
      );
      const [out] = await this.settingsOf(tx, [legalEntityId]);
      return out!;
    });
  }

  // ------------------------------------------------------------------ rentabilidade e curva ABC

  private scopeOf(auth: RequestAuth, unitId: string | undefined, periodDays: string, financial: boolean): Scope {
    const code = financial ? 'stock.costs.read' : 'stock.read';
    let units: AccessibleUnit[];
    if (unitId) {
      const unit = requireUnit(auth, unitId, 'stock.read');
      if (!hasAt(auth.grants, unit.id, code)) throw new ProblemException('access.forbidden');
      units = [unit];
    } else {
      units = auth.units
        .filter((u) => hasAt(auth.grants, u.id, 'stock.read') && hasAt(auth.grants, u.id, code))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      if (units.length === 0) throw new ProblemException('access.forbidden');
    }
    const now = this.clock.now();
    const days = Number(periodDays);
    const since = new Date(now.getTime() - days * DAY_MS);
    const tz = units[0]!.timezone;
    return {
      units,
      costUnitIds: auth.units
        .filter((u) => hasAt(auth.grants, u.id, 'stock.read') && hasAt(auth.grants, u.id, 'stock.costs.read'))
        .map((u) => u.id),
      consolidated: !unitId,
      now,
      since,
      periodDays: days,
      from: todayIn(tz, since),
      to: todayIn(tz, now),
    };
  }

  private paramsOf(settings: readonly StockMarginSettings[]): Map<string, MarginParams> {
    const out = new Map<string, MarginParams>();
    for (const s of settings) {
      if (!s.settings) continue;
      out.set(s.legalEntityId, {
        taxBp: bp(s.settings.taxPct),
        commissionBp: bp(s.settings.commissionPct),
        otherBp: bp(s.settings.otherVariablePct),
        target: s.settings.targetMarginPct === null ? null : Number(s.settings.targetMarginPct),
        minimum: s.settings.minimumMarginPct === null ? null : Number(s.settings.minimumMarginPct),
        raw: {
          taxPct: s.settings.taxPct,
          commissionPct: s.settings.commissionPct,
          otherVariablePct: s.settings.otherVariablePct,
        },
      });
    }
    return out;
  }

  /**
   * As contas por vacina no escopo: o realizado nas vendas confirmadas do período (avulsas e doses de pacote), as doses
   * aplicadas, e o potencial do estoque usável (custo dos lotes, preço vigente de cada unidade).
   */
  private async metrics(
    tx: TenantTransactionClient,
    scope: Scope,
    params: ReadonlyMap<string, MarginParams>,
    breakdowns: boolean,
  ) {
    const unitIds = scope.units.map((u) => u.id);
    const sales = await tx.$queryRaw<
      {
        sale_id: string;
        unit_id: string;
        legal_entity_id: string;
        month: string;
        vaccine_id: string;
        channel: 'single' | 'package';
        doses: number;
        amount: string;
        sale_total: string;
      }[]
    >`
      SELECT s.id::text AS sale_id, s.unit_id::text, s.legal_entity_id::text,
             to_char(s.confirmed_at AT TIME ZONE u.timezone, 'YYYY-MM') AS month, si.vaccine_id::text,
             'single'::text AS channel, (si.quantity - si.cancelled_quantity)::int AS doses, si.total::text AS amount,
             s.total::text AS sale_total
        FROM sale_items si
        JOIN sales s ON s.tenant_id = si.tenant_id AND s.id = si.sale_id
        JOIN units u ON u.tenant_id = s.tenant_id AND u.id = s.unit_id
       WHERE s.unit_id = ANY(${unitIds}::uuid[]) AND s.status <> 'cancelled' AND s.confirmed_at IS NOT NULL
         AND s.confirmed_at >= ${scope.since} AND s.confirmed_at <= ${scope.now}
         AND si.item_kind = 'vaccine' AND si.vaccine_id IS NOT NULL AND si.quantity > si.cancelled_quantity
      UNION ALL
      SELECT s.id::text, s.unit_id::text, s.legal_entity_id::text,
             to_char(s.confirmed_at AT TIME ZONE u.timezone, 'YYYY-MM'), e.vaccine_id::text, 'package'::text,
             count(*)::int, coalesce(sum(e.allocated_amount), 0)::text, s.total::text
        FROM dose_entitlements e
        JOIN sale_items si ON si.tenant_id = e.tenant_id AND si.id = e.sale_item_id
        JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
        JOIN units u ON u.tenant_id = s.tenant_id AND u.id = s.unit_id
       WHERE s.unit_id = ANY(${unitIds}::uuid[]) AND s.status <> 'cancelled' AND s.confirmed_at IS NOT NULL
         AND s.confirmed_at >= ${scope.since} AND s.confirmed_at <= ${scope.now}
         AND si.item_kind = 'package' AND e.status <> 'cancelled'
       GROUP BY s.id, s.unit_id, s.legal_entity_id, u.timezone, s.confirmed_at, e.vaccine_id, s.total`;
    const saleIds = [...new Set(sales.map((s) => s.sale_id))];
    const entityIds = [...new Set(sales.map((s) => s.legal_entity_id))];
    const [fees, payments, applied, soldCosts, averages, balances, vaccines] = await Promise.all([
      tx.$queryRaw<{ sale_id: string; fee: string }[]>`
        SELECT t.sale_id::text, sum(t.fee_amount)::text AS fee
          FROM finance_titles t
         WHERE t.origin = 'card' AND t.status <> 'cancelled' AND t.fee_amount > 0 AND t.sale_id = ANY(${saleIds}::uuid[])
         GROUP BY 1`,
      breakdowns
        ? tx.$queryRaw<{ sale_id: string; method: PaymentMethod; amount: string }[]>`
            SELECT p.sale_id::text, p.method, sum(p.amount)::text AS amount
              FROM sale_payments p
             WHERE p.sale_id = ANY(${saleIds}::uuid[]) AND p.corrected_at IS NULL
             GROUP BY 1, 2`
        : Promise.resolve([]),
      tx.$queryRaw<{ vaccine_id: string; n: number }[]>`
        SELECT a.vaccine_id::text, count(*)::int AS n
          FROM vaccine_applications a
         WHERE a.unit_id = ANY(${unitIds}::uuid[]) AND a.reversed_at IS NULL
           AND a.applied_at >= ${scope.since} AND a.applied_at <= ${scope.now}
         GROUP BY 1`,
      // (ADR-0053) As doses vendidas que já saíram, com o custo gravado na aplicação de cada uma.
      tx.$queryRaw<
        {
          sale_id: string;
          vaccine_id: string;
          channel: 'single' | 'package';
          closed: number;
          without_cost: number;
          cost: string;
        }[]
      >`
        SELECT e.sale_id::text, e.vaccine_id::text,
               CASE WHEN si.item_kind = 'package' THEN 'package' ELSE 'single' END AS channel,
               count(*)::int AS closed,
               coalesce(sum(coalesce(m.uncosted_doses, 1)) FILTER (WHERE a.id IS NOT NULL), 0)::int AS without_cost,
               coalesce(sum(m.total_cost), 0)::text AS cost
          FROM dose_entitlements e
          JOIN sale_items si ON si.tenant_id = e.tenant_id AND si.id = e.sale_item_id
          LEFT JOIN vaccine_applications a ON a.tenant_id = e.tenant_id AND a.entitlement_id = e.id
                                          AND a.reversed_at IS NULL
          LEFT JOIN stock_movements m ON m.tenant_id = a.tenant_id AND m.id = a.stock_movement_id
         WHERE e.sale_id = ANY(${saleIds}::uuid[]) AND e.status <> 'cancelled'
           -- A dose que venceu sem uso não vai sair do estoque.
           AND (a.id IS NOT NULL OR e.status = 'expired')
         GROUP BY 1, 2, 3`,
      // A média de hoje de cada vacina no CNPJ da venda, para as doses vendidas que ainda não foram aplicadas.
      tx.$queryRaw<{ legal_entity_id: string; vaccine_id: string; per_dose: string }[]>`
        SELECT c.legal_entity_id::text, p.vaccine_id::text, round(sum(c.value) / sum(c.doses), 4)::text AS per_dose
          FROM stock_cost_positions c
          JOIN vaccine_products p ON p.tenant_id = c.tenant_id AND p.id = c.product_id
         WHERE c.legal_entity_id = ANY(${entityIds}::uuid[]) AND c.doses > 0
         GROUP BY 1, 2`,
      tx.$queryRaw<
        {
          unit_id: string;
          vaccine_id: string;
          manufacturer: string;
          doses: number;
          expires_on: Date;
          cost: string | null;
          costed: number | null;
        }[]
      >`
        SELECT b.unit_id::text, p.vaccine_id::text, p.manufacturer, (b.on_hand - b.blocked)::int AS doses, l.expires_on,
               c.per_dose::text AS cost, least(b.on_hand - b.blocked, c.costed)::int AS costed
          FROM stock_balances b
          JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
          JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
          LEFT JOIN (${CURRENT_COST_SQL}) c ON c.unit_id = b.unit_id AND c.lot_id = b.lot_id
         WHERE b.unit_id = ANY(${unitIds}::uuid[]) AND b.on_hand > b.blocked`,
      tx.vaccine.findMany({
        select: { id: true, name: true, products: { where: { status: 'active' }, select: { manufacturer: true } } },
      }),
    ]);
    const feeOf = new Map(fees.map((f) => [f.sale_id, moneyToCents(f.fee)]));
    const nameOf = new Map(vaccines.map((v) => [v.id, v.name]));
    const manufOf = new Map(vaccines.map((v) => [v.id, [...new Set(v.products.map((p) => p.manufacturer))].sort()]));
    const out = new Map<string, VaccineMetrics>();
    const get = (vaccineId: string): VaccineMetrics => {
      let m = out.get(vaccineId);
      if (!m) {
        m = {
          vaccineId,
          vaccineName: nameOf.get(vaccineId) ?? '',
          manufacturers: manufOf.get(vaccineId) ?? [],
          realized: newAcc(),
          applied: 0,
          usable: 0,
          capitalCents: 0n,
          knownCostDoses: 0,
          stockSaleCents: 0n,
          priceMin: null,
          priceMax: null,
          lastTicks: null,
          avgTicks: null,
        };
        out.set(vaccineId, m);
      }
      return m;
    };
    // Potencial: o estoque usável (não vencido, fora o bloqueado) de cada unidade, com a média do CNPJ e o preço dela.
    const prices = new Map<string, Map<string, bigint>>();
    for (const u of scope.units) {
      const cp = await currentPrices(tx, u.id, scope.now);
      const m = new Map<string, bigint>();
      for (const p of cp.values()) if (p.itemKind === 'vaccine') m.set(p.itemId, moneyToCents(p.price));
      prices.set(u.id, m);
    }
    const todayOf = new Map(scope.units.map((u) => [u.id, todayIn(u.timezone, scope.now)]));
    const stockCostTicks = new Map<string, { ticks: bigint; doses: bigint }>();
    for (const b of balances) {
      if (b.expires_on.toISOString().slice(0, 10) < todayOf.get(b.unit_id)!) continue;
      const m = get(b.vaccine_id);
      m.usable += b.doses;
      const price = prices.get(b.unit_id)?.get(b.vaccine_id);
      if (price !== undefined) m.stockSaleCents += price * BigInt(b.doses);
      if (b.cost !== null && b.costed) {
        const ticks = unitPriceToTicks(Number(b.cost).toFixed(4));
        m.capitalCents += valueCents(b.costed, ticks);
        m.knownCostDoses += b.costed;
        const s = stockCostTicks.get(b.vaccine_id) ?? { ticks: 0n, doses: 0n };
        s.ticks += ticks * BigInt(b.costed);
        s.doses += BigInt(b.costed);
        stockCostTicks.set(b.vaccine_id, s);
      }
    }
    for (const u of scope.units) {
      for (const [vid, price] of prices.get(u.id) ?? []) {
        if (!nameOf.has(vid)) continue;
        const m = out.get(vid);
        if (!m) continue;
        m.priceMin = m.priceMin === null || price < m.priceMin ? price : m.priceMin;
        m.priceMax = m.priceMax === null || price > m.priceMax ? price : m.priceMax;
      }
    }
    for (const a of applied) get(a.vaccine_id).applied = a.n;
    const allVaccineIds = [...new Set([...sales.map((s) => s.vaccine_id), ...out.keys()])];
    const last = await lastReceipts(tx, allVaccineIds, scope.costUnitIds);
    // O custo das doses vendidas (ADR-0053): a dose aplicada leva o custo gravado na aplicação dela; a que ainda não saiu é
    // estimada pela média de hoje no CNPJ da venda e, sem média, pelo último recebimento.
    const soldCostOf = new Map(soldCosts.map((c) => [`${c.sale_id}:${c.vaccine_id}:${c.channel}`, c]));
    const averageOf = new Map(
      averages.map((a) => [`${a.legal_entity_id}:${a.vaccine_id}`, unitPriceToTicks(Number(a.per_dose).toFixed(4))]),
    );
    const byUnit = new Map<string, Acc>();
    const byChannel = new Map<string, Acc>();
    const byMonth = new Map<string, Acc>();
    const byManufacturer = new Map<string, Acc>();
    const byMethod = new Map<string, Acc>();
    const paymentsOf = new Map<string, { method: PaymentMethod; cents: bigint }[]>();
    for (const p of payments) {
      paymentsOf.set(p.sale_id, [
        ...(paymentsOf.get(p.sale_id) ?? []),
        { method: p.method, cents: moneyToCents(p.amount) },
      ]);
    }
    let withoutCost = 0;
    let estimated = 0;
    const add = (acc: Acc, part: Acc) => {
      acc.doses += part.doses;
      acc.single += part.single;
      acc.pkg += part.pkg;
      acc.revenue += part.revenue;
      acc.cmv += part.cmv;
      acc.fees += part.fees;
      acc.taxes += part.taxes;
      acc.commissions += part.commissions;
      acc.other += part.other;
      acc.missingSettings ||= part.missingSettings;
    };
    for (const s of sales) {
      const amount = moneyToCents(s.amount);
      const saleTotal = moneyToCents(s.sale_total);
      const fee = feeOf.get(s.sale_id) ?? 0n;
      const sold = soldCostOf.get(`${s.sale_id}:${s.vaccine_id}:${s.channel}`);
      const open = Math.max(0, s.doses - (sold?.closed ?? 0));
      const ticks = averageOf.get(`${s.legal_entity_id}:${s.vaccine_id}`) ?? last.get(s.vaccine_id)?.ticks ?? null;
      withoutCost += (sold?.without_cost ?? 0) + (ticks === null ? open : 0);
      if (ticks !== null) estimated += open;
      const p = params.get(s.legal_entity_id);
      const part: Acc = {
        doses: s.doses,
        single: s.channel === 'single' ? s.doses : 0,
        pkg: s.channel === 'package' ? s.doses : 0,
        revenue: amount,
        cmv: moneyToCents(Number(sold?.cost ?? 0).toFixed(2)) + (ticks === null ? 0n : valueCents(open, ticks)),
        fees: saleTotal > 0n ? (fee * amount + saleTotal / 2n) / saleTotal : 0n,
        taxes: p ? share(amount, p.taxBp) : 0n,
        commissions: p ? share(amount, p.commissionBp) : 0n,
        other: p ? share(amount, p.otherBp) : 0n,
        missingSettings: !p,
      };
      add(get(s.vaccine_id).realized, part);
      if (!breakdowns) continue;
      const bucket = (map: Map<string, Acc>, key: string) => {
        const acc = map.get(key) ?? newAcc();
        add(acc, part);
        map.set(key, acc);
      };
      bucket(byUnit, s.unit_id);
      bucket(byChannel, s.channel);
      bucket(byMonth, s.month);
      const manufacturers = manufOf.get(s.vaccine_id) ?? [];
      bucket(byManufacturer, manufacturers.length === 1 ? manufacturers[0]! : '');
      // Forma de pagamento: a parte desta vacina rateada pelos pagamentos da venda (sem pagamento, "a receber").
      const pays = paymentsOf.get(s.sale_id) ?? [];
      const paid = pays.reduce((n, x) => n + x.cents, 0n);
      if (paid <= 0n) bucket(byMethod, 'unpaid');
      else {
        for (const x of pays) {
          const f = (v: bigint) => (v * x.cents + paid / 2n) / paid;
          const acc = byMethod.get(x.method) ?? newAcc();
          add(acc, {
            doses: 0,
            single: 0,
            pkg: 0,
            revenue: f(part.revenue),
            cmv: f(part.cmv),
            fees:
              x.method === 'debit_card' || x.method === 'credit_card'
                ? paidCard(pays) > 0n
                  ? (part.fees * x.cents + paidCard(pays) / 2n) / paidCard(pays)
                  : 0n
                : 0n,
            taxes: f(part.taxes),
            commissions: f(part.commissions),
            other: f(part.other),
            missingSettings: part.missingSettings,
          });
          byMethod.set(x.method, acc);
        }
      }
    }
    for (const [vid, m] of out) {
      m.lastTicks = last.get(vid)?.ticks ?? null;
      const s = stockCostTicks.get(vid);
      m.avgTicks = s && s.doses > 0n ? (s.ticks + s.doses / 2n) / s.doses : null;
    }
    return { vaccines: out, byUnit, byChannel, byMonth, byManufacturer, byMethod, withoutCost, estimated };
  }

  private realizedOf(acc: Acc): StockRealized {
    const gross = acc.revenue - acc.cmv;
    const contribution = acc.missingSettings ? null : gross - acc.fees - acc.taxes - acc.commissions - acc.other;
    return {
      doses: acc.doses,
      singleDoses: acc.single,
      packageDoses: acc.pkg,
      revenue: money(acc.revenue),
      cmv: money(acc.cmv),
      cardFees: money(acc.fees),
      taxes: acc.missingSettings ? null : money(acc.taxes),
      commissions: acc.missingSettings ? null : money(acc.commissions),
      otherVariable: acc.missingSettings ? null : money(acc.other),
      grossProfit: signed(gross),
      contribution: contribution === null ? null : signed(contribution),
      grossMarginPct: pctOf(gross, acc.revenue),
      contributionMarginPct: contribution === null ? null : pctOf(contribution, acc.revenue),
    };
  }

  async profitability(auth: RequestAuth, query: StockProfitabilityQueryParsed): Promise<StockProfitability> {
    const scope = this.scopeOf(auth, query.unitId, query.periodDays, true);
    return this.db.run(async (tx) => {
      const entityIds = [...new Set(scope.units.map((u) => u.legalEntityId))];
      const settings = await this.settingsOf(tx, entityIds);
      const params = this.paramsOf(settings);
      const m = await this.metrics(tx, scope, params, true);
      const notes: string[] = [];
      const missing = settings.filter((s) => !s.settings);
      if (missing.length > 0) {
        notes.push(
          `Sem tributos e custos variáveis cadastrados para ${missing.map((s) => s.legalEntityName).join(', ')}: a margem de contribuição fica vazia.`,
        );
      }
      if (m.withoutCost > 0) {
        notes.push(
          `${m.withoutCost} dose(s) vendida(s) sem custo gravado (aplicadas antes do custo médio por CNPJ, ou sem custo informado): entram como zero no CMV.`,
        );
      }
      if (m.estimated > 0) {
        notes.push(
          `O custo das doses aplicadas é o gravado na aplicação. ${m.estimated} dose(s) vendida(s) e ainda não aplicada(s) entram pelo custo médio de hoje (estimativa).`,
        );
      }
      notes.push(
        'Tributos, comissões e outros custos são estimativas pelas alíquotas cadastradas; a taxa do cartão é a real dos títulos.',
      );
      // Potencial: os parâmetros valem quando todas as unidades são do mesmo CNPJ (ou os CNPJs têm os mesmos números).
      const distinct = new Set(
        entityIds.map((id) => {
          const p = params.get(id);
          return p
            ? `${p.raw.taxPct}|${p.raw.commissionPct}|${p.raw.otherVariablePct}|${String(p.target)}|${String(p.minimum)}`
            : 'x';
        }),
      );
      const shared = distinct.size === 1 && !distinct.has('x') ? params.get(entityIds[0]!)! : null;
      if (!shared && entityIds.length > 1 && missing.length === 0) {
        notes.push('As unidades são de CNPJs com parâmetros diferentes: a margem potencial aparece por unidade.');
      }
      const feeRules = await this.cardFeeRules(tx, scope.now);
      const rows: StockProfitabilityRow[] = [...m.vaccines.values()]
        .filter((v) => v.vaccineName !== '' && (v.usable > 0 || v.realized.doses > 0))
        .map((v) => this.rowOf(v, shared))
        .sort(
          (a, b) =>
            Number(b.realized.revenue) - Number(a.realized.revenue) ||
            a.vaccineName.localeCompare(b.vaccineName, 'pt-BR'),
        );
      const total = newAcc();
      for (const v of m.vaccines.values()) {
        total.doses += v.realized.doses;
        total.single += v.realized.single;
        total.pkg += v.realized.pkg;
        total.revenue += v.realized.revenue;
        total.cmv += v.realized.cmv;
        total.fees += v.realized.fees;
        total.taxes += v.realized.taxes;
        total.commissions += v.realized.commissions;
        total.other += v.realized.other;
        total.missingSettings ||= v.realized.missingSettings;
      }
      const unitName = new Map(scope.units.map((u) => [u.id, u.name]));
      const breakdown = (map: Map<string, Acc>, label: (k: string) => string) =>
        [...map.entries()]
          .map(([key, acc]) => {
            const r = this.realizedOf(acc);
            return {
              key,
              label: label(key),
              revenue: r.revenue,
              cardFees: r.cardFees,
              contribution: r.contribution,
              contributionMarginPct: r.contributionMarginPct,
              grossMarginPct: r.grossMarginPct,
            };
          })
          .sort((a, b) => Number(b.revenue) - Number(a.revenue) || a.label.localeCompare(b.label, 'pt-BR'));
      return {
        units: scope.units.map((u) => ({ id: u.id, name: u.name })),
        consolidated: scope.consolidated,
        periodDays: scope.periodDays,
        from: scope.from,
        to: scope.to,
        settings,
        cardFeeRules: feeRules,
        summary: this.realizedOf(total),
        rows,
        byUnit: breakdown(m.byUnit, (k) => unitName.get(k) ?? ''),
        byPaymentMethod: breakdown(m.byMethod, (k) =>
          k === 'unpaid' ? 'A receber' : PAYMENT_METHOD_LABELS[k as PaymentMethod],
        ).map((b) => ({ ...b, method: b.key as PaymentMethod | 'unpaid' })),
        byChannel: breakdown(m.byChannel, (k) => (k === 'package' ? 'Pacotes' : 'Avulsas')),
        byMonth: breakdown(m.byMonth, (k) => k).sort((a, b) => a.key.localeCompare(b.key)),
        byManufacturer: breakdown(m.byManufacturer, (k) => (k === '' ? 'Vacina com mais de um fabricante' : k)),
        notes,
      };
    });
  }

  /**
   * (ADR-0045 etapa 5) A margem potencial de cada vacina com estoque usável na unidade, pela mesma conta da
   * rentabilidade (90 dias), só quando o CNPJ da unidade tem margem alvo ou mínima. Para o alerta de margem; quem chama
   * confere `stock.costs.read`.
   */
  async marginRows(tx: TenantTransactionClient, unit: AccessibleUnit, now: Date): Promise<StockProfitabilityRow[]> {
    const params = this.paramsOf(await this.settingsOf(tx, [unit.legalEntityId])).get(unit.legalEntityId) ?? null;
    if (!params || (params.target === null && params.minimum === null)) return [];
    const since = new Date(now.getTime() - 90 * DAY_MS);
    const scope: Scope = {
      units: [unit],
      costUnitIds: [unit.id],
      consolidated: false,
      now,
      since,
      periodDays: 90,
      from: todayIn(unit.timezone, since),
      to: todayIn(unit.timezone, now),
    };
    const m = await this.metrics(tx, scope, new Map([[unit.legalEntityId, params]]), false);
    return [...m.vaccines.values()]
      .filter((v) => v.vaccineName !== '' && v.usable > 0)
      .map((v) => this.rowOf(v, params));
  }

  /**
   * (ADR-0045 etapa 5) O realizado de cada vacina vendida na unidade entre `since` e `until`, pela mesma conta da
   * rentabilidade. Para o relatório mensal de rentabilidade (a rotina; quem lê confere `stock.costs.read`).
   */
  async realizedRows(
    tx: TenantTransactionClient,
    unit: AccessibleUnit,
    since: Date,
    until: Date,
  ): Promise<{ vaccineName: string; realized: StockRealized }[]> {
    const params = this.paramsOf(await this.settingsOf(tx, [unit.legalEntityId]));
    const scope: Scope = {
      units: [unit],
      costUnitIds: [unit.id],
      consolidated: false,
      now: until,
      since,
      periodDays: Math.max(1, Math.round((until.getTime() - since.getTime()) / DAY_MS)),
      from: todayIn(unit.timezone, since),
      to: todayIn(unit.timezone, until),
    };
    const m = await this.metrics(tx, scope, params, false);
    return [...m.vaccines.values()]
      .filter((v) => v.vaccineName !== '' && v.realized.doses > 0)
      .map((v) => ({ vaccineName: v.vaccineName, realized: this.realizedOf(v.realized) }));
  }

  private rowOf(v: VaccineMetrics, p: MarginParams | null): StockProfitabilityRow {
    const price = v.priceMin;
    const cost = v.avgTicks ?? v.lastTicks;
    const alerts: StockMarginAlert[] = [];
    if (price === null) alerts.push('no_price');
    if (cost === null) alerts.push('no_cost');
    if (!p) alerts.push('no_settings');
    const priceText = price === null ? null : centsToMoney(price);
    const sim = (ticks: bigint | null) =>
      ticks === null || !p
        ? null
        : simulatePrice({
            costPerDose: ticksToUnitPrice(ticks),
            taxPct: p.raw.taxPct,
            commissionPct: p.raw.commissionPct,
            otherPct: p.raw.otherVariablePct,
            targetMarginPct: String(p.target ?? 0),
            minimumMarginPct: String(p.minimum ?? 0),
            cardFeePct: { debit: null, credit: null, installment: null },
            currentPrice: priceText,
            discountPct: '0',
          });
    const avg = sim(cost);
    const lastSim = sim(v.lastTicks);
    const contributionMarginPct = avg?.currentMargin.cash ?? null;
    const lastCostContributionPct = lastSim?.currentMargin.cash ?? null;
    let status: StockMarginStatus = 'unknown';
    if (contributionMarginPct !== null && p && (p.target !== null || p.minimum !== null)) {
      if (p.minimum !== null && contributionMarginPct < p.minimum) status = 'below_minimum';
      else if (p.target !== null && contributionMarginPct < p.target) status = 'below_target';
      else status = 'above_target';
    }
    if (status === 'below_minimum') alerts.push('below_minimum');
    if (
      p?.minimum !== null &&
      p?.minimum !== undefined &&
      status !== 'below_minimum' &&
      lastCostContributionPct !== null &&
      lastCostContributionPct < p.minimum
    ) {
      alerts.push('last_cost_drops_margin');
    }
    const costCents = cost === null ? null : Number(cost) / 100;
    return {
      vaccineId: v.vaccineId,
      vaccineName: v.vaccineName,
      manufacturers: v.manufacturers,
      price: priceText,
      priceMax: v.priceMax === null ? null : centsToMoney(v.priceMax),
      averageCost: v.avgTicks === null ? null : ticksToUnitPrice(v.avgTicks),
      lastCost: v.lastTicks === null ? null : ticksToUnitPrice(v.lastTicks),
      usableDoses: v.usable,
      capital: money(v.capitalCents),
      stockSaleValue: money(v.stockSaleCents),
      grossMarginPct:
        price !== null && costCents !== null && price > 0n
          ? round1(((Number(price) - costCents) / Number(price)) * 100)
          : null,
      markupPct:
        price !== null && costCents !== null && costCents > 0 ? round1((Number(price) / costCents - 1) * 100) : null,
      contributionMarginPct,
      lastCostContributionPct,
      targetPrice: p?.target !== null && p?.target !== undefined ? (avg?.recommended.cash ?? null) : null,
      realized: this.realizedOf(v.realized),
      status,
      alerts,
    };
  }

  private async cardFeeRules(tx: TenantTransactionClient, now: Date): Promise<StockProfitability['cardFeeRules']> {
    const rows = await tx.cardFeeRule.findMany({
      where: { validFrom: { lte: now }, acquirer: { status: 'active' } },
      select: {
        acquirerId: true,
        mode: true,
        installmentsFrom: true,
        installmentsTo: true,
        feePercent: true,
        validFrom: true,
        acquirer: { select: { name: true } },
      },
      orderBy: [{ validFrom: 'desc' }, { id: 'desc' }],
    });
    const seen = new Set<string>();
    const out: StockProfitability['cardFeeRules'] = [];
    for (const r of rows) {
      const key = `${r.acquirerId}:${r.mode}:${String(r.installmentsFrom)}:${String(r.installmentsTo)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        acquirerId: r.acquirerId,
        acquirerName: r.acquirer.name,
        mode: r.mode as CardMode,
        installmentsFrom: r.installmentsFrom,
        installmentsTo: r.installmentsTo,
        feePct: r.feePercent.toFixed(2),
      });
    }
    return out.sort(
      (a, b) =>
        a.acquirerName.localeCompare(b.acquirerName, 'pt-BR') ||
        a.mode.localeCompare(b.mode) ||
        a.installmentsFrom - b.installmentsFrom,
    );
  }

  async abc(auth: RequestAuth, query: StockAbcQueryParsed): Promise<StockAbc> {
    const isMoney = ABC_MONEY_CRITERIA.includes(query.criterion);
    const scope = this.scopeOf(auth, query.unitId, query.periodDays, isMoney);
    return this.db.run(async (tx) => {
      const entityIds = [...new Set(scope.units.map((u) => u.legalEntityId))];
      const params =
        query.criterion === 'contribution'
          ? this.paramsOf(await this.settingsOf(tx, entityIds))
          : new Map<string, MarginParams>();
      if (query.criterion === 'contribution' && entityIds.some((id) => !params.has(id))) {
        throw new ProblemException('validation_failed', {
          errors: [
            {
              path: 'criterion',
              message: 'Cadastre os tributos e custos variáveis dos CNPJs para a curva pela margem de contribuição',
            },
          ],
        });
      }
      const m = await this.metrics(tx, scope, params, false);
      const list = [...m.vaccines.values()].filter((v) => v.vaccineName !== '');
      const valueOf = (v: VaccineMetrics): bigint => {
        const r = v.realized;
        switch (query.criterion) {
          case 'revenue':
            return r.revenue;
          case 'quantity':
            return BigInt(r.doses);
          case 'contribution':
            return r.revenue - r.cmv - r.fees - r.taxes - r.commissions - r.other;
          case 'capital':
            return v.capitalCents;
          case 'stock_value':
            return v.stockSaleCents;
          case 'applied':
            return BigInt(v.applied);
        }
      };
      const values = list.map(valueOf);
      const keep = values.map((x, i) => ({ x, i })).filter(({ x }) => x !== 0n);
      const ranked = abcOf(keep.map(({ x }) => Number(x)));
      const rows = keep
        .map(({ x, i }, k) => ({
          vaccineId: list[i]!.vaccineId,
          vaccineName: list[i]!.vaccineName,
          value: isMoney ? signed(x) : x.toString(),
          ...ranked[k]!,
        }))
        .sort((a, b) => a.rank - b.rank);
      const total = keep.reduce((s, { x }) => s + (x > 0n ? x : 0n), 0n);
      return {
        units: scope.units.map((u) => ({ id: u.id, name: u.name })),
        consolidated: scope.consolidated,
        periodDays: scope.periodDays,
        from: scope.from,
        to: scope.to,
        criterion: query.criterion,
        money: isMoney,
        total: isMoney ? signed(total) : total.toString(),
        classes: (['A', 'B', 'C'] as const).map((c) => ({
          abcClass: c,
          count: rows.filter((r) => r.abcClass === c).length,
          share: round1(rows.filter((r) => r.abcClass === c).reduce((s, r) => s + r.share, 0)),
        })),
        rows,
      };
    });
  }
}

/** Total pago em cartão na venda (a taxa do cartão só vai para as formas de cartão). */
function paidCard(pays: readonly { method: PaymentMethod; cents: bigint }[]): bigint {
  return pays.filter((p) => p.method === 'debit_card' || p.method === 'credit_card').reduce((n, p) => n + p.cents, 0n);
}
