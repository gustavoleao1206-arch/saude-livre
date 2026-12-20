import { Injectable } from '@nestjs/common';
import {
  DASHBOARD_INDICATOR_KINDS,
  DASHBOARD_OVERDUE_BUCKETS,
  type DashboardBreakdown,
  type DashboardBreakdownQueryParsed,
  type DashboardIndicator,
  type DashboardIndicatorValue,
  type DashboardManagement,
  type DashboardManagementQueryParsed,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { type Sql, sql } from '../../core/tenancy/sql.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitsWith } from '../purchases/purchase-rules.js';
import { saleBalances } from '../finance/customer-advances.service.js';
import { CURRENT_COST_SQL } from '../stock/stock-costs.js';

const CODE = 'dashboard.management.read';
type Num = { toString(): string } | number | bigint | null;
const n = (v: Num): number => (v === null ? 0 : Number(v.toString()));
const money = (v: number) => (Math.round(v * 100) / 100).toFixed(2);
const count = (v: number) => String(Math.round(v));
const pct = (v: number) => (Math.round(v * 100) / 100).toFixed(2);

/** Os fatos de cada indicador: uma linha por evento, com a data local da unidade, as dimensões e o valor. */
type Fact = 'revenue' | 'sales_total' | 'expenses' | 'applied_cost' | 'losses_cost' | 'doses_applied' | 'doses_sold';
const FACT_COLUMNS = sql`d, unit_id, vaccine_id, category_id, method, v, zero_cost`;
/** Junta as consultas de fatos (o `sql` do núcleo não tem `join`). */
const unionAll = (parts: Sql[]): Sql => parts.reduce((acc, part) => sql`${acc} UNION ALL ${part}`);

/** (ADR-0053) O custo gravado na saída `m`, e se falta custo nela (saída antiga, dose sem custo ou custo zero). */
const RECORDED_COST = sql`coalesce(m.total_cost, 0)`;
const WITHOUT_COST = sql`(coalesce(m.total_cost, 0) = 0 OR coalesce(m.uncosted_doses, 1) > 0)`;

/** (ADR-0056) O dia do título no resultado: o da competência, o mesmo do Contábil. */
const COMPETENCE = sql`accounting_title_date(t.competence_on, t.recurring_id IS NOT NULL, t.due_on, t.issued_on)`;

/**
 * (ADR-0058) O que o painel lê do Contábil antes da consulta dos fatos: as visões dele, dentro dela, impediriam o banco de
 * dividir a consulta entre processos (medido em `dashboard.perf.test.ts`).
 */
interface Books {
  /**
   * As categorias ligadas a uma conta do ativo, do passivo ou do patrimônio, como a compra de imobilizado e a guia dos
   * tributos retidos: ficam fora do resultado. É a conta de hoje; a DRE de um mês fechado guarda a da época.
   */
  readonly offResult: string[];
  /** A depreciação e as baixas de bens do período. */
  readonly assets: { readonly d: string; readonly unit: string; readonly method: string; readonly v: string }[];
}
async function readBooks(tx: TenantTransactionClient, units: string[], from: string, to: string): Promise<Books> {
  const categories = await tx.$queryRaw<{ id: string }[]>`
    SELECT split_part(r.rule, ':', 2) AS id FROM accounting_rules r
     WHERE r.rule LIKE 'category:%' AND r.section IN ('asset', 'liability', 'equity')`;
  const assets = await tx.$queryRaw<Books['assets']>`
    SELECT b.occurred_on::text AS d, b.unit_id::text AS unit,
           CASE b.rule WHEN 'asset_disposals' THEN 'asset_disposal' ELSE 'depreciation' END AS method, b.amount::text AS v
      FROM accounting_asset_facts b
     WHERE b.unit_id = ANY(${units}::uuid[]) AND b.rule IN ('depreciation', 'depreciation_service', 'asset_disposals')
       AND b.occurred_on BETWEEN ${from}::date AND ${to}::date`;
  return { offResult: categories.map((c) => c.id), assets };
}

/** A data local da unidade e o recorte grosso pelo índice (um dia de folga de cada lado). */
const localDay = (col: Sql) => sql`(${col} AT TIME ZONE u.timezone)::date`;
const inPeriod = (col: Sql, from: string, to: string) =>
  sql`${col} >= (${from}::date - 1) AND ${col} < (${to}::date + 2)
    AND ${localDay(col)} BETWEEN ${from}::date AND ${to}::date`;

function facts(fact: Fact, units: string[], from: string, to: string, books: Books): Sql {
  const U = sql`${units}::uuid[]`;
  const inResult = (category: Sql) => sql`coalesce(${category} <> ALL (${books.offResult}::uuid[]), true)`;
  switch (fact) {
    case 'sales_total':
      // O total vendido (indicador comercial): o valor vigente das vendas confirmadas no período.
      return sql`
        SELECT ${localDay(sql`s.confirmed_at`)} AS d, s.unit_id, NULL::uuid AS vaccine_id,
               NULL::uuid AS category_id, 'sale'::text AS method, s.total AS v, false AS zero_cost
          FROM sales s JOIN units u ON u.tenant_id = s.tenant_id AND u.id = s.unit_id
         WHERE s.unit_id = ANY(${U}) AND s.status <> 'cancelled' AND s.confirmed_at IS NOT NULL
           AND ${inPeriod(sql`s.confirmed_at`, from, to)}`;
    case 'revenue':
      // Competência (ADR-0055): o razão da receita (dose aplicada, estorno, ajuste e serviço, no dia de cada fato), as
      // receitas extras do caixa (fora as estornadas) e as lançadas no Financeiro (fora as canceladas).
      return sql`
        SELECT r.recognized_on AS d, r.unit_id, a.vaccine_id, NULL::uuid AS category_id,
               CASE WHEN r.application_id IS NULL THEN 'service' ELSE 'dose' END AS method, r.amount AS v,
               false AS zero_cost
          FROM sale_revenue_entries r
          LEFT JOIN vaccine_applications a ON a.tenant_id = r.tenant_id AND a.id = r.application_id
         WHERE r.unit_id = ANY(${U}) AND r.recognized_on BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT ${localDay(sql`i.recorded_at`)}, i.unit_id, NULL, i.category_id, 'cash_income', i.amount, false
          FROM cash_incomes i JOIN units u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
         WHERE i.unit_id = ANY(${U}) AND ${inPeriod(sql`i.recorded_at`, from, to)}
           AND NOT EXISTS (SELECT 1 FROM cash_reversal_requests q
                            WHERE q.tenant_id = i.tenant_id AND q.income_id = i.id AND q.status = 'approved')
           AND ${inResult(sql`i.category_id`)}
        UNION ALL
        SELECT ${COMPETENCE}, t.unit_id, NULL, t.category_id, 'finance_income', t.amount, false
          FROM finance_titles t
         WHERE t.unit_id = ANY(${U}) AND t.direction = 'receivable' AND t.origin = 'manual' AND t.status <> 'cancelled'
           AND ${inResult(sql`t.category_id`)} AND ${COMPETENCE} BETWEEN ${from}::date AND ${to}::date`;
    case 'expenses':
      // As despesas do caixa (fora as estornadas), os títulos a pagar do Financeiro (manuais, fixos e já pagos; fora os
      // cancelados; as notas de mercadoria não entram), os serviços das notas recebidas, a CBS e o IBS da apuração e as taxas
      // de cartão. A guia dos tributos retidos fica de fora, porque a conta do fornecedor já entrou pelo bruto (ADR-0057 §5).
      // A compra de um bem também: ela entra aos poucos, pela depreciação, e o que sobrar na baixa entra nesse dia (ADR-0058).
      return sql`
        SELECT ${localDay(sql`x.recorded_at`)} AS d, x.unit_id, NULL::uuid AS vaccine_id,
               x.category_id, 'cash_expense'::text AS method, x.amount AS v, false AS zero_cost
          FROM cash_expenses x JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id
         WHERE x.unit_id = ANY(${U}) AND ${inPeriod(sql`x.recorded_at`, from, to)}
           AND NOT EXISTS (SELECT 1 FROM cash_reversal_requests q
                            WHERE q.tenant_id = x.tenant_id AND q.expense_id = x.id AND q.status = 'approved')
           AND ${inResult(sql`x.category_id`)}
        UNION ALL
        SELECT ${COMPETENCE}, t.unit_id, NULL, t.category_id, 'finance_expense', t.amount, false
          FROM finance_titles t
         WHERE t.unit_id = ANY(${U}) AND t.direction = 'payable' AND t.status <> 'cancelled'
           AND (t.origin IN ('manual', 'tax_assessment')
             OR (t.origin = 'received_note' AND t.distribution_document_id IS NOT NULL AND t.status <> 'to_review'))
           AND ${inResult(sql`t.category_id`)}
           AND ${COMPETENCE} BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT t.issued_on, t.unit_id, NULL, NULL, 'card_fee', t.fee_amount, false
          FROM finance_titles t
         WHERE t.unit_id = ANY(${U}) AND t.origin = 'card' AND t.status <> 'cancelled' AND t.fee_amount > 0
           AND t.issued_on BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT b.d, b.unit_id, NULL, NULL, b.method, b.v, false
          FROM unnest(${books.assets.map((a) => a.d)}::date[], ${books.assets.map((a) => a.unit)}::uuid[],
                      ${books.assets.map((a) => a.method)}::text[], ${books.assets.map((a) => a.v)}::numeric[])
               AS b(d, unit_id, method, v)
         WHERE b.d BETWEEN ${from}::date AND ${to}::date`;
    case 'applied_cost':
      // O custo da dose no dia da aplicação; estornada, ele sai no dia do estorno, como a receita (ADR-0055).
      return sql`
        SELECT ${localDay(sql`a.applied_at`)} AS d, a.unit_id, a.vaccine_id, NULL::uuid AS category_id,
               NULL::text AS method, ${RECORDED_COST} AS v, ${WITHOUT_COST} AS zero_cost
          FROM vaccine_applications a JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
          JOIN stock_movements m ON m.tenant_id = a.tenant_id AND m.id = a.stock_movement_id
         WHERE a.unit_id = ANY(${U}) AND ${inPeriod(sql`a.applied_at`, from, to)}
        UNION ALL
        SELECT ${localDay(sql`a.reversed_at`)}, a.unit_id, a.vaccine_id, NULL, NULL, -${RECORDED_COST}, false
          FROM vaccine_applications a JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
          JOIN stock_movements m ON m.tenant_id = a.tenant_id AND m.id = a.stock_movement_id
         WHERE a.unit_id = ANY(${U}) AND ${inPeriod(sql`a.reversed_at`, from, to)}`;
    case 'doses_applied':
      // As aplicações que valem: a estornada não conta em dia nenhum.
      return sql`
        SELECT ${localDay(sql`a.applied_at`)} AS d, a.unit_id, a.vaccine_id, NULL::uuid AS category_id,
               NULL::text AS method, 1::numeric AS v, ${WITHOUT_COST} AS zero_cost
          FROM vaccine_applications a JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
          JOIN stock_movements m ON m.tenant_id = a.tenant_id AND m.id = a.stock_movement_id
         WHERE a.unit_id = ANY(${U}) AND a.reversed_at IS NULL AND ${inPeriod(sql`a.applied_at`, from, to)}`;
    case 'losses_cost':
      // As perdas lançadas no razão do estoque (aprovadas), pelo custo gravado nelas.
      return sql`
        SELECT ${localDay(sql`m.recorded_at`)} AS d, m.unit_id, p.vaccine_id, NULL::uuid AS category_id,
               NULL::text AS method, ${RECORDED_COST} AS v, ${WITHOUT_COST} AS zero_cost
          FROM stock_movements m JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
          JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
          JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
         WHERE m.unit_id = ANY(${U}) AND m.kind = 'loss' AND ${inPeriod(sql`m.recorded_at`, from, to)}`;
    case 'doses_sold':
      return sql`
        SELECT ${localDay(sql`e.created_at`)} AS d, e.sold_unit_id AS unit_id, e.vaccine_id,
               NULL::uuid AS category_id, NULL::text AS method, 1::numeric AS v, false AS zero_cost
          FROM dose_entitlements e JOIN units u ON u.tenant_id = e.tenant_id AND u.id = e.sold_unit_id
         WHERE e.sold_unit_id = ANY(${U}) AND e.cancelled_at IS NULL AND ${inPeriod(sql`e.created_at`, from, to)}`;
  }
}

const ALL_FACTS: Fact[] = [
  'revenue',
  'sales_total',
  'applied_cost',
  'losses_cost',
  'expenses',
  'doses_sold',
  'doses_applied',
];

/** O indicador do contrato → os fatos que o compõem (o custo das vacinas soma as aplicações e as perdas). */
const FACTS_OF: Partial<Record<DashboardIndicator, Fact[]>> = {
  net_revenue: ['revenue'],
  sales_total: ['sales_total'],
  expenses: ['expenses'],
  vaccine_cost: ['applied_cost', 'losses_cost'],
  losses_cost: ['losses_cost'],
  doses_applied: ['doses_applied'],
  doses_sold: ['doses_sold'],
};

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (iso: string, days: number) => isoDay(new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000));
const minusYear = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return `${String(y - 1)}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};

interface Totals {
  revenue: number;
  salesTotal: number;
  advances: number;
  appliedCost: number;
  lossesCost: number;
  expenses: number;
  dosesApplied: number;
  dosesSold: number;
  sales: number;
  personSales: number;
  personRevenue: number;
}

@Injectable()
export class DashboardManagementService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  /**
   * As unidades da leitura: a pedida (com a permissão nela) ou, sem unidade, todas em que a pessoa tem a permissão (a rede,
   * para quem a tem de rede; para o Gerente, o consolidado das unidades do vínculo), como no fluxo de caixa.
   */
  private units(auth: RequestAuth, unitId: string | undefined): string[] {
    const allowed = unitsWith(auth.grants, auth.units, CODE);
    if (unitId) {
      if (!allowed.includes(unitId)) {
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você vê o painel gerencial' }],
        });
      }
      return [unitId];
    }
    return allowed;
  }

  /** Os fatos marcados pelo tipo, numa consulta só (uma ida ao banco para o período). */
  private tagged(units: string[], from: string, to: string, books: Books): Sql {
    return unionAll(
      ALL_FACTS.map((f) => sql`SELECT ${f}::text AS fact, x.d, x.v FROM (${facts(f, units, from, to, books)}) x`),
    );
  }

  private async salesOf(tx: TenantTransactionClient, units: string[], from: string, to: string) {
    const [sales] = await tx.$queryRaw<{ sales: Num; person_sales: Num; person_revenue: Num }[]>`
      SELECT count(*) AS sales, count(*) FILTER (WHERE s.customer_kind = 'person') AS person_sales,
             sum(s.total) FILTER (WHERE s.customer_kind = 'person') AS person_revenue
        FROM sales s JOIN units u ON u.tenant_id = s.tenant_id AND u.id = s.unit_id
       WHERE s.unit_id = ANY(${units}::uuid[]) AND s.status <> 'cancelled' AND s.confirmed_at IS NOT NULL
         AND ${inPeriod(sql`s.confirmed_at`, from, to)}`;
    return {
      sales: n(sales?.sales ?? null),
      personSales: n(sales?.person_sales ?? null),
      personRevenue: n(sales?.person_revenue ?? null),
    };
  }

  /** O adiantamento de clientes no fim do período e no do comparado (ADR-0055), numa leitura só dos fatos. */
  private async advancesOf(tx: TenantTransactionClient, units: string[], until: string, compared: string) {
    const last = until > compared ? until : compared;
    const [row] = await tx.$queryRaw<{ current: Num; compared: Num }[]>`
      SELECT sum(greatest(b.current, 0)) AS current, sum(greatest(b.compared, 0)) AS compared
        FROM (SELECT sum(v.received - v.returned - v.recognized) FILTER (WHERE v.occurred_on <= ${until}::date) AS current,
                     sum(v.received - v.returned - v.recognized) FILTER (WHERE v.occurred_on <= ${compared}::date)
                       AS compared
                FROM sale_customer_events v
               WHERE v.unit_id = ANY(${units}::uuid[]) AND v.occurred_on <= ${last}::date
               GROUP BY v.sale_id) b`;
    return { current: n(row?.current ?? null), compared: n(row?.compared ?? null) };
  }

  private static totalsOf(
    sum: (f: Fact) => number,
    sales: Pick<Totals, 'sales' | 'personSales' | 'personRevenue'>,
    advances: number,
  ): Totals {
    return {
      revenue: sum('revenue'),
      salesTotal: sum('sales_total'),
      advances,
      appliedCost: sum('applied_cost'),
      lossesCost: sum('losses_cost'),
      expenses: sum('expenses'),
      dosesApplied: sum('doses_applied'),
      dosesSold: sum('doses_sold'),
      ...sales,
    };
  }

  private async totals(
    tx: TenantTransactionClient,
    units: string[],
    from: string,
    to: string,
    advances: number,
    books: Books,
  ): Promise<Totals> {
    const rows = await tx.$queryRaw<{ fact: Fact; v: Num }[]>`
      SELECT f.fact, sum(f.v) AS v FROM (${this.tagged(units, from, to, books)}) f GROUP BY f.fact`;
    const of = new Map(rows.map((r) => [r.fact, n(r.v)]));
    return DashboardManagementService.totalsOf(
      (f) => of.get(f) ?? 0,
      await this.salesOf(tx, units, from, to),
      advances,
    );
  }

  private indicators(cur: Totals, cmp: Totals): DashboardIndicatorValue[] {
    const derived = (t: Totals): Record<DashboardIndicator, number | null> => {
      const cost = t.appliedCost + t.lossesCost;
      const result = t.revenue - cost - t.expenses;
      return {
        net_revenue: t.revenue,
        vaccine_cost: cost,
        expenses: t.expenses,
        result,
        margin: t.revenue === 0 ? null : (result / t.revenue) * 100,
        sales_total: t.salesTotal,
        customer_advances: t.advances,
        sales_count: t.sales,
        average_ticket: t.personSales === 0 ? null : t.personRevenue / t.personSales,
        doses_sold: t.dosesSold,
        doses_applied: t.dosesApplied,
        losses_cost: t.lossesCost,
      };
    };
    const a = derived(cur);
    const b = derived(cmp);
    return (Object.keys(DASHBOARD_INDICATOR_KINDS) as DashboardIndicator[]).map((key) => {
      const kind = DASHBOARD_INDICATOR_KINDS[key];
      const fmt = (v: number | null) =>
        v === null ? null : kind === 'count' ? count(v) : kind === 'money' ? money(v) : pct(v);
      const x = a[key];
      const y = b[key];
      return {
        key,
        kind,
        current: fmt(x),
        compared: fmt(y),
        variation: x === null || y === null || y === 0 ? null : pct(((x - y) / Math.abs(y)) * 100),
      };
    });
  }

  async management(auth: RequestAuth, q: DashboardManagementQueryParsed): Promise<DashboardManagement> {
    const units = this.units(auth, q.unitId);
    const days = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000;
    const compared =
      q.compare === 'previous'
        ? { from: addDays(q.from, -days - 1), to: addDays(q.from, -1) }
        : { from: minusYear(q.from), to: minusYear(q.to) };
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const books = await readBooks(
        tx,
        units,
        compared.from < q.from ? compared.from : q.from,
        compared.to > q.to ? compared.to : q.to,
      );
      const advances = await this.advancesOf(tx, units, q.to, compared.to);
      const cmp = await this.totals(tx, units, compared.from, compared.to, advances.compared, books);
      // As séries do período atual, por dia, semana ou mês, numa consulta só; os totais do período saem delas.
      const rows = await tx.$queryRaw<{ fact: Fact; p: Date; v: Num }[]>`
        SELECT f.fact, date_trunc(${q.groupBy}::text, f.d::timestamp)::date AS p, sum(f.v) AS v
          FROM (${this.tagged(units, q.from, q.to, books)}) f
         GROUP BY 1, 2 ORDER BY 2`;
      const seriesOf = (fs: Fact[]) => {
        const m = new Map<string, number>();
        for (const r of rows.filter((x) => fs.includes(x.fact))) {
          m.set(isoDay(r.p), (m.get(isoDay(r.p)) ?? 0) + n(r.v));
        }
        return m;
      };
      const [rev, cost, exp, sold, applied] = [
        seriesOf(['revenue']),
        seriesOf(['applied_cost', 'losses_cost']),
        seriesOf(['expenses']),
        seriesOf(['doses_sold']),
        seriesOf(['doses_applied']),
      ];
      const cur = DashboardManagementService.totalsOf(
        (f) => rows.filter((r) => r.fact === f).reduce((acc, r) => acc + n(r.v), 0),
        await this.salesOf(tx, units, q.from, q.to),
        advances.current,
      );
      const periods = [
        ...new Set([...rev.keys(), ...cost.keys(), ...exp.keys(), ...sold.keys(), ...applied.keys()]),
      ].sort();
      const points = (m: Map<string, number>, fmt: (v: number) => string) =>
        periods.map((period) => ({ period, value: fmt(m.get(period) ?? 0) }));
      const result = new Map(
        periods.map((p) => [p, (rev.get(p) ?? 0) - (cost.get(p) ?? 0) - (exp.get(p) ?? 0)] as const),
      );

      const overdue = await tx.$queryRaw<{ bucket: string; amount: Num }[]>`
        SELECT CASE WHEN current_date - t.due_on <= 30 THEN '1_30' WHEN current_date - t.due_on <= 60 THEN '31_60'
                    WHEN current_date - t.due_on <= 90 THEN '61_90' ELSE 'over_90' END AS bucket,
               sum(coalesce(t.net_amount, t.amount) - t.settled_amount - t.written_off_amount) AS amount
          FROM finance_titles t
         WHERE t.unit_id = ANY(${units}::uuid[]) AND t.direction = 'receivable'
           AND t.status IN ('to_review', 'open', 'approved', 'partially_settled') AND t.due_on < current_date
         GROUP BY 1`;
      const overdueOf = new Map(overdue.map((r) => [r.bucket, n(r.amount)]));
      const [people] = await tx.$queryRaw<{ total: Num }[]>`
        SELECT sum(greatest(s.total - (s.paid_total - s.refunded_total - s.refund_pending_total), 0)) AS total
          FROM sales s
         WHERE s.unit_id = ANY(${units}::uuid[]) AND s.customer_kind = 'person' AND s.status = 'confirmed'
           AND s.confirmed_at < ${now}::timestamptz - interval '30 days'`;
      // O estoque de hoje: vacinas abaixo do mínimo e os lotes vencendo. ADR-0045 (erro 5): "abaixo do mínimo" é a
      // regra dos alertas e do resumo do estoque (o disponível de lotes não vencidos, sem o reservado nem o bloqueado,
      // abaixo do mínimo); o "hoje" é o dia da unidade, não o do banco.
      const [stock] = await tx.$queryRaw<{ below: Num; d30: Num; c30: Num; d60: Num; c60: Num }[]>`
        WITH avail AS (
          SELECT b.unit_id, p.vaccine_id, b.lot_id, l.expires_on, (b.on_hand - b.blocked) AS doses,
                 greatest(b.on_hand - b.reserved - b.blocked, 0) AS available,
                 least(b.on_hand - b.blocked, c.costed) * coalesce(c.per_dose, 0) AS cost,
                 (${now}::timestamptz AT TIME ZONE u.timezone)::date AS today
            FROM stock_balances b
            JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
            JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
            JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
            LEFT JOIN (${CURRENT_COST_SQL}) c ON c.unit_id = b.unit_id AND c.lot_id = b.lot_id
           WHERE b.unit_id = ANY(${units}::uuid[]) AND b.on_hand > 0)
        SELECT
          (SELECT count(*) FROM stock_minimums m
            WHERE m.unit_id = ANY(${units}::uuid[])
              AND coalesce((SELECT sum(a.available) FROM avail a
                             WHERE a.unit_id = m.unit_id AND a.vaccine_id = m.vaccine_id AND a.expires_on >= a.today),
                           0) < m.min_doses) AS below,
          (SELECT sum(a.doses) FROM avail a WHERE a.expires_on BETWEEN a.today AND a.today + 30) AS d30,
          (SELECT sum(a.cost) FROM avail a WHERE a.expires_on BETWEEN a.today AND a.today + 30) AS c30,
          (SELECT sum(a.doses) FROM avail a WHERE a.expires_on BETWEEN a.today AND a.today + 60) AS d60,
          (SELECT sum(a.cost) FROM avail a WHERE a.expires_on BETWEEN a.today AND a.today + 60) AS c60`;

      return {
        unitId: q.unitId ?? null,
        period: { from: q.from, to: q.to },
        comparedPeriod: compared,
        groupBy: q.groupBy,
        compare: q.compare,
        indicators: this.indicators(cur, cmp),
        series: [
          { key: 'net_revenue', points: points(rev, money) },
          { key: 'vaccine_cost', points: points(cost, money) },
          { key: 'expenses', points: points(exp, money) },
          { key: 'result', points: points(result, money) },
          { key: 'doses_sold', points: points(sold, count) },
          { key: 'doses_applied', points: points(applied, count) },
        ],
        receivables: {
          overdue: DASHBOARD_OVERDUE_BUCKETS.map((bucket) => ({ bucket, amount: money(overdueOf.get(bucket) ?? 0) })),
          personSalesOpenOver30Days: money(n(people?.total ?? null)),
        },
        stock: {
          belowMinimum: n(stock?.below ?? null),
          expiring30: { doses: n(stock?.d30 ?? null), cost: money(n(stock?.c30 ?? null)) },
          expiring60: { doses: n(stock?.d60 ?? null), cost: money(n(stock?.c60 ?? null)) },
        },
        generatedAt: now.toISOString(),
      };
    });
  }

  async breakdown(auth: RequestAuth, q: DashboardBreakdownQueryParsed): Promise<DashboardBreakdown> {
    const units = this.units(auth, q.unitId);
    const fs = FACTS_OF[q.indicator] ?? [];
    const kind = DASHBOARD_INDICATOR_KINDS[q.indicator];
    const fmt = kind === 'count' ? count : money;
    return this.db.run(async (tx) => {
      const books = await readBooks(tx, units, q.from, q.to);
      const all =
        q.indicator === 'customer_advances'
          ? sql`SELECT ${q.to}::date AS d, b.unit_id, NULL::uuid AS vaccine_id, NULL::uuid AS category_id,
                       NULL::text AS method, b.net AS v, false AS zero_cost
                  FROM (${saleBalances(units, q.to)}) b WHERE b.net > 0`
          : unionAll(fs.map((fact) => sql`SELECT ${FACT_COLUMNS} FROM (${facts(fact, units, q.from, q.to, books)}) x`));
      const dim =
        q.dimension === 'unit'
          ? sql`f.unit_id::text`
          : q.dimension === 'vaccine'
            ? // A receita que não é de vacina aparece pela origem (serviço, caixa ou Financeiro).
              sql`coalesce(f.vaccine_id::text, f.method)`
            : q.dimension === 'category'
              ? sql`coalesce(f.category_id::text, f.method)`
              : q.dimension === 'day'
                ? sql`f.d::text`
                : sql`f.method`;
      let rows = await tx.$queryRaw<{ k: string | null; v: Num; zero: boolean }[]>`
        SELECT ${dim} AS k, sum(f.v) AS v, bool_or(f.zero_cost) AS zero FROM (${all}) f GROUP BY 1`;

      // Forma de pagamento: as vendas se abrem nos pagamentos recebidos delas; o que falta é "em aberto ou faturado".
      if (q.dimension === 'payment_method') {
        const sales = rows.find((r) => r.k === 'sale');
        const paid = await tx.$queryRaw<{ k: string; v: Num }[]>`
          SELECT p.method AS k, sum(p.amount) AS v
            FROM sale_payments p
            JOIN sales s ON s.tenant_id = p.tenant_id AND s.id = p.sale_id
            JOIN units u ON u.tenant_id = s.tenant_id AND u.id = s.unit_id
           WHERE s.unit_id = ANY(${units}::uuid[]) AND s.status <> 'cancelled' AND s.confirmed_at IS NOT NULL
             AND ${inPeriod(sql`s.confirmed_at`, q.from, q.to)} AND p.corrected_at IS NULL
           GROUP BY 1`;
        const paidTotal = paid.reduce((acc, r) => acc + n(r.v), 0);
        rows = [
          ...rows.filter((r) => r.k !== 'sale'),
          ...paid.map((r) => ({ k: r.k, v: r.v, zero: false })),
          ...(sales && n(sales.v) - paidTotal > 0.004 ? [{ k: 'open', v: n(sales.v) - paidTotal, zero: false }] : []),
        ];
      }

      const ids = rows.map((r) => r.k).filter((k): k is string => !!k && /^[0-9a-f-]{36}$/.test(k));
      const names = new Map<string, string>();
      if (ids.length && q.dimension === 'unit') {
        for (const u of await tx.unit.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }))
          names.set(u.id, u.name);
      } else if (ids.length && q.dimension === 'vaccine') {
        for (const v of await tx.vaccine.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }))
          names.set(v.id, v.name);
      } else if (ids.length && q.dimension === 'category') {
        const cats = await tx.financeCategory.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true, parentId: true },
        });
        const parents = await tx.financeCategory.findMany({
          where: { id: { in: cats.flatMap((c) => (c.parentId ? [c.parentId] : [])) } },
          select: { id: true, name: true },
        });
        const parentName = new Map(parents.map((p) => [p.id, p.name]));
        for (const c of cats) names.set(c.id, c.parentId ? `${parentName.get(c.parentId) ?? ''} › ${c.name}` : c.name);
      }
      const FIXED: Record<string, string> = {
        service: 'Serviços',
        cash_income: 'Receitas extras do caixa',
        finance_income: 'Receitas lançadas no Financeiro',
        cash_expense: 'Despesas do caixa sem categoria',
        finance_expense: 'Títulos a pagar sem categoria',
        card_fee: 'Taxas de cartão',
        depreciation: 'Depreciação do imobilizado',
        asset_disposal: 'Baixa de imobilizado',
        open: 'Em aberto ou faturado',
      };
      const label = (k: string | null) => {
        if (k === null) return 'Sem classificação';
        if (q.dimension === 'day') return k.split('-').reverse().join('/');
        if (q.dimension === 'payment_method' && k in PAYMENT_METHOD_LABELS)
          return PAYMENT_METHOD_LABELS[k as PaymentMethod];
        return names.get(k) ?? FIXED[k] ?? k;
      };
      const out = rows
        .map((r) => ({ key: r.k ?? 'none', label: label(r.k), value: n(r.v), zero: r.zero }))
        .sort((a, b) => (q.dimension === 'day' ? a.key.localeCompare(b.key) : b.value - a.value));
      return {
        indicator: q.indicator,
        dimension: q.dimension,
        kind,
        rows: out.map((r) => ({
          key: r.key,
          label: r.label,
          value: fmt(r.value),
          ...(q.indicator === 'vaccine_cost' || q.indicator === 'losses_cost' ? { zeroCost: r.zero } : {}),
        })),
        total: fmt(out.reduce((acc, r) => acc + r.value, 0)),
      };
    });
  }
}
