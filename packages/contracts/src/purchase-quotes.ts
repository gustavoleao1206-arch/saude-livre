import { z } from 'zod';
import {
  cleanMultilineText,
  cleanText,
  CursorQuerySchema,
  hasNoDuplicates,
  IsoDateTimeSchema,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { MoneySchema, MoneyValueSchema, UnitPriceSchema, UnitPriceValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * Cotações de compra (ADR-0045, etapa 3, decisão 5; contratos 0.53.0). Ler e escrever: `purchases.write` na unidade.
 * Pedir → exportar (planilha CSV e versão para imprimir; o envio é feito à mão — não há canal integrado) → registrar as
 * propostas → comparar → escolher o fornecedor de cada item → gerar os RASCUNHOS dos pedidos de compra (um por
 * fornecedor). O pedido segue a alçada de sempre; nada é aprovado nem enviado sozinho e a cotação não conta como estoque.
 */

export const PURCHASE_QUOTE_STATUSES = ['open', 'ordered', 'cancelled'] as const;
export const PurchaseQuoteStatusSchema = z.enum(PURCHASE_QUOTE_STATUSES, { error: 'Selecione a situação' });
export type PurchaseQuoteStatus = z.infer<typeof PurchaseQuoteStatusSchema>;
export const PURCHASE_QUOTE_STATUS_LABELS: Record<PurchaseQuoteStatus, string> = {
  open: 'Aberta',
  ordered: 'Pedidos gerados',
  cancelled: 'Cancelada',
};

export const PURCHASE_QUOTE_RESPONSE_STATUSES = ['waiting', 'responded', 'declined'] as const;
export const PurchaseQuoteResponseStatusSchema = z.enum(PURCHASE_QUOTE_RESPONSE_STATUSES);
export type PurchaseQuoteResponseStatus = z.infer<typeof PurchaseQuoteResponseStatusSchema>;
export const PURCHASE_QUOTE_RESPONSE_STATUS_LABELS: Record<PurchaseQuoteResponseStatus, string> = {
  waiting: 'Aguardando',
  responded: 'Respondeu',
  declined: 'Não cotou',
};

/** No máximo 50 itens e 20 fornecedores por cotação. */
export const PURCHASE_QUOTE_MAX_ITEMS = 50;
export const PURCHASE_QUOTE_MAX_SUPPLIERS = 20;

// ---------------------------------------------------------------- pedidos

export const PurchaseQuoteListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  status: PurchaseQuoteStatusSchema.optional(),
});
export type PurchaseQuoteListQuery = z.input<typeof PurchaseQuoteListQuerySchema>;
export type PurchaseQuoteListQueryParsed = z.output<typeof PurchaseQuoteListQuerySchema>;

/** `POST /purchase-quotes`. */
export const PurchaseQuoteCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    title: nullableFormField(cleanText(1, 120)).default(null),
    notes: nullableFormField(cleanMultilineText(1, 2000)).default(null),
    /** Prazo para os fornecedores responderem. */
    respondBy: nullableFormField(IsoDateSchema).default(null),
    items: z
      .array(
        z.object({
          productId: z.uuid({ error: 'Selecione a apresentação' }),
          packs: z.number({ error: 'Informe a quantidade' }).int().min(1, 'Informe ao menos 1').max(100_000),
        }),
      )
      .min(1, 'Inclua ao menos um item')
      .max(PURCHASE_QUOTE_MAX_ITEMS, `No máximo ${String(PURCHASE_QUOTE_MAX_ITEMS)} itens`)
      .refine((items) => hasNoDuplicates(items.map((i) => i.productId)), 'A mesma apresentação aparece duas vezes'),
    supplierIds: z
      .array(z.uuid({ error: 'Selecione o fornecedor' }))
      .min(1, 'Escolha ao menos um fornecedor')
      .max(PURCHASE_QUOTE_MAX_SUPPLIERS, `No máximo ${String(PURCHASE_QUOTE_MAX_SUPPLIERS)} fornecedores`)
      .refine(hasNoDuplicates, 'O mesmo fornecedor aparece duas vezes'),
  })
  .meta({ id: 'PurchaseQuoteCreateRequest' });
export type PurchaseQuoteCreateRequest = z.input<typeof PurchaseQuoteCreateRequestSchema>;
export type PurchaseQuoteCreateInput = z.output<typeof PurchaseQuoteCreateRequestSchema>;

/**
 * `PUT /purchase-quotes/:id/responses/:supplierId`: a proposta do fornecedor (substitui a anterior). `declined` = não
 * cotou (sem preços). Item sem preço = o fornecedor não cotou aquele item.
 */
export const PurchaseQuoteResponseRequestSchema = z
  .object({
    version: VersionSchema,
    status: z.enum(['responded', 'declined'], { error: 'Informe se o fornecedor respondeu' }),
    prices: z
      .array(z.object({ itemId: z.uuid({ error: 'Item inválido' }), packPrice: UnitPriceSchema }))
      .max(PURCHASE_QUOTE_MAX_ITEMS)
      .refine((p) => hasNoDuplicates(p.map((x) => x.itemId)), 'O mesmo item aparece duas vezes')
      .default([]),
    freight: MoneySchema.default('0'),
    leadTimeDays: z
      .number({ error: 'Informe o prazo em dias' })
      .int()
      .min(0, 'O prazo vai de 0 a 365 dias')
      .max(365, 'O prazo vai de 0 a 365 dias')
      .nullable()
      .default(null),
    paymentTerms: nullableFormField(cleanText(1, 200)).default(null),
    validUntil: nullableFormField(IsoDateSchema).default(null),
    notes: nullableFormField(cleanMultilineText(1, 1000)).default(null),
  })
  .refine((v) => v.status === 'declined' || v.prices.length > 0, {
    message: 'Informe o preço de ao menos um item (ou marque que o fornecedor não cotou)',
    path: ['prices'],
  })
  .refine((v) => v.status === 'responded' || v.prices.length === 0, {
    message: 'Quem não cotou não tem preços',
    path: ['prices'],
  })
  .meta({ id: 'PurchaseQuoteResponseRequest' });
export type PurchaseQuoteResponseRequest = z.input<typeof PurchaseQuoteResponseRequestSchema>;
export type PurchaseQuoteResponseInput = z.output<typeof PurchaseQuoteResponseRequestSchema>;

/** `POST /purchase-quotes/:id/orders`: o fornecedor escolhido para cada item; gera um rascunho por fornecedor. */
export const PurchaseQuoteOrderRequestSchema = z
  .object({
    version: VersionSchema,
    selections: z
      .array(
        z.object({ itemId: z.uuid({ error: 'Item inválido' }), supplierId: z.uuid({ error: 'Fornecedor inválido' }) }),
      )
      .min(1, 'Escolha o fornecedor de ao menos um item')
      .max(PURCHASE_QUOTE_MAX_ITEMS)
      .refine((s) => hasNoDuplicates(s.map((x) => x.itemId)), 'O mesmo item aparece duas vezes'),
  })
  .meta({ id: 'PurchaseQuoteOrderRequest' });
export type PurchaseQuoteOrderRequest = z.input<typeof PurchaseQuoteOrderRequestSchema>;
export type PurchaseQuoteOrderInput = z.output<typeof PurchaseQuoteOrderRequestSchema>;

export const PurchaseQuoteCancelRequestSchema = z
  .object({ version: VersionSchema, reason: cleanText(3, 500) })
  .meta({ id: 'PurchaseQuoteCancelRequest' });
export type PurchaseQuoteCancelRequest = z.input<typeof PurchaseQuoteCancelRequestSchema>;

// ---------------------------------------------------------------- respostas

export const PurchaseQuoteItemSchema = z.object({
  id: UuidSchema,
  productId: UuidSchema,
  tradeName: z.string(),
  manufacturer: z.string(),
  vaccineId: UuidSchema,
  vaccineName: z.string(),
  packs: z.number().int().min(1),
  dosesPerPack: z.number().int().min(1),
  doses: z.number().int().min(1),
  /** Último custo efetivo por dose da vacina (referência; só com `stock.costs.read` na unidade). */
  lastCostPerDose: UnitPriceValueSchema.nullable(),
  /** Menor preço por embalagem entre as propostas (nulo sem nenhuma). */
  bestPackPrice: UnitPriceValueSchema.nullable(),
  bestSupplierIds: z.array(UuidSchema),
  /** Fornecedor escolhido (depois de gerar os pedidos). */
  selectedSupplierId: UuidSchema.nullable(),
});
export type PurchaseQuoteItem = z.infer<typeof PurchaseQuoteItemSchema>;

export const PurchaseQuoteSupplierSchema = z.object({
  supplierId: UuidSchema,
  supplierName: z.string(),
  cnpj: z.string(),
  contactEmail: z.string().nullable(),
  contactPhone: z.string().nullable(),
  status: PurchaseQuoteResponseStatusSchema,
  prices: z.array(
    z.object({
      itemId: UuidSchema,
      packPrice: UnitPriceValueSchema,
      lineTotal: MoneyValueSchema,
      perDose: UnitPriceValueSchema,
    }),
  ),
  freight: MoneyValueSchema,
  leadTimeDays: z.number().int().nullable(),
  paymentTerms: z.string().nullable(),
  validUntil: IsoDateSchema.nullable(),
  /** A validade da proposta já passou. */
  expired: z.boolean(),
  notes: z.string().nullable(),
  /** Itens cotados de todos os itens. */
  quotedItems: z.number().int().min(0),
  /** Soma das linhas cotadas e o total com o frete. */
  itemsTotal: MoneyValueSchema,
  total: MoneyValueSchema,
  responded: PersonStampSchema.nullable(),
});
export type PurchaseQuoteSupplier = z.infer<typeof PurchaseQuoteSupplierSchema>;

export const PurchaseQuoteSchema = z
  .object({
    id: UuidSchema,
    number: z.number().int().min(1),
    unitId: UuidSchema,
    unitName: z.string(),
    status: PurchaseQuoteStatusSchema,
    title: z.string().nullable(),
    notes: z.string().nullable(),
    respondBy: IsoDateSchema.nullable(),
    items: z.array(PurchaseQuoteItemSchema),
    suppliers: z.array(PurchaseQuoteSupplierSchema),
    /**
     * Comparação: o fornecedor que cotou TODOS os itens com o menor total (com frete) e o total da melhor combinação
     * (o menor preço de cada item mais o frete de cada fornecedor usado). Nulos sem propostas que cubram.
     */
    comparison: z.object({
      cheapestCompleteSupplierId: UuidSchema.nullable(),
      cheapestCompleteTotal: MoneyValueSchema.nullable(),
      bestCombinationTotal: MoneyValueSchema.nullable(),
      /** Itens que ninguém cotou. */
      unquotedItems: z.number().int().min(0),
    }),
    /** Pedidos de compra gerados (rascunhos ou já adiante na alçada). */
    orders: z.array(
      z.object({
        id: UuidSchema,
        number: z.number().int(),
        supplierId: UuidSchema,
        status: z.string(),
        total: MoneyValueSchema,
      }),
    ),
    created: PersonStampSchema,
    ordered: PersonStampSchema.nullable(),
    cancelled: ReasonStampSchema.nullable(),
    version: z.number().int(),
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'PurchaseQuote' });
export type PurchaseQuote = z.infer<typeof PurchaseQuoteSchema>;

export const PurchaseQuoteListItemSchema = z
  .object({
    id: UuidSchema,
    number: z.number().int(),
    unitId: UuidSchema,
    unitName: z.string(),
    status: PurchaseQuoteStatusSchema,
    title: z.string().nullable(),
    respondBy: IsoDateSchema.nullable(),
    itemCount: z.number().int(),
    supplierCount: z.number().int(),
    respondedCount: z.number().int(),
    createdAt: IsoDateTimeSchema,
    version: z.number().int(),
  })
  .meta({ id: 'PurchaseQuoteListItem' });
export type PurchaseQuoteListItem = z.infer<typeof PurchaseQuoteListItemSchema>;

export const PurchaseQuotePageSchema = pageOf(PurchaseQuoteListItemSchema).meta({ id: 'PurchaseQuotePage' });
export type PurchaseQuotePage = z.infer<typeof PurchaseQuotePageSchema>;

/** Resposta de `POST /purchase-quotes/:id/orders`: a cotação atualizada e os rascunhos criados. */
export const PurchaseQuoteOrderResultSchema = z
  .object({
    quote: PurchaseQuoteSchema,
    orders: z.array(
      z.object({ id: UuidSchema, number: z.number().int(), supplierId: UuidSchema, total: MoneyValueSchema }),
    ),
  })
  .meta({ id: 'PurchaseQuoteOrderResult' });
export type PurchaseQuoteOrderResult = z.infer<typeof PurchaseQuoteOrderResultSchema>;
