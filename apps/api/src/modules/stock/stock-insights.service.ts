import { Injectable } from '@nestjs/common';
import {
  STOCK_ASSISTANT_CATALOG,
  STOCK_ASSISTANT_MAX_ROWS,
  STOCK_INSIGHT_FORECAST_DAYS,
  STOCK_INSIGHT_FORECAST_METHOD,
  STOCK_MARGIN_ALERT_LABELS,
  STOCK_MARGIN_STATUS_LABELS,
  STOCK_PLANNING_RULES,
  centsToMoney,
  stockAlertThresholdOf,
  ticksToUnitPrice,
  unitPriceToTicks,
  type StockAlertKind,
  type StockAssistantAnswer,
  type StockAssistantQuestion,
  type StockAssistantQueryParsed,
  type StockInsightForecastRow,
  type StockInsights,
  type StockInsightsQueryParsed,
  type StockScheduledReportColumn,
} from '@sl/contracts';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { intercompanyConfig } from '../finance/intercompany-ledger.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { COST_EVENTS_SQL, CURRENT_COST_SQL, costKey, currentCosts } from './stock-costs.js';
import { pendingCostShares, StockCenterService } from './stock-center.service.js';
import { StockIntelligenceService } from './stock-intelligence.service.js';
import { transferPlan, type UnitVaccinePlan } from './stock-planning.js';
import { purchaseNeeds } from './stock-routine-work.js';
import { costIncreases, loadPlans, noMovementRows, stockLevelOf } from './stock-signals.js';
import { todayIn } from './stock-views.js';

/*
 * ADR-0045, etapa 5: os gráficos gerenciais (seção 44) e o assistente sem IA (seção 45).
 * Só leitura, só com o que o sistema já tem. Nada sai do servidor e nada vai a um provedor; nenhuma resposta compra,
 * transfere, ajusta ou descarta: só informa e leva à tela de origem. Nenhum nome de paciente.
 */

const DAY_MS = 86_400_000;
const brDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const plural = (n: number, one: string, many: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
const reais = (cents: bigint) =>
  `R$ ${(cents / 100n).toLocaleString('pt-BR')},${String(cents % 100n).padStart(2, '0')}`;
/** Numeric da média ponderada dos recebimentos. Arredonda na quinta casa sem passar por ponto flutuante. */
const ticksOf = (perDose: string | null): bigint | null => {
  if (!perDose) return null;
  const [inteiro, fracao = ''] = perDose.split('.');
  return unitPriceToTicks(`${inteiro}.${fracao.slice(0, 4)}`) + (Number(fracao[4] ?? '0') >= 5 ? 1n : 0n);
};
/** Doses × décimos de milésimo → centavos, arredondando uma vez só. */
const centsOfTicks = (ticks: bigint) => (ticks + 50n) / 100n;
const round2 = (v: number) => Math.round(v * 100) / 100;

function monthKeysOf(today: string, months: number): string[] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const out: string[] = [];
  for (let i = months - 1; i >= 0; i--) out.push(new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
  return out;
}

type Cell = string | number | null;
type Row = Record<string, Cell>;
interface Built {
  answer: string;
  method: string;
  period: { from: string; to: string; label: string };
  columns: StockScheduledReportColumn[];
  rows: Row[];
  notes?: string[];
}
const col = (key: string, label: string, type: StockScheduledReportColumn['type'], cost = false) => ({
  key,
  label,
  type,
  cost,
});

@Injectable()
export class StockInsightsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly center: StockCenterService,
    private readonly intelligence: StockIntelligenceService,
  ) {}

  /** Unidades em que a pessoa lê o estoque (e, se pedido, a de `unitId`). */
  private scope(auth: RequestAuth, unitId: string | undefined, permission: 'stock.read' | 'stock.costs.read') {
    const units = auth.units
      .filter((u) => hasAt(auth.grants, u.id, 'stock.read') && hasAt(auth.grants, u.id, permission))
      .filter((u) => !unitId || u.id === unitId)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    if (unitId && units.length === 0) {
      if (permission === 'stock.costs.read' && auth.units.some((u) => u.id === unitId)) {
        throw new ProblemException('access.forbidden');
      }
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você pode consultar o estoque' }],
      });
    }
    if (units.length === 0) throw new ProblemException('access.forbidden');
    return units;
  }

  // ---------------------------------------------------------------- gráficos (seção 44)

  async insights(auth: RequestAuth, query: StockInsightsQueryParsed): Promise<StockInsights> {
    const units = this.scope(auth, query.unitId, 'stock.read');
    const ids = units.map((u) => u.id);
    const now = this.clock.now();
    const today = todayIn(units[0]!.timezone, now);
    const months = Number(query.months);
    const monthKeys = monthKeysOf(today, months);
    const from = `${monthKeys[0]!}-01`;
    // Margem de dois dias: o mês de cada movimento é o do fuso da unidade dele (o filtro fino é pela chave do mês).
    const since = new Date(Date.parse(`${from}T00:00:00Z`) - 2 * DAY_MS);
    const financial = units.every((u) => hasAt(auth.grants, u.id, 'stock.costs.read'));
    const salesUnits = units.filter((u) => hasAt(auth.grants, u.id, 'sales.read'));
    const vaccineId = query.vaccineId ?? null;

    return this.db.run(async (tx) => {
      let vaccine: { id: string; name: string } | null = null;
      if (vaccineId) {
        vaccine = await tx.vaccine.findFirst({ where: { id: vaccineId }, select: { id: true, name: true } });
        if (!vaccine) {
          throw new ProblemException('validation_failed', {
            errors: [{ path: 'vaccineId', message: 'Selecione uma vacina cadastrada' }],
          });
        }
      }

      // Entradas e saídas por mês (o razão: só INSERT; o estorno entra com o próprio sinal).
      const flowRows = await tx.$queryRaw<
        { month: string; kind: string; delta: number; plus: number; minus: number }[]
      >`
        WITH physical AS (
          SELECT to_char(m.recorded_at AT TIME ZONE u.timezone, 'YYYY-MM') AS month, m.kind, m.on_hand_delta AS delta
            FROM stock_movements m
            JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
            JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
            JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
           WHERE m.unit_id = ANY(${ids}::uuid[]) AND m.recorded_at >= ${since} AND m.on_hand_delta <> 0
             AND (${vaccineId}::uuid IS NULL OR p.vaccine_id = ${vaccineId}::uuid)
             -- As duas pernas da regularização se anulam no físico, sem nova entrada nem saída.
             AND NOT EXISTS (SELECT 1 FROM stock_requests q WHERE q.tenant_id = m.tenant_id
                AND q.id = m.request_id AND q.kind = 'pending_completion')
          UNION ALL
          SELECT to_char(m.recorded_at AT TIME ZONE u.timezone, 'YYYY-MM'), m.kind, m.doses_delta
            FROM stock_pending_movements m
            JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
            JOIN stock_pending_items i ON i.tenant_id = m.tenant_id AND i.id = m.pending_item_id
           WHERE m.unit_id = ANY(${ids}::uuid[]) AND m.recorded_at >= ${since} AND m.kind <> 'completion'
             AND (${vaccineId}::uuid IS NULL OR i.vaccine_id = ${vaccineId}::uuid)
        )
        SELECT month, kind, sum(delta)::int AS delta,
               coalesce(sum(delta) FILTER (WHERE delta > 0), 0)::int AS plus,
               coalesce(sum(-delta) FILTER (WHERE delta < 0), 0)::int AS minus
          FROM physical GROUP BY month, kind`;
      const flows = monthKeys.map((month) => {
        const rows = flowRows.filter((r) => r.month === month);
        return {
          month,
          entries: rows.reduce((s, r) => s + r.plus, 0),
          outflows: rows.reduce((s, r) => s + r.minus, 0),
          byKind: Object.fromEntries(rows.filter((r) => r.delta !== 0).map((r) => [r.kind, r.delta])),
        };
      });

      // Físico no fim de cada mês, por lote (todo o razão do lote), e o valor das doses com custo pela média do CNPJ
      // naquele fim de mês (ADR-0053). O mês que acabou antes do ponto de partida não tem custo.
      const lotMonths = await tx.$queryRaw<
        {
          lot_id: string;
          month: string;
          delta: number;
          costed: number;
          pool_key: string | null;
          per_dose: string | null;
          pending_key: string | null;
        }[]
      >`
        WITH mv AS (
          SELECT m.unit_id, m.lot_id, to_char(m.recorded_at AT TIME ZONE u.timezone, 'YYYY-MM') AS month,
                 sum(m.on_hand_delta)::int AS delta
            FROM stock_movements m
            JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
            JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
            JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
           WHERE m.unit_id = ANY(${ids}::uuid[]) AND (${vaccineId}::uuid IS NULL OR p.vaccine_id = ${vaccineId}::uuid)
           GROUP BY 1, 2, 3),
        ce AS (
          SELECT e.unit_id, e.lot_id, to_char(e.recorded_at AT TIME ZONE u.timezone, 'YYYY-MM') AS month,
                 sum(e.doses)::int AS costed
            FROM (${COST_EVENTS_SQL}) e
            JOIN units u ON u.tenant_id = e.tenant_id AND u.id = e.unit_id
           WHERE e.unit_id = ANY(${ids}::uuid[])
           GROUP BY 1, 2, 3)
        SELECT concat(x.unit_id, ':', x.lot_id) AS lot_id, x.month, x.delta, x.costed,
               concat(u.legal_entity_id, ':', l.product_id) AS pool_key, NULL::text AS per_dose, NULL::text AS pending_key
          FROM (SELECT unit_id, lot_id, month, coalesce(mv.delta, 0) AS delta, coalesce(ce.costed, 0) AS costed
                  FROM mv FULL JOIN ce USING (unit_id, lot_id, month)) x
          JOIN units u ON u.id = x.unit_id
          JOIN stock_lots l ON l.tenant_id = u.tenant_id AND l.id = x.lot_id
          JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         WHERE ${vaccineId}::uuid IS NULL OR p.vaccine_id = ${vaccineId}::uuid
        UNION ALL
        SELECT concat('pending:', i.id), to_char(m.recorded_at AT TIME ZONE u.timezone, 'YYYY-MM'),
               sum(m.doses_delta)::int, CASE WHEN i.unit_cost_per_dose IS NULL THEN 0 ELSE sum(m.doses_delta)::int END,
               NULL::text, i.unit_cost_per_dose::text, concat(i.unit_id, ':', i.vaccine_id)
          FROM stock_pending_movements m
          JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
          JOIN stock_pending_items i ON i.tenant_id = m.tenant_id AND i.id = m.pending_item_id
         WHERE m.unit_id = ANY(${ids}::uuid[]) AND (${vaccineId}::uuid IS NULL OR i.vaccine_id = ${vaccineId}::uuid)
         GROUP BY 1, 2, i.unit_cost_per_dose, i.unit_id, i.vaccine_id`;
      // A posição de custo de cada apresentação no CNPJ (todas as unidades dele), mês a mês.
      const poolMonths = await tx.$queryRaw<{ pool_key: string; month: string; doses: number; value: string }[]>`
        SELECT concat(u.legal_entity_id, ':', l.product_id) AS pool_key,
               to_char(e.recorded_at AT TIME ZONE u.timezone, 'YYYY-MM') AS month,
               sum(e.doses)::int AS doses, round(sum(e.value), 4)::text AS value
          FROM (${COST_EVENTS_SQL}) e
          JOIN units u ON u.tenant_id = e.tenant_id AND u.id = e.unit_id
          JOIN stock_lots l ON l.tenant_id = e.tenant_id AND l.id = e.lot_id
          JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         WHERE u.legal_entity_id IN (SELECT su.legal_entity_id FROM units su WHERE su.id = ANY(${ids}::uuid[]))
           AND (${vaccineId}::uuid IS NULL OR p.vaccine_id = ${vaccineId}::uuid)
         GROUP BY 1, 2`;
      const pools = new Map<string, { month: string; doses: number; ticks: bigint }[]>();
      for (const r of poolMonths) {
        const entry = { month: r.month, doses: r.doses, ticks: unitPriceToTicks(r.value) };
        pools.set(r.pool_key, [...(pools.get(r.pool_key) ?? []), entry]);
      }
      const averageAt = (poolKey: string, month: string): bigint | null => {
        let poolDoses = 0;
        let value = 0n;
        for (const e of pools.get(poolKey) ?? []) {
          if (e.month > month) continue;
          poolDoses += e.doses;
          value += e.ticks;
        }
        return poolDoses > 0 ? (value + BigInt(poolDoses) / 2n) / BigInt(poolDoses) : null;
      };
      const byLot = new Map<
        string,
        {
          ticks: bigint | null;
          poolKey: string | null;
          pendingKey: string | null;
          deltas: { month: string; delta: number; costed: number }[];
        }
      >();
      for (const r of lotMonths) {
        const lot = byLot.get(r.lot_id) ?? {
          ticks: ticksOf(r.per_dose),
          poolKey: r.pool_key,
          pendingKey: r.pending_key,
          deltas: [],
        };
        lot.deltas.push({ month: r.month, delta: r.delta, costed: r.costed });
        byLot.set(r.lot_id, lot);
      }
      let withoutCostEver = false;
      const stock = monthKeys.map((month) => {
        const share = pendingCostShares();
        let doses = 0;
        let costed = 0;
        let ticks = 0n;
        let cents = 0n;
        for (const lot of byLot.values()) {
          const until = lot.deltas.filter((d) => d.month <= month);
          const onHand = Math.max(
            0,
            until.reduce((s, d) => s + d.delta, 0),
          );
          if (onHand === 0) continue;
          doses += onHand;
          const perDose = lot.poolKey ? averageAt(lot.poolKey, month) : lot.ticks;
          const known = Math.min(
            onHand,
            until.reduce((s, d) => s + d.costed, 0),
          );
          if (perDose === null || known <= 0) continue;
          costed += known;
          const amount = perDose * BigInt(known);
          ticks += amount;
          cents += lot.pendingKey ? share(lot.pendingKey, amount) : centsOfTicks(amount);
        }
        if (doses > costed) withoutCostEver = true;
        return {
          month,
          doses,
          value: financial && (doses === 0 || costed > 0) ? centsToMoney(cents) : null,
          averageCost:
            financial && costed > 0 ? ticksToUnitPrice((ticks + BigInt(costed) / 2n) / BigInt(costed)) : null,
          dosesWithoutCost: financial ? doses - costed : 0,
        };
      });

      // Preço de aquisição: o custo das notas não estornadas ÷ doses compradas (sem bonificação).
      const buys = await tx.$queryRaw<{ month: string; receipts: number; doses: number; per_dose: string | null }[]>`
        SELECT to_char(r.received_at AT TIME ZONE u.timezone, 'YYYY-MM') AS month, count(DISTINCT r.id)::int AS receipts,
               coalesce(sum(ri.doses), 0)::int AS doses,
               round(sum(ri.acquisition_cost) / NULLIF(sum(ri.doses), 0), 4)::text AS per_dose
          FROM stock_receipt_items ri
          JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
          JOIN units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
          JOIN vaccine_products p ON p.tenant_id = ri.tenant_id AND p.id = ri.product_id
         WHERE r.unit_id = ANY(${ids}::uuid[]) AND r.reversed_at IS NULL AND NOT ri.is_bonus
           AND r.received_at >= ${since} AND (${vaccineId}::uuid IS NULL OR p.vaccine_id = ${vaccineId}::uuid)
         GROUP BY 1`;
      const acquisition = monthKeys.map((month) => {
        const b = buys.find((x) => x.month === month);
        return {
          month,
          receipts: b?.receipts ?? 0,
          doses: b?.doses ?? 0,
          averageCostPerDose: financial && b?.per_dose ? ticksToUnitPrice(unitPriceToTicks(b.per_dose)) : null,
        };
      });

      // Vendas (doses das vendas confirmadas), só nas unidades em que a pessoa vê vendas.
      const salesIds = salesUnits.map((u) => u.id);
      const sold =
        salesIds.length === 0
          ? []
          : await tx.$queryRaw<{ month: string; channel: 'single' | 'package'; doses: number }[]>`
        SELECT month, channel, sum(doses)::int AS doses FROM (
          SELECT to_char(s.confirmed_at AT TIME ZONE u.timezone, 'YYYY-MM') AS month, 'single'::text AS channel,
                 (si.quantity - si.cancelled_quantity)::int AS doses
            FROM sale_items si
            JOIN sales s ON s.tenant_id = si.tenant_id AND s.id = si.sale_id
            JOIN units u ON u.tenant_id = s.tenant_id AND u.id = s.unit_id
           WHERE s.unit_id = ANY(${salesIds}::uuid[]) AND s.status <> 'cancelled' AND s.confirmed_at IS NOT NULL
             AND s.confirmed_at >= ${since} AND si.item_kind = 'vaccine' AND si.vaccine_id IS NOT NULL
             AND si.quantity > si.cancelled_quantity
             AND (${vaccineId}::uuid IS NULL OR si.vaccine_id = ${vaccineId}::uuid)
          UNION ALL
          SELECT to_char(s.confirmed_at AT TIME ZONE u.timezone, 'YYYY-MM'), 'package'::text, 1
            FROM dose_entitlements e
            JOIN sale_items si ON si.tenant_id = e.tenant_id AND si.id = e.sale_item_id
            JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
            JOIN units u ON u.tenant_id = s.tenant_id AND u.id = s.unit_id
           WHERE s.unit_id = ANY(${salesIds}::uuid[]) AND s.status <> 'cancelled' AND s.confirmed_at IS NOT NULL
             AND s.confirmed_at >= ${since} AND si.item_kind = 'package' AND e.status <> 'cancelled'
             AND (${vaccineId}::uuid IS NULL OR e.vaccine_id = ${vaccineId}::uuid)
        ) x GROUP BY 1, 2`;
      const sales = monthKeys.map((month) => {
        const single = sold.find((s) => s.month === month && s.channel === 'single')?.doses ?? 0;
        const pkg = sold.find((s) => s.month === month && s.channel === 'package')?.doses ?? 0;
        return { month, doses: single + pkg, singleDoses: single, packageDoses: pkg };
      });

      // Previsão (estimativa): o planejamento da etapa 3 para 30 dias, somado por vacina.
      const plans = (await loadPlans(tx, units, now, STOCK_INSIGHT_FORECAST_DAYS)).filter(
        (p) => !vaccineId || p.vaccineId === vaccineId,
      );
      const needs = await purchaseNeeds(tx, units, plans);
      const forecast = new Map<string, StockInsightForecastRow & { histories: UnitVaccinePlan['history'][] }>();
      for (const p of plans) {
        const f = forecast.get(p.vaccineId) ?? {
          vaccineId: p.vaccineId,
          vaccineName: p.vaccineName,
          dailyAverage: 0,
          committed: 0,
          demand: 0,
          usable: 0,
          purchaseNeed: 0,
          history: 'none' as const,
          histories: [],
        };
        f.dailyAverage = round2(f.dailyAverage + p.dailyAverage);
        f.committed += p.committed;
        f.demand += p.demand;
        f.usable += p.usable;
        f.purchaseNeed += needs.get(`${p.unitId}:${p.vaccineId}`) ?? 0;
        f.histories.push(p.history);
        forecast.set(p.vaccineId, f);
      }
      const forecastRows = [...forecast.values()]
        .filter((f) => f.dailyAverage > 0 || f.committed > 0 || f.usable > 0 || f.purchaseNeed > 0)
        .map(({ histories, ...f }) => ({
          ...f,
          history: histories.every((h) => h === 'none')
            ? ('none' as const)
            : histories.some((h) => h === 'short')
              ? ('short' as const)
              : ('ok' as const),
        }))
        .sort(
          (a, b) =>
            b.purchaseNeed - a.purchaseNeed ||
            b.demand - a.demand ||
            a.vaccineName.localeCompare(b.vaccineName, 'pt-BR'),
        );

      const notes: string[] = [];
      if (!financial)
        notes.push('Valores de custo só aparecem para quem vê os custos de todas as unidades da consulta.');
      if (units.length > 1) {
        notes.push('Com mais de uma unidade, as transferências entre elas aparecem nas entradas e nas saídas.');
      }
      if (financial && withoutCostEver) notes.push('Doses sem custo conhecido ficam fora do valor e do custo médio.');
      if (salesUnits.length === 0) notes.push('As vendas aparecem só para quem vê as vendas da unidade.');
      else if (salesUnits.length < units.length) notes.push('As vendas são só das unidades em que você vê as vendas.');

      return {
        units: units.map((u) => ({ id: u.id, name: u.name })),
        consolidated: units.length > 1,
        months,
        from,
        to: today,
        monthKeys,
        vaccine,
        financial,
        flows,
        stock,
        acquisition,
        sales: { available: salesUnits.length > 0, rows: salesUnits.length > 0 ? sales : [] },
        forecast: {
          horizonDays: STOCK_INSIGHT_FORECAST_DAYS,
          method: STOCK_INSIGHT_FORECAST_METHOD,
          rows: forecastRows,
        },
        notes,
      };
    });
  }

  // ---------------------------------------------------------------- assistente sem IA (seção 45)

  async answer(
    auth: RequestAuth,
    question: StockAssistantQuestion,
    query: StockAssistantQueryParsed,
  ): Promise<StockAssistantAnswer> {
    const def = STOCK_ASSISTANT_CATALOG[question];
    const units = this.scope(auth, query.unitId, def.costs ? 'stock.costs.read' : 'stock.read');
    const now = this.clock.now();
    const today = todayIn(units[0]!.timezone, now);
    const built = await this.build(auth, question, units, query.unitId, now, today);
    return {
      question,
      label: def.label,
      answer: built.answer,
      source: def.source,
      method: built.method,
      period: built.period,
      units: units.map((u) => ({ id: u.id, name: u.name })),
      generatedAt: now.toISOString(),
      href: def.href,
      columns: built.columns,
      rows: built.rows.slice(0, STOCK_ASSISTANT_MAX_ROWS),
      truncated: built.rows.length > STOCK_ASSISTANT_MAX_ROWS,
      notes: built.notes ?? [],
    };
  }

  private async build(
    auth: RequestAuth,
    question: StockAssistantQuestion,
    units: AccessibleUnit[],
    unitId: string | undefined,
    now: Date,
    today: string,
  ): Promise<Built> {
    const nameOf = new Map(units.map((u) => [u.id, u.name]));
    const ids = units.map((u) => u.id);
    const window90 = {
      from: new Date(Date.parse(`${today}T12:00:00Z`) - STOCK_PLANNING_RULES.historyWindowDays * DAY_MS)
        .toISOString()
        .slice(0, 10),
      to: today,
    };
    const ahead = (days: number) =>
      new Date(Date.parse(`${today}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
    const planMethod = (days: number) =>
      `Estimativa, não número certo: saída média por dia das aplicações (menos estornos) dos últimos ` +
      `${String(STOCK_PLANNING_RULES.historyWindowDays)} dias × ${String(days)} dias, ou as doses já agendadas e pendentes ` +
      `de pacote, se forem mais.`;

    switch (question) {
      case 'buy_this_week': {
        const plans = await this.db.run((tx) => loadPlans(tx, units, now, 7));
        const needs = await this.db.run((tx) => purchaseNeeds(tx, units, plans));
        const rows = plans
          .map((p) => ({ p, need: needs.get(`${p.unitId}:${p.vaccineId}`) ?? 0 }))
          .filter((x) => x.need > 0)
          .sort((a, b) => b.need - a.need || a.p.vaccineName.localeCompare(b.p.vaccineName, 'pt-BR'));
        const total = rows.reduce((s, x) => s + x.need, 0);
        return {
          answer:
            rows.length === 0
              ? 'Pela conta da sugestão de compra, nenhuma vacina precisa ser comprada para os próximos 7 dias.'
              : `Pela conta da sugestão de compra, ${plural(rows.length, 'vacina precisa', 'vacinas precisam')} de compra para os próximos 7 dias: ${plural(total, 'dose', 'doses')} ao todo (estimativa).`,
          method: `${planMethod(7)} Compra = saída prevista + mínimo − utilizáveis antes de vencer − pedido − chegando − o que outra unidade pode mandar.`,
          period: {
            from: window90.from,
            to: ahead(7),
            label: `Saída média dos últimos 90 dias; previsão até ${brDate(ahead(7))}`,
          },
          columns: [
            col('vaccine', 'Vacina', 'text'),
            col('unit', 'Unidade', 'text'),
            col('need', 'Comprar (doses, estimativa)', 'integer'),
            col('demand', 'Saída prevista em 7 dias', 'integer'),
            col('usable', 'Utilizáveis', 'integer'),
            col('minimum', 'Mínimo', 'integer'),
          ],
          rows: rows.map(({ p, need }) => ({
            vaccine: p.vaccineName,
            unit: nameOf.get(p.unitId) ?? '',
            need,
            demand: p.demand,
            usable: p.usable,
            minimum: p.minimum,
          })),
          notes: ['A compra é sempre feita por uma pessoa, na sugestão de compra.'],
        };
      }
      case 'rupture_7d':
      case 'excess_stock':
      case 'package_doses_needed':
        return this.planAnswer(question, units, now, today, window90, ahead, planMethod, nameOf);
      case 'stock_investment': {
        const rows = await this.db.run(
          (tx) =>
            tx.$queryRaw<
              {
                unit_id: string;
                vaccine_id: string;
                vaccine: string;
                on_hand: number;
                costed: number;
                per_dose: string | null;
                pending: boolean;
              }[]
            >`
            SELECT b.unit_id::text, v.id::text AS vaccine_id, v.name AS vaccine, b.on_hand::int, c.costed,
                   c.per_dose::text AS per_dose, false AS pending
              FROM stock_balances b
              JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
              JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
              JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id
              JOIN (${CURRENT_COST_SQL}) c ON c.unit_id = b.unit_id AND c.lot_id = b.lot_id
             WHERE b.unit_id = ANY(${ids}::uuid[]) AND b.on_hand > 0
            UNION ALL
            -- (0.57.0) As doses com cadastro pendente: no físico, com o custo informado no saldo inicial.
            SELECT i.unit_id::text, v.id::text, v.name AS vaccine, i.doses_remaining::int, i.doses_remaining::int,
                   i.unit_cost_per_dose::text, true
              FROM stock_pending_items i
              JOIN vaccines v ON v.tenant_id = i.tenant_id AND v.id = i.vaccine_id
             WHERE i.unit_id = ANY(${ids}::uuid[]) AND i.doses_remaining > 0`,
        );
        const groups = new Map<
          string,
          { unit: string; vaccine: string; doses: number; cents: bigint; noCost: number }
        >();
        const share = pendingCostShares();
        for (const r of rows) {
          const k = `${r.unit_id}:${r.vaccine_id}`;
          const g = groups.get(k) ?? {
            unit: nameOf.get(r.unit_id) ?? '',
            vaccine: r.vaccine,
            doses: 0,
            cents: 0n,
            noCost: 0,
          };
          g.doses += r.on_hand;
          const t = ticksOf(r.per_dose);
          if (t === null) g.noCost += r.on_hand;
          else {
            g.noCost += r.on_hand - r.costed;
            const amount = t * BigInt(r.costed);
            g.cents += r.pending ? share(k, amount) : centsOfTicks(amount);
          }
          groups.set(k, g);
        }
        const list = [...groups.values()].sort((a, b) => (b.cents > a.cents ? 1 : b.cents < a.cents ? -1 : 0));
        const total = list.reduce((s, g) => s + g.cents, 0n);
        const doses = list.reduce((s, g) => s + g.doses, 0);
        const noCost = list.reduce((s, g) => s + g.noCost, 0);
        return {
          answer:
            noCost > 0
              ? noCost === doses
                ? `As ${plural(doses, 'dose', 'doses')} em estoque ainda não têm custo informado.`
                : `Investimento parcial de ${reais(total)}. Faltam os custos de ${plural(noCost, 'dose', 'doses')} das ${plural(doses, 'dose', 'doses')} no físico.`
              : `Há ${reais(total)} investidos em estoque, em ${plural(doses, 'dose', 'doses')} no físico.`,
          method:
            'Doses no físico (inclui as reservadas, as bloqueadas, as vencidas ainda não descartadas e as com cadastro pendente) × custo médio por dose do produto no CNPJ da unidade (o custo informado, nas de cadastro pendente).',
          period: { from: today, to: today, label: `Saldo de hoje (${brDate(today)})` },
          columns: [
            col('vaccine', 'Vacina', 'text'),
            col('unit', 'Unidade', 'text'),
            col('doses', 'Doses no físico', 'integer'),
            col('value', 'Valor de custo', 'money', true),
          ],
          rows: list.map((g) => ({
            vaccine: g.vaccine,
            unit: g.unit,
            doses: g.doses,
            // Sem nenhuma dose com custo, o valor fica vazio ("—"), não zero.
            value: g.noCost === g.doses ? null : centsToMoney(g.cents),
          })),
          notes: noCost > 0 ? [`${plural(noCost, 'dose', 'doses')} sem custo ficaram fora do valor.`] : [],
        };
      }
      case 'top_margin':
      case 'price_review': {
        const data = await this.intelligence.profitability(auth, { unitId, periodDays: '90' });
        const period = {
          from: data.from,
          to: data.to,
          label: `Vendas e custos de ${brDate(data.from)} a ${brDate(data.to)}`,
        };
        const pct = (v: number | null) => (v === null ? null : v);
        if (question === 'top_margin') {
          const rows = data.rows
            .filter((r) => r.contributionMarginPct !== null)
            .sort((a, b) => b.contributionMarginPct! - a.contributionMarginPct!);
          const best = rows[0];
          return {
            answer: best
              ? `A maior margem de contribuição é de ${best.vaccineName}: ${best.contributionMarginPct!.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%.`
              : 'Nenhuma vacina tem margem de contribuição calculada (falta preço, custo ou o cadastro de tributos do CNPJ).',
            method:
              'Margem de contribuição pelo preço vigente e pelo custo médio, menos tributos, comissões e outras despesas variáveis cadastrados no CNPJ (a mesma conta da tela Rentabilidade).',
            period,
            columns: [
              col('vaccine', 'Vacina', 'text'),
              col('contribution', 'Margem de contribuição', 'percent', true),
              col('gross', 'Margem bruta', 'percent', true),
              col('price', 'Preço', 'money'),
            ],
            rows: rows.map((r) => ({
              vaccine: r.vaccineName,
              contribution: pct(r.contributionMarginPct),
              gross: pct(r.grossMarginPct),
              price: r.price,
            })),
            notes: data.notes,
          };
        }
        const review = data.rows.filter((r) =>
          r.alerts.some((a) => a === 'below_minimum' || a === 'last_cost_drops_margin' || a === 'no_price'),
        );
        return {
          answer:
            review.length === 0
              ? 'Nenhuma vacina está com a margem abaixo do mínimo, sem preço ou com o último custo derrubando a margem.'
              : `${plural(review.length, 'vacina precisa', 'vacinas precisam')} de revisão de preço. A mudança de preço é sempre feita pelo gestor.`,
          method:
            'Vacinas com margem de contribuição abaixo do mínimo do CNPJ, sem preço vigente, ou cujo último custo levaria a margem abaixo do mínimo (a mesma conta da tela Rentabilidade).',
          period,
          columns: [
            col('vaccine', 'Vacina', 'text'),
            col('status', 'Situação', 'text'),
            col('reasons', 'Motivos', 'text'),
            col('contribution', 'Margem de contribuição', 'percent', true),
            col('price', 'Preço', 'money'),
            col('target', 'Preço para a meta', 'money', true),
          ],
          rows: review.map((r) => ({
            vaccine: r.vaccineName,
            status: STOCK_MARGIN_STATUS_LABELS[r.status],
            reasons: r.alerts.map((a) => STOCK_MARGIN_ALERT_LABELS[a]).join('; '),
            contribution: pct(r.contributionMarginPct),
            price: r.price,
            target: r.targetPrice,
          })),
          notes: [...data.notes, 'O sistema não muda preço sozinho.'],
        };
      }
      case 'near_expiry': {
        const rows = await this.db.run(
          (tx) =>
            tx.$queryRaw<
              {
                unit_id: string;
                vaccine: string;
                lot_number: string;
                expires_on: string;
                on_hand: number;
                free: number;
              }[]
            >`
            SELECT b.unit_id::text, v.name AS vaccine, l.lot_number, l.expires_on::text, b.on_hand::int,
                   greatest(b.on_hand - b.reserved - b.blocked, 0)::int AS free
              FROM stock_balances b
              JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
              JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
              JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id
              JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
             WHERE b.unit_id = ANY(${ids}::uuid[]) AND b.on_hand > 0
               AND l.expires_on >= (${now}::timestamptz AT TIME ZONE u.timezone)::date
               AND l.expires_on <= (${now}::timestamptz AT TIME ZONE u.timezone)::date + 30
             ORDER BY l.expires_on, v.name, l.lot_number`,
        );
        const doses = rows.reduce((s, r) => s + r.on_hand, 0);
        return {
          answer:
            rows.length === 0
              ? 'Nenhum lote com saldo vence nos próximos 30 dias.'
              : `${plural(rows.length, 'lote vence', 'lotes vencem')} nos próximos 30 dias, com ${plural(doses, 'dose', 'doses')} no físico.`,
          method: 'Lotes com saldo no físico e validade entre hoje e daqui a 30 dias (no fuso de cada unidade).',
          period: { from: today, to: ahead(30), label: `De ${brDate(today)} a ${brDate(ahead(30))}` },
          columns: [
            col('vaccine', 'Vacina', 'text'),
            col('lot', 'Lote', 'text'),
            col('unit', 'Unidade', 'text'),
            col('expiresOn', 'Validade', 'date'),
            col('onHand', 'Doses no físico', 'integer'),
            col('free', 'Livres', 'integer'),
          ],
          rows: rows.map((r) => ({
            vaccine: r.vaccine,
            lot: r.lot_number,
            unit: nameOf.get(r.unit_id) ?? '',
            expiresOn: r.expires_on,
            onHand: r.on_hand,
            free: r.free,
          })),
        };
      }
      case 'expiry_loss_30d': {
        const plans = await this.db.run((tx) => loadPlans(tx, units, now, 30));
        const atRisk: { p: UnitVaccinePlan; lot: UnitVaccinePlan['lots'][number]; doses: number }[] = [];
        for (const p of plans) {
          p.lots.forEach((lot, i) => {
            const doses = p.atRiskByLot[i] ?? 0;
            if (doses > 0 && lot.daysToExpiry <= 30) atRisk.push({ p, lot, doses });
          });
        }
        const costOf = await this.db.run((tx) => currentCosts(tx, ids));
        let total = 0n;
        let noCost = 0;
        const rows = atRisk
          .map((x) => {
            const cost = costOf.get(costKey(x.p.unitId, x.lot.lotId));
            const known = cost ? Math.min(x.doses, cost.costed) : 0;
            const cents = cost ? centsOfTicks(cost.ticks * BigInt(known)) : null;
            noCost += x.doses - known;
            if (cents !== null) total += cents;
            return {
              vaccine: x.p.vaccineName,
              lot: x.lot.lotNumber,
              unit: nameOf.get(x.p.unitId) ?? '',
              expiresOn: x.lot.expiresOn,
              doses: x.doses,
              value: cents === null ? null : centsToMoney(cents),
            };
          })
          .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
        const doses = rows.reduce((s, r) => s + r.doses, 0);
        return {
          answer:
            rows.length === 0
              ? 'Pela saída média, nenhuma dose deve vencer sem uso nos próximos 30 dias (estimativa).'
              : `Pela saída média, ${plural(doses, 'dose pode', 'doses podem')} vencer sem uso nos próximos 30 dias. ${noCost === doses ? 'Sem custo informado para estimar o valor.' : `Valor estimado${noCost ? ' parcial' : ''} de ${reais(total)}.`}`,
          method:
            'Estimativa, não número certo: as doses de cada lote que não seriam usadas antes de vencer, saindo pelo FEFO no ritmo da saída média dos últimos 90 dias (ou do comprometido, se for maior), × o custo médio por dose do produto no CNPJ da unidade.',
          period: {
            from: today,
            to: ahead(30),
            label: `Lotes que vencem até ${brDate(ahead(30))}; saída média dos últimos 90 dias`,
          },
          columns: [
            col('vaccine', 'Vacina', 'text'),
            col('lot', 'Lote', 'text'),
            col('unit', 'Unidade', 'text'),
            col('expiresOn', 'Validade', 'date'),
            col('doses', 'Doses que podem vencer', 'integer'),
            col('value', 'Valor de custo', 'money', true),
          ],
          rows,
          notes: noCost > 0 ? [`${plural(noCost, 'dose', 'doses')} sem custo ficaram fora do valor.`] : [],
        };
      }
      case 'cheapest_supplier': {
        const data = await this.intelligence.supplierComparison(auth, { months: 12 });
        const rows = data.vaccines
          .filter((v) => v.suppliers.length > 0)
          .map((v) => {
            const best = [...v.suppliers].sort((a, b) =>
              unitPriceToTicks(a.averageCost) < unitPriceToTicks(b.averageCost) ? -1 : 1,
            )[0]!;
            return {
              vaccine: v.vaccineName,
              supplier: best.supplierName,
              cost: centsToMoney(centsOfTicks(unitPriceToTicks(best.averageCost))),
              receipts: best.receipts,
              compared: v.suppliers.length,
            };
          })
          .sort((a, b) => a.vaccine.localeCompare(b.vaccine, 'pt-BR'));
        const from = new Date(now.getTime() - 12 * 30 * DAY_MS).toISOString().slice(0, 10);
        return {
          answer:
            rows.length === 0
              ? 'Não há compras com custo nos últimos 12 meses para comparar fornecedores.'
              : `O fornecedor de menor custo médio por dose nos últimos 12 meses, vacina a vacina, está na lista (${plural(rows.length, 'vacina', 'vacinas')}).`,
          method:
            'Custo efetivo por dose (produto − desconto + frete + seguro + outras despesas + IPI + ICMS-ST, ÷ doses compradas, sem bonificação), média ponderada por fornecedor (a mesma conta do comparativo de fornecedores).',
          period: { from, to: today, label: 'Compras dos últimos 12 meses' },
          columns: [
            col('vaccine', 'Vacina', 'text'),
            col('supplier', 'Fornecedor de menor custo', 'text'),
            col('cost', 'Custo médio por dose', 'money', true),
            col('receipts', 'Notas', 'integer'),
            col('compared', 'Fornecedores comparados', 'integer'),
          ],
          rows,
          notes: [
            ...(unitId ? ['O comparativo considera todas as unidades em que você vê custos.'] : []),
            'Prazo de entrega, validade na chegada e condições também pesam na escolha (veja o comparativo).',
          ],
        };
      }
      case 'transfer_options': {
        const result = await this.db.run(async (tx) => {
          const plans = await loadPlans(tx, units, now);
          const entityOf = new Map(units.map((u) => [u.id, u.legalEntityId]));
          return transferPlan(plans, entityOf, (await intercompanyConfig(tx)).enabled);
        });
        const rows = result.items.map((i) => ({
          vaccine: i.vaccineName,
          from: nameOf.get(i.from.unitId) ?? '',
          to: nameOf.get(i.to.unitId) ?? '',
          doses: i.doses,
          lots: i.lots.map((l) => l.lotNumber).join(', '),
        }));
        const doses = rows.reduce((s, r) => s + r.doses, 0);
        return {
          answer:
            units.length < 2
              ? 'A sugestão de transferência compara pelo menos duas unidades; escolha "Todas as unidades".'
              : rows.length === 0
                ? 'Nenhuma transferência sugerida: nenhuma unidade tem sobra para a falta de outra.'
                : `${plural(rows.length, 'transferência sugerida', 'transferências sugeridas')}, com ${plural(doses, 'dose', 'doses')} ao todo. Quem confirma a transferência é uma pessoa.`,
          method:
            'Casa a falta de cada unidade (saída prevista para 30 dias + mínimo) com a sobra livre das outras, primeiro as doses que venceriam na origem; os lotes pelo FEFO (a mesma conta das sugestões de transferência).',
          period: {
            from: window90.from,
            to: ahead(30),
            label: `Saída média dos últimos 90 dias; previsão até ${brDate(ahead(30))}`,
          },
          columns: [
            col('vaccine', 'Vacina', 'text'),
            col('from', 'De', 'text'),
            col('to', 'Para', 'text'),
            col('doses', 'Doses', 'integer'),
            col('lots', 'Lotes', 'text'),
          ],
          rows,
          notes:
            result.skippedCrossEntity > 0
              ? [
                  `${plural(result.skippedCrossEntity, 'sugestão entre CNPJs ficou', 'sugestões entre CNPJs ficaram')} de fora (a rede não permite).`,
                ]
              : [],
        };
      }
      case 'best_turnover_unit': {
        const data = await this.center.center(auth, { unitId: undefined, periodDays: '90' });
        const rows = [...data.units].sort((a, b) => (b.turnover ?? -1) - (a.turnover ?? -1));
        const best = rows.find((r) => r.turnover !== null);
        const from = new Date(now.getTime() - 90 * DAY_MS).toISOString().slice(0, 10);
        return {
          answer:
            rows.length < 2
              ? 'O comparativo de giro precisa de pelo menos duas unidades em que você lê o estoque.'
              : best
                ? `${best.unitName} tem o melhor giro nos últimos 90 dias: ${best.turnover!.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}.`
                : 'Nenhuma unidade tem giro calculado (sem estoque médio no período).',
          method:
            'Giro = doses que saíram no período ÷ estoque físico médio do período (a mesma conta da central do estoque).',
          period: { from, to: today, label: 'Últimos 90 dias' },
          columns: [
            col('unit', 'Unidade', 'text'),
            col('turnover', 'Giro', 'text'),
            col('outflow', 'Saídas (doses)', 'integer'),
            col('physical', 'Físico hoje', 'integer'),
          ],
          rows: rows.map((r) => ({
            unit: r.unitName,
            turnover: r.turnover === null ? null : r.turnover.toLocaleString('pt-BR', { maximumFractionDigits: 1 }),
            outflow: r.outflowDoses,
            physical: r.physical,
          })),
          notes: unitId ? ['O comparativo considera todas as unidades em que você lê o estoque.'] : [],
        };
      }
      case 'cost_increase': {
        const limit = await this.threshold('acquisition_cost_increase');
        const list = await this.db.run((tx) => costIncreases(tx, ids, now, limit));
        const from = new Date(now.getTime() - 30 * DAY_MS).toISOString().slice(0, 10);
        return {
          answer:
            list.length === 0
              ? `Nenhuma compra dos últimos 30 dias custou mais de ${String(limit)}% acima da compra anterior.`
              : `${plural(list.length, 'compra custou', 'compras custaram')} mais de ${String(limit)}% acima da compra anterior da mesma vacina nos últimos 30 dias.`,
          method: `Custo por dose de cada item de nota (sem bonificação, não estornada) contra a compra anterior da mesma vacina na rede; o limite de ${String(limit)}% vem da regra do alerta.`,
          period: { from, to: today, label: 'Notas dos últimos 30 dias' },
          columns: [
            col('vaccine', 'Vacina', 'text'),
            col('unit', 'Unidade', 'text'),
            col('invoice', 'Nota', 'text'),
            col('receivedOn', 'Recebida em', 'date'),
            col('increase', 'Aumento', 'percent', true),
          ],
          rows: list.map((r) => ({
            vaccine: r.vaccineName,
            unit: nameOf.get(r.unitId) ?? '',
            invoice: r.invoiceNumber,
            receivedOn: r.receivedOn,
            increase: r.increasePct,
          })),
        };
      }
      case 'idle_over_60d':
      case 'no_movement': {
        const limit = question === 'idle_over_60d' ? 61 : await this.threshold('no_movement');
        const list = await this.db.run((tx) => noMovementRows(tx, ids, now, limit));
        const sorted = [...list].sort((a, b) => b.idleDays - a.idleDays);
        return {
          answer:
            sorted.length === 0
              ? `Nenhuma vacina com saldo está sem saída há ${String(limit)} dias ou mais.`
              : `${plural(sorted.length, 'vacina com saldo está', 'vacinas com saldo estão')} sem saída há ${String(limit)} dias ou mais.`,
          method:
            question === 'idle_over_60d'
              ? 'Por unidade, doses físicas em lote sem saída há mais de 60 dias completos. Conta desde a última saída ou, se nunca houve saída, desde a primeira movimentação.'
              : `Vacinas com saldo e sem nenhum movimento que tire do físico há pelo menos ${String(limit)} dias (o limite da regra do alerta).`,
          period: {
            from: new Date(now.getTime() - limit * DAY_MS).toISOString().slice(0, 10),
            to: today,
            label: `Sem saída nos últimos ${String(limit)} dias`,
          },
          columns: [
            col('vaccine', 'Vacina', 'text'),
            col('unit', 'Unidade', 'text'),
            col('onHand', 'Doses no físico', 'integer'),
            col('idleDays', 'Dias sem saída', 'integer'),
          ],
          rows: sorted.map((r) => ({
            vaccine: r.vaccineName,
            unit: nameOf.get(r.unitId) ?? '',
            onHand: r.onHand,
            idleDays: r.idleDays,
          })),
        };
      }
    }
  }

  /** Ruptura em 7 dias, excesso e doses de pacote sem cobertura: o planejamento da etapa 3. */
  private async planAnswer(
    question: 'rupture_7d' | 'excess_stock' | 'package_doses_needed',
    units: AccessibleUnit[],
    now: Date,
    today: string,
    window90: { from: string; to: string },
    ahead: (days: number) => string,
    planMethod: (days: number) => string,
    nameOf: ReadonlyMap<string, string>,
  ): Promise<Built> {
    const plans = await this.db.run((tx) => loadPlans(tx, units, now));
    const period = {
      from: window90.from,
      to: ahead(30),
      label: `Saída média dos últimos 90 dias; previsão até ${brDate(ahead(30))}`,
    };
    const base = (p: UnitVaccinePlan) => ({ vaccine: p.vaccineName, unit: nameOf.get(p.unitId) ?? '' });
    if (question === 'rupture_7d') {
      const list = plans
        .map((p) => ({ p, level: stockLevelOf(p) }))
        .filter((x) => x.level.outOfStock || (x.level.ruptureInDays !== null && x.level.ruptureInDays <= 7))
        .sort((a, b) => (a.level.ruptureInDays ?? -1) - (b.level.ruptureInDays ?? -1));
      return {
        answer:
          list.length === 0
            ? 'Pela saída média e pelas doses comprometidas, nenhuma vacina deve faltar nos próximos 7 dias (estimativa).'
            : `${plural(list.length, 'vacina pode', 'vacinas podem')} faltar nos próximos 7 dias (estimativa), contando as já zeradas.`,
        method: `${planMethod(30)} A falta é o dia em que as doses utilizáveis acabam nesse ritmo.`,
        period: { ...period, to: ahead(7), label: `Saída média dos últimos 90 dias; até ${brDate(ahead(7))}` },
        columns: [
          col('vaccine', 'Vacina', 'text'),
          col('unit', 'Unidade', 'text'),
          col('usable', 'Utilizáveis', 'integer'),
          col('daily', 'Saída média por dia', 'text'),
          col('ruptureOn', 'Pode faltar em', 'text'),
        ],
        rows: list.map(({ p, level }) => ({
          ...base(p),
          usable: p.usable,
          daily: p.dailyAverage.toLocaleString('pt-BR', { maximumFractionDigits: 2 }),
          ruptureOn: level.outOfStock ? 'Já zerado' : brDate(p.ruptureOn!),
        })),
      };
    }
    if (question === 'excess_stock') {
      const list = plans
        .map((p) => ({ p, level: stockLevelOf(p) }))
        .filter((x) => x.level.aboveMaximum || x.p.surplus > 0)
        .sort((a, b) => b.p.surplus - a.p.surplus);
      return {
        answer:
          list.length === 0
            ? 'Nenhuma vacina está acima do máximo ou com sobra para os próximos 30 dias.'
            : `${plural(list.length, 'vacina está', 'vacinas estão')} acima do máximo ou com sobra para os próximos 30 dias (estimativa).`,
        method: `${planMethod(30)} A sobra considera somente doses livres e preserva a demanda e o mínimo da origem, mesmo com risco de vencimento.`,
        period,
        columns: [
          col('vaccine', 'Vacina', 'text'),
          col('unit', 'Unidade', 'text'),
          col('usable', 'Utilizáveis', 'integer'),
          col('maximum', 'Máximo', 'integer'),
          col('surplus', 'Sobra (estimativa)', 'integer'),
        ],
        rows: list.map(({ p }) => ({ ...base(p), usable: p.usable, maximum: p.maximum, surplus: p.surplus })),
      };
    }
    const list = plans
      .map((p) => ({ p, gap: stockLevelOf(p).coverageGap }))
      .filter((x) => x.gap > 0)
      .sort((a, b) => b.gap - a.gap);
    const total = list.reduce((s, x) => s + x.gap, 0);
    return {
      answer:
        list.length === 0
          ? 'As doses dos pacotes já vendidos estão cobertas pelo estoque, pelas entregas ou pelos pedidos.'
          : `Faltam ${plural(total, 'dose', 'doses')} para atender os pacotes já vendidos, depois de contar o estoque utilizável, as entregas e os pedidos.`,
      method:
        'Doses pendentes de pacotes vendidos que o estoque utilizável, as transferências a caminho e os pedidos em aberto não cobrem (as agendadas entram primeiro).',
      period: { from: today, to: ahead(30), label: `Pacotes vendidos e agenda até ${brDate(ahead(30))}` },
      columns: [
        col('vaccine', 'Vacina', 'text'),
        col('unit', 'Unidade', 'text'),
        col('gap', 'Doses a adquirir', 'integer'),
        col('pending', 'Pendentes de pacote', 'integer'),
      ],
      rows: list.map(({ p, gap }) => ({ ...base(p), gap, pending: p.pending })),
    };
  }

  private async threshold(kind: StockAlertKind): Promise<number> {
    const rule = await this.db.run((tx: TenantTransactionClient) =>
      tx.stockAlertRule.findFirst({ where: { kind }, select: { threshold: true } }),
    );
    return stockAlertThresholdOf(kind, rule?.threshold)!;
  }
}
