import { z } from 'zod';
import {
  cleanText,
  CursorQuerySchema,
  IsoDateTimeSchema,
  listOf,
  pageOf,
  PersonStampSchema,
  UuidSchema,
} from './common.js';
import { SignedMoneyValueSchema } from './finance.js';
import { MoneySchema, MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { PaymentMethodSchema } from './sales.js';

/*
 * Caixa da unidade — Etapa 4a (0.5.0; `.ai/architecture/M05-M06-vendas-financeiro.md` 2.4.7).
 * Cada caixa é uma conta financeira (`cash_register`); cada unidade tem um cofre (`safe`). O operador
 * só troca dinheiro entre o próprio caixa e o cofre da unidade: banco é com o Financeiro.
 * Operar a própria sessão: `sales.cash.operate`. Conferir, recontar, fechar à força e confirmar a
 * sangria no cofre: `sales.approve` (outra pessoa, nunca quem operou a sessão).
 *
 * Contagem cega (S1): o operador nunca vê o esperado da sessão aberta — nem pelo saldo do caixa, nem
 * pelo relatório, nem pelo resumo de vendas por forma. `CashSessionMine` não tem esses campos.
 */

export const CASH_SESSION_STATUSES = ['opening_review', 'open', 'recount', 'submitted', 'closed'] as const;
export const CashSessionStatusSchema = z.enum(CASH_SESSION_STATUSES, { error: 'Selecione a situação' });
export type CashSessionStatus = z.infer<typeof CashSessionStatusSchema>;
export const CASH_SESSION_STATUS_LABELS: Record<CashSessionStatus, string> = {
  opening_review: 'Abertura em revisão',
  open: 'Aberta',
  recount: 'Recontagem pedida',
  submitted: 'Aguardando conferência',
  closed: 'Fechada',
};

export const CASH_CLOSE_KINDS = ['auto', 'confirmed', 'forced'] as const;
export const CashCloseKindSchema = z.enum(CASH_CLOSE_KINDS);
export type CashCloseKind = z.infer<typeof CashCloseKindSchema>;
export const CASH_CLOSE_KIND_LABELS: Record<CashCloseKind, string> = {
  auto: 'Fechada na contagem (dentro da tolerância)',
  confirmed: 'Conferida',
  forced: 'Fechada pelo Gerente',
};

export const CASH_TRANSFER_KINDS = ['cash_withdrawal', 'cash_supply'] as const;
export const CashTransferKindSchema = z.enum(CASH_TRANSFER_KINDS);
export type CashTransferKind = z.infer<typeof CashTransferKindSchema>;
export const CASH_TRANSFER_KIND_LABELS: Record<CashTransferKind, string> = {
  cash_withdrawal: 'Sangria para o cofre',
  cash_supply: 'Suprimento do cofre',
};

/**
 * (0.16.0) `cancelled`: a sangria estornada por pedido aprovado (o dinheiro voltou ao caixa) ou o suprimento
 * retirado pelo operador antes da entrega (nada saiu do cofre).
 */
export const CASH_TRANSFER_STATUSES = ['pending_receipt', 'done', 'cancelled'] as const;
export const CashTransferStatusSchema = z.enum(CASH_TRANSFER_STATUSES);
export type CashTransferStatus = z.infer<typeof CashTransferStatusSchema>;
export const CASH_TRANSFER_STATUS_LABELS: Record<CashTransferStatus, string> = {
  pending_receipt: 'Aguardando confirmação',
  done: 'Confirmada',
  cancelled: 'Cancelada',
};

export const CashTransferSchema = z
  .object({
    id: UuidSchema,
    kind: CashTransferKindSchema,
    sessionId: UuidSchema,
    unitId: UuidSchema,
    amount: MoneyValueSchema,
    /**
     * Sangria: o que chegou no cofre (pode ser menos; a diferença vira diferença de caixa). Suprimento
     * (decisão 21): o que saiu do cofre na confirmação de outra pessoa, igual ao pedido.
     */
    receivedAmount: MoneyValueSchema.nullable(),
    status: CashTransferStatusSchema,
    note: z.string().nullable(),
    created: PersonStampSchema,
    received: PersonStampSchema.nullable(),
    /** (0.16.0) Quem cancelou: o aprovador do estorno da sangria ou o operador que retirou o suprimento. */
    cancelled: PersonStampSchema.nullable(),
  })
  .meta({ id: 'CashTransfer' });
export type CashTransfer = z.infer<typeof CashTransferSchema>;

export const CashExpenseSchema = z
  .object({
    id: UuidSchema,
    amount: MoneyValueSchema,
    categoryName: z.string(),
    description: z.string(),
    documentNumber: z.string(),
    /** Outro lançamento da unidade tem o mesmo número de comprovante: aviso para quem confere (decisão 24). */
    duplicateDocument: z.boolean(),
    /** (0.16.0) Estornada por pedido aprovado (decisão 35): o valor voltou ao caixa. */
    reversed: z.boolean(),
    created: PersonStampSchema,
  })
  .meta({ id: 'CashExpense' });
export type CashExpense = z.infer<typeof CashExpenseSchema>;

/**
 * (0.16.0) Receita extra em dinheiro no caixa (decisão 36): dinheiro que não é venda (reembolso, aluguel de
 * sala, taxa avulsa), com categoria de receita que não é de venda e comprovante. A sessão com receita extra
 * vai para a conferência, como a despesa.
 */
export const CashIncomeSchema = z
  .object({
    id: UuidSchema,
    amount: MoneyValueSchema,
    categoryName: z.string(),
    description: z.string(),
    documentNumber: z.string(),
    /** Outra receita extra da unidade tem o mesmo número de comprovante: aviso para quem confere. */
    duplicateDocument: z.boolean(),
    reversed: z.boolean(),
    created: PersonStampSchema,
  })
  .meta({ id: 'CashIncome' });
export type CashIncome = z.infer<typeof CashIncomeSchema>;

// ---------------------------------------------------------------- pedido de estorno (0.16.0, decisão 35)

/** O que se estorna no caixa aberto: a despesa, a receita extra ou a sangria ainda a receber no cofre. */
export const CASH_REVERSAL_TARGETS = ['expense', 'income', 'withdrawal'] as const;
export const CashReversalTargetSchema = z.enum(CASH_REVERSAL_TARGETS, { error: 'Selecione o lançamento' });
export type CashReversalTarget = z.infer<typeof CashReversalTargetSchema>;
export const CASH_REVERSAL_TARGET_LABELS: Record<CashReversalTarget, string> = {
  expense: 'Despesa do caixa',
  income: 'Receita extra',
  withdrawal: 'Sangria para o cofre',
};

export const CASH_REVERSAL_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export const CashReversalStatusSchema = z.enum(CASH_REVERSAL_STATUSES, { error: 'Selecione a situação' });
export type CashReversalStatus = z.infer<typeof CashReversalStatusSchema>;
export const CASH_REVERSAL_STATUS_LABELS: Record<CashReversalStatus, string> = {
  pending: 'Aguardando decisão',
  approved: 'Estornado',
  rejected: 'Recusado',
  withdrawn: 'Retirado',
};

/**
 * Pedido de estorno: o operador pede, com motivo; outra pessoa com `sales.approve` na unidade (nunca o
 * operador) aprova ou recusa enquanto a sessão está aberta. O fechamento não é submetido com pedido pendente
 * (`cash.reversal_pending`). Depois do fechamento, o erro já ficou na diferença da contagem cega.
 */
export const CashReversalRequestSchema = z
  .object({
    id: UuidSchema,
    sessionId: UuidSchema,
    unitId: UuidSchema,
    operator: z.object({ userId: UuidSchema, name: z.string() }),
    target: CashReversalTargetSchema,
    /** Id da despesa, da receita extra ou da sangria. */
    targetId: UuidSchema,
    amount: MoneyValueSchema,
    /** Descrição do lançamento (a da despesa ou da receita; a nota da sangria). */
    targetDescription: z.string(),
    reason: z.string(),
    status: CashReversalStatusSchema,
    requested: PersonStampSchema,
    decided: PersonStampSchema.nullable(),
    decisionNote: z.string().nullable(),
  })
  .meta({ id: 'CashReversalRequest' });
export type CashReversalRequest = z.infer<typeof CashReversalRequestSchema>;

export const CashReversalRequestCreateSchema = z
  .object({
    target: CashReversalTargetSchema,
    targetId: z.uuid({ error: 'Selecione o lançamento' }),
    reason: cleanText(3, 300),
  })
  .meta({ id: 'CashReversalRequestCreate' });
export type CashReversalRequestCreate = z.input<typeof CashReversalRequestCreateSchema>;

/** Aprovação (nota opcional) ou recusa (nota obrigatória, conferida na rota). */
export const CashReversalDecisionRequestSchema = z
  .object({ note: cleanText(3, 300).nullable().default(null) })
  .meta({ id: 'CashReversalDecisionRequest' });
export type CashReversalDecisionRequest = z.input<typeof CashReversalDecisionRequestSchema>;

export const CashReversalListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  status: CashReversalStatusSchema.optional(),
});
export type CashReversalListQuery = z.input<typeof CashReversalListQuerySchema>;
export const CashReversalRequestPageSchema = pageOf(CashReversalRequestSchema).meta({ id: 'CashReversalRequestPage' });
export type CashReversalRequestPage = z.infer<typeof CashReversalRequestPageSchema>;

/** A própria sessão, vista pelo operador: SEM o esperado, o saldo do caixa e os totais por forma. */
export const CashSessionMineSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    register: z.object({ id: UuidSchema, name: z.string() }),
    businessDate: IsoDateSchema,
    status: CashSessionStatusSchema,
    openingCounted: MoneyValueSchema,
    /** A sessão só recebe no dia da abertura; depois disso, só sangria e fechamento. */
    dayOver: z.boolean(),
    withdrawals: z.array(CashTransferSchema),
    supplies: z.array(CashTransferSchema),
    expenses: z.array(CashExpenseSchema),
    /** (0.16.0) Receitas extras e pedidos de estorno da sessão. */
    incomes: z.array(CashIncomeSchema),
    reversalRequests: z.array(CashReversalRequestSchema),
    /** O que o operador contou ao submeter (a recontagem limpa). */
    closingCounted: MoneyValueSchema.nullable(),
    openedAt: IsoDateTimeSchema,
    submittedAt: IsoDateTimeSchema.nullable(),
    version: z.number().int().min(1),
  })
  .meta({ id: 'CashSessionMine' });
export type CashSessionMine = z.infer<typeof CashSessionMineSchema>;

export const CashSessionCurrentSchema = z
  .object({ session: CashSessionMineSchema.nullable() })
  .meta({ id: 'CashSessionCurrent' });
export type CashSessionCurrent = z.infer<typeof CashSessionCurrentSchema>;
export const CashSessionCurrentQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type CashSessionCurrentQuery = z.input<typeof CashSessionCurrentQuerySchema>;

/** Sessão vista por quem confere (`sales.approve`) ou pelo Financeiro (`finance.read`). */
export const CashSessionSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    register: z.object({ id: UuidSchema, name: z.string() }),
    operator: z.object({ userId: UuidSchema, name: z.string() }),
    businessDate: IsoDateSchema,
    status: CashSessionStatusSchema,
    openingCounted: MoneyValueSchema,
    openingExpected: MoneyValueSchema,
    openingDifference: SignedMoneyValueSchema,
    /** Revisão da abertura com diferença: a recontagem de quem conferiu (a do operador fica em `openingCounted`). */
    openingReview: z
      .object({ counted: MoneyValueSchema, note: z.string().nullable(), reviewed: PersonStampSchema })
      .nullable(),
    closingCounted: MoneyValueSchema.nullable(),
    /**
     * Saldo do caixa no razão, para quem confere: nulo enquanto a sessão está em uso (aberta ou em
     * recontagem), para o fechamento forçado ser às cegas (decisão 20); o do fechamento depois.
     */
    closingExpected: MoneyValueSchema.nullable(),
    difference: SignedMoneyValueSchema.nullable(),
    closeKind: CashCloseKindSchema.nullable(),
    confirmationNote: z.string().nullable(),
    openedAt: IsoDateTimeSchema,
    submittedAt: IsoDateTimeSchema.nullable(),
    closed: PersonStampSchema.nullable(),
    version: z.number().int().min(1),
  })
  .meta({ id: 'CashSession' });
export type CashSession = z.infer<typeof CashSessionSchema>;

export const CashSessionListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  status: CashSessionStatusSchema.optional(),
  operatorId: z.uuid({ error: 'Selecione o operador' }).optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
});
export type CashSessionListQuery = z.input<typeof CashSessionListQuerySchema>;
export const CashSessionPageSchema = pageOf(CashSessionSchema).meta({ id: 'CashSessionPage' });
export type CashSessionPage = z.infer<typeof CashSessionPageSchema>;

/** Relatório da sessão (conferência; também o que o operador confere com a maquininha DEPOIS de submeter). */
export const CashSessionReportSchema = z
  .object({
    session: CashSessionSchema,
    byMethod: z.array(
      z.object({ method: PaymentMethodSchema, count: z.number().int().min(0), total: MoneyValueSchema }),
    ),
    refundsCash: MoneyValueSchema,
    withdrawals: z.array(CashTransferSchema),
    supplies: z.array(CashTransferSchema),
    expenses: z.array(CashExpenseSchema),
    /** (0.16.0) Receitas extras e pedidos de estorno da sessão. */
    incomes: z.array(CashIncomeSchema),
    reversalRequests: z.array(CashReversalRequestSchema),
    corrections: z.number().int().min(0),
  })
  .meta({ id: 'CashSessionReport' });
export type CashSessionReport = z.infer<typeof CashSessionReportSchema>;

// ---------------------------------------------------------------- operações

/** Abertura: o operador conta o fundo de troco. Diferente do saldo → revisão da abertura por outra pessoa. */
export const CashSessionOpenRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    registerId: z.uuid({ error: 'Selecione o caixa' }),
    countedAmount: MoneySchema,
  })
  .meta({ id: 'CashSessionOpenRequest' });
export type CashSessionOpenRequest = z.input<typeof CashSessionOpenRequestSchema>;

/** Revisão da abertura: quem confere reconta o caixa; a diferença vira movimento e a sessão abre. */
export const CashOpeningReviewRequestSchema = z
  .object({ countedAmount: MoneySchema, note: cleanText(3, 300), version: z.number().int().min(1) })
  .meta({ id: 'CashOpeningReviewRequest' });
export type CashOpeningReviewRequest = z.input<typeof CashOpeningReviewRequestSchema>;

export const CashTransferCreateRequestSchema = z
  .object({
    amount: MoneySchema.refine((v) => Number(v) > 0, 'Informe um valor maior que zero'),
    /** Para onde vai ou de onde vem o dinheiro e por quê (2.4.7, "com nota"; revisão da 4a, N11). */
    note: cleanText(3, 200),
  })
  .meta({ id: 'CashTransferCreateRequest' });
export type CashTransferCreateRequest = z.input<typeof CashTransferCreateRequestSchema>;

/** Confirmação da sangria no cofre, por outra pessoa. Valor diferente exige nota. */
export const CashTransferReceiveRequestSchema = z
  .object({ receivedAmount: MoneySchema, note: cleanText(3, 300).nullable().default(null) })
  .meta({ id: 'CashTransferReceiveRequest' });
export type CashTransferReceiveRequest = z.input<typeof CashTransferReceiveRequestSchema>;

export const CashTransferListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  status: CashTransferStatusSchema.optional(),
});
export type CashTransferListQuery = z.input<typeof CashTransferListQuerySchema>;
export const CashTransferPageSchema = pageOf(CashTransferSchema).meta({ id: 'CashTransferPage' });
export type CashTransferPage = z.infer<typeof CashTransferPageSchema>;

/** Despesa paga pelo caixa (decisão 19): até o limite da unidade, com categoria e comprovante. */
export const CashExpenseCreateRequestSchema = z
  .object({
    amount: MoneySchema.refine((v) => Number(v) > 0, 'Informe um valor maior que zero'),
    categoryId: z.uuid({ error: 'Selecione a categoria' }),
    description: cleanText(3, 200),
    documentNumber: cleanText(1, 40),
  })
  .meta({ id: 'CashExpenseCreateRequest' });
export type CashExpenseCreateRequest = z.input<typeof CashExpenseCreateRequestSchema>;

/** (0.16.0) Receita extra (decisão 36): até o limite da unidade, com categoria de receita e comprovante. */
export const CashIncomeCreateRequestSchema = z
  .object({
    amount: MoneySchema.refine((v) => Number(v) > 0, 'Informe um valor maior que zero'),
    categoryId: z.uuid({ error: 'Selecione a categoria' }),
    description: cleanText(3, 200),
    documentNumber: cleanText(1, 40),
  })
  .meta({ id: 'CashIncomeCreateRequest' });
export type CashIncomeCreateRequest = z.input<typeof CashIncomeCreateRequestSchema>;

/** Fechamento cego: o operador informa só o dinheiro contado (depois da sangria final). */
export const CashSessionSubmitRequestSchema = z
  .object({ countedAmount: MoneySchema, version: z.number().int().min(1) })
  .meta({ id: 'CashSessionSubmitRequest' });
export type CashSessionSubmitRequest = z.input<typeof CashSessionSubmitRequestSchema>;

/** Conferência e pedido de recontagem (outra pessoa, com justificativa). */
export const CashSessionDecisionRequestSchema = z
  .object({ note: cleanText(3, 300), version: z.number().int().min(1) })
  .meta({ id: 'CashSessionDecisionRequest' });
export type CashSessionDecisionRequest = z.input<typeof CashSessionDecisionRequestSchema>;

/** Fechamento forçado: quem confere conta o caixa de quem saiu sem fechar. */
export const CashSessionForceCloseRequestSchema = z
  .object({ countedAmount: MoneySchema, note: cleanText(3, 300), version: z.number().int().min(1) })
  .meta({ id: 'CashSessionForceCloseRequest' });
export type CashSessionForceCloseRequest = z.input<typeof CashSessionForceCloseRequestSchema>;

/** Caixas da unidade para abrir uma sessão (sem saldo: sigilo da contagem cega). */
export const CashRegisterOptionSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    /** Há uma sessão não fechada neste caixa (de qualquer operador). */
    busy: z.boolean(),
  })
  .meta({ id: 'CashRegisterOption' });
export type CashRegisterOption = z.infer<typeof CashRegisterOptionSchema>;
export const CashRegisterOptionListSchema = listOf(CashRegisterOptionSchema).meta({ id: 'CashRegisterOptionList' });
export type CashRegisterOptionList = z.infer<typeof CashRegisterOptionListSchema>;

/**
 * `GET /cash/options?unitId=` (0.5.1; `sales.write` ou `sales.cash.operate` na unidade): o que o balcão
 * precisa sem ler o financeiro — os caixas da unidade (sem saldo), as maquininhas ativas, as categorias
 * de despesa ativas, o limite da despesa do caixa, as categorias e o limite da receita extra (0.16.0) e se a
 * unidade tem conta de recebimento do PIX.
 */
export const CashOptionsQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type CashOptionsQuery = z.input<typeof CashOptionsQuerySchema>;

export const CashOptionsSchema = z
  .object({
    registers: z.array(CashRegisterOptionSchema),
    acquirers: z.array(z.object({ id: UuidSchema, name: z.string() })),
    expenseCategories: z.array(z.object({ id: UuidSchema, name: z.string(), parentName: z.string().nullable() })),
    cashExpenseLimit: MoneyValueSchema,
    /** (0.16.0) Categorias de receita ativas que não são de venda, e o limite da receita extra. */
    incomeCategories: z.array(z.object({ id: UuidSchema, name: z.string(), parentName: z.string().nullable() })),
    cashIncomeLimit: MoneyValueSchema,
    /** Sem conta de recebimento configurada, PIX e transferência não são aceitos (`validation_failed`). */
    pixReceivingConfigured: z.boolean(),
  })
  .meta({ id: 'CashOptions' });
export type CashOptions = z.infer<typeof CashOptionsSchema>;
