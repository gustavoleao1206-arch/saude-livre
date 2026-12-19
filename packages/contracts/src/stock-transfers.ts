import { z } from 'zod';
import { TemperatureSchema } from './catalog.js';
import {
  booleanQuery,
  cleanMultilineText,
  CursorQuerySchema,
  hasNoDuplicates,
  listOf,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { ConsumableRefSchema } from './consumables.js';
import { NfeAccessKeySchema, NfeAccessKeyValueSchema } from './nfe.js';
import { StockLotRefSchema } from './stock.js';

// ADR-0024 (M10a): transferência de estoque entre unidades, com a conferência cega no destino (M10-1) e a chave
// da NF-e de transferência entre CNPJs diferentes (M10-4 e M10-6).

/** A caixa térmica só sai entre 2 °C e 8 °C; fora disso na chegada, as doses entram bloqueadas (o RT confere). */
export const STOCK_TRANSFER_TEMPERATURE_RANGE = { minC: 2, maxC: 8 } as const;
/** O envio recusa lote que vence em menos de 2 dias, no fuso da origem (vencido nunca entra no destino). */
export const STOCK_TRANSFER_MIN_DAYS_TO_EXPIRY = 2;
/** Linhas por transferência. */
export const STOCK_TRANSFER_MAX_LINES = 50;

export const STOCK_TRANSFER_STATUSES = [
  'requested',
  'rejected',
  'in_transit',
  'received',
  'discrepancy',
  'resolved',
  'cancelled',
] as const;
export const StockTransferStatusSchema = z.enum(STOCK_TRANSFER_STATUSES, { error: 'Selecione a situação' });
export type StockTransferStatus = z.infer<typeof StockTransferStatusSchema>;
export const STOCK_TRANSFER_STATUS_LABELS: Record<StockTransferStatus, string> = {
  requested: 'Pedida',
  rejected: 'Recusada',
  in_transit: 'Em trânsito',
  received: 'Recebida',
  discrepancy: 'Com diferença',
  resolved: 'Diferença resolvida',
  cancelled: 'Cancelada',
};
/** Situações em aberto (ainda pedem um passo de alguém). */
export const STOCK_TRANSFER_OPEN_STATUSES: readonly StockTransferStatus[] = ['requested', 'in_transit', 'discrepancy'];

/** O que aconteceu com a diferença de um lote (ADR-0024, item 5). */
export const STOCK_TRANSFER_RESOLUTIONS = ['lost', 'found', 'returned'] as const;
export const StockTransferResolutionSchema = z.enum(STOCK_TRANSFER_RESOLUTIONS, { error: 'Selecione o que aconteceu' });
export type StockTransferResolution = z.infer<typeof StockTransferResolutionSchema>;
export const STOCK_TRANSFER_RESOLUTION_LABELS: Record<StockTransferResolution, string> = {
  lost: 'Perda em trânsito',
  found: 'Encontrada no destino',
  returned: 'Ficou na origem',
};

/**
 * (0.68.0, ADR-0054) Pendência fiscal: o que aconteceu depois da nota e a deixou diferente da mercadoria.
 * "Encontrada no destino" não abre pendência.
 */
export const STOCK_TRANSFER_FISCAL_ISSUE_KINDS = ['cancelled', 'returned', 'lost'] as const;
export const StockTransferFiscalIssueKindSchema = z.enum(STOCK_TRANSFER_FISCAL_ISSUE_KINDS);
export type StockTransferFiscalIssueKind = z.infer<typeof StockTransferFiscalIssueKindSchema>;
export const STOCK_TRANSFER_FISCAL_ISSUE_KIND_LABELS: Record<StockTransferFiscalIssueKind, string> = {
  cancelled: 'Envio cancelado depois da nota',
  returned: 'Itens que ficaram na origem',
  lost: 'Perda em trânsito',
};

/** Como a nota foi ajustada. `reused` só o sistema grava: a mesma nota seguiu em outro envio. */
export const STOCK_TRANSFER_FISCAL_RESOLUTIONS = ['note_cancelled', 'return_note', 'loss_note', 'other'] as const;
export const StockTransferFiscalResolutionSchema = z.enum(STOCK_TRANSFER_FISCAL_RESOLUTIONS, {
  error: 'Selecione como a nota foi ajustada',
});
export type StockTransferFiscalResolution = z.infer<typeof StockTransferFiscalResolutionSchema>;
export const STOCK_TRANSFER_FISCAL_RESOLUTION_LABELS: Record<StockTransferFiscalResolution | 'reused', string> = {
  note_cancelled: 'NF-e cancelada',
  return_note: 'Nota de retorno à origem',
  loss_note: 'Nota de baixa por perda',
  other: 'Outro ajuste',
  reused: 'Nota usada em outro envio',
};
/** O ajuste feito com outra nota pede a chave dela. */
export const FISCAL_RESOLUTIONS_WITH_NOTE: readonly StockTransferFiscalResolution[] = ['return_note', 'loss_note'];

/** A temperatura está na faixa da caixa térmica (com 1 casa decimal). */
export const isTransferTemperatureInRange = (celsius: number): boolean =>
  celsius >= STOCK_TRANSFER_TEMPERATURE_RANGE.minC && celsius <= STOCK_TRANSFER_TEMPERATURE_RANGE.maxC;

const NoteSchema = nullableFormField(cleanMultilineText(1, 500)).optional();
const ReasonSchema = cleanMultilineText(3, 500);
const DosesSchema = z.number({ error: 'Informe as doses' }).int().min(1, 'Informe ao menos 1 dose').max(100_000);
/** Quantidade de insumo, na unidade de controle. */
const ConsumableQuantitySchema = z
  .number({ error: 'Informe a quantidade' })
  .int('Use um número inteiro')
  .max(1_000_000);

// ---------------------------------------------------------------- respostas

export const StockTransferUnitSchema = z.object({ id: UuidSchema, name: z.string() });

export const StockTransferItemSchema = z
  .object({
    productId: UuidSchema,
    tradeName: z.string(),
    vaccineName: z.string(),
    doses: z.number().int().min(1),
  })
  .meta({ id: 'StockTransferItem' });
export type StockTransferItem = z.infer<typeof StockTransferItemSchema>;

export const StockTransferLineSchema = z
  .object({
    id: UuidSchema,
    lot: StockLotRefSchema,
    /** Nulo enquanto em trânsito para quem pode receber e não enviou (conferência cega). */
    dosesSent: z.number().int().min(1).nullable(),
    /** O que o destino contou (nulo até o recebimento). */
    dosesCounted: z.number().int().min(0).nullable(),
    /** O que entrou no saldo do destino no recebimento (zero se o lote venceu na viagem). */
    dosesReceived: z.number().int().min(0).nullable(),
    /** Entradas por parcela. O histórico anterior permanece no carimbo de recebimento do envio. */
    receipts: z
      .array(
        z.object({
          version: VersionSchema,
          temperature: TemperatureSchema,
          doses: DosesSchema,
          received: PersonStampSchema,
        }),
      )
      .optional(),
    expiredInTransit: z.boolean(),
    resolution: StockTransferResolutionSchema.nullable(),
    /** O lote tinha menos de 30 dias de validade no envio. */
    shortExpiry: z.boolean(),
  })
  .meta({ id: 'StockTransferLine' });
export type StockTransferLine = z.infer<typeof StockTransferLineSchema>;

/** (0.71.0, ADR-0054 §12) Um insumo que viaja na transferência, na unidade de controle dele. */
export const StockTransferConsumableSchema = z
  .object({
    id: UuidSchema,
    consumable: ConsumableRefSchema,
    /** O item da NF-e de transferência que traz este insumo. */
    noteItemNumber: z.number().int().min(1).nullable(),
    /** Nulo enquanto em trânsito para quem pode receber e não enviou (conferência cega). */
    quantitySent: z.number().int().min(1).nullable(),
    /** O que o destino contou e entrou no saldo dele (nulo até o recebimento). */
    quantityReceived: z.number().int().min(0).nullable(),
    resolution: StockTransferResolutionSchema.nullable(),
  })
  .meta({ id: 'StockTransferConsumable' });
export type StockTransferConsumable = z.infer<typeof StockTransferConsumableSchema>;

/** (0.68.0, ADR-0054) Pendência fiscal de uma transferência: aberta até alguém dizer como a nota foi ajustada. */
export const StockTransferFiscalIssueSchema = z
  .object({
    id: UuidSchema,
    kind: StockTransferFiscalIssueKindSchema,
    /** Doses fora da nota. Zero quando só houve insumo. */
    doses: z.number().int().min(0),
    /** (0.71.0) Quantos insumos diferentes foram atingidos. */
    consumables: z.number().int().min(0),
    opened: PersonStampSchema,
    resolved: PersonStampSchema.extend({
      resolution: z.enum([...STOCK_TRANSFER_FISCAL_RESOLUTIONS, 'reused']),
      /** A chave da nota de ajuste, quando houve uma. */
      nfeKey: NfeAccessKeyValueSchema.nullable(),
      note: z.string().nullable(),
    }).nullable(),
  })
  .meta({ id: 'StockTransferFiscalIssue' });
export type StockTransferFiscalIssue = z.infer<typeof StockTransferFiscalIssueSchema>;

export const StockTransferSchema = z
  .object({
    id: UuidSchema,
    number: z.number().int().min(1),
    status: StockTransferStatusSchema,
    fromUnit: StockTransferUnitSchema,
    toUnit: StockTransferUnitSchema,
    /** Origem e destino em CNPJs diferentes: exige a NF-e de transferência. */
    crossEntity: z.boolean(),
    /** (0.68.0) CNPJs diferentes da mesma empresa (Matriz e Filial): a nota é conferida pelo XML e não há cobrança. */
    sameCompany: z.boolean(),
    nfeKey: z.string().nullable(),
    /** (0.68.0) A nota guardada, para quem tem `fiscal.read` na origem ou no destino. */
    nfeDocumentId: UuidSchema.nullable(),
    /** (0.68.0) Pendências fiscais, abertas e encerradas. */
    fiscalIssues: z.array(StockTransferFiscalIssueSchema),
    dispatchTemperature: z.number().nullable(),
    arrivalTemperature: z.number().nullable(),
    /** Chegou fora da faixa: as doses recebidas ficaram bloqueadas (origem `arrival_temperature`). */
    arrivalOutOfRange: z.boolean(),
    requestNote: z.string().nullable(),
    /** Nula para quem confere às cegas, como o enviado (pode trazer quantidades). */
    dispatchNote: z.string().nullable(),
    items: z.array(StockTransferItemSchema),
    lines: z.array(StockTransferLineSchema),
    /** (0.71.0) Os insumos que viajam junto. */
    consumables: z.array(StockTransferConsumableSchema),
    requested: PersonStampSchema.nullable(),
    approved: PersonStampSchema.nullable().optional(),
    rejected: ReasonStampSchema.nullable(),
    dispatched: PersonStampSchema.nullable(),
    received: PersonStampSchema.nullable(),
    resolved: ReasonStampSchema.nullable(),
    cancelled: ReasonStampSchema.nullable(),
    version: VersionSchema,
    /** O que o usuário atual pode fazer agora (a API confere de novo). */
    can: z.object({
      approve: z.boolean().optional(),
      dispatch: z.boolean(),
      reject: z.boolean(),
      receive: z.boolean(),
      cancel: z.boolean(),
      resolve: z.boolean(),
      /** (0.68.0) Encerrar a pendência fiscal (`fiscal.write` na origem ou no destino). */
      adjustNote: z.boolean(),
    }),
  })
  .meta({ id: 'StockTransfer' });
export type StockTransfer = z.infer<typeof StockTransferSchema>;

export const StockTransferPageSchema = pageOf(StockTransferSchema).meta({ id: 'StockTransferPage' });
export type StockTransferPage = z.infer<typeof StockTransferPageSchema>;

// ---------------------------------------------------------------- consultas

/**
 * `GET /stock/transfers/units` (`stock.transfer` ou `stock.transfer.request`): as unidades ativas da rede para escolher a
 * origem ou o destino, inclusive as fora do vínculo de quem envia. Com o CNPJ, para a tela saber quando a NF-e de
 * transferência é obrigatória; e com a raiz do CNPJ (0.68.0), para saber quando ela é conferida pelo XML.
 */
export const StockTransferUnitOptionSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    code: z.string(),
    legalEntityId: UuidSchema,
    companyRoot: z.string().length(8),
  })
  .meta({ id: 'StockTransferUnitOption' });
export type StockTransferUnitOption = z.infer<typeof StockTransferUnitOptionSchema>;
export const StockTransferUnitOptionListSchema = listOf(StockTransferUnitOptionSchema).meta({
  id: 'StockTransferUnitOptionList',
});
export type StockTransferUnitOptionList = z.infer<typeof StockTransferUnitOptionListSchema>;

/** `GET /stock/transfers` (`stock.read` na origem ou no destino). */
export const StockTransferListQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  /** Visto da unidade filtrada: `incoming` (chega nela) ou `outgoing` (sai dela). */
  direction: z.enum(['incoming', 'outgoing']).optional(),
  status: StockTransferStatusSchema.optional(),
  open: booleanQuery().optional(),
});
export type StockTransferListQuery = z.input<typeof StockTransferListQuerySchema>;
export type StockTransferListQueryParsed = z.output<typeof StockTransferListQuerySchema>;

// ---------------------------------------------------------------- pedidos

const LinesSchema = z
  .array(z.object({ lotId: z.uuid({ error: 'Selecione o lote' }), doses: DosesSchema }), {
    error: 'Informe os lotes',
  })
  .max(STOCK_TRANSFER_MAX_LINES)
  .refine((lines) => hasNoDuplicates(lines.map((l) => l.lotId)), 'O mesmo lote aparece duas vezes')
  .default([]);
/** (0.71.0) Os insumos do envio. Só entre unidades da mesma empresa. */
const ConsumablesSchema = z
  .array(
    z.object({
      consumableId: z.uuid({ error: 'Selecione o insumo' }),
      quantity: ConsumableQuantitySchema.min(1, 'Informe ao menos 1'),
      /** Entre Matriz e Filial: o item da NF-e que traz este insumo. */
      noteItemNumber: z.number({ error: 'Selecione o item da nota' }).int().min(1).max(9999).nullable().default(null),
    }),
  )
  .max(STOCK_TRANSFER_MAX_LINES)
  .refine((lines) => hasNoDuplicates(lines.map((l) => l.consumableId)), 'O mesmo insumo aparece duas vezes')
  .refine(
    (lines) => hasNoDuplicates(lines.flatMap((l) => l.noteItemNumber ?? [])),
    'O mesmo item da nota aparece em dois insumos',
  )
  .default([]);

/** Um envio leva vacina ou insumo; com vacina, a temperatura da caixa é obrigatória. */
const dispatchRules = (
  v: { lines: readonly unknown[]; consumables: readonly unknown[]; temperature: number | null },
  ctx: z.RefinementCtx,
): void => {
  if (v.lines.length + v.consumables.length === 0)
    ctx.addIssue({ code: 'custom', path: ['lines'], message: 'Informe ao menos um lote ou um insumo' });
  if (v.lines.length > 0 && v.temperature === null)
    ctx.addIssue({ code: 'custom', path: ['temperature'], message: 'Informe a temperatura da caixa' });
};

const DispatchShape = {
  lines: LinesSchema,
  consumables: ConsumablesSchema,
  /** A da caixa térmica. Nula no envio só de insumos (0.71.0). */
  temperature: TemperatureSchema.nullable().default(null),
  /**
   * Obrigatória entre CNPJs diferentes; ignorada no mesmo CNPJ. Entre Matriz e Filial (0.68.0), o XML da nota já foi
   * enviado (`POST /fiscal/nfe-documents`) e a API confere emitente, destinatário, CFOP, lotes e doses.
   */
  nfeKey: NfeAccessKeySchema.nullable().optional(),
  note: NoteSchema,
};

/** `POST /stock/transfers/requests` (`stock.transfer.request` no destino): o destino pede vacinas à origem. */
export const StockTransferRequestCreateSchema = z
  .object({
    fromUnitId: z.uuid({ error: 'Selecione a unidade de origem' }),
    toUnitId: z.uuid({ error: 'Selecione a unidade de destino' }),
    items: z
      .array(z.object({ productId: z.uuid({ error: 'Selecione a vacina' }), doses: DosesSchema }), {
        error: 'Informe as vacinas',
      })
      .min(1, 'Informe ao menos uma vacina')
      .max(STOCK_TRANSFER_MAX_LINES)
      .refine((items) => hasNoDuplicates(items.map((i) => i.productId)), 'A mesma vacina aparece duas vezes'),
    note: NoteSchema,
  })
  .meta({ id: 'StockTransferRequestCreate' });
export type StockTransferRequestCreate = z.input<typeof StockTransferRequestCreateSchema>;

/** `POST /stock/transfers` (`stock.transfer` na origem): envio direto, sem pedido. */
export const StockTransferDispatchCreateSchema = z
  .object({
    fromUnitId: z.uuid({ error: 'Selecione a unidade de origem' }),
    toUnitId: z.uuid({ error: 'Selecione a unidade de destino' }),
    ...DispatchShape,
  })
  .superRefine(dispatchRules)
  .meta({ id: 'StockTransferDispatchCreate' });
export type StockTransferDispatchCreate = z.input<typeof StockTransferDispatchCreateSchema>;

/** Aprovação do pedido na origem, sem reserva ou baixa de saldo. */
export const StockTransferApproveSchema = z.object({ version: VersionSchema }).meta({ id: 'StockTransferApprove' });
export type StockTransferApprove = z.input<typeof StockTransferApproveSchema>;

/** `POST /stock/transfers/:id/dispatch` (`stock.transfer` na origem): envia o que foi pedido (pode ajustar). */
export const StockTransferDispatchSchema = z
  .object({ version: VersionSchema, ...DispatchShape })
  .superRefine(dispatchRules)
  .meta({ id: 'StockTransferDispatch' });
export type StockTransferDispatch = z.input<typeof StockTransferDispatchSchema>;

/** `POST /stock/transfers/:id/reject` e `/cancel`: com o motivo. */
export const StockTransferReasonRequestSchema = z
  .object({ version: VersionSchema, reason: ReasonSchema })
  .meta({ id: 'StockTransferReasonRequest' });
export type StockTransferReasonRequest = z.input<typeof StockTransferReasonRequestSchema>;

/** `POST /stock/transfers/:id/receive` (`stock.transfer` no destino): a contagem cega de todos os lotes. */
export const StockTransferReceiveSchema = z
  .object({
    version: VersionSchema,
    /** Obrigatória quando o envio traz vacina (a API confere); nula no envio só de insumos (0.71.0). */
    temperature: TemperatureSchema.nullable().default(null),
    /** Conte só esta chegada. Após a primeira parcela, declare se ainda aguarda mais. */
    partial: z.boolean().optional(),
    counts: z
      .array(
        z.object({
          lineId: z.uuid({ error: 'Selecione o lote' }),
          doses: z
            .number({ error: 'Informe a contagem' })
            .int()
            .min(0, 'A contagem não pode ser negativa')
            .max(100_000),
        }),
        { error: 'Informe a contagem' },
      )
      .max(STOCK_TRANSFER_MAX_LINES)
      .refine((counts) => hasNoDuplicates(counts.map((c) => c.lineId)), 'O mesmo lote aparece duas vezes')
      .default([]),
    /** (0.71.0) A contagem dos insumos. */
    consumables: z
      .array(
        z.object({
          lineId: z.uuid({ error: 'Selecione o insumo' }),
          quantity: ConsumableQuantitySchema.min(0, 'A contagem não pode ser negativa'),
        }),
      )
      .max(STOCK_TRANSFER_MAX_LINES)
      .refine((counts) => hasNoDuplicates(counts.map((c) => c.lineId)), 'O mesmo insumo aparece duas vezes')
      .default([]),
  })
  .refine((v) => v.counts.length + v.consumables.length > 0, { path: ['counts'], message: 'Informe a contagem' })
  .meta({ id: 'StockTransferReceive' });
export type StockTransferReceive = z.input<typeof StockTransferReceiveSchema>;

/** `POST /stock/transfers/:id/resolve` (`stock.transfer.resolve`, outra pessoa): o destino de cada diferença. */
export const StockTransferResolveSchema = z
  .object({
    version: VersionSchema,
    note: ReasonSchema,
    lines: z
      .array(z.object({ lineId: z.uuid({ error: 'Selecione o lote' }), resolution: StockTransferResolutionSchema }), {
        error: 'Informe o que aconteceu em cada lote',
      })
      .max(STOCK_TRANSFER_MAX_LINES)
      .refine((lines) => hasNoDuplicates(lines.map((l) => l.lineId)), 'O mesmo lote aparece duas vezes')
      .default([]),
    /** (0.71.0) O destino da diferença de cada insumo. */
    consumables: z
      .array(z.object({ lineId: z.uuid({ error: 'Selecione o insumo' }), resolution: StockTransferResolutionSchema }))
      .max(STOCK_TRANSFER_MAX_LINES)
      .refine((lines) => hasNoDuplicates(lines.map((l) => l.lineId)), 'O mesmo insumo aparece duas vezes')
      .default([]),
  })
  .refine((v) => v.lines.length + v.consumables.length > 0, {
    path: ['lines'],
    message: 'Informe o que aconteceu em cada item',
  })
  .meta({ id: 'StockTransferResolve' });
export type StockTransferResolve = z.input<typeof StockTransferResolveSchema>;

/**
 * (0.68.0, ADR-0054) `POST /stock/transfers/:id/fiscal-issues/:issueId/resolve` (`fiscal.write` na origem ou no destino):
 * diz como a nota foi ajustada. Retorno e baixa pedem a chave da nota nova; "Outro ajuste" pede a explicação.
 */
export const StockTransferFiscalIssueResolveSchema = z
  .object({
    resolution: StockTransferFiscalResolutionSchema,
    nfeKey: nullableFormField(NfeAccessKeySchema).default(null),
    note: nullableFormField(cleanMultilineText(3, 500)).default(null),
  })
  .superRefine((v, ctx) => {
    if (FISCAL_RESOLUTIONS_WITH_NOTE.includes(v.resolution) && v.nfeKey === null)
      ctx.addIssue({ code: 'custom', path: ['nfeKey'], message: 'Informe a chave da nota de ajuste' });
    if (v.resolution === 'other' && v.note === null)
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'Explique como a nota foi ajustada' });
  })
  .meta({ id: 'StockTransferFiscalIssueResolve' });
export type StockTransferFiscalIssueResolve = z.input<typeof StockTransferFiscalIssueResolveSchema>;
export type StockTransferFiscalIssueResolveParsed = z.output<typeof StockTransferFiscalIssueResolveSchema>;
