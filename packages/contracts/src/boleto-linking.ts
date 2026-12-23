import { z } from 'zod';
import { CNPJ_NORMALIZED_PATTERN, normalizeCnpj } from './br.js';
import {
  blankToNull,
  cleanText,
  draftText,
  IsoDateTimeSchema,
  listOf,
  PersonStampSchema,
  ReasonStampSchema,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { DOCUMENT_READING_FILE_TYPES, PaymentCodeInputSchema } from './document-reading.js';
import { FinanceTitleOriginSchema, FinanceTitleStatusSchema, SignedMoneyValueSchema } from './finance.js';
import { FINANCE_TITLE_FILE_MAX_BYTES } from './finance-title-documents.js';
import {
  FinanceCounterpartySchema,
  FinanceTitleListItemSchema,
  MAX_MANUAL_TITLE_INSTALLMENTS,
} from './finance-titles.js';
import { MoneySchema, MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.94.0, ADR-0071) Os boletos vinculados à nota que já está em Contas a pagar. Uma compra é uma obrigação só: a conta da
 * nota e as parcelas dela (títulos com o mesmo `groupId`). Vincular boletos distribui o saldo; nunca muda o total, aprova,
 * paga ou lança outra despesa.
 *
 * Permissões: `finance.write` na unidade da conta para conferir e vincular; `finance.read` para ver. Desfazer, tirar ou
 * trocar o boleto de uma conta aprovada pede também `finance.approve`. Nada muda em parcela paga ou conciliada.
 *
 * LGPD: o código do boleto, o CNPJ e o nome do arquivo vão só no corpo, nunca na URL, no log ou na auditoria.
 */

const PositiveMoneySchema = MoneySchema.refine((v) => Number(v) > 0, 'O valor precisa ser maior que zero');
const text = (max: number) => z.preprocess(blankToNull, draftText(max).nullable()).default(null);
const cnpj = z
  .preprocess(
    blankToNull,
    z.string().max(20).overwrite(normalizeCnpj).regex(CNPJ_NORMALIZED_PATTERN, 'CNPJ inválido').nullable(),
  )
  .default(null);

// ---------------------------------------------------------------- situações e motivos

/** Como o boleto foi lido. */
export const BOLETO_READ_SOURCES = ['text', 'image', 'barcode', 'typed', 'manual'] as const;
export const BoletoReadSourceSchema = z.enum(BOLETO_READ_SOURCES);
export type BoletoReadSource = z.infer<typeof BoletoReadSourceSchema>;
export const BOLETO_READ_SOURCE_LABELS: Record<BoletoReadSource, string> = {
  text: 'Texto do arquivo',
  image: 'Texto reconhecido na imagem',
  barcode: 'Código de barras da página',
  typed: 'Linha digitada ou colada',
  manual: 'Preenchido à mão',
};

/** Como a conta foi achada. `person` e `explicit_target`: escolha de quem confere. */
export const BOLETO_IDENTIFICATIONS = [
  'linked_code',
  'nfe_key',
  'supplier_number',
  'parcel_reference',
  'explicit_target',
  'person',
] as const;
export const BoletoIdentificationSchema = z.enum(BOLETO_IDENTIFICATIONS);
export type BoletoIdentification = z.infer<typeof BoletoIdentificationSchema>;
export const BOLETO_IDENTIFICATION_LABELS: Record<BoletoIdentification, string> = {
  linked_code: 'O código já está nesta conta',
  nfe_key: 'Chave da NF-e no arquivo',
  supplier_number: 'CNPJ do fornecedor e número da nota',
  parcel_reference: 'Número da parcela no boleto',
  explicit_target: 'Vinculação aberta pela própria conta',
  person: 'Nota escolhida por você',
};

/** Por que uma conta foi sugerida. Nenhum destes, sozinho, vincula. */
export const BOLETO_CANDIDATE_REASONS = [
  'same_document_number',
  'same_supplier',
  'same_company',
  'sum_is_balance',
  'amounts_match_parcels',
  'no_due_date',
] as const;
export const BoletoCandidateReasonSchema = z.enum(BOLETO_CANDIDATE_REASONS);
export type BoletoCandidateReason = z.infer<typeof BoletoCandidateReasonSchema>;
export const BOLETO_CANDIDATE_REASON_LABELS: Record<BoletoCandidateReason, string> = {
  same_document_number: 'Mesmo número da nota',
  same_supplier: 'Mesmo CNPJ do fornecedor',
  same_company: 'Mesma empresa, outra filial',
  sum_is_balance: 'A soma dos boletos é o saldo da conta',
  amounts_match_parcels: 'Os valores são os das parcelas',
  no_due_date: 'Conta sem vencimento',
};

/**
 * O que falta resolver. `block`: não vincula enquanto existir. `confirm`: a pessoa confere e confirma (com motivo, nos de
 * `BOLETO_REASON_ISSUES`). `info`: só avisa.
 */
export const BOLETO_ISSUE_LEVELS = ['block', 'confirm', 'info'] as const;
export const BOLETO_ISSUES = [
  // do boleto
  'code_invalid',
  'code_missing',
  'code_repeated',
  'amount_missing',
  'amount_invalid',
  'amount_conflict',
  'due_missing',
  'due_conflict',
  'due_ambiguous',
  'overdue',
  'repeated_page',
  'adjustment_reason',
  'linked_elsewhere',
  'previously_replaced',
  // do boleto com a conta
  'other_unit',
  'payer_other_company',
  'payer_branch',
  'beneficiary_differs',
  'beneficiary_branch',
  'reference_differs',
  'due_differs',
  'due_before_issue',
  'parcel_amount_differs',
  'net_of_withholdings',
  // da conta
  'target_settled',
  'target_cancelled',
  'target_locked',
  'withholdings_split',
  'exceeds_balance',
  'parcels_mismatch',
  'parcels_reorganized',
  'remainder',
] as const;
export const BoletoIssueCodeSchema = z.enum(BOLETO_ISSUES);
export type BoletoIssueCode = z.infer<typeof BoletoIssueCodeSchema>;
export const BOLETO_ISSUE_LABELS: Record<BoletoIssueCode, string> = {
  code_invalid: 'O código do boleto não confere. Compare com o papel e corrija',
  code_missing: 'Sem linha digitável. Confirme para vincular mesmo assim',
  code_repeated: 'Este código já está em outra linha desta conferência',
  amount_missing: 'Informe o valor do boleto',
  amount_invalid: 'Os acréscimos e descontos passam do valor do boleto',
  amount_conflict: 'O valor impresso é diferente do valor do código',
  due_missing: 'Informe o vencimento do boleto',
  due_conflict: 'Há duas datas de vencimento. Escolha a certa',
  due_ambiguous: 'O vencimento do código está longe de hoje. Confirme a data no papel',
  overdue: 'Este boleto já venceu',
  repeated_page: 'O mesmo boleto apareceu em mais de uma página e conta uma vez só',
  adjustment_reason: 'Explique os juros, a multa, o desconto ou a retenção',
  linked_elsewhere: 'Este boleto já está em outra conta. Ele não muda de conta sozinho',
  previously_replaced: 'Este boleto já foi trocado ou desvinculado antes',
  other_unit: 'Esta conta é de outra unidade',
  payer_other_company: 'O pagador do boleto é outra empresa',
  payer_branch: 'O pagador do boleto é outro CNPJ da mesma empresa',
  beneficiary_differs: 'Quem recebe o boleto não é o fornecedor da nota',
  beneficiary_branch: 'Quem recebe é outra filial do fornecedor',
  reference_differs: 'O número do documento no boleto não é o da nota',
  due_differs: 'O vencimento do boleto é diferente do vencimento da parcela',
  due_before_issue: 'O boleto vence antes da emissão da nota',
  parcel_amount_differs: 'O valor do boleto é diferente do valor da parcela que já tem este código',
  net_of_withholdings: 'O boleto cobra o valor líquido: a conta tem retenção prevista',
  target_settled: 'Esta conta já está paga',
  target_cancelled: 'Esta conta está cancelada',
  target_locked: 'Esta conta não se divide em parcelas: o valor dela vem da origem',
  withholdings_split: 'Esta conta tem retenção prevista e não se divide em parcelas',
  exceeds_balance: 'Os boletos passam do saldo da conta',
  parcels_mismatch: 'Os boletos não combinam com as parcelas desta conta. Ajuste as parcelas antes',
  parcels_reorganized: 'As parcelas sem boleto serão refeitas com os valores e as datas dos boletos',
  remainder: 'Sobra um saldo sem boleto. Ele fica numa parcela sem vencimento',
};
/** As divergências que só passam com o motivo escrito e devolvem a conta para a aprovação de outra pessoa. */
export const BOLETO_REASON_ISSUES = [
  'amount_conflict',
  'payer_branch',
  'beneficiary_differs',
  'reference_differs',
] as const satisfies readonly BoletoIssueCode[];
export const boletoIssueNeedsReason = (code: BoletoIssueCode): boolean =>
  (BOLETO_REASON_ISSUES as readonly BoletoIssueCode[]).includes(code);

export const BoletoIssueSchema = z
  .object({
    code: BoletoIssueCodeSchema,
    level: z.enum(BOLETO_ISSUE_LEVELS),
    /** O boleto a que se refere; nulo quando é da conta. */
    rowId: UuidSchema.nullable(),
    /** As duas leituras, a diferença ou onde o boleto está, em texto pronto. */
    detail: z.string().nullable(),
    /** Já conferido pela pessoa (só em `confirm`). */
    acknowledged: z.boolean(),
  })
  .meta({ id: 'BoletoIssue' });
export type BoletoIssue = z.infer<typeof BoletoIssueSchema>;

// ---------------------------------------------------------------- a obrigação

/** A conta da nota, com as parcelas somadas. `id` é o do título original, que nunca muda. */
export const FinanceObligationSummarySchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    counterparty: FinanceCounterpartySchema,
    counterpartyCnpj: z.string().nullable(),
    origin: FinanceTitleOriginSchema,
    documentNumber: z.string().nullable(),
    series: z.string().nullable(),
    issuedOn: IsoDateSchema,
    /** O valor da compra, igual antes e depois do vínculo. */
    amount: MoneyValueSchema,
    openAmount: MoneyValueSchema,
    settledAmount: MoneyValueSchema,
    /** A situação que resume as parcelas que valem. */
    status: FinanceTitleStatusSchema,
    /** Alguma parcela espera a aprovação de outra pessoa. */
    approvalRequired: z.boolean(),
    parcels: z.number().int().min(0),
    parcelsWithBoleto: z.number().int().min(0),
    firstDueOn: IsoDateSchema.nullable(),
    lastDueOn: IsoDateSchema.nullable(),
  })
  .meta({ id: 'FinanceObligationSummary' });
export type FinanceObligationSummary = z.infer<typeof FinanceObligationSummarySchema>;

/** Uma linha da prévia ou da conta. */
export const BOLETO_PARCEL_STATES = ['paid', 'with_boleto', 'without_boleto', 'new_boleto'] as const;
export const BoletoParcelStateSchema = z.enum(BOLETO_PARCEL_STATES);
export type BoletoParcelState = z.infer<typeof BoletoParcelStateSchema>;
export const BOLETO_PARCEL_STATE_LABELS: Record<BoletoParcelState, string> = {
  paid: 'Paga',
  with_boleto: 'Com boleto',
  without_boleto: 'Sem boleto',
  new_boleto: 'Boleto a vincular',
};
export const BoletoPlanParcelSchema = z
  .object({
    /** Nulo na parcela que ainda vai nascer. */
    titleId: UuidSchema.nullable(),
    number: z.number().int().min(1),
    dueOn: IsoDateSchema.nullable(),
    amount: MoneyValueSchema,
    openAmount: MoneyValueSchema,
    state: BoletoParcelStateSchema,
    rowId: UuidSchema.nullable(),
  })
  .meta({ id: 'BoletoPlanParcel' });
export type BoletoPlanParcel = z.infer<typeof BoletoPlanParcelSchema>;

// ---------------------------------------------------------------- conferência (rascunho)

export const BOLETO_DRAFT_FILE_TYPES = DOCUMENT_READING_FILE_TYPES;
export const BOLETO_DRAFT_FILE_MAX_BYTES = FINANCE_TITLE_FILE_MAX_BYTES;
export const MAX_BOLETO_DRAFT_FILES = 10;
export const MAX_BOLETO_DRAFT_ROWS = MAX_MANUAL_TITLE_INSTALLMENTS;
/** Conferências abertas por unidade: acima disso, termine ou descarte alguma. */
export const MAX_OPEN_BOLETO_DRAFTS = 50;

const rowFields = {
  id: UuidSchema,
  fileId: UuidSchema.nullable().default(null),
  page: z.number().int().min(1).max(999).nullable().default(null),
  source: BoletoReadSourceSchema,
  /** A linha digitável ou o código de barras, como a pessoa deixou; a API confere os dígitos. */
  code: draftText(120).default(''),
  /** Só vale quando o código não traz o valor. */
  amount: PositiveMoneySchema.nullable().default(null),
  dueOn: IsoDateSchema.nullable().default(null),
  /** A pessoa conferiu a data no papel (duas leituras, data longe ou código sem data). */
  dueConfirmed: z.boolean().default(false),
  beneficiaryName: text(160),
  beneficiaryCnpj: cnpj,
  payerCnpj: cnpj,
  nossoNumero: text(40),
  documentRef: text(40),
  parcelLabel: text(20),
  interest: MoneySchema.default('0.00'),
  fine: MoneySchema.default('0.00'),
  /** Desconto ou abatimento impresso no boleto. */
  discount: MoneySchema.default('0.00'),
  withheld: MoneySchema.default('0.00'),
  /** Por que o valor do boleto é diferente do valor da parcela. */
  differenceReason: text(300),
  /** A conta escolhida pela pessoa para este boleto. */
  targetId: UuidSchema.nullable().default(null),
  /** Fica fora desta vinculação. */
  excluded: z.boolean().default(false),
  /** As contas que a pessoa disse que não são deste boleto: não voltam sozinhas, só pela busca. */
  rejectedIds: z.array(UuidSchema).max(20).default([]),
  acknowledged: z.array(BoletoIssueCodeSchema).max(BOLETO_ISSUES.length).default([]),
};
export const BoletoDraftRowInputSchema = z.object(rowFields).meta({ id: 'BoletoDraftRowInput' });
export type BoletoDraftRowInput = z.input<typeof BoletoDraftRowInputSchema>;
export type BoletoDraftRowValues = z.output<typeof BoletoDraftRowInputSchema>;

/** O que a pessoa já conferiu em cada conta. */
export const BoletoDraftTargetSchema = z
  .object({
    targetId: UuidSchema,
    acknowledged: z.array(BoletoIssueCodeSchema).max(BOLETO_ISSUES.length).default([]),
    /** O saldo sem boleto que a pessoa viu e aceitou; outro valor pede nova confirmação. */
    confirmedRemainder: MoneySchema.nullable().default(null),
    /** Obrigatório com as divergências de `BOLETO_REASON_ISSUES`. */
    reason: text(300),
  })
  .meta({ id: 'BoletoDraftTarget' });
export type BoletoDraftTarget = z.input<typeof BoletoDraftTargetSchema>;
export type BoletoDraftTargetValues = z.output<typeof BoletoDraftTargetSchema>;

export const BOLETO_ROW_STATES = ['ready', 'pending', 'linked', 'excluded'] as const;
export type BoletoRowState = (typeof BOLETO_ROW_STATES)[number];
export const BOLETO_ROW_STATE_LABELS: Record<BoletoRowState, string> = {
  ready: 'Conferido',
  pending: 'Falta conferir',
  linked: 'Já vinculado',
  excluded: 'Fora desta vinculação',
};

export const BoletoDraftRowSchema = z
  .object({
    ...rowFields,
    /** Todas as páginas em que o mesmo boleto apareceu. */
    pages: z.array(z.number().int().min(1)),
    codeState: z.enum(['valid', 'invalid', 'missing']),
    digitableLine: z.string().nullable(),
    bankCode: z.string().nullable(),
    /** O que o código diz. */
    codeAmount: MoneyValueSchema.nullable(),
    codeDueOn: IsoDateSchema.nullable(),
    /** O que está impresso ao lado do código. */
    printedAmount: MoneyValueSchema.nullable(),
    printedDueOn: IsoDateSchema.nullable(),
    /** O valor e o vencimento que valem agora; nulos enquanto faltam. */
    effectiveAmount: MoneyValueSchema.nullable(),
    effectiveDueOn: IsoDateSchema.nullable(),
    /** A parte do boleto que baixa a compra: o valor sem juros e multa, mais desconto e retenção. */
    principal: MoneyValueSchema.nullable(),
    state: z.enum(BOLETO_ROW_STATES),
    issues: z.array(BoletoIssueSchema),
    /** Onde o boleto já está; nulo se ainda não foi vinculado ou se a pessoa não acessa a unidade. */
    linkedTo: z.object({ obligationId: UuidSchema, label: z.string() }).nullable(),
  })
  .meta({ id: 'BoletoDraftRow' });
export type BoletoDraftRow = z.infer<typeof BoletoDraftRowSchema>;

export const BOLETO_GROUP_STATES = ['ready', 'confirm', 'blocked'] as const;
/** `attach`: só liga às parcelas que existem. `schedule`: divide o saldo sem boleto. */
export const BOLETO_GROUP_MODES = ['attach', 'schedule'] as const;
/** Depois de vincular: continua a conferir, espera a aprovação de outra pessoa ou segue aprovada. */
export const BOLETO_APPROVAL_OUTCOMES = ['review', 'pending', 'kept'] as const;
export type BoletoApprovalOutcome = (typeof BOLETO_APPROVAL_OUTCOMES)[number];

/** A prévia de uma nota: quais boletos entram e como ficam as parcelas. Nada foi gravado. */
export const BoletoPlanGroupSchema = z
  .object({
    target: FinanceObligationSummarySchema,
    identification: BoletoIdentificationSchema,
    rowIds: z.array(UuidSchema),
    state: z.enum(BOLETO_GROUP_STATES),
    mode: z.enum(BOLETO_GROUP_MODES),
    /** O saldo da compra. Antes e depois são sempre iguais. */
    openBefore: MoneyValueSchema,
    openAfter: MoneyValueSchema,
    /** O que já tem boleto e o que os boletos novos cobrem. */
    alreadyLinked: MoneyValueSchema,
    newAmount: MoneyValueSchema,
    /** O saldo que continua sem boleto. */
    withoutBoleto: MoneyValueSchema,
    /** O que sobra numa parcela sem boleto por causa desta vinculação: volta em `confirmedRemainder` com o aceite. */
    remainder: MoneyValueSchema,
    /** Saldo a distribuir menos os boletos novos: positivo sobra, negativo passa. */
    difference: SignedMoneyValueSchema,
    parcels: z.array(BoletoPlanParcelSchema),
    approval: z.enum(BOLETO_APPROVAL_OUTCOMES),
    /** A conta estava aprovada e volta a esperar a aprovação de outra pessoa. */
    losesApproval: z.boolean(),
    issues: z.array(BoletoIssueSchema),
  })
  .meta({ id: 'BoletoPlanGroup' });
export type BoletoPlanGroup = z.infer<typeof BoletoPlanGroupSchema>;

export const BoletoCandidateSchema = z
  .object({
    target: FinanceObligationSummarySchema,
    reasons: z.array(BoletoCandidateReasonSchema),
    /** Só as contas com saldo recebem boleto; as pagas e canceladas aparecem para consulta. */
    selectable: z.boolean(),
  })
  .meta({ id: 'BoletoCandidate' });
export type BoletoCandidate = z.infer<typeof BoletoCandidateSchema>;

/** Boletos que parecem da mesma nota e ainda não têm destino provado. */
export const BoletoUnassignedSchema = z
  .object({ rowIds: z.array(UuidSchema), candidates: z.array(BoletoCandidateSchema) })
  .meta({ id: 'BoletoUnassigned' });
export type BoletoUnassigned = z.infer<typeof BoletoUnassignedSchema>;

export const BoletoDraftFileSchema = z
  .object({
    id: UuidSchema,
    fileName: z.string(),
    contentType: z.enum(BOLETO_DRAFT_FILE_TYPES),
    sizeBytes: z.number().int().min(1),
    /** Páginas do arquivo e páginas com texto reconhecido. */
    pages: z.number().int().min(0),
    pagesRead: z.number().int().min(0),
    /** O mesmo arquivo já está guardado numa conta. */
    storedIn: z.object({ obligationId: UuidSchema, label: z.string() }).nullable(),
  })
  .meta({ id: 'BoletoDraftFile' });
export type BoletoDraftFile = z.infer<typeof BoletoDraftFileSchema>;

export const BOLETO_DRAFT_STATUSES = ['open', 'done', 'discarded'] as const;

/** O que um vínculo fez numa conta. */
export const BoletoLinkOutcomeSchema = z
  .object({
    operationId: UuidSchema,
    target: FinanceObligationSummarySchema,
    boletos: z.number().int().min(1),
    /** O saldo da compra, igual antes e depois. */
    balance: MoneyValueSchema,
    withoutBoleto: MoneyValueSchema,
    approval: z.enum(BOLETO_APPROVAL_OUTCOMES),
  })
  .meta({ id: 'BoletoLinkOutcome' });
export type BoletoLinkOutcome = z.infer<typeof BoletoLinkOutcomeSchema>;

export const BoletoDraftSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    status: z.enum(BOLETO_DRAFT_STATUSES),
    version: VersionSchema,
    /** A conta de onde a vinculação foi aberta. */
    target: FinanceObligationSummarySchema.nullable(),
    files: z.array(BoletoDraftFileSchema),
    rows: z.array(BoletoDraftRowSchema),
    targets: z.array(BoletoDraftTargetSchema),
    groups: z.array(BoletoPlanGroupSchema),
    unassigned: z.array(BoletoUnassignedSchema),
    totals: z.object({
      /** Códigos conferidos pelos dígitos verificadores. */
      codes: z.number().int().min(0),
      pages: z.number().int().min(0),
      pagesRead: z.number().int().min(0),
      /** Boletos com código, valor, vencimento e conta prontos. */
      ready: z.number().int().min(0),
      /** A soma dos valores que aparecem nas linhas, e quantas ainda não têm valor. */
      identified: MoneyValueSchema,
      missingAmount: z.number().int().min(0),
      missingDue: z.number().int().min(0),
    }),
    /** O reconhecimento de imagens está desligado: a página escaneada depende do código de barras ou da digitação. */
    imageReading: z.boolean(),
    /** A assinatura desta prévia: vai de volta na confirmação. */
    planKey: z.string(),
    created: PersonStampSchema,
    updated: PersonStampSchema,
    /** O que já foi vinculado por esta conferência. */
    outcomes: z.array(BoletoLinkOutcomeSchema),
  })
  .meta({ id: 'BoletoDraft' });
export type BoletoDraft = z.infer<typeof BoletoDraftSchema>;

/** `POST /finance/boleto-drafts` (`finance.write` na unidade; `Idempotency-Key`): abre a conferência. */
export const BoletoDraftCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    /** A conta, quando a vinculação começa por ela. */
    targetId: UuidSchema.nullable().default(null),
  })
  .meta({ id: 'BoletoDraftCreateRequest' });
export type BoletoDraftCreateRequest = z.input<typeof BoletoDraftCreateRequestSchema>;

/** `PUT /finance/boleto-drafts/:id`: guarda o que a pessoa preencheu e devolve a prévia nova. */
export const BoletoDraftUpdateRequestSchema = z
  .object({
    version: VersionSchema,
    targetId: UuidSchema.nullable().default(null),
    rows: z
      .array(BoletoDraftRowInputSchema)
      .max(MAX_BOLETO_DRAFT_ROWS, `Confira até ${String(MAX_BOLETO_DRAFT_ROWS)} boletos por vez`),
    targets: z.array(BoletoDraftTargetSchema).max(MAX_BOLETO_DRAFT_ROWS).default([]),
  })
  .superRefine((v, ctx) => {
    if (new Set(v.rows.map((r) => r.id)).size !== v.rows.length)
      ctx.addIssue({ code: 'custom', path: ['rows'], message: 'O mesmo boleto aparece duas vezes' });
  })
  .meta({ id: 'BoletoDraftUpdateRequest' });
export type BoletoDraftUpdateRequest = z.input<typeof BoletoDraftUpdateRequestSchema>;

export const BoletoDraftVersionRequestSchema = z
  .object({ version: VersionSchema })
  .meta({ id: 'BoletoDraftVersionRequest' });
/** `DELETE /finance/boleto-drafts/:id/files/:fileId?version=`: tira o arquivo trocado e os boletos que vieram dele. */
export const BoletoDraftFileRemovalQuerySchema = z.object({
  version: z.coerce.number<number>({ error: 'Versão inválida' }).int().min(1),
});

/**
 * `POST /finance/boleto-drafts/:id/confirm` (`Idempotency-Key`): vincula de uma vez os boletos das contas escolhidas, ou
 * nada. `planKey` é a da prévia que a pessoa viu; se algo mudou, `finance.preview_changed`. Confirmar de novo uma
 * conferência terminada devolve o resultado que já existe.
 */
export const BoletoDraftConfirmRequestSchema = z
  .object({
    version: VersionSchema,
    planKey: z.string().min(1).max(100),
    targetIds: z.array(UuidSchema).min(1, 'Selecione a conta').max(MAX_BOLETO_DRAFT_ROWS),
  })
  .meta({ id: 'BoletoDraftConfirmRequest' });
export type BoletoDraftConfirmRequest = z.input<typeof BoletoDraftConfirmRequestSchema>;

/** `GET /finance/boleto-drafts?unitId=`: as conferências abertas da unidade, das mais novas às mais antigas. */
export const BoletoDraftListItemSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    boletos: z.number().int().min(0),
    files: z.number().int().min(0),
    /** A conta de onde a vinculação foi aberta. */
    targetId: UuidSchema.nullable(),
    targetLabel: z.string().nullable(),
    updated: PersonStampSchema,
  })
  .meta({ id: 'BoletoDraftListItem' });
export type BoletoDraftListItem = z.infer<typeof BoletoDraftListItemSchema>;
export const BoletoDraftListSchema = listOf(BoletoDraftListItemSchema).meta({ id: 'BoletoDraftList' });
export type BoletoDraftList = z.infer<typeof BoletoDraftListSchema>;
export const BoletoDraftListQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });

/** `POST /finance/boleto-targets`: a busca manual da conta. `POST` para o CNPJ e o nome não irem na URL. */
export const BoletoTargetSearchRequestSchema = z
  .object({ unitId: z.uuid({ error: 'Selecione a unidade' }), search: searchText(80) })
  .meta({ id: 'BoletoTargetSearchRequest' });
export type BoletoTargetSearchRequest = z.input<typeof BoletoTargetSearchRequestSchema>;
export const BoletoCandidateListSchema = listOf(BoletoCandidateSchema).meta({ id: 'BoletoCandidateList' });
export type BoletoCandidateList = z.infer<typeof BoletoCandidateListSchema>;

// ---------------------------------------------------------------- a conta com as parcelas e os boletos

export const BOLETO_STATUSES = ['active', 'replaced', 'undone'] as const;
export type BoletoStatus = (typeof BOLETO_STATUSES)[number];
export const BOLETO_STATUS_LABELS: Record<BoletoStatus, string> = {
  active: 'Vale',
  replaced: 'Trocado',
  undone: 'Desvinculado',
};

export const FinanceBoletoSchema = z
  .object({
    id: UuidSchema,
    titleId: UuidSchema,
    status: z.enum(BOLETO_STATUSES),
    /** Só o fim da linha digitável, para reconhecer o papel. A linha inteira fica na conta (`paymentCode`). */
    codeTail: z.string().nullable(),
    bankCode: z.string().nullable(),
    amount: MoneyValueSchema,
    dueOn: IsoDateSchema,
    principal: MoneyValueSchema,
    interest: MoneyValueSchema,
    fine: MoneyValueSchema,
    discount: MoneyValueSchema,
    withheld: MoneyValueSchema,
    differenceReason: z.string().nullable(),
    beneficiaryName: z.string().nullable(),
    beneficiaryCnpj: z.string().nullable(),
    nossoNumero: z.string().nullable(),
    documentRef: z.string().nullable(),
    parcelLabel: z.string().nullable(),
    /** O arquivo guardado na conta e a página do boleto nele. */
    attachmentId: UuidSchema.nullable(),
    page: z.number().int().min(1).nullable(),
    source: BoletoReadSourceSchema,
    identification: BoletoIdentificationSchema,
    linked: PersonStampSchema,
    ended: ReasonStampSchema.nullable(),
  })
  .meta({ id: 'FinanceBoleto' });
export type FinanceBoleto = z.infer<typeof FinanceBoletoSchema>;

export const TITLE_OPERATION_KINDS = ['link', 'schedule', 'replace', 'remove', 'undo'] as const;
export type TitleOperationKind = (typeof TITLE_OPERATION_KINDS)[number];
export const TITLE_OPERATION_KIND_LABELS: Record<TitleOperationKind, string> = {
  link: 'Boletos vinculados',
  schedule: 'Saldo parcelado',
  replace: 'Boleto trocado',
  remove: 'Boleto desvinculado',
  undo: 'Mudança desfeita',
};
export const FinanceTitleOperationSchema = z
  .object({
    id: UuidSchema,
    kind: z.enum(TITLE_OPERATION_KINDS),
    recorded: PersonStampSchema,
    reason: z.string().nullable(),
    boletos: z.number().int().min(0),
    parcelsBefore: z.number().int().min(1),
    parcelsAfter: z.number().int().min(1),
    balance: MoneyValueSchema,
    undoneAt: IsoDateTimeSchema.nullable(),
    /** A mudança mais recente da conta, sem pagamento depois dela, e a pessoa pode desfazê-la. */
    canUndo: z.boolean(),
  })
  .meta({ id: 'FinanceTitleOperation' });
export type FinanceTitleOperation = z.infer<typeof FinanceTitleOperationSchema>;

/** `GET /finance/titles/:id/obligation` (`finance.read` na unidade): por qualquer parcela, a compra inteira. */
export const FinanceObligationSchema = z
  .object({
    summary: FinanceObligationSummarySchema,
    parcels: z.array(
      z.object({
        title: FinanceTitleListItemSchema,
        state: z.enum(['paid', 'with_boleto', 'without_boleto']),
        boleto: FinanceBoletoSchema.nullable(),
      }),
    ),
    /** O saldo que já tem boleto e o que ainda não tem, sem contar duas vezes. */
    withBoleto: MoneyValueSchema,
    withoutBoleto: MoneyValueSchema,
    /** O saldo sem boleto pode ser parcelado agora por esta pessoa. */
    canSchedule: z.boolean(),
    /** Aceita boleto (tem saldo sem boleto e a pessoa lança na unidade). */
    canLink: z.boolean(),
    /** Boletos trocados e desvinculados. */
    endedBoletos: z.array(FinanceBoletoSchema),
    operations: z.array(FinanceTitleOperationSchema),
    /** Conferências abertas a partir desta conta. */
    drafts: z.array(z.object({ id: UuidSchema, updated: PersonStampSchema })),
    /** Contas que parecem a mesma compra (mesmo fornecedor e número). Só para revisar: nada se junta sozinho. */
    similar: z.array(FinanceObligationSummarySchema),
  })
  .meta({ id: 'FinanceObligation' });
export type FinanceObligation = z.infer<typeof FinanceObligationSchema>;

const titleVersions = z
  .array(z.object({ titleId: UuidSchema, version: VersionSchema }))
  .min(1)
  .max(MAX_MANUAL_TITLE_INSTALLMENTS * 2);

/**
 * `POST /finance/titles/:id/schedule` (`finance.write` na unidade; `Idempotency-Key`): refaz o saldo sem boleto nas parcelas
 * informadas. A soma é exatamente esse saldo (`finance.schedule_total`). O que tem boleto ou pagamento não muda. As
 * versões são as das parcelas que a pessoa viu.
 */
export const FinanceTitleScheduleRequestSchema = z
  .object({
    versions: titleVersions,
    parcels: z
      .array(z.object({ dueOn: IsoDateSchema.nullable(), amount: PositiveMoneySchema }))
      .min(1, 'Informe ao menos uma parcela')
      .max(MAX_MANUAL_TITLE_INSTALLMENTS, `No máximo ${String(MAX_MANUAL_TITLE_INSTALLMENTS)} parcelas`),
  })
  .meta({ id: 'FinanceTitleScheduleRequest' });
export type FinanceTitleScheduleRequest = z.input<typeof FinanceTitleScheduleRequestSchema>;

/** `POST /finance/title-operations/:id/undo` (`Idempotency-Key`): volta as parcelas e os boletos ao que eram. */
export const FinanceTitleOperationUndoRequestSchema = z
  .object({ reason: cleanText(3, 300) })
  .meta({ id: 'FinanceTitleOperationUndoRequest' });
export type FinanceTitleOperationUndoRequest = z.input<typeof FinanceTitleOperationUndoRequestSchema>;

/** `POST /finance/boletos/:id/removal` (`Idempotency-Key`): tira o boleto errado. A parcela continua, sem boleto. */
export const FinanceBoletoRemovalRequestSchema = z
  .object({ version: VersionSchema, reason: cleanText(3, 300) })
  .meta({ id: 'FinanceBoletoRemovalRequest' });
export type FinanceBoletoRemovalRequest = z.input<typeof FinanceBoletoRemovalRequestSchema>;

/**
 * `POST /finance/boletos/:id/replacement` (`Idempotency-Key`): troca o boleto vencido ou renegociado. O valor da parcela não
 * muda; o que o boleto novo cobra a mais ou a menos vai em juros, multa, desconto ou retenção. O anterior fica no histórico.
 */
export const FinanceBoletoReplacementRequestSchema = z
  .object({
    /** A versão da parcela. */
    version: VersionSchema,
    paymentCode: PaymentCodeInputSchema,
    /** Só quando o código não traz o valor. */
    amount: PositiveMoneySchema.nullable().default(null),
    dueOn: IsoDateSchema,
    /** O vencimento informado é diferente do que está no código, e a pessoa conferiu no papel. */
    dueConfirmed: z.boolean().default(false),
    interest: MoneySchema.default('0.00'),
    fine: MoneySchema.default('0.00'),
    discount: MoneySchema.default('0.00'),
    withheld: MoneySchema.default('0.00'),
    reason: cleanText(3, 300),
  })
  .meta({ id: 'FinanceBoletoReplacementRequest' });
export type FinanceBoletoReplacementRequest = z.input<typeof FinanceBoletoReplacementRequestSchema>;
