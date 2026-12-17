import { z } from 'zod';
import {
  cleanMultilineText,
  IsoDateTimeSchema,
  nullableFormField,
  PersonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { CardModeSchema, PercentSchema, PercentValueSchema } from './finance.js';
import { MoneyValueSchema, UnitPriceValueSchema, unitPriceToTicks } from './money.js';
import { IsoDateSchema } from './patients.js';
import { LeadTimeSchema } from './purchase-suggestions.js';
import { PaymentMethodSchema } from './sales.js';
import { StockCenterPeriodSchema, STOCK_CENTER_DEFAULT_PERIOD } from './stock-center.js';

/*
 * Central do estoque, etapa 3 (ADR-0045; contratos 0.53.0): inteligência comercial e financeira.
 * Tudo aqui é leitura e sugestão. Nenhuma compra, preço, transferência ou mínimo muda sozinho: as telas preenchem os
 * formulários de sempre (pedido de compra com alçada, pedido de transferência, mínimos, preços), e uma pessoa confirma.
 * - Mínimo, ponto de reposição, ideal e máximo sugeridos, com a metodologia à vista.
 * - Sugestão de transferência entre unidades (sobra × necessidade, FEFO).
 * - Comparativo de fornecedores pelos recebimentos (valores históricos, não cotações).
 * - Parâmetros de rentabilidade por CNPJ, margens, simulador de preço e curva ABC.
 */

const Doses = z.number().int().min(0);
/** Percentual com 1 casa (pode ser negativo: margem abaixo de zero). */
const Pct = z.number();

/** Regras da etapa 3 (documentadas no ADR-0045). */
export const STOCK_PLANNING_RULES = {
  /** Janela da saída média. */
  historyWindowDays: 90,
  /** Sem sugestão de mínimo com menos dias de histórico do que isto… */
  minHistoryDays: 30,
  /** …ou com menos dias com saída do que isto. */
  minOutflowDays: 5,
  /** O máximo não passa do que se usa antes de vencer: a validade média na chegada menos esta folga. */
  shelfLifeMarginDays: 30,
  /** Ciclo de compra padrão (dias entre pedidos), para o ideal e o máximo. */
  defaultCycleDays: 30,
  /** Janela do prazo de entrega e da validade na chegada (dias). */
  leadTimeWindowDays: 365,
  /** O envio recusa lote que vence em 2 dias ou menos (M10): a sugestão só usa lote com pelo menos isto de validade. */
  transferMinDaysToExpiry: 3,
  /** Horizonte padrão da sugestão de transferência. */
  defaultHorizonDays: 30,
  /** Curva ABC: classe A até este acumulado (%), B até o seguinte; o resto é C. */
  abcLimitA: 80,
  abcLimitB: 95,
  /** Variação de preço do recebimento que conta como alerta no comparativo (a mesma do recebimento, %). */
  priceVarianceAlertPct: 5,
} as const;

// ---------------------------------------------------------------- contas puras (as mesmas na tela e na API)

/** Demanda de um período: a MAIOR entre a média (saída diária × dias, para cima) e o comprometido. Nunca a soma. */
export function demandOf(dailyAverage: number, days: number, committed: number): number {
  const average = dailyAverage > 0 ? Math.ceil(dailyAverage * days - 1e-9) : 0;
  return Math.max(average, Math.max(0, committed));
}

/** Dia (AAAA-MM-DD) em que as doses acabam pela saída média; nulo sem saída. */
export function ruptureDateOf(today: string, doses: number, dailyAverage: number): string | null {
  if (!(dailyAverage > 0)) return null;
  const days = Math.max(0, Math.floor(doses / dailyAverage));
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export const SERVICE_LEVELS = ['90', '95', '99'] as const;
export const ServiceLevelSchema = z.enum(SERVICE_LEVELS, { error: 'Use 90, 95 ou 99 %' });
export type ServiceLevel = z.infer<typeof ServiceLevelSchema>;
/** Fator z da distribuição normal para cada nível de serviço. */
export const SERVICE_LEVEL_Z: Record<ServiceLevel, number> = { '90': 1.28, '95': 1.65, '99': 2.33 };

export interface StockLevelInput {
  /** Saída média por dia (μ). */
  mean: number;
  /** Desvio padrão da saída diária (σ). */
  stdDev: number;
  /** Prazo de entrega em dias (L). */
  leadTimeDays: number;
  /** Desvio padrão do prazo de entrega (σL); 0 quando informado à mão ou com uma amostra só. */
  leadTimeStdDev: number;
  serviceLevel: ServiceLevel;
  cycleDays: number;
  /** Doses que se usam antes de vencer (μ × (validade média na chegada − folga)); nulo sem recebimento para medir. */
  shelfLifeCap: number | null;
}

export interface StockLevels {
  safety: number;
  /** Ponto de reposição = o mínimo sugerido. */
  reorderPoint: number;
  ideal: number;
  maximum: number;
  /** O máximo (e talvez o ideal) foi cortado pela validade. */
  cappedByShelfLife: boolean;
}

/**
 * Estoque de segurança = z × √(L × σ² + μ² × σL²); ponto de reposição (mínimo) = μ × L + segurança;
 * ideal = segurança + μ × ciclo; máximo = ponto de reposição + μ × ciclo, sem passar do que se usa antes de vencer.
 * Tudo arredondado para cima (doses inteiras). Mantém mínimo ≤ ideal ≤ máximo (a regra do banco).
 */
export function stockLevelsOf(input: StockLevelInput): StockLevels {
  const z = SERVICE_LEVEL_Z[input.serviceLevel];
  const { mean, stdDev, leadTimeDays: L, leadTimeStdDev: sL, cycleDays } = input;
  const up = (v: number) => Math.max(0, Math.ceil(v - 1e-9));
  const safety = up(z * Math.sqrt(L * stdDev * stdDev + mean * mean * sL * sL));
  const reorderPoint = up(mean * L) + safety;
  let ideal = safety + up(mean * cycleDays);
  let maximum = reorderPoint + up(mean * cycleDays);
  let cappedByShelfLife = false;
  if (input.shelfLifeCap !== null && maximum > input.shelfLifeCap) {
    maximum = Math.max(reorderPoint, Math.floor(input.shelfLifeCap));
    cappedByShelfLife = true;
  }
  if (ideal < reorderPoint) ideal = reorderPoint;
  if (ideal > maximum) ideal = maximum;
  return { safety, reorderPoint, ideal, maximum, cappedByShelfLife };
}

/** "2.49" → 249 (centésimos de ponto percentual). */
const basisPoints = (pct: string): number => Math.round(Number(pct) * 100);

export interface PriceSimulationInput {
  /** Custo por dose (texto com até 4 casas, "89.9000"). */
  costPerDose: string;
  /** Carga de tributos sobre a venda, comissões e outros custos variáveis (% do preço, "12.5"). */
  taxPct: string;
  commissionPct: string;
  otherPct: string;
  /** Margem de contribuição desejada e a mínima aceitável (% do preço). */
  targetMarginPct: string;
  minimumMarginPct: string;
  /** Taxa do cartão por forma (% do valor); nula quando não há regra cadastrada. */
  cardFeePct: { debit: string | null; credit: string | null; installment: string | null };
  /** Preço atual (para o desconto máximo e a margem com desconto); nulo sem preço. */
  currentPrice: string | null;
  /** Desconto a simular sobre o preço atual (%). */
  discountPct: string;
}

export const PRICE_FORMS = ['cash', 'debit', 'credit', 'installment'] as const;
export type PriceForm = (typeof PRICE_FORMS)[number];
export const PRICE_FORM_LABELS: Record<PriceForm, string> = {
  cash: 'PIX ou dinheiro',
  debit: 'Débito',
  credit: 'Crédito à vista',
  installment: 'Crédito parcelado',
};

export interface PriceSimulation {
  /** A soma dos percentuais chega a 100 % ou mais: não há preço que cubra. */
  impossible: boolean;
  /** Preço com margem zero (cobre custo, tributos, comissões e variáveis), no PIX ou dinheiro. */
  minimumPrice: string | null;
  /** Preço com a margem desejada, por forma de pagamento (nulo sem taxa cadastrada para a forma). */
  recommended: Record<PriceForm, string | null>;
  /** Margem de contribuição no preço atual, por forma (nulo sem preço ou sem taxa). */
  currentMargin: Record<PriceForm, number | null>;
  /** Maior desconto sobre o preço atual que mantém a margem mínima no PIX ou dinheiro (%; 0 quando já está abaixo). */
  maxDiscountPct: number | null;
  /** Preço atual com o desconto simulado e a margem que sobra (PIX ou dinheiro). */
  discountedPrice: string | null;
  discountedMargin: number | null;
}

const centsText = (cents: bigint): string => {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  return `${neg ? '-' : ''}${(abs / 100n).toString()}.${(abs % 100n).toString().padStart(2, '0')}`;
};

/**
 * Simulador de preço (decisão 5 da etapa 3): preço = custo ÷ (1 − tributos − taxa do cartão − comissões − variáveis −
 * margem), arredondado para cima no centavo. Função pura; os percentuais vêm do cadastro do CNPJ ou digitados (a tela diz
 * qual). Não muda preço nenhum: o preço novo é lançado na tela de preços, por quem tem `sales.prices.manage`.
 */
export function simulatePrice(input: PriceSimulationInput): PriceSimulation {
  const costTicks = unitPriceToTicks(input.costPerDose);
  const variableBp = basisPoints(input.taxPct) + basisPoints(input.commissionPct) + basisPoints(input.otherPct);
  const feeBp: Record<PriceForm, number | null> = {
    cash: 0,
    debit: input.cardFeePct.debit === null ? null : basisPoints(input.cardFeePct.debit),
    credit: input.cardFeePct.credit === null ? null : basisPoints(input.cardFeePct.credit),
    installment: input.cardFeePct.installment === null ? null : basisPoints(input.cardFeePct.installment),
  };
  const targetBp = basisPoints(input.targetMarginPct);
  const minimumBp = basisPoints(input.minimumMarginPct);
  // custo em décimos de milésimo: preço (centavos) = ⌈custo × 10000 ÷ ((10000 − bp) × 100)⌉
  const priceFor = (bp: number): bigint | null => {
    const room = 10_000 - bp;
    if (room <= 0) return null;
    const den = BigInt(room) * 100n;
    const num = costTicks * 10_000n;
    return (num + den - 1n) / den;
  };
  const marginAt = (priceCents: bigint, bp: number): number | null => {
    if (priceCents <= 0n) return null;
    const costCents = Number(costTicks) / 100;
    const price = Number(priceCents);
    const contribution = price - costCents - (price * bp) / 10_000;
    return Math.round((contribution / price) * 1000) / 10;
  };
  const minimum = priceFor(variableBp);
  const recommended = Object.fromEntries(
    PRICE_FORMS.map((f) => {
      const fee = feeBp[f];
      const p = fee === null ? null : priceFor(variableBp + fee + targetBp);
      return [f, p === null ? null : centsText(p)];
    }),
  ) as Record<PriceForm, string | null>;
  const current = input.currentPrice ? BigInt(Math.round(Number(input.currentPrice) * 100)) : null;
  const currentMargin = Object.fromEntries(
    PRICE_FORMS.map((f) => {
      const fee = feeBp[f];
      return [f, current === null || fee === null ? null : marginAt(current, variableBp + fee)];
    }),
  ) as Record<PriceForm, number | null>;
  let maxDiscountPct: number | null = null;
  let discountedPrice: string | null = null;
  let discountedMargin: number | null = null;
  if (current !== null && current > 0n) {
    const floor = priceFor(variableBp + minimumBp);
    maxDiscountPct =
      floor === null || floor >= current ? 0 : Math.floor((Number(current - floor) / Number(current)) * 1000) / 10;
    const discountBp = BigInt(basisPoints(input.discountPct));
    const discounted = current - (current * discountBp + 5_000n) / 10_000n;
    discountedPrice = centsText(discounted);
    discountedMargin = marginAt(discounted, variableBp);
  }
  return {
    impossible: minimum === null,
    minimumPrice: minimum === null ? null : centsText(minimum),
    recommended,
    currentMargin,
    maxDiscountPct,
    discountedPrice,
    discountedMargin,
  };
}

export const ABC_CLASSES = ['A', 'B', 'C'] as const;
export const AbcClassSchema = z.enum(ABC_CLASSES);
export type AbcClass = z.infer<typeof AbcClassSchema>;

/**
 * Curva ABC: em ordem decrescente de valor, a participação de cada item e a acumulada; a classe vem do acumulado ANTES
 * do item (o primeiro é sempre A): abaixo de 80 % é A, abaixo de 95 % é B, o resto é C. Valores zero ou negativos ficam
 * em C, com participação zero. Devolve na mesma ordem de entrada.
 */
export function abcOf(
  values: readonly number[],
): { share: number; cumulative: number; abcClass: AbcClass; rank: number }[] {
  const positive = values.reduce((s, v) => s + (v > 0 ? v : 0), 0);
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v || a.i - b.i);
  const out = new Array<{ share: number; cumulative: number; abcClass: AbcClass; rank: number }>(values.length);
  let before = 0;
  order.forEach(({ v, i }, rank) => {
    const share = positive > 0 && v > 0 ? (v / positive) * 100 : 0;
    const abcClass: AbcClass =
      v <= 0
        ? 'C'
        : before < STOCK_PLANNING_RULES.abcLimitA
          ? 'A'
          : before < STOCK_PLANNING_RULES.abcLimitB
            ? 'B'
            : 'C';
    before += share;
    out[i] = {
      share: Math.round(share * 10) / 10,
      cumulative: Math.round(Math.min(100, before) * 10) / 10,
      abcClass,
      rank: rank + 1,
    };
  });
  return out;
}

// ---------------------------------------------------------------- mínimo sugerido

/** `GET /stock/minimums/suggestions` (`stock.read` na unidade). */
export const StockMinimumSuggestionQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  serviceLevel: ServiceLevelSchema.default('95'),
  cycleDays: z.coerce
    .number({ error: 'Informe o ciclo em dias' })
    .int()
    .min(7, 'O ciclo vai de 7 a 90 dias')
    .max(90, 'O ciclo vai de 7 a 90 dias')
    .default(STOCK_PLANNING_RULES.defaultCycleDays),
  /** Prazo de entrega informado na tela: vale para as vacinas sem prazo medido (ou para todas, com `leadTimeOverride`). */
  leadTimeDays: z.coerce.number({ error: 'Informe o prazo em dias' }).int().min(1).max(120).optional(),
  leadTimeOverride: z.enum(['true', 'false']).default('false'),
});
export type StockMinimumSuggestionQuery = z.input<typeof StockMinimumSuggestionQuerySchema>;
export type StockMinimumSuggestionQueryParsed = z.output<typeof StockMinimumSuggestionQuerySchema>;

export const STOCK_MINIMUM_SUGGESTION_STATES = [
  'ok',
  'insufficient_history',
  'lead_time_unknown',
  'no_outflow',
] as const;
export const StockMinimumSuggestionStateSchema = z.enum(STOCK_MINIMUM_SUGGESTION_STATES);
export type StockMinimumSuggestionState = z.infer<typeof StockMinimumSuggestionStateSchema>;
export const STOCK_MINIMUM_SUGGESTION_STATE_LABELS: Record<StockMinimumSuggestionState, string> = {
  ok: 'Sugestão calculada',
  insufficient_history: 'Histórico insuficiente',
  lead_time_unknown: 'Sem prazo de entrega',
  no_outflow: 'Sem saída no período',
};

export const STOCK_MINIMUM_WARNINGS = ['schedule_above_average', 'shelf_life_cap', 'single_lead_time_sample'] as const;
export const StockMinimumWarningSchema = z.enum(STOCK_MINIMUM_WARNINGS);
export type StockMinimumWarning = z.infer<typeof StockMinimumWarningSchema>;
export const STOCK_MINIMUM_WARNING_LABELS: Record<StockMinimumWarning, string> = {
  schedule_above_average: 'A agenda dos próximos dias está acima da média',
  shelf_life_cap: 'O máximo foi limitado pela validade',
  single_lead_time_sample: 'O prazo de entrega vem de um pedido só',
};

export const StockMinimumSuggestionSchema = z
  .object({
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    current: z.object({ minimum: Doses.nullable(), ideal: Doses.nullable(), maximum: Doses.nullable() }),
    state: StockMinimumSuggestionStateSchema,
    /** Entradas da conta (sempre à vista). */
    inputs: z.object({
      historyDays: Doses,
      outflowDays: Doses,
      outflow: Doses,
      /** μ e σ por dia, com 2 casas. */
      dailyMean: z.number().min(0),
      dailyStdDev: z.number().min(0),
      leadTime: LeadTimeSchema.nullable(),
      leadTimeStdDev: z.number().min(0),
      /** O prazo que entrou na conta e de onde veio. */
      leadTimeUsed: z.number().nullable(),
      leadTimeSource: z.enum(['history', 'informed']).nullable(),
      /** Validade média (dias) na chegada, nos recebimentos do último ano; nula sem recebimento. */
      shelfLifeDays: z.number().int().nullable(),
      /** Agendadas nos próximos `cycleDays` dias. */
      scheduledNextCycle: Doses,
    }),
    /** Nulo quando `state` não é `ok`. */
    suggested: z
      .object({ safety: Doses, minimum: Doses, ideal: Doses, maximum: Doses, cappedByShelfLife: z.boolean() })
      .nullable(),
    warnings: z.array(StockMinimumWarningSchema),
  })
  .meta({ id: 'StockMinimumSuggestion' });
export type StockMinimumSuggestion = z.infer<typeof StockMinimumSuggestionSchema>;

export const StockMinimumSuggestionListSchema = z
  .object({
    unitId: UuidSchema,
    today: IsoDateSchema,
    serviceLevel: ServiceLevelSchema,
    z: z.number(),
    cycleDays: z.number().int(),
    /** Prazo informado na consulta (nulo sem ele). */
    leadTimeInformed: z.number().int().nullable(),
    /** A capacidade da geladeira não está cadastrada: o máximo não considera espaço físico. */
    capacityKnown: z.literal(false),
    /** `true` quando o usuário pode aplicar (`stock.settings.manage` na unidade, pelo `PUT /stock/minimums`). */
    canApply: z.boolean(),
    items: z.array(StockMinimumSuggestionSchema),
  })
  .meta({ id: 'StockMinimumSuggestionList' });
export type StockMinimumSuggestionList = z.infer<typeof StockMinimumSuggestionListSchema>;

// ---------------------------------------------------------------- sugestão de transferência

/** `GET /stock/transfer-suggestions` (`stock.read`; só as unidades em que o usuário lê o estoque). */
export const StockTransferSuggestionQuerySchema = z.object({
  horizonDays: z.coerce
    .number({ error: 'Informe o horizonte em dias' })
    .int()
    .min(7, 'O horizonte vai de 7 a 180 dias')
    .max(180, 'O horizonte vai de 7 a 180 dias')
    .default(STOCK_PLANNING_RULES.defaultHorizonDays),
  vaccineId: z.uuid({ error: 'Selecione a vacina' }).optional(),
  /** Só as sugestões que chegam a esta unidade. */
  toUnitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
});
export type StockTransferSuggestionQuery = z.input<typeof StockTransferSuggestionQuerySchema>;
export type StockTransferSuggestionQueryParsed = z.output<typeof StockTransferSuggestionQuerySchema>;

export const STOCK_TRANSFER_REASONS = ['rupture', 'below_minimum', 'expiry_risk'] as const;
export const StockTransferReasonSchema = z.enum(STOCK_TRANSFER_REASONS);
export type StockTransferReason = z.infer<typeof StockTransferReasonSchema>;
export const STOCK_TRANSFER_REASON_LABELS: Record<StockTransferReason, string> = {
  rupture: 'Evita falta no destino',
  below_minimum: 'Repõe o mínimo do destino',
  expiry_risk: 'Usa doses que venceriam na origem',
};

const UnitSideSchema = z.object({
  unitId: UuidSchema,
  unitName: z.string(),
  /** Disponíveis que dá para usar antes de vencer. */
  usable: Doses,
  demand: Doses,
  minimum: Doses,
  dailyAverage: z.number().min(0),
  ruptureOn: IsoDateSchema.nullable(),
});

export const StockTransferSuggestionSchema = z
  .object({
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    from: UnitSideSchema.extend({
      /** Doses da origem que venceriam antes do uso lá. */
      atRisk: Doses,
      /** O que sobra depois da própria demanda e do mínimo (antes desta sugestão). */
      surplus: Doses,
    }),
    to: UnitSideSchema.extend({
      /** Falta no destino: demanda + mínimo − usáveis − a caminho − pedidos em aberto. */
      shortage: Doses,
      incoming: Doses,
      onOrder: Doses,
    }),
    doses: z.number().int().min(1),
    reasons: z.array(StockTransferReasonSchema).min(1),
    /** Lotes pelo FEFO, com mais de 2 dias de validade e que o destino usa antes de vencer. */
    lots: z
      .array(
        z.object({
          lotId: UuidSchema,
          productId: UuidSchema,
          tradeName: z.string(),
          lotNumber: z.string(),
          expiresOn: IsoDateSchema,
          daysToExpiry: z.number().int(),
          doses: z.number().int().min(1),
          /** Doses deste lote que venceriam na origem. */
          atRiskAtOrigin: Doses,
        }),
      )
      .min(1),
    /** Unidades de CNPJs diferentes: a transferência pede a NF-e da origem e gera o repasse entre CNPJs. */
    crossEntity: z.boolean(),
    /** Compra evitada: doses × último custo (só com `stock.costs.read` nas duas unidades). */
    avoidedPurchase: MoneyValueSchema.nullable(),
    /** O usuário pode pedir (`stock.transfer.request` no destino) ou enviar (`stock.transfer` na origem). */
    canRequest: z.boolean(),
    canDispatch: z.boolean(),
  })
  .meta({ id: 'StockTransferSuggestion' });
export type StockTransferSuggestion = z.infer<typeof StockTransferSuggestionSchema>;

export const StockTransferSuggestionListSchema = z
  .object({
    horizonDays: z.number().int(),
    today: IsoDateSchema,
    /** Transferência entre CNPJs ligada na rede (sem ela, pares de CNPJs diferentes não aparecem). */
    crossEntityEnabled: z.boolean(),
    /** Pares de CNPJs diferentes deixados de fora porque a transferência entre CNPJs está desligada. */
    skippedCrossEntity: Doses,
    financial: z.boolean(),
    items: z.array(StockTransferSuggestionSchema),
  })
  .meta({ id: 'StockTransferSuggestionList' });
export type StockTransferSuggestionList = z.infer<typeof StockTransferSuggestionListSchema>;

// ---------------------------------------------------------------- comparativo de fornecedores

/** `GET /stock/supplier-comparison` (`stock.costs.read`; só os recebimentos das unidades com a permissão). */
export const StockSupplierComparisonQuerySchema = z.object({
  vaccineId: z.uuid({ error: 'Selecione a vacina' }).optional(),
  months: z.coerce
    .number({ error: 'Informe os meses' })
    .int()
    .min(3, 'Use de 3 a 24 meses')
    .max(24, 'Use de 3 a 24 meses')
    .default(12),
});
export type StockSupplierComparisonQuery = z.input<typeof StockSupplierComparisonQuerySchema>;
export type StockSupplierComparisonQueryParsed = z.output<typeof StockSupplierComparisonQuerySchema>;

export const SUPPLIER_CRITERIA = [
  'last_cost',
  'average_cost',
  'lead_time',
  'shelf_life',
  'payment_term',
  'issues',
] as const;
export const SupplierCriterionSchema = z.enum(SUPPLIER_CRITERIA);
export type SupplierCriterion = z.infer<typeof SupplierCriterionSchema>;
export const SUPPLIER_CRITERION_LABELS: Record<SupplierCriterion, string> = {
  last_cost: 'Menor último custo',
  average_cost: 'Menor custo médio',
  lead_time: 'Menor prazo de entrega',
  shelf_life: 'Maior validade na chegada',
  payment_term: 'Maior prazo de pagamento',
  issues: 'Menos ocorrências',
};

export const StockSupplierOfferSchema = z
  .object({
    supplierId: UuidSchema,
    supplierName: z.string(),
    receipts: z.number().int().min(1),
    /** Doses compradas (sem bonificação) e bonificadas. */
    doses: Doses,
    bonusDoses: Doses,
    /** Custo efetivo por dose (produto − desconto + frete + seguro + outras + IPI + ICMS-ST, ÷ doses). */
    lastCost: UnitPriceValueSchema,
    lastReceivedAt: IsoDateTimeSchema,
    minCost: UnitPriceValueSchema,
    maxCost: UnitPriceValueSchema,
    averageCost: UnitPriceValueSchema,
    /** Frete ÷ custo de aquisição (%); nulo sem custo. */
    freightPct: Pct.nullable(),
    leadTime: LeadTimeSchema.nullable(),
    /** Validade média na chegada (dias, ponderada pelas doses). */
    shelfLifeDays: z.number().int().nullable(),
    /** Prazo médio de pagamento (dias entre o recebimento e o vencimento das parcelas, ponderado pelo valor). */
    paymentTermDays: z.number().int().nullable(),
    refusals: Doses,
    priceVarianceAlerts: Doses,
    outOfRangeArrivals: Doses,
    returns: Doses,
    /** Custo médio por mês (AAAA-MM), do mais antigo ao mais novo. */
    monthly: z.array(z.object({ month: z.string(), averageCost: UnitPriceValueSchema, doses: Doses })),
    /** Critérios em que este fornecedor é o melhor da vacina (empates entram todos). */
    bestIn: z.array(SupplierCriterionSchema),
  })
  .meta({ id: 'StockSupplierOffer' });
export type StockSupplierOffer = z.infer<typeof StockSupplierOfferSchema>;

export const StockSupplierComparisonSchema = z
  .object({
    from: IsoDateSchema,
    to: IsoDateSchema,
    /** Unidades cujos recebimentos entraram (as com `stock.costs.read`). */
    units: z.array(z.object({ id: UuidSchema, name: z.string() })),
    vaccines: z.array(
      z.object({ vaccineId: UuidSchema, vaccineName: z.string(), suppliers: z.array(StockSupplierOfferSchema) }),
    ),
  })
  .meta({ id: 'StockSupplierComparison' });
export type StockSupplierComparison = z.infer<typeof StockSupplierComparisonSchema>;

// ---------------------------------------------------------------- parâmetros de rentabilidade (por CNPJ)

/** Referência da configuração fiscal do CNPJ (só leitura: não entra sozinha na conta). */
export const StockMarginFiscalReferenceSchema = z.object({
  taxRegime: z.enum(['lucro_real', 'lucro_presumido', 'simples_nacional']),
  issRate: PercentValueSchema,
  cbsRate: PercentValueSchema,
  ibsRate: PercentValueSchema,
});

export const StockMarginSettingsSchema = z
  .object({
    legalEntityId: UuidSchema,
    legalEntityName: z.string(),
    cnpj: z.string(),
    /** Nulo enquanto o gestor não cadastrou: a margem de contribuição fica vazia, com o motivo. */
    settings: z
      .object({
        taxPct: PercentValueSchema,
        commissionPct: PercentValueSchema,
        otherVariablePct: PercentValueSchema,
        targetMarginPct: PercentValueSchema.nullable(),
        minimumMarginPct: PercentValueSchema.nullable(),
        notes: z.string().nullable(),
        version: z.number().int(),
        updated: PersonStampSchema,
      })
      .nullable(),
    fiscal: StockMarginFiscalReferenceSchema.nullable(),
  })
  .meta({ id: 'StockMarginSettings' });
export type StockMarginSettings = z.infer<typeof StockMarginSettingsSchema>;

export const StockMarginSettingsListSchema = z
  .object({ canManage: z.boolean(), items: z.array(StockMarginSettingsSchema) })
  .meta({ id: 'StockMarginSettingsList' });
export type StockMarginSettingsList = z.infer<typeof StockMarginSettingsListSchema>;

/** `PUT /stock/margin-settings/:legalEntityId` (`sales.prices.manage` de rede). Sem `version` = primeiro cadastro. */
export const StockMarginSettingsUpdateRequestSchema = z
  .object({
    version: VersionSchema.optional(),
    taxPct: PercentSchema,
    commissionPct: PercentSchema.default('0'),
    otherVariablePct: PercentSchema.default('0'),
    targetMarginPct: nullableFormField(PercentSchema).default(null),
    minimumMarginPct: nullableFormField(PercentSchema).default(null),
    notes: nullableFormField(cleanMultilineText(1, 1000)).default(null),
  })
  .refine((v) => Number(v.taxPct) + Number(v.commissionPct) + Number(v.otherVariablePct) < 100, {
    message: 'Tributos, comissões e outros custos somam 100 % ou mais',
    path: ['taxPct'],
  })
  .refine(
    (v) =>
      v.targetMarginPct === null ||
      v.minimumMarginPct === null ||
      Number(v.minimumMarginPct) <= Number(v.targetMarginPct),
    { message: 'A margem mínima não pode passar da meta', path: ['minimumMarginPct'] },
  )
  .meta({ id: 'StockMarginSettingsUpdateRequest' });
export type StockMarginSettingsUpdateRequest = z.input<typeof StockMarginSettingsUpdateRequestSchema>;
export type StockMarginSettingsUpdateInput = z.output<typeof StockMarginSettingsUpdateRequestSchema>;

// ---------------------------------------------------------------- rentabilidade

/** `GET /stock/profitability` (`stock.costs.read` em todas as unidades da consulta). */
export const StockProfitabilityQuerySchema = z.object({
  /** Vazio = todas as unidades em que o usuário vê custos. */
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  periodDays: StockCenterPeriodSchema.default(STOCK_CENTER_DEFAULT_PERIOD),
});
export type StockProfitabilityQuery = z.input<typeof StockProfitabilityQuerySchema>;
export type StockProfitabilityQueryParsed = z.output<typeof StockProfitabilityQuerySchema>;

export const STOCK_MARGIN_STATUSES = ['above_target', 'below_target', 'below_minimum', 'unknown'] as const;
export const StockMarginStatusSchema = z.enum(STOCK_MARGIN_STATUSES);
export type StockMarginStatus = z.infer<typeof StockMarginStatusSchema>;
export const STOCK_MARGIN_STATUS_LABELS: Record<StockMarginStatus, string> = {
  above_target: 'Na meta ou acima',
  below_target: 'Abaixo da meta',
  below_minimum: 'Abaixo da mínima',
  unknown: 'Sem meta ou sem dados',
};

export const STOCK_MARGIN_ALERTS = [
  'below_minimum',
  'last_cost_drops_margin',
  'no_price',
  'no_cost',
  'no_settings',
] as const;
export const StockMarginAlertSchema = z.enum(STOCK_MARGIN_ALERTS);
export type StockMarginAlert = z.infer<typeof StockMarginAlertSchema>;
export const STOCK_MARGIN_ALERT_LABELS: Record<StockMarginAlert, string> = {
  below_minimum: 'Margem de contribuição abaixo da mínima',
  last_cost_drops_margin: 'O último custo derruba a margem para baixo da mínima',
  no_price: 'Sem preço de venda vigente',
  no_cost: 'Sem custo conhecido',
  no_settings: 'Tributos e custos variáveis do CNPJ não cadastrados',
};

/** Contas do realizado no período (valores em reais; estimativas marcadas). */
export const StockRealizedSchema = z.object({
  /** Doses vendidas (avulsas e de pacote) nas vendas confirmadas do período. */
  doses: Doses,
  singleDoses: Doses,
  packageDoses: Doses,
  /** Receita: o valor vigente dos itens (já sem desconto e sem as doses canceladas); a dose de pacote pela parte alocada. */
  revenue: MoneyValueSchema,
  /** Custo das doses vendidas: doses × custo médio das aplicadas no período (ou do estoque, ou do último recebimento). */
  cmv: MoneyValueSchema,
  /** Taxa real do cartão (títulos do cartão das vendas), rateada pela receita. */
  cardFees: MoneyValueSchema,
  /** Estimativas pelas alíquotas cadastradas do CNPJ (nulas sem o cadastro). */
  taxes: MoneyValueSchema.nullable(),
  commissions: MoneyValueSchema.nullable(),
  otherVariable: MoneyValueSchema.nullable(),
  grossProfit: z.string(),
  /** Nula sem o cadastro de tributos de algum CNPJ das vendas. */
  contribution: z.string().nullable(),
  grossMarginPct: Pct.nullable(),
  contributionMarginPct: Pct.nullable(),
});
export type StockRealized = z.infer<typeof StockRealizedSchema>;

export const StockProfitabilityRowSchema = z
  .object({
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    manufacturers: z.array(z.string()),
    /** Preço vigente (no consolidado, o menor e o maior entre as unidades). */
    price: MoneyValueSchema.nullable(),
    priceMax: MoneyValueSchema.nullable(),
    /** Custo médio por dose do estoque usável e o do último recebimento. */
    averageCost: UnitPriceValueSchema.nullable(),
    lastCost: UnitPriceValueSchema.nullable(),
    usableDoses: Doses,
    /** Capital empatado (usáveis × custo) e valor de venda do estoque (usáveis × preço). */
    capital: MoneyValueSchema,
    stockSaleValue: MoneyValueSchema,
    /** Potencial com o preço vigente (PIX ou dinheiro, sem taxa de cartão). */
    grossMarginPct: Pct.nullable(),
    markupPct: Pct.nullable(),
    contributionMarginPct: Pct.nullable(),
    /** Margem de contribuição com o último custo (alerta quando cai abaixo da mínima). */
    lastCostContributionPct: Pct.nullable(),
    /** Preço que atinge a meta de margem (PIX ou dinheiro) — sugestão; o preço só muda na tela de preços. */
    targetPrice: MoneyValueSchema.nullable(),
    realized: StockRealizedSchema,
    status: StockMarginStatusSchema,
    alerts: z.array(StockMarginAlertSchema),
  })
  .meta({ id: 'StockProfitabilityRow' });
export type StockProfitabilityRow = z.infer<typeof StockProfitabilityRowSchema>;

const BreakdownSchema = z.object({
  key: z.string(),
  label: z.string(),
  revenue: MoneyValueSchema,
  cardFees: MoneyValueSchema,
  contribution: z.string().nullable(),
  contributionMarginPct: Pct.nullable(),
  grossMarginPct: Pct.nullable(),
});

export const StockProfitabilitySchema = z
  .object({
    units: z.array(z.object({ id: UuidSchema, name: z.string() })),
    consolidated: z.boolean(),
    periodDays: z.number().int(),
    from: IsoDateSchema,
    to: IsoDateSchema,
    /** Parâmetros dos CNPJs das unidades (nulos sem cadastro). */
    settings: z.array(StockMarginSettingsSchema),
    /** As regras de taxa de cartão vigentes (para o simulador). */
    cardFeeRules: z.array(
      z.object({
        acquirerId: UuidSchema,
        acquirerName: z.string(),
        mode: CardModeSchema,
        installmentsFrom: z.number().int(),
        installmentsTo: z.number().int(),
        feePct: PercentValueSchema,
      }),
    ),
    summary: StockRealizedSchema,
    rows: z.array(StockProfitabilityRowSchema),
    byUnit: z.array(BreakdownSchema),
    /** Por forma de pagamento: a receita de vacina de cada venda rateada pelos pagamentos dela. */
    byPaymentMethod: z.array(BreakdownSchema.extend({ method: z.union([PaymentMethodSchema, z.literal('unpaid')]) })),
    /** Avulsa × pacote. */
    byChannel: z.array(BreakdownSchema),
    byMonth: z.array(BreakdownSchema),
    byManufacturer: z.array(BreakdownSchema),
    /** Motivos das contas que ficaram vazias (ex.: CNPJ sem tributos cadastrados). */
    notes: z.array(z.string()),
  })
  .meta({ id: 'StockProfitability' });
export type StockProfitability = z.infer<typeof StockProfitabilitySchema>;

// ---------------------------------------------------------------- curva ABC

export const ABC_CRITERIA = ['revenue', 'quantity', 'contribution', 'capital', 'stock_value', 'applied'] as const;
export const AbcCriterionSchema = z.enum(ABC_CRITERIA, { error: 'Selecione o critério' });
export type AbcCriterion = z.infer<typeof AbcCriterionSchema>;
export const ABC_CRITERION_LABELS: Record<AbcCriterion, string> = {
  revenue: 'Faturamento',
  quantity: 'Doses vendidas',
  contribution: 'Margem de contribuição',
  capital: 'Capital investido',
  stock_value: 'Valor de estoque (venda)',
  applied: 'Doses aplicadas',
};
/** Critérios em dinheiro: pedem `stock.costs.read`. */
export const ABC_MONEY_CRITERIA: readonly AbcCriterion[] = ['revenue', 'contribution', 'capital', 'stock_value'];

/** `GET /stock/abc` (`stock.read`; os critérios em dinheiro pedem `stock.costs.read` em todas as unidades). */
export const StockAbcQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  periodDays: StockCenterPeriodSchema.default(STOCK_CENTER_DEFAULT_PERIOD),
  criterion: AbcCriterionSchema.default('quantity'),
});
export type StockAbcQuery = z.input<typeof StockAbcQuerySchema>;
export type StockAbcQueryParsed = z.output<typeof StockAbcQuerySchema>;

export const StockAbcRowSchema = z
  .object({
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    /** Valor do critério (texto em reais nos critérios em dinheiro; doses nos outros). */
    value: z.string(),
    share: Pct,
    cumulative: Pct,
    abcClass: AbcClassSchema,
    rank: z.number().int().min(1),
  })
  .meta({ id: 'StockAbcRow' });
export type StockAbcRow = z.infer<typeof StockAbcRowSchema>;

export const StockAbcSchema = z
  .object({
    units: z.array(z.object({ id: UuidSchema, name: z.string() })),
    consolidated: z.boolean(),
    periodDays: z.number().int(),
    from: IsoDateSchema,
    to: IsoDateSchema,
    criterion: AbcCriterionSchema,
    money: z.boolean(),
    total: z.string(),
    /** Quantas vacinas e quanto do total em cada classe. */
    classes: z.array(z.object({ abcClass: AbcClassSchema, count: Doses, share: Pct })),
    rows: z.array(StockAbcRowSchema),
  })
  .meta({ id: 'StockAbc' });
export type StockAbc = z.infer<typeof StockAbcSchema>;
