import { z } from 'zod';
import { IsoDateTimeSchema, listOf, UuidSchema } from './common.js';
import { SignedMoneyValueSchema } from './finance.js';
import { MoneyValueSchema, UnitPriceValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { STOCK_SHORT_EXPIRY_DAYS, StockBlockOriginSchema, StockLotRefSchema } from './stock.js';

/*
 * Central do estoque (ADR-0045, etapa 1; contratos 0.50.0). Leitura consolidada do estoque de vacinas: o painel
 * (indicadores de quantidade, de dinheiro e de gestão), a tabela por unidade × vacina com a classificação automática, as
 * faixas de validade sem dose contada duas vezes e os lotes com a origem, os números do razão e o risco de perda.
 *
 * Tudo sai dos dados reais: saldo de `stock_balances` (igual à soma do livro-razão), saídas do razão (`consume` menos
 * `application_reversal`), perdas (`loss`), trânsito das transferências `in_transit`, pedidos de compra aprovados ou
 * enviados com saldo a receber, custo médio do CNPJ (ADR-0053) e o preço de venda vigente
 * (`sale_prices`). O que não existe vem nulo, nunca inventado (ex.: margem de contribuição sem os custos variáveis).
 *
 * Cada dose física fica em UMA só situação: vencida (o lote todo, se a validade passou), senão reservada, em quarentena
 * (bloqueada, qualquer origem) ou disponível. O banco garante `reservado + bloqueado <= físico` no saldo.
 *
 * Valores em dinheiro só para quem tem `stock.costs.read` em TODAS as unidades consultadas; senão `money` é nulo e o
 * resto continua (o funcionário operacional vê as quantidades).
 */

// ---------------------------------------------------------------- regras

/** Janelas de saída (dias) para a média, a cobertura e o giro. */
export const STOCK_CENTER_PERIODS = ['30', '90', '180', '365'] as const;
export const StockCenterPeriodSchema = z.enum(STOCK_CENTER_PERIODS, { error: 'Use 30, 90, 180 ou 365 dias' });
export type StockCenterPeriod = z.infer<typeof StockCenterPeriodSchema>;
export const STOCK_CENTER_DEFAULT_PERIOD: StockCenterPeriod = '90';

/**
 * Limites da classificação (seção 7 do pedido). Ficam aqui, num lugar só, para a tela e a API usarem os mesmos números.
 * - crítico: disponível abaixo da metade do mínimo, ou cobertura abaixo de 7 dias;
 * - baixo: disponível abaixo do mínimo; sem mínimo, cobertura abaixo de 15 dias;
 * - excesso: disponível acima do máximo; sem máximo, cobertura acima de 180 dias;
 * - próximo ao vencimento: algum lote válido vence em até 30 dias;
 * - sem movimentação: tem dose física e nenhuma saída no período.
 */
export const STOCK_CENTER_RULES = {
  criticalMinimumFraction: 0.5,
  criticalCoverageDays: 7,
  lowCoverageDays: 15,
  excessCoverageDays: 180,
  expiringDays: STOCK_SHORT_EXPIRY_DAYS,
  /** Ruptura "em breve" no painel: até 15 dias. */
  ruptureSoonDays: 15,
} as const;

export const STOCK_LEVELS = ['out', 'critical', 'low', 'healthy', 'excess'] as const;
export const StockLevelSchema = z.enum(STOCK_LEVELS);
export type StockLevel = z.infer<typeof StockLevelSchema>;
export const STOCK_LEVEL_LABELS: Record<StockLevel, string> = {
  out: 'Sem estoque',
  critical: 'Estoque crítico',
  low: 'Estoque baixo',
  healthy: 'Estoque saudável',
  excess: 'Excesso de estoque',
};

/** (0.57.0) `registration_pending`: doses do saldo inicial com cadastro pendente (sem apresentação; fora do disponível). */
export const STOCK_FLAGS = ['expiring', 'expired', 'quarantine', 'no_movement', 'registration_pending'] as const;
export const StockFlagSchema = z.enum(STOCK_FLAGS);
export type StockFlag = z.infer<typeof StockFlagSchema>;
export const STOCK_FLAG_LABELS: Record<StockFlag, string> = {
  expiring: 'Próximo ao vencimento',
  expired: 'Vencido',
  quarantine: 'Quarentena',
  no_movement: 'Sem movimentação',
  registration_pending: 'Cadastro pendente',
};

/** As 10 situações do filtro "Situação do estoque": o nível e as marcas. */
export const STOCK_SITUATIONS = [...STOCK_LEVELS, ...STOCK_FLAGS] as const;
export const StockSituationSchema = z.enum(STOCK_SITUATIONS);
export type StockSituation = z.infer<typeof StockSituationSchema>;
export const STOCK_SITUATION_LABELS: Record<StockSituation, string> = { ...STOCK_LEVEL_LABELS, ...STOCK_FLAG_LABELS };

/** Dias de cobertura do disponível pela saída média diária (nulo sem saída). Uma casa decimal. */
export function coverageDaysOf(available: number, dailyOutflow: number): number | null {
  if (!(dailyOutflow > 0)) return null;
  return Math.round((available / dailyOutflow) * 10) / 10;
}

/** Nível do estoque pelo disponível, pelo mínimo e máximo da unidade e pela saída média diária. */
export function stockLevelOf(input: {
  available: number;
  minimum: number | null;
  maximum: number | null;
  dailyOutflow: number;
}): StockLevel {
  const { available, minimum, maximum, dailyOutflow } = input;
  const r = STOCK_CENTER_RULES;
  if (available <= 0) return 'out';
  const coverage = coverageDaysOf(available, dailyOutflow);
  if (minimum !== null && minimum > 0) {
    if (available < minimum * r.criticalMinimumFraction) return 'critical';
    if (coverage !== null && coverage < r.criticalCoverageDays) return 'critical';
    if (available < minimum) return 'low';
  } else if (coverage !== null) {
    if (coverage < r.criticalCoverageDays) return 'critical';
    if (coverage < r.lowCoverageDays) return 'low';
  }
  if (maximum !== null ? available > maximum : coverage !== null && coverage > r.excessCoverageDays) return 'excess';
  return 'healthy';
}

/** Faixas de validade sem sobreposição (seção 10): cada dose cai em uma só. */
export const STOCK_EXPIRY_BANDS = [
  'expired',
  'd0_7',
  'd8_15',
  'd16_30',
  'd31_60',
  'd61_90',
  'd91_180',
  'd181_plus',
] as const;
export const StockExpiryBandSchema = z.enum(STOCK_EXPIRY_BANDS);
export type StockExpiryBand = z.infer<typeof StockExpiryBandSchema>;
export const STOCK_EXPIRY_BAND_LABELS: Record<StockExpiryBand, string> = {
  expired: 'Vencidos',
  d0_7: 'Em até 7 dias',
  d8_15: 'De 8 a 15 dias',
  d16_30: 'De 16 a 30 dias',
  d31_60: 'De 31 a 60 dias',
  d61_90: 'De 61 a 90 dias',
  d91_180: 'De 91 a 180 dias',
  d181_plus: 'Mais de 180 dias',
};

/** Faixa pelos dias até a validade (0 = vence hoje, ainda válido; negativo = vencido). */
export function expiryBandOf(daysToExpiry: number): StockExpiryBand {
  if (daysToExpiry < 0) return 'expired';
  if (daysToExpiry <= 7) return 'd0_7';
  if (daysToExpiry <= 15) return 'd8_15';
  if (daysToExpiry <= 30) return 'd16_30';
  if (daysToExpiry <= 60) return 'd31_60';
  if (daysToExpiry <= 90) return 'd61_90';
  if (daysToExpiry <= 180) return 'd91_180';
  return 'd181_plus';
}

/** Situação de cada dose física de um saldo (unidade × lote), sem contar a mesma dose duas vezes. */
export interface DoseSplit {
  available: number;
  reserved: number;
  quarantine: number;
  expired: number;
}
export function splitDoses(balance: {
  onHand: number;
  reserved: number;
  blocked: number;
  expired: boolean;
  /** Sobra aberta que venceu antes do lote. Somente o que ainda estaria livre. */
  expiredVialDoses?: number;
}): DoseSplit {
  if (balance.expired) return { available: 0, reserved: 0, quarantine: 0, expired: balance.onHand };
  const reserved = Math.min(balance.reserved, balance.onHand);
  const quarantine = Math.min(balance.blocked, balance.onHand - reserved);
  const free = balance.onHand - reserved - quarantine;
  const expired = Math.min(free, Math.max(0, balance.expiredVialDoses ?? 0));
  return { available: free - expired, reserved, quarantine, expired };
}

/**
 * Doses de cada lote com risco de vencer antes do uso, pela saída média diária e pelo FEFO: os lotes que vencem antes
 * são usados primeiro. `lots` em ordem de validade; `doses` = as que podem ser usadas (disponíveis + reservadas).
 */
export function expiryRiskOf(lots: readonly { doses: number; daysToExpiry: number }[], dailyOutflow: number): number[] {
  const rate = dailyOutflow > 0 ? dailyOutflow : 0;
  let usedBefore = 0;
  return lots.map((lot) => {
    if (lot.daysToExpiry < 0) return 0; // vencido não é "risco": já é perda a registrar
    const capacity = rate * (lot.daysToExpiry + 1) - usedBefore;
    const used = Math.min(lot.doses, Math.max(0, Math.floor(capacity)));
    usedBefore += used;
    return lot.doses - used;
  });
}

// ---------------------------------------------------------------- consulta

export const StockCenterQuerySchema = z.object({
  /** Inclui o detalhamento para a tela de estoque, na mesma leitura dos indicadores. */
  detail: z.literal('workspace').optional(),
  /** Vazio = todas as unidades em que o usuário lê o estoque (visão consolidada). */
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  periodDays: StockCenterPeriodSchema.default(STOCK_CENTER_DEFAULT_PERIOD),
});
// Sem `.meta({ id })`: a consulta vira parâmetros soltos no OpenAPI (com id, viraria uma referência e sumiria).
export type StockCenterQuery = z.input<typeof StockCenterQuerySchema>;
export type StockCenterQueryParsed = z.output<typeof StockCenterQuerySchema>;

const Doses = z.number().int().min(0);
const Decimal1 = z.number();
const Money = MoneyValueSchema;

export const StockCenterScopeSchema = z.object({
  units: z.array(z.object({ id: UuidSchema, name: z.string() })),
  consolidated: z.boolean(),
  periodDays: z.number().int(),
  /** Primeiro e último dia (inclusive) da janela de saídas, no fuso da rede. */
  from: IsoDateSchema,
  to: IsoDateSchema,
  /** `true` quando o usuário vê custos, preços e margens (`stock.costs.read` em todas as unidades da consulta). */
  financial: z.boolean(),
  generatedAt: IsoDateTimeSchema,
});

export const StockCenterNextExpirySchema = z.object({
  lotId: UuidSchema,
  lotNumber: z.string(),
  expiresOn: IsoDateSchema,
  daysToExpiry: z.number().int(),
  doses: Doses,
});

export const StockCenterRowMoneySchema = z.object({
  /** Custo médio ponderado por dose das doses físicas com custo conhecido. */
  averageCost: UnitPriceValueSchema.nullable(),
  /** Custo por dose do último recebimento da vacina (na rede). */
  lastCost: UnitPriceValueSchema.nullable(),
  /** Preço de venda vigente da dose (o da unidade; senão o da rede). Nulo na visão consolidada com preços diferentes. */
  salePrice: Money.nullable(),
  /** (preço − custo médio) / preço × 100, uma casa. */
  grossMarginPct: Decimal1.nullable(),
  /** Valor a custo das doses físicas com custo conhecido. */
  costValue: Money,
  /** Valor de venda das doses usáveis (disponíveis + reservadas) pelo preço vigente; nulo sem preço. */
  saleValue: Money.nullable(),
  /** Doses físicas sem custo conhecido (ficam fora da média até alguém informar o custo). */
  unknownCostDoses: Doses,
});

export const StockCenterRowSchema = z
  .object({
    /** Nulo na linha consolidada da vacina (todas as unidades da consulta). */
    unitId: UuidSchema.nullable(),
    unitName: z.string(),
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    manufacturers: z.array(z.string()),
    suppliers: z.array(z.object({ id: UuidSchema, name: z.string() })),
    physical: Doses,
    available: Doses,
    reserved: Doses,
    quarantine: Doses,
    expired: Doses,
    /**
     * (0.57.0, ADR-0045) Doses do saldo inicial com cadastro pendente: somam no físico (e no valor a custo, quando o
     * custo foi informado), fora do disponível; não são lote.
     */
    pendingRegistration: Doses,
    /** Doses enviadas por outra unidade e ainda não recebidas aqui. */
    inTransit: Doses,
    /** Doses que outras unidades pediram a esta e ainda não foram enviadas (não saem do físico). */
    transferRequested: Doses,
    /** Doses de pedidos de compra aprovados ou enviados ainda não recebidas. */
    onOrder: Doses,
    minimum: Doses.nullable(),
    ideal: Doses.nullable(),
    maximum: Doses.nullable(),
    /** Saídas por aplicação no período (aplicações menos estornos). */
    outflowDoses: z.number().int(),
    monthlyOutflow: Decimal1,
    coverageDays: Decimal1.nullable(),
    /** Data estimada em que o disponível acaba, pela saída média (nulo sem saída). */
    ruptureOn: IsoDateSchema.nullable(),
    nextExpiry: StockCenterNextExpirySchema.nullable(),
    lastOutflowAt: IsoDateTimeSchema.nullable(),
    lastEntryAt: IsoDateTimeSchema.nullable(),
    level: StockLevelSchema,
    flags: z.array(StockFlagSchema),
    money: StockCenterRowMoneySchema.nullable(),
  })
  .meta({ id: 'StockCenterRow' });
export type StockCenterRow = z.infer<typeof StockCenterRowSchema>;

export const StockCenterOutflowSchema = z.object({
  vaccineId: UuidSchema,
  vaccineName: z.string(),
  doses: z.number().int(),
});

export const StockCenterKpisSchema = z.object({
  quantity: z.object({
    /** Vacinas ativas no catálogo da rede. */
    vaccines: Doses,
    physical: Doses,
    available: Doses,
    reserved: Doses,
    quarantine: Doses,
    inTransit: Doses,
    expired: Doses,
    /** (0.57.0) Doses com cadastro pendente (dentro do físico, fora do disponível). */
    pendingRegistration: Doses,
    /** Doses válidas que vencem em até 30 dias. */
    expiringSoon: Doses,
    out: Doses,
    critical: Doses,
    low: Doses,
    excess: Doses,
  }),
  money: z
    .object({
      costValue: Money,
      saleValue: Money,
      /** Custo das doses que não giram: em quarentena, vencidas e de vacinas sem saída no período. */
      immobilizedValue: Money,
      /** Valor de venda − custo das doses usáveis com preço e custo conhecidos. Negativo quando o preço não cobre o custo. */
      grossProfit: SignedMoneyValueSchema,
      /** Margem bruta ponderada pelo valor de venda: lucro bruto / valor de venda × 100. */
      weightedMarginPct: Decimal1.nullable(),
      /** Nula até a rede informar os custos variáveis (impostos, taxas, comissões): etapa 3. */
      contributionMarginPct: Decimal1.nullable(),
      reservedValue: Money,
      expiringValue: Money,
      quarantineValue: Money,
      expiredValue: Money,
      /** Custo das perdas registradas no período. */
      lossValue: Money,
      unknownCostDoses: Doses,
      /** Doses usáveis de vacinas sem preço de venda vigente. */
      unpricedDoses: Doses,
    })
    .nullable(),
  management: z.object({
    /** Giro no período: saídas / estoque físico médio (início e fim do período). */
    turnover: Decimal1.nullable(),
    /** Cobertura do disponível total pela saída média diária total. */
    coverageDays: Decimal1.nullable(),
    /** Vacinas com ruptura prevista em até 15 dias (ou já sem disponível e com saída). */
    ruptureSoon: Doses,
    topOutflow: z.array(StockCenterOutflowSchema),
    bottomOutflow: z.array(StockCenterOutflowSchema),
    noMovement: Doses,
    pendingPurchaseOrders: Doses,
    pendingPurchaseDoses: Doses,
    pendingTransfers: Doses,
    lossDoses: z.number().int(),
    /** Perdas / (aplicações + perdas) × 100 no período. */
    lossIndexPct: Decimal1.nullable(),
  }),
});
export type StockCenterKpis = z.infer<typeof StockCenterKpisSchema>;

export const StockCenterBandSchema = z.object({
  band: StockExpiryBandSchema,
  doses: Doses,
  lots: Doses,
  costValue: Money.nullable(),
  saleValue: Money.nullable(),
});

export const StockCenterUnitSchema = z.object({
  unitId: UuidSchema,
  unitName: z.string(),
  physical: Doses,
  available: Doses,
  reserved: Doses,
  quarantine: Doses,
  expired: Doses,
  outflowDoses: z.number().int(),
  lossDoses: z.number().int(),
  turnover: Decimal1.nullable(),
  /** Vacinas em falta, críticas ou baixas na unidade. */
  needsRestock: Doses,
  costValue: Money.nullable(),
  saleValue: Money.nullable(),
});

/** `GET /stock/center` (`stock.read`): painel, tabela por unidade × vacina, faixas de validade e comparativo. */
export const StockWorkspaceSchema = z.object({
  units: z.array(z.object({ id: UuidSchema, name: z.string() })),
  catalog: z.array(z.object({ id: UuidSchema, name: z.string() })),
  products: z.array(
    z.object({
      id: UuidSchema,
      vaccineId: UuidSchema,
      manufacturer: z.string(),
      tradeName: z.string(),
      gtin: z.string().nullable(),
      codes: z.array(z.string()),
      dosesPerVial: Doses,
      vialsPerPack: Doses,
    }),
  ),
  lots: z.array(
    z.object({
      unitId: UuidSchema,
      lot: StockLotRefSchema,
      physical: Doses,
      available: Doses,
      reserved: Doses,
      quarantine: Doses,
      expired: Doses,
      daysToExpiry: z.number().int(),
      /** (0.67.0) O custo é a média do CNPJ; `unknownCostDoses` são as doses do lote sem custo, fora do valor. */
      money: z
        .object({ costValue: Money.nullable(), unitCost: UnitPriceValueSchema.nullable(), unknownCostDoses: Doses })
        .nullable(),
    }),
  ),
  pending: z.array(
    z.object({
      id: UuidSchema,
      unitId: UuidSchema,
      vaccineId: UuidSchema,
      lotNumber: z.string().nullable(),
      expiresOn: IsoDateSchema.nullable(),
      daysToExpiry: z.number().int().nullable(),
      doses: Doses,
      money: z.object({ costValue: Money.nullable() }).nullable(),
    }),
  ),
});
export type StockWorkspace = z.infer<typeof StockWorkspaceSchema>;

export const StockCenterSchema = z
  .object({
    scope: StockCenterScopeSchema,
    workspace: StockWorkspaceSchema.optional(),
    kpis: StockCenterKpisSchema,
    /** Uma linha por unidade × vacina com saldo, mínimo, trânsito, pedido ou saída no período. */
    rows: z.array(StockCenterRowSchema),
    /** Na visão consolidada, uma linha por vacina somando as unidades (`unitId` nulo); vazia numa unidade só. */
    vaccines: z.array(StockCenterRowSchema),
    expiryBands: z.array(StockCenterBandSchema),
    units: z.array(StockCenterUnitSchema),
  })
  .meta({ id: 'StockCenter' });
export type StockCenter = z.infer<typeof StockCenterSchema>;

// ---------------------------------------------------------------- lotes e vencimentos

export const StockCenterLotsQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  vaccineId: z.uuid().optional(),
  band: StockExpiryBandSchema.optional(),
  periodDays: StockCenterPeriodSchema.default(STOCK_CENTER_DEFAULT_PERIOD),
});
export type StockCenterLotsQuery = z.input<typeof StockCenterLotsQuerySchema>;
export type StockCenterLotsQueryParsed = z.output<typeof StockCenterLotsQuerySchema>;

export const STOCK_LOT_ORIGINS = ['receipt', 'opening', 'transfer', 'unknown'] as const;
export const StockLotOriginKindSchema = z.enum(STOCK_LOT_ORIGINS);
export type StockLotOriginKind = z.infer<typeof StockLotOriginKindSchema>;
export const STOCK_LOT_ORIGIN_LABELS: Record<StockLotOriginKind, string> = {
  receipt: 'Nota fiscal',
  opening: 'Saldo inicial',
  transfer: 'Transferência',
  unknown: 'Sem origem registrada',
};

export const StockCenterLotSchema = z
  .object({
    unitId: UuidSchema,
    unitName: z.string(),
    lot: StockLotRefSchema,
    band: StockExpiryBandSchema,
    daysToExpiry: z.number().int(),
    physical: Doses,
    available: Doses,
    reserved: Doses,
    quarantine: Doses,
    expired: Doses,
    /** Origens dos bloqueios ativos no lote nesta unidade. */
    blockOrigins: z.array(StockBlockOriginSchema),
    origin: z.object({
      kind: StockLotOriginKindSchema,
      receiptId: UuidSchema.nullable(),
      supplierId: UuidSchema.nullable(),
      supplierName: z.string().nullable(),
      invoiceNumber: z.string().nullable(),
      accessKey: z.string().nullable(),
      issuedOn: IsoDateSchema.nullable(),
      receivedAt: IsoDateTimeSchema.nullable(),
      receivedBy: z.string().nullable(),
    }),
    /** Somas do livro-razão do lote nesta unidade, em doses. */
    ledger: z.object({
      received: z.number().int(),
      applied: z.number().int(),
      transferredOut: z.number().int(),
      transferredIn: z.number().int(),
      lost: z.number().int(),
      adjusted: z.number().int(),
      returned: z.number().int(),
    }),
    monthlyOutflow: Decimal1,
    /** Doses com risco de vencer antes do uso (saída média e FEFO). */
    riskDoses: Doses,
    money: z
      .object({
        /** (0.67.0) A média do produto no CNPJ da unidade; nula quando nenhuma dose do lote tem custo. */
        unitCost: UnitPriceValueSchema.nullable(),
        costValue: Money.nullable(),
        /** (0.67.0) Doses do lote sem custo conhecido, fora dos valores de custo. */
        unknownCostDoses: Doses,
        saleValue: Money.nullable(),
        riskValue: Money.nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'StockCenterLot' });
export type StockCenterLot = z.infer<typeof StockCenterLotSchema>;

/** `GET /stock/center/lots` (`stock.read`): lotes com dose física, em ordem de validade (FEFO). */
export const StockCenterLotListSchema = listOf(StockCenterLotSchema)
  .extend({ financial: z.boolean() })
  .meta({ id: 'StockCenterLotList' });
export type StockCenterLotList = z.infer<typeof StockCenterLotListSchema>;
