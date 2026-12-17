import { z } from 'zod';
import { booleanQuery, CursorQuerySchema, IsoDateTimeSchema, pageOf, PersonStampSchema, UuidSchema } from './common.js';
import { UnitPriceValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { StockLotRefSchema } from './stock.js';

/*
 * (0.57.0, ADR-0045) Cadastro pendente do saldo inicial. Doses que entraram na implantação sem a apresentação (e, às
 * vezes, sem lote e validade): somam no físico e no valor a custo da unidade, mas não são lote, então não podem ser
 * reservadas, aplicadas, vendidas, transferidas nem devolvidas, e nada vai à RNDS. As doses restantes só mudam pelo razão
 * do pendente (`opening`, `completion`, `inventory`), só com inclusão. Completar = o lote real, aprovado por outra pessoa
 * (`POST /stock/pending-items/:id/completion`, ver `StockPendingCompletionRequestSchema` em `stock.ts`).
 */

export const STOCK_PENDING_ITEM_STATUSES = ['open', 'completed'] as const;
export const StockPendingItemStatusSchema = z.enum(STOCK_PENDING_ITEM_STATUSES);
export type StockPendingItemStatus = z.infer<typeof StockPendingItemStatusSchema>;
export const STOCK_PENDING_ITEM_STATUS_LABELS: Record<StockPendingItemStatus, string> = {
  open: 'Cadastro pendente',
  completed: 'Completado',
};

export const STOCK_PENDING_MOVEMENT_KINDS = ['opening', 'completion', 'inventory'] as const;
export const StockPendingMovementKindSchema = z.enum(STOCK_PENDING_MOVEMENT_KINDS);
export type StockPendingMovementKind = z.infer<typeof StockPendingMovementKindSchema>;
export const STOCK_PENDING_MOVEMENT_KIND_LABELS: Record<StockPendingMovementKind, string> = {
  opening: 'Saldo inicial com cadastro pendente',
  completion: 'Cadastro completado (lote real)',
  inventory: 'Ajuste de inventário',
};

export const StockPendingItemSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    vaccine: z.object({ id: UuidSchema, name: z.string() }),
    /** Como a planilha ou o sistema antigo chamava (ex.: "Hepatite A adulto"). */
    sourceDescription: z.string(),
    /** Código do sistema antigo. */
    legacyCode: z.string().nullable(),
    /** O lote e a validade só quando se sabem (nunca inventados). */
    lotNumber: z.string().nullable(),
    expiresOn: IsoDateSchema.nullable(),
    /** A validade informada já passou no dia da unidade (completar põe o lote em bloqueio de vencido). */
    expired: z.boolean(),
    dosesInitial: z.number().int().min(1),
    dosesRemaining: z.number().int().min(0),
    status: StockPendingItemStatusSchema,
    /** Custo por dose informado no saldo inicial; nulo sem custo ou sem `stock.costs.read` na unidade. */
    unitCostPerDose: UnitPriceValueSchema.nullable(),
    /** A pessoa vê custos nesta unidade (`stock.costs.read`): separa "sem custo" de "custo oculto". */
    costVisible: z.boolean(),
    openingRequestId: UuidSchema,
    /** A aprovação do saldo inicial que criou o registro. */
    registered: PersonStampSchema,
    /** Quando as doses restantes chegaram a zero (completado ou contado zero no inventário). */
    completedAt: IsoDateTimeSchema.nullable(),
    /** Pedido de completar aguardando aprovação (um por registro de cada vez). */
    pendingRequestId: UuidSchema.nullable(),
  })
  .meta({ id: 'StockPendingItem' });
export type StockPendingItem = z.infer<typeof StockPendingItemSchema>;

export const StockPendingMovementSchema = z.object({
  id: UuidSchema,
  kind: StockPendingMovementKindSchema,
  /** Variação das doses pendentes (positiva no saldo inicial; negativa ao completar). */
  dosesDelta: z.number().int(),
  /** Ao completar: o lote real que recebeu as doses. */
  lot: StockLotRefSchema.nullable(),
  requestId: UuidSchema.nullable(),
  inventoryId: UuidSchema.nullable(),
  recorded: PersonStampSchema,
});
export type StockPendingMovement = z.infer<typeof StockPendingMovementSchema>;

/** `GET /stock/pending-items/:id` (`stock.read` na unidade). */
export const StockPendingItemDetailSchema = StockPendingItemSchema.extend({
  movements: z.array(StockPendingMovementSchema),
}).meta({ id: 'StockPendingItemDetail' });
export type StockPendingItemDetail = z.infer<typeof StockPendingItemDetailSchema>;

/** `GET /stock/pending-items` (`stock.read`): nas unidades que a pessoa lê; sem `status`, os pendentes. */
export const StockPendingItemListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  vaccineId: UuidSchema.optional(),
  status: StockPendingItemStatusSchema.default('open'),
  /** Só origens sem custo informado. Requer leitura dos custos em todas as unidades consultadas. */
  withoutCost: booleanQuery().optional(),
});
export type StockPendingItemListQuery = z.input<typeof StockPendingItemListQuerySchema>;
export type StockPendingItemListQueryParsed = z.output<typeof StockPendingItemListQuerySchema>;
export const StockPendingItemPageSchema = pageOf(StockPendingItemSchema)
  .extend({
    /** Doses ainda pendentes em todas as páginas da consulta (para o aviso da implantação). */
    totalDosesRemaining: z.number().int().min(0),
  })
  .meta({ id: 'StockPendingItemPage' });
export type StockPendingItemPage = z.infer<typeof StockPendingItemPageSchema>;
