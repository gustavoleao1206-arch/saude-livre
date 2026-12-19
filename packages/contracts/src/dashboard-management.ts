import { z } from 'zod';
import { MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { IsoDateTimeSchema, UuidSchema } from './common.js';

/**
 * Painel gerencial (0.29.0, C-24; `.ai/architecture/M06-revisao-financeiro.md`, seção 6; decisões 38 a 40).
 *
 * `GET /dashboard/management` e `GET /dashboard/management/breakdown`, com a permissão `dashboard.management.read`
 * (sensível): o Administrador e o Financeiro de rede (a rede e cada unidade) e o Gerente (as unidades do vínculo).
 * Nenhuma leitura traz pessoa: só somas, contagens e médias por unidade, dia, categoria, vacina ou forma de pagamento.
 *
 * Regime de competência (decisão 38, mudada pelo ADR-0055 em 0.74.0):
 * - **receita líquida:** as doses aplicadas e os serviços vendidos no período, com os estornos no dia deles, mais as
 *   receitas extras do caixa e as receitas lançadas no Financeiro;
 * - **custo das vacinas:** as doses aplicadas e as perdas do período, pelo custo gravado em cada saída (ADR-0053); a
 *   saída sem custo gravado entra a zero, e a dose estornada sai no dia do estorno;
 * - **total vendido:** o valor vigente das vendas confirmadas no período (indicador comercial, fora do resultado);
 * - **adiantamento de clientes:** no fim do período, o que foi pago e ainda não virou dose aplicada;
 * - **despesas:** as do caixa e os títulos a pagar do Financeiro (manuais, fixos e já pagos, no mês de competência,
 *   ADR-0056), mais as taxas de cartão; as notas de vacina não entram (viram custo quando a dose é aplicada).
 */

export const DASHBOARD_MAX_DAYS = 400;
export const DASHBOARD_GROUPS = ['day', 'week', 'month'] as const;
export const DashboardGroupSchema = z.enum(DASHBOARD_GROUPS);
export type DashboardGroup = z.infer<typeof DashboardGroupSchema>;

/** `previous`: o período anterior de mesma duração; `last_year`: as mesmas datas do ano anterior. */
export const DASHBOARD_COMPARISONS = ['previous', 'last_year'] as const;
export const DashboardComparisonSchema = z.enum(DASHBOARD_COMPARISONS);
export type DashboardComparison = z.infer<typeof DashboardComparisonSchema>;

export const DASHBOARD_INDICATORS = [
  'net_revenue',
  'vaccine_cost',
  'expenses',
  'result',
  'margin',
  'sales_total',
  'customer_advances',
  'sales_count',
  'average_ticket',
  'doses_sold',
  'doses_applied',
  'losses_cost',
] as const;
export const DashboardIndicatorSchema = z.enum(DASHBOARD_INDICATORS);
export type DashboardIndicator = z.infer<typeof DashboardIndicatorSchema>;

/** `money`: reais com 2 casas; `count`: inteiro; `percent`: porcentagem com 2 casas (pode ser negativa). */
export const DASHBOARD_VALUE_KINDS = ['money', 'count', 'percent'] as const;
export type DashboardValueKind = (typeof DASHBOARD_VALUE_KINDS)[number];
export const DASHBOARD_INDICATOR_KINDS: Record<DashboardIndicator, DashboardValueKind> = {
  net_revenue: 'money',
  vaccine_cost: 'money',
  expenses: 'money',
  result: 'money',
  margin: 'percent',
  sales_total: 'money',
  customer_advances: 'money',
  sales_count: 'count',
  average_ticket: 'money',
  doses_sold: 'count',
  doses_applied: 'count',
  losses_cost: 'money',
};
export const DASHBOARD_INDICATOR_LABELS: Record<DashboardIndicator, string> = {
  net_revenue: 'Receita líquida',
  vaccine_cost: 'Custo das vacinas aplicadas',
  expenses: 'Despesas',
  result: 'Resultado',
  margin: 'Margem',
  sales_total: 'Total vendido',
  customer_advances: 'Adiantamento de clientes',
  sales_count: 'Vendas confirmadas',
  average_ticket: 'Ticket médio',
  doses_sold: 'Doses vendidas',
  doses_applied: 'Doses aplicadas',
  losses_cost: 'Perdas a custo',
};

/** Números do painel como texto com ponto decimal ("1234.50", "-12.30", "17"). */
const NumberTextSchema = z.string().regex(/^-?\d+(\.\d{1,2})?$/);

const periodBounds = (from: string, to: string) =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

export const DashboardManagementQuerySchema = z
  .object({
    /** Sem unidade: todas em que a pessoa tem a permissão (a rede; para o Gerente, as unidades do vínculo). */
    unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
    from: IsoDateSchema,
    to: IsoDateSchema,
    groupBy: DashboardGroupSchema.default('month'),
    compare: DashboardComparisonSchema.default('previous'),
  })
  .superRefine((q, ctx) => {
    if (q.from > q.to) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'O fim deve ser igual ou posterior ao início' });
      return;
    }
    if (periodBounds(q.from, q.to) > DASHBOARD_MAX_DAYS) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: `O período vai até ${DASHBOARD_MAX_DAYS} dias` });
    }
  });
export type DashboardManagementQuery = z.input<typeof DashboardManagementQuerySchema>;
export type DashboardManagementQueryParsed = z.output<typeof DashboardManagementQuerySchema>;

const PeriodSchema = z.object({ from: IsoDateSchema, to: IsoDateSchema });

export const DashboardIndicatorValueSchema = z.object({
  key: DashboardIndicatorSchema,
  kind: z.enum(DASHBOARD_VALUE_KINDS),
  current: NumberTextSchema.nullable(),
  compared: NumberTextSchema.nullable(),
  /** Variação em porcentagem sobre o comparado; nula quando o comparado é zero ou nulo. */
  variation: NumberTextSchema.nullable(),
});
export type DashboardIndicatorValue = z.infer<typeof DashboardIndicatorValueSchema>;

/** As séries do gráfico, por período do agrupamento (o início de cada dia, semana ou mês). */
export const DASHBOARD_SERIES = [
  'net_revenue',
  'vaccine_cost',
  'expenses',
  'result',
  'doses_sold',
  'doses_applied',
] as const;
export const DashboardSeriesKeySchema = z.enum(DASHBOARD_SERIES);
export const DashboardSeriesSchema = z.object({
  key: DashboardSeriesKeySchema,
  points: z.array(z.object({ period: IsoDateSchema, value: NumberTextSchema })),
});

export const DASHBOARD_OVERDUE_BUCKETS = ['1_30', '31_60', '61_90', 'over_90'] as const;
export const DASHBOARD_OVERDUE_BUCKET_LABELS: Record<(typeof DASHBOARD_OVERDUE_BUCKETS)[number], string> = {
  '1_30': '1 a 30 dias',
  '31_60': '31 a 60 dias',
  '61_90': '61 a 90 dias',
  over_90: 'Mais de 90 dias',
};

export const DashboardManagementSchema = z
  .object({
    unitId: UuidSchema.nullable(),
    period: PeriodSchema,
    comparedPeriod: PeriodSchema,
    groupBy: DashboardGroupSchema,
    compare: DashboardComparisonSchema,
    indicators: z.array(DashboardIndicatorValueSchema),
    series: z.array(DashboardSeriesSchema),
    /** A receber vencido hoje (fora o período), por faixa de atraso, e o saldo das vendas a pessoas há mais de 30 dias. */
    receivables: z.object({
      overdue: z.array(z.object({ bucket: z.enum(DASHBOARD_OVERDUE_BUCKETS), amount: MoneyValueSchema })),
      personSalesOpenOver30Days: MoneyValueSchema,
    }),
    /** O estoque de hoje: vacinas abaixo do mínimo e lotes vencendo em 30 e 60 dias (em doses e a custo). */
    stock: z.object({
      belowMinimum: z.number().int().nonnegative(),
      expiring30: z.object({ doses: z.number().int().nonnegative(), cost: MoneyValueSchema }),
      expiring60: z.object({ doses: z.number().int().nonnegative(), cost: MoneyValueSchema }),
    }),
    generatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'DashboardManagement' });
export type DashboardManagement = z.infer<typeof DashboardManagementSchema>;

/** Detalhamento de um indicador por uma dimensão (as combinações aceitas em `DASHBOARD_BREAKDOWNS`). */
export const DASHBOARD_BREAKDOWN_DIMENSIONS = ['unit', 'vaccine', 'payment_method', 'category', 'day'] as const;
export const DashboardBreakdownDimensionSchema = z.enum(DASHBOARD_BREAKDOWN_DIMENSIONS);
export type DashboardBreakdownDimension = z.infer<typeof DashboardBreakdownDimensionSchema>;
export const DASHBOARD_BREAKDOWNS: Readonly<
  Partial<Record<DashboardIndicator, readonly DashboardBreakdownDimension[]>>
> = {
  net_revenue: ['unit', 'vaccine', 'day'],
  sales_total: ['unit', 'payment_method', 'day'],
  customer_advances: ['unit'],
  expenses: ['unit', 'category', 'day'],
  vaccine_cost: ['unit', 'vaccine', 'day'],
  doses_applied: ['unit', 'vaccine', 'day'],
  doses_sold: ['unit', 'vaccine', 'day'],
  losses_cost: ['unit', 'vaccine', 'day'],
};

export const DashboardBreakdownQuerySchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
    from: IsoDateSchema,
    to: IsoDateSchema,
    indicator: DashboardIndicatorSchema,
    dimension: DashboardBreakdownDimensionSchema,
  })
  .superRefine((q, ctx) => {
    if (q.from > q.to)
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'O fim deve ser igual ou posterior ao início' });
    else if (periodBounds(q.from, q.to) > DASHBOARD_MAX_DAYS)
      ctx.addIssue({ code: 'custom', path: ['to'], message: `O período vai até ${DASHBOARD_MAX_DAYS} dias` });
    if (!DASHBOARD_BREAKDOWNS[q.indicator]?.includes(q.dimension)) {
      ctx.addIssue({ code: 'custom', path: ['dimension'], message: 'Este indicador não se detalha por esta dimensão' });
    }
  });
export type DashboardBreakdownQuery = z.input<typeof DashboardBreakdownQuerySchema>;
export type DashboardBreakdownQueryParsed = z.output<typeof DashboardBreakdownQuerySchema>;

export const DashboardBreakdownSchema = z
  .object({
    indicator: DashboardIndicatorSchema,
    dimension: DashboardBreakdownDimensionSchema,
    kind: z.enum(DASHBOARD_VALUE_KINDS),
    /**
     * Do maior para o menor (no `day`, pela data). `key` é o id (unidade, vacina, categoria), o código da forma de
     * pagamento, a origem (a receita que não é de vacina) ou a data; `zeroCost` marca a vacina com dose a custo zero (saída sem custo gravado), no custo e nas perdas.
     */
    rows: z.array(
      z.object({ key: z.string(), label: z.string(), value: NumberTextSchema, zeroCost: z.boolean().optional() }),
    ),
    total: NumberTextSchema,
  })
  .meta({ id: 'DashboardBreakdown' });
export type DashboardBreakdown = z.infer<typeof DashboardBreakdownSchema>;
