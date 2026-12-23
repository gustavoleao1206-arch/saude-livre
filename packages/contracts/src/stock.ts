import { z } from 'zod';
import { CnpjSchema, CnpjValueSchema } from './br.js';
import { GtinSchema, TemperatureSchema } from './catalog.js';
import {
  ActiveStatusSchema,
  booleanQuery,
  cleanMultilineText,
  cleanText,
  CursorQuerySchema,
  draftText,
  hasNoDuplicates,
  IsoDateTimeSchema,
  listOf,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { ConsumableRefSchema } from './consumables.js';
import { MoneySchema, MoneyValueSchema, UnitPriceSchema, UnitPriceValueSchema } from './money.js';
import {
  CommercialUnitSchema,
  LotNumberSchema,
  NfeAccessKeySchema,
  NfeAccessKeyValueSchema,
  nfeKeyMismatch,
} from './nfe.js';
import { IsoDateSchema } from './patients.js';
import { PurchaseOrderStatusSchema } from './purchases.js';

/*
 * Estoque de vacinas (M04, 0.4.0). Saldo SEMPRE em doses, por unidade × lote, igual à soma do
 * livro-razão (`stock_movements`, só inclusão). Ver `.ai/architecture/M03-M04-suprimentos-estoque.md`
 * (2.4) e ADR-0010. Toda rota que cria movimento, pedido, contagem ou leitura exige `Idempotency-Key`.
 */

// ---------------------------------------------------------------- domínios

export const STOCK_MOVEMENT_KINDS = [
  'entry',
  'opening',
  'adjust_in',
  'reversal',
  'return_to_supplier',
  'loss',
  'adjust_out',
  'block',
  'unblock',
  'reserve',
  'release',
  'consume',
  'transfer_out',
  'transfer_in',
  // (0.8.0, ADR-0013) Estorno de aplicação: devolve ao lote a dose do consumo apontado (+1).
  'application_reversal',
] as const;
export const StockMovementKindSchema = z.enum(STOCK_MOVEMENT_KINDS, { error: 'Selecione o tipo' });
export type StockMovementKind = z.infer<typeof StockMovementKindSchema>;
export const STOCK_MOVEMENT_KIND_LABELS: Record<StockMovementKind, string> = {
  entry: 'Entrada por nota',
  opening: 'Saldo inicial',
  adjust_in: 'Ajuste de inventário (sobra)',
  reversal: 'Estorno de recebimento',
  return_to_supplier: 'Devolução ao fornecedor',
  loss: 'Perda',
  adjust_out: 'Ajuste de inventário (falta)',
  block: 'Bloqueio',
  unblock: 'Desbloqueio',
  reserve: 'Reserva',
  release: 'Liberação de reserva',
  consume: 'Aplicação',
  transfer_out: 'Transferência enviada',
  transfer_in: 'Transferência recebida',
  application_reversal: 'Estorno de aplicação',
};

/**
 * Sinal de cada coluna do saldo por tipo (2.4.7), o mesmo do CHECK do banco:
 * `+` positivo, `-` negativo, `0` zero, `+0` positivo ou zero, `-0` negativo ou zero.
 */
export const STOCK_MOVEMENT_SIGNS: Record<StockMovementKind, { onHand: string; reserved: string; blocked: string }> = {
  entry: { onHand: '+', reserved: '0', blocked: '+0' },
  opening: { onHand: '+', reserved: '0', blocked: '+0' },
  adjust_in: { onHand: '+', reserved: '0', blocked: '+0' },
  reversal: { onHand: '-', reserved: '0', blocked: '-0' },
  return_to_supplier: { onHand: '-', reserved: '0', blocked: '-0' },
  loss: { onHand: '-', reserved: '0', blocked: '-0' },
  adjust_out: { onHand: '-', reserved: '0', blocked: '-0' },
  block: { onHand: '0', reserved: '0', blocked: '+' },
  unblock: { onHand: '0', reserved: '0', blocked: '-' },
  reserve: { onHand: '0', reserved: '+', blocked: '0' },
  release: { onHand: '0', reserved: '-', blocked: '0' },
  consume: { onHand: '-', reserved: '-0', blocked: '0' },
  transfer_out: { onHand: '-', reserved: '0', blocked: '0' },
  transfer_in: { onHand: '+', reserved: '0', blocked: '0' },
  application_reversal: { onHand: '+', reserved: '0', blocked: '0' },
};

export const STOCK_BLOCK_ORIGINS = [
  'manual',
  'arrival_temperature',
  'quarantine',
  'temperature_excursion',
  'recall',
  'pending_loss',
  /** (0.51.0, ADR-0045 etapa 2) Doses de lote vencido que não voltam ao disponível; termina só pelo descarte. */
  'expired',
] as const;
export const StockBlockOriginSchema = z.enum(STOCK_BLOCK_ORIGINS, { error: 'Selecione a origem' });
export type StockBlockOrigin = z.infer<typeof StockBlockOriginSchema>;
export const STOCK_BLOCK_ORIGIN_LABELS: Record<StockBlockOrigin, string> = {
  manual: 'Bloqueio manual',
  arrival_temperature: 'Chegou fora da faixa de temperatura',
  /**
   * (0.54.0, ADR-0045 etapa 4) Quarentena sanitária, sempre com o motivo (`quarantineReason`); libera só a avaliação
   * técnica. Antes (decisão 5, revogada em 23/11/2026) era a quarentena da licença do fornecedor, sem motivo.
   */
  quarantine: 'Quarentena sanitária',
  temperature_excursion: 'Excursão de temperatura',
  recall: 'Recolhimento',
  pending_loss: 'Perda aguardando aprovação',
  expired: 'Vencido, aguardando descarte',
};
/**
 * Quem termina cada bloqueio (2.4.9). `pending_loss` termina só pela decisão do pedido de perda; `expired` (0.51.0),
 * só pelo descarte (perda com o bloqueio).
 */
export const STOCK_BLOCK_RELEASE_PERMISSION: Record<StockBlockOrigin, string | null> = {
  manual: 'stock.block',
  arrival_temperature: 'stock.quality.release',
  quarantine: 'stock.quality.release',
  temperature_excursion: 'stock.quality.release',
  recall: 'stock.recall.manage',
  pending_loss: null,
  expired: null,
};

/**
 * (0.54.0, ADR-0045 etapa 4) Origens de qualidade: terminam só pela avaliação técnica (`POST /stock/blocks/:id/evaluations`,
 * `stock.quality.release`), nunca pela liberação simples. O sistema não decide sozinho que a dose continua boa.
 */
export const STOCK_EVALUATED_BLOCK_ORIGINS = ['quarantine', 'arrival_temperature', 'temperature_excursion'] as const;
export const isEvaluatedBlockOrigin = (origin: StockBlockOrigin): boolean =>
  (STOCK_EVALUATED_BLOCK_ORIGINS as readonly string[]).includes(origin);

/** (0.54.0, ADR-0045 etapa 4, seção 38) Motivo da quarentena sanitária. */
export const STOCK_QUARANTINE_REASONS = [
  'temperature_excursion',
  'suspected_compromise',
  'damage',
  'transport_problem',
  'receipt_divergence',
  'suspected_irregularity',
  'technical_determination',
  'other',
] as const;
export const StockQuarantineReasonSchema = z.enum(STOCK_QUARANTINE_REASONS, { error: 'Selecione o motivo' });
export type StockQuarantineReason = z.infer<typeof StockQuarantineReasonSchema>;
export const STOCK_QUARANTINE_REASON_LABELS: Record<StockQuarantineReason, string> = {
  temperature_excursion: 'Alteração de temperatura',
  suspected_compromise: 'Suspeita de comprometimento da vacina',
  damage: 'Avaria',
  transport_problem: 'Problema de transporte',
  receipt_divergence: 'Divergência de recebimento',
  suspected_irregularity: 'Suspeita de irregularidade',
  technical_determination: 'Determinação do responsável técnico',
  other: 'Outro motivo',
};

export const STOCK_LOSS_REASONS = [
  'expired',
  'broken',
  'temperature_excursion',
  'opened_vial_expired',
  'quality_deviation',
  'other',
  // (0.54.0, ADR-0045 etapa 4, seção 36)
  'damage',
  'conservation_failure',
  'transport_failure',
  'missing',
  'technical_loss',
  'authorized_disposal',
] as const;
export const StockLossReasonSchema = z.enum(STOCK_LOSS_REASONS, { error: 'Selecione o motivo' });
export type StockLossReason = z.infer<typeof StockLossReasonSchema>;
export const STOCK_LOSS_REASON_LABELS: Record<StockLossReason, string> = {
  expired: 'Vencimento',
  broken: 'Quebra',
  temperature_excursion: 'Alteração de temperatura',
  opened_vial_expired: 'Frasco aberto vencido (perda técnica)',
  quality_deviation: 'Desvio de qualidade',
  other: 'Outro motivo',
  damage: 'Avaria',
  conservation_failure: 'Falha de conservação',
  transport_failure: 'Falha de transporte',
  missing: 'Extravio',
  technical_loss: 'Perda técnica',
  authorized_disposal: 'Descarte autorizado',
};
/** (0.54.0) Perdas sem nada físico para destinar: não entram em descarte. */
export const STOCK_LOSS_REASONS_WITHOUT_DISPOSAL: readonly StockLossReason[] = ['missing'];

export const STOCK_REFUSAL_REASONS = ['damaged', 'temperature', 'divergence', 'expired', 'other'] as const;
export const StockRefusalReasonSchema = z.enum(STOCK_REFUSAL_REASONS, { error: 'Selecione o motivo' });
export type StockRefusalReason = z.infer<typeof StockRefusalReasonSchema>;
export const STOCK_REFUSAL_REASON_LABELS: Record<StockRefusalReason, string> = {
  damaged: 'Avaria',
  temperature: 'Temperatura fora da faixa',
  divergence: 'Divergência com a nota',
  expired: 'Vencida ou validade curta',
  other: 'Outro',
};

/** Decisão 6: perdas até 10 doses por lote × unidade × dia (somando perdas, descartes e estornos). */
export const STOCK_LOSS_AUTO_LIMIT_DOSES = 10;
/** Decisão 11: abaixo de 30 dias de validade, o recebimento exige confirmação. */
export const STOCK_SHORT_EXPIRY_DAYS = 30;
/** Alertas de validade próxima (dias). */
export const STOCK_EXPIRY_ALERT_DAYS = [30, 60, 90] as const;

// ---------------------------------------------------------------- lote e saldo

export const StockLotRefSchema = z
  .object({
    id: UuidSchema,
    lotNumber: z.string(),
    expiresOn: IsoDateSchema,
    manufacturedOn: IsoDateSchema.nullable(),
    product: z.object({
      id: UuidSchema,
      tradeName: z.string(),
      manufacturer: z.string(),
      vaccineId: UuidSchema,
      vaccineName: z.string(),
      dosesPerVial: z.number().int().min(1),
    }),
  })
  .meta({ id: 'StockLotRef' });
export type StockLotRef = z.infer<typeof StockLotRefSchema>;

export const StockBalanceSchema = z
  .object({
    unitId: UuidSchema,
    unitName: z.string(),
    lot: StockLotRefSchema,
    onHand: z.number().int().min(0),
    reserved: z.number().int().min(0),
    blocked: z.number().int().min(0),
    /** onHand − reserved − blocked; zero se vencido. */
    available: z.number().int().min(0),
    expired: z.boolean(),
    /** Dias até o vencimento no fuso da unidade (negativo se vencido). */
    daysToExpiry: z.number().int(),
    recallActive: z.boolean(),
  })
  .meta({ id: 'StockBalance' });
export type StockBalance = z.infer<typeof StockBalanceSchema>;

/** `GET /stock/balances` (`stock.read` na unidade): por lote, na ordem FEFO. */
export const StockBalanceListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  vaccineId: UuidSchema.optional(),
  productId: UuidSchema.optional(),
  /** Inclui lotes com saldo zero (histórico). */
  includeEmpty: booleanQuery().optional(),
  /** Só lotes que vencem em até N dias (inclui vencidos com saldo). */
  expiringWithinDays: z.coerce.number<number>().int().min(0).max(365).optional(),
});
export type StockBalanceListQuery = z.input<typeof StockBalanceListQuerySchema>;
export type StockBalanceListQueryParsed = z.output<typeof StockBalanceListQuerySchema>;

export const StockBalancePageSchema = pageOf(StockBalanceSchema).meta({ id: 'StockBalancePage' });
export type StockBalancePage = z.infer<typeof StockBalancePageSchema>;

/** `GET /stock/summary?unitId=` — por vacina, com o próximo lote do FEFO e o mínimo. */
export const StockVaccineSummarySchema = z
  .object({
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    onHand: z.number().int().min(0),
    reserved: z.number().int().min(0),
    blocked: z.number().int().min(0),
    available: z.number().int().min(0),
    minimumDoses: z.number().int().min(0).nullable(),
    belowMinimum: z.boolean(),
    nextFefoLot: StockLotRefSchema.nullable(),
    nearestExpiry: IsoDateSchema.nullable(),
    expiredWithBalance: z.number().int().min(0),
  })
  .meta({ id: 'StockVaccineSummary' });
export type StockVaccineSummary = z.infer<typeof StockVaccineSummarySchema>;
export const StockSummaryQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type StockSummaryQuery = z.input<typeof StockSummaryQuerySchema>;
export const StockSummaryListSchema = listOf(StockVaccineSummarySchema).meta({ id: 'StockSummaryList' });
export type StockSummaryList = z.infer<typeof StockSummaryListSchema>;

/**
 * `GET /stock/balances/network` (decisão 13): consolidado da rede por vacina, só leitura, para quem
 * tem `stock.read` num vínculo de REDE.
 */
export const StockNetworkSummarySchema = z
  .object({
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    onHand: z.number().int().min(0),
    available: z.number().int().min(0),
    blocked: z.number().int().min(0),
    units: z.array(
      z.object({
        unitId: UuidSchema,
        unitName: z.string(),
        onHand: z.number().int().min(0),
        available: z.number().int().min(0),
        blocked: z.number().int().min(0),
        belowMinimum: z.boolean(),
      }),
    ),
  })
  .meta({ id: 'StockNetworkSummary' });
export type StockNetworkSummary = z.infer<typeof StockNetworkSummarySchema>;
export const StockNetworkSummaryListSchema = listOf(StockNetworkSummarySchema).meta({
  id: 'StockNetworkSummaryList',
});
export type StockNetworkSummaryList = z.infer<typeof StockNetworkSummaryListSchema>;

// ---------------------------------------------------------------- livro-razão

export const StockMovementSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    lot: StockLotRefSchema,
    kind: StockMovementKindSchema,
    onHandDelta: z.number().int(),
    reservedDelta: z.number().int(),
    blockedDelta: z.number().int(),
    reason: z.string().nullable(),
    note: z.string().nullable(),
    receiptId: UuidSchema.nullable(),
    blockId: UuidSchema.nullable(),
    inventoryId: UuidSchema.nullable(),
    requestId: UuidSchema.nullable(),
    reversesId: UuidSchema.nullable(),
    recorded: PersonStampSchema,
  })
  .meta({ id: 'StockMovement' });
export type StockMovement = z.infer<typeof StockMovementSchema>;

export const StockMovementListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  lotId: UuidSchema.optional(),
  kind: StockMovementKindSchema.optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
}).refine((q) => !q.from || !q.to || q.from <= q.to, {
  path: ['to'],
  message: 'A data final deve ser igual ou posterior à inicial',
});
export type StockMovementListQuery = z.input<typeof StockMovementListQuerySchema>;
export type StockMovementListQueryParsed = z.output<typeof StockMovementListQuerySchema>;
export const StockMovementPageSchema = pageOf(StockMovementSchema).meta({ id: 'StockMovementPage' });
export type StockMovementPage = z.infer<typeof StockMovementPageSchema>;

// ---------------------------------------------------------------- recebimento (2.4.5)

const MoneyZero = MoneySchema.default('0');

export const AcquisitionCostPartsSchema = z.object({
  product: MoneySchema,
  discount: MoneyZero,
  freight: MoneyZero,
  insurance: MoneyZero,
  other: MoneyZero,
  ipi: MoneyZero,
  icmsSt: MoneyZero,
});

export const StockReceiptLotRequestSchema = z.object({
  lotNumber: LotNumberSchema,
  /** Validade "mês/ano" vira o último dia do mês (`expiryFromMonthYear`). */
  expiresOn: IsoDateSchema,
  manufacturedOn: nullableFormField(IsoDateSchema).default(null),
  doses: z.number({ error: 'Informe as doses' }).int().min(1).max(1_000_000),
  /**
   * (0.51.0, ADR-0045 etapa 2) Retido na conferência (embalagem danificada, dúvida com o fornecedor): as doses entram
   * bloqueadas ("Retido na conferência", liberado por quem tem `stock.block`). O recolhimento e a chegada fora da faixa
   * valem antes.
   */
  holdReason: nullableFormField(cleanMultilineText(3, 300)).default(null),
});

/** (0.51.0) Código do produto no fornecedor (`cProd` da NF-e). */
export const SupplierProductCodeSchema = z
  .string()
  .trim()
  .min(1, 'Informe o código do produto no fornecedor')
  .max(60, 'Use no máximo 60 caracteres')
  .regex(/^[\x21-\x7E]+(?: [\x21-\x7E]+)*$/, 'Use só letras, números e símbolos, sem acentos');

/** Lotes em um item da entrada. */
export const MAX_RECEIPT_LOTS = 20;

/**
 * (0.93.0, ADR-0070 §2.6) O que foi recusado na porta de um item, em doses. A quantidade e o custo do item continuam sendo
 * os da linha inteira da nota: a API separa o aceito.
 */
export const StockReceiptItemRefusalSchema = z.object({
  doses: z.number({ error: 'Informe as doses recusadas' }).int('Use um número inteiro').min(1).max(1_000_000),
  reason: StockRefusalReasonSchema,
  note: nullableFormField(cleanMultilineText(3, 500)).default(null),
});

export const StockReceiptItemRequestSchema = z.object({
  productId: z.uuid({ error: 'Selecione a apresentação' }),
  /** (0.68.0, ADR-0054) O item da nota (`nItem`), para ligar a entrada aos impostos dele. Nulo sem o XML. */
  invoiceItemNumber: z.number({ error: 'Item da nota inválido' }).int().min(1).max(9999).nullable().default(null),
  /**
   * (0.51.0, ADR-0045 etapa 2) Da nota: o código do produto no fornecedor (`cProd`), o GTIN (`cEAN`), o NCM e o CFOP.
   * Com o código, o recebimento ensina o vínculo código → apresentação daquele fornecedor (decisão 3 da etapa 2).
   */
  supplierCode: nullableFormField(SupplierProductCodeSchema).default(null),
  gtin: nullableFormField(GtinSchema).default(null),
  ncm: nullableFormField(z.string().regex(/^\d{8}$/, 'O NCM tem 8 dígitos')).default(null),
  cfop: nullableFormField(z.string().regex(/^\d{4}$/, 'O CFOP tem 4 dígitos')).default(null),
  /** Item de um pedido aprovado do mesmo fornecedor e unidade; nulo = sem pedido ou bonificação. */
  orderItemId: UuidSchema.nullable().default(null),
  commercialUnit: CommercialUnitSchema,
  quantity: z.number({ error: 'Informe a quantidade' }).int().min(1).max(1_000_000),
  /** Bonificação ou doação (decisão 10): custo zero, sem pedido. */
  isBonus: z.boolean().default(false),
  costs: AcquisitionCostPartsSchema,
  /**
   * A soma das doses dos lotes = quantidade × doses por unidade comercial − doses recusadas. Vazio só quando o item inteiro
   * foi recusado.
   */
  lots: z
    .array(StockReceiptLotRequestSchema)
    .max(MAX_RECEIPT_LOTS)
    .refine((lots) => hasNoDuplicates(lots.map((l) => l.lotNumber)), 'Cada lote aparece uma vez no item'),
  /** (0.93.0) Recusado na porta. Nulo: tudo foi aceito. */
  refusal: StockReceiptItemRefusalSchema.nullable().default(null),
  /** Confirma lote com validade abaixo de 30 dias (decisão 11). */
  confirmShortExpiry: z.boolean().default(false),
  /**
   * (0.93.0, ADR-0070 §2.5) Guardar o vínculo do código do fornecedor com esta apresentação para as próximas notas. Falso:
   * a escolha vale só para esta entrada, e o vínculo anterior fica como está.
   */
  rememberSupplierCode: z.boolean().default(true),
  /** (0.93.0) A descrição e a unidade como vieram na nota: servem para notar, na próxima, que o produto mudou. */
  invoiceDescription: nullableFormField(draftText(500)).default(null),
  invoiceUnit: nullableFormField(draftText(20)).default(null),
});

export const StockReceiptRefusalRequestSchema = z.object({
  productId: z.uuid({ error: 'Selecione a apresentação' }),
  commercialUnit: CommercialUnitSchema,
  quantity: z.number({ error: 'Informe a quantidade' }).int().min(1).max(1_000_000),
  reason: StockRefusalReasonSchema,
  note: nullableFormField(cleanMultilineText(3, 500)).default(null),
});

/**
 * (0.70.0, ADR-0054 §11) Insumo da nota. A embalagem da nota vira a unidade de controle do insumo (`quantity` ×
 * `unitsPerPackage`). O custo é o da linha inteira: o que foi recusado na porta sai na proporção. Sem pedido de compra.
 */
export const StockReceiptConsumableRequestSchema = z
  .object({
    consumableId: z.uuid({ error: 'Selecione o insumo' }),
    invoiceItemNumber: z.number({ error: 'Item da nota inválido' }).int().min(1).max(9999).nullable().default(null),
    supplierCode: nullableFormField(SupplierProductCodeSchema).default(null),
    gtin: nullableFormField(GtinSchema).default(null),
    ncm: nullableFormField(z.string().regex(/^\d{8}$/, 'O NCM tem 8 dígitos')).default(null),
    cfop: nullableFormField(z.string().regex(/^\d{4}$/, 'O CFOP tem 4 dígitos')).default(null),
    /** Como está na nota (2 caixas). */
    quantity: z.number({ error: 'Informe a quantidade' }).int('Use um número inteiro').min(1).max(1_000_000),
    /** Quantas unidades de controle vêm em cada uma (caixa com 100). */
    unitsPerPackage: z.number({ error: 'Informe quantas vêm em cada uma' }).int().min(1).max(100_000).default(1),
    /** Na unidade de controle. */
    refusedQuantity: z.number({ error: 'Informe a quantidade recusada' }).int().min(0).default(0),
    refusalReason: StockRefusalReasonSchema.nullable().default(null),
    refusalNote: nullableFormField(cleanMultilineText(3, 500)).default(null),
    isBonus: z.boolean().default(false),
    costs: AcquisitionCostPartsSchema,
    /** Só para consulta: o saldo do insumo não é separado por lote. */
    lotNumber: nullableFormField(LotNumberSchema).default(null),
    expiresOn: nullableFormField(IsoDateSchema).default(null),
  })
  .superRefine((v, ctx) => {
    const total = v.quantity * v.unitsPerPackage;
    if (total > 10_000_000)
      ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'A quantidade passa do limite' });
    if (v.refusedQuantity > total)
      ctx.addIssue({ code: 'custom', path: ['refusedQuantity'], message: 'Passa da quantidade da nota' });
    if (v.refusedQuantity > 0 && v.refusalReason === null)
      ctx.addIssue({ code: 'custom', path: ['refusalReason'], message: 'Selecione o motivo da recusa' });
  });

/**
 * Duplicata da nota (`cobr/dup` do XML; 4b): número, vencimento e valor. Viram as contas a pagar da nota,
 * "a conferir" pelo Financeiro; a resposta do recebimento não traz títulos nem valores financeiros (S20).
 */
export const StockReceiptInstallmentSchema = z
  .object({
    number: cleanText(1, 30),
    dueOn: IsoDateSchema,
    amount: MoneySchema.refine((v) => Number(v) > 0, 'O valor da duplicata precisa ser maior que zero'),
  })
  .meta({ id: 'StockReceiptInstallment' });
export type StockReceiptInstallment = z.input<typeof StockReceiptInstallmentSchema>;
export const MAX_RECEIPT_INSTALLMENTS = 120;
/** Vacinas em uma entrada; os insumos da mesma nota têm o mesmo limite, à parte. */
export const MAX_RECEIPT_LINES = 50;

/**
 * `POST /stock/receipts` (`stock.receive` na unidade). Uma transação: confere a chave, o emitente
 * (fornecedor) e o destinatário (CNPJ da unidade), cria ou reaproveita os lotes, grava as entradas
 * (bloqueadas quando chegam fora da faixa, de fornecedor em quarentena ou com recolhimento ativo) e
 * as recusas. Itens sem pedido (decisão 9) e bonificação ou doação (decisão 16) exigem `withoutOrderReason`.
 */
export const StockReceiptCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    supplierId: z.uuid({ error: 'Selecione o fornecedor' }),
    invoice: z.object({
      accessKey: NfeAccessKeySchema,
      number: z.number({ error: 'Informe o número da nota' }).int().min(1).max(999_999_999),
      series: z.number({ error: 'Informe a série' }).int().min(0).max(999),
      issuedOn: IsoDateSchema,
      issuerCnpj: CnpjSchema,
      recipientCnpj: CnpjSchema,
      total: MoneySchema,
    }),
    /** Obrigatória com vacina na nota; nula quando a nota só tem insumos (0.70.0). */
    arrivalTemperatureC: TemperatureSchema.nullable().default(null),
    storageEquipmentId: UuidSchema.nullable().default(null),
    withoutOrderReason: nullableFormField(cleanMultilineText(3, 500)).default(null),
    /**
     * (0.68.0, ADR-0054) Por que a compra entrou na Filial: obrigatório quando a empresa tem Matriz ativa na rede
     * (`branchPurchase` das opções do recebimento).
     */
    branchReason: nullableFormField(cleanMultilineText(3, 500)).default(null),
    /** As vacinas da nota. Vazio só quando ela traz apenas insumos (0.70.0). */
    items: z.array(StockReceiptItemRequestSchema).max(MAX_RECEIPT_LINES),
    refusals: z.array(StockReceiptRefusalRequestSchema).max(50).default([]),
    /** (0.70.0, ADR-0054 §11) Os insumos da mesma nota. */
    consumables: z.array(StockReceiptConsumableRequestSchema).max(MAX_RECEIPT_LINES).default([]),
    /**
     * (4b) Duplicatas da nota: uma conta a pagar por duplicata; sem duplicatas, uma com o total dos itens
     * aceitos e sem vencimento. A soma não passa do total da nota (tolerância de R$ 0,05).
     */
    installments: z
      .array(StockReceiptInstallmentSchema)
      .max(MAX_RECEIPT_INSTALLMENTS)
      .refine((list) => hasNoDuplicates(list.map((d) => d.number)), 'Cada duplicata aparece uma vez')
      .default([]),
    /**
     * (0.93.0, ADR-0070 §2.7) A conferência guardada que a pessoa viu. Se ela mudou depois disso, 409
     * `resource.version_conflict` e nada entra.
     */
    draft: z
      .object({ id: UuidSchema, version: z.number().int().min(1) })
      .nullable()
      .default(null),
  })
  .superRefine((v, ctx) => {
    const mismatch = nfeKeyMismatch(v.invoice.accessKey, v.invoice);
    if (mismatch) {
      ctx.addIssue({
        code: 'custom',
        path: ['invoice', mismatch],
        message: 'Não confere com a chave de acesso da nota',
      });
    }
    if (v.items.length + v.consumables.length === 0)
      ctx.addIssue({ code: 'custom', path: ['items'], message: 'Inclua ao menos um item' });
    if (v.items.length > 0 && v.arrivalTemperatureC === null)
      ctx.addIssue({ code: 'custom', path: ['arrivalTemperatureC'], message: 'Informe a temperatura de chegada' });
    v.items.forEach((item, i) => {
      if (item.isBonus && item.orderItemId !== null) {
        ctx.addIssue({ code: 'custom', path: ['items', i, 'orderItemId'], message: 'Bonificação não usa pedido' });
      }
      if (item.lots.length === 0 && item.refusal === null)
        ctx.addIssue({ code: 'custom', path: ['items', i, 'lots'], message: 'Informe ao menos um lote' });
    });
    // O item recusado por inteiro não entra: não precisa de pedido nem de justificativa.
    const entering = v.items.filter((item) => item.lots.length > 0);
    const withoutOrder = entering.some((item) => !item.isBonus && item.orderItemId === null);
    // Decisão 16 (13/11/2026): bonificação ou doação também exige a justificativa.
    const bonus = [...entering, ...v.consumables].some((item) => item.isBonus);
    if ((withoutOrder || bonus) && v.withoutOrderReason === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['withoutOrderReason'],
        message: withoutOrder
          ? 'Explique o recebimento sem pedido (ex.: urgência)'
          : 'Explique a bonificação ou doação (quem doou e por quê)',
      });
    }
  })
  .meta({ id: 'StockReceiptCreateRequest' });
export type StockReceiptCreateRequest = z.input<typeof StockReceiptCreateRequestSchema>;
export type StockReceiptCreateRequestParsed = z.output<typeof StockReceiptCreateRequestSchema>;

/**
 * `GET /stock/receipts/options?unitId=&issuerCnpj=` (`stock.receive` na unidade, 0.4.3). O que o
 * formulário de recebimento precisa sem `suppliers.read` nem `purchases.read` (o Aplicador recebe,
 * mas não lê fornecedores nem compras, 2.3): o fornecedor cujo CNPJ é o do emitente da NF-e e os
 * itens com saldo a receber dos pedidos desse fornecedor na unidade (situações que recebem). Sem o
 * contato do fornecedor (LGPD, minimização).
 */
export const StockReceiptOptionsQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  issuerCnpj: CnpjSchema,
});
export type StockReceiptOptionsQuery = z.input<typeof StockReceiptOptionsQuerySchema>;
export type StockReceiptOptionsQueryParsed = z.output<typeof StockReceiptOptionsQuerySchema>;

export const StockReceiptOrderItemOptionSchema = z.object({
  orderId: UuidSchema,
  orderNumber: z.number().int().min(1),
  orderStatus: PurchaseOrderStatusSchema,
  expectedOn: IsoDateSchema.nullable(),
  /** `orderItemId` do item do recebimento. */
  itemId: UuidSchema,
  productId: UuidSchema,
  vaccineName: z.string(),
  productName: z.string(),
  manufacturer: z.string(),
  /** Preço da embalagem no pedido para a comparação de preços. Nulo sem stock.costs.read na unidade. */
  packPrice: UnitPriceValueSchema.nullable(),
  dosesPerPack: z.number().int().min(1),
  doses: z.number().int().min(1),
  /** Doses já recebidas (recebimentos não estornados). */
  receivedDoses: z.number().int().min(0),
  /** `doses − receivedDoses`, sempre maior que zero (itens já completos não aparecem). */
  pendingDoses: z.number().int().min(1),
});
export type StockReceiptOrderItemOption = z.infer<typeof StockReceiptOrderItemOptionSchema>;

export const StockReceiptOptionsSchema = z
  .object({
    /** Fornecedor com o CNPJ do emitente; nulo = não cadastrado (cadastre antes de receber). */
    supplier: z
      .object({
        id: UuidSchema,
        name: z.string(),
        cnpj: CnpjValueSchema,
        /** Inativo recusa o recebimento (`supplier.inactive`). */
        status: ActiveStatusSchema,
      })
      .nullable(),
    /** Vazio quando o fornecedor não existe, está inativo ou não tem pedido a receber na unidade. */
    orderItems: z.array(StockReceiptOrderItemOptionSchema),
    /** (0.68.0) A unidade é de uma Filial com Matriz ativa na rede: avise e peça o motivo da compra. */
    branchPurchase: z.object({ headOfficeUnit: z.string() }).nullable(),
    /** (0.68.0) O emitente é um CNPJ da própria rede: a nota é de transferência, não de compra. */
    ownNote: z.boolean(),
  })
  .meta({ id: 'StockReceiptOptions' });
export type StockReceiptOptions = z.infer<typeof StockReceiptOptionsSchema>;

/** Total da nota, custos e variação ficam nulos sem stock.costs.read na unidade da entrada. */
export const StockReceiptSchema = z
  .object({
    id: UuidSchema,
    /** Sinal da confirmação de entrada. A rotina da agenda repetirá apenas as reservas devidas. */
    reservationSyncPending: z.boolean().optional(),
    unitId: UuidSchema,
    unitName: z.string(),
    supplier: z.object({ id: UuidSchema, name: z.string(), cnpj: CnpjValueSchema }),
    invoice: z.object({
      accessKey: NfeAccessKeyValueSchema,
      number: z.number().int(),
      series: z.number().int(),
      issuedOn: IsoDateSchema,
      issuerCnpj: CnpjValueSchema,
      recipientCnpj: CnpjValueSchema,
      total: MoneyValueSchema.nullable(),
    }),
    /** Nula quando a nota só trouxe insumos (0.70.0). */
    arrivalTemperatureC: z.number().nullable(),
    arrivalOutOfRange: z.boolean(),
    /**
     * Histórico: o fornecedor estava com a licença vencida no recebimento (decisão 5, revogada em
     * 23/11/2026, 0.13.1). Recebimentos novos vêm sempre com `false`.
     */
    quarantine: z.boolean(),
    withoutOrder: z.boolean(),
    withoutOrderReason: z.string().nullable(),
    /** (0.68.0) Motivo da compra lançada na Filial. */
    branchReason: z.string().nullable(),
    /** (0.68.0) O XML da nota está guardado. */
    xmlStored: z.boolean(),
    items: z.array(
      z.object({
        id: UuidSchema,
        productId: UuidSchema,
        productName: z.string(),
        vaccineName: z.string(),
        orderItemId: UuidSchema.nullable(),
        orderNumber: z.number().int().nullable(),
        /** (0.51.0) Da nota: código do produto no fornecedor, GTIN (14 dígitos), NCM e CFOP. */
        supplierCode: z.string().nullable(),
        gtin: z.string().nullable(),
        ncm: z.string().nullable(),
        cfop: z.string().nullable(),
        commercialUnit: CommercialUnitSchema,
        quantity: z.number().int(),
        dosesPerUnit: z.number().int(),
        doses: z.number().int(),
        isBonus: z.boolean(),
        acquisitionCost: MoneyValueSchema.nullable(),
        unitCostPerDose: UnitPriceValueSchema.nullable(),
        /** Variação sobre o preço aprovado, em % (alerta acima de 5%, decisão 8). */
        priceVariancePercent: z.number().nullable(),
        lots: z.array(z.object({ lot: StockLotRefSchema, doses: z.number().int(), blockedDoses: z.number().int() })),
      }),
    ),
    refusals: z.array(
      z.object({
        productId: UuidSchema,
        productName: z.string(),
        commercialUnit: CommercialUnitSchema,
        quantity: z.number().int(),
        reason: StockRefusalReasonSchema,
        note: z.string().nullable(),
        /** (0.93.0) O item da nota e as doses recusadas; nulos nas recusas sem ligação com um item. */
        invoiceItemNumber: z.number().int().nullable().optional(),
        doses: z.number().int().nullable().optional(),
      }),
    ),
    /** (0.70.0, ADR-0054 §11) Os insumos da nota. */
    consumables: z
      .array(
        z.object({
          id: UuidSchema,
          consumable: ConsumableRefSchema,
          supplierCode: z.string().nullable(),
          ncm: z.string().nullable(),
          cfop: z.string().nullable(),
          quantity: z.number().int(),
          unitsPerPackage: z.number().int(),
          /** Na unidade de controle: o que entrou no saldo e o que foi recusado na porta. */
          accepted: z.number().int(),
          refused: z.number().int(),
          refusalReason: StockRefusalReasonSchema.nullable(),
          refusalNote: z.string().nullable(),
          isBonus: z.boolean(),
          acquisitionCost: MoneyValueSchema.nullable(),
          unitCost: UnitPriceValueSchema.nullable(),
          lotNumber: z.string().nullable(),
          expiresOn: IsoDateSchema.nullable(),
        }),
      )
      .default([]),
    received: PersonStampSchema,
    /** Estorno aprovado (o recebimento não é apagado). */
    reversed: ReasonStampSchema.nullable(),
    /** Pedido de estorno ou devolução aguardando decisão. */
    pendingRequestId: UuidSchema.nullable(),
  })
  .meta({ id: 'StockReceipt' });
export type StockReceipt = z.infer<typeof StockReceiptSchema>;

export const StockReceiptListItemSchema = StockReceiptSchema.pick({
  id: true,
  unitId: true,
  unitName: true,
  supplier: true,
  arrivalOutOfRange: true,
  quarantine: true,
  withoutOrder: true,
  received: true,
  reversed: true,
})
  .extend({
    invoiceNumber: z.number().int(),
    invoiceTotal: MoneyValueSchema.nullable(),
    doses: z.number().int(),
    itemCount: z.number().int(),
    /** (0.70.0) Linhas de insumo da nota. */
    consumableCount: z.number().int().default(0),
  })
  .meta({ id: 'StockReceiptListItem' });
export type StockReceiptListItem = z.infer<typeof StockReceiptListItemSchema>;

export const StockReceiptListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  supplierId: UuidSchema.optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
  withoutOrder: booleanQuery().optional(),
});
export type StockReceiptListQuery = z.input<typeof StockReceiptListQuerySchema>;
export type StockReceiptListQueryParsed = z.output<typeof StockReceiptListQuerySchema>;
export const StockReceiptPageSchema = pageOf(StockReceiptListItemSchema).meta({ id: 'StockReceiptPage' });
export type StockReceiptPage = z.infer<typeof StockReceiptPageSchema>;

// ---------------------------------------------------------------- pedidos com controle duplo

/**
 * Operações que só valem depois da aprovação de OUTRA pessoa com `stock.adjust` na unidade
 * (2.4.6, 2.4.8, 2.4.14): estorno de recebimento, devolução, perda acima do limite, saldo inicial e
 * correção de validade de lote. Um recurso só (`/stock/requests`) para a fila de aprovação.
 */
export const STOCK_REQUEST_KINDS = [
  'receipt_reversal',
  'supplier_return',
  'loss',
  'opening',
  'lot_expiry_correction',
  // (0.57.0, ADR-0045) Completar um cadastro pendente do saldo inicial: o lote real de parte ou de todas as doses.
  'pending_completion',
] as const;
export const StockRequestKindSchema = z.enum(STOCK_REQUEST_KINDS, { error: 'Selecione o tipo' });
export type StockRequestKind = z.infer<typeof StockRequestKindSchema>;
export const STOCK_REQUEST_KIND_LABELS: Record<StockRequestKind, string> = {
  receipt_reversal: 'Estorno de recebimento',
  supplier_return: 'Devolução ao fornecedor',
  loss: 'Perda acima do limite',
  opening: 'Saldo inicial',
  lot_expiry_correction: 'Correção de validade do lote',
  pending_completion: 'Completar cadastro pendente',
};

export const STOCK_REQUEST_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const StockRequestStatusSchema = z.enum(STOCK_REQUEST_STATUSES);
export type StockRequestStatus = z.infer<typeof StockRequestStatusSchema>;
export const STOCK_REQUEST_STATUS_LABELS: Record<StockRequestStatus, string> = {
  pending: 'Aguardando aprovação',
  approved: 'Aprovado',
  rejected: 'Rejeitado',
};

export const StockRequestLineSchema = z.object({
  /** Nulo no saldo inicial de um lote novo (criado na aprovação). */
  lot: StockLotRefSchema.nullable(),
  productId: UuidSchema,
  lotNumber: z.string(),
  expiresOn: IsoDateSchema,
  doses: z.number().int().min(1),
  blockId: UuidSchema.nullable(),
  /** Somente na regularização com custo preenchido e para quem tem stock.costs.read na unidade. */
  documentedCost: z.object({ unitCostPerDose: UnitPriceValueSchema, reference: z.string() }).optional(),
});

/**
 * (0.57.0, ADR-0045) Linha pendente do saldo inicial, no pedido: a vacina sem a apresentação, com a descrição de origem
 * e o código do sistema antigo; o lote e a validade só quando se sabem (nada inventado). O custo não aparece no pedido.
 */
export const StockRequestPendingLineSchema = z.object({
  vaccine: z.object({ id: UuidSchema, name: z.string() }),
  sourceDescription: z.string(),
  legacyCode: z.string().nullable(),
  lotNumber: z.string().nullable(),
  expiresOn: IsoDateSchema.nullable(),
  doses: z.number().int().min(1),
  /** O registro pendente criado na aprovação (nulo antes dela ou na rejeição). */
  pendingItemId: UuidSchema.nullable(),
});
export type StockRequestPendingLine = z.infer<typeof StockRequestPendingLineSchema>;

export const StockRequestSchema = z
  .object({
    id: UuidSchema,
    kind: StockRequestKindSchema,
    status: StockRequestStatusSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    lines: z.array(StockRequestLineSchema),
    /** (0.70.0) Estorno de recebimento: os insumos da nota que saem junto. */
    consumables: z.array(z.object({ consumable: ConsumableRefSchema, quantity: z.number().int() })).default([]),
    reason: z.string(),
    lossReason: StockLossReasonSchema.nullable(),
    receiptId: UuidSchema.nullable(),
    /** Devolução: o fornecedor que recebe as doses (sem o contato), com ou sem recebimento vinculado (0.4.4). */
    supplier: z.object({ id: UuidSchema, name: z.string(), cnpj: CnpjValueSchema }).nullable(),
    returnInvoiceKey: NfeAccessKeyValueSchema.nullable(),
    newExpiresOn: IsoDateSchema.nullable(),
    /** (0.57.0) Saldo inicial: as linhas com cadastro pendente (vazio nos outros tipos). */
    pendingLines: z.array(StockRequestPendingLineSchema),
    /** (0.57.0) Completar cadastro pendente: o registro e as doses que ainda estão pendentes. */
    pendingItem: z
      .object({
        id: UuidSchema,
        vaccineName: z.string(),
        sourceDescription: z.string(),
        legacyCode: z.string().nullable(),
        dosesRemaining: z.number().int().min(0),
      })
      .nullable(),
    requested: PersonStampSchema,
    decided: ReasonStampSchema.nullable(),
    /** O usuário atual pode decidir agora (tem `stock.adjust` e não é quem pediu, salvo o saldo inicial na implantação: ADR-0045, adendo de 15/12). */
    canDecide: z.boolean(),
  })
  .meta({ id: 'StockRequest' });
export type StockRequest = z.infer<typeof StockRequestSchema>;

export const StockRequestListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  kind: StockRequestKindSchema.optional(),
  status: StockRequestStatusSchema.optional(),
  awaitingMyDecision: booleanQuery().optional(),
});
export type StockRequestListQuery = z.input<typeof StockRequestListQuerySchema>;
export type StockRequestListQueryParsed = z.output<typeof StockRequestListQuerySchema>;
export const StockRequestPageSchema = pageOf(StockRequestSchema).meta({ id: 'StockRequestPage' });
export type StockRequestPage = z.infer<typeof StockRequestPageSchema>;

const ReasonSchema = cleanMultilineText(3, 500);

/** Aprovar: motivo opcional. Rejeitar: motivo obrigatório. */
export const StockRequestDecisionRequestSchema = z
  .object({ reason: nullableFormField(ReasonSchema).default(null) })
  .meta({ id: 'StockRequestDecisionRequest' });
export type StockRequestDecisionRequest = z.input<typeof StockRequestDecisionRequestSchema>;
export const StockRequestRejectRequestSchema = z
  .object({ reason: ReasonSchema })
  .meta({ id: 'StockRequestRejectRequest' });
export type StockRequestRejectRequest = z.input<typeof StockRequestRejectRequestSchema>;

/** `POST /stock/receipts/:id/reversal` (`stock.receive`): pede o estorno de um recebimento lançado por engano. */
export const StockReceiptReversalRequestSchema = z
  .object({ reason: ReasonSchema })
  .meta({ id: 'StockReceiptReversalRequest' });
export type StockReceiptReversalRequest = z.input<typeof StockReceiptReversalRequestSchema>;

/** `POST /stock/returns` (`stock.receive`): devolução física ao fornecedor, com a NF de devolução. */
export const StockSupplierReturnRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    supplierId: z.uuid({ error: 'Selecione o fornecedor' }),
    receiptId: UuidSchema.nullable().default(null),
    returnInvoiceKey: NfeAccessKeySchema,
    reason: ReasonSchema,
    lines: z
      .array(
        z.object({
          lotId: z.uuid({ error: 'Selecione o lote' }),
          doses: z.number().int().min(1).max(1_000_000),
          /** Devolver doses de um bloqueio (ex.: chegou fora da faixa). */
          blockId: UuidSchema.nullable().default(null),
        }),
      )
      .min(1)
      .max(50),
  })
  .meta({ id: 'StockSupplierReturnRequest' });
export type StockSupplierReturnRequest = z.input<typeof StockSupplierReturnRequestSchema>;

/**
 * (0.57.0, ADR-0045) Linha com cadastro pendente no saldo inicial: a vacina do catálogo, sem a apresentação. O lote e a
 * validade são opcionais e só valem quando se sabem; a descrição de origem e o código do sistema antigo separam, por
 * exemplo, "Hepatite A adulto" e "Hepatite A infantil", que são a mesma vacina com apresentações diferentes.
 */
export const StockPendingOpeningLineSchema = z.object({
  vaccineId: z.uuid({ error: 'Selecione a vacina' }),
  sourceDescription: cleanText(2, 120),
  legacyCode: nullableFormField(cleanText(1, 40)).default(null),
  lotNumber: nullableFormField(LotNumberSchema).default(null),
  expiresOn: nullableFormField(IsoDateSchema).default(null),
  doses: z.number({ error: 'Informe as doses' }).int().min(1).max(1_000_000),
  unitCostPerDose: nullableFormField(UnitPriceSchema).default(null),
});

/**
 * `POST /stock/openings` (`stock.receive`): saldo inicial da implantação (e da migração do ERP, ★). (0.57.0) Além das
 * linhas completas, as linhas com cadastro pendente (`pendingLines`); ao menos uma linha no total.
 */
export const StockOpeningRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    reason: ReasonSchema,
    lines: z
      .array(
        z.object({
          productId: z.uuid({ error: 'Selecione a apresentação' }),
          lotNumber: LotNumberSchema,
          expiresOn: IsoDateSchema,
          manufacturedOn: nullableFormField(IsoDateSchema).default(null),
          doses: z.number().int().min(1).max(1_000_000),
          unitCostPerDose: nullableFormField(UnitPriceSchema).default(null),
        }),
      )
      .max(200)
      .default([]),
    pendingLines: z.array(StockPendingOpeningLineSchema).max(200).default([]),
  })
  .refine((v) => v.lines.length + v.pendingLines.length > 0, {
    message: 'Informe ao menos uma linha',
    path: ['lines'],
  })
  .meta({ id: 'StockOpeningRequest' });
export type StockOpeningRequest = z.input<typeof StockOpeningRequestSchema>;

/**
 * `POST /stock/pending-items/:id/completion` (`stock.receive`, 0.57.0, ADR-0045): pede, para outra pessoa com
 * `stock.adjust` aprovar, o lote real de parte ou de todas as doses de um cadastro pendente. A apresentação tem de ser da
 * mesma vacina; as doses somadas não passam das pendentes; o que sobrar continua pendente.
 */
export const StockPendingCompletionRequestSchema = z
  .object({
    reason: ReasonSchema,
    /** Saldo e versão do razão visto na prévia. Opcionais para compatibilidade com clientes antigos. */
    expectedDosesRemaining: z.number().int().positive().optional(),
    expectedMovementCount: z.number().int().positive().optional(),
    lines: z
      .array(
        z.object({
          productId: z.uuid({ error: 'Selecione a apresentação' }),
          lotNumber: LotNumberSchema,
          expiresOn: IsoDateSchema,
          manufacturedOn: nullableFormField(IsoDateSchema).default(null),
          doses: z.number({ error: 'Informe as doses' }).int().min(1).max(1_000_000),
          /** Só na falta de custo de origem e com documento. Nunca altera o restante da origem. */
          documentedCost: z.object({ unitCostPerDose: UnitPriceSchema, reference: cleanText(3, 120) }).optional(),
        }),
      )
      .min(1, { message: 'Informe ao menos um lote' })
      .max(20)
      .refine(
        (lines) => hasNoDuplicates(lines.map((l) => `${l.productId}:${l.lotNumber}`)),
        'O mesmo lote da mesma apresentação aparece duas vezes',
      ),
  })
  .meta({ id: 'StockPendingCompletionRequest' });
export type StockPendingCompletionRequest = z.input<typeof StockPendingCompletionRequestSchema>;

/** `POST /stock/lots/:id/expiry-correction` (`stock.receive`): validade digitada errada. */
export const StockLotExpiryCorrectionRequestSchema = z
  .object({ expiresOn: IsoDateSchema, reason: ReasonSchema })
  .meta({ id: 'StockLotExpiryCorrectionRequest' });
export type StockLotExpiryCorrectionRequest = z.input<typeof StockLotExpiryCorrectionRequestSchema>;

// ---------------------------------------------------------------- perdas (2.4.8)

/**
 * `POST /stock/losses` (`stock.loss`). Até o limite acumulado do dia, a perda é lançada; acima,
 * vira pedido de perda (doses bloqueadas, `pending_loss`) para outra pessoa aprovar.
 */
export const StockLossCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    lotId: z.uuid({ error: 'Selecione o lote' }),
    doses: z.number({ error: 'Informe as doses' }).int().min(1).max(1_000_000),
    reason: StockLossReasonSchema,
    note: nullableFormField(cleanMultilineText(3, 500)).default(null),
    /** Descarte de doses de um bloqueio (o descarte também conta no limite). */
    blockId: UuidSchema.nullable().default(null),
    /**
     * (0.40.0, ADR-0038) O frasco multidose aberto descartado: a perda o fecha. Sem ele, a perda com o motivo "Frasco
     * aberto vencido" fecha o frasco vencido mais antigo do lote na unidade.
     */
    openVialId: UuidSchema.nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.reason === 'other' && v.note === null) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'Descreva o motivo' });
    }
  })
  .meta({ id: 'StockLossCreateRequest' });
export type StockLossCreateRequest = z.input<typeof StockLossCreateRequestSchema>;

export const StockLossResultSchema = z
  .object({
    outcome: z.enum(['posted', 'pending_approval']),
    movementId: UuidSchema.nullable(),
    request: StockRequestSchema.nullable(),
  })
  .meta({ id: 'StockLossResult' });
export type StockLossResult = z.infer<typeof StockLossResultSchema>;

// ---------------------------------------------------------------- bloqueios e recolhimentos (2.4.9)

export const StockBlockSchema = z
  .object({
    id: UuidSchema,
    scope: z.enum(['unit', 'network']),
    unitId: UuidSchema,
    unitName: z.string(),
    lot: StockLotRefSchema,
    origin: StockBlockOriginSchema,
    reason: z.string(),
    dosesInitial: z.number().int().min(1),
    dosesRemaining: z.number().int().min(0),
    recallId: UuidSchema.nullable(),
    receiptId: UuidSchema.nullable(),
    /** (0.54.0) Motivo da quarentena sanitária (`origin = quarantine`); vazio nas outras origens e nas antigas. */
    quarantineReason: StockQuarantineReasonSchema.nullable(),
    /** (0.54.0) Equipamento e leitura de temperatura que causaram o bloqueio, quando informados. */
    equipmentId: UuidSchema.nullable(),
    readingId: UuidSchema.nullable(),
    /** (0.54.0) Bloqueio de qualidade ativo: termina só pela avaliação técnica. */
    awaitingEvaluation: z.boolean(),
    /** (0.54.0) Agendamentos cujas reservas este bloqueio liberou (detalhe em `GET /stock/blocks/:id`). */
    affectedAppointments: z.number().int().min(0),
    /** Criado pela rotina do vencido: `created.userId` vazio e o nome "Sistema". */
    created: PersonStampSchema,
    ended: PersonStampSchema.nullable(),
    /** O usuário atual pode liberar ou descartar (permissão da origem; nas de qualidade, pela avaliação). */
    canRelease: z.boolean(),
  })
  .meta({ id: 'StockBlock' });
export type StockBlock = z.infer<typeof StockBlockSchema>;

export const StockBlockListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  lotId: UuidSchema.optional(),
  origin: StockBlockOriginSchema.optional(),
  active: booleanQuery().optional(),
});
export type StockBlockListQuery = z.input<typeof StockBlockListQuerySchema>;
export type StockBlockListQueryParsed = z.output<typeof StockBlockListQuerySchema>;
export const StockBlockPageSchema = pageOf(StockBlockSchema).meta({ id: 'StockBlockPage' });
export type StockBlockPage = z.infer<typeof StockBlockPageSchema>;

/**
 * `POST /stock/blocks`: bloqueio manual, quarentena sanitária (0.54.0, com o motivo) ou excursão de temperatura, por
 * quem tem `stock.block` ou `stock.quality.release` na unidade. Bloquear é proteção: quem libera (pela avaliação técnica,
 * nas origens de qualidade) é só `stock.quality.release`.
 */
export const StockBlockCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    lotId: z.uuid({ error: 'Selecione o lote' }),
    doses: z.number({ error: 'Informe as doses' }).int().min(1).max(1_000_000),
    origin: z.enum(['manual', 'temperature_excursion', 'quarantine']).default('manual'),
    reason: ReasonSchema,
    quarantineReason: StockQuarantineReasonSchema.optional(),
    /** Equipamento (e leitura fora da faixa) que motivou o bloqueio: os dois da mesma unidade. */
    equipmentId: z.uuid({ error: 'Equipamento inválido' }).optional(),
    readingId: z.uuid({ error: 'Leitura inválida' }).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.origin === 'quarantine' && !v.quarantineReason) {
      ctx.addIssue({ code: 'custom', path: ['quarantineReason'], message: 'Selecione o motivo da quarentena' });
    }
    if (v.origin !== 'quarantine' && v.quarantineReason) {
      ctx.addIssue({ code: 'custom', path: ['quarantineReason'], message: 'O motivo é só da quarentena' });
    }
    if (v.readingId && !v.equipmentId) {
      ctx.addIssue({ code: 'custom', path: ['equipmentId'], message: 'Informe o equipamento da leitura' });
    }
  })
  .meta({ id: 'StockBlockCreateRequest' });
export type StockBlockCreateRequest = z.input<typeof StockBlockCreateRequestSchema>;

/** `POST /stock/blocks/:id/release`: devolve doses ao disponível (lote vencido nunca). */
export const StockBlockReleaseRequestSchema = z
  .object({ doses: z.number().int().min(1).max(1_000_000), note: ReasonSchema })
  .meta({ id: 'StockBlockReleaseRequest' });
export type StockBlockReleaseRequest = z.input<typeof StockBlockReleaseRequestSchema>;

export const StockRecallSchema = z
  .object({
    id: UuidSchema,
    vaccineId: UuidSchema.nullable(),
    vaccineName: z.string().nullable(),
    manufacturer: z.string().nullable(),
    lotNumber: z.string(),
    reason: z.string(),
    active: z.boolean(),
    /** Saldos bloqueados por este recolhimento (unidades × lotes). */
    affectedBalances: z.number().int().min(0),
    created: PersonStampSchema,
    ended: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'StockRecall' });
export type StockRecall = z.infer<typeof StockRecallSchema>;

export const StockRecallListQuerySchema = CursorQuerySchema.extend({ active: booleanQuery().optional() });
export type StockRecallListQuery = z.input<typeof StockRecallListQuerySchema>;
export type StockRecallListQueryParsed = z.output<typeof StockRecallListQuerySchema>;
export const StockRecallPageSchema = pageOf(StockRecallSchema).meta({ id: 'StockRecallPage' });
export type StockRecallPage = z.infer<typeof StockRecallPageSchema>;

/** `POST /stock/recalls` (`stock.recall.manage`, rede): vale para saldos atuais e entradas futuras. */
export const StockRecallCreateRequestSchema = z
  .object({
    vaccineId: UuidSchema.nullable().default(null),
    manufacturer: nullableFormField(cleanText(2, 120)).default(null),
    lotNumber: LotNumberSchema,
    reason: ReasonSchema,
  })
  .refine((v) => v.vaccineId !== null || v.manufacturer !== null, {
    path: ['vaccineId'],
    message: 'Informe a vacina ou o fabricante do lote',
  })
  .meta({ id: 'StockRecallCreateRequest' });
export type StockRecallCreateRequest = z.input<typeof StockRecallCreateRequestSchema>;

export const StockRecallEndRequestSchema = z.object({ reason: ReasonSchema }).meta({ id: 'StockRecallEndRequest' });
export type StockRecallEndRequest = z.input<typeof StockRecallEndRequestSchema>;

// ---------------------------------------------------------------- inventário (2.4.10)

/** (0.40.0, ADR-0038) `closed`: a conferência do dia em que tudo bateu fecha sozinha, sem ajuste a aprovar. */
export const STOCK_INVENTORY_STATUSES = ['open', 'submitted', 'approved', 'closed', 'cancelled'] as const;
export const StockInventoryStatusSchema = z.enum(STOCK_INVENTORY_STATUSES);
export type StockInventoryStatus = z.infer<typeof StockInventoryStatusSchema>;
export const STOCK_INVENTORY_STATUS_LABELS: Record<StockInventoryStatus, string> = {
  open: 'Em contagem',
  submitted: 'Aguardando aprovação',
  approved: 'Aprovado',
  closed: 'Conferido sem diferença',
  cancelled: 'Cancelado',
};

/**
 * (0.40.0, ADR-0038) `full`: o inventário de sempre. `daily`: a conferência do dia, que exige contar os lotes do dia
 * (`dayLots`) e fecha sozinha quando tudo bate.
 */
export const STOCK_INVENTORY_SCOPES = ['full', 'daily'] as const;
export const StockInventoryScopeSchema = z.enum(STOCK_INVENTORY_SCOPES, { error: 'Selecione o tipo de contagem' });
export type StockInventoryScope = z.infer<typeof StockInventoryScopeSchema>;
export const STOCK_INVENTORY_SCOPE_LABELS: Record<StockInventoryScope, string> = {
  full: 'Inventário completo',
  daily: 'Conferência do dia',
};

/**
 * Contagem cega (decisão 15): enquanto o inventário está aberto, `expectedDoses` e `difference` vêm
 * nulos para todos. Depois de submetido, aparecem para quem tem `stock.adjust`.
 */
export const StockInventoryCountSchema = z.object({
  id: UuidSchema,
  lot: StockLotRefSchema,
  countedDoses: z.number().int().min(0),
  expectedDoses: z.number().int().min(0).nullable(),
  difference: z.number().int().nullable(),
  /** Lote achado na contagem que não estava no saldo. */
  foundLot: z.boolean(),
  counted: PersonStampSchema,
  /**
   * (0.40.0, ADR-0038) Pista da falta: as aplicações registradas deste lote, na unidade, no dia do inventário. Nulo
   * quando o esperado não é revelado.
   */
  dayApplications: z.number().int().min(0).nullable(),
});

/** (0.57.0, ADR-0045) Contagem de um cadastro pendente no inventário. */
export const StockInventoryPendingCountSchema = z.object({
  id: UuidSchema,
  pendingItem: z.object({
    id: UuidSchema,
    vaccineName: z.string(),
    sourceDescription: z.string(),
    legacyCode: z.string().nullable(),
    lotNumber: z.string().nullable(),
    expiresOn: IsoDateSchema.nullable(),
  }),
  countedDoses: z.number().int().min(0),
  expectedDoses: z.number().int().min(0).nullable(),
  difference: z.number().int().nullable(),
  counted: PersonStampSchema,
});

export const StockInventorySchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    status: StockInventoryStatusSchema,
    /** (0.40.0) Inventário completo ou conferência do dia. */
    scope: StockInventoryScopeSchema,
    /** (0.40.0) O dia do inventário no fuso da unidade (o da abertura). */
    day: IsoDateSchema,
    /**
     * (0.40.0) Na conferência do dia, os lotes que precisam de contagem: movimento físico no dia ou frasco multidose
     * aberto na unidade. Calculados na hora; vazio no inventário completo.
     */
    dayLots: z.array(UuidSchema),
    counts: z.array(StockInventoryCountSchema),
    /** Lotes com saldo na unidade ainda sem contagem (só a quantidade, para não revelar o esperado). */
    uncountedLots: z.number().int().min(0),
    /** (0.57.0, ADR-0045) As contagens dos cadastros pendentes (mesma regra de revelar o esperado). */
    pendingCounts: z.array(StockInventoryPendingCountSchema),
    /** (0.57.0) Cadastros pendentes da unidade ainda sem contagem. */
    uncountedPendingItems: z.number().int().min(0),
    opened: PersonStampSchema,
    submitted: PersonStampSchema.nullable(),
    approved: PersonStampSchema.nullable(),
    cancelled: ReasonStampSchema.nullable(),
    /** Tem `stock.adjust` e não contou nenhuma linha, salvo ao zerar o saldo inicial na implantação (ADR-0045, adendo de 20/12). */
    canApprove: z.boolean(),
    version: z.number().int().min(1),
  })
  .meta({ id: 'StockInventory' });
export type StockInventory = z.infer<typeof StockInventorySchema>;

export const StockInventoryListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  status: StockInventoryStatusSchema.optional(),
  scope: StockInventoryScopeSchema.optional(),
});
export type StockInventoryListQuery = z.input<typeof StockInventoryListQuerySchema>;
export type StockInventoryListQueryParsed = z.output<typeof StockInventoryListQuerySchema>;
export const StockInventoryPageSchema = pageOf(StockInventorySchema.omit({ counts: true, pendingCounts: true })).meta({
  id: 'StockInventoryPage',
});
export type StockInventoryPage = z.infer<typeof StockInventoryPageSchema>;

export const StockInventoryCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    /** (0.40.0) Sem o campo, o inventário completo. */
    scope: StockInventoryScopeSchema.default('full'),
  })
  .meta({ id: 'StockInventoryCreateRequest' });
export type StockInventoryCreateRequest = z.input<typeof StockInventoryCreateRequestSchema>;

/** `PUT /stock/inventories/:id/counts` (`stock.count`): grava ou substitui a contagem de cada lote. */
export const StockInventoryCountsRequestSchema = z
  .object({
    version: VersionSchema,
    counts: z
      .array(
        z.union([
          z.object({
            lotId: z.uuid({ error: 'Selecione o lote' }),
            countedDoses: z.number().int().min(0).max(1_000_000),
          }),
          z.object({
            newLot: z.object({
              productId: z.uuid({ error: 'Selecione a apresentação' }),
              lotNumber: LotNumberSchema,
              expiresOn: IsoDateSchema,
            }),
            countedDoses: z.number().int().min(1).max(1_000_000),
          }),
          // (0.57.0, ADR-0045) A contagem de um cadastro pendente da unidade (zero encerra o pendente na aprovação).
          z.object({
            pendingItemId: z.uuid({ error: 'Selecione o cadastro pendente' }),
            countedDoses: z.number().int().min(0).max(1_000_000),
          }),
        ]),
      )
      .min(1)
      .max(500),
  })
  .meta({ id: 'StockInventoryCountsRequest' });
export type StockInventoryCountsRequest = z.input<typeof StockInventoryCountsRequestSchema>;

export const StockInventoryCancelRequestSchema = z
  .object({ version: VersionSchema, reason: ReasonSchema })
  .meta({ id: 'StockInventoryCancelRequest' });
export type StockInventoryCancelRequest = z.input<typeof StockInventoryCancelRequestSchema>;

// ---------------------------------------------------------------- estoque mínimo (decisão 12)

export const StockMinimumSchema = z
  .object({
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    minDoses: z.number().int().min(0).nullable(),
    /** (0.50.0, ADR-0045) Estoque ideal e máximo da unidade; nulos = não definidos. */
    idealDoses: z.number().int().min(0).nullable(),
    maxDoses: z.number().int().min(0).nullable(),
  })
  .meta({ id: 'StockMinimum' });
export type StockMinimum = z.infer<typeof StockMinimumSchema>;
export const StockMinimumListSchema = listOf(StockMinimumSchema).meta({ id: 'StockMinimumList' });
export type StockMinimumList = z.infer<typeof StockMinimumListSchema>;

/** `PUT /stock/minimums` (`stock.settings.manage`): substitui os mínimos da unidade. */
export const StockMinimumsUpdateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    minimums: z
      .array(
        z
          .object({
            vaccineId: z.uuid(),
            minDoses: z.number().int().min(0).max(1_000_000),
            // (0.50.0, ADR-0045) Ideal e máximo, opcionais: mínimo <= ideal <= máximo.
            idealDoses: z.number().int().min(0).max(1_000_000).nullable().default(null),
            maxDoses: z.number().int().min(0).max(1_000_000).nullable().default(null),
          })
          .refine((i) => i.idealDoses === null || i.idealDoses >= i.minDoses, {
            message: 'O ideal não pode ficar abaixo do mínimo',
            path: ['idealDoses'],
          })
          .refine((i) => i.maxDoses === null || i.maxDoses >= Math.max(i.minDoses, i.idealDoses ?? 0), {
            message: 'O máximo não pode ficar abaixo do mínimo nem do ideal',
            path: ['maxDoses'],
          }),
      )
      .max(500)
      .refine((items) => hasNoDuplicates(items.map((i) => i.vaccineId)), 'Cada vacina aparece uma vez'),
  })
  .meta({ id: 'StockMinimumsUpdateRequest' });
export type StockMinimumsUpdateRequest = z.input<typeof StockMinimumsUpdateRequestSchema>;

// ---------------------------------------------------------------- cadeia de frio (2.4.13, decisão 3)

export const COLD_EQUIPMENT_KINDS = ['refrigerator', 'freezer', 'cold_box', 'other'] as const;
export const ColdEquipmentKindSchema = z.enum(COLD_EQUIPMENT_KINDS, { error: 'Selecione o tipo' });
export type ColdEquipmentKind = z.infer<typeof ColdEquipmentKindSchema>;
export const COLD_EQUIPMENT_KIND_LABELS: Record<ColdEquipmentKind, string> = {
  refrigerator: 'Câmara ou geladeira de vacinas',
  freezer: 'Freezer',
  cold_box: 'Caixa térmica',
  other: 'Outro',
};

/** (0.54.0, ADR-0045 etapa 4, seção 37) Energia de reserva do equipamento. */
export const COLD_EQUIPMENT_BACKUP_POWER = ['none', 'ups', 'generator', 'battery', 'other'] as const;
export const ColdEquipmentBackupPowerSchema = z.enum(COLD_EQUIPMENT_BACKUP_POWER, {
  error: 'Selecione a energia de reserva',
});
export type ColdEquipmentBackupPower = z.infer<typeof ColdEquipmentBackupPowerSchema>;
export const COLD_EQUIPMENT_BACKUP_POWER_LABELS: Record<ColdEquipmentBackupPower, string> = {
  none: 'Nenhuma',
  ups: 'Nobreak',
  generator: 'Gerador',
  battery: 'Bateria própria',
  other: 'Outra',
};

/** Decisão 3: leitura no início e no fim do expediente (horários a confirmar pelo responsável técnico). */
export const COLD_CHAIN_READING_SLOTS = ['start_of_day', 'end_of_day'] as const;
/** Uma leitura pode ser registrada até 24 h depois da medição. */
export const TEMPERATURE_READING_MAX_DELAY_HOURS = 24;

export const TemperatureReadingSchema = z
  .object({
    id: UuidSchema,
    equipmentId: UuidSchema,
    currentC: z.number(),
    minC: z.number().nullable(),
    maxC: z.number().nullable(),
    /** Faixa do equipamento copiada na leitura. */
    rangeMinC: z.number(),
    rangeMaxC: z.number(),
    outOfRange: z.boolean(),
    measuredAt: IsoDateTimeSchema,
    recorded: PersonStampSchema,
    /** Esta leitura corrige outra (a errada continua no histórico). */
    correctsId: UuidSchema.nullable(),
    correctionReason: z.string().nullable(),
    /** Foi corrigida por uma leitura posterior. */
    correctedById: UuidSchema.nullable(),
    /**
     * Decisão 18 (0.4.5): correção de uma leitura fora da faixa, ainda sem a confirmação de outra
     * pessoa com `stock.quality.release`. Enquanto estiver pendente, o alerta de temperatura continua.
     */
    awaitingConfirmation: z.boolean(),
    confirmed: PersonStampSchema.nullable(),
  })
  .meta({ id: 'TemperatureReading' });
export type TemperatureReading = z.infer<typeof TemperatureReadingSchema>;

export const ColdEquipmentSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    name: z.string(),
    kind: ColdEquipmentKindSchema,
    minC: z.number(),
    maxC: z.number(),
    /** Já tem leitura: a faixa não muda mais (cadastre outro equipamento). */
    locked: z.boolean(),
    status: z.enum(['active', 'inactive']),
    lastReading: TemperatureReadingSchema.nullable(),
    /** Sem leitura no horário esperado (decisão 3). */
    readingLate: z.boolean(),
    version: z.number().int().min(1),
    // (0.54.0, ADR-0045 etapa 4, seção 37) Cadastro completo; todos opcionais.
    manufacturer: z.string().nullable(),
    model: z.string().nullable(),
    serialNumber: z.string().nullable(),
    /** Capacidade em litros, texto decimal ("280" ou "280.5"). */
    capacityLiters: z.string().nullable(),
    location: z.string().nullable(),
    installedOn: IsoDateSchema.nullable(),
    technicalResponsible: z.string().nullable(),
    backupPower: ColdEquipmentBackupPowerSchema.nullable(),
    contingencyPlan: z.string().nullable(),
    /** Próximas datas pelas últimas ocorrências de calibração e manutenção; vencidas geram alerta. */
    nextCalibrationOn: IsoDateSchema.nullable(),
    nextMaintenanceOn: IsoDateSchema.nullable(),
    calibrationDue: z.boolean(),
    maintenanceDue: z.boolean(),
    /** Lotes guardados neste equipamento com doses em mãos. */
    lotsStored: z.number().int().min(0),
    /** Sem sensor ligado: as leituras são registradas pela equipe (nunca "tempo real"). */
    monitoring: z.literal('manual'),
  })
  .meta({ id: 'ColdEquipment' });
export type ColdEquipment = z.infer<typeof ColdEquipmentSchema>;

export const ColdEquipmentListQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  status: z.enum(['active', 'inactive']).optional(),
});
export type ColdEquipmentListQuery = z.input<typeof ColdEquipmentListQuerySchema>;
export const ColdEquipmentListSchema = listOf(ColdEquipmentSchema).meta({ id: 'ColdEquipmentList' });
export type ColdEquipmentList = z.infer<typeof ColdEquipmentListSchema>;

const checkRange = (v: { minC?: number; maxC?: number }, ctx: z.RefinementCtx) => {
  if (v.minC !== undefined && v.maxC !== undefined && v.minC >= v.maxC) {
    ctx.addIssue({ code: 'custom', path: ['maxC'], message: 'A máxima deve ser maior que a mínima' });
  }
};

/** Capacidade em litros (até 99.999,9). */
const CapacitySchema = z
  .string()
  .trim()
  .regex(/^\d{1,5}(\.\d)?$/, { error: 'Capacidade em litros, como 280 ou 280.5' });
/** (0.54.0) Campos do cadastro completo do equipamento: no formulário, vazio vira `null`. */
const equipmentRegisterShape = {
  manufacturer: nullableFormField(cleanText(2, 80)).optional(),
  model: nullableFormField(cleanText(1, 80)).optional(),
  serialNumber: nullableFormField(cleanText(1, 60)).optional(),
  capacityLiters: nullableFormField(CapacitySchema).optional(),
  location: nullableFormField(cleanText(2, 120)).optional(),
  installedOn: IsoDateSchema.nullable().optional(),
  technicalResponsible: nullableFormField(cleanText(2, 120)).optional(),
  backupPower: ColdEquipmentBackupPowerSchema.nullable().optional(),
  contingencyPlan: nullableFormField(cleanMultilineText(3, 2000)).optional(),
};

export const ColdEquipmentCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    name: cleanText(2, 80),
    kind: ColdEquipmentKindSchema,
    minC: TemperatureSchema.default(2),
    maxC: TemperatureSchema.default(8),
    ...equipmentRegisterShape,
  })
  .superRefine(checkRange)
  .meta({ id: 'ColdEquipmentCreateRequest' });
export type ColdEquipmentCreateRequest = z.input<typeof ColdEquipmentCreateRequestSchema>;

export const ColdEquipmentUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    name: cleanText(2, 80).optional(),
    kind: ColdEquipmentKindSchema.optional(),
    minC: TemperatureSchema.optional(),
    maxC: TemperatureSchema.optional(),
    ...equipmentRegisterShape,
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .superRefine(checkRange)
  .meta({ id: 'ColdEquipmentUpdateRequest' });
export type ColdEquipmentUpdateRequest = z.input<typeof ColdEquipmentUpdateRequestSchema>;

const readingShape = {
  currentC: TemperatureSchema,
  minC: TemperatureSchema.nullable().default(null),
  maxC: TemperatureSchema.nullable().default(null),
  /** Horário da medição (até 24 h antes do registro; nunca no futuro). */
  measuredAt: IsoDateTimeSchema,
};

const checkReading = (v: { currentC: number; minC: number | null; maxC: number | null }, ctx: z.RefinementCtx) => {
  if (v.minC !== null && v.minC > v.currentC) {
    ctx.addIssue({ code: 'custom', path: ['minC'], message: 'A mínima não pode passar da atual' });
  }
  if (v.maxC !== null && v.maxC < v.currentC) {
    ctx.addIssue({ code: 'custom', path: ['maxC'], message: 'A máxima não pode ficar abaixo da atual' });
  }
};

export const TemperatureReadingCreateRequestSchema = z
  .object(readingShape)
  .superRefine(checkReading)
  .meta({ id: 'TemperatureReadingCreateRequest' });
export type TemperatureReadingCreateRequest = z.input<typeof TemperatureReadingCreateRequestSchema>;

export const TemperatureReadingCorrectionRequestSchema = z
  .object({ ...readingShape, reason: ReasonSchema })
  .superRefine(checkReading)
  .meta({ id: 'TemperatureReadingCorrectionRequest' });
export type TemperatureReadingCorrectionRequest = z.input<typeof TemperatureReadingCorrectionRequestSchema>;

export const TemperatureReadingListQuerySchema = CursorQuerySchema.extend({
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
  outOfRange: booleanQuery().optional(),
});
export type TemperatureReadingListQuery = z.input<typeof TemperatureReadingListQuerySchema>;
export type TemperatureReadingListQueryParsed = z.output<typeof TemperatureReadingListQuerySchema>;
export const TemperatureReadingPageSchema = pageOf(TemperatureReadingSchema).meta({ id: 'TemperatureReadingPage' });
export type TemperatureReadingPage = z.infer<typeof TemperatureReadingPageSchema>;

// ---------------------------------------------------------------- alertas (2.1.13)

export const STOCK_ALERT_KINDS = [
  'lot_expiring',
  'lot_expired_with_balance',
  'below_minimum',
  'recall_active',
  'temperature_out_of_range',
  'temperature_reading_late',
  'purchase_awaiting_approval',
  'receipt_without_order',
  'receipt_price_above_order',
  'stock_request_pending',
  'ledger_divergence',
  // M07a (0.13.0, ADR-0018): doses agendadas nos próximos 7 dias sem estoque para reservar.
  'appointment_doses_unreserved',
  // M10a (0.27.0, ADR-0024): transferência chegando para a unidade e diferença a resolver.
  'transfer_to_receive',
  'transfer_discrepancy',
  // (0.40.0, ADR-0038) Conferência do estoque físico.
  'inventory_awaiting_approval',
  'daily_check_pending',
  'inventory_overdue',
  'open_vial_expired',
  // (0.54.0, ADR-0045 etapa 4) Gestão sanitária.
  'quarantine_awaiting_evaluation',
  'equipment_service_due',
  // (0.55.0, ADR-0045 etapa 5) Central de alertas.
  'out_of_stock',
  'rupture_forecast',
  'above_maximum',
  'package_coverage_gap',
  'purchase_overdue',
  'acquisition_cost_increase',
  'margin_below_target',
  'no_movement',
  'reservation_inconsistent',
  // (0.57.0, ADR-0045) Doses do saldo inicial com cadastro pendente (sem apresentação, lote ou validade).
  'registration_pending',
] as const;
export const StockAlertKindSchema = z.enum(STOCK_ALERT_KINDS);
export type StockAlertKind = z.infer<typeof StockAlertKindSchema>;
export const STOCK_ALERT_KIND_LABELS: Record<StockAlertKind, string> = {
  lot_expiring: 'Lote perto do vencimento',
  lot_expired_with_balance: 'Lote vencido com saldo',
  below_minimum: 'Abaixo do estoque mínimo',
  recall_active: 'Lote em recolhimento',
  temperature_out_of_range: 'Temperatura fora da faixa',
  temperature_reading_late: 'Registro de temperatura atrasado',
  purchase_awaiting_approval: 'Pedido de compra aguardando aprovação',
  receipt_without_order: 'Recebimento sem pedido',
  receipt_price_above_order: 'Preço da nota acima do pedido',
  stock_request_pending: 'Pedido aguardando aprovação no estoque',
  ledger_divergence: 'Saldo divergente do livro-razão',
  appointment_doses_unreserved: 'Doses agendadas sem estoque para reservar',
  transfer_to_receive: 'Transferência a receber',
  transfer_discrepancy: 'Transferência com diferença a resolver',
  inventory_awaiting_approval: 'Contagem do estoque aguardando aprovação',
  daily_check_pending: 'Conferência do estoque do dia pendente',
  inventory_overdue: 'Inventário completo atrasado',
  open_vial_expired: 'Frasco multidose aberto vencido',
  quarantine_awaiting_evaluation: 'Quarentena aguardando avaliação técnica',
  equipment_service_due: 'Calibração ou manutenção do equipamento vencida',
  out_of_stock: 'Estoque zerado',
  rupture_forecast: 'Previsão de ruptura',
  above_maximum: 'Estoque acima do máximo',
  package_coverage_gap: 'Pacotes sem cobertura de estoque',
  purchase_overdue: 'Compra atrasada',
  acquisition_cost_increase: 'Aumento do custo de compra',
  margin_below_target: 'Margem abaixo da meta',
  no_movement: 'Vacina sem movimentação',
  reservation_inconsistent: 'Reservas inconsistentes',
  registration_pending: 'Cadastro pendente',
};

/**
 * (0.55.0, ADR-0045 etapa 5) Prioridade do alerta: crítico, alto, médio e informativo (seção 40). A regra da rede
 * (`stock_alert_rules`) pode mudar a prioridade, menos nos tipos travados.
 */
export const STOCK_ALERT_PRIORITIES = ['critical', 'high', 'medium', 'info'] as const;
export const StockAlertPrioritySchema = z.enum(STOCK_ALERT_PRIORITIES, { error: 'Selecione a prioridade' });
export type StockAlertPriority = z.infer<typeof StockAlertPrioritySchema>;
export const STOCK_ALERT_PRIORITY_LABELS: Record<StockAlertPriority, string> = {
  critical: 'Crítico',
  high: 'Alto',
  medium: 'Médio',
  info: 'Informativo',
};
/** A gravidade antiga (central de avisos, M14) derivada da prioridade: alto e médio são "aviso". */
export function stockAlertSeverityOf(priority: StockAlertPriority): 'info' | 'warning' | 'critical' {
  return priority === 'critical' ? 'critical' : priority === 'info' ? 'info' : 'warning';
}
/** Chave do alerta (sem duplicata): o tipo, a unidade e o registro. */
export function stockAlertKeyOf(kind: StockAlertKind, unitId: string | null, entityId: string): string {
  return `${kind}:${unitId ?? 'rede'}:${entityId}`;
}

export const StockAlertSchema = z
  .object({
    kind: StockAlertKindSchema,
    /** Derivada de `priority` desde 0.55.0 (`stockAlertSeverityOf`). */
    severity: z.enum(['info', 'warning', 'critical']),
    /** (0.55.0) Prioridade pela regra da rede. */
    priority: StockAlertPrioritySchema,
    /** (0.55.0) `stockAlertKeyOf(kind, unitId, entityId)`: uma só por chave na lista. */
    key: z.string(),
    unitId: UuidSchema.nullable(),
    unitName: z.string().nullable(),
    /** Texto pt-BR pronto (sem dado pessoal). */
    message: z.string(),
    entityType: z.enum([
      'lot',
      'vaccine',
      'recall',
      'supplier',
      'cold_equipment',
      'purchase_order',
      'receipt',
      'stock_request',
      'balance',
      'stock_transfer',
      // (0.40.0) A contagem, o frasco aberto e a própria unidade (o aviso que não aponta uma entidade).
      'stock_inventory',
      'stock_open_vial',
      'unit',
      // (0.54.0) O bloqueio em quarentena.
      'stock_block',
      // (0.57.0) O cadastro pendente do saldo inicial (divergência do razão do pendente).
      'stock_pending_item',
    ]),
    entityId: UuidSchema,
    dueOn: IsoDateSchema.nullable(),
    /**
     * (0.55.0) A vacina do alerta, nos alertas por vacina (abaixo do mínimo, zerado, acima do máximo, previsão de
     * ruptura, pacotes sem cobertura, sem saída, margem e doses agendadas sem reserva). Igual a `entityId` quando
     * `entityType` é `vaccine`; a chave (`key`) é que separa as unidades.
     */
    vaccineId: UuidSchema.nullable().optional(),
  })
  .meta({ id: 'StockAlert' });
export type StockAlert = z.infer<typeof StockAlertSchema>;

/** `GET /stock/alerts` (`stock.read`): filtrados pelas permissões (licença só com `suppliers.read`). */
export const StockAlertListQuerySchema = z.object({ unitId: UuidSchema.optional() });
export type StockAlertListQuery = z.input<typeof StockAlertListQuerySchema>;
export const StockAlertListSchema = listOf(StockAlertSchema).meta({ id: 'StockAlertList' });
export type StockAlertList = z.infer<typeof StockAlertListSchema>;

// ---------------------------------------------------------------- frasco multidose aberto (0.40.0, ADR-0038)

/** `used_up`: todas as doses usadas. "Vencido" não é situação: é `open` com `expiresAt` no passado (`expired`). */
export const STOCK_OPEN_VIAL_STATUSES = ['open', 'used_up', 'discarded'] as const;
export const StockOpenVialStatusSchema = z.enum(STOCK_OPEN_VIAL_STATUSES);
export type StockOpenVialStatus = z.infer<typeof StockOpenVialStatusSchema>;
export const STOCK_OPEN_VIAL_STATUS_LABELS: Record<StockOpenVialStatus, string> = {
  open: 'Aberto',
  used_up: 'Doses usadas',
  discarded: 'Descartado',
};
/**
 * Quem fechou o frasco descartado: a perda lançada (ou o pedido de perda) ou a aprovação de um inventário. (0.90.0,
 * ADR-0068) `not_opened`: ninguém abriu este frasco; a dose que constava nele era de outro lote, e o registro foi corrigido.
 */
export const STOCK_OPEN_VIAL_CLOSE_REASONS = ['loss', 'inventory', 'not_opened'] as const;
export const StockOpenVialCloseReasonSchema = z.enum(STOCK_OPEN_VIAL_CLOSE_REASONS);
export type StockOpenVialCloseReason = z.infer<typeof StockOpenVialCloseReasonSchema>;

export const StockOpenVialSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    lot: StockLotRefSchema,
    status: StockOpenVialStatusSchema,
    /** Copiadas da apresentação na abertura. */
    dosesPerVial: z.number().int().min(2),
    openVialHours: z.number().int().min(1),
    dosesUsed: z.number().int().min(0),
    /** As que restam no frasco, limitadas ao saldo físico do lote na unidade (0 quando fechado). */
    remainingDoses: z.number().int().min(0),
    opened: PersonStampSchema,
    expiresAt: IsoDateTimeSchema,
    /** Aberto e com o prazo depois de aberto vencido. */
    expired: z.boolean(),
    closedAt: IsoDateTimeSchema.nullable(),
    closeReason: StockOpenVialCloseReasonSchema.nullable(),
  })
  .meta({ id: 'StockOpenVial' });
export type StockOpenVial = z.infer<typeof StockOpenVialSchema>;

/** `GET /stock/open-vials` (`stock.read`): os frascos abertos (padrão) ou de outra situação, na ordem da abertura. */
export const StockOpenVialListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  status: StockOpenVialStatusSchema.default('open'),
});
export type StockOpenVialListQuery = z.input<typeof StockOpenVialListQuerySchema>;
export type StockOpenVialListQueryParsed = z.output<typeof StockOpenVialListQuerySchema>;
export const StockOpenVialPageSchema = pageOf(StockOpenVialSchema).meta({ id: 'StockOpenVialPage' });
export type StockOpenVialPage = z.infer<typeof StockOpenVialPageSchema>;
