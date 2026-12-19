import { z } from 'zod';
import { CatalogNameSchema, GtinSchema } from './catalog.js';
import {
  ActiveStatusSchema,
  cleanMultilineText,
  CursorQuerySchema,
  hasNoDuplicates,
  IsoDateTimeSchema,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { MoneyValueSchema, UnitPriceSchema, UnitPriceValueSchema } from './money.js';
import { itemTaxInputShape, itemTaxValueShape } from './tax-catalog.js';

/*
 * (0.70.0, ADR-0054 §11) Insumos: o que a clínica compra e gasta e não é vacina (seringa, agulha, luva, caixa de descarte).
 * Cadastro e razão próprios, sem lote e sem reserva. O saldo é por unidade, na unidade de controle do insumo; o custo é a
 * média ponderada móvel por CNPJ, gravada em cada saída, como nas vacinas (ADR-0053).
 */

// ---------------------------------------------------------------- domínios

export const CONSUMABLE_CATEGORIES = ['application', 'ppe', 'cold_chain', 'waste', 'cleaning', 'other'] as const;
export const ConsumableCategorySchema = z.enum(CONSUMABLE_CATEGORIES, { error: 'Selecione a categoria' });
export type ConsumableCategory = z.infer<typeof ConsumableCategorySchema>;
export const CONSUMABLE_CATEGORY_LABELS: Record<ConsumableCategory, string> = {
  application: 'Aplicação (seringa, agulha, algodão)',
  ppe: 'Proteção individual (luva, máscara)',
  cold_chain: 'Conservação e transporte',
  waste: 'Descarte de resíduos',
  cleaning: 'Limpeza e desinfecção',
  other: 'Outros',
};

/** A unidade em que o insumo é contado e gasto. A embalagem da nota vira esta unidade no recebimento. */
export const CONSUMABLE_UNITS = ['unit', 'pair', 'pack', 'box', 'roll', 'bottle'] as const;
export const ConsumableUnitSchema = z.enum(CONSUMABLE_UNITS, { error: 'Selecione a unidade de controle' });
export type ConsumableUnit = z.infer<typeof ConsumableUnitSchema>;
export const CONSUMABLE_UNIT_LABELS: Record<ConsumableUnit, string> = {
  unit: 'Unidade',
  pair: 'Par',
  pack: 'Pacote',
  box: 'Caixa',
  roll: 'Rolo',
  bottle: 'Frasco',
};
const UNIT_WORDS: Record<ConsumableUnit, readonly [string, string]> = {
  unit: ['unidade', 'unidades'],
  pair: ['par', 'pares'],
  pack: ['pacote', 'pacotes'],
  box: ['caixa', 'caixas'],
  roll: ['rolo', 'rolos'],
  bottle: ['frasco', 'frascos'],
};
/** "1 unidade", "1.200 unidades". */
export const consumableQuantityText = (quantity: number, unit: ConsumableUnit): string =>
  `${new Intl.NumberFormat('pt-BR').format(quantity)} ${UNIT_WORDS[unit][Math.abs(quantity) === 1 ? 0 : 1]}`;

export const CONSUMABLE_MOVEMENT_KINDS = [
  'entry',
  'opening',
  'consumption',
  'loss',
  'count_in',
  'count_out',
  // (0.71.0, ADR-0054 §12) Transferência entre unidades.
  'transfer_out',
  'transfer_in',
  'reversal',
] as const;
export const ConsumableMovementKindSchema = z.enum(CONSUMABLE_MOVEMENT_KINDS, { error: 'Selecione o tipo' });
export type ConsumableMovementKind = z.infer<typeof ConsumableMovementKindSchema>;
export const CONSUMABLE_MOVEMENT_KIND_LABELS: Record<ConsumableMovementKind, string> = {
  entry: 'Entrada por nota',
  opening: 'Saldo inicial',
  consumption: 'Uso',
  loss: 'Perda',
  count_in: 'Contagem (sobra)',
  count_out: 'Contagem (falta, conta como uso)',
  transfer_out: 'Saída por transferência',
  transfer_in: 'Entrada por transferência',
  reversal: 'Estorno',
};

// ---------------------------------------------------------------- cadastro da rede

export const ConsumableRefSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  category: ConsumableCategorySchema,
  unit: ConsumableUnitSchema,
});
export type ConsumableRef = z.infer<typeof ConsumableRefSchema>;

export const ConsumableSchema = ConsumableRefSchema.extend({
  gtin: z.string().nullable(),
  ...itemTaxValueShape,
  status: ActiveStatusSchema,
  /** Já tem movimento: a unidade de controle não muda mais. */
  locked: z.boolean(),
  version: VersionSchema,
}).meta({ id: 'Consumable' });
export type Consumable = z.infer<typeof ConsumableSchema>;

export const ConsumableCreateRequestSchema = z
  .object({
    name: CatalogNameSchema,
    category: ConsumableCategorySchema,
    unit: ConsumableUnitSchema,
    gtin: nullableFormField(GtinSchema).default(null),
    ncm: itemTaxInputShape.ncm.default(null),
    cest: itemTaxInputShape.cest.default(null),
    taxClassCode: itemTaxInputShape.taxClassCode.default(null),
  })
  .meta({ id: 'ConsumableCreateRequest' });
export type ConsumableCreateRequest = z.input<typeof ConsumableCreateRequestSchema>;

export const ConsumableUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    name: CatalogNameSchema.optional(),
    category: ConsumableCategorySchema.optional(),
    /** Só enquanto `locked` for falso (`consumable.unit_locked`). */
    unit: ConsumableUnitSchema.optional(),
    gtin: nullableFormField(GtinSchema).optional(),
    ncm: itemTaxInputShape.ncm.optional(),
    cest: itemTaxInputShape.cest.optional(),
    taxClassCode: itemTaxInputShape.taxClassCode.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .meta({ id: 'ConsumableUpdateRequest' });
export type ConsumableUpdateRequest = z.input<typeof ConsumableUpdateRequestSchema>;

export const ConsumableListQuerySchema = CursorQuerySchema.extend({
  category: ConsumableCategorySchema.optional(),
  status: ActiveStatusSchema.optional(),
  /** Nome ou GTIN. */
  q: searchText(100).optional(),
});
export type ConsumableListQuery = z.input<typeof ConsumableListQuerySchema>;
export type ConsumableListQueryParsed = z.output<typeof ConsumableListQuerySchema>;
export const ConsumablePageSchema = pageOf(ConsumableSchema).meta({ id: 'ConsumablePage' });
export type ConsumablePage = z.infer<typeof ConsumablePageSchema>;

// ---------------------------------------------------------------- saldo e movimentos da unidade

const Quantity = z.number({ error: 'Informe a quantidade' }).int('Use um número inteiro').max(10_000_000);

export const ConsumableStockQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type ConsumableStockQuery = z.infer<typeof ConsumableStockQuerySchema>;

/** `GET /stock/consumables` (`stock.read`): os insumos ativos e os inativos que ainda têm saldo na unidade. */
export const ConsumableStockSchema = z
  .object({
    items: z.array(
      z.object({
        consumable: ConsumableRefSchema.extend({ status: ActiveStatusSchema }),
        onHand: z.number().int().nonnegative(),
        /** A média do CNPJ; nula sem saldo com custo ou sem `stock.costs.read`. */
        averageCost: UnitPriceValueSchema.nullable(),
        /** O saldo da unidade pela média; nulo sem `stock.costs.read`. */
        value: MoneyValueSchema.nullable(),
        /** Nunca teve movimento nesta unidade: aceita saldo inicial. */
        canOpen: z.boolean(),
        lastMovementAt: IsoDateTimeSchema.nullable(),
      }),
    ),
    /** O valor do saldo da unidade; nulo sem `stock.costs.read`. */
    totalValue: MoneyValueSchema.nullable(),
  })
  .meta({ id: 'ConsumableStock' });
export type ConsumableStock = z.infer<typeof ConsumableStockSchema>;

export const ConsumableMovementSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    consumable: ConsumableRefSchema,
    kind: ConsumableMovementKindSchema,
    /** Com sinal: entrada positiva, saída negativa. */
    quantity: z.number().int(),
    unitCost: UnitPriceValueSchema.nullable(),
    totalCost: MoneyValueSchema.nullable(),
    reason: z.string().nullable(),
    /** A entrada por nota: o recebimento. */
    receipt: z.object({ id: UuidSchema, invoiceNumber: z.number().int() }).nullable(),
    /** (0.71.0) A transferência que levou, trouxe ou devolveu o insumo. */
    transfer: z.object({ id: UuidSchema, number: z.number().int() }).nullable(),
    recorded: PersonStampSchema,
    /** Já foi estornado. */
    reversed: z.boolean(),
    /** A pessoa pode estornar este lançamento. Nota e transferência são desfeitas pelo próprio documento. */
    canReverse: z.boolean(),
  })
  .meta({ id: 'ConsumableMovement' });
export type ConsumableMovement = z.infer<typeof ConsumableMovementSchema>;

export const ConsumableMovementListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  consumableId: UuidSchema.optional(),
  kind: ConsumableMovementKindSchema.optional(),
});
export type ConsumableMovementListQuery = z.input<typeof ConsumableMovementListQuerySchema>;
export type ConsumableMovementListQueryParsed = z.output<typeof ConsumableMovementListQuerySchema>;
export const ConsumableMovementPageSchema = pageOf(ConsumableMovementSchema).meta({ id: 'ConsumableMovementPage' });
export type ConsumableMovementPage = z.infer<typeof ConsumableMovementPageSchema>;

const consumableId = z.uuid({ error: 'Selecione o insumo' });
const lines = <T extends z.ZodType<{ consumableId: string }>>(line: T) =>
  z
    .array(line)
    .min(1, 'Inclua ao menos um insumo')
    .max(100)
    .refine((list) => hasNoDuplicates(list.map((l) => l.consumableId)), 'Cada insumo aparece uma vez');
const Reason = cleanMultilineText(3, 300);

/** `POST /stock/consumables/outputs` (`stock.loss`): uso ou perda. A perda pede o motivo. */
export const ConsumableOutputRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    kind: z.enum(['consumption', 'loss'], { error: 'Selecione uso ou perda' }),
    reason: nullableFormField(Reason).default(null),
    lines: lines(z.object({ consumableId, quantity: Quantity.min(1, 'Informe ao menos 1') })),
  })
  .refine((v) => v.kind !== 'loss' || v.reason !== null, { path: ['reason'], message: 'Explique a perda' })
  .meta({ id: 'ConsumableOutputRequest' });
export type ConsumableOutputRequest = z.input<typeof ConsumableOutputRequestSchema>;
export type ConsumableOutputRequestParsed = z.output<typeof ConsumableOutputRequestSchema>;

/** `POST /stock/consumables/openings` (`stock.receive`): o que já estava na unidade. Uma vez por insumo. */
export const ConsumableOpeningRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    reason: Reason,
    lines: lines(
      z.object({ consumableId, quantity: Quantity.min(1, 'Informe ao menos 1'), unitCost: UnitPriceSchema }),
    ),
  })
  .meta({ id: 'ConsumableOpeningRequest' });
export type ConsumableOpeningRequest = z.input<typeof ConsumableOpeningRequestSchema>;
export type ConsumableOpeningRequestParsed = z.output<typeof ConsumableOpeningRequestSchema>;

/**
 * `POST /stock/consumables/counts` (`stock.count`): o que foi contado. A falta sai como uso do período, e a sobra entra pela
 * média. `expected` é o saldo que a tela mostrou: se ele mudou, a contagem é recusada (`consumable.count_changed`).
 */
export const ConsumableCountRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    reason: nullableFormField(Reason).default(null),
    lines: lines(z.object({ consumableId, counted: Quantity.min(0), expected: Quantity.min(0) })),
  })
  .meta({ id: 'ConsumableCountRequest' });
export type ConsumableCountRequest = z.input<typeof ConsumableCountRequestSchema>;
export type ConsumableCountRequestParsed = z.output<typeof ConsumableCountRequestSchema>;

/** `POST /stock/consumables/movements/:id/reverse` (`stock.adjust`). */
export const ConsumableReverseRequestSchema = z.object({ reason: Reason }).meta({ id: 'ConsumableReverseRequest' });
export type ConsumableReverseRequest = z.input<typeof ConsumableReverseRequestSchema>;

/** O resultado de uma operação: os lançamentos feitos (a contagem igual ao saldo não lança nada). */
export const ConsumableMovementsSchema = z
  .object({ items: z.array(ConsumableMovementSchema) })
  .meta({ id: 'ConsumableMovements' });
export type ConsumableMovements = z.infer<typeof ConsumableMovementsSchema>;

// ---------------------------------------------------------------- recebimento

/**
 * A conta de um insumo na nota: o total na unidade de controle, o que ficou e o custo do que ficou. O valor da linha é o da
 * nota inteira; a parte recusada na porta sai na proporção, com arredondamento no centavo.
 */
export function consumableReceiptSplit(
  line: { quantity: number; unitsPerPackage: number; refusedQuantity: number },
  costCents: bigint,
): { total: number; accepted: number; acceptedCents: bigint } {
  const total = line.quantity * line.unitsPerPackage;
  const accepted = total - line.refusedQuantity;
  const acceptedCents = (costCents * BigInt(accepted) * 2n + BigInt(total)) / (BigInt(total) * 2n);
  return { total, accepted, acceptedCents };
}
