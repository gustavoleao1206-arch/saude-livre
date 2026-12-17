import { z } from 'zod';
import { UuidSchema } from './common.js';
import { MoneyValueSchema, UnitPriceValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

// M14b (decisão M14-2): a sugestão de compra por unidade e vacina, sem IA, com a conta à vista. O rascunho do pedido
// é criado pela tela com a rota de pedidos de compra que já existe (`POST /purchase-orders`): o Gerente é o autor e
// o pedido segue as alçadas de sempre; nada é aprovado nem enviado sozinho.
//
// 0.53.0 (ADR-0045, etapa 3, erro 7): a saída é líquida (consumo menos estorno de aplicação), a agenda conta só de hoje
// em diante, os pacotes só dentro do prazo de uso, os lotes só com as doses que dá para usar antes de vencer, e a
// demanda da cobertura é a MAIOR entre a média e o comprometido (agenda + vendidas), sem somar as duas. Acrescenta o
// histórico de 30/60/90/365 dias, o prazo de entrega real, o fornecedor do último recebimento, o custo estimado, a data
// de ruptura e a transferência possível entre unidades.

/** Cobertura padrão em dias (o Gerente pode pedir de 7 a 180). */
export const PURCHASE_SUGGESTION_DEFAULT_COVERAGE_DAYS = 30;
/** Janela do consumo médio, em dias. */
export const PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS = 90;

/** `GET /purchase-suggestions?unitId&coverageDays` (`purchases.write` na unidade). */
export const PurchaseSuggestionQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  coverageDays: z.coerce
    .number({ error: 'Informe a cobertura em dias' })
    .int()
    .min(7, 'A cobertura vai de 7 a 180 dias')
    .max(180, 'A cobertura vai de 7 a 180 dias')
    .default(PURCHASE_SUGGESTION_DEFAULT_COVERAGE_DAYS),
});
export type PurchaseSuggestionQuery = z.input<typeof PurchaseSuggestionQuerySchema>;
export type PurchaseSuggestionQueryParsed = z.output<typeof PurchaseSuggestionQuerySchema>;

/** Base do prazo de entrega: o fornecedor nesta vacina, o fornecedor em geral ou a vacina com qualquer fornecedor. */
export const LEAD_TIME_BASES = ['supplier_vaccine', 'supplier', 'vaccine'] as const;
export const LeadTimeBaseSchema = z.enum(LEAD_TIME_BASES);
export type LeadTimeBase = z.infer<typeof LeadTimeBaseSchema>;
export const LEAD_TIME_BASE_LABELS: Record<LeadTimeBase, string> = {
  supplier_vaccine: 'deste fornecedor nesta vacina',
  supplier: 'deste fornecedor (todas as vacinas)',
  vaccine: 'desta vacina (todos os fornecedores)',
};
/**
 * Prazo de entrega real: média dos dias entre a aprovação do pedido e o primeiro recebimento (não estornado) dele, nos
 * pedidos aprovados no último ano. `samples` = quantos pedidos entraram na média.
 */
export const LeadTimeSchema = z
  .object({ days: z.number().min(0), samples: z.number().int().min(1), basis: LeadTimeBaseSchema })
  .meta({ id: 'LeadTime' });
export type LeadTime = z.infer<typeof LeadTimeSchema>;

/** Histórico de saída: `none` (nenhuma saída em 90 dias), `short` (menos de 90 dias de movimento) ou `ok`. */
export const SUGGESTION_HISTORY_STATES = ['none', 'short', 'ok'] as const;
export const SuggestionHistoryStateSchema = z.enum(SUGGESTION_HISTORY_STATES);
export type SuggestionHistoryState = z.infer<typeof SuggestionHistoryStateSchema>;

const Doses = z.number().int().min(0);
/** Compara somente unidades autorizadas. As categorias do físico são mutuamente exclusivas. */
const PurchasePlanningUnitSchema = z.object({
  unitId: UuidSchema,
  unitName: z.string(),
  today: IsoDateSchema,
  history: SuggestionHistoryStateSchema,
  physical: Doses,
  free: Doses,
  blocked: Doses,
  expired: Doses,
  reserved: Doses,
  /** Das reservas, as que cobrem a agenda do horizonte na própria unidade. */
  scheduledReserved: Doses,
  usable: Doses,
  demand: Doses,
  minimum: Doses,
  ideal: Doses.nullable(),
  maximum: Doses.nullable(),
  /** Quantidade que esta unidade pode destinar à unidade consultada, já observadas as demais faltas. */
  transferable: Doses,
  coverageDays: z.number().int().min(0).nullable(),
  ruptureOn: IsoDateSchema.nullable(),
});
export type PurchasePlanningUnit = z.infer<typeof PurchasePlanningUnitSchema>;

export const PurchaseSuggestionSchema = z
  .object({
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    /** Memória da previsão. Ausente nas respostas de versões anteriores. */
    planning: z
      .object({
        unitId: UuidSchema,
        historyFrom: IsoDateSchema,
        horizonUntil: IsoDateSchema,
        /** Projeção na chegada antes do consumo. Os limites são referência, sem alterar o mínimo configurado. */
        projectedDoses: Doses,
        aboveMaximum: z.boolean(),
        belowIdeal: z.boolean(),
        units: z.array(PurchasePlanningUnitSchema),
      })
      .optional(),
    /** Saída líquida da unidade nos últimos 90 dias: aplicações menos estornos de aplicação (0.53.0). */
    usedLast90Days: z.number().int().min(0),
    /** Saída líquida em 30, 60, 90 e 365 dias (0.53.0). */
    outflow: z.object({
      d30: z.number().int().min(0),
      d60: z.number().int().min(0),
      d90: z.number().int().min(0),
      d365: z.number().int().min(0),
    }),
    /** Dias de histórico usados na média (até 90; menos quando a vacina começou a sair há menos tempo). */
    historyDays: z.number().int().min(0),
    history: SuggestionHistoryStateSchema,
    /** Saída média por dia, com 2 casas. */
    dailyAverage: z.number().min(0),
    /**
     * Saída do mesmo período (a cobertura) um ano atrás, só quando há um ano de histórico; nulo sem ele. É informação:
     * não entra na conta.
     */
    lastYearSamePeriod: z.number().int().min(0).nullable(),
    /** Saída média por dia × cobertura, arredondada para cima. */
    coverageNeed: z.number().int().min(0),
    /** Doses agendadas de hoje até o fim da cobertura (com ou sem venda). */
    scheduled: z.number().int().min(0),
    /** Doses já vendidas na unidade, ainda sem agendamento e dentro do prazo de uso. */
    pendingDoses: z.number().int().min(0),
    /** A demanda da cobertura: a maior entre `coverageNeed` e agendadas + vendidas (0.53.0). */
    demand: z.number().int().min(0),
    minimum: z.number().int().min(0),
    /** Saldo físico menos o bloqueado, nos lotes que não venceram. */
    available: z.number().int().min(0),
    /** Das disponíveis, as que vencem antes de serem usadas (pela saída média e pelo FEFO); não contam (0.53.0). */
    expiringBeforeUse: z.number().int().min(0),
    /** Livres + reservas que cobrem a agenda − doses que vencem antes do uso. */
    usable: z.number().int().min(0),
    /**
     * (0.54.0) Doses perdidas por vencimento na unidade nos últimos 90 dias, a participação delas no uso (perdas ÷
     * (saída + perdas), %, 1 casa; nula sem saída nem perda) e o aviso acima de 10 %. É informação: a conta não muda.
     */
    expiryLoss: z.object({
      doses: z.number().int().min(0),
      percent: z.number().nullable(),
      warning: z.boolean(),
    }),
    /** Doses dos pedidos de compra em aberto (enviados, aprovados ou em recebimento) que ainda não chegaram. */
    openOrders: z.number().int().min(0),
    /** Doses das transferências em trânsito para a unidade (M10). */
    incomingTransfers: z.number().int().min(0),
    /**
     * Doses que outras unidades podem mandar sem ficar abaixo da própria demanda e do mínimo (as mesmas regras da
     * sugestão de transferência, só nas unidades em que o usuário lê o estoque). Saem da compra (0.53.0).
     */
    transferable: z.number().int().min(0),
    /** demanda + mínimo − usáveis − pedidos − transferências a chegar, nunca negativo (antes da transferência). */
    suggestedBeforeTransfers: z.number().int().min(0),
    /** `suggestedBeforeTransfers − transferable`, nunca negativo. */
    suggestedDoses: z.number().int().min(0),
    /** Dia em que as doses usáveis acabam pela saída média (nulo sem saída). */
    ruptureOn: IsoDateSchema.nullable(),
    /** A ruptura vem antes de um pedido feito hoje chegar (pelo prazo de entrega). */
    ruptureRisk: z.boolean(),
    /** Último dia para pedir sem ruptura: ruptura − prazo de entrega, nunca antes de hoje (nulo sem um dos dois). */
    buyBy: IsoDateSchema.nullable(),
    /** Dias de cobertura depois da compra sugerida chegar: (usáveis + a caminho + sugestão) ÷ saída média. */
    coverageAfterDays: z.number().int().min(0).nullable(),
    /** Fornecedor do último recebimento da vacina (sem bonificação), no escopo autorizado. */
    supplier: z.object({ id: UuidSchema, name: z.string() }).nullable(),
    leadTime: LeadTimeSchema.nullable(),
    /** Último custo efetivo por dose (só com `stock.costs.read` na unidade; não é cotação). */
    lastCostPerDose: UnitPriceValueSchema.nullable(),
    /** `suggestedDoses × lastCostPerDose` (mesma regra de acesso). */
    estimatedCost: MoneyValueSchema.nullable(),
    /** As apresentações ativas da vacina, com as embalagens que cobrem a sugestão. */
    products: z.array(
      z.object({
        id: UuidSchema,
        tradeName: z.string(),
        manufacturer: z.string(),
        dosesPerPack: z.number().int().min(1),
        suggestedPacks: z.number().int().min(0),
      }),
    ),
  })
  .meta({ id: 'PurchaseSuggestion' });
export type PurchaseSuggestion = z.infer<typeof PurchaseSuggestionSchema>;

export const PurchaseSuggestionListSchema = z
  .object({
    coverageDays: z.number().int(),
    /** Dia de hoje na unidade (0.53.0). */
    today: IsoDateSchema,
    /** `true` quando o custo aparece (`stock.costs.read` na unidade) (0.53.0). */
    financial: z.boolean(),
    items: z.array(PurchaseSuggestionSchema),
  })
  .meta({ id: 'PurchaseSuggestionList' });
export type PurchaseSuggestionList = z.infer<typeof PurchaseSuggestionListSchema>;
