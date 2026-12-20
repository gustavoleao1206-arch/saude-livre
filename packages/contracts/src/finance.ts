import { z } from 'zod';
import {
  ActiveStatusSchema,
  cleanText,
  CursorQuerySchema,
  IsoDateTimeSchema,
  listOf,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { MoneySchema, MoneyValueSchema } from './money.js';

/*
 * M06 Financeiro — base da Etapa 4a (0.5.0; `.ai/architecture/M05-M06-vendas-financeiro.md`, ADR-0011).
 * Contas (banco do CNPJ, caixa e cofre da unidade, trânsito do CNPJ) com saldo igual à soma do
 * livro-razão, gravado só pela função `finance_post` do banco; saldo inicial com controle duplo;
 * configurações da unidade; adquirentes e taxas; categorias. Títulos, baixas, transferências e fluxo
 * de caixa entram na 4b (0.6.0).
 * Ler: `finance.read` (sensível). Configurar: `finance.settings.manage` (rede). Saldo inicial:
 * `finance.write` pede, `finance.approve` (rede) aprova — nunca a mesma pessoa.
 */

// ---------------------------------------------------------------- valores com sinal e percentuais

/** Valor com sinal nas RESPOSTAS (saldo de conta bancária, diferença de caixa). */
export const SIGNED_MONEY_VALUE_PATTERN = /^-?\d{1,12}\.\d{2}$/;
export const SignedMoneyValueSchema = z.string().regex(SIGNED_MONEY_VALUE_PATTERN);

/** Percentual de 0 a 100 com até 2 casas, na ENTRADA ("5", "2.49"). */
export const PERCENT_PATTERN = /^\d{1,3}(\.\d{1,2})?$/;
export const PercentSchema = z
  .string({ error: 'Informe o percentual' })
  .trim()
  .regex(PERCENT_PATTERN, 'Use até 2 casas decimais, com ponto (ex.: 2.49)')
  .refine((v) => Number(v) <= 100, 'O percentual vai de 0 a 100')
  .meta({ description: 'Percentual de 0 a 100, texto decimal com ponto', example: '2.49' });
/** Percentual nas RESPOSTAS (sempre 2 casas). */
export const PercentValueSchema = z.string().regex(/^\d{1,3}\.\d{2}$/);

// ---------------------------------------------------------------- contas

export const FINANCE_ACCOUNT_KINDS = ['bank', 'cash_register', 'safe', 'transit'] as const;
export const FinanceAccountKindSchema = z.enum(FINANCE_ACCOUNT_KINDS, { error: 'Selecione o tipo da conta' });
export type FinanceAccountKind = z.infer<typeof FinanceAccountKindSchema>;
export const FINANCE_ACCOUNT_KIND_LABELS: Record<FinanceAccountKind, string> = {
  bank: 'Conta bancária',
  cash_register: 'Caixa',
  safe: 'Cofre',
  transit: 'Em trânsito',
};
/** Tipos que nunca ficam negativos (CHECK do saldo, ADR-0011 §1). */
export const NON_NEGATIVE_ACCOUNT_KINDS: readonly FinanceAccountKind[] = ['cash_register', 'safe', 'transit'];
/** Tipos que se cadastram (a conta de trânsito é criada pelo sistema, uma por CNPJ). */
export const CREATABLE_ACCOUNT_KINDS = ['bank', 'cash_register', 'safe'] as const;

export const FinanceAccountSchema = z
  .object({
    id: UuidSchema,
    kind: FinanceAccountKindSchema,
    name: z.string(),
    legalEntityId: UuidSchema,
    legalEntityName: z.string(),
    /** Caixa e cofre: a unidade. Conta bancária: a unidade padrão (opcional). Trânsito: nulo. */
    unitId: UuidSchema.nullable(),
    unitName: z.string().nullable(),
    bankCode: z.string().nullable(),
    branch: z.string().nullable(),
    accountNumber: z.string().nullable(),
    status: ActiveStatusSchema,
    /**
     * Saldo do razão. Nulo para quem não pode vê-lo: o saldo do caixa e do cofre só aparece com
     * `finance.read` ou `sales.approve` (sigilo da contagem cega, 2.4.7); o saldo total de conta
     * bancária, só com `finance.read` de rede (2.4.12).
     */
    balance: SignedMoneyValueSchema.nullable(),
    /** Já tem movimento: tipo, CNPJ e unidade não mudam mais. */
    hasMovements: z.boolean(),
    version: z.number().int().min(1),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'FinanceAccount' });
export type FinanceAccount = z.infer<typeof FinanceAccountSchema>;

export const FinanceAccountListQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  legalEntityId: z.uuid({ error: 'Selecione o CNPJ' }).optional(),
  kind: FinanceAccountKindSchema.optional(),
  status: ActiveStatusSchema.optional(),
});
export type FinanceAccountListQuery = z.input<typeof FinanceAccountListQuerySchema>;
export const FinanceAccountListSchema = listOf(FinanceAccountSchema).meta({ id: 'FinanceAccountList' });
export type FinanceAccountList = z.infer<typeof FinanceAccountListSchema>;

const BankCodeSchema = z
  .string({ error: 'Informe o código do banco' })
  .trim()
  .regex(/^\d{3}$/, 'Use os 3 dígitos do código do banco (ex.: 001)');
const BranchSchema = z
  .string({ error: 'Informe a agência' })
  .trim()
  .regex(/^\d{1,5}(-[\dXx])?$/, 'Use até 5 dígitos, com o dígito verificador opcional (ex.: 1234-5)');
const AccountNumberSchema = z
  .string({ error: 'Informe o número da conta' })
  .trim()
  .regex(/^\d{1,13}(-[\dXx])?$/, 'Use até 13 dígitos, com o dígito verificador opcional (ex.: 12345-6)');

export const FinanceAccountCreateRequestSchema = z
  .object({
    kind: z.enum(CREATABLE_ACCOUNT_KINDS, { error: 'Selecione o tipo da conta' }),
    name: cleanText(2, 80),
    /** Conta bancária: o CNPJ dono. Caixa e cofre: vem da unidade (o campo é ignorado). */
    legalEntityId: z.uuid({ error: 'Selecione o CNPJ' }).nullable().default(null),
    /** Obrigatória para caixa e cofre; opcional (unidade padrão) para conta bancária. */
    unitId: z.uuid({ error: 'Selecione a unidade' }).nullable().default(null),
    bankCode: BankCodeSchema.nullable().default(null),
    branch: BranchSchema.nullable().default(null),
    accountNumber: AccountNumberSchema.nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'bank') {
      if (!v.legalEntityId) ctx.addIssue({ code: 'custom', path: ['legalEntityId'], message: 'Selecione o CNPJ' });
      for (const field of ['bankCode', 'branch', 'accountNumber'] as const) {
        if (!v[field])
          ctx.addIssue({ code: 'custom', path: [field], message: 'Campo obrigatório para conta bancária' });
      }
    } else {
      if (!v.unitId) ctx.addIssue({ code: 'custom', path: ['unitId'], message: 'Selecione a unidade' });
      for (const field of ['bankCode', 'branch', 'accountNumber'] as const) {
        if (v[field]) ctx.addIssue({ code: 'custom', path: [field], message: 'Só conta bancária tem dados do banco' });
      }
    }
  })
  .meta({ id: 'FinanceAccountCreateRequest' });
export type FinanceAccountCreateRequest = z.input<typeof FinanceAccountCreateRequestSchema>;

/** Só o nome e os dados do banco mudam; tipo, CNPJ e unidade são fixos (2.4.12). */
export const FinanceAccountUpdateRequestSchema = z
  .object({
    name: cleanText(2, 80),
    bankCode: BankCodeSchema.nullable().default(null),
    branch: BranchSchema.nullable().default(null),
    accountNumber: AccountNumberSchema.nullable().default(null),
    version: VersionSchema,
  })
  .meta({ id: 'FinanceAccountUpdateRequest' });
export type FinanceAccountUpdateRequest = z.input<typeof FinanceAccountUpdateRequestSchema>;

export const FinanceVersionRequestSchema = z.object({ version: VersionSchema }).meta({ id: 'FinanceVersionRequest' });
export type FinanceVersionRequest = z.input<typeof FinanceVersionRequestSchema>;

// ---------------------------------------------------------------- saldo inicial (2.4.12)

export const FINANCE_OPENING_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const FinanceOpeningStatusSchema = z.enum(FINANCE_OPENING_STATUSES);
export type FinanceOpeningStatus = z.infer<typeof FinanceOpeningStatusSchema>;
export const FINANCE_OPENING_STATUS_LABELS: Record<FinanceOpeningStatus, string> = {
  pending: 'Aguardando aprovação',
  approved: 'Aprovado',
  rejected: 'Rejeitado',
};

export const FinanceOpeningSchema = z
  .object({
    id: UuidSchema,
    account: z.object({
      id: UuidSchema,
      name: z.string(),
      kind: FinanceAccountKindSchema,
      unitName: z.string().nullable(),
    }),
    amount: MoneyValueSchema,
    note: z.string().nullable(),
    status: FinanceOpeningStatusSchema,
    requested: PersonStampSchema,
    decided: PersonStampSchema.nullable(),
    rejected: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'FinanceOpening' });
export type FinanceOpening = z.infer<typeof FinanceOpeningSchema>;

export const FinanceOpeningListQuerySchema = CursorQuerySchema.extend({
  status: FinanceOpeningStatusSchema.optional(),
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
});
export type FinanceOpeningListQuery = z.input<typeof FinanceOpeningListQuerySchema>;
export const FinanceOpeningPageSchema = pageOf(FinanceOpeningSchema).meta({ id: 'FinanceOpeningPage' });
export type FinanceOpeningPage = z.infer<typeof FinanceOpeningPageSchema>;

/** Pedido de saldo inicial: só antes do primeiro movimento da conta (`finance.opening_closed`). */
export const FinanceOpeningCreateRequestSchema = z
  .object({
    accountId: z.uuid({ error: 'Selecione a conta' }),
    amount: MoneySchema,
    note: cleanText(1, 300).nullable().default(null),
  })
  .meta({ id: 'FinanceOpeningCreateRequest' });
export type FinanceOpeningCreateRequest = z.input<typeof FinanceOpeningCreateRequestSchema>;

export const FinanceRejectRequestSchema = z.object({ reason: cleanText(3, 300) }).meta({ id: 'FinanceRejectRequest' });
export type FinanceRejectRequest = z.input<typeof FinanceRejectRequestSchema>;

// ---------------------------------------------------------------- configurações da unidade

export const FinanceUnitSettingsSchema = z
  .object({
    unitId: UuidSchema,
    unitName: z.string(),
    /** Conta bancária (do CNPJ da unidade) que recebe PIX e transferências do balcão. */
    receivingAccount: z.object({ id: UuidSchema, name: z.string() }).nullable(),
    /** Diferença de caixa que fecha sem conferência (decisão 6; padrão R$ 1,00). */
    cashTolerance: MoneyValueSchema,
    /** Limite por lançamento da despesa paga pelo caixa (decisão 19; padrão R$ 100,00). */
    cashExpenseLimit: MoneyValueSchema,
    /** (0.16.0) Limite por lançamento da receita extra do caixa (decisão 36; padrão R$ 500,00). */
    cashIncomeLimit: MoneyValueSchema,
    version: z.number().int().min(1),
  })
  .meta({ id: 'FinanceUnitSettings' });
export type FinanceUnitSettings = z.infer<typeof FinanceUnitSettingsSchema>;

export const FinanceUnitSettingsUpdateRequestSchema = z
  .object({
    receivingAccountId: z.uuid({ error: 'Selecione a conta' }).nullable(),
    cashTolerance: MoneySchema,
    cashExpenseLimit: MoneySchema,
    /** (0.16.0) Sem o campo, o limite da receita extra não muda. Acima de R$ 1.000,00, só o Administrador. */
    cashIncomeLimit: MoneySchema.optional(),
    version: VersionSchema,
  })
  .meta({ id: 'FinanceUnitSettingsUpdateRequest' });
export type FinanceUnitSettingsUpdateRequest = z.input<typeof FinanceUnitSettingsUpdateRequestSchema>;

/** Padrões das decisões 6 e 19. */
export const DEFAULT_CASH_TOLERANCE = '1.00';
export const DEFAULT_CASH_EXPENSE_LIMIT = '100.00';
/** (0.16.0) Padrão do limite da receita extra do caixa. */
export const DEFAULT_CASH_INCOME_LIMIT = '500.00';

// ---------------------------------------------------------------- adquirentes e taxas (2.4.10)

/**
 * Modo do cartão: débito; crédito à vista; parcelado pela clínica (recebe em parcelas); parcelado
 * pelo emissor (a clínica recebe à vista, os juros são do cliente com o banco).
 */
export const CARD_MODES = ['debit', 'credit', 'installment_merchant', 'installment_issuer'] as const;
export const CardModeSchema = z.enum(CARD_MODES, { error: 'Selecione o modo do cartão' });
export type CardMode = z.infer<typeof CardModeSchema>;
export const CARD_MODE_LABELS: Record<CardMode, string> = {
  debit: 'Débito',
  credit: 'Crédito à vista',
  installment_merchant: 'Parcelado pela clínica',
  installment_issuer: 'Parcelado pelo emissor',
};
export const MAX_CARD_INSTALLMENTS = 12;

export const CardFeeRuleSchema = z
  .object({
    id: UuidSchema,
    mode: CardModeSchema,
    installmentsFrom: z.number().int().min(1).max(MAX_CARD_INSTALLMENTS),
    installmentsTo: z.number().int().min(1).max(MAX_CARD_INSTALLMENTS),
    feePercent: PercentValueSchema,
    firstSettlementDays: z.number().int().min(0).max(365),
    intervalDays: z.number().int().min(0).max(365),
    validFrom: IsoDateTimeSchema,
    created: PersonStampSchema,
  })
  .meta({ id: 'CardFeeRule' });
export type CardFeeRule = z.infer<typeof CardFeeRuleSchema>;

export const CardAcquirerSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    settlementAccount: z.object({ id: UuidSchema, name: z.string(), legalEntityName: z.string() }),
    status: ActiveStatusSchema,
    /** Regras vigentes (a mais recente de cada modo e faixa), mais as futuras. */
    feeRules: z.array(CardFeeRuleSchema),
    version: z.number().int().min(1),
  })
  .meta({ id: 'CardAcquirer' });
export type CardAcquirer = z.infer<typeof CardAcquirerSchema>;
export const CardAcquirerListSchema = listOf(CardAcquirerSchema).meta({ id: 'CardAcquirerList' });
export type CardAcquirerList = z.infer<typeof CardAcquirerListSchema>;

export const CardAcquirerCreateRequestSchema = z
  .object({ name: cleanText(2, 60), settlementAccountId: z.uuid({ error: 'Selecione a conta de recebimento' }) })
  .meta({ id: 'CardAcquirerCreateRequest' });
export type CardAcquirerCreateRequest = z.input<typeof CardAcquirerCreateRequestSchema>;

export const CardAcquirerUpdateRequestSchema = CardAcquirerCreateRequestSchema.extend({ version: VersionSchema }).meta({
  id: 'CardAcquirerUpdateRequest',
});
export type CardAcquirerUpdateRequest = z.input<typeof CardAcquirerUpdateRequestSchema>;

/** Regra nova por inclusão (a anterior continua no histórico); vigência a partir de agora ou depois. */
export const CardFeeRuleCreateRequestSchema = z
  .object({
    mode: CardModeSchema,
    installmentsFrom: z.number({ error: 'Informe as parcelas' }).int().min(1).max(MAX_CARD_INSTALLMENTS),
    installmentsTo: z.number({ error: 'Informe as parcelas' }).int().min(1).max(MAX_CARD_INSTALLMENTS),
    feePercent: PercentSchema,
    firstSettlementDays: z.number({ error: 'Informe o prazo' }).int().min(0).max(365),
    intervalDays: z.number({ error: 'Informe o intervalo' }).int().min(0).max(365),
    validFrom: IsoDateTimeSchema.nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.installmentsTo < v.installmentsFrom) {
      ctx.addIssue({ code: 'custom', path: ['installmentsTo'], message: 'A faixa termina antes de começar' });
    }
    if ((v.mode === 'debit' || v.mode === 'credit' || v.mode === 'installment_issuer') && v.installmentsTo !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['installmentsTo'],
        message: 'Débito, crédito à vista e parcelado pelo emissor recebem em uma parcela',
      });
    }
    if (v.mode === 'installment_merchant' && v.installmentsFrom < 2) {
      ctx.addIssue({ code: 'custom', path: ['installmentsFrom'], message: 'O parcelado começa em 2 parcelas' });
    }
  })
  .meta({ id: 'CardFeeRuleCreateRequest' });
export type CardFeeRuleCreateRequest = z.input<typeof CardFeeRuleCreateRequestSchema>;

export const CARD_BRANDS = ['visa', 'mastercard', 'elo', 'amex', 'hipercard', 'other'] as const;
export const CardBrandSchema = z.enum(CARD_BRANDS, { error: 'Selecione a bandeira' });
export type CardBrand = z.infer<typeof CardBrandSchema>;
export const CARD_BRAND_LABELS: Record<CardBrand, string> = {
  visa: 'Visa',
  mastercard: 'Mastercard',
  elo: 'Elo',
  amex: 'American Express',
  hipercard: 'Hipercard',
  other: 'Outra',
};

// ---------------------------------------------------------------- categorias (2.1.18)

export const FINANCE_CATEGORY_DIRECTIONS = ['income', 'expense'] as const;
export const FinanceCategoryDirectionSchema = z.enum(FINANCE_CATEGORY_DIRECTIONS, { error: 'Selecione o tipo' });
export type FinanceCategoryDirection = z.infer<typeof FinanceCategoryDirectionSchema>;
export const FINANCE_CATEGORY_DIRECTION_LABELS: Record<FinanceCategoryDirection, string> = {
  income: 'Receita',
  expense: 'Despesa',
};

/** Categorias do sistema: criadas em todo tenant, usadas pelos lançamentos automáticos, imutáveis. */
export const FINANCE_SYSTEM_CATEGORIES = [
  { key: 'sale_vaccines', direction: 'income', name: 'Venda de vacinas' },
  { key: 'sale_services', direction: 'income', name: 'Venda de serviços' },
  { key: 'acquirer_adjustment', direction: 'income', name: 'Ajuste de adquirente' },
  { key: 'card_fees', direction: 'expense', name: 'Taxas de cartão' },
  { key: 'vaccine_purchases', direction: 'expense', name: 'Compra de vacinas' },
  { key: 'customer_refunds', direction: 'expense', name: 'Devoluções a clientes' },
  { key: 'cash_difference', direction: 'expense', name: 'Diferença de caixa' },
  { key: 'cash_expenses', direction: 'expense', name: 'Despesas pagas pelo caixa' },
  { key: 'withheld_taxes', direction: 'expense', name: 'Tributos retidos' },
  // 0.16.0: a receita extra do caixa e a receita recebida precisam de ao menos uma categoria que não é de venda.
  { key: 'other_income', direction: 'income', name: 'Receitas extras' },
  // M10c (0.33.0, ADR-0030): os títulos do acerto entre CNPJs já nascem com a categoria (não se editam pelo M06).
  { key: 'intercompany_income', direction: 'income', name: 'Acerto entre CNPJs (a receber)' },
  { key: 'intercompany_expense', direction: 'expense', name: 'Acerto entre CNPJs (a pagar)' },
  // 0.76.0 (ADR-0057 §3): a conta que a apuração fechada gera.
  { key: 'consumption_taxes', direction: 'expense', name: 'CBS e IBS da apuração' },
  // 0.77.0 (ADR-0058): já ligadas às contas do Contábil.
  { key: 'fixed_asset_purchases', direction: 'expense', name: 'Compra de imobilizado' },
  { key: 'fixed_asset_sales', direction: 'income', name: 'Venda de imobilizado' },
] as const satisfies readonly { key: string; direction: FinanceCategoryDirection; name: string }[];
export type FinanceSystemCategoryKey = (typeof FINANCE_SYSTEM_CATEGORIES)[number]['key'];
/**
 * (0.16.0) Categorias de receita que só os lançamentos automáticos usam (e as filhas delas): a receita extra do
 * caixa e a receita recebida não as aceitam — venda entra pela venda. (0.33.0, ADR-0030) Também a do acerto entre
 * CNPJs, que só o fechamento mensal usa.
 */
export const SALE_INCOME_CATEGORY_KEYS: readonly FinanceSystemCategoryKey[] = [
  'sale_vaccines',
  'sale_services',
  'acquirer_adjustment',
  'intercompany_income',
];
/**
 * (0.76.0, ADR-0057 §3) Categoria de despesa que só a apuração fechada usa: a conta de CBS e IBS lançada à mão deduziria o
 * imposto duas vezes.
 */
export const AUTOMATIC_EXPENSE_CATEGORY_KEYS: readonly FinanceSystemCategoryKey[] = ['consumption_taxes'];
/**
 * (0.77.0, ADR-0058) Categoria de despesa que só a conta a pagar usa: o bem é cadastrado a partir da conta. A despesa do caixa e
 * o ajuste da baixa não a aceitam.
 */
export const TITLE_ONLY_EXPENSE_CATEGORY_KEYS: readonly FinanceSystemCategoryKey[] = ['fixed_asset_purchases'];

export const FinanceCategorySchema = z
  .object({
    id: UuidSchema,
    direction: FinanceCategoryDirectionSchema,
    name: z.string(),
    parentId: UuidSchema.nullable(),
    parentName: z.string().nullable(),
    systemKey: z.string().nullable(),
    status: ActiveStatusSchema,
    version: z.number().int().min(1),
  })
  .meta({ id: 'FinanceCategory' });
export type FinanceCategory = z.infer<typeof FinanceCategorySchema>;
export const FinanceCategoryListSchema = listOf(FinanceCategorySchema).meta({ id: 'FinanceCategoryList' });
export type FinanceCategoryList = z.infer<typeof FinanceCategoryListSchema>;

export const FinanceCategoryListQuerySchema = z.object({
  direction: FinanceCategoryDirectionSchema.optional(),
  status: ActiveStatusSchema.optional(),
});
export type FinanceCategoryListQuery = z.input<typeof FinanceCategoryListQuerySchema>;

/** Dois níveis: a categoria filha aponta uma categoria-mãe de primeiro nível e do mesmo tipo. */
export const FinanceCategoryCreateRequestSchema = z
  .object({
    direction: FinanceCategoryDirectionSchema,
    name: cleanText(2, 80),
    parentId: z.uuid({ error: 'Selecione a categoria' }).nullable().default(null),
  })
  .meta({ id: 'FinanceCategoryCreateRequest' });
export type FinanceCategoryCreateRequest = z.input<typeof FinanceCategoryCreateRequestSchema>;

export const FinanceCategoryUpdateRequestSchema = z
  .object({ name: cleanText(2, 80), version: VersionSchema })
  .meta({ id: 'FinanceCategoryUpdateRequest' });
export type FinanceCategoryUpdateRequest = z.input<typeof FinanceCategoryUpdateRequestSchema>;

// ---------------------------------------------------------------- livro-razão (ADR-0011 §2)

export const FINANCE_MOVEMENT_KINDS = [
  'opening',
  'sale_payment',
  'sale_refund',
  'cash_expense',
  // 0.16.0: receita extra do caixa (decisão 36).
  'cash_income',
  'transfer_out',
  'transfer_in',
  'cash_difference',
  'reversal',
  // 4b: baixa de títulos (lote) e o estorno de uma linha.
  'settlement',
  'settlement_reversal',
] as const;
export const FinanceMovementKindSchema = z.enum(FINANCE_MOVEMENT_KINDS);
export type FinanceMovementKind = z.infer<typeof FinanceMovementKindSchema>;
export const FINANCE_MOVEMENT_KIND_LABELS: Record<FinanceMovementKind, string> = {
  opening: 'Saldo inicial',
  sale_payment: 'Recebimento de venda',
  sale_refund: 'Devolução ao cliente',
  cash_expense: 'Despesa do caixa',
  cash_income: 'Receita extra do caixa',
  transfer_out: 'Saída por transferência',
  transfer_in: 'Entrada por transferência',
  cash_difference: 'Diferença de caixa',
  reversal: 'Estorno',
  settlement: 'Baixa de títulos',
  settlement_reversal: 'Estorno de baixa',
};
/**
 * Sinal de cada tipo (mesma tabela do CHECK do banco): `+` entrada, `-` saída, `±` qualquer um,
 * `reverse` o oposto do movimento estornado.
 */
export const FINANCE_MOVEMENT_SIGNS: Record<FinanceMovementKind, '+' | '-' | '±' | 'reverse'> = {
  opening: '+',
  sale_payment: '+',
  sale_refund: '-',
  cash_expense: '-',
  cash_income: '+',
  transfer_out: '-',
  transfer_in: '+',
  cash_difference: '±',
  reversal: 'reverse',
  // + na baixa a receber, − na a pagar; o estorno, o oposto.
  settlement: '±',
  settlement_reversal: '±',
};

// ---------------------------------------------------------------- títulos (criados na 4a, geridos na 4b)

/** Origem dos títulos. Na 4a nascem `card`, `counter_pix` e `counter_transfer`, pelos pagamentos do balcão. */
export const FINANCE_TITLE_ORIGINS = [
  'sale_invoice',
  // 4b: o que a empresa já pagou e passa do novo total, no cancelamento (a pagar à empresa).
  'sale_credit',
  'card',
  'counter_pix',
  'counter_transfer',
  'acquirer_debit',
  'stock_receipt',
  'refund',
  'manual',
  'legacy',
  // M10c (0.33.0, ADR-0030): o acerto mensal entre CNPJs da rede (um a pagar no devedor e um a receber no credor).
  'intercompany',
  // 0.72.0 (ADR-0054 §13): a nota recebida (NFS-e do Ambiente Nacional ou NF-e sem recebimento no estoque).
  'received_note',
  // 0.76.0 (ADR-0057 §3): o saldo a pagar da apuração de CBS e IBS fechada.
  'tax_assessment',
] as const;
export const FinanceTitleOriginSchema = z.enum(FINANCE_TITLE_ORIGINS);
export type FinanceTitleOrigin = z.infer<typeof FinanceTitleOriginSchema>;

export const FINANCE_TITLE_STATUSES = [
  'to_review',
  'open',
  'approved',
  'partially_settled',
  'settled',
  'cancelled',
] as const;
export const FinanceTitleStatusSchema = z.enum(FINANCE_TITLE_STATUSES);
export type FinanceTitleStatus = z.infer<typeof FinanceTitleStatusSchema>;
export const FINANCE_TITLE_STATUS_LABELS: Record<FinanceTitleStatus, string> = {
  to_review: 'A conferir',
  open: 'Em aberto',
  approved: 'Aprovado para pagamento',
  partially_settled: 'Baixado em parte',
  settled: 'Baixado',
  cancelled: 'Cancelado',
};
