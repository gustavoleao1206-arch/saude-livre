import { z } from 'zod';
import { BANK_STATEMENT_MAX_LINES } from './bank-statement-file.js';
import {
  booleanQuery,
  cleanText,
  CursorQuerySchema,
  hasNoDuplicates,
  listOf,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
} from './common.js';
import {
  FinanceMovementKindSchema,
  FinanceTitleOriginSchema,
  PercentValueSchema,
  SignedMoneyValueSchema,
} from './finance.js';
import { CompetenceMonthSchema, FinanceManualCounterpartySchema } from './finance-titles.js';
import {
  MAX_SETTLEMENT_LINES,
  SettlementAdjustmentInputSchema,
  SettlementLineInputSchema,
} from './finance-settlements.js';
import { MONEY_PATTERN, MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { WithholdingSchema } from './withholdings.js';

/*
 * Conciliação bancária e de cartões (0.78.0, ADR-0059; Lucro Real, etapa 7). Ler: `finance.read`. Enviar o extrato, conciliar e
 * desfazer: `finance.write`. A conta bancária sem unidade é da rede; a da unidade segue o acesso da unidade.
 *
 * LGPD: o histórico do banco traz nomes. CPF, e-mail e telefone são mascarados na leitura do arquivo, o texto não vai para log nem
 * auditoria, e a busca é só por data e valor (nada pessoal na URL).
 */

// ---------------------------------------------------------------- extrato enviado

/** `POST /finance/bank-reconciliation/statements?accountId=` — o corpo é o próprio arquivo (`BANK_STATEMENT_FILE_TYPE`). */
export const BankStatementUploadQuerySchema = z.object({ accountId: z.uuid({ error: 'Selecione a conta' }) });
export type BankStatementUploadQuery = z.input<typeof BankStatementUploadQuerySchema>;

const count = () => z.number().int().min(0);

export const BankStatementImportSchema = z
  .object({
    id: UuidSchema,
    accountId: UuidSchema,
    periodStart: IsoDateSchema,
    periodEnd: IsoDateSchema,
    /** Lançamentos do arquivo, sem as linhas de saldo e de valor zero. */
    lines: count().max(BANK_STATEMENT_MAX_LINES),
    /** Os que ainda não existiam; os outros vieram num arquivo anterior. */
    added: count(),
    /** Dos novos, os que já entraram ignorados por serem de até o dia do saldo inicial. */
    beforeOpening: count(),
    /** O saldo informado pelo banco; só para quem lê a rede. */
    balance: z.object({ amount: SignedMoneyValueSchema, on: IsoDateSchema }).nullable(),
    imported: PersonStampSchema,
  })
  .meta({ id: 'BankStatementImport' });
export type BankStatementImport = z.infer<typeof BankStatementImportSchema>;

/** `created: false` quando o mesmo arquivo já tinha sido enviado para a conta. */
export const BankStatementUploadedSchema = BankStatementImportSchema.extend({ created: z.boolean() }).meta({
  id: 'BankStatementUploaded',
});
export type BankStatementUploaded = z.infer<typeof BankStatementUploadedSchema>;

export const BankStatementListQuerySchema = CursorQuerySchema.extend({
  accountId: z.uuid({ error: 'Selecione a conta' }),
});
export type BankStatementListQuery = z.input<typeof BankStatementListQuerySchema>;
export type BankStatementListQueryParsed = z.output<typeof BankStatementListQuerySchema>;
export const BankStatementImportPageSchema = pageOf(BankStatementImportSchema).meta({ id: 'BankStatementImportPage' });
export type BankStatementImportPage = z.infer<typeof BankStatementImportPageSchema>;

// ---------------------------------------------------------------- contas e saldo

/** O saldo do banco e o do CRM no mesmo dia, e o que explica a diferença. Banco − CRM = a soma das cinco partes. */
export const BankBalanceCheckSchema = z.object({
  on: IsoDateSchema,
  bank: SignedMoneyValueSchema,
  crm: SignedMoneyValueSchema,
  difference: SignedMoneyValueSchema,
  /** Lançamentos do banco a conciliar. */
  pendingLines: SignedMoneyValueSchema,
  ignoredLines: SignedMoneyValueSchema,
  /** Lançamentos do CRM que o banco ainda não mostrou (com o sinal trocado: é o que falta no banco). */
  missingInBank: SignedMoneyValueSchema,
  /** Conciliados em que só um dos lados é até esse dia. */
  otherDates: SignedMoneyValueSchema,
  /** O que sobra: saldo inicial diferente ou período sem extrato. */
  unexplained: SignedMoneyValueSchema,
});
export type BankBalanceCheck = z.infer<typeof BankBalanceCheckSchema>;

export const BankReconciliationAccountSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    legalEntity: z.object({ id: UuidSchema, name: z.string() }),
    unit: z.object({ id: UuidSchema, name: z.string() }).nullable(),
    bankCode: z.string().nullable(),
    /** A agência e o número do cadastro, para a prévia dizer se o arquivo é desta conta. */
    branch: z.string().nullable(),
    accountNumber: z.string().nullable(),
    status: z.enum(['active', 'inactive']),
    /** O dia do saldo inicial aprovado: o que o banco mostra até ele já está no saldo. */
    openedOn: IsoDateSchema.nullable(),
    /** A pessoa envia o extrato e concilia nesta conta. */
    canWrite: z.boolean(),
    pending: z.object({ count: count(), inflow: MoneyValueSchema, outflow: MoneyValueSchema }),
    /** Lançamentos do CRM sem o par no banco, só nos dias com extrato. */
    missingInBank: z.object({ count: count(), total: SignedMoneyValueSchema }),
    lastImport: PersonStampSchema.nullable(),
    /** Do primeiro ao último dia com extrato, e os dias sem extrato no meio. */
    coverage: z
      .object({
        from: IsoDateSchema,
        to: IsoDateSchema,
        gaps: z.array(z.object({ from: IsoDateSchema, to: IsoDateSchema })),
      })
      .nullable(),
    /** Nulo sem extrato com saldo aproveitável ou para quem não lê a rede. */
    balance: BankBalanceCheckSchema.nullable(),
  })
  .meta({ id: 'BankReconciliationAccount' });
export type BankReconciliationAccount = z.infer<typeof BankReconciliationAccountSchema>;
export const BankReconciliationAccountListSchema = listOf(BankReconciliationAccountSchema).meta({
  id: 'BankReconciliationAccountList',
});
export type BankReconciliationAccountList = z.infer<typeof BankReconciliationAccountListSchema>;

// ---------------------------------------------------------------- conciliação

export const BANK_RECONCILIATION_KINDS = [
  'match',
  'settlement',
  'deposit',
  'transfer',
  'entry',
  'offset',
  'ignored',
] as const;
export const BankReconciliationKindSchema = z.enum(BANK_RECONCILIATION_KINDS);
export type BankReconciliationKind = z.infer<typeof BankReconciliationKindSchema>;
export const BANK_RECONCILIATION_KIND_LABELS: Record<BankReconciliationKind, string> = {
  match: 'Já estava no CRM',
  settlement: 'Baixa de contas',
  deposit: 'Depósito confirmado',
  transfer: 'Transferência entre contas',
  entry: 'Lançamento novo',
  offset: 'Estornado pelo banco',
  ignored: 'Ignorado',
};

/** `before_opening` é automático: o dinheiro já está no saldo inicial. */
export const BANK_IGNORE_REASONS = ['duplicate', 'automatic_investment', 'before_opening', 'other'] as const;
export const BankIgnoreReasonSchema = z.enum(BANK_IGNORE_REASONS, { error: 'Selecione o motivo' });
export type BankIgnoreReason = z.infer<typeof BankIgnoreReasonSchema>;
export const BANK_IGNORE_REASON_LABELS: Record<BankIgnoreReason, string> = {
  duplicate: 'Lançamento repetido no extrato',
  automatic_investment: 'Aplicação ou resgate automático',
  before_opening: 'Anterior ao saldo inicial',
  other: 'Outro motivo',
};

/** Movimento do CRM numa conciliação: o valor já sem o que foi estornado. */
export const BankReconciliationMovementSchema = z.object({
  id: UuidSchema,
  kind: FinanceMovementKindSchema,
  businessDate: IsoDateSchema,
  amount: SignedMoneyValueSchema,
  description: z.string(),
  settlementBatchId: UuidSchema.nullable(),
  transferId: UuidSchema.nullable(),
});
export type BankReconciliationMovement = z.infer<typeof BankReconciliationMovementSchema>;

const LineCoreSchema = z.object({
  id: UuidSchema,
  postedOn: IsoDateSchema,
  amount: SignedMoneyValueSchema,
  memo: z.string(),
  reference: z.string().nullable(),
});

export const BankReconciliationSchema = z
  .object({
    id: UuidSchema,
    accountId: UuidSchema,
    kind: BankReconciliationKindSchema,
    ignoreReason: BankIgnoreReasonSchema.nullable(),
    note: z.string().nullable(),
    lines: z.array(LineCoreSchema),
    movements: z.array(BankReconciliationMovementSchema),
    created: PersonStampSchema,
    undone: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'BankReconciliation' });
export type BankReconciliation = z.infer<typeof BankReconciliationSchema>;

// ---------------------------------------------------------------- lançamentos do banco

export const BANK_LINE_STATUSES = ['pending', 'reconciled', 'ignored'] as const;
export const BankLineStatusSchema = z.enum(BANK_LINE_STATUSES);
export type BankLineStatus = z.infer<typeof BankLineStatusSchema>;
export const BANK_LINE_STATUS_LABELS: Record<BankLineStatus, string> = {
  pending: 'A conciliar',
  reconciled: 'Conciliado',
  ignored: 'Ignorado',
};

export const BankStatementLineSchema = LineCoreSchema.extend({
  accountId: UuidSchema,
  status: BankLineStatusSchema,
  reconciliation: z
    .object({
      id: UuidSchema,
      kind: BankReconciliationKindSchema,
      ignoreReason: BankIgnoreReasonSchema.nullable(),
      note: z.string().nullable(),
      created: PersonStampSchema,
    })
    .nullable(),
}).meta({ id: 'BankStatementLine' });
export type BankStatementLine = z.infer<typeof BankStatementLineSchema>;

const period = {
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
};
/** Valor procurado, sem sinal: acha a entrada e a saída. */
const amountFilter = z
  .string()
  .trim()
  .regex(MONEY_PATTERN, 'Use até 2 casas decimais, com ponto (ex.: 150.00)')
  .optional();
const orderedPeriod = (q: { from?: string; to?: string }, ctx: z.core.$RefinementCtx) => {
  if (q.from && q.to && q.from > q.to) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'O fim deve ser igual ou posterior ao início' });
  }
};

export const BankStatementLineListQuerySchema = CursorQuerySchema.extend({
  accountId: z.uuid({ error: 'Selecione a conta' }),
  status: BankLineStatusSchema.optional(),
  ...period,
  amount: amountFilter,
}).superRefine(orderedPeriod);
export type BankStatementLineListQuery = z.input<typeof BankStatementLineListQuerySchema>;
export type BankStatementLineListQueryParsed = z.output<typeof BankStatementLineListQuerySchema>;
export const BankStatementLinePageSchema = pageOf(BankStatementLineSchema).meta({ id: 'BankStatementLinePage' });
export type BankStatementLinePage = z.infer<typeof BankStatementLinePageSchema>;

// ---------------------------------------------------------------- lançamentos do CRM sem o par

/** `covered`: já há extrato desse dia, e o banco não mostrou o lançamento. */
export const BankPendingMovementSchema = BankReconciliationMovementSchema.extend({ covered: z.boolean() }).meta({
  id: 'BankPendingMovement',
});
export type BankPendingMovement = z.infer<typeof BankPendingMovementSchema>;

export const BankPendingMovementListQuerySchema = CursorQuerySchema.extend({
  accountId: z.uuid({ error: 'Selecione a conta' }),
  ...period,
  amount: amountFilter,
  /** Só os dos dias com extrato. */
  covered: booleanQuery().optional(),
}).superRefine(orderedPeriod);
export type BankPendingMovementListQuery = z.input<typeof BankPendingMovementListQuerySchema>;
export type BankPendingMovementListQueryParsed = z.output<typeof BankPendingMovementListQuerySchema>;
export const BankPendingMovementPageSchema = pageOf(BankPendingMovementSchema).meta({ id: 'BankPendingMovementPage' });
export type BankPendingMovementPage = z.infer<typeof BankPendingMovementPageSchema>;

// ---------------------------------------------------------------- conciliar

const note = nullableFormField(cleanText(3, 300)).default(null);

/** O destino do lançamento do banco. A baixa, o depósito, a transferência e o lançamento novo usam a data e a conta do banco. */
export const BankResolutionSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('match'),
      movementIds: z
        .array(UuidSchema)
        .min(1, 'Escolha o lançamento do CRM')
        .max(100, 'Até 100 lançamentos por vez')
        .refine(hasNoDuplicates, 'Cada lançamento entra uma vez só'),
    }),
    z.object({
      kind: z.literal('settlement'),
      titles: z
        .array(SettlementLineInputSchema)
        .min(1, 'Escolha ao menos uma conta')
        .max(MAX_SETTLEMENT_LINES, `Até ${MAX_SETTLEMENT_LINES} contas por vez`)
        .refine((lines) => hasNoDuplicates(lines.map((l) => l.titleId)), 'Cada conta entra uma vez só'),
      adjustment: SettlementAdjustmentInputSchema.nullable().default(null),
    }),
    z.object({ kind: z.literal('deposit'), transferId: z.uuid({ error: 'Selecione o depósito' }), note }),
    /** `accountId`: a outra conta do mesmo CNPJ, de onde o dinheiro veio ou para onde foi. */
    z.object({ kind: z.literal('transfer'), accountId: z.uuid({ error: 'Selecione a outra conta' }), note }),
    /** A entrada vira receita recebida; a saída, despesa paga, com a conferência posterior de outra pessoa. */
    z.object({
      kind: z.literal('entry'),
      unitId: z.uuid({ error: 'Selecione a unidade' }),
      categoryId: z.uuid({ error: 'Selecione a categoria' }),
      counterparty: FinanceManualCounterpartySchema,
      description: cleanText(3, 300),
      documentNumber: nullableFormField(cleanText(1, 60)).default(null),
      competence: CompetenceMonthSchema.nullable().default(null),
    }),
    /** Dois ou mais lançamentos do banco que se anulam. */
    z.object({ kind: z.literal('offset') }),
    z.object({ kind: z.literal('ignored'), reason: BankIgnoreReasonSchema.exclude(['before_opening']), note }),
  ])
  .meta({ id: 'BankResolution' });
export type BankResolution = z.input<typeof BankResolutionSchema>;

/** Destinos que valem para mais de um lançamento do banco de uma vez. */
const MANY_LINES: ReadonlySet<BankReconciliationKind> = new Set(['match', 'offset', 'ignored']);

export const BankReconciliationItemInputSchema = z
  .object({
    lineIds: z
      .array(UuidSchema)
      .min(1, 'Escolha o lançamento do banco')
      .max(100, 'Até 100 lançamentos por vez')
      .refine(hasNoDuplicates, 'Cada lançamento entra uma vez só'),
    resolution: BankResolutionSchema,
  })
  .superRefine((v, ctx) => {
    if (v.lineIds.length > 1 && !MANY_LINES.has(v.resolution.kind)) {
      ctx.addIssue({
        code: 'custom',
        path: ['lineIds'],
        message: 'Este destino vale para um lançamento do banco por vez',
      });
    }
    if (v.resolution.kind === 'offset' && v.lineIds.length < 2) {
      ctx.addIssue({ code: 'custom', path: ['lineIds'], message: 'Escolha o crédito e o débito que se anulam' });
    }
    if (v.resolution.kind === 'ignored' && v.resolution.reason === 'other' && v.resolution.note === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['resolution', 'note'],
        message: 'Explique por que o lançamento fica de fora',
      });
    }
  })
  .meta({ id: 'BankReconciliationItemInput' });
export type BankReconciliationItemInput = z.input<typeof BankReconciliationItemInputSchema>;

export const MAX_BANK_RECONCILIATION_ITEMS = 50;
/** `POST /finance/bank-reconciliation/reconciliations` (`finance.write`; `Idempotency-Key`): tudo ou nada, numa conta só. */
export const BankReconciliationCreateRequestSchema = z
  .object({
    accountId: z.uuid({ error: 'Selecione a conta' }),
    items: z
      .array(BankReconciliationItemInputSchema)
      .min(1, 'Escolha ao menos um lançamento')
      .max(MAX_BANK_RECONCILIATION_ITEMS, `Até ${MAX_BANK_RECONCILIATION_ITEMS} conciliações por vez`)
      .refine((items) => hasNoDuplicates(items.flatMap((i) => i.lineIds)), 'Cada lançamento do banco entra uma vez só'),
  })
  .meta({ id: 'BankReconciliationCreateRequest' });
export type BankReconciliationCreateRequest = z.input<typeof BankReconciliationCreateRequestSchema>;
export type BankReconciliationCreateInput = z.output<typeof BankReconciliationCreateRequestSchema>;

export const BankReconciliationListSchema = listOf(BankReconciliationSchema).meta({ id: 'BankReconciliationList' });
export type BankReconciliationList = z.infer<typeof BankReconciliationListSchema>;

/** `POST /finance/bank-reconciliation/reconciliations/:id/undo` (`finance.write`; `Idempotency-Key`). */
export const BankReconciliationUndoRequestSchema = z
  .object({ reason: cleanText(3, 300) })
  .meta({ id: 'BankReconciliationUndoRequest' });
export type BankReconciliationUndoRequest = z.input<typeof BankReconciliationUndoRequestSchema>;

// ---------------------------------------------------------------- sugestões e opções

/** Conta que pode ser baixada com o lançamento do banco. */
export const BankTitleOptionSchema = z.object({
  id: UuidSchema,
  origin: FinanceTitleOriginSchema,
  description: z.string(),
  counterparty: z.string(),
  /** A empresa, o fornecedor ou a adquirente: só contas com o mesmo vão numa baixa só. Nulo, uma baixa para cada. */
  counterpartyId: UuidSchema.nullable(),
  unitName: z.string(),
  issuedOn: IsoDateSchema,
  dueOn: IsoDateSchema.nullable(),
  /** O que falta baixar, com o sinal do banco (o débito da adquirente entra negativo no repasse). */
  open: SignedMoneyValueSchema,
  /** (ADR-0057) Retenções previstas que ainda não saíram: no banco aparece `open` menos elas. */
  withholdings: z.array(WithholdingSchema),
});
export type BankTitleOption = z.infer<typeof BankTitleOptionSchema>;

/** O repasse de um dia: as parcelas da mesma adquirente e do mesmo vencimento. */
export const BankCardOptionSchema = z.object({
  acquirer: z.object({ id: UuidSchema, name: z.string() }),
  dueOn: IsoDateSchema,
  /** A soma das parcelas, sem os débitos. */
  open: MoneyValueSchema,
  installments: count(),
  /** Vazio quando passam de `MAX_SETTLEMENT_LINES`: a baixa é em partes, em Contas a receber, e aqui só se liga. */
  titles: z.array(BankTitleOptionSchema),
});
export type BankCardOption = z.infer<typeof BankCardOptionSchema>;

/** Débito em aberto da adquirente (estorno, contestação): ela desconta de um repasse qualquer, e a pessoa escolhe de qual. */
export const BankCardDebitSchema = BankTitleOptionSchema.extend({ acquirerId: UuidSchema });
export type BankCardDebit = z.infer<typeof BankCardDebitSchema>;

export const BankDepositOptionSchema = z.object({
  id: UuidSchema,
  from: z.string(),
  sentOn: IsoDateSchema,
  amount: MoneyValueSchema,
});
export type BankDepositOption = z.infer<typeof BankDepositOptionSchema>;

export const BANK_OPTION_LISTS = ['movements', 'titles', 'cards', 'cardDebits', 'deposits', 'opposites'] as const;
/**
 * `GET /finance/bank-reconciliation/lines/:id/options`: o que pode ser o par de um lançamento do banco, do mais parecido ao menos.
 * Só o que a pessoa pode lançar; `truncated` diz quais listas foram cortadas.
 */
export const BankLineOptionsSchema = z
  .object({
    line: BankStatementLineSchema,
    movements: z.array(BankReconciliationMovementSchema),
    titles: z.array(BankTitleOptionSchema),
    cards: z.array(BankCardOptionSchema),
    cardDebits: z.array(BankCardDebitSchema),
    deposits: z.array(BankDepositOptionSchema),
    /** Lançamentos do banco de sinal contrário e mesmo valor. */
    opposites: z.array(LineCoreSchema),
    /** Outras contas do mesmo CNPJ em que a pessoa lança. */
    accounts: z.array(z.object({ id: UuidSchema, name: z.string() })),
    truncated: z.array(z.enum(BANK_OPTION_LISTS)),
  })
  .meta({ id: 'BankLineOptions' });
export type BankLineOptions = z.infer<typeof BankLineOptionsSchema>;
/** Opções de cada tipo em `BankLineOptions`. */
export const BANK_LINE_OPTIONS_LIMIT = 50;

export const BANK_SUGGESTION_KINDS = ['movement', 'deposit', 'card', 'title'] as const;
export const BankSuggestionSchema = z.object({
  line: LineCoreSchema,
  kind: z.enum(BANK_SUGGESTION_KINDS),
  /** O par, em texto: "Baixa de títulos", "PIX da venda nº 120", "Repasse Cielo, 12 parcelas". */
  label: z.string(),
  on: IsoDateSchema,
  /** (0.86.0, ADR-0064) Só no repasse do cartão: o vendido, a taxa e o que a adquirente deposita. `net` = `gross` − `fee`. */
  card: z.object({ gross: MoneyValueSchema, fee: MoneyValueSchema, net: MoneyValueSchema }).nullable(),
  /** Pronto para enviar em `items[].resolution`. */
  resolution: BankResolutionSchema,
});
export type BankSuggestion = z.output<typeof BankSuggestionSchema>;
/** `GET /finance/bank-reconciliation/suggestions?accountId=`: os pares sem dúvida, para a pessoa conferir e confirmar. */
export const BankSuggestionListSchema = z
  .object({ items: z.array(BankSuggestionSchema).max(MAX_BANK_RECONCILIATION_ITEMS), total: count() })
  .meta({ id: 'BankSuggestionList' });
export type BankSuggestionList = z.output<typeof BankSuggestionListSchema>;
export const BankSuggestionQuerySchema = z.object({ accountId: z.uuid({ error: 'Selecione a conta' }) });
export type BankSuggestionQuery = z.input<typeof BankSuggestionQuerySchema>;

// ---------------------------------------------------------------- cartões

export const CardReceivablesQuerySchema = z.object({
  month: CompetenceMonthSchema,
  legalEntityId: z.uuid({ error: 'Selecione o CNPJ' }).optional(),
});
export type CardReceivablesQuery = z.input<typeof CardReceivablesQuerySchema>;

/** Parcelas que vencem no mês. `net` = `settled` + `writtenOff` + `overdue` + `upcoming`. */
export const CardDueSchema = z.object({
  titles: count(),
  gross: MoneyValueSchema,
  fee: MoneyValueSchema,
  net: MoneyValueSchema,
  settled: MoneyValueSchema,
  writtenOff: MoneyValueSchema,
  /** Venceu e ainda não entrou. */
  overdue: MoneyValueSchema,
  upcoming: MoneyValueSchema,
});
export type CardDue = z.infer<typeof CardDueSchema>;

/** Repasses com a data da baixa no mês. `amount` = `gross` − `fee` + `adjustments` − `debits`. */
export const CardReceivedSchema = z.object({
  gross: MoneyValueSchema,
  fee: MoneyValueSchema,
  adjustments: SignedMoneyValueSchema,
  /** Cancelamentos e contestações descontados pela adquirente no repasse. */
  debits: MoneyValueSchema,
  amount: SignedMoneyValueSchema,
  /** A taxa do cadastro sobre o bruto recebido, e a que saiu de fato (com os ajustes). Nulo sem recebimento. */
  contractedPercent: PercentValueSchema.nullable(),
  effectivePercent: z
    .string()
    .regex(/^-?\d{1,3}\.\d{2}$/)
    .nullable(),
});
export type CardReceived = z.infer<typeof CardReceivedSchema>;

export const CardReceivablesReportSchema = z
  .object({
    month: z.string(),
    acquirers: z.array(
      z.object({ id: UuidSchema, name: z.string(), due: CardDueSchema, received: CardReceivedSchema }),
    ),
    total: z.object({ due: CardDueSchema, received: CardReceivedSchema }),
    /** Cada vencimento do mês, por adquirente, do mais antigo ao mais novo. */
    days: z.array(
      z.object({
        dueOn: IsoDateSchema,
        acquirer: z.object({ id: UuidSchema, name: z.string() }),
        titles: count(),
        net: MoneyValueSchema,
        settled: MoneyValueSchema,
        open: MoneyValueSchema,
        status: z.enum(['received', 'partial', 'overdue', 'upcoming']),
      }),
    ),
  })
  .meta({ id: 'CardReceivablesReport' });
export type CardReceivablesReport = z.infer<typeof CardReceivablesReportSchema>;
export type CardDayStatus = CardReceivablesReport['days'][number]['status'];
export const CARD_DAY_STATUS_LABELS: Record<CardDayStatus, string> = {
  received: 'Recebido',
  partial: 'Recebido em parte',
  overdue: 'Atrasado',
  upcoming: 'A vencer',
};

// ---------------------------------------------------------------- documentos que faltam

export const MissingDocumentQuerySchema = CursorQuerySchema.extend({ month: CompetenceMonthSchema });
export type MissingDocumentQuery = z.input<typeof MissingDocumentQuerySchema>;
export type MissingDocumentQueryParsed = z.output<typeof MissingDocumentQuerySchema>;

/** Despesa do mês sem documento fiscal, com a mesma regra do fechamento (ADR-0056). */
export const MissingDocumentSchema = z.object({
  titleId: UuidSchema,
  description: z.string(),
  counterparty: z.string(),
  unitName: z.string(),
  category: z.string().nullable(),
  on: IsoDateSchema,
  amount: MoneyValueSchema,
  paid: z.boolean(),
});
export type MissingDocument = z.infer<typeof MissingDocumentSchema>;
export const MissingDocumentPageSchema = pageOf(MissingDocumentSchema)
  .extend({ count: count(), total: MoneyValueSchema })
  .meta({ id: 'MissingDocumentPage' });
export type MissingDocumentPage = z.infer<typeof MissingDocumentPageSchema>;
