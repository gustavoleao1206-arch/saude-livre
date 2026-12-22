import { z } from 'zod';
import { CursorQuerySchema, IsoDateTimeSchema, listOf, pageOf, UuidSchema } from './common.js';
import { FinanceCounterpartySchema } from './finance-titles.js';
import { FinanceMovementSchema } from './finance-settlements.js';
import { SignedMoneyValueSchema } from './finance.js';
import { MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * Fluxo de caixa e alertas do Financeiro (M06, Etapa 4b, 0.6.0; `.ai/architecture/M05-M06-vendas-financeiro.md`,
 * 2.4.14 e 4.4). `finance.read`: por unidade para quem lê nela; consolidado só para quem lê de rede.
 * LGPD (S6, N16): os saldos em aberto das vendas a pessoas aparecem só somados (sem pessoa).
 */

export const CASH_FLOW_GROUPS = ['day', 'week', 'month'] as const;
export const CashFlowGroupSchema = z.enum(CASH_FLOW_GROUPS, { error: 'Selecione o agrupamento' });
export type CashFlowGroup = z.infer<typeof CashFlowGroupSchema>;
export const CASH_FLOW_GROUP_LABELS: Record<CashFlowGroup, string> = {
  day: 'Por dia',
  week: 'Por semana',
  month: 'Por mês',
};
/** Período máximo do fluxo de caixa (dias). */
export const CASH_FLOW_MAX_DAYS = 400;

export const CashFlowQuerySchema = z
  .object({
    /** Sem unidade: as unidades em que a pessoa lê o financeiro (as contas bancárias sem unidade, só a rede). */
    unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
    from: IsoDateSchema,
    to: IsoDateSchema,
    groupBy: CashFlowGroupSchema.default('day'),
  })
  .superRefine((q, ctx) => {
    if (q.from > q.to) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'O fim deve ser igual ou posterior ao início' });
      return;
    }
    const days = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000;
    if (days > CASH_FLOW_MAX_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `O período deve ter no máximo ${CASH_FLOW_MAX_DAYS} dias`,
      });
    }
  });
export type CashFlowQuery = z.input<typeof CashFlowQuerySchema>;
export type CashFlowQueryParsed = z.output<typeof CashFlowQuerySchema>;

/**
 * Linha do fluxo: o realizado (movimentos das contas, sem as transferências entre elas) e o previsto (títulos
 * em aberto pelo vencimento; o recebível de cartão pelo líquido, na data prevista).
 */
export const CashFlowRowSchema = z
  .object({
    /** Início do período (dia, segunda-feira da semana ou dia 1 do mês). */
    period: IsoDateSchema,
    realizedIn: MoneyValueSchema,
    realizedOut: MoneyValueSchema,
    forecastIn: MoneyValueSchema,
    forecastOut: MoneyValueSchema,
    /** Realizado e previsto: entradas − saídas. */
    net: SignedMoneyValueSchema,
  })
  .meta({ id: 'CashFlowRow' });
export type CashFlowRow = z.infer<typeof CashFlowRowSchema>;

/**
 * (0.86.0, ADR-0064) Por que o saldo não aparece:
 * - `network_account`: o CNPJ da unidade usa uma conta da rede, cujo saldo só a rede vê (S11);
 * - `cash_session`: a pessoa tem um caixa em uso, e a contagem é cega (decisão 20).
 */
export const CASH_FLOW_BALANCE_HIDDEN = ['network_account', 'cash_session'] as const;
export const CashFlowBalanceHiddenSchema = z.enum(CASH_FLOW_BALANCE_HIDDEN);
export type CashFlowBalanceHidden = z.infer<typeof CashFlowBalanceHiddenSchema>;

/**
 * Um período da projeção. Até o corte vale o realizado; do corte em diante, o previsto, pelo saldo que falta baixar.
 * `saldo anterior + realizedIn − realizedOut + forecastIn − forecastOut + other = balance`.
 */
export const CashFlowProjectionRowSchema = z
  .object({
    period: IsoDateSchema,
    realizedIn: MoneyValueSchema,
    realizedOut: MoneyValueSchema,
    forecastIn: MoneyValueSchema,
    forecastOut: MoneyValueSchema,
    /** O que mexe no saldo sem ser entrada nem saída: saldo inicial aprovado, transferência e, na conta dividida, outra unidade. */
    other: SignedMoneyValueSchema.nullable(),
    /** O saldo no fim do período. */
    balance: SignedMoneyValueSchema.nullable(),
  })
  .meta({ id: 'CashFlowProjectionRow' });
export type CashFlowProjectionRow = z.infer<typeof CashFlowProjectionRowSchema>;

export const CashFlowProjectionSchema = z
  .object({
    /** O dia que separa o realizado do previsto: hoje, na unidade. */
    cutoff: IsoDateSchema,
    rows: z.array(CashFlowProjectionRowSchema),
    /** O saldo na véspera de `from` e no fim de `to`. */
    opening: SignedMoneyValueSchema.nullable(),
    closing: SignedMoneyValueSchema.nullable(),
    /** O saldo de agora, sem nenhuma previsão. */
    current: SignedMoneyValueSchema.nullable(),
    /** O primeiro dia, de hoje até `to`, em que o saldo fica negativo. */
    firstNegative: z.object({ on: IsoDateSchema, balance: SignedMoneyValueSchema }).nullable(),
    /** A pagar já vencido: entra no dia do corte, porque pode sair a qualquer momento. */
    overdueOut: MoneyValueSchema,
    /** A receber já vencido: fica fora da projeção, porque não se sabe se nem quando chega. */
    overdueIn: MoneyValueSchema,
    hidden: CashFlowBalanceHiddenSchema.nullable(),
    /** Outras unidades que usam as mesmas contas bancárias: o dinheiro delas está neste saldo. */
    sharedWith: z.array(z.string()),
  })
  .meta({ id: 'CashFlowProjection' });
export type CashFlowProjection = z.infer<typeof CashFlowProjectionSchema>;

export const CashFlowSchema = z
  .object({
    from: IsoDateSchema,
    to: IsoDateSchema,
    unitId: UuidSchema.nullable(),
    groupBy: CashFlowGroupSchema,
    rows: z.array(CashFlowRowSchema),
    totals: CashFlowRowSchema.omit({ period: true }),
    /** Títulos em aberto vencidos antes do período (fora da série). */
    overdueIn: MoneyValueSchema,
    overdueOut: MoneyValueSchema,
    /** (0.6.3) Títulos em aberto sem vencimento (ex.: nota sem duplicatas), fora da série. */
    noDueIn: MoneyValueSchema,
    noDueOut: MoneyValueSchema,
    /** Dinheiro em trânsito (sangria a receber no cofre, depósito a confirmar). */
    inTransit: MoneyValueSchema,
    /** Saldo em aberto das vendas a pessoas (só somado, sem pessoa; S6). O detalhe exige `sales.read`. */
    personSalesOpen: MoneyValueSchema,
    /** (0.86.0, ADR-0064) O saldo dia a dia, com o realizado até hoje e o previsto daí em diante. */
    projection: CashFlowProjectionSchema,
    asOf: IsoDateTimeSchema,
  })
  .meta({ id: 'CashFlow' });
export type CashFlow = z.infer<typeof CashFlowSchema>;

/**
 * Alertas do Financeiro (4b):
 * - `title_to_review`: nota de vacina "a conferir";
 * - `payable_to_approve`: conta a pagar esperando a aprovação de outra pessoa;
 * - `title_overdue`: título vencido em aberto;
 * - `title_flagged`: título com marca (duplicatas, recusa na porta, quarentena, devolução, estorno pago);
 * - `refund_to_pay`: devolução por PIX ou transferência com o Financeiro;
 * - `deposit_in_transit`: depósito ou sangria há mais de 2 dias em trânsito;
 * - `counter_pix_unconfirmed`: PIX ou transferência do balcão sem baixa há mais de 3 dias (N2);
 * - `acquirer_debit_open`: débito do adquirente em aberto há mais de 30 dias (o estorno que não veio; S12);
 * - `ledger_divergence`: a conferência do razão encontrou diferença (só para a rede);
 * - `paid_upfront_to_review` (0.16.1): despesa lançada já paga, sem a conferência posterior de outra pessoa;
 * - `recurring_to_approve` (0.16.1): despesa fixa mensal esperando a aprovação.
 */
export const FINANCE_ALERT_KINDS = [
  'title_to_review',
  'payable_to_approve',
  'title_overdue',
  'title_flagged',
  'refund_to_pay',
  'deposit_in_transit',
  'counter_pix_unconfirmed',
  'acquirer_debit_open',
  'ledger_divergence',
  'paid_upfront_to_review',
  'recurring_to_approve',
] as const;
export const FinanceAlertKindSchema = z.enum(FINANCE_ALERT_KINDS);
export type FinanceAlertKind = z.infer<typeof FinanceAlertKindSchema>;

export const FinanceAlertSchema = z
  .object({
    kind: FinanceAlertKindSchema,
    unitId: UuidSchema.nullable(),
    refId: UuidSchema.nullable(),
    message: z.string(),
    createdAt: IsoDateTimeSchema,
  })
  .meta({ id: 'FinanceAlert' });
export type FinanceAlert = z.infer<typeof FinanceAlertSchema>;
export const FinanceAlertListSchema = listOf(FinanceAlertSchema).meta({ id: 'FinanceAlertList' });
export type FinanceAlertList = z.infer<typeof FinanceAlertListSchema>;
export const FinanceAlertQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }).optional() });
export type FinanceAlertQuery = z.input<typeof FinanceAlertQuerySchema>;
export type FinanceAlertQueryParsed = z.output<typeof FinanceAlertQuerySchema>;

// ---------------------------------------------------------------- os lançamentos que explicam o fluxo (0.86.0, ADR-0064)

export const FINANCE_CASH_SIDES = ['in', 'out', 'other'] as const;
export const FinanceCashSideSchema = z.enum(FINANCE_CASH_SIDES, { error: 'Selecione entradas ou saídas' });
export type FinanceCashSide = z.infer<typeof FinanceCashSideSchema>;

/**
 * `GET /finance/movements` (`finance.read`): os movimentos do dinheiro de um período, com a mesma regra do realizado no fluxo de
 * caixa. `other`: saldo inicial e transferências. Do mais novo ao mais antigo.
 */
export const FinanceCashMovementQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  from: IsoDateSchema,
  to: IsoDateSchema,
  side: FinanceCashSideSchema.optional(),
}).superRefine((q, ctx) => {
  if (q.from > q.to) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'O fim deve ser igual ou posterior ao início' });
  }
});
export type FinanceCashMovementQuery = z.input<typeof FinanceCashMovementQuerySchema>;
export type FinanceCashMovementQueryParsed = z.output<typeof FinanceCashMovementQuerySchema>;

export const FinanceCashMovementSchema = FinanceMovementSchema.extend({
  account: z.object({ id: UuidSchema, name: z.string() }),
  /** As contas baixadas pelo movimento (até três; `titlesCount` diz o total). */
  titles: z.array(z.object({ id: UuidSchema, description: z.string(), counterparty: FinanceCounterpartySchema })),
  titlesCount: z.number().int().min(0),
}).meta({ id: 'FinanceCashMovement' });
export type FinanceCashMovement = z.infer<typeof FinanceCashMovementSchema>;
export const FinanceCashMovementPageSchema = pageOf(FinanceCashMovementSchema)
  .extend({
    /** Caixas em uso no momento: os lançamentos deles só aparecem depois da conferência (decisão 20). */
    hiddenRegisters: z.number().int().min(0),
  })
  .meta({ id: 'FinanceCashMovementPage' });
export type FinanceCashMovementPage = z.infer<typeof FinanceCashMovementPageSchema>;
