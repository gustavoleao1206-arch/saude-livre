import { z } from 'zod';
import { AccountingLegalEntitySchema, CompanyRootSchema } from './accounting.js';
import { cleanText, nullableFormField, PersonStampSchema, ReasonStampSchema, UuidSchema } from './common.js';
import { FinanceTitleStatusSchema, SignedMoneyValueSchema } from './finance.js';
import { FISCAL_EXPORT_MONTH_PATTERN } from './fiscal-export.js';
import { centsToMoney, MoneySchema, MoneyValueSchema, moneyToCents } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.76.0, ADR-0057) Apuração mensal de CBS e IBS, uma por empresa (Matriz e filiais juntas). O mês aberto é calculado; o
 * fechado fica gravado. Ver: `fiscal.assessment.read`. Conferir, ajustar, fechar e reabrir: `fiscal.assessment.manage`. As
 * duas são de rede.
 */

/** O primeiro mês com recolhimento. Os meses de 2026 (ano de teste) só se consultam. */
export const FISCAL_ASSESSMENT_START = '2027-01';
export const FISCAL_ASSESSMENT_EARLIEST = '2026-01';
export const FISCAL_ASSESSMENT_LEGAL_BASIS =
  'LC 214/2025, arts. 42 a 47; Decreto 12.955/2026, arts. 42 a 46; Ato Conjunto RFB/CGIBS 15/2026';
export const AssessmentMonthSchema = z
  .string({ error: 'Informe o mês' })
  .trim()
  .regex(FISCAL_EXPORT_MONTH_PATTERN, 'Use o mês no formato AAAA-MM')
  .refine((month) => month >= FISCAL_ASSESSMENT_EARLIEST, 'A consulta começa em janeiro de 2026');

export const ASSESSMENT_TAXES = ['cbs', 'ibs'] as const;
export const AssessmentTaxSchema = z.enum(ASSESSMENT_TAXES, { error: 'Selecione o imposto' });
export type AssessmentTax = z.infer<typeof AssessmentTaxSchema>;
export const ASSESSMENT_TAX_LABELS: Record<AssessmentTax, string> = { cbs: 'CBS', ibs: 'IBS' };
/** A quem se paga cada imposto. */
export const ASSESSMENT_TAX_PAYEES: Record<AssessmentTax, string> = {
  cbs: 'Receita Federal do Brasil',
  ibs: 'Comitê Gestor do IBS',
};

// ---------------------------------------------------------------- a conta

export interface AssessmentParts {
  readonly carriedIn: bigint;
  readonly debits: bigint;
  readonly credits: bigint;
  readonly adjustments: bigint;
}
/** Débitos + ajustes − créditos − saldo anterior: positivo, paga-se; negativo, passa para o mês seguinte. */
export const assessTax = (p: AssessmentParts): { payable: bigint; carriedOut: bigint } => {
  const total = p.debits + p.adjustments - p.credits - p.carriedIn;
  return total > 0n ? { payable: total, carriedOut: 0n } : { payable: 0n, carriedOut: -total };
};

export interface AssessmentDueRule {
  /** Meses depois do apurado. */
  readonly monthsAfter: number;
  /** O último dia útil do mês ou o dia 15. */
  readonly day: 'last' | 15;
  /** Há estimativa a pagar no último dia útil do mês seguinte, dispensada a quem paga o saldo inteiro até lá. */
  readonly estimate: boolean;
}
/** O vencimento pelo Decreto 12.955/2026, art. 45, e, de janeiro a outubro de 2027, pelo Ato Conjunto RFB/CGIBS 15/2026. */
export const assessmentDueRule = (tax: AssessmentTax, month: string): AssessmentDueRule => {
  if (month < '2027-01' || month > '2027-10') return { monthsAfter: 1, day: 'last', estimate: false };
  if (month >= '2027-06') return { monthsAfter: 2, day: 15, estimate: true };
  if (tax === 'ibs' && month <= '2027-03') {
    return { monthsAfter: 4 - Number(month.slice(5)), day: 'last', estimate: false };
  }
  return { monthsAfter: 2, day: 'last', estimate: true };
};

// ---------------------------------------------------------------- o mês

export const AssessmentTaxFiguresSchema = z
  .object({
    /** Saldo a recuperar que veio do mês anterior. */
    carriedIn: MoneyValueSchema,
    debits: SignedMoneyValueSchema,
    /** Créditos confirmados para o mês, menos os estornos do mês. */
    credits: SignedMoneyValueSchema,
    adjustments: SignedMoneyValueSchema,
    payable: MoneyValueSchema,
    carriedOut: MoneyValueSchema,
    /** Nulos no ano de teste. */
    dueOn: IsoDateSchema.nullable(),
    estimateDueOn: IsoDateSchema.nullable(),
  })
  .meta({ id: 'AssessmentTaxFigures' });
export type AssessmentTaxFigures = z.infer<typeof AssessmentTaxFiguresSchema>;

const entityTax = z.object({ debits: SignedMoneyValueSchema, credits: SignedMoneyValueSchema });
export const AssessmentEntitySchema = z
  .object({ legalEntity: AccountingLegalEntitySchema, cbs: entityTax, ibs: entityTax })
  .meta({ id: 'AssessmentEntity' });
export type AssessmentEntity = z.infer<typeof AssessmentEntitySchema>;

export const ASSESSMENT_ISSUES = [
  { key: 'without_rule', severity: 'blocking', label: 'Valor sem alíquota cadastrada no dia' },
  { key: 'credits_to_reverse', severity: 'blocking', label: 'Créditos de notas canceladas ainda sem estorno' },
  { key: 'credits_pending', severity: 'warning', label: 'Créditos esperando a conferência' },
  { key: 'losses_pending', severity: 'warning', label: 'Perdas de insumo com crédito a decidir' },
  { key: 'official_missing', severity: 'warning', label: 'Valores da Receita ainda não informados' },
  { key: 'official_mismatch', severity: 'warning', label: 'Diferença para a apuração da Receita' },
  { key: 'closed_changed', severity: 'warning', label: 'Mês fechado que mudou depois' },
  { key: 'overpaid', severity: 'warning', label: 'Já foi pago mais do que o saldo' },
] as const satisfies readonly { key: string; severity: 'blocking' | 'warning'; label: string }[];
export type AssessmentIssueKey = (typeof ASSESSMENT_ISSUES)[number]['key'];
export const AssessmentIssueKeySchema = z.enum(
  ASSESSMENT_ISSUES.map((i) => i.key) as [AssessmentIssueKey, ...AssessmentIssueKey[]],
);
export const AssessmentIssueSchema = z.object({
  key: AssessmentIssueKeySchema,
  severity: z.enum(['blocking', 'warning']),
  label: z.string(),
  /** Quantos itens, quando dá para contar. */
  count: z.number().int().min(1).nullable(),
  amount: MoneyValueSchema.nullable(),
  /** O mês a que se refere, no mês fechado que mudou. */
  month: z.string().nullable(),
});
export type AssessmentIssue = z.infer<typeof AssessmentIssueSchema>;

export const AssessmentAdjustmentSchema = z
  .object({
    id: UuidSchema,
    tax: AssessmentTaxSchema,
    /** Positivo aumenta o imposto; negativo diminui. */
    amount: SignedMoneyValueSchema,
    reason: z.string(),
    recorded: PersonStampSchema,
  })
  .meta({ id: 'AssessmentAdjustment' });
export type AssessmentAdjustment = z.infer<typeof AssessmentAdjustmentSchema>;

const officialTax = z.object({
  debits: MoneyValueSchema,
  credits: MoneyValueSchema,
  /** Positivo, a pagar; negativo, a recuperar. */
  balance: SignedMoneyValueSchema,
});
export const AssessmentOfficialSchema = z
  .object({ cbs: officialTax, ibs: officialTax, informed: PersonStampSchema })
  .meta({ id: 'AssessmentOfficial' });
export type AssessmentOfficial = z.infer<typeof AssessmentOfficialSchema>;

/** A conta a pagar que o fechamento gerou. */
export const AssessmentTitleSchema = z
  .object({
    id: UuidSchema,
    tax: AssessmentTaxSchema,
    status: FinanceTitleStatusSchema,
    amount: MoneyValueSchema,
    dueOn: IsoDateSchema.nullable(),
  })
  .meta({ id: 'AssessmentTitle' });
export type AssessmentTitle = z.infer<typeof AssessmentTitleSchema>;

const closedTax = z.object({ payable: MoneyValueSchema, carriedOut: MoneyValueSchema });
export const AssessmentClosingSchema = z
  .object({
    id: UuidSchema,
    month: z.string(),
    closed: PersonStampSchema,
    note: z.string().nullable(),
    cbs: closedTax,
    ibs: closedTax,
    warnings: z.array(AssessmentIssueKeySchema),
    reopened: ReasonStampSchema.nullable(),
    /** Só o último mês fechado se reabre. */
    canReopen: z.boolean(),
  })
  .meta({ id: 'AssessmentClosing' });
export type AssessmentClosing = z.infer<typeof AssessmentClosingSchema>;

export const ASSESSMENT_STATES = ['test', 'running', 'later', 'blocked', 'ready', 'closed'] as const;
export type AssessmentState = (typeof ASSESSMENT_STATES)[number];

const CompanySchema = z.object({ root: CompanyRootSchema, name: z.string() });
/** `GET /fiscal/assessments` (`fiscal.assessment.read`): sem mês, o primeiro aberto (em 2026, o mês corrente). */
export const FiscalAssessmentQuerySchema = z.object({
  company: CompanyRootSchema.optional(),
  month: AssessmentMonthSchema.optional(),
});
export type FiscalAssessmentQuery = z.infer<typeof FiscalAssessmentQuerySchema>;
export const FiscalAssessmentSchema = z
  .object({
    companies: z.array(CompanySchema),
    company: CompanySchema,
    month: z.string(),
    /** O primeiro mês ainda não fechado desta empresa. */
    openMonth: z.string(),
    /**
     * `test`: 2026, só consulta; `running`: o mês não terminou; `later`: há mês anterior aberto; `blocked`: há pendência que
     * impede; `ready`: pode fechar; `closed`: fechado, com os valores gravados.
     */
    state: z.enum(ASSESSMENT_STATES),
    cbs: AssessmentTaxFiguresSchema,
    ibs: AssessmentTaxFiguresSchema,
    entities: z.array(AssessmentEntitySchema),
    adjustments: z.array(AssessmentAdjustmentSchema),
    official: AssessmentOfficialSchema.nullable(),
    issues: z.array(AssessmentIssueSchema),
    titles: z.array(AssessmentTitleSchema),
    closings: z.array(AssessmentClosingSchema),
  })
  .meta({ id: 'FiscalAssessment' });
export type FiscalAssessment = z.infer<typeof FiscalAssessmentSchema>;

// ---------------------------------------------------------------- mudanças

const SignedMoneySchema = z
  .string({ error: 'Informe o valor' })
  .trim()
  .regex(/^-?\d{1,12}(\.\d{1,2})?$/, 'Use até 2 casas decimais, com ponto (ex.: -1.50)');
const target = { company: CompanyRootSchema, month: AssessmentMonthSchema };

/** `POST /fiscal/assessments/closings` (`fiscal.assessment.manage`; `Idempotency-Key`). */
export const AssessmentCloseRequestSchema = z
  .object({
    ...target,
    /** O saldo que a pessoa viu na tela, a pagar (positivo) ou a recuperar (negativo): precisa ser o de agora. */
    expected: z.object({ cbs: SignedMoneySchema, ibs: SignedMoneySchema }),
    acknowledged: z.array(AssessmentIssueKeySchema).max(ASSESSMENT_ISSUES.length).default([]),
    note: nullableFormField(cleanText(3, 500)).default(null),
  })
  .meta({ id: 'AssessmentCloseRequest' });
export type AssessmentCloseRequest = z.input<typeof AssessmentCloseRequestSchema>;
/** O saldo com sinal, como o fechamento espera. */
export const assessmentBalance = (f: Pick<AssessmentTaxFigures, 'payable' | 'carriedOut'>): string =>
  centsToMoney(moneyToCents(f.payable) - moneyToCents(f.carriedOut));

/** `POST /fiscal/assessments/closings/:id/reopen` (`fiscal.assessment.manage`; `Idempotency-Key`). */
export const AssessmentReopenRequestSchema = z
  .object({ reason: cleanText(3, 300) })
  .meta({ id: 'AssessmentReopenRequest' });
export type AssessmentReopenRequest = z.input<typeof AssessmentReopenRequestSchema>;

/** `POST /fiscal/assessments/adjustments` (`fiscal.assessment.manage`; `Idempotency-Key`): só em mês aberto, desde 2027. */
export const AssessmentAdjustmentCreateRequestSchema = z
  .object({
    ...target,
    tax: AssessmentTaxSchema,
    amount: SignedMoneySchema.refine((v) => moneyToCents(v) !== 0n, 'O ajuste não pode ser zero'),
    reason: cleanText(3, 300),
  })
  .meta({ id: 'AssessmentAdjustmentCreateRequest' });
export type AssessmentAdjustmentCreateRequest = z.input<typeof AssessmentAdjustmentCreateRequestSchema>;
/** `POST /fiscal/assessments/adjustments/:id/revoke` (`fiscal.assessment.manage`; `Idempotency-Key`). */
export const AssessmentAdjustmentRevokeRequestSchema = z
  .object({ reason: cleanText(3, 300) })
  .meta({ id: 'AssessmentAdjustmentRevokeRequest' });
export type AssessmentAdjustmentRevokeRequest = z.input<typeof AssessmentAdjustmentRevokeRequestSchema>;

const officialInput = z.object({ debits: MoneySchema, credits: MoneySchema, balance: SignedMoneySchema });
/** `PUT /fiscal/assessments/official` (`fiscal.assessment.manage`): o que a Receita mostrou. Vale o último informado. */
export const AssessmentOfficialUpdateRequestSchema = z
  .object({ ...target, cbs: officialInput, ibs: officialInput })
  .meta({ id: 'AssessmentOfficialUpdateRequest' });
export type AssessmentOfficialUpdateRequest = z.input<typeof AssessmentOfficialUpdateRequestSchema>;

// ---------------------------------------------------------------- vacina e aplicação separadas

/**
 * `GET /fiscal/assessments/split` (`fiscal.assessment.read`): só comparação. Quanto seria o imposto do mês se a vacina saísse à
 * parte, com alíquota zero, e só a aplicação fosse tributada.
 */
export const AssessmentSplitQuerySchema = z.object({
  ...target,
  /** O valor da aplicação em cada dose. */
  applicationFee: MoneySchema.refine((v) => moneyToCents(v) > 0n, 'Informe o valor da aplicação'),
});
export type AssessmentSplitQuery = z.infer<typeof AssessmentSplitQuerySchema>;
const splitSide = z.object({ base: MoneyValueSchema, cbs: MoneyValueSchema, ibs: MoneyValueSchema });
export const AssessmentSplitSchema = z
  .object({
    month: z.string(),
    applicationFee: MoneyValueSchema,
    doses: z.number().int().min(0),
    /** Como é hoje: o preço inteiro é serviço de vacinação. */
    together: splitSide,
    /** A aplicação e os outros serviços tributados; a vacina com alíquota zero. */
    separate: splitSide,
    /** Valor sem alíquota cadastrada no dia: fora das duas contas. */
    withoutRule: MoneyValueSchema,
  })
  .meta({ id: 'AssessmentSplit' });
export type AssessmentSplit = z.infer<typeof AssessmentSplitSchema>;
