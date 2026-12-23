import { z } from 'zod';
import {
  booleanQuery,
  cleanText,
  CursorQuerySchema,
  IsoDateTimeSchema,
  listOf,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import {
  FinanceTitleOriginSchema,
  FinanceTitleStatusSchema,
  PercentValueSchema,
  SignedMoneyValueSchema,
  type FinanceTitleOrigin,
  type FinanceTitleStatus,
} from './finance.js';
import { FISCAL_EXPORT_MONTH_PATTERN } from './fiscal-export.js';
import {
  centsToMoney,
  MoneySchema,
  MoneyValueSchema,
  moneyToCents,
  percentOfCents,
  percentToBasisPoints,
} from './money.js';
import { IsoDateSchema } from './patients.js';
import { PaymentCodeInputSchema } from './document-reading.js';
import {
  TitleWithholdingsSchema,
  WithholdingSchema,
  WithholdingsInputSchema,
  withholdingsCents,
} from './withholdings.js';

/*
 * Títulos a receber e a pagar (M06, Etapa 4b, 0.6.0; `.ai/architecture/M05-M06-vendas-financeiro.md`,
 * 2.4.10 e 2.4.11). Ler: `finance.read` nas unidades do título (ou de rede). Lançar, editar, conferir e ver a
 * chave PIX da devolução: `finance.write` na unidade do título. Aprovar e cancelar: `finance.approve` (rede),
 * sempre outra pessoa.
 *
 * LGPD (2.4.16): o título traz o número da venda, a contraparte e os valores, nunca as vacinas; a descrição
 * dos títulos da venda é gerada pelo servidor. Pessoa só no título de devolução (o nome de quem recebe, para
 * conferir o titular do PIX).
 */

export const FINANCE_TITLE_DIRECTIONS = ['receivable', 'payable'] as const;
export const FinanceTitleDirectionSchema = z.enum(FINANCE_TITLE_DIRECTIONS, {
  error: 'Selecione a receber ou a pagar',
});
export type FinanceTitleDirection = z.infer<typeof FinanceTitleDirectionSchema>;
export const FINANCE_TITLE_DIRECTION_LABELS: Record<FinanceTitleDirection, string> = {
  receivable: 'A receber',
  payable: 'A pagar',
};

export const FINANCE_TITLE_ORIGIN_LABELS: Record<FinanceTitleOrigin, string> = {
  sale_invoice: 'Fatura de empresa',
  sale_credit: 'Crédito da empresa (cancelamento)',
  card: 'Recebível de cartão',
  counter_pix: 'PIX a confirmar',
  counter_transfer: 'Transferência a confirmar',
  acquirer_debit: 'Débito do adquirente',
  stock_receipt: 'Nota de vacina',
  refund: 'Devolução ao cliente',
  manual: 'Lançamento manual',
  legacy: 'Saldo do sistema anterior',
  intercompany: 'Acerto entre CNPJs',
  received_note: 'Nota recebida',
  tax_assessment: 'Apuração de CBS e IBS',
};

/** Títulos que se editam e se cancelam pelo Financeiro; os outros, pela origem (venda, devolução, nota). */
export const FINANCE_TITLE_EDITABLE_ORIGINS = ['manual', 'stock_receipt', 'legacy', 'received_note'] as const;
export const FINANCE_TITLE_CANCELLABLE_ORIGINS = ['manual', 'legacy', 'received_note'] as const;
/** (0.76.0, ADR-0057) Só mudam o vencimento, a conta prevista, o documento e o código de pagamento: o valor vem da apuração. */
export const FINANCE_TITLE_PAYMENT_ONLY_ORIGINS = ['tax_assessment'] as const;

/** M10c (0.33.0): `legal_entity` é outro CNPJ da rede, nos títulos do acerto entre CNPJs. */
export const FINANCE_COUNTERPARTY_KINDS = [
  'acquirer',
  'bank',
  'person',
  'company',
  'supplier',
  'other',
  'legal_entity',
] as const;
export const FinanceCounterpartyKindSchema = z.enum(FINANCE_COUNTERPARTY_KINDS);
export type FinanceCounterpartyKind = z.infer<typeof FinanceCounterpartyKindSchema>;
export const FINANCE_COUNTERPARTY_KIND_LABELS: Record<FinanceCounterpartyKind, string> = {
  acquirer: 'Adquirente',
  bank: 'Banco',
  person: 'Pessoa',
  company: 'Empresa cliente',
  supplier: 'Fornecedor',
  other: 'Outra',
  legal_entity: 'Outro CNPJ da rede',
};

/**
 * Marcas para o Financeiro (N8; as notas de vacina da parte 5):
 * - `approval_waived`: nota com pedido aprovado, dentro do preço do pedido mais 5 % (decisão 12);
 * - `duplicates_mismatch`: a soma das duplicatas do XML difere do total da nota;
 * - `door_refusal`: a nota teve recusa na porta;
 * - `quarantine`: vacina da nota em quarentena ou bloqueada;
 * - `supplier_return`: devolução ao fornecedor aprovada;
 * - `receipt_reversed_paid`: o recebimento foi estornado com o título já pago (cobrar o fornecedor);
 * - `not_received`: PIX ou transferência do balcão que nunca chegou (decisão 28);
 * - `paid_upfront` (0.16.1, decisão 37): despesa lançada já paga (débito automático, boleto pago no banco), com
 *   a conferência posterior de outra pessoa (`postReviewed`);
 * - `possible_duplicate` (0.72.0): a conta da nota recebida parece já lançada (mesmo fornecedor e número, ou mesmo valor
 *   em data próxima);
 * - `note_cancelled` (0.72.0): a nota foi cancelada ou substituída com a conta já paga, inteira ou em parte.
 */
export const FINANCE_TITLE_FLAGS = [
  'approval_waived',
  'duplicates_mismatch',
  'door_refusal',
  'quarantine',
  'supplier_return',
  'receipt_reversed_paid',
  'not_received',
  'paid_upfront',
  'possible_duplicate',
  'note_cancelled',
] as const;
export const FinanceTitleFlagSchema = z.enum(FINANCE_TITLE_FLAGS);
export type FinanceTitleFlag = z.infer<typeof FinanceTitleFlagSchema>;
export const FINANCE_TITLE_FLAG_LABELS: Record<FinanceTitleFlag, string> = {
  approval_waived: 'Aprovação dispensada (nota dentro do preço do pedido)',
  duplicates_mismatch: 'Soma das duplicatas diferente do total da nota',
  door_refusal: 'Nota com recusa na porta',
  quarantine: 'Vacina em quarentena ou bloqueada',
  supplier_return: 'Devolução ao fornecedor aprovada',
  receipt_reversed_paid: 'Recebimento estornado com o título já pago',
  not_received: 'PIX ou transferência do balcão não recebido',
  paid_upfront: 'Despesa lançada já paga (conferência posterior)',
  possible_duplicate: 'Esta conta pode já estar lançada (mesmo valor ou mesmo número)',
  note_cancelled: 'Nota cancelada ou substituída com a conta já paga',
};

/** Contraparte: o tipo, o nome gravado no título e o id do cadastro (empresa, fornecedor, adquirente, pessoa). */
export const FinanceCounterpartySchema = z
  .object({ kind: FinanceCounterpartyKindSchema, id: UuidSchema.nullable(), name: z.string() })
  .meta({ id: 'FinanceCounterparty' });
export type FinanceCounterparty = z.infer<typeof FinanceCounterpartySchema>;

const titleCore = {
  id: UuidSchema,
  direction: FinanceTitleDirectionSchema,
  origin: FinanceTitleOriginSchema,
  status: FinanceTitleStatusSchema,
  unitId: UuidSchema,
  unitName: z.string(),
  legalEntityId: UuidSchema,
  /** Venda de origem (número; o Financeiro não lê vendas). */
  saleId: UuidSchema.nullable(),
  saleNumber: z.number().int().min(1).nullable(),
  counterparty: FinanceCounterpartySchema,
  documentNumber: z.string().nullable(),
  description: z.string(),
  category: z.object({ id: UuidSchema, name: z.string() }).nullable(),
  expectedAccount: z.object({ id: UuidSchema, name: z.string() }).nullable(),
  issuedOn: IsoDateSchema,
  dueOn: IsoDateSchema.nullable(),
  amount: MoneyValueSchema,
  /** Recebível de cartão: taxa e líquido (a baixa é pelo líquido). */
  feeAmount: MoneyValueSchema.nullable(),
  netAmount: MoneyValueSchema.nullable(),
  settledAmount: MoneyValueSchema,
  /** O que falta baixar: líquido (ou valor) − baixado. */
  openAmount: MoneyValueSchema,
  /** (0.76.0, ADR-0057 §5) Conta a pagar: o que será retido do fornecedor, já dentro do valor. Zero nas outras. */
  withholdingAmount: MoneyValueSchema,
  installment: z.number().int().min(1),
  installments: z.number().int().min(1),
  groupId: UuidSchema.nullable(),
  flags: z.array(FinanceTitleFlagSchema),
  /** Vencido e com saldo (dia da unidade). */
  overdue: z.boolean(),
  /** A pagar que ainda precisa da aprovação de outra pessoa antes da baixa (decisão 12). */
  approvalRequired: z.boolean(),
  /**
   * (0.87.1, decisão 12) Espera aprovação, mas não a de quem está lendo: a pessoa lançou, conferiu ou mudou o valor desta
   * conta, ou lançou ou mudou o valor de outra parcela dela. É a mesma regra que recusa a aprovação (`finance.self_approval`).
   */
  approvalNeedsOther: z.boolean(),
  /**
   * (0.16.1, decisão 37) Despesa já paga: quem a conferiu depois (outra pessoa com `finance.approve`). Na lista
   * desde a 0.19.5, para o selo e o filtro `postReviewPending` sem ler o detalhe de cada título.
   */
  postReviewed: PersonStampSchema.nullable(),
  /** (0.16.1, decisão 37) Título gerado pela despesa fixa mensal (o modelo). Na lista desde a 0.19.5. */
  recurringPayableId: UuidSchema.nullable(),
  version: z.number().int().min(1),
  createdAt: IsoDateTimeSchema,
};

export const FinanceTitleListItemSchema = z.object(titleCore).meta({ id: 'FinanceTitleListItem' });
export type FinanceTitleListItem = z.infer<typeof FinanceTitleListItemSchema>;

/**
 * (0.86.0, ADR-0064) Duas baixas que nascem e se estornam juntas:
 * - `credit_offset`: o crédito de uma empresa abate uma fatura dela, sem dinheiro;
 * - `intercompany`: o acerto entre CNPJs, pago na conta de um e recebido na conta do outro.
 */
export const SETTLEMENT_LINK_KINDS = ['credit_offset', 'intercompany'] as const;
export const SettlementLinkKindSchema = z.enum(SETTLEMENT_LINK_KINDS);
export type SettlementLinkKind = z.infer<typeof SettlementLinkKindSchema>;
export const SETTLEMENT_LINK_KIND_LABELS: Record<SettlementLinkKind, string> = {
  credit_offset: 'Encontro de contas',
  intercompany: 'Acerto entre CNPJs',
};

/**
 * (0.6.1) Linha de baixa do título, com o estorno: o histórico no detalhe e o id da linha para estornar
 * (`POST /finance/settlements/:id/reversal`).
 */
export const FinanceTitleSettlementSchema = z
  .object({
    /** Id da linha (o estorno é por linha). */
    id: UuidSchema,
    batchId: UuidSchema,
    settledOn: IsoDateSchema,
    account: z.object({ id: UuidSchema, name: z.string() }),
    principal: MoneyValueSchema,
    interest: MoneyValueSchema,
    fine: MoneyValueSchema,
    discount: MoneyValueSchema,
    withheld: MoneyValueSchema,
    /** (0.76.0) A retenção por tributo; vazia na baixa antiga, que guardou só o total. */
    withholdings: z.array(WithholdingSchema),
    /** Efeito no dinheiro do lote (o débito do adquirente, negativo). */
    amount: SignedMoneyValueSchema,
    recorded: PersonStampSchema,
    reversed: ReasonStampSchema.nullable(),
    /** (0.86.0, ADR-0064) A baixa é um dos dois lados de um encontro de contas: o estorno desfaz os dois. */
    linkKind: SettlementLinkKindSchema.nullable(),
  })
  .meta({ id: 'FinanceTitleSettlement' });
export type FinanceTitleSettlement = z.infer<typeof FinanceTitleSettlementSchema>;

/** (0.6.1) Encargos de atraso do contrato da empresa (N24): só sugeridos na baixa da fatura vencida. */
export const FinanceLateChargesSchema = z
  .object({
    /** Multa (%), uma vez sobre o que falta baixar. */
    finePercent: PercentValueSchema,
    /** Juros de mora (% ao mês), por dia de atraso (mês de 30 dias). */
    interestPercentPerMonth: PercentValueSchema,
  })
  .meta({ id: 'FinanceLateCharges' });
export type FinanceLateCharges = z.infer<typeof FinanceLateChargesSchema>;

/**
 * Multa e juros sugeridos para baixar um título vencido (N24), arredondados meio para cima: multa = valor ×
 * multa %; juros = valor × juros % ao mês × dias de atraso ÷ 30. Em dia (ou sem vencimento): zero. A pessoa
 * pode mudar os valores na baixa.
 */
export const suggestLateCharges = (input: {
  openAmount: string;
  dueOn: string | null;
  settledOn: string;
  charges: FinanceLateCharges;
}): { fine: string; interest: string } => {
  const open = moneyToCents(input.openAmount);
  if (input.dueOn === null || input.settledOn <= input.dueOn || open <= 0n) return { fine: '0.00', interest: '0.00' };
  const days = BigInt(
    Math.round((Date.parse(`${input.settledOn}T00:00:00Z`) - Date.parse(`${input.dueOn}T00:00:00Z`)) / 86_400_000),
  );
  // valor × (pontos-base ÷ 10.000) × dias ÷ 30, arredondado uma vez só, meio para cima.
  const scaled = open * percentToBasisPoints(input.charges.interestPercentPerMonth) * days;
  const divisor = 300_000n;
  return {
    fine: centsToMoney(percentOfCents(open, input.charges.finePercent)),
    interest: centsToMoney((scaled * 2n + divisor) / (2n * divisor)),
  };
};

/** (0.75.0, ADR-0056) Mês de competência da conta, `AAAA-MM`. */
export const CompetenceMonthSchema = z
  .string({ error: 'Informe o mês de competência' })
  .trim()
  .regex(FISCAL_EXPORT_MONTH_PATTERN, 'Use o mês no formato AAAA-MM')
  .refine((month) => month >= '2020-01' && month <= '2099-12', 'Mês de competência inválido');

export const FinanceTitleSchema = z
  .object({
    ...titleCore,
    /** Devolução por PIX ou transferência: a chave mascarada; a completa por `POST …/payment-key` (auditado). */
    paymentKeyMasked: z.string().nullable(),
    /**
     * (0.39.0, ADR-0037) Conta a pagar: a linha digitável do boleto (47 dígitos) ou da arrecadação (48), já conferida,
     * para quem paga copiar (a tela agrupa com `formatDigitableLine`).
     */
    paymentCode: z.string().nullable(),
    created: PersonStampSchema.nullable(),
    reviewed: PersonStampSchema.nullable(),
    approved: PersonStampSchema.nullable(),
    cancelled: ReasonStampSchema.nullable(),
    /** (0.6.1) Baixas do título, da mais antiga à mais nova, com o estorno. */
    settlements: z.array(FinanceTitleSettlementSchema),
    /** (0.6.4, decisão 12) Quem mudou o valor na conferência: não aprova o título. */
    amountChangedBy: z.object({ userId: UuidSchema, name: z.string() }).nullable(),
    /** (0.6.1) Fatura de empresa (`sale_invoice`): multa e juros do contrato, sugeridos na baixa. */
    lateCharges: FinanceLateChargesSchema.nullable(),
    /** (0.6.2, decisão 31) Abatimento do saldo que sobrou, sem dinheiro: o valor, quem, quando e o motivo. */
    writtenOff: ReasonStampSchema.extend({ amount: MoneyValueSchema }).nullable(),
    /**
     * (0.6.2, decisão 29) Autorização de outra pessoa (`finance.approve`) para a baixa passar do teto: na conta a
     * pagar, o máximo de juros + multa; na conta a receber, o máximo de desconto + retenções.
     */
    chargesAuthorization: ReasonStampSchema.extend({ amount: MoneyValueSchema }).nullable(),
    /**
     * (0.72.0, ADR-0054 §13) A nota que gerou a conta: `service`, NFS-e do Ambiente Nacional; `goods`, NF-e guardada em
     * XML. Nulo nas outras origens.
     */
    note: z.object({ kind: z.enum(['service', 'goods']), id: UuidSchema }).nullable(),
    /**
     * (0.75.0, ADR-0056) O mês em que a conta entra no resultado (`AAAA-MM`): o informado, o do vencimento na despesa fixa
     * ou o da emissão.
     */
    competence: z.string(),
    /** (0.76.0, ADR-0057) O que ainda falta reter na próxima baixa; nulo quando não há retenção prevista. */
    withholdings: TitleWithholdingsSchema.nullable(),
  })
  .meta({ id: 'FinanceTitle' });

/**
 * (0.72.0, ADR-0054 §13) A conta a pagar de uma nota, na tela da nota: só o que basta para abrir o título. As canceladas
 * ficam de fora.
 */
export const FinanceNotePayableSchema = z
  .object({
    id: UuidSchema,
    status: FinanceTitleStatusSchema,
    dueOn: IsoDateSchema.nullable(),
    amount: MoneyValueSchema,
    installment: z.number().int().min(1),
    installments: z.number().int().min(1),
  })
  .meta({ id: 'FinanceNotePayable' });
export type FinanceNotePayable = z.infer<typeof FinanceNotePayableSchema>;

/**
 * (0.6.2, decisão 31) Abatimento: encerra o saldo que sobrou de um título pago em parte, sem dinheiro, com
 * motivo. Outra pessoa com `finance.approve`, que não lançou o título nem registrou as baixas dele. Só nos
 * títulos do Financeiro (manual, nota de vacina e sistema anterior).
 */
export const FinanceTitleWriteOffRequestSchema = z
  .object({ version: VersionSchema, reason: cleanText(3, 300) })
  .meta({ id: 'FinanceTitleWriteOffRequest' });
export type FinanceTitleWriteOffRequest = z.input<typeof FinanceTitleWriteOffRequestSchema>;

/** (0.6.2, decisão 29) Desconto + retenções livres na baixa a receber: até 5 % do principal. */
export const SETTLEMENT_FREE_DEDUCTION_PERCENT = '5.00';

/**
 * (0.6.2, decisão 29) Autorização para a baixa passar do teto, dada por outra pessoa com `finance.approve`
 * (quem registra a baixa não pode ser quem autorizou). A pagar: o máximo de juros + multa, mais o desconto
 * quando passa de 5 % do principal (sem autorização, nenhum juro nem multa, e desconto até 5 %; 0.6.5, F7).
 * A receber: o máximo de desconto + retenções (sem autorização, 5 % do principal).
 */
export const FinanceTitleChargesAuthorizationRequestSchema = z
  .object({ version: VersionSchema, amount: MoneySchema, reason: cleanText(3, 300) })
  .meta({ id: 'FinanceTitleChargesAuthorizationRequest' });
export type FinanceTitleChargesAuthorizationRequest = z.input<typeof FinanceTitleChargesAuthorizationRequestSchema>;

/** Valores de uma linha da baixa que entram no teto da decisão 29. */
export type SettlementChargesLine = {
  principal: string;
  interest: string;
  fine: string;
  discount: string;
  withheld: string;
};

/**
 * Quanto as linhas da baixa de um título usam do teto da decisão 29, em centavos, somadas (revisão final da 4b,
 * F6: o teto vale para o título inteiro, com as linhas não estornadas e a nova). O livre do desconto + retenções é
 * 5 % do principal de cada linha, somado.
 * - A pagar: juros + multa, sem livre. (0.6.5, F7) O desconto entra também, inteiro, quando passa do livre. (0.76.0) A
 *   retenção não conta: ela já foi aprovada com a conta e não passa do previsto.
 * - A receber: desconto + retenções, com o livre.
 * Passa do teto quando `used > free`.
 */
export const settlementTitleChargesCents = (
  direction: FinanceTitleDirection,
  lines: readonly SettlementChargesLine[],
): { used: bigint; free: bigint } => {
  let charges = 0n;
  let deduction = 0n;
  let deductionFree = 0n;
  for (const line of lines) {
    charges += moneyToCents(line.interest) + moneyToCents(line.fine);
    deduction += moneyToCents(line.discount) + (direction === 'payable' ? 0n : moneyToCents(line.withheld));
    deductionFree += percentOfCents(moneyToCents(line.principal), SETTLEMENT_FREE_DEDUCTION_PERCENT);
  }
  if (direction === 'payable') {
    return { used: charges + (deduction > deductionFree ? deduction : 0n), free: 0n };
  }
  return { used: deduction, free: deductionFree };
};

/** O teto da decisão 29 de uma linha só (ver `settlementTitleChargesCents`). */
export const settlementLineChargesCents = (
  direction: FinanceTitleDirection,
  line: SettlementChargesLine,
): { used: bigint; free: bigint } => settlementTitleChargesCents(direction, [line]);
export type FinanceTitle = z.infer<typeof FinanceTitleSchema>;

export const FinanceTitlePageSchema = pageOf(FinanceTitleListItemSchema).meta({ id: 'FinanceTitlePage' });
export type FinanceTitlePage = z.infer<typeof FinanceTitlePageSchema>;
export const FinanceTitleListSchema = listOf(FinanceTitleSchema).meta({ id: 'FinanceTitleList' });
export type FinanceTitleList = z.infer<typeof FinanceTitleListSchema>;

/** Filtros (contraparte só por id; nada pessoal na URL). Ordem: vencimento, sem vencimento por último. */
export const FinanceTitleListQuerySchema = CursorQuerySchema.extend({
  direction: FinanceTitleDirectionSchema.optional(),
  status: FinanceTitleStatusSchema.optional(),
  /** Em aberto: a conferir, em aberto, aprovado e baixado em parte. */
  openOnly: booleanQuery().optional(),
  overdue: booleanQuery().optional(),
  origin: FinanceTitleOriginSchema.optional(),
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
  dueFrom: IsoDateSchema.optional(),
  dueTo: IsoDateSchema.optional(),
  companyId: z.uuid().optional(),
  supplierId: z.uuid().optional(),
  acquirerId: z.uuid().optional(),
  saleId: z.uuid().optional(),
  /** (0.19.5) Despesa já paga (`paid_upfront`) ainda sem a conferência posterior, fora as canceladas. */
  postReviewPending: booleanQuery().optional(),
  /** (0.19.5) Títulos gerados por uma despesa fixa mensal. */
  recurringPayableId: z.uuid().optional(),
}).superRefine((q, ctx) => {
  if (q.dueFrom && q.dueTo && q.dueFrom > q.dueTo) {
    ctx.addIssue({ code: 'custom', path: ['dueTo'], message: 'O fim deve ser igual ou posterior ao início' });
  }
});
export type FinanceTitleListQuery = z.input<typeof FinanceTitleListQuerySchema>;
export type FinanceTitleListQueryParsed = z.output<typeof FinanceTitleListQuerySchema>;

/** Situações em aberto (com saldo a baixar). */
export const FINANCE_TITLE_OPEN_STATUSES: readonly FinanceTitleStatus[] = [
  'to_review',
  'open',
  'approved',
  'partially_settled',
];

// ---------------------------------------------------------------- busca e resumo da lista (0.86.0, ADR-0064)

/**
 * As janelas de vencimento, pelo dia de cada unidade. Nenhuma se sobrepõe à outra: um título em aberto está em uma, e só uma.
 * `next7`: de amanhã até o sétimo dia; `later`: depois disso.
 */
export const FINANCE_DUE_WINDOWS = ['overdue', 'today', 'next7', 'later', 'no_due'] as const;
export const FinanceDueWindowSchema = z.enum(FINANCE_DUE_WINDOWS, { error: 'Selecione o vencimento' });
export type FinanceDueWindow = z.infer<typeof FinanceDueWindowSchema>;
export const FINANCE_DUE_WINDOW_LABELS: Record<FinanceDueWindow, string> = {
  overdue: 'Vencidas',
  today: 'Vencem hoje',
  next7: 'Próximos 7 dias',
  later: 'Mais adiante',
  no_due: 'Sem vencimento',
};

export const FINANCE_TITLE_ORDERS = ['due_asc', 'due_desc'] as const;
export const FinanceTitleOrderSchema = z.enum(FINANCE_TITLE_ORDERS, { error: 'Selecione a ordem' });
export type FinanceTitleOrder = z.infer<typeof FinanceTitleOrderSchema>;

/**
 * `POST /finance/titles/search` (`finance.read`): a lista da tela nova. O texto vai no corpo porque pode ser o nome de uma
 * pessoa. Procura na contraparte, no número do documento, na descrição e no número da venda, sem acento nem maiúscula.
 */
export const FinanceTitleSearchRequestSchema = z
  .object({
    direction: FinanceTitleDirectionSchema,
    search: z.string().trim().max(120, 'Use até 120 caracteres').default(''),
    unitId: z.uuid({ error: 'Selecione a unidade' }).nullable().default(null),
    status: FinanceTitleStatusSchema.nullable().default(null),
    /** Só o que tem saldo a baixar. Com `due`, já vale por si. */
    openOnly: z.boolean().default(false),
    due: FinanceDueWindowSchema.nullable().default(null),
    dueFrom: IsoDateSchema.nullable().default(null),
    dueTo: IsoDateSchema.nullable().default(null),
    origin: FinanceTitleOriginSchema.nullable().default(null),
    companyId: z.uuid().nullable().default(null),
    supplierId: z.uuid().nullable().default(null),
    acquirerId: z.uuid().nullable().default(null),
    recurringPayableId: z.uuid().nullable().default(null),
    /** A pagar que ainda espera a aprovação de outra pessoa. */
    approvalPending: z.boolean().default(false),
    postReviewPending: z.boolean().default(false),
    order: FinanceTitleOrderSchema.default('due_asc'),
    cursor: CursorQuerySchema.shape.cursor,
    limit: CursorQuerySchema.shape.limit,
  })
  .superRefine((q, ctx) => {
    if (q.dueFrom && q.dueTo && q.dueFrom > q.dueTo) {
      ctx.addIssue({ code: 'custom', path: ['dueTo'], message: 'O fim deve ser igual ou posterior ao início' });
    }
  })
  .meta({ id: 'FinanceTitleSearchRequest' });
export type FinanceTitleSearchRequest = z.input<typeof FinanceTitleSearchRequestSchema>;
export type FinanceTitleSearchInput = z.output<typeof FinanceTitleSearchRequestSchema>;

const titleBucket = z.object({ count: z.number().int().min(0), amount: MoneyValueSchema });

/**
 * `GET /finance/titles/summary?direction=&unitId=` (`finance.read`): o saldo em aberto em cada janela de vencimento. A soma das
 * cinco é `open`. O débito da adquirente é uma conta a pagar sem vencimento: ela o desconta de um repasse.
 */
export const FinanceTitleSummaryQuerySchema = z.object({
  direction: FinanceTitleDirectionSchema,
  unitId: z.uuid({ error: 'Selecione a unidade' }).optional(),
});
export type FinanceTitleSummaryQuery = z.input<typeof FinanceTitleSummaryQuerySchema>;
export const FinanceTitleSummarySchema = z
  .object({
    direction: FinanceTitleDirectionSchema,
    unitId: UuidSchema.nullable(),
    /** O dia de hoje na unidade (na rede, o da primeira unidade). */
    today: IsoDateSchema,
    open: titleBucket,
    due: z.object({
      overdue: titleBucket,
      today: titleBucket,
      next7: titleBucket,
      later: titleBucket,
      no_due: titleBucket,
    }),
    /** Trabalho parado, também dentro de `open`: a conferir e a aprovar. */
    toReview: titleBucket,
    toApprove: titleBucket,
    /** (0.94.0, ADR-0071) Quantas compras ou recebimentos diferentes há em `open`: as parcelas da mesma conta contam uma vez. */
    accounts: z.number().int().min(0),
  })
  .meta({ id: 'FinanceTitleSummary' });
export type FinanceTitleSummary = z.infer<typeof FinanceTitleSummarySchema>;

export const MAX_MANUAL_TITLE_INSTALLMENTS = 60;

/** Contraparte do lançamento manual: fornecedor do M03, empresa cliente ou texto (ex.: concessionária). */
export const FinanceManualCounterpartySchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('supplier'), supplierId: z.uuid({ error: 'Selecione o fornecedor' }) }),
    z.object({ kind: z.literal('company'), companyId: z.uuid({ error: 'Selecione a empresa' }) }),
    z.object({ kind: z.literal('other'), name: cleanText(2, 120) }),
  ])
  .meta({ id: 'FinanceManualCounterparty' });
export type FinanceManualCounterparty = z.input<typeof FinanceManualCounterpartySchema>;

/**
 * Lançamento manual (2.4.11): a receber ou a pagar, com categoria do tipo (receita ou despesa). Com parcelas,
 * o valor é dividido (os centavos que sobram na primeira) e os vencimentos seguem de mês em mês. A pagar
 * precisa da aprovação de outra pessoa antes da baixa (decisão 12).
 */
export const FinanceTitleCreateRequestSchema = z
  .object({
    direction: FinanceTitleDirectionSchema,
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    counterparty: FinanceManualCounterpartySchema,
    categoryId: z.uuid({ error: 'Selecione a categoria' }),
    documentNumber: nullableFormField(cleanText(1, 60)).default(null),
    description: cleanText(3, 300),
    dueOn: IsoDateSchema,
    amount: MoneySchema.refine((v) => Number(v) > 0, 'O valor precisa ser maior que zero'),
    installments: z
      .number({ error: 'Informe as parcelas' })
      .int()
      .min(1, `De 1 a ${MAX_MANUAL_TITLE_INSTALLMENTS} parcelas`)
      .max(MAX_MANUAL_TITLE_INSTALLMENTS, `De 1 a ${MAX_MANUAL_TITLE_INSTALLMENTS} parcelas`)
      .default(1),
    expectedAccountId: z.uuid({ error: 'Selecione a conta' }).nullable().default(null),
    /** (0.39.0, ADR-0037) Só na conta a pagar de uma parcela (cada boleto tem o seu código). */
    paymentCode: nullableFormField(PaymentCodeInputSchema).default(null),
    /** (0.75.0, ADR-0056) O mês de competência de todas as parcelas; sem ele, o da emissão. */
    competence: CompetenceMonthSchema.nullable().default(null),
    /** (0.76.0, ADR-0057 §5) O que a CCA retém do fornecedor; o valor da conta é o bruto. Só a pagar, sem parcelas. */
    withholdings: WithholdingsInputSchema.default([]),
    /** (0.85.0, ADR-0064) A emissão do documento, até hoje; sem ela, o dia do lançamento. */
    issuedOn: IsoDateSchema.nullable().default(null),
    /**
     * (0.85.0, ADR-0064) As parcelas como estão nos boletos, cada uma com o vencimento, o valor e o código. A quantidade é
     * `installments`, a primeira vence em `dueOn` e a soma é `amount`. Sem elas, o valor se divide em partes iguais, mês a mês.
     */
    parcels: z
      .array(
        z.object({
          dueOn: IsoDateSchema,
          amount: MoneySchema.refine((v) => Number(v) > 0, 'O valor precisa ser maior que zero'),
          paymentCode: nullableFormField(PaymentCodeInputSchema).default(null),
        }),
      )
      .max(MAX_MANUAL_TITLE_INSTALLMENTS)
      .default([]),
    /**
     * (0.94.0, ADR-0071) A pessoa viu a conta parecida (`finance.possible_duplicate`: mesmo fornecedor e mesmo número, ou mesmo
     * valor numa conta sem vencimento) e confirma que esta é outra despesa.
     */
    acknowledgeDuplicate: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.parcels.length > 0) {
      const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['parcels'], message });
      const codes = v.parcels.flatMap((p) => p.paymentCode ?? []);
      const sum = v.parcels.reduce((total, p) => total + moneyToCents(p.amount), 0n);
      if (v.parcels.length < 2 || v.parcels.length !== v.installments) issue('Informe todas as parcelas');
      else if (v.parcels[0]!.dueOn !== v.dueOn) issue('A primeira parcela vence na data da conta');
      else if (sum !== moneyToCents(v.amount)) issue('A soma das parcelas é diferente do valor da conta');
      else if (codes.length > 0 && v.direction !== 'payable') issue('O código de pagamento é só da conta a pagar');
      else if (new Set(codes).size !== codes.length) issue('O mesmo código de pagamento está em duas parcelas');
    }
    if (v.withholdings.length > 0) {
      const message =
        v.direction !== 'payable'
          ? 'A retenção prevista é só da conta a pagar'
          : v.installments > 1
            ? 'Com parcelas, informe a retenção em cada conta'
            : withholdingsCents(v.withholdings) >= moneyToCents(v.amount)
              ? 'As retenções precisam ser menores que o valor da conta'
              : null;
      if (message) ctx.addIssue({ code: 'custom', path: ['withholdings'], message });
    }
    if (v.paymentCode === null) return;
    if (v.direction !== 'payable') {
      ctx.addIssue({ code: 'custom', path: ['paymentCode'], message: 'O código de pagamento é só da conta a pagar' });
    } else if (v.installments > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['paymentCode'],
        message: 'Com parcelas, lance o código de cada boleto na parcela dele',
      });
    }
  })
  .meta({ id: 'FinanceTitleCreateRequest' });
export type FinanceTitleCreateRequest = z.input<typeof FinanceTitleCreateRequestSchema>;

/**
 * Edição (lançamento manual, nota de vacina e saldo do sistema anterior). O valor só muda "a conferir"; os
 * outros campos, enquanto nada foi baixado. (0.75.0, ADR-0056) Depois da baixa, só a competência e o número do documento que
 * faltava.
 */
export const FinanceTitleUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    description: cleanText(3, 300).optional(),
    documentNumber: nullableFormField(cleanText(1, 60)).optional(),
    categoryId: z.uuid({ error: 'Selecione a categoria' }).optional(),
    dueOn: IsoDateSchema.optional(),
    expectedAccountId: z.uuid({ error: 'Selecione a conta' }).nullable().optional(),
    amount: MoneySchema.refine((v) => Number(v) > 0, 'O valor precisa ser maior que zero').optional(),
    /** (0.39.0, ADR-0037) Só na conta a pagar, enquanto nada foi baixado; `null` apaga. */
    paymentCode: nullableFormField(PaymentCodeInputSchema).optional(),
    /** (0.75.0, ADR-0056) O mês de competência. */
    competence: CompetenceMonthSchema.optional(),
    /** (0.76.0, ADR-0057 §5) Só na conta a pagar ainda não aprovada; substitui a lista inteira. */
    withholdings: WithholdingsInputSchema.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), 'Informe ao menos um campo')
  .meta({ id: 'FinanceTitleUpdateRequest' });
export type FinanceTitleUpdateRequest = z.input<typeof FinanceTitleUpdateRequestSchema>;

/**
 * (0.16.1, decisão 36 e 37) Receita recebida e despesa já paga, num passo só: `POST /finance/titles/received` e
 * `POST /finance/titles/paid` lançam o título manual (uma parcela) e a baixa na conta informada (banco ou cofre
 * do mesmo CNPJ e da unidade), na data do dinheiro. A despesa já paga não espera a aprovação (decisão 12): nasce
 * com `paid_upfront` e vai para a conferência posterior de outra pessoa (`POST /finance/titles/:id/post-review`).
 * "Excluir" é estornar a baixa (outra pessoa) e cancelar o título.
 */
export const FinanceTitleSettledCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    counterparty: FinanceManualCounterpartySchema,
    categoryId: z.uuid({ error: 'Selecione a categoria' }),
    documentNumber: nullableFormField(cleanText(1, 60)).default(null),
    description: cleanText(3, 300),
    amount: MoneySchema.refine((v) => Number(v) > 0, 'O valor precisa ser maior que zero'),
    accountId: z.uuid({ error: 'Selecione a conta' }),
    settledOn: IsoDateSchema,
    /** (0.75.0, ADR-0056) O mês de competência; sem ele, o do dia em que o dinheiro andou. */
    competence: CompetenceMonthSchema.nullable().default(null),
    /** (0.94.0, ADR-0071) Só na despesa já paga: a pessoa confirma que não é a conta parecida que já existe. */
    acknowledgeDuplicate: z.boolean().default(false),
  })
  .meta({ id: 'FinanceTitleSettledCreateRequest' });
export type FinanceTitleSettledCreateRequest = z.input<typeof FinanceTitleSettledCreateRequestSchema>;

/** Cancelamento: com o motivo. */
export const FinanceTitleCancelRequestSchema = z
  .object({ version: VersionSchema, reason: cleanText(3, 300) })
  .meta({ id: 'FinanceTitleCancelRequest' });
export type FinanceTitleCancelRequest = z.input<typeof FinanceTitleCancelRequestSchema>;

/** Chave PIX da devolução e o nome de quem deve recebê-la (o Financeiro confere o titular antes de pagar). */
export const FinanceTitlePaymentKeySchema = z
  .object({ titleId: UuidSchema, pixKey: z.string(), holderName: z.string() })
  .meta({ id: 'FinanceTitlePaymentKey' });
export type FinanceTitlePaymentKey = z.infer<typeof FinanceTitlePaymentKeySchema>;

/**
 * PIX ou transferência do balcão que nunca chegou (decisão 28, N2): outra pessoa com `finance.approve`, que
 * não recebeu o pagamento, marca o título como "não recebido". O título é cancelado, o pagamento é anulado
 * como uma correção (a venda volta a ter saldo em aberto) e a devolução pendente sobre ele é cancelada junto.
 */
export const FinanceTitleNotReceivedRequestSchema = z
  .object({ version: VersionSchema, reason: cleanText(3, 300) })
  .meta({ id: 'FinanceTitleNotReceivedRequest' });
export type FinanceTitleNotReceivedRequest = z.input<typeof FinanceTitleNotReceivedRequestSchema>;
