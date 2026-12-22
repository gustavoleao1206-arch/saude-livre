import { z } from 'zod';
import {
  cleanText,
  CursorQuerySchema,
  hasNoDuplicates,
  IsoDateTimeSchema,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
} from './common.js';
import { FinanceAccountKindSchema, FinanceMovementKindSchema, SignedMoneyValueSchema } from './finance.js';
import { FinanceCounterpartySchema, FinanceTitleDirectionSchema, SettlementLinkKindSchema } from './finance-titles.js';
import { MoneySchema, MoneyValueSchema, moneyToCents } from './money.js';
import { IsoDateSchema } from './patients.js';
import { WithholdingSchema, WithholdingsInputSchema, withholdingsCents } from './withholdings.js';

/*
 * Baixas, transferências e extrato (M06, Etapa 4b, 0.6.0; `.ai/architecture/M05-M06-vendas-financeiro.md`,
 * 2.4.10 a 2.4.12). Baixar e transferir: `finance.write` nas unidades dos títulos e das contas. Estornar a
 * baixa: `finance.approve` (rede), outra pessoa que não a registrou. Extrato: `finance.read`; o saldo da
 * conta bancária só para a rede (S11).
 */

// ---------------------------------------------------------------- baixas

/** Até quanto a linha de ajuste do adquirente dispensa a justificativa (2.4.10). */
export const SETTLEMENT_ADJUSTMENT_NOTE_FROM = '1.00';
export const MAX_SETTLEMENT_LINES = 100;

const ZeroOrMoney = MoneySchema.default('0');

/**
 * Linha da baixa: o principal abate o título (até o que falta baixar; no cartão, o líquido). Juros, multa
 * e desconto mudam só o dinheiro; as retenções (tributos retidos pela empresa) só se registram (N11).
 * Valor da linha = principal + juros + multa − desconto − retenções. O débito do adquirente entra negativo
 * na baixa do adquirente (só o principal). (0.76.0, ADR-0057) `withheld` é o total, e `withholdings`, a parte de cada tributo.
 */
export const SettlementLineInputSchema = z
  .object({
    titleId: z.uuid({ error: 'Selecione o título' }),
    principal: MoneySchema.refine((v) => moneyToCents(v) > 0n, 'O principal precisa ser maior que zero'),
    interest: ZeroOrMoney,
    fine: ZeroOrMoney,
    discount: ZeroOrMoney,
    withheld: ZeroOrMoney,
    withholdings: WithholdingsInputSchema.default([]),
  })
  .refine((v) => withholdingsCents(v.withholdings) === moneyToCents(v.withheld), {
    message: 'Separe a retenção por tributo',
    path: ['withheld'],
  })
  .meta({ id: 'SettlementLineInput' });
export type SettlementLineInput = z.input<typeof SettlementLineInputSchema>;

/** Valor da linha em centavos (com sinal: o débito do adquirente na baixa a receber entra negativo). */
export const settlementLineCents = (
  line: { principal: string; interest: string; fine: string; discount: string; withheld: string },
  negative = false,
): bigint => {
  const value =
    moneyToCents(line.principal) +
    moneyToCents(line.interest) +
    moneyToCents(line.fine) -
    moneyToCents(line.discount) -
    moneyToCents(line.withheld);
  return negative ? -value : value;
};

/** Ajuste do adquirente: a diferença entre o depositado e a soma dos líquidos, com categoria (e nota acima de R$ 1). */
export const SettlementAdjustmentInputSchema = z
  .object({
    amount: z
      .string({ error: 'Informe o ajuste' })
      .trim()
      .regex(/^-?\d{1,12}(\.\d{1,2})?$/, 'Use até 2 casas decimais, com ponto (ex.: -1.50)')
      .refine((v) => moneyToCents(v) !== 0n, 'O ajuste não pode ser zero'),
    categoryId: z.uuid({ error: 'Selecione a categoria do ajuste' }),
    note: nullableFormField(cleanText(3, 300)).default(null),
  })
  .meta({ id: 'SettlementAdjustmentInput' });
export type SettlementAdjustmentInput = z.input<typeof SettlementAdjustmentInputSchema>;

/**
 * Lote de baixa (2.4.10): um movimento na conta e as linhas ligadas. Simples (um título) ou agrupado (os
 * títulos de uma mesma empresa, fornecedor ou adquirente). O ajuste só na baixa do adquirente.
 */
export const SettlementBatchCreateRequestSchema = z
  .object({
    accountId: z.uuid({ error: 'Selecione a conta' }),
    settledOn: IsoDateSchema,
    lines: z
      .array(SettlementLineInputSchema)
      .min(1, 'Inclua ao menos um título')
      .max(MAX_SETTLEMENT_LINES, `Até ${MAX_SETTLEMENT_LINES} títulos por baixa`)
      .refine((lines) => hasNoDuplicates(lines.map((l) => l.titleId)), 'Cada título entra uma vez só'),
    adjustment: SettlementAdjustmentInputSchema.nullable().default(null),
    /** Referência do extrato ou do comprovante (opcional). */
    reference: nullableFormField(cleanText(1, 120)).default(null),
  })
  .meta({ id: 'SettlementBatchCreateRequest' });
export type SettlementBatchCreateRequest = z.input<typeof SettlementBatchCreateRequestSchema>;

export const SettlementSchema = z
  .object({
    id: UuidSchema,
    titleId: UuidSchema,
    titleDescription: z.string(),
    direction: FinanceTitleDirectionSchema,
    principal: MoneyValueSchema,
    interest: MoneyValueSchema,
    fine: MoneyValueSchema,
    discount: MoneyValueSchema,
    withheld: MoneyValueSchema,
    /** (0.76.0) A retenção por tributo; vazia na baixa antiga. */
    withholdings: z.array(WithholdingSchema),
    /** Efeito no dinheiro do lote, com sinal (o débito do adquirente na baixa a receber, negativo). */
    amount: SignedMoneyValueSchema,
    reversed: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'Settlement' });
export type Settlement = z.infer<typeof SettlementSchema>;

export const SettlementBatchSchema = z
  .object({
    id: UuidSchema,
    direction: FinanceTitleDirectionSchema,
    account: z.object({ id: UuidSchema, name: z.string() }),
    settledOn: IsoDateSchema,
    /** O que entrou (a receber) ou saiu (a pagar) da conta. */
    amount: MoneyValueSchema,
    adjustment: z
      .object({
        amount: SignedMoneyValueSchema,
        category: z.object({ id: UuidSchema, name: z.string() }),
        note: z.string().nullable(),
      })
      .nullable(),
    reference: z.string().nullable(),
    lines: z.array(SettlementSchema),
    recorded: PersonStampSchema,
    /** (0.86.0, ADR-0064) O outro lado, quando a baixa nasceu de um encontro de contas ou de um acerto entre CNPJs. */
    link: z.object({ kind: SettlementLinkKindSchema, batchId: UuidSchema }).nullable(),
  })
  .meta({ id: 'SettlementBatch' });
export type SettlementBatch = z.infer<typeof SettlementBatchSchema>;

/** Estorno da linha de baixa: outra pessoa (`finance.approve`), com motivo, por movimento novo. */
export const SettlementReversalRequestSchema = z
  .object({ reason: cleanText(3, 300) })
  .meta({ id: 'SettlementReversalRequest' });
export type SettlementReversalRequest = z.input<typeof SettlementReversalRequestSchema>;

// ---------------------------------------------------------------- transferências e depósitos

/**
 * - `transfer`: entre contas do mesmo CNPJ (banco e cofre), na hora;
 * - `deposit`: do cofre para o banco, pela conta de trânsito; entra quando o Financeiro confirma no extrato.
 * Entre CNPJs, não (decisão 5). O caixa só se movimenta pela sessão (sangria e suprimento).
 */
export const FINANCE_TRANSFER_KINDS = ['transfer', 'deposit'] as const;
export const FinanceTransferKindSchema = z.enum(FINANCE_TRANSFER_KINDS, { error: 'Selecione o tipo' });
export type FinanceTransferKind = z.infer<typeof FinanceTransferKindSchema>;
export const FINANCE_TRANSFER_KIND_LABELS: Record<FinanceTransferKind, string> = {
  transfer: 'Transferência entre contas',
  deposit: 'Depósito do cofre no banco',
};

/**
 * (0.86.0, ADR-0064) A tarifa que o banco cobrou pela transferência: uma despesa já paga, lançada junto, na conta de origem ou na
 * de destino. A conferência posterior de outra pessoa vale como nas outras despesas já pagas.
 */
export const FinanceTransferFeeInputSchema = z.object({
  amount: MoneySchema.refine((v) => moneyToCents(v) > 0n, 'A tarifa precisa ser maior que zero'),
  /** A conta que pagou a tarifa. */
  side: z.enum(['from', 'to'], { error: 'Selecione a conta da tarifa' }).default('from'),
  unitId: z.uuid({ error: 'Selecione a unidade da despesa' }),
  categoryId: z.uuid({ error: 'Selecione a categoria da tarifa' }),
});
export type FinanceTransferFeeInput = z.input<typeof FinanceTransferFeeInputSchema>;

export const FinanceTransferCreateRequestSchema = z
  .object({
    kind: FinanceTransferKindSchema,
    fromAccountId: z.uuid({ error: 'Selecione a conta de origem' }),
    toAccountId: z.uuid({ error: 'Selecione a conta de destino' }),
    amount: MoneySchema.refine((v) => moneyToCents(v) > 0n, 'O valor precisa ser maior que zero'),
    note: nullableFormField(cleanText(3, 300)).default(null),
    /** (0.78.0, ADR-0059 §6) O dia em que o dinheiro saiu; sem ele, hoje. */
    movedOn: IsoDateSchema.nullable().default(null),
    fee: FinanceTransferFeeInputSchema.nullable().default(null),
  })
  .refine((v) => v.fromAccountId !== v.toAccountId, {
    message: 'Escolha contas diferentes',
    path: ['toAccountId'],
  })
  .meta({ id: 'FinanceTransferCreateRequest' });
export type FinanceTransferCreateRequest = z.input<typeof FinanceTransferCreateRequestSchema>;

/** Confirmação do depósito no extrato: o valor que chegou (diferente do enviado, só com a nota). */
export const FinanceDepositConfirmRequestSchema = z
  .object({
    receivedAmount: MoneySchema,
    note: nullableFormField(cleanText(3, 300)).default(null),
    /** (0.78.0, ADR-0059 §6) O dia em que o banco mostrou o depósito; sem ele, hoje. */
    receivedOn: IsoDateSchema.nullable().default(null),
  })
  .meta({ id: 'FinanceDepositConfirmRequest' });
export type FinanceDepositConfirmRequest = z.input<typeof FinanceDepositConfirmRequestSchema>;

/** (0.23.0) `reversed`: a transferência ou o depósito estornado por outra pessoa (C-23, G6). */
export const FINANCE_TRANSFER_STATUSES = ['in_transit', 'done', 'reversed'] as const;
export const FinanceTransferStatusSchema = z.enum(FINANCE_TRANSFER_STATUSES);
export type FinanceTransferStatus = z.infer<typeof FinanceTransferStatusSchema>;

export const FinanceTransferSchema = z
  .object({
    id: UuidSchema,
    kind: FinanceTransferKindSchema,
    status: FinanceTransferStatusSchema,
    from: z.object({ id: UuidSchema, name: z.string(), kind: FinanceAccountKindSchema }),
    to: z.object({ id: UuidSchema, name: z.string(), kind: FinanceAccountKindSchema }),
    amount: MoneyValueSchema,
    receivedAmount: MoneyValueSchema.nullable(),
    note: z.string().nullable(),
    receiveNote: z.string().nullable(),
    /** (0.78.0) O dia em que o dinheiro saiu e o dia em que chegou (nulo a caminho). */
    movedOn: IsoDateSchema,
    receivedOn: IsoDateSchema.nullable(),
    recorded: PersonStampSchema,
    received: PersonStampSchema.nullable(),
    /** (0.23.0) O estorno: quem, quando e o motivo. */
    reversed: PersonStampSchema.extend({ reason: z.string() }).nullable(),
    /** (0.86.0) A tarifa lançada junto. O estorno da transferência não a desfaz: ela se estorna na própria conta. */
    fee: z.object({ titleId: UuidSchema, amount: MoneyValueSchema }).nullable(),
  })
  .meta({ id: 'FinanceTransfer' });
export type FinanceTransfer = z.infer<typeof FinanceTransferSchema>;

/**
 * (0.23.0, C-23, G6) Estorno da transferência entre contas ou do depósito (em trânsito ou confirmado):
 * `finance.approve` nas contas, outra pessoa que não registrou nem confirmou, com motivo. Todos os lançamentos
 * voltam por movimento novo, do último ao primeiro; o cofre que ficaria negativo recusa
 * (`finance.insufficient_balance`).
 */
export const FinanceTransferReversalRequestSchema = z
  .object({ reason: cleanText(3, 300) })
  .meta({ id: 'FinanceTransferReversalRequest' });
export type FinanceTransferReversalRequest = z.input<typeof FinanceTransferReversalRequestSchema>;

export const FinanceTransferListQuerySchema = CursorQuerySchema.extend({
  kind: FinanceTransferKindSchema.optional(),
  status: FinanceTransferStatusSchema.optional(),
  /** (0.86.0) A conta de qualquer um dos lados e o período do dia em que o dinheiro saiu. */
  accountId: z.uuid({ error: 'Selecione a conta' }).optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
}).superRefine((q, ctx) => {
  if (q.from && q.to && q.from > q.to) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'O fim deve ser igual ou posterior ao início' });
  }
});
export type FinanceTransferListQuery = z.input<typeof FinanceTransferListQuerySchema>;
export type FinanceTransferListQueryParsed = z.output<typeof FinanceTransferListQuerySchema>;
export const FinanceTransferPageSchema = pageOf(FinanceTransferSchema).meta({ id: 'FinanceTransferPage' });
export type FinanceTransferPage = z.infer<typeof FinanceTransferPageSchema>;

// ---------------------------------------------------------------- extrato

/** Movimento do extrato (o histórico gerado pelo servidor; nada pessoal). */
export const FinanceMovementSchema = z
  .object({
    id: UuidSchema,
    kind: FinanceMovementKindSchema,
    amount: SignedMoneyValueSchema,
    businessDate: IsoDateSchema,
    unitId: UuidSchema.nullable(),
    unitName: z.string().nullable(),
    description: z.string(),
    /** Lote de baixa, transferência ou sessão de caixa de origem (quando houver). */
    settlementBatchId: UuidSchema.nullable(),
    transferId: UuidSchema.nullable(),
    sessionId: UuidSchema.nullable(),
    recorded: PersonStampSchema,
  })
  .meta({ id: 'FinanceMovement' });
export type FinanceMovement = z.infer<typeof FinanceMovementSchema>;

export const FinanceMovementListQuerySchema = CursorQuerySchema.extend({
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
}).superRefine((q, ctx) => {
  if (q.from && q.to && q.from > q.to) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'O fim deve ser igual ou posterior ao início' });
  }
});
export type FinanceMovementListQuery = z.input<typeof FinanceMovementListQuerySchema>;
export type FinanceMovementListQueryParsed = z.output<typeof FinanceMovementListQuerySchema>;

/** (0.86.0) O movimento com as contas que ele baixou: até três, e `titlesCount` diz o total. */
export const FinanceMovementWithTitlesSchema = FinanceMovementSchema.extend({
  titles: z.array(z.object({ id: UuidSchema, description: z.string(), counterparty: FinanceCounterpartySchema })),
  titlesCount: z.number().int().min(0),
}).meta({ id: 'FinanceMovementWithTitles' });
export type FinanceMovementWithTitles = z.infer<typeof FinanceMovementWithTitlesSchema>;

/** Extrato: movimentos do mais novo ao mais antigo. O saldo só para quem tem `finance.read` de rede (S11). */
export const FinanceStatementSchema = pageOf(FinanceMovementWithTitlesSchema)
  .extend({
    balance: SignedMoneyValueSchema.nullable(),
    asOf: IsoDateTimeSchema,
    /**
     * (0.86.0, ADR-0064) O período pedido: saldo inicial + entradas − saídas = saldo final. Nulo para quem não vê o saldo da conta.
     * Sem `from`, desde o primeiro lançamento; sem `to`, até o último.
     */
    period: z
      .object({
        from: IsoDateSchema.nullable(),
        to: IsoDateSchema.nullable(),
        opening: SignedMoneyValueSchema,
        inflow: MoneyValueSchema,
        outflow: MoneyValueSchema,
        closing: SignedMoneyValueSchema,
      })
      .nullable(),
  })
  .meta({ id: 'FinanceStatement' });
export type FinanceStatement = z.infer<typeof FinanceStatementSchema>;
