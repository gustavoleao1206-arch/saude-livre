import { z } from 'zod';
import {
  ActiveStatusSchema,
  booleanQuery,
  cleanMultilineText,
  cleanText,
  CursorQuerySchema,
  hasNoDuplicates,
  IsoDateTimeSchema,
  listOf,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import {
  CardBrandSchema,
  CardModeSchema,
  FinanceTitleStatusSchema,
  MAX_CARD_INSTALLMENTS,
  PercentSchema,
  PercentValueSchema,
  SignedMoneyValueSchema,
} from './finance.js';
import { CnpjValueSchema, isValidCnpj, isValidCpf } from './br.js';
import { MoneySchema, MoneyValueSchema } from './money.js';
import {
  PackagePartiesRequestSchema,
  PackagePartiesSchema,
  PackageTermDocumentStatusSchema,
} from './package-parties.js';
import { IsoDateSchema } from './patients.js';

/*
 * M05 Vendas e frente de caixa — Etapa 4a (0.5.0; `.ai/architecture/M05-M06-vendas-financeiro.md`).
 * Venda, pagamento e direito de dose são eventos distintos (2.4.1). A venda a PESSOA chega na 4a; a
 * venda à EMPRESA (contrato e fatura) chega na 4b.
 * Ler: `sales.read`. Vender e receber: `sales.write` (o pagamento exige a própria sessão de caixa
 * aberta, `cash.ts`). Aprovar: `sales.approve` (sensível; nunca a própria venda nem o próprio pedido).
 * Preços e serviços: `sales.prices.manage` (rede, sensível).
 *
 * LGPD (2.4.16): a venda liga a pessoa à vacina (dado de saúde). Nada de CPF nas respostas; pessoa
 * só por id nos filtros; texto livre por `POST …/search`.
 */

/** (0.14.1, M09) O pacote de vacinação é um item da venda a pessoa (ADR-0016). */
export const SALE_ITEM_KINDS = ['vaccine', 'service', 'package'] as const;
export const SaleItemKindSchema = z.enum(SALE_ITEM_KINDS, { error: 'Selecione o tipo do item' });
export type SaleItemKind = z.infer<typeof SaleItemKindSchema>;
export const SALE_ITEM_KIND_LABELS: Record<SaleItemKind, string> = {
  vaccine: 'Vacina',
  service: 'Serviço',
  package: 'Pacote de vacinação',
};

/** Itens do contrato da empresa (4b): vacina e serviço. O pacote é só da venda a pessoa (P2, pago na venda). */
export const CONTRACT_ITEM_KINDS = ['vaccine', 'service'] as const;
export const ContractItemKindSchema = z.enum(CONTRACT_ITEM_KINDS, { error: 'Selecione o tipo do item' });
export type ContractItemKind = z.infer<typeof ContractItemKindSchema>;

// ---------------------------------------------------------------- serviços vendáveis (2.1.1)

export const SaleServiceSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    description: z.string().nullable(),
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'SaleService' });
export type SaleService = z.infer<typeof SaleServiceSchema>;

export const SaleServiceListQuerySchema = CursorQuerySchema.extend({
  q: searchText(80).optional(),
  status: ActiveStatusSchema.optional(),
});
export type SaleServiceListQuery = z.input<typeof SaleServiceListQuerySchema>;
export const SaleServicePageSchema = pageOf(SaleServiceSchema).meta({ id: 'SaleServicePage' });
export type SaleServicePage = z.infer<typeof SaleServicePageSchema>;

export const SaleServiceCreateRequestSchema = z
  .object({
    name: cleanText(2, 120),
    description: cleanMultilineText(1, 500).nullable().default(null),
  })
  .meta({ id: 'SaleServiceCreateRequest' });
export type SaleServiceCreateRequest = z.input<typeof SaleServiceCreateRequestSchema>;

export const SaleServiceUpdateRequestSchema = SaleServiceCreateRequestSchema.extend({ version: VersionSchema }).meta({
  id: 'SaleServiceUpdateRequest',
});
export type SaleServiceUpdateRequest = z.input<typeof SaleServiceUpdateRequestSchema>;

export const SaleVersionRequestSchema = z.object({ version: VersionSchema }).meta({ id: 'SaleVersionRequest' });
export type SaleVersionRequest = z.input<typeof SaleVersionRequestSchema>;

// ---------------------------------------------------------------- preços (2.4.2, decisão 1)

export const SALE_PRICE_SOURCES = ['unit', 'network'] as const;
export const SalePriceSourceSchema = z.enum(SALE_PRICE_SOURCES);
export type SalePriceSource = z.infer<typeof SalePriceSourceSchema>;

/** Preço vigente de um item para uma unidade: o da unidade, se houver; senão, o da rede. */
export const SaleCurrentPriceSchema = z
  .object({
    itemKind: SaleItemKindSchema,
    itemId: UuidSchema,
    itemName: z.string(),
    price: MoneyValueSchema,
    source: SalePriceSourceSchema,
    validFrom: IsoDateTimeSchema,
    /** Preço da unidade anterior ao último reajuste da rede (aviso na tela de preços). */
    unitPriceOlderThanNetwork: z.boolean(),
  })
  .meta({ id: 'SaleCurrentPrice' });
export type SaleCurrentPrice = z.infer<typeof SaleCurrentPriceSchema>;

export const SaleCurrentPriceQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type SaleCurrentPriceQuery = z.input<typeof SaleCurrentPriceQuerySchema>;
export const SaleCurrentPriceListSchema = listOf(SaleCurrentPriceSchema)
  .extend({
    /**
     * Alçada de desconto de quem consulta, nesta unidade (a maior dos vínculos da unidade e de rede; sem
     * linha = 0 %), para o aviso antes de confirmar. A confirmação confere de novo com a tabela vigente.
     */
    discountLimitPercent: PercentValueSchema,
  })
  .meta({ id: 'SaleCurrentPriceList' });
export type SaleCurrentPriceList = z.infer<typeof SaleCurrentPriceListSchema>;

export const SalePriceEntrySchema = z
  .object({
    id: UuidSchema,
    itemKind: SaleItemKindSchema,
    itemId: UuidSchema,
    unitId: UuidSchema.nullable(),
    unitName: z.string().nullable(),
    price: MoneyValueSchema,
    validFrom: IsoDateTimeSchema,
    created: PersonStampSchema,
    /**
     * (0.23.0, C-23, G7) Preço agendado cancelado antes da vigência (`POST /sale-prices/:id/cancel`,
     * `sales.prices.manage` de rede): fica no histórico com a marca e não vale para a venda.
     */
    cancelled: PersonStampSchema.nullable(),
  })
  .meta({ id: 'SalePriceEntry' });
export type SalePriceEntry = z.infer<typeof SalePriceEntrySchema>;

export const SalePriceHistoryQuerySchema = CursorQuerySchema.extend({
  itemKind: SaleItemKindSchema,
  itemId: z.uuid({ error: 'Selecione o item' }),
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
});
export type SalePriceHistoryQuery = z.input<typeof SalePriceHistoryQuerySchema>;
export const SalePriceHistoryPageSchema = pageOf(SalePriceEntrySchema).meta({ id: 'SalePriceHistoryPage' });
export type SalePriceHistoryPage = z.infer<typeof SalePriceHistoryPageSchema>;

/** Preço novo, da rede (`unitId` nulo) ou da unidade. Vigência a partir de agora ou depois; nunca retroativa. */
export const SalePriceCreateRequestSchema = z
  .object({
    itemKind: SaleItemKindSchema,
    itemId: z.uuid({ error: 'Selecione o item' }),
    unitId: z.uuid({ error: 'Selecione a unidade' }).nullable(),
    price: MoneySchema.refine((v) => Number(v) > 0, 'O preço precisa ser maior que zero'),
    validFrom: IsoDateTimeSchema.nullable().default(null),
  })
  .meta({ id: 'SalePriceCreateRequest' });
export type SalePriceCreateRequest = z.input<typeof SalePriceCreateRequestSchema>;

// ---------------------------------------------------------------- alçadas de desconto (decisão 2)

/** Alçada de desconto por papel, em percentual efetivo. Sem linha = 0 %. Com vários papéis, vale o maior. */
export const SaleDiscountLimitSchema = z
  .object({
    roleId: UuidSchema,
    roleName: z.string(),
    scope: z.enum(['network', 'unit']),
    configured: z.boolean(),
    maxPercent: PercentValueSchema.nullable(),
  })
  .meta({ id: 'SaleDiscountLimit' });
export type SaleDiscountLimit = z.infer<typeof SaleDiscountLimitSchema>;
export const SaleDiscountLimitListSchema = listOf(SaleDiscountLimitSchema).meta({ id: 'SaleDiscountLimitList' });
export type SaleDiscountLimitList = z.infer<typeof SaleDiscountLimitListSchema>;

/** Substitui a tabela inteira: papéis fora da lista ficam com 0 %. */
export const SaleDiscountLimitsUpdateRequestSchema = z
  .object({
    limits: z
      .array(z.object({ roleId: z.uuid({ error: 'Selecione o papel' }), maxPercent: PercentSchema }))
      .max(100)
      .refine((items) => hasNoDuplicates(items.map((i) => i.roleId)), 'Cada papel aparece uma vez'),
  })
  .meta({ id: 'SaleDiscountLimitsUpdateRequest' });
export type SaleDiscountLimitsUpdateRequest = z.input<typeof SaleDiscountLimitsUpdateRequestSchema>;

/** Padrão da decisão 2 para os papéis do sistema. */
export const DEFAULT_SALE_DISCOUNT_LIMITS: Readonly<Record<string, string>> = {
  network_admin: '100.00',
  unit_manager: '15.00',
  reception: '5.00',
  cashier: '5.00',
};

// ---------------------------------------------------------------- venda (2.4.2 a 2.4.5)

export const SALE_STATUSES = ['draft', 'awaiting_approval', 'confirmed', 'discarded', 'cancelled'] as const;
export const SaleStatusSchema = z.enum(SALE_STATUSES, { error: 'Selecione a situação' });
export type SaleStatus = z.infer<typeof SaleStatusSchema>;
export const SALE_STATUS_LABELS: Record<SaleStatus, string> = {
  draft: 'Rascunho',
  awaiting_approval: 'Aguardando aprovação',
  confirmed: 'Confirmada',
  discarded: 'Descartada',
  cancelled: 'Cancelada',
};

export const SALE_PAYMENT_STATUSES = ['unpaid', 'partial', 'paid', 'partially_refunded', 'refunded'] as const;
export const SalePaymentStatusSchema = z.enum(SALE_PAYMENT_STATUSES, { error: 'Selecione a situação do pagamento' });
export type SalePaymentStatus = z.infer<typeof SalePaymentStatusSchema>;
export const SALE_PAYMENT_STATUS_LABELS: Record<SalePaymentStatus, string> = {
  unpaid: 'Em aberto',
  partial: 'Paga em parte',
  paid: 'Paga',
  partially_refunded: 'Devolvida em parte',
  refunded: 'Devolvida',
};

export const SALE_CUSTOMER_KINDS = ['person', 'company'] as const;
export const SaleCustomerKindSchema = z.enum(SALE_CUSTOMER_KINDS, { error: 'Selecione para quem é a venda' });
export type SaleCustomerKind = z.infer<typeof SaleCustomerKindSchema>;
export const SALE_CUSTOMER_KIND_LABELS: Record<SaleCustomerKind, string> = {
  person: 'Pessoa',
  company: 'Empresa (contrato)',
};

/** Cobrança: no balcão (venda a pessoa) ou pela fatura (venda à empresa, 4b). */
export const SALE_BILLINGS = ['counter', 'invoice'] as const;
export const SaleBillingSchema = z.enum(SALE_BILLINGS);
export type SaleBilling = z.infer<typeof SaleBillingSchema>;

/** Intenção da vacina: aplicar agora (fluxo A) ou agendar (fluxo B). Serviço não tem intenção. */
export const SALE_ITEM_INTENTS = ['immediate', 'scheduled'] as const;
export const SaleItemIntentSchema = z.enum(SALE_ITEM_INTENTS, { error: 'Selecione quando aplicar' });
export type SaleItemIntent = z.infer<typeof SaleItemIntentSchema>;
export const SALE_ITEM_INTENT_LABELS: Record<SaleItemIntent, string> = {
  immediate: 'Aplicar agora',
  scheduled: 'Agendar',
};

export const DISCOUNT_KINDS = ['percent', 'amount'] as const;
export const DiscountKindSchema = z.enum(DISCOUNT_KINDS, { error: 'Selecione o tipo do desconto' });
export type DiscountKind = z.infer<typeof DiscountKindSchema>;

/** Desconto em percentual (0–100) ou em valor (reais). */
export const DiscountRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('percent'), value: PercentSchema }),
  z.object({ kind: z.literal('amount'), value: MoneySchema }),
]);
export type DiscountRequest = z.input<typeof DiscountRequestSchema>;

/** Desconto como foi informado, na resposta (percentual ou reais, em texto decimal). */
export const DiscountValueSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('percent'), value: PercentValueSchema }),
    z.object({ kind: z.literal('amount'), value: MoneyValueSchema }),
  ])
  .meta({ id: 'DiscountValue' });
export type DiscountValue = z.infer<typeof DiscountValueSchema>;

export const MAX_SALE_ITEMS = 30;
export const MAX_DOSES_PER_ITEM = 50;

/**
 * Item do rascunho. O preço NÃO vem do cliente: o servidor usa a tabela vigente (2.4.2) ou o preço do
 * contrato (venda à empresa, 4b). Vacina exige a intenção; o beneficiário (paciente ativo) é obrigatório
 * na venda a pessoa e opcional na venda à empresa (decisão 9) — a regra fica no pedido da venda.
 */
/** Conferência de proposta. O preço faturado vem sempre da tabela do servidor. */
export const PackageQuoteSchema = z.object({
  unitId: UuidSchema,
  versionId: UuidSchema,
  termId: UuidSchema,
  price: MoneyValueSchema,
  validFrom: IsoDateTimeSchema,
  expires: IsoDateSchema.nullable(),
});
export type PackageQuote = z.infer<typeof PackageQuoteSchema>;
export const SaleItemRequestSchema = z
  .object({
    itemKind: SaleItemKindSchema,
    itemId: z.uuid({ error: 'Selecione a vacina ou o serviço' }),
    packageQuote: PackageQuoteSchema.optional(),
    /**
     * (0.87.0, ADR-0065) Quem contrata, quem representa e quem assume a dívida deste pacote. Ausente = mantém as
     * escolhas já gravadas do mesmo pacote e beneficiário (as telas antigas não as enviam); nulo = limpa.
     */
    parties: PackagePartiesRequestSchema.nullable().optional(),
    sourceAppointmentItemId: UuidSchema.optional(),
    beneficiaryPersonId: z.uuid({ error: 'Selecione o beneficiário' }).nullable().default(null),
    quantity: z.number({ error: 'Informe a quantidade' }).int().min(1).max(MAX_DOSES_PER_ITEM),
    intent: SaleItemIntentSchema.nullable().default(null),
    discount: DiscountRequestSchema.nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.packageQuote && v.itemKind !== 'package') {
      ctx.addIssue({ code: 'custom', path: ['packageQuote'], message: 'A proposta é exclusiva de pacote' });
    }
    if (v.parties && v.itemKind !== 'package') {
      ctx.addIssue({ code: 'custom', path: ['parties'], message: 'A contratação é exclusiva de pacote' });
    }
    if (v.sourceAppointmentItemId && (v.itemKind !== 'vaccine' || v.quantity !== 1 || !v.beneficiaryPersonId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sourceAppointmentItemId'],
        message: 'O item da agenda corresponde a uma dose de um paciente identificado',
      });
    }
    if (v.itemKind === 'vaccine') {
      if (!v.intent) ctx.addIssue({ code: 'custom', path: ['intent'], message: 'Selecione quando aplicar' });
    } else if (v.itemKind === 'package') {
      // As doses do pacote nascem "agendar" (ADR-0016); o pacote é vendido um por item.
      if (v.intent) ctx.addIssue({ code: 'custom', path: ['intent'], message: 'O pacote não tem quando aplicar' });
      if (v.quantity !== 1) ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'Um pacote por item' });
    } else {
      if (v.beneficiaryPersonId) {
        ctx.addIssue({ code: 'custom', path: ['beneficiaryPersonId'], message: 'Serviço não tem beneficiário' });
      }
      if (v.intent) ctx.addIssue({ code: 'custom', path: ['intent'], message: 'Serviço não tem quando aplicar' });
    }
  });
export type SaleItemRequest = z.input<typeof SaleItemRequestSchema>;

const SaleItemsSchema = z
  .array(SaleItemRequestSchema)
  .min(1, 'Inclua ao menos um item')
  .max(MAX_SALE_ITEMS, `Até ${MAX_SALE_ITEMS} itens por venda`);

/**
 * (0.89.0, ADR-0067) O convênio pago pelo beneficiário: o preço do item vem do contrato, e quem vende confirma que a
 * pessoa tem direito. Ausente na edição = mantém o que a venda já tem; nulo = tira o convênio.
 */
export const SaleAgreementRequestSchema = z
  .object({
    contractId: z.uuid({ error: 'Selecione o convênio' }),
    eligibilityConfirmed: z.literal(true, { error: 'Confirme que a pessoa tem direito ao convênio' }),
  })
  .meta({ id: 'SaleAgreementRequest' });
export type SaleAgreementRequest = z.infer<typeof SaleAgreementRequestSchema>;

const saleDraftFields = {
  agreement: SaleAgreementRequestSchema.nullable().optional(),
  /** Pagador da venda a pessoa (nulo na venda à empresa). */
  payerPersonId: z.uuid({ error: 'Selecione o pagador' }).nullable().default(null),
  items: SaleItemsSchema,
  /** Desconto na venda, rateado nos itens pelo maior resto (2.4.3). */
  saleDiscount: DiscountRequestSchema.nullable().default(null),
  notes: cleanMultilineText(1, 500).nullable().default(null),
};

/**
 * Regras do rascunho pelo tipo de cliente (a API usa a mesma ao editar): venda a pessoa exige o pagador e o
 * beneficiário de cada vacina; venda à empresa não tem pagador e o beneficiário é opcional (decisão 9).
 */
export function saleDraftIssues(
  customerKind: SaleCustomerKind,
  draft: {
    payerPersonId: string | null;
    items: readonly { itemKind: SaleItemKind; beneficiaryPersonId: string | null }[];
  },
): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = [];
  if (customerKind === 'person') {
    if (!draft.payerPersonId) issues.push({ path: ['payerPersonId'], message: 'Selecione o pagador' });
    draft.items.forEach((item, i) => {
      if (item.itemKind !== 'service' && !item.beneficiaryPersonId) {
        issues.push({ path: ['items', i, 'beneficiaryPersonId'], message: 'Selecione quem vai receber a vacina' });
      }
    });
  } else {
    if (draft.payerPersonId) issues.push({ path: ['payerPersonId'], message: 'A venda à empresa não tem pagador' });
    draft.items.forEach((item, i) => {
      if (item.itemKind === 'package') {
        issues.push({ path: ['items', i, 'itemKind'], message: 'O pacote é vendido só à pessoa' });
      }
    });
  }
  return issues;
}

/**
 * Rascunho de venda. A pessoa (`customerKind` `person`, o padrão) paga no balcão; a empresa (`company`, 4b)
 * compra pelo contrato ativo da unidade e paga pela fatura. O tipo e o contrato não mudam no rascunho.
 */
export const SaleCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    customerKind: SaleCustomerKindSchema.default('person'),
    /** Contrato da empresa (só na venda à empresa). */
    contractId: z.uuid({ error: 'Selecione o contrato' }).nullable().default(null),
    ...saleDraftFields,
  })
  .superRefine((v, ctx) => {
    for (const issue of saleDraftIssues(v.customerKind, v)) ctx.addIssue({ code: 'custom', ...issue });
    if (v.customerKind === 'company' && !v.contractId) {
      ctx.addIssue({ code: 'custom', path: ['contractId'], message: 'Selecione o contrato da empresa' });
    }
    if (v.customerKind === 'person' && v.contractId) {
      ctx.addIssue({ code: 'custom', path: ['contractId'], message: 'Contrato só na venda à empresa' });
    }
    if (v.customerKind === 'company' && v.agreement) {
      ctx.addIssue({ code: 'custom', path: ['agreement'], message: 'O convênio é só da venda à pessoa' });
    }
  })
  .meta({ id: 'SaleCreateRequest' });
export type SaleCreateRequest = z.input<typeof SaleCreateRequestSchema>;

/**
 * Edição do rascunho: o tipo de cliente e o contrato ficam os da criação. O pagador vem na venda a pessoa e
 * fica nulo na venda à empresa (a API confere com o rascunho; o beneficiário da vacina, também).
 */
export const SaleUpdateRequestSchema = z
  .object({ ...saleDraftFields, version: VersionSchema })
  .meta({ id: 'SaleUpdateRequest' });
export type SaleUpdateRequest = z.input<typeof SaleUpdateRequestSchema>;

export const SaleCancelRequestSchema = z
  .object({ version: VersionSchema, reason: cleanText(3, 300) })
  .meta({ id: 'SaleCancelRequest' });
export type SaleCancelRequest = z.input<typeof SaleCancelRequestSchema>;

/** (0.89.0) Um convênio que vale hoje na unidade, com os preços dele. */
export const SaleAgreementSchema = z
  .object({
    contractId: UuidSchema,
    contractNumber: z.number().int().min(1),
    companyName: z.string(),
    cnpj: z.string(),
    endsOn: IsoDateSchema.nullable(),
    /** Quem tem direito e o que apresentar, como está no contrato. */
    beneficiaries: z.string().nullable(),
    eligibility: z.string().nullable(),
    tableSequence: z.number().int().min(0),
    items: z.array(
      z.object({
        itemKind: SaleItemKindSchema,
        itemId: UuidSchema,
        itemName: z.string(),
        price: MoneyValueSchema,
        /** Doses do pacote. */
        quantity: z.number().int().min(1),
        regularPrice: MoneyValueSchema.nullable(),
      }),
    ),
  })
  .meta({ id: 'SaleAgreement' });
export type SaleAgreement = z.infer<typeof SaleAgreementSchema>;
/** `GET /sales/agreements?unitId=` (`sales.write` na unidade). */
export const SaleAgreementListSchema = listOf(SaleAgreementSchema).meta({ id: 'SaleAgreementList' });
export type SaleAgreementList = z.infer<typeof SaleAgreementListSchema>;
export const SaleAgreementQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type SaleAgreementQuery = z.infer<typeof SaleAgreementQuerySchema>;

const PersonRefSchema = z.object({ personId: UuidSchema, name: z.string() });

/**
 * (0.14.2, M09) Avisos do pacote no rascunho, sem bloquear: o beneficiário fora da faixa etária indicada e o
 * beneficiário que já tomou uma vacina da mesma linha do cartão (aplicação ou dose de outro local).
 */
export const PACKAGE_SALE_WARNINGS = ['age_out_of_range', 'vaccine_already_taken'] as const;
export const PackageSaleWarningSchema = z.enum(PACKAGE_SALE_WARNINGS);
export type PackageSaleWarning = z.infer<typeof PackageSaleWarningSchema>;
export const PACKAGE_SALE_WARNING_LABELS: Record<PackageSaleWarning, string> = {
  age_out_of_range: 'Fora da faixa etária indicada para o pacote',
  vaccine_already_taken: 'Já tomou uma vacina da mesma linha do cartão; confira o cartão antes de vender',
};

/** (0.89.0, ADR-0067) A origem do preço do item: gravada na venda, não muda quando o contrato muda. */
export const SaleItemPriceSourceSchema = z
  .object({
    contractId: UuidSchema,
    contractNumber: z.number().int().min(1),
    companyName: z.string(),
    /** 0 = a lista do cadastro manual. */
    tableSequence: z.number().int().min(0),
    /** O preço da tabela da unidade no mesmo dia, para comparar. */
    regularPrice: MoneyValueSchema.nullable(),
  })
  .meta({ id: 'SaleItemPriceSource' });
export type SaleItemPriceSource = z.infer<typeof SaleItemPriceSourceSchema>;

export const SaleItemSchema = z
  .object({
    id: UuidSchema,
    itemKind: SaleItemKindSchema,
    itemId: UuidSchema,
    itemName: z.string(),
    packageQuote: PackageQuoteSchema.optional(),
    sourceAppointmentItemId: UuidSchema.optional(),
    beneficiary: PersonRefSchema.nullable(),
    quantity: z.number().int().min(1),
    cancelledQuantity: z.number().int().min(0),
    intent: SaleItemIntentSchema.nullable(),
    /** Preço de tabela (ou do contrato) por unidade, copiado no rascunho. */
    listPrice: MoneyValueSchema,
    /** (0.89.0) O contrato e a tabela de onde veio o preço. Ausente = tabela de preços da unidade. */
    priceSource: SaleItemPriceSourceSchema.optional(),
    /** Desconto do próprio item como foi informado no rascunho (para reeditar); o da venda está em `saleDiscount`. */
    discount: DiscountValueSchema.nullable(),
    /** Desconto total do item (o do próprio item mais o rateio do desconto da venda). */
    discountAmount: MoneyValueSchema,
    /** Total do item ainda vigente (sem as doses canceladas). */
    total: MoneyValueSchema,
    /**
     * (0.14.1) Pacote: a versão da composição e a do termo gravadas no item (ADR-0016). Ausente nos outros itens.
     */
    package: z
      .object({
        versionId: UuidSchema,
        versionNumber: z.number().int().min(1),
        termVersion: z.number().int().min(1),
        /** (0.14.2) Avisos do rascunho, sem bloquear (M09 3.2). Vazio depois da confirmação. */
        warnings: z.array(PackageSaleWarningSchema),
        /** (0.87.0, ADR-0065) As pessoas escolhidas para este pacote. Ausente = nada escolhido ainda. */
        parties: PackagePartiesSchema.optional(),
        /** (0.87.0) O termo enviado ou assinado. Ausente = ainda na prévia. */
        term: PackageTermDocumentStatusSchema.optional(),
      })
      .optional(),
  })
  .meta({ id: 'SaleItem' });
export type SaleItem = z.infer<typeof SaleItemSchema>;

export const PAYMENT_METHODS = ['cash', 'pix', 'debit_card', 'credit_card', 'bank_transfer'] as const;
export const PaymentMethodSchema = z.enum(PAYMENT_METHODS, { error: 'Selecione a forma de pagamento' });
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Dinheiro',
  pix: 'PIX',
  debit_card: 'Cartão de débito',
  credit_card: 'Cartão de crédito',
  bank_transfer: 'Transferência',
};

/**
 * Situação da confirmação bancária (2.4.6): PIX e transferência ficam `pending` até o Financeiro
 * baixar o título contra o extrato (4b); cartão, até a baixa do adquirente. Dinheiro: `not_applicable`.
 */
export const BANK_CONFIRMATIONS = ['pending', 'confirmed', 'not_applicable'] as const;
export const BankConfirmationSchema = z.enum(BANK_CONFIRMATIONS);
export type BankConfirmation = z.infer<typeof BankConfirmationSchema>;

export const SalePaymentSchema = z
  .object({
    id: UuidSchema,
    method: PaymentMethodSchema,
    amount: MoneyValueSchema,
    tendered: MoneyValueSchema.nullable(),
    change: MoneyValueSchema.nullable(),
    acquirerName: z.string().nullable(),
    cardBrand: CardBrandSchema.nullable(),
    cardMode: CardModeSchema.nullable(),
    installments: z.number().int().min(1).nullable(),
    nsu: z.string().nullable(),
    pixE2eId: z.string().nullable(),
    bankReference: z.string().nullable(),
    receiptNumber: z.number().int().min(1),
    unitId: UuidSchema,
    sessionId: UuidSchema,
    received: PersonStampSchema,
    bankConfirmation: BankConfirmationSchema,
    /** Pagamento corrigido (lançado errado): não conta no pago (2.4.8). */
    corrected: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'SalePayment' });
export type SalePayment = z.infer<typeof SalePaymentSchema>;

/** `cancelled` (decisão 28): o pagamento de origem foi marcado como "não recebido" pelo Financeiro. */
export const REFUND_STATUSES = ['pending', 'sent_to_finance', 'done', 'rerouted', 'cancelled'] as const;
export const RefundStatusSchema = z.enum(REFUND_STATUSES);
export type RefundStatus = z.infer<typeof RefundStatusSchema>;
export const REFUND_STATUS_LABELS: Record<RefundStatus, string> = {
  pending: 'A executar',
  sent_to_finance: 'Com o Financeiro',
  done: 'Feita',
  rerouted: 'Trocada por outra forma',
  cancelled: 'Cancelada (pagamento não recebido)',
};

export const REFUND_METHODS = ['cash', 'card_reversal', 'pix', 'bank_transfer'] as const;
export const RefundMethodSchema = z.enum(REFUND_METHODS, { error: 'Selecione a forma da devolução' });
export type RefundMethod = z.infer<typeof RefundMethodSchema>;
export const REFUND_METHOD_LABELS: Record<RefundMethod, string> = {
  cash: 'Dinheiro do caixa',
  card_reversal: 'Estorno na maquininha',
  pix: 'PIX para o pagador',
  bank_transfer: 'Transferência para o pagador',
};

export const SaleRefundSchema = z
  .object({
    id: UuidSchema,
    saleId: UuidSchema,
    saleNumber: z.number().int().min(1),
    unitId: UuidSchema,
    paymentId: UuidSchema,
    paymentMethod: PaymentMethodSchema,
    method: RefundMethodSchema,
    amount: MoneyValueSchema,
    status: RefundStatusSchema,
    /** Chave PIX do pagador mascarada (a chave inteira só para o Financeiro, auditado). */
    pixKeyMasked: z.string().nullable(),
    reversalNsu: z.string().nullable(),
    receiptNumber: z.number().int().min(1).nullable(),
    created: PersonStampSchema,
    executed: PersonStampSchema.nullable(),
    rerouted: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'SaleRefund' });
export type SaleRefund = z.infer<typeof SaleRefundSchema>;

/** (0.14.2, M09 P6) `package_swap`: troca a vacina de uma dose pendente de pacote por outra da mesma linha do cartão. */
export const SALE_REQUEST_KINDS = ['discount', 'payment_correction', 'cancellation', 'package_swap'] as const;
export const SaleRequestKindSchema = z.enum(SALE_REQUEST_KINDS, { error: 'Selecione o tipo do pedido' });
export type SaleRequestKind = z.infer<typeof SaleRequestKindSchema>;
export const SALE_REQUEST_KIND_LABELS: Record<SaleRequestKind, string> = {
  discount: 'Desconto acima da alçada',
  payment_correction: 'Correção de pagamento',
  cancellation: 'Cancelamento com devolução',
  package_swap: 'Troca de vacina do pacote',
};

export const SALE_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export const SaleRequestStatusSchema = z.enum(SALE_REQUEST_STATUSES);
export type SaleRequestStatus = z.infer<typeof SaleRequestStatusSchema>;
export const SALE_REQUEST_STATUS_LABELS: Record<SaleRequestStatus, string> = {
  pending: 'Aguardando aprovação',
  approved: 'Aprovado',
  rejected: 'Rejeitado',
  withdrawn: 'Retirado',
};

/** Parcela da fatura (título `sale_invoice` a receber da empresa; 4b). */
export const SaleInvoiceInstallmentSchema = z
  .object({
    titleId: UuidSchema,
    installment: z.number().int().min(1),
    installments: z.number().int().min(1),
    dueOn: IsoDateSchema,
    amount: MoneyValueSchema,
    settledAmount: MoneyValueSchema,
    status: FinanceTitleStatusSchema,
  })
  .meta({ id: 'SaleInvoiceInstallment' });
export type SaleInvoiceInstallment = z.infer<typeof SaleInvoiceInstallmentSchema>;

/**
 * Pedido de aprovação, com TUDO o que se aprova (lição F1 da Etapa 3): os valores da venda, o
 * percentual, o pagamento a corrigir, os itens e o plano de devolução.
 */
export const SaleRequestSchema = z
  .object({
    id: UuidSchema,
    saleId: UuidSchema,
    saleNumber: z.number().int().min(1).nullable(),
    unitId: UuidSchema,
    kind: SaleRequestKindSchema,
    status: SaleRequestStatusSchema,
    /** Versão da venda que o aprovador vê; a aprovação a confere (`resource.version_conflict`). */
    saleVersion: z.number().int().min(1),
    /** (0.6.4) Venda a pessoa ou à empresa: a fila de aprovações não precisa ler a venda. */
    customerKind: SaleCustomerKindSchema,
    payerName: z.string(),
    grossTotal: MoneyValueSchema,
    discountTotal: MoneyValueSchema,
    total: MoneyValueSchema,
    /** Desconto: percentual efetivo pedido; `courtesy` quando o total é zero. */
    discountPercent: PercentValueSchema.nullable(),
    courtesy: z.boolean(),
    /** Correção: o pagamento lançado errado. */
    payment: SalePaymentSchema.nullable(),
    /** Cancelamento: itens, doses e o total da venda depois do cancelamento. */
    items: z.array(
      z.object({
        itemId: UuidSchema,
        itemName: z.string(),
        beneficiaryName: z.string().nullable(),
        quantity: z.number().int().min(1),
        amount: MoneyValueSchema,
      }),
    ),
    newTotal: MoneyValueSchema.nullable(),
    refundPlan: z.array(
      z.object({
        paymentId: UuidSchema,
        paymentMethod: PaymentMethodSchema,
        method: RefundMethodSchema,
        amount: MoneyValueSchema,
        /** (0.6.4) Quem recebeu o pagamento: não decide a devolução dele (decisão 22). */
        receivedById: UuidSchema.nullable(),
      }),
    ),
    refundTotal: MoneyValueSchema,
    hasPixKey: z.boolean(),
    /** (0.14.2) Troca de vacina do pacote: a dose e as duas vacinas (mesma linha do cartão, sem diferença de preço). */
    swap: z
      .object({
        entitlementId: UuidSchema,
        fromVaccineId: UuidSchema,
        fromVaccineName: z.string(),
        toVaccineId: UuidSchema,
        toVaccineName: z.string(),
      })
      .optional(),
    /** (0.6.4) Fatura atual da venda à empresa (vazia na venda a pessoa), para o cartão de aprovação. */
    invoice: z.array(SaleInvoiceInstallmentSchema),
    reason: z.string().nullable(),
    requested: PersonStampSchema,
    decided: PersonStampSchema.nullable(),
    decisionNote: z.string().nullable(),
  })
  .meta({ id: 'SaleRequest' });
export type SaleRequest = z.infer<typeof SaleRequestSchema>;

/** Empresa e contrato da venda à empresa (4b). */
export const SaleCompanySchema = z
  .object({
    companyId: UuidSchema,
    cnpj: CnpjValueSchema,
    corporateName: z.string(),
    tradeName: z.string().nullable(),
    contractId: UuidSchema,
    contractNumber: z.number().int().min(1),
  })
  .meta({ id: 'SaleCompany' });
export type SaleCompany = z.infer<typeof SaleCompanySchema>;

export const SaleSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    legalEntityId: UuidSchema,
    /** Número por unidade, dado na confirmação (nulo no rascunho). */
    number: z.number().int().min(1).nullable(),
    customerKind: SaleCustomerKindSchema,
    payer: PersonRefSchema.nullable(),
    /** Venda à empresa (4b): a empresa e o contrato; nulo na venda a pessoa. */
    company: SaleCompanySchema.nullable(),
    /** (0.89.0) O convênio da venda à pessoa e quem confirmou o direito. */
    agreement: z
      .object({
        contractId: UuidSchema,
        contractNumber: z.number().int().min(1),
        companyName: z.string(),
        confirmed: PersonStampSchema,
      })
      .optional(),
    billing: SaleBillingSchema,
    /** Fatura da venda à empresa: as parcelas a receber (vazia na venda a pessoa e na cortesia). */
    invoice: z.array(SaleInvoiceInstallmentSchema),
    status: SaleStatusSchema,
    paymentStatus: SalePaymentStatusSchema,
    grossTotal: MoneyValueSchema,
    discountTotal: MoneyValueSchema,
    total: MoneyValueSchema,
    paidTotal: MoneyValueSchema,
    refundedTotal: MoneyValueSchema,
    refundPendingTotal: MoneyValueSchema,
    /** total − (pago − devolvido − devolução pendente): quanto ainda falta receber. */
    openBalance: MoneyValueSchema,
    /** Desconto da venda informado no rascunho (para reeditar). */
    saleDiscount: DiscountValueSchema.nullable(),
    items: z.array(SaleItemSchema),
    payments: z.array(SalePaymentSchema),
    refunds: z.array(SaleRefundSchema),
    requests: z.array(SaleRequestSchema),
    entitlements: z.object({
      pending: z.number().int().min(0),
      cancelled: z.number().int().min(0),
      /** Os estados do M07/M08 (agendado, reservado, aplicado) entram na Etapa 5. */
      other: z.number().int().min(0),
    }),
    notes: z.string().nullable(),
    created: PersonStampSchema,
    confirmed: PersonStampSchema.nullable(),
    cancelled: ReasonStampSchema.nullable(),
    version: z.number().int().min(1),
  })
  .meta({ id: 'Sale' });
export type Sale = z.infer<typeof SaleSchema>;

export const SaleListItemSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    number: z.number().int().min(1).nullable(),
    status: SaleStatusSchema,
    paymentStatus: SalePaymentStatusSchema,
    customerKind: SaleCustomerKindSchema,
    payerName: z.string().nullable(),
    /** Venda à empresa: nome fantasia (ou razão social) da empresa. */
    companyName: z.string().nullable(),
    /** Resumo dos itens ("Influenza tetravalente × 2, Taxa domiciliar"). */
    itemsLabel: z.string(),
    total: MoneyValueSchema,
    openBalance: MoneyValueSchema,
    createdAt: IsoDateTimeSchema,
    createdByName: z.string(),
    confirmedAt: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'SaleListItem' });
export type SaleListItem = z.infer<typeof SaleListItemSchema>;

export const SaleListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  status: SaleStatusSchema.optional(),
  paymentStatus: SalePaymentStatusSchema.optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
  operatorId: z.uuid({ error: 'Selecione o operador' }).optional(),
  personId: z.uuid({ error: 'Selecione a pessoa' }).optional(),
  /** Vendas à empresa (4b). */
  companyId: z.uuid({ error: 'Selecione a empresa' }).optional(),
  /** Confirmadas há mais de 24 h sem nenhum pagamento (alerta da unidade; só a venda de balcão). */
  unpaidOver24h: booleanQuery().optional(),
});
export type SaleListQuery = z.input<typeof SaleListQuerySchema>;
export const SalePageSchema = pageOf(SaleListItemSchema).meta({ id: 'SalePage' });
export type SalePage = z.infer<typeof SalePageSchema>;

// ---------------------------------------------------------------- pagamento no balcão (2.4.6)

/** Código E2E do PIX: 32 caracteres alfanuméricos, começando por "E" (padrão do Banco Central). */
export const PIX_E2E_PATTERN = /^E[0-9A-Za-z]{31}$/;
export const PixE2eIdSchema = z
  .string({ error: 'Informe o código E2E do PIX' })
  .trim()
  .regex(PIX_E2E_PATTERN, 'O código E2E tem 32 caracteres e começa com E (veja o comprovante do PIX)');
const NsuSchema = z
  .string({ error: 'Informe o NSU' })
  .trim()
  .regex(/^[0-9A-Za-z]{4,20}$/, 'Use de 4 a 20 letras ou números, como no comprovante da maquininha');

/**
 * M10b (decisão M10-3): `GET /sales/other-units` (`sales.cash.operate` na unidade do caixa). O caixa de uma unidade acha
 * a venda de outra unidade do mesmo CNPJ pelo número e pela pessoa que paga, para receber o saldo. Só o resumo, com a
 * leitura auditada.
 */
export const SaleOtherUnitQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade do caixa' }),
  number: z.coerce.number({ error: 'Informe o número da venda' }).int().min(1).max(999_999_999),
  personId: z.uuid({ error: 'Selecione a pessoa que paga' }),
});
export type SaleOtherUnitQuery = z.input<typeof SaleOtherUnitQuerySchema>;
export type SaleOtherUnitQueryParsed = z.output<typeof SaleOtherUnitQuerySchema>;

export const SaleOtherUnitSummarySchema = z
  .object({
    version: VersionSchema.optional(),
    id: UuidSchema,
    number: z.number().int().min(1),
    unit: z.object({ id: UuidSchema, name: z.string() }),
    /** A vacina só aparece pelo nome quando o beneficiário é quem paga ou dependente dele (decisão 26); senão, "Vacina". */
    items: z.array(z.object({ itemName: z.string(), quantity: z.number().int().min(1), total: MoneySchema })),
    total: MoneySchema,
    paid: MoneySchema,
    openBalance: MoneySchema,
  })
  .meta({ id: 'SaleOtherUnitSummary' });
export type SaleOtherUnitSummary = z.infer<typeof SaleOtherUnitSummarySchema>;
export const SaleOtherUnitListSchema = listOf(SaleOtherUnitSummarySchema).meta({ id: 'SaleOtherUnitList' });
export type SaleOtherUnitList = z.infer<typeof SaleOtherUnitListSchema>;

export const SalePaymentCreateRequestSchema = z
  .discriminatedUnion('method', [
    z.object({
      saleVersion: VersionSchema.optional(),
      method: z.literal('cash'),
      amount: MoneySchema,
      /** Valor entregue pelo cliente (≥ valor pago); o troco é informativo. */
      tendered: MoneySchema,
    }),
    z.object({
      saleVersion: VersionSchema.optional(),
      method: z.literal('pix'),
      amount: MoneySchema,
      pixE2eId: PixE2eIdSchema,
    }),
    z.object({
      saleVersion: VersionSchema.optional(),
      method: z.literal('bank_transfer'),
      amount: MoneySchema,
      bankReference: cleanText(1, 40).nullable().default(null),
    }),
    z.object({
      saleVersion: VersionSchema.optional(),
      method: z.literal('debit_card'),
      amount: MoneySchema,
      acquirerId: z.uuid({ error: 'Selecione a maquininha' }),
      cardBrand: CardBrandSchema,
      nsu: NsuSchema,
    }),
    z.object({
      saleVersion: VersionSchema.optional(),
      method: z.literal('credit_card'),
      amount: MoneySchema,
      acquirerId: z.uuid({ error: 'Selecione a maquininha' }),
      cardBrand: CardBrandSchema,
      nsu: NsuSchema,
      cardMode: z.enum(['credit', 'installment_merchant', 'installment_issuer'], { error: 'Selecione o modo' }),
      installments: z.number({ error: 'Informe as parcelas' }).int().min(1).max(MAX_CARD_INSTALLMENTS),
    }),
  ])
  .superRefine((v, ctx) => {
    if (Number(v.amount) <= 0)
      ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Informe um valor maior que zero' });
    if (v.method === 'cash' && Number(v.tendered) < Number(v.amount)) {
      ctx.addIssue({ code: 'custom', path: ['tendered'], message: 'O valor entregue é menor que o valor pago' });
    }
    if (v.method === 'credit_card') {
      if (v.cardMode === 'credit' && v.installments !== 1) {
        ctx.addIssue({ code: 'custom', path: ['installments'], message: 'Crédito à vista é em 1 parcela' });
      }
      if (v.cardMode !== 'credit' && v.installments < 2) {
        ctx.addIssue({ code: 'custom', path: ['installments'], message: 'O parcelado começa em 2 parcelas' });
      }
    }
  })
  .meta({ id: 'SalePaymentCreateRequest' });
export type SalePaymentCreateRequest = z.input<typeof SalePaymentCreateRequestSchema>;

// ---------------------------------------------------------------- troca, beneficiário, pedidos (2.4.8)

/** Troca sem devolução (N10): cancela doses de itens e inclui itens novos na mesma transação. */
export const SaleExchangeRequestSchema = z
  .object({
    version: VersionSchema,
    cancel: z
      .array(z.object({ itemId: z.uuid(), quantity: z.number().int().min(1).max(MAX_DOSES_PER_ITEM) }))
      .min(1, 'Selecione o que sai')
      .max(MAX_SALE_ITEMS)
      .refine((items) => hasNoDuplicates(items.map((i) => i.itemId)), 'Cada item aparece uma vez'),
    add: SaleItemsSchema,
    reason: cleanText(3, 300),
  })
  // A troca é da venda a pessoa: cada vacina nova tem o beneficiário.
  .superRefine((v, ctx) => {
    v.add.forEach((item, i) => {
      if (item.sourceAppointmentItemId) {
        ctx.addIssue({
          code: 'custom',
          path: ['add', i, 'sourceAppointmentItemId'],
          message: 'Use uma nova venda para importar um item da agenda',
        });
      }
      if (item.itemKind === 'vaccine' && !item.beneficiaryPersonId) {
        ctx.addIssue({
          code: 'custom',
          path: ['add', i, 'beneficiaryPersonId'],
          message: 'Selecione quem vai receber a vacina',
        });
      }
    });
  })
  .meta({ id: 'SaleExchangeRequest' });
export type SaleExchangeRequest = z.input<typeof SaleExchangeRequestSchema>;

export const EntitlementBeneficiaryRequestSchema = z
  .object({ beneficiaryPersonId: z.uuid({ error: 'Selecione o beneficiário' }), reason: cleanText(3, 300) })
  .meta({ id: 'EntitlementBeneficiaryRequest' });
export type EntitlementBeneficiaryRequest = z.input<typeof EntitlementBeneficiaryRequestSchema>;

const PIX_KEY_MESSAGE = 'Use CPF, CNPJ, telefone com +55 e DDD, e-mail ou a chave aleatória';
const PIX_EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/;
const PIX_EVP = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Forma canônica da chave PIX (formatos do DICT do Banco Central): e-mail e chave aleatória em
 * minúsculas, telefone `+55DDDnúmero`, CPF e CNPJ sem máscara. Fora dos formatos, o texto volta como
 * veio e a validação o recusa (revisão da 4a, S17: nada de texto livre cifrado).
 */
export function normalizePixKey(raw: string): string {
  const value = raw.trim();
  if (PIX_EMAIL.test(value) || PIX_EVP.test(value.toLowerCase())) return value.toLowerCase();
  if (value.startsWith('+')) return `+${value.replace(/\D/g, '')}`;
  const compact = value.replace(/[.\-/\s]/g, '').toUpperCase();
  return /^[0-9A-Z]{14}$|^\d{11}$/.test(compact) ? compact : value;
}

export function isPixKey(key: string): boolean {
  if (key.length > 77) return false;
  if (PIX_EMAIL.test(key) || PIX_EVP.test(key)) return true;
  if (key.startsWith('+')) return /^\+55\d{10,11}$/.test(key);
  if (/^\d{11}$/.test(key)) return isValidCpf(key);
  return /^[0-9A-Z]{12}\d{2}$/.test(key) && isValidCnpj(key);
}

/**
 * Chave PIX do pagador para a devolução por PIX ou transferência. Guardada CIFRADA (ADR-0009),
 * nunca no JSON do pedido nem na auditoria; mostrada mascarada.
 */
export const PixKeySchema = z
  .string({ error: 'Informe a chave PIX do pagador' })
  .max(80, { message: PIX_KEY_MESSAGE, abort: true })
  .overwrite(normalizePixKey)
  .refine(isPixKey, PIX_KEY_MESSAGE)
  .meta({ description: 'Chave PIX do pagador: CPF, CNPJ, telefone com +55, e-mail ou chave aleatória' });

export const SaleRequestCreateRequestSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('payment_correction'),
      version: VersionSchema,
      paymentId: z.uuid({ error: 'Selecione o pagamento' }),
      reason: cleanText(3, 300),
    }),
    z.object({
      kind: z.literal('cancellation'),
      version: VersionSchema,
      items: z
        .array(
          z
            .object({
              itemId: z.uuid(),
              quantity: z.number().int().min(1).max(MAX_DOSES_PER_ITEM),
              /**
               * (0.14.2) Pacote: as doses a aplicar que saem; `quantity` é o número delas. A devolução segue o P4
               * (`packageRefundCents`): as doses aplicadas e as que ficam valem pelo preço avulso.
               */
              entitlementIds: z
                .array(z.uuid())
                .min(1)
                .max(MAX_DOSES_PER_ITEM)
                .refine(hasNoDuplicates, 'Cada dose aparece uma vez')
                .optional(),
            })
            .refine((i) => !i.entitlementIds || i.entitlementIds.length === i.quantity, {
              path: ['quantity'],
              message: 'A quantidade é o número de doses escolhidas',
            }),
        )
        .min(1, 'Selecione o que será cancelado')
        .max(MAX_SALE_ITEMS)
        .refine((items) => hasNoDuplicates(items.map((i) => i.itemId)), 'Cada item aparece uma vez'),
      /** Quanto devolver de cada pagamento confirmado; a soma é conferida no servidor (2.4.8). */
      refundPlan: z
        .array(z.object({ paymentId: z.uuid(), method: RefundMethodSchema, amount: MoneySchema }))
        .max(20)
        .refine((items) => hasNoDuplicates(items.map((i) => i.paymentId)), 'Cada pagamento aparece uma vez'),
      pixKey: PixKeySchema.nullable().default(null),
      reason: cleanText(3, 300),
    }),
  ])
  .superRefine((v, ctx) => {
    if (v.kind !== 'cancellation') return;
    const needsKey = v.refundPlan.some((p) => p.method === 'pix' || p.method === 'bank_transfer');
    if (needsKey && !v.pixKey) {
      ctx.addIssue({ code: 'custom', path: ['pixKey'], message: 'Informe a chave PIX do pagador' });
    }
    if (!needsKey && v.pixKey) {
      ctx.addIssue({
        code: 'custom',
        path: ['pixKey'],
        message: 'A chave PIX só vale para devolução por PIX ou transferência',
      });
    }
  })
  .meta({ id: 'SaleRequestCreateRequest' });
export type SaleRequestCreateRequest = z.input<typeof SaleRequestCreateRequestSchema>;

/**
 * (0.14.2, M09 P6) `POST /sales/:id/package-swap` (`sales.write`): pede a troca da vacina de uma dose PENDENTE do pacote
 * por outra da mesma linha do cartão, sem diferença de preço → `SaleRequest` do tipo `package_swap` (201). Aprovar e
 * recusar seguem `/sale-requests/:id/approve` e `/reject`, por outra pessoa com `sales.approve`.
 */
export const SalePackageSwapRequestSchema = z
  .object({
    version: VersionSchema,
    entitlementId: z.uuid({ error: 'Selecione a dose do pacote' }),
    vaccineId: z.uuid({ error: 'Selecione a vacina nova' }),
    reason: cleanText(3, 300),
  })
  .meta({ id: 'SalePackageSwapRequest' });
export type SalePackageSwapRequest = z.input<typeof SalePackageSwapRequestSchema>;

export const SaleRequestApproveRequestSchema = z
  .object({ saleVersion: VersionSchema, note: cleanText(1, 300).nullable().default(null) })
  .meta({ id: 'SaleRequestApproveRequest' });
export type SaleRequestApproveRequest = z.input<typeof SaleRequestApproveRequestSchema>;

export const SaleRequestRejectRequestSchema = z
  .object({ reason: cleanText(3, 300) })
  .meta({ id: 'SaleRequestRejectRequest' });
export type SaleRequestRejectRequest = z.input<typeof SaleRequestRejectRequestSchema>;

export const SaleRequestListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  status: SaleRequestStatusSchema.optional(),
  kind: SaleRequestKindSchema.optional(),
  awaitingMyApproval: booleanQuery().optional(),
});
export type SaleRequestListQuery = z.input<typeof SaleRequestListQuerySchema>;
export const SaleRequestPageSchema = pageOf(SaleRequestSchema).meta({ id: 'SaleRequestPage' });
export type SaleRequestPage = z.infer<typeof SaleRequestPageSchema>;

export const SaleRefundListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  status: RefundStatusSchema.optional(),
});
export type SaleRefundListQuery = z.input<typeof SaleRefundListQuerySchema>;
export const SaleRefundPageSchema = pageOf(SaleRefundSchema).meta({ id: 'SaleRefundPage' });
export type SaleRefundPage = z.infer<typeof SaleRefundPageSchema>;

/** Execução da devolução: dinheiro sai do caixa da sessão aberta; cartão informa o NSU do estorno. */
export const SaleRefundExecuteRequestSchema = z
  .object({ reversalNsu: NsuSchema.nullable().default(null) })
  .meta({ id: 'SaleRefundExecuteRequest' });
export type SaleRefundExecuteRequest = z.input<typeof SaleRefundExecuteRequestSchema>;

/** Devolução que não sai pela forma planejada: outra pessoa com `sales.approve` troca a forma. */
export const SaleRefundRerouteRequestSchema = z
  .object({
    method: z.enum(['cash', 'pix', 'bank_transfer'], { error: 'Selecione a nova forma' }),
    pixKey: PixKeySchema.nullable().default(null),
    reason: cleanText(3, 300),
  })
  .superRefine((v, ctx) => {
    if (v.method !== 'cash' && !v.pixKey)
      ctx.addIssue({ code: 'custom', path: ['pixKey'], message: 'Informe a chave PIX do pagador' });
  })
  .meta({ id: 'SaleRefundRerouteRequest' });
export type SaleRefundRerouteRequest = z.input<typeof SaleRefundRerouteRequestSchema>;

// ---------------------------------------------------------------- direitos de dose (2.1.4)

export const DOSE_ENTITLEMENT_STATUSES = [
  'pending',
  'scheduled',
  'reserved',
  'applied',
  'cancelled',
  'expired',
] as const;
export const DoseEntitlementStatusSchema = z.enum(DOSE_ENTITLEMENT_STATUSES);
export type DoseEntitlementStatus = z.infer<typeof DoseEntitlementStatusSchema>;
export const DOSE_ENTITLEMENT_STATUS_LABELS: Record<DoseEntitlementStatus, string> = {
  pending: 'A aplicar',
  scheduled: 'Agendada',
  reserved: 'Reservada',
  applied: 'Aplicada',
  cancelled: 'Cancelada',
  expired: 'Expirada',
};

export const DoseEntitlementSchema = z
  .object({
    id: UuidSchema,
    saleId: UuidSchema,
    saleNumber: z.number().int().min(1),
    saleItemId: UuidSchema,
    soldUnitId: UuidSchema,
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    beneficiary: PersonRefSchema.nullable(),
    doseIndex: z.number().int().min(1),
    intent: SaleItemIntentSchema,
    status: DoseEntitlementStatusSchema,
    /** Preenchida pelo M08 (Etapa 5): a unidade que aplicou. */
    applicationUnitId: UuidSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    cancelledAt: IsoDateTimeSchema.nullable(),
    /**
     * (0.14.1) Dose de pacote: o pacote, a posição da vacina na composição, a dose dela ("dose 2 de 3"), o preço
     * avulso da data da venda e a parte do total do pacote (ADR-0016). Ausente nas doses avulsas.
     */
    package: z
      .object({
        packageId: UuidSchema,
        packageName: z.string(),
        position: z.number().int().min(1),
        vaccineDoses: z.number().int().min(1),
        listPrice: MoneyValueSchema,
        allocatedAmount: MoneyValueSchema,
        /** (0.14.2) Previsão da dose (`packageDueDates`): a partir da venda ou da dose anterior mais o intervalo. */
        dueAt: IsoDateTimeSchema,
        /** (0.19.0, Q2) Último dia de uso (`packageUsableUntil`); nulo = sem prazo. */
        usableUntil: z.iso.date().nullable(),
        /** Prazo vencido no fuso da unidade da venda: a dose não é aplicada nem agendada; o valor volta pelo cancelamento. */
        expired: z.boolean(),
      })
      .optional(),
  })
  .meta({ id: 'DoseEntitlement' });
export type DoseEntitlement = z.infer<typeof DoseEntitlementSchema>;

/**
 * `GET /dose-entitlements` (`sales.read` ou `applications.write` na unidade): as doses vendidas na unidade e, com a
 * pessoa (`personId`), também as vendidas em outra unidade que valem nesta (M09 Q1 e M10-2).
 * - (0.37.0) `entitlementId`: só aquela dose, se ela vale na unidade pedida (vendida nela ou, vendida em outra, entre
 *   as que valem nesta para a pessoa da dose); senão, a página vazia. É como a fila da sala de vacina abre a dose do
 *   link da agenda (`/aplicacoes?entitlementId=`) sem pôr a pessoa na URL. Os outros filtros continuam valendo.
 */
export const DoseEntitlementListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  saleId: z.uuid().optional(),
  personId: z.uuid().optional(),
  status: DoseEntitlementStatusSchema.optional(),
  entitlementId: z.uuid().optional(),
});
export type DoseEntitlementListQuery = z.input<typeof DoseEntitlementListQuerySchema>;
export const DoseEntitlementPageSchema = pageOf(DoseEntitlementSchema).meta({ id: 'DoseEntitlementPage' });
export type DoseEntitlementPage = z.infer<typeof DoseEntitlementPageSchema>;

// ---------------------------------------------------------------- recibos (2.1.10)

export const RECEIPT_NOTICE = 'Este documento não é nota fiscal.';

/** Recibo de pagamento ou comprovante de devolução (para a assinatura do cliente). */
export const SaleReceiptSchema = z
  .object({
    kind: z.enum(['payment', 'refund']),
    number: z.number().int().min(1),
    /** Já foi impresso antes: a tela marca "2ª via". */
    copy: z.boolean(),
    unit: z.object({ name: z.string(), legalEntityName: z.string(), cnpj: z.string() }),
    saleNumber: z.number().int().min(1),
    payerName: z.string(),
    items: z.array(
      z.object({
        itemName: z.string(),
        beneficiaryName: z.string().nullable(),
        quantity: z.number().int().min(1),
        total: MoneyValueSchema,
      }),
    ),
    method: z.string(),
    amount: MoneyValueSchema,
    change: MoneyValueSchema.nullable(),
    installments: z.number().int().min(1).nullable(),
    saleTotal: MoneyValueSchema,
    openBalance: MoneyValueSchema,
    issuedAt: IsoDateTimeSchema,
    operatorName: z.string(),
    notice: z.literal(RECEIPT_NOTICE),
  })
  .meta({ id: 'SaleReceipt' });
export type SaleReceipt = z.infer<typeof SaleReceiptSchema>;

// ---------------------------------------------------------------- resumo e alertas (2.1.19, 2.1.21)

/**
 * Agrupamentos do resumo (item 19 da proposta):
 * - `day` e `item`: o vendido vigente pela data da confirmação (o cancelado aparece em `cancellations`);
 * - `operator` e `method`: o recebido pela data do dinheiro, com o devolvido no período em `refunded`;
 * - `cancellations`: cancelamentos aprovados e vendas canceladas sem pagamento, por quem pediu;
 * - `cash_differences`: sessões fechadas com diferença, por operador (o total tem sinal).
 */
export const SALES_SUMMARY_GROUPS = ['day', 'item', 'operator', 'method', 'cancellations', 'cash_differences'] as const;
export const SalesSummaryGroupSchema = z.enum(SALES_SUMMARY_GROUPS, { error: 'Selecione o agrupamento' });
export type SalesSummaryGroup = z.infer<typeof SalesSummaryGroupSchema>;
export const SALES_SUMMARY_GROUP_LABELS: Record<SalesSummaryGroup, string> = {
  day: 'Vendido por dia',
  item: 'Vendido por item',
  operator: 'Recebido por operador',
  method: 'Recebido por forma',
  cancellations: 'Cancelamentos por operador',
  cash_differences: 'Diferenças de caixa por operador',
};

/**
 * Por operador, por forma, cancelamentos e diferenças de caixa exigem `sales.approve` (sigilo do
 * esperado do caixa, S1).
 */
export const SalesSummaryQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  from: IsoDateSchema,
  to: IsoDateSchema,
  groupBy: SalesSummaryGroupSchema,
});
export type SalesSummaryQuery = z.input<typeof SalesSummaryQuerySchema>;

export const SalesSummarySchema = z
  .object({
    groupBy: SalesSummaryGroupSchema,
    rows: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        count: z.number().int().min(0),
        /** Com sinal só em `cash_differences` (falta é negativa). */
        total: SignedMoneyValueSchema,
        /** Devolvido no período (`operator` e `method`); nulo nos outros agrupamentos. */
        refunded: MoneyValueSchema.nullable(),
      }),
    ),
    total: SignedMoneyValueSchema,
  })
  .meta({ id: 'SalesSummary' });
export type SalesSummary = z.infer<typeof SalesSummarySchema>;

export const SALES_ALERT_KINDS = [
  'cash_session_day_over',
  'cash_opening_review',
  'cash_closing_to_confirm',
  'cash_withdrawal_to_receive',
  'cash_supply_to_confirm',
  'sale_request_pending',
  'refund_to_execute',
  'sale_unpaid_24h',
  // (0.14.2, M09 P3) As doses do pacote não vencem; a unidade é avisada da dose atrasada e do pacote parado.
  'package_dose_overdue',
  'package_stalled',
  // (0.19.0, Q2) Prazo vencido com dose a aplicar: o valor dela volta pelo cancelamento (P4), sem perda.
  'package_expired',
] as const;
export const SalesAlertKindSchema = z.enum(SALES_ALERT_KINDS);
export type SalesAlertKind = z.infer<typeof SalesAlertKindSchema>;

export const SalesAlertSchema = z
  .object({
    kind: SalesAlertKindSchema,
    unitId: UuidSchema,
    refId: UuidSchema,
    message: z.string(),
    createdAt: IsoDateTimeSchema,
  })
  .meta({ id: 'SalesAlert' });
export type SalesAlert = z.infer<typeof SalesAlertSchema>;
export const SalesAlertListSchema = listOf(SalesAlertSchema).meta({ id: 'SalesAlertList' });
export type SalesAlertList = z.infer<typeof SalesAlertListSchema>;
export const SalesAlertQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type SalesAlertQuery = z.input<typeof SalesAlertQuerySchema>;

/** Consulta pelo corpo para não expor a identificação da pessoa em URLs. */
export const SaleContextRequestSchema = z
  .object({ unitId: UuidSchema, personId: UuidSchema.optional() })
  .meta({ id: 'SaleContextRequest' });
export type SaleContextRequest = z.infer<typeof SaleContextRequestSchema>;

const DoseCount = z.number().int().nonnegative();
export const SaleContextSchema = z
  .object({
    unitId: UuidSchema,
    vaccines: z.array(
      z.object({
        vaccineId: UuidSchema,
        vaccineName: z.string(),
        physical: DoseCount,
        available: DoseCount,
        reserved: DoseCount,
        pending: DoseCount,
        expired: DoseCount,
        blocked: DoseCount,
        quarantine: DoseCount,
        recalled: DoseCount,
        inTransit: DoseCount,
        /** Reservas elegíveis para vender na chegada, da pessoa consultada, já descontadas de available. */
        ownReserved: DoseCount,
        /** Compromissos imediatos de hoje sem reserva. Não são movimentos de estoque. */
        promised: DoseCount,
        products: z.array(
          z.object({ id: UuidSchema, name: z.string(), gtin: z.string().nullable(), available: DoseCount }),
        ),
      }),
    ),
    entitlements: z.array(
      z.object({
        id: UuidSchema,
        saleItemId: UuidSchema,
        vaccineId: UuidSchema,
        vaccineName: z.string(),
        status: DoseEntitlementStatusSchema,
        /** Só a unidade vendedora exibe a venda. A consulta comercial de outra unidade é auditada no caixa. */
        saleId: UuidSchema.nullable(),
        saleNumber: z.number().int().positive().nullable(),
        paid: z.boolean().nullable(),
        package: z
          .object({
            packageId: UuidSchema,
            packageName: z.string(),
            dueAt: IsoDateTimeSchema,
            expired: z.boolean(),
          })
          .optional(),
      }),
    ),
    appointments: z.array(
      z.object({
        id: UuidSchema,
        startsAt: IsoDateTimeSchema,
        status: z.enum(['scheduled', 'confirmed', 'arrived', 'in_service']),
        /** Itens em aberto ainda sem direito vinculado, em ordem de posição na agenda. */
        itemIds: z.array(UuidSchema),
        vaccineIds: z.array(UuidSchema),
      }),
    ),
    drafts: z.array(z.object({ id: UuidSchema, updatedAt: IsoDateTimeSchema })),
    truncated: z.boolean(),
  })
  .meta({ id: 'SaleContext' });
export type SaleContext = z.infer<typeof SaleContextSchema>;
