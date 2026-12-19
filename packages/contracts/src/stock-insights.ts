import { z } from 'zod';
import { IsoDateTimeSchema, UuidSchema } from './common.js';
import { MoneyValueSchema, UnitPriceValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { StockScheduledReportCellSchema, StockScheduledReportColumnSchema } from './stock-management.js';
import { STOCK_PLANNING_RULES } from './stock-intelligence.js';

/*
 * Central do estoque, etapa 5 (ADR-0045; contratos 0.55.0): gráficos gerenciais (seção 44) e o assistente sem IA
 * (seção 45; a pergunta livre com IA é a decisão 4 do proprietário, ainda aberta).
 * - Só leitura e só com o que o sistema já tem (razão, recebimentos, vendas, planejamento da etapa 3).
 * - Nada sai do servidor e nada vai a um provedor.
 * - Custo e margem só com `stock.costs.read`; as unidades só as que a pessoa lê.
 * - Previsão é estimativa: vem com o período e o método, e nunca como número certo.
 */

// ---------------------------------------------------------------- gráficos (seção 44)

export const STOCK_INSIGHT_MONTHS = ['6', '12', '24'] as const;
export const STOCK_INSIGHT_DEFAULT_MONTHS = '12';
/** Horizonte da previsão de demanda e de compras nos gráficos (dias). */
export const STOCK_INSIGHT_FORECAST_DAYS = 30;

/** `GET /stock/insights` (`stock.read`). */
export const StockInsightsQuerySchema = z.object({
  /** Vazio = todas as unidades em que a pessoa lê o estoque. */
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  months: z.enum(STOCK_INSIGHT_MONTHS, { error: 'Use 6, 12 ou 24 meses' }).default(STOCK_INSIGHT_DEFAULT_MONTHS),
  /** Uma vacina só (entradas e saídas, valor, custo, aquisição, vendas e previsão). */
  vaccineId: z.uuid({ error: 'Selecione a vacina' }).optional(),
});
export type StockInsightsQuery = z.input<typeof StockInsightsQuerySchema>;
export type StockInsightsQueryParsed = z.output<typeof StockInsightsQuerySchema>;

const Doses = z.number().int();
const Month = z.string().regex(/^\d{4}-\d{2}$/);

export const StockInsightFlowSchema = z.object({
  month: Month,
  /** Soma dos movimentos que aumentaram o físico no mês (doses). */
  entries: Doses,
  /** Soma dos movimentos que diminuíram o físico no mês (doses, positivo). */
  outflows: Doses,
  /** Saldo do físico por tipo de movimento (só os que mexeram no mês; estorno com o próprio sinal). */
  byKind: z.record(z.string(), Doses),
});
export type StockInsightFlow = z.infer<typeof StockInsightFlowSchema>;

export const StockInsightStockPointSchema = z.object({
  month: Month,
  /** Físico no último dia do mês (no mês corrente, hoje). */
  doses: Doses,
  /** Doses com custo × custo médio do CNPJ (ADR-0053, a regra única da central). Nulo sem `stock.costs.read`. */
  value: MoneyValueSchema.nullable(),
  /** Valor ÷ doses com custo. Nulo sem custos ou sem doses com custo. */
  averageCost: UnitPriceValueSchema.nullable(),
  /** Doses sem custo conhecido (fora do valor e do custo médio). */
  dosesWithoutCost: Doses,
});
export type StockInsightStockPoint = z.infer<typeof StockInsightStockPointSchema>;

export const StockInsightAcquisitionSchema = z.object({
  month: Month,
  /** Notas não estornadas recebidas no mês e doses compradas (sem bonificação). */
  receipts: z.number().int(),
  doses: Doses,
  /** Custo de aquisição ÷ doses compradas. Nulo sem `stock.costs.read` ou sem compra no mês. */
  averageCostPerDose: UnitPriceValueSchema.nullable(),
});
export type StockInsightAcquisition = z.infer<typeof StockInsightAcquisitionSchema>;

export const StockInsightSalesSchema = z.object({
  month: Month,
  /** Doses vendidas nas vendas confirmadas do mês (avulsas e de pacote; sem as canceladas). */
  doses: Doses,
  singleDoses: Doses,
  packageDoses: Doses,
});
export type StockInsightSales = z.infer<typeof StockInsightSalesSchema>;

export const STOCK_INSIGHT_HISTORY = ['none', 'short', 'ok'] as const;
export const STOCK_INSIGHT_HISTORY_LABELS: Record<(typeof STOCK_INSIGHT_HISTORY)[number], string> = {
  none: 'Sem saída nos últimos 90 dias',
  short: 'Histórico curto (menos de 90 dias)',
  ok: '90 dias de histórico',
};

export const StockInsightForecastRowSchema = z.object({
  vaccineId: UuidSchema,
  vaccineName: z.string(),
  /** Saída média por dia (aplicações menos estornos), somada nas unidades. */
  dailyAverage: z.number(),
  /** Doses já comprometidas: agendadas e pendentes de pacote dentro do horizonte. */
  committed: Doses,
  /** Estimativa de saída no horizonte (`demandOf`: a média × dias, ou o comprometido se for maior). */
  demand: Doses,
  /** Doses que dá para usar antes de vencer (o FEFO pela saída média). */
  usable: Doses,
  /** Estimativa de compra: a conta da sugestão de compra, menos o que outra unidade pode mandar. */
  purchaseNeed: Doses,
  history: z.enum(STOCK_INSIGHT_HISTORY),
});
export type StockInsightForecastRow = z.infer<typeof StockInsightForecastRowSchema>;

export const StockInsightsSchema = z
  .object({
    units: z.array(z.object({ id: UuidSchema, name: z.string() })),
    consolidated: z.boolean(),
    months: z.number().int(),
    /** Do primeiro dia do primeiro mês até hoje (no fuso da primeira unidade). */
    from: IsoDateSchema,
    to: IsoDateSchema,
    monthKeys: z.array(Month),
    vaccine: z.object({ id: UuidSchema, name: z.string() }).nullable(),
    /** Valores de custo visíveis: `stock.costs.read` em todas as unidades da consulta. */
    financial: z.boolean(),
    flows: z.array(StockInsightFlowSchema),
    stock: z.array(StockInsightStockPointSchema),
    acquisition: z.array(StockInsightAcquisitionSchema),
    /** Vendas só das unidades em que a pessoa vê vendas (`sales.read`); sem nenhuma, `available` é falso. */
    sales: z.object({ available: z.boolean(), rows: z.array(StockInsightSalesSchema) }),
    forecast: z.object({
      horizonDays: z.number().int(),
      /** Texto pronto do método e da janela usados (a previsão é estimativa, não número certo). */
      method: z.string(),
      rows: z.array(StockInsightForecastRowSchema),
    }),
    notes: z.array(z.string()),
  })
  .meta({ id: 'StockInsights' });
export type StockInsights = z.infer<typeof StockInsightsSchema>;

export const STOCK_INSIGHT_FORECAST_METHOD =
  `Estimativa, não número certo. Saída média por dia: as aplicações menos os estornos dos últimos ` +
  `${String(STOCK_PLANNING_RULES.historyWindowDays)} dias, divididas pelos dias de histórico (até ` +
  `${String(STOCK_PLANNING_RULES.historyWindowDays)}). Saída prevista: a média × ${String(STOCK_INSIGHT_FORECAST_DAYS)} dias, ` +
  `ou as doses já agendadas e pendentes de pacote, se forem mais. Compra estimada: a saída prevista mais o mínimo, ` +
  `menos as doses utilizáveis antes de vencer, o que já foi pedido e o que está chegando, e menos o que outra unidade ` +
  `pode mandar (a mesma conta da sugestão de compra).`;

// ---------------------------------------------------------------- assistente sem IA (seção 45)

/** As perguntas da lista fechada (seção 45). A pergunta livre com IA depende da decisão 4 do proprietário. */
export const STOCK_ASSISTANT_QUESTIONS = [
  'buy_this_week',
  'rupture_7d',
  'stock_investment',
  'top_margin',
  'near_expiry',
  'expiry_loss_30d',
  'cheapest_supplier',
  'excess_stock',
  'transfer_options',
  'package_doses_needed',
  'best_turnover_unit',
  'cost_increase',
  'price_review',
  'no_movement',
  'idle_over_60d',
] as const;
export const StockAssistantQuestionSchema = z.enum(STOCK_ASSISTANT_QUESTIONS, {
  error: 'Escolha uma pergunta da lista',
});
export type StockAssistantQuestion = z.infer<typeof StockAssistantQuestionSchema>;

export interface StockAssistantQuestionDef {
  /** A pergunta como aparece na tela. */
  label: string;
  /** De onde vem a resposta (a tela de origem). */
  source: string;
  /** A tela de origem (a resposta só informa e leva até lá). */
  href: string;
  /** Precisa de `stock.costs.read` (custo, valor ou margem). */
  costs: boolean;
}

export const STOCK_ASSISTANT_CATALOG: Record<StockAssistantQuestion, StockAssistantQuestionDef> = {
  buy_this_week: {
    label: 'Quais vacinas preciso comprar esta semana?',
    source: 'Sugestão de compra (saída média, mínimo, pedidos e chegadas)',
    href: '/compras/sugestao',
    costs: false,
  },
  rupture_7d: {
    label: 'Quais vacinas poderão faltar nos próximos sete dias?',
    source: 'Estoque atual (previsão de ruptura)',
    href: '/estoque/atual',
    costs: false,
  },
  stock_investment: {
    label: 'Quanto dinheiro tenho investido em estoque?',
    source: 'Central do estoque (valor de custo do físico)',
    href: '/estoque',
    costs: true,
  },
  top_margin: {
    label: 'Quais vacinas possuem a maior margem de contribuição?',
    source: 'Rentabilidade (margem de contribuição pelo custo médio)',
    href: '/estoque/rentabilidade',
    costs: true,
  },
  near_expiry: {
    label: 'Quais vacinas estão próximas do vencimento?',
    source: 'Lotes e vencimentos (lotes com saldo que vencem em até 30 dias)',
    href: '/estoque/lotes',
    costs: false,
  },
  expiry_loss_30d: {
    label: 'Quanto poderei perder com os vencimentos dos próximos 30 dias?',
    source: 'Lotes e vencimentos (risco de vencer pelo FEFO) e custo médio do CNPJ',
    href: '/estoque/lotes',
    costs: true,
  },
  cheapest_supplier: {
    label: 'Qual fornecedor apresentou o menor custo histórico?',
    source: 'Comparativo de fornecedores (custo efetivo por dose)',
    href: '/compras/comparativo',
    costs: true,
  },
  excess_stock: {
    label: 'Quais vacinas possuem excesso de estoque?',
    source: 'Estoque atual (acima do máximo ou sobra para os próximos 30 dias)',
    href: '/estoque/atual',
    costs: false,
  },
  transfer_options: {
    label: 'Quais produtos posso transferir entre as unidades?',
    source: 'Sugestões de transferência',
    href: '/estoque/transferencias/sugestoes',
    costs: false,
  },
  package_doses_needed: {
    label: 'Quantas doses preciso adquirir para atender os pacotes já vendidos?',
    source: 'Estoque atual (doses de pacote sem estoque, entrega ou pedido)',
    href: '/estoque/atual',
    costs: false,
  },
  best_turnover_unit: {
    label: 'Qual unidade apresenta o melhor giro?',
    source: 'Central do estoque (comparativo de unidades)',
    href: '/estoque',
    costs: false,
  },
  cost_increase: {
    label: 'Quais vacinas tiveram aumento de custo?',
    source: 'Recebimentos (custo por dose contra o recebimento anterior)',
    href: '/estoque/recebimentos',
    costs: true,
  },
  price_review: {
    label: 'Quais produtos precisam de revisão de preço?',
    source: 'Rentabilidade (margem abaixo do mínimo, último custo ou sem preço)',
    href: '/estoque/rentabilidade',
    costs: true,
  },
  idle_over_60d: {
    label: 'Quais vacinas estão paradas há mais de 60 dias?',
    source: 'Estoque atual (histórico de saídas por unidade)',
    href: '/estoque/atual',
    costs: false,
  },
  no_movement: {
    label: 'Quais vacinas estão sem movimentação?',
    source: 'Estoque atual (sem saída pelo limite da regra do alerta)',
    href: '/estoque/atual',
    costs: false,
  },
};

/** Linhas de uma resposta (as primeiras; o resto fica na tela de origem). */
export const STOCK_ASSISTANT_MAX_ROWS = 20;

/** `GET /stock/assistant/:question` (`stock.read`; as de custo, `stock.costs.read`). */
export const StockAssistantQuerySchema = z.object({
  /** Vazio = todas as unidades em que a pessoa lê o estoque (e, nas de custo, vê custos). */
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
});
export type StockAssistantQuery = z.input<typeof StockAssistantQuerySchema>;
export type StockAssistantQueryParsed = z.output<typeof StockAssistantQuerySchema>;

export const StockAssistantAnswerSchema = z
  .object({
    question: StockAssistantQuestionSchema,
    label: z.string(),
    /** A resposta em uma frase, montada só com os números da consulta (sem nome de paciente). */
    answer: z.string(),
    source: z.string(),
    /** Como a conta foi feita (e, nas previsões, que é estimativa). */
    method: z.string(),
    period: z.object({ from: IsoDateSchema, to: IsoDateSchema, label: z.string() }),
    units: z.array(z.object({ id: UuidSchema, name: z.string() })),
    generatedAt: IsoDateTimeSchema,
    href: z.string(),
    columns: z.array(StockScheduledReportColumnSchema),
    rows: z.array(z.record(z.string(), StockScheduledReportCellSchema)),
    /** Há mais linhas do que `STOCK_ASSISTANT_MAX_ROWS` (a lista toda está na tela de origem). */
    truncated: z.boolean(),
    notes: z.array(z.string()),
  })
  .meta({ id: 'StockAssistantAnswer' });
export type StockAssistantAnswer = z.infer<typeof StockAssistantAnswerSchema>;
