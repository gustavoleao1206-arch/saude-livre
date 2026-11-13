import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import {
  booleanQuery,
  cleanMultilineText,
  CursorQuerySchema,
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
import { MoneySchema, MoneyValueSchema, UnitPriceSchema, UnitPriceValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * Pedidos de compra (M03 2.4.4, 0.4.0). Por unidade: o CNPJ comprador é o da unidade (calculado no
 * servidor). Ler: `purchases.read`. Escrever: `purchases.write`. Aprovar: `purchases.approve`
 * (sensível), nunca por quem criou, editou ou submeteu, e dentro da alçada do papel.
 */

export const PURCHASE_ORDER_STATUSES = [
  'draft',
  'submitted',
  'approved',
  'sent',
  'partially_received',
  'received',
  'cancelled',
  'closed',
] as const;
export const PurchaseOrderStatusSchema = z.enum(PURCHASE_ORDER_STATUSES, { error: 'Selecione a situação' });
export type PurchaseOrderStatus = z.infer<typeof PurchaseOrderStatusSchema>;
export const PURCHASE_ORDER_STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  draft: 'Rascunho',
  submitted: 'Aguardando aprovação',
  approved: 'Aprovado',
  sent: 'Enviado ao fornecedor',
  partially_received: 'Recebido em parte',
  received: 'Recebido',
  cancelled: 'Cancelado',
  closed: 'Encerrado',
};

/** Ações de quem usa a tela. O recebimento muda a situação sozinho (parcial/recebido). */
export const PURCHASE_ORDER_ACTIONS = ['submit', 'approve', 'reject', 'send', 'cancel', 'close'] as const;
export type PurchaseOrderAction = (typeof PURCHASE_ORDER_ACTIONS)[number];
export const PURCHASE_ORDER_ACTION_LABELS: Record<PurchaseOrderAction, string> = {
  submit: 'Submeter para aprovação',
  approve: 'Aprovar',
  reject: 'Rejeitar',
  send: 'Marcar como enviado',
  cancel: 'Cancelar',
  close: 'Encerrar saldo pendente',
};

/**
 * Tabela de transições (2.4.4), a mesma do gatilho do banco. A rejeição volta o pedido para
 * rascunho com o motivo; o cancelamento só vale antes do primeiro recebimento; o encerramento
 * termina o saldo pendente de um pedido recebido em parte.
 */
export const PURCHASE_ORDER_TRANSITIONS: Record<
  PurchaseOrderAction,
  { from: readonly PurchaseOrderStatus[]; to: PurchaseOrderStatus }
> = {
  submit: { from: ['draft'], to: 'submitted' },
  approve: { from: ['submitted'], to: 'approved' },
  reject: { from: ['submitted'], to: 'draft' },
  send: { from: ['approved'], to: 'sent' },
  cancel: { from: ['draft', 'submitted', 'approved', 'sent'], to: 'cancelled' },
  close: { from: ['partially_received'], to: 'closed' },
};

export const canApplyPurchaseAction = (status: PurchaseOrderStatus, action: PurchaseOrderAction): boolean =>
  PURCHASE_ORDER_TRANSITIONS[action].from.includes(status);

/** Situações em que o pedido recebe mercadoria (vínculo do item da nota, 2.4.5). */
export const RECEIVABLE_PURCHASE_ORDER_STATUSES: readonly PurchaseOrderStatus[] = [
  'approved',
  'sent',
  'partially_received',
];

const ReasonSchema = cleanMultilineText(3, 500);

export const PurchaseOrderItemSchema = z
  .object({
    id: UuidSchema,
    productId: UuidSchema,
    vaccineName: z.string(),
    productName: z.string(),
    manufacturer: z.string(),
    /** Embalagens pedidas. */
    packs: z.number().int().min(1),
    packPrice: UnitPriceValueSchema,
    /** Fatores copiados no item (não mudam se o catálogo mudar). */
    dosesPerPack: z.number().int().min(1),
    doses: z.number().int().min(1),
    /** Doses já recebidas (recebimentos não estornados). */
    receivedDoses: z.number().int().min(0),
    lineTotal: MoneyValueSchema,
  })
  .meta({ id: 'PurchaseOrderItem' });
export type PurchaseOrderItem = z.infer<typeof PurchaseOrderItemSchema>;

export const PurchaseOrderSchema = z
  .object({
    id: UuidSchema,
    /** Número sequencial da rede. */
    number: z.number().int().min(1),
    unitId: UuidSchema,
    unitName: z.string(),
    /** CNPJ comprador: o da unidade. */
    buyerCnpj: CnpjValueSchema,
    supplier: z.object({ id: UuidSchema, name: z.string(), cnpj: CnpjValueSchema }),
    status: PurchaseOrderStatusSchema,
    total: MoneyValueSchema,
    notes: z.string().nullable(),
    expectedOn: IsoDateSchema.nullable(),
    items: z.array(PurchaseOrderItemSchema),
    created: PersonStampSchema,
    /** Todas as pessoas que editaram o rascunho (nenhuma delas aprova). */
    editorIds: z.array(UuidSchema),
    submitted: PersonStampSchema.nullable(),
    approved: PersonStampSchema.nullable(),
    /** Última rejeição (o pedido voltou para rascunho). */
    lastRejection: ReasonStampSchema.nullable(),
    sent: PersonStampSchema.nullable(),
    cancelled: ReasonStampSchema.nullable(),
    closed: ReasonStampSchema.nullable(),
    /**
     * Ações que o usuário atual pode fazer agora. Para `approve`, também conta a alçada e o fato de
     * não ser autor; `approvalBlockedBy` explica quando não pode.
     */
    allowedActions: z.array(z.enum(PURCHASE_ORDER_ACTIONS)),
    approvalBlockedBy: z.enum(['author', 'over_limit', 'no_limit_configured', 'no_permission']).nullable(),
    /** Alerta de pedido fracionado: soma do fornecedor na unidade em 30 dias acima da alçada. */
    splitOrderWarning: z.boolean(),
    version: z.number().int().min(1),
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'PurchaseOrder' });
export type PurchaseOrder = z.infer<typeof PurchaseOrderSchema>;

export const PurchaseOrderListItemSchema = PurchaseOrderSchema.pick({
  id: true,
  number: true,
  unitId: true,
  unitName: true,
  supplier: true,
  status: true,
  total: true,
  expectedOn: true,
  version: true,
  updatedAt: true,
})
  .extend({ itemCount: z.number().int().min(0), createdAt: IsoDateTimeSchema, awaitingMyApproval: z.boolean() })
  .meta({ id: 'PurchaseOrderListItem' });
export type PurchaseOrderListItem = z.infer<typeof PurchaseOrderListItemSchema>;

export const PurchaseOrderItemRequestSchema = z.object({
  productId: z.uuid({ error: 'Selecione a apresentação' }),
  packs: z.number({ error: 'Informe a quantidade' }).int().min(1, 'Informe ao menos 1').max(100_000),
  packPrice: UnitPriceSchema,
});

const ItemsSchema = z
  .array(PurchaseOrderItemRequestSchema)
  .min(1, 'Inclua ao menos um item')
  .max(50, 'Use no máximo 50 itens')
  .refine((items) => hasNoDuplicates(items.map((i) => i.productId)), 'Cada apresentação aparece uma vez');

export const PurchaseOrderCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    supplierId: z.uuid({ error: 'Selecione o fornecedor' }),
    notes: nullableFormField(cleanMultilineText(1, 2000)).default(null),
    expectedOn: nullableFormField(IsoDateSchema).default(null),
    items: ItemsSchema,
  })
  .meta({ id: 'PurchaseOrderCreateRequest' });
export type PurchaseOrderCreateRequest = z.input<typeof PurchaseOrderCreateRequestSchema>;

/** Só no rascunho. `items` substitui a lista inteira. */
export const PurchaseOrderUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    supplierId: z.uuid({ error: 'Selecione o fornecedor' }).optional(),
    notes: nullableFormField(cleanMultilineText(1, 2000)).optional(),
    expectedOn: nullableFormField(IsoDateSchema).optional(),
    items: ItemsSchema.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .meta({ id: 'PurchaseOrderUpdateRequest' });
export type PurchaseOrderUpdateRequest = z.input<typeof PurchaseOrderUpdateRequestSchema>;

/** submit, approve e send. */
export const PurchaseOrderTransitionRequestSchema = z
  .object({ version: VersionSchema })
  .meta({ id: 'PurchaseOrderTransitionRequest' });
export type PurchaseOrderTransitionRequest = z.input<typeof PurchaseOrderTransitionRequestSchema>;

/** reject, cancel e close: motivo obrigatório. */
export const PurchaseOrderReasonRequestSchema = z
  .object({ version: VersionSchema, reason: ReasonSchema })
  .meta({ id: 'PurchaseOrderReasonRequest' });
export type PurchaseOrderReasonRequest = z.input<typeof PurchaseOrderReasonRequestSchema>;

export const PurchaseOrderListQuerySchema = CursorQuerySchema.extend({
  status: PurchaseOrderStatusSchema.optional(),
  supplierId: UuidSchema.optional(),
  unitId: UuidSchema.optional(),
  /** Criados a partir de / até (AAAA-MM-DD, no fuso da unidade). */
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
  /** Só os que o usuário pode aprovar agora (fila de aprovação). */
  awaitingMyApproval: booleanQuery().optional(),
}).refine((q) => !q.from || !q.to || q.from <= q.to, {
  path: ['to'],
  message: 'A data final deve ser igual ou posterior à inicial',
});
export type PurchaseOrderListQuery = z.input<typeof PurchaseOrderListQuerySchema>;
export type PurchaseOrderListQueryParsed = z.output<typeof PurchaseOrderListQuerySchema>;

export const PurchaseOrderPageSchema = pageOf(PurchaseOrderListItemSchema).meta({ id: 'PurchaseOrderPage' });
export type PurchaseOrderPage = z.infer<typeof PurchaseOrderPageSchema>;

// ---------------------------------------------------------------- alçadas (decisão 4)

/**
 * Alçada de aprovação por papel. `maxTotal: null` = sem limite. Papel com `purchases.approve` e
 * sem linha aqui NÃO aprova (`purchase.no_limit_configured`). Com vários vínculos, vale o maior.
 */
export const PurchaseApprovalLimitSchema = z
  .object({
    roleId: UuidSchema,
    roleName: z.string(),
    scope: z.enum(['network', 'unit']),
    configured: z.boolean(),
    maxTotal: MoneyValueSchema.nullable(),
  })
  .meta({ id: 'PurchaseApprovalLimit' });
export type PurchaseApprovalLimit = z.infer<typeof PurchaseApprovalLimitSchema>;

export const PurchaseApprovalLimitListSchema = listOf(PurchaseApprovalLimitSchema).meta({
  id: 'PurchaseApprovalLimitList',
});
export type PurchaseApprovalLimitList = z.infer<typeof PurchaseApprovalLimitListSchema>;

/** Substitui a tabela inteira: papéis fora da lista ficam sem alçada. */
export const PurchaseApprovalLimitsUpdateRequestSchema = z
  .object({
    limits: z
      .array(z.object({ roleId: z.uuid({ error: 'Selecione o papel' }), maxTotal: MoneySchema.nullable() }))
      .max(100)
      .refine((items) => hasNoDuplicates(items.map((i) => i.roleId)), 'Cada papel aparece uma vez'),
  })
  .meta({ id: 'PurchaseApprovalLimitsUpdateRequest' });
export type PurchaseApprovalLimitsUpdateRequest = z.input<typeof PurchaseApprovalLimitsUpdateRequestSchema>;

/** Padrão da decisão 4 para os papéis do sistema (Gerente até R$ 20 mil; Financeiro e Administrador sem limite). */
export const DEFAULT_PURCHASE_APPROVAL_LIMITS: Readonly<Record<string, string | null>> = {
  network_admin: null,
  finance: null,
  unit_manager: '20000.00',
};

/** Dias da janela do alerta de pedido fracionado. */
export const SPLIT_ORDER_WINDOW_DAYS = 30;
