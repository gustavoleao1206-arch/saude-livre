import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import {
  CursorQuerySchema,
  IsoDateTimeSchema,
  pageOf,
  PersonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { ConsumableUnitSchema } from './consumables.js';
import { FISCAL_EXPORT_MONTH_PATTERN } from './fiscal-export.js';
import { centsToMoney, moneyToCents, MoneySchema, MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.73.0, ADR-0054 §14) Créditos de CBS e IBS das compras. Cada item de NF-e de compra e cada NFS-e recebida nasce com uma
 * SUGESTÃO, pela regra e pela vigência abaixo; o crédito só existe depois que o Financeiro confirma. O CRM não calcula
 * alíquota: o valor é sempre o destacado no documento. Ver: `fiscal.read` numa unidade do CNPJ. Confirmar, recusar, estornar
 * e tratar perda: `finance.write` numa unidade do CNPJ.
 */

export const FISCAL_CREDIT_SUGGESTIONS = ['eligible', 'review', 'ineligible'] as const;
export const FiscalCreditSuggestionSchema = z.enum(FISCAL_CREDIT_SUGGESTIONS, { error: 'Selecione a sugestão' });
export type FiscalCreditSuggestion = z.infer<typeof FiscalCreditSuggestionSchema>;
export const FISCAL_CREDIT_SUGGESTION_LABELS: Record<FiscalCreditSuggestion, string> = {
  eligible: 'Com direito a crédito',
  review: 'A conferir',
  ineligible: 'Sem direito a crédito',
};

/**
 * `suggested`, `review` e `ineligible` são o ponto de partida de cada sugestão. `reversed`: confirmado e depois estornado por
 * inteiro. O estorno por correção devolve o crédito ao ponto de partida.
 */
export const FISCAL_CREDIT_STATUSES = [
  'suggested',
  'review',
  'ineligible',
  'confirmed',
  'refused',
  'reversed',
] as const;
export const FiscalCreditStatusSchema = z.enum(FISCAL_CREDIT_STATUSES, { error: 'Selecione a situação' });
export type FiscalCreditStatus = z.infer<typeof FiscalCreditStatusSchema>;
export const FISCAL_CREDIT_STATUS_LABELS: Record<FiscalCreditStatus, string> = {
  suggested: 'Sugerido',
  review: 'A conferir',
  ineligible: 'Sem crédito',
  confirmed: 'Confirmado',
  refused: 'Recusado',
  reversed: 'Estornado',
};
/** A situação de partida de cada sugestão. */
export const FISCAL_CREDIT_INITIAL_STATUS: Record<FiscalCreditSuggestion, FiscalCreditStatus> = {
  eligible: 'suggested',
  review: 'review',
  ineligible: 'ineligible',
};

export const FISCAL_CREDIT_RULES = [
  'test_year',
  'vaccine_zero_rate',
  'vaccine_taxed',
  'zero_amount',
  'lodging_leisure',
  'health_plan',
  'simples_supplier',
  'personal_use',
  'amount_missing',
  'taxed',
] as const;
export const FiscalCreditRuleSchema = z.enum(FISCAL_CREDIT_RULES);
export type FiscalCreditRule = z.infer<typeof FiscalCreditRuleSchema>;

interface RuleInfo {
  readonly suggestion: FiscalCreditSuggestion;
  readonly label: string;
  /** Vigência da regra; sem fim quando `until` é nulo. */
  readonly from: string;
  readonly until: string | null;
  readonly legalBasis: string;
}
/**
 * As regras, na ordem em que são testadas, com a vigência e a base legal (LC 214/2025, com a redação da LC 227/2026). Mudança
 * de lei entra como regra nova, com a vigência dela; o crédito já sugerido guarda a regra com que nasceu.
 */
export const FISCAL_CREDIT_RULE_INFO: Record<FiscalCreditRule, RuleInfo> = {
  test_year: {
    suggestion: 'ineligible',
    label: '2026 é o ano de teste: a nota destaca a CBS e o IBS, mas o recolhimento é dispensado e não gera crédito.',
    from: '2026-01-01',
    until: '2026-12-31',
    legalBasis: 'LC 214/2025, arts. 47, 343, 346 e 348, § 1º',
  },
  vaccine_zero_rate: {
    suggestion: 'ineligible',
    label: 'Vacina tem alíquota zero, e compra com alíquota zero não gera crédito.',
    from: '2027-01-01',
    until: null,
    legalBasis: 'LC 214/2025, arts. 49 e 146, § 1º, III',
  },
  vaccine_taxed: {
    suggestion: 'review',
    label: 'A nota cobra CBS ou IBS de vacina, que tem alíquota zero. Confira com o fornecedor antes de confirmar.',
    from: '2027-01-01',
    until: null,
    legalBasis: 'LC 214/2025, art. 146, § 1º, III',
  },
  zero_amount: {
    suggestion: 'ineligible',
    label: 'A nota veio com a CBS e o IBS zerados (alíquota zero, isenção, imunidade, suspensão ou diferimento).',
    from: '2027-01-01',
    until: null,
    legalBasis: 'LC 214/2025, arts. 47, § 2º, I, e 49',
  },
  lodging_leisure: {
    suggestion: 'ineligible',
    label: 'Hotel e parque de diversões não geram crédito para quem contrata.',
    from: '2027-01-01',
    until: null,
    legalBasis: 'LC 214/2025, art. 283',
  },
  health_plan: {
    suggestion: 'review',
    label: 'Plano de saúde só gera crédito quando vem de acordo ou convenção coletiva, e em parte.',
    from: '2027-01-01',
    until: null,
    legalBasis: 'LC 214/2025, arts. 57, § 3º, IV, f, e 238',
  },
  simples_supplier: {
    suggestion: 'review',
    label: 'Fornecedor do Simples Nacional ou MEI: o crédito é só o valor que ele deve dentro do Simples.',
    from: '2027-01-01',
    until: null,
    legalBasis: 'LC 214/2025, art. 47, §§ 3º e 9º, II',
  },
  personal_use: {
    suggestion: 'review',
    label: 'Pode ser bem ou serviço de uso pessoal, que não gera crédito. Confira o destino.',
    from: '2027-01-01',
    until: null,
    legalBasis: 'LC 214/2025, arts. 47 e 57',
  },
  amount_missing: {
    suggestion: 'review',
    label: 'A nota não informa a CBS nem o IBS. Sem o destaque não há crédito.',
    from: '2027-01-01',
    until: null,
    legalBasis: 'LC 214/2025, arts. 47, §§ 1º e 2º, e 48, parágrafo único',
  },
  taxed: {
    suggestion: 'eligible',
    label: 'CBS e IBS destacados por fornecedor do regime regular.',
    from: '2027-01-01',
    until: null,
    legalBasis: 'LC 214/2025, arts. 47 e 48',
  },
};

/** Vacina para medicina humana na NCM. */
const VACCINE_NCM = /^300241/;
/** Bebida alcoólica, tabaco, joia e pedra preciosa, arma e munição, obra de arte e antiguidade (art. 57, I, "a" a "e"). */
const PERSONAL_NCM = /^(220[3-6]|2208|24|71(0[1-9]|1[0-8])|93|97)/;
/** Item e subitem da LC 116 no código nacional: estética, atividade física e diversão (art. 57, I, "f"). */
const PERSONAL_SERVICE = /^(06|12)/;
/** Hospedagem (09.01) e parque de diversões (12.05). */
const LODGING_LEISURE_SERVICE = /^(0901|1205)/;
/** Planos de saúde (04.22 e 04.23). */
const HEALTH_PLAN_SERVICE = /^(0422|0423)/;

/** A CBS e o IBS começam em 2026: nota de antes não entra nos créditos. */
export const FISCAL_CREDIT_SINCE = '2026-01-01';

export interface FiscalCreditFacts {
  /** `AAAA-MM-DD`: a emissão da NF-e ou a competência da NFS-e. */
  readonly referenceOn: string;
  /** Como destacados na nota; nulo quando ela não traz. */
  readonly cbs: string | null;
  readonly ibs: string | null;
  readonly ncm: string | null;
  /** Código nacional do serviço, com 6 dígitos. */
  readonly serviceCode: string | null;
  /** Emitente do Simples Nacional ou MEI. */
  readonly simples: boolean;
}

/** A regra que decide a sugestão: a primeira que vale, na ordem de `FISCAL_CREDIT_RULES`. */
export function fiscalCreditRule(facts: FiscalCreditFacts): FiscalCreditRule {
  const amounts = [facts.cbs, facts.ibs].filter((v): v is string => v !== null).map(moneyToCents);
  const taxed = amounts.some((v) => v > 0n);
  const service = facts.serviceCode ?? '';
  if (facts.referenceOn <= FISCAL_CREDIT_RULE_INFO.test_year.until!) return 'test_year';
  if (VACCINE_NCM.test(facts.ncm ?? '')) return taxed ? 'vaccine_taxed' : 'vaccine_zero_rate';
  if (amounts.length > 0 && !taxed) return 'zero_amount';
  if (LODGING_LEISURE_SERVICE.test(service)) return 'lodging_leisure';
  if (HEALTH_PLAN_SERVICE.test(service)) return 'health_plan';
  if (facts.simples) return 'simples_supplier';
  if (PERSONAL_NCM.test(facts.ncm ?? '') || PERSONAL_SERVICE.test(service)) return 'personal_use';
  return taxed ? 'taxed' : 'amount_missing';
}

const CreditAmountsSchema = z.object({ cbs: MoneyValueSchema, ibs: MoneyValueSchema });
export type FiscalCreditAmounts = z.infer<typeof CreditAmountsSchema>;

export const FiscalCreditSchema = z
  .object({
    id: UuidSchema,
    legalEntity: z.object({ id: UuidSchema, cnpj: CnpjValueSchema, name: z.string() }),
    /** A nota: NF-e de compra (um crédito por item) ou NFS-e recebida (um por nota). */
    note: z.object({
      type: z.enum(['goods', 'service']),
      id: UuidSchema,
      number: z.string(),
      itemNumber: z.number().int().min(1).nullable(),
    }),
    /** A emissão da NF-e ou a competência da NFS-e: decide a vigência da regra. */
    referenceOn: IsoDateSchema,
    issuer: z.object({ cnpj: CnpjValueSchema.nullable(), name: z.string().nullable() }),
    /** O item da nota ou, na NFS-e, o serviço. */
    description: z.string(),
    ncm: z.string().nullable(),
    serviceCode: z.string().nullable(),
    /** Como destacados na nota; nulo quando ela não informa. */
    highlighted: z.object({ cbs: MoneyValueSchema.nullable(), ibs: MoneyValueSchema.nullable() }),
    suggestion: FiscalCreditSuggestionSchema,
    rule: FiscalCreditRuleSchema,
    status: FiscalCreditStatusSchema,
    /** Confirmado menos o estornado; zero fora de `confirmed`. */
    balance: CreditAmountsSchema,
    /** A NFS-e foi cancelada ou substituída: não se confirma, e o que foi confirmado precisa ser estornado. */
    noteCancelled: z.boolean(),
    version: VersionSchema,
  })
  .meta({ id: 'FiscalCredit' });
export type FiscalCredit = z.infer<typeof FiscalCreditSchema>;

const filters = {
  /** Só os créditos do CNPJ desta unidade. */
  unitId: UuidSchema.optional(),
  from: z.iso.date({ error: 'Data inicial inválida' }).optional(),
  to: z.iso.date({ error: 'Data final inválida' }).optional(),
};
const inOrder = (q: { from?: string | undefined; to?: string | undefined }) => !q.from || !q.to || q.from <= q.to;
const ORDER_ERROR = { message: 'A data final vem depois da inicial', path: ['to'] };

/** `GET /fiscal/credits` (`fiscal.read`), da nota mais recente para a mais antiga. */
export const FiscalCreditListQuerySchema = CursorQuerySchema.extend({
  ...filters,
  /** `pending`: o que espera alguém, sugerido, a conferir ou confirmado com a nota cancelada. */
  status: z.union([z.literal('pending'), FiscalCreditStatusSchema], { error: 'Selecione a situação' }).optional(),
}).refine(inOrder, ORDER_ERROR);
export type FiscalCreditListQuery = z.input<typeof FiscalCreditListQuerySchema>;
export type FiscalCreditListQueryParsed = z.output<typeof FiscalCreditListQuerySchema>;
export const FiscalCreditPageSchema = pageOf(FiscalCreditSchema).meta({ id: 'FiscalCreditPage' });
export type FiscalCreditPage = z.infer<typeof FiscalCreditPageSchema>;

/** `GET /fiscal/credits/summary` (`fiscal.read`), com os mesmos filtros de CNPJ e período. */
export const FiscalCreditSummaryQuerySchema = z.object(filters).refine(inOrder, ORDER_ERROR);
export type FiscalCreditSummaryQuery = z.input<typeof FiscalCreditSummaryQuerySchema>;
export const FiscalCreditSummarySchema = z
  .object({
    /** O crédito confirmado, já sem os estornos. */
    confirmed: CreditAmountsSchema,
    /** O que está sugerido e espera a confirmação. */
    suggested: CreditAmountsSchema.extend({ count: z.number().int().min(0) }),
    review: z.number().int().min(0),
    /** Confirmados cuja nota foi cancelada: falta estornar. */
    cancelledToReverse: z.number().int().min(0),
    /** Perdas de insumo com crédito confirmado ainda sem decisão; não segue o período. Passando do limite, é o limite. */
    losses: z.number().int().min(0),
  })
  .meta({ id: 'FiscalCreditSummary' });
export type FiscalCreditSummary = z.infer<typeof FiscalCreditSummarySchema>;

export const FISCAL_CREDIT_ENTRY_KINDS = ['confirmation', 'refusal', 'reversal'] as const;
export const FiscalCreditEntryKindSchema = z.enum(FISCAL_CREDIT_ENTRY_KINDS);
export type FiscalCreditEntryKind = z.infer<typeof FiscalCreditEntryKindSchema>;
export const FISCAL_CREDIT_ENTRY_KIND_LABELS: Record<FiscalCreditEntryKind, string> = {
  confirmation: 'Crédito confirmado',
  refusal: 'Crédito recusado',
  reversal: 'Crédito estornado',
};
export const FISCAL_CREDIT_REVERSAL_REASONS = ['lost', 'returned', 'cancelled', 'correction'] as const;
export const FiscalCreditReversalReasonSchema = z.enum(FISCAL_CREDIT_REVERSAL_REASONS, { error: 'Selecione o motivo' });
export type FiscalCreditReversalReason = z.infer<typeof FiscalCreditReversalReasonSchema>;
export const FISCAL_CREDIT_REVERSAL_REASON_LABELS: Record<FiscalCreditReversalReason, string> = {
  lost: 'Perda, roubo ou vencimento',
  returned: 'Devolução ao fornecedor',
  cancelled: 'Nota cancelada',
  correction: 'Confirmado por engano',
};

/** `GET /fiscal/credits/:id` (`fiscal.read`): o crédito e o histórico, do mais recente. */
export const FiscalCreditDetailSchema = FiscalCreditSchema.extend({
  entries: z.array(
    z.object({
      id: UuidSchema,
      kind: FiscalCreditEntryKindSchema,
      amounts: CreditAmountsSchema,
      reason: FiscalCreditReversalReasonSchema.nullable(),
      note: z.string().nullable(),
      recorded: PersonStampSchema,
      /** (0.76.0, ADR-0057) O mês da apuração em que entra (`AAAA-MM`); nulo na recusa. */
      month: z.string().nullable(),
    }),
  ),
  /** (0.76.0) O primeiro mês ainda não fechado na apuração da empresa: antes dele não entra crédito nem estorno. */
  openMonth: z.string(),
}).meta({ id: 'FiscalCreditDetail' });
export type FiscalCreditDetail = z.infer<typeof FiscalCreditDetailSchema>;

const noteField = z.string().trim().min(3, 'Escreva pelo menos 3 letras').max(500, 'Use até 500 letras');
const amounts = { cbs: MoneySchema, ibs: MoneySchema };
const someAmount = (v: { cbs: string; ibs: string }) => moneyToCents(v.cbs) + moneyToCents(v.ibs) > 0n;
const AMOUNT_ERROR = { message: 'Informe a CBS ou o IBS', path: ['cbs'] };

/**
 * (0.76.0, ADR-0057 §2) O mês da apuração em que o crédito ou o estorno entra. Sem ele: no crédito, o mês da nota ou o primeiro
 * aberto, o que vier depois; no estorno por engano, o mês em que o crédito entrou, se ainda aberto; nos outros, o mês corrente.
 */
const monthField = {
  month: z.string().regex(FISCAL_EXPORT_MONTH_PATTERN, 'Use o mês no formato AAAA-MM').nullable().default(null),
};

/** `POST /fiscal/credits/:id/confirm`: até o valor destacado. Diferente do destacado, pede a observação. */
export const FiscalCreditConfirmRequestSchema = z
  .object({ ...amounts, ...monthField, note: noteField.nullable().default(null), version: VersionSchema })
  .refine(someAmount, AMOUNT_ERROR)
  .meta({ id: 'FiscalCreditConfirmRequest' });
export type FiscalCreditConfirmRequest = z.input<typeof FiscalCreditConfirmRequestSchema>;

/** `POST /fiscal/credits/confirm`: confirma os sugeridos da lista pelo valor destacado. Ou todos, ou nenhum. */
export const FISCAL_CREDIT_BATCH_LIMIT = 100;
export const FiscalCreditBatchRequestSchema = z
  .object({
    credits: z
      .array(z.object({ id: UuidSchema, version: VersionSchema }))
      .min(1, 'Selecione pelo menos um crédito')
      .max(FISCAL_CREDIT_BATCH_LIMIT, `Selecione até ${String(FISCAL_CREDIT_BATCH_LIMIT)} créditos`)
      .refine((list) => new Set(list.map((c) => c.id)).size === list.length, 'O mesmo crédito aparece duas vezes'),
    ...monthField,
  })
  .meta({ id: 'FiscalCreditBatchRequest' });
export type FiscalCreditBatchRequest = z.input<typeof FiscalCreditBatchRequestSchema>;
export const FiscalCreditBatchResultSchema = CreditAmountsSchema.extend({ count: z.number().int().min(1) }).meta({
  id: 'FiscalCreditBatchResult',
});
export type FiscalCreditBatchResult = z.infer<typeof FiscalCreditBatchResultSchema>;

/** `POST /fiscal/credits/:id/refuse`. */
export const FiscalCreditRefuseRequestSchema = z
  .object({ note: noteField, version: VersionSchema })
  .meta({ id: 'FiscalCreditRefuseRequest' });
export type FiscalCreditRefuseRequest = z.infer<typeof FiscalCreditRefuseRequestSchema>;

/** `POST /fiscal/credits/:id/reverse`: até o saldo. A correção estorna o saldo inteiro e o crédito volta à sugestão. */
export const FiscalCreditReverseRequestSchema = z
  .object({
    ...amounts,
    ...monthField,
    reason: FiscalCreditReversalReasonSchema,
    note: noteField,
    version: VersionSchema,
  })
  .refine(someAmount, AMOUNT_ERROR)
  .meta({ id: 'FiscalCreditReverseRequest' });
export type FiscalCreditReverseRequest = z.input<typeof FiscalCreditReverseRequestSchema>;

/** De onde veio a perda: registrada em Insumos, ou a falta de uma transferência dada como perdida. */
export const FISCAL_CREDIT_LOSS_SOURCES = ['stock', 'transfer'] as const;
export const FiscalCreditLossSourceSchema = z.enum(FISCAL_CREDIT_LOSS_SOURCES);
export type FiscalCreditLossSource = z.infer<typeof FiscalCreditLossSourceSchema>;

export const FiscalCreditLossSchema = z
  .object({
    source: FiscalCreditLossSourceSchema,
    id: UuidSchema,
    occurredAt: IsoDateTimeSchema,
    unitName: z.string(),
    consumable: z.object({ id: UuidSchema, name: z.string(), unit: ConsumableUnitSchema }),
    quantity: z.number().int().min(1),
    reason: z.string().nullable(),
    /**
     * O estorno proposto: o crédito por unidade das compras mais recentes antes da perda, vezes a quantidade, até o saldo de
     * cada crédito.
     */
    proposal: CreditAmountsSchema.extend({
      credits: z
        .array(
          CreditAmountsSchema.extend({
            creditId: UuidSchema,
            noteNumber: z.string(),
            issuerName: z.string().nullable(),
            quantity: z.number().int().min(1),
          }),
        )
        .min(1),
    }),
  })
  .meta({ id: 'FiscalCreditLoss' });
export type FiscalCreditLoss = z.infer<typeof FiscalCreditLossSchema>;

export interface CreditForReversal {
  readonly creditId: string;
  readonly noteNumber: string;
  readonly issuerName: string | null;
  /** As unidades de controle que a linha da nota trouxe. */
  readonly units: number;
  readonly confirmed: FiscalCreditAmounts;
  readonly balance: FiscalCreditAmounts;
}
/** As unidades da linha que ainda têm crédito: as já estornadas saem na proporção do saldo. */
function unitsLeft(credit: CreditForReversal): number {
  const sum = (v: FiscalCreditAmounts): bigint => moneyToCents(v.cbs) + moneyToCents(v.ibs);
  const [confirmed, balance] = [sum(credit.confirmed), sum(credit.balance)];
  if (balance <= 0n || confirmed <= 0n) return 0;
  return Math.max(1, Number((BigInt(credit.units) * balance * 2n + confirmed) / (confirmed * 2n)));
}
/**
 * O estorno da perda (LC 214/2025, art. 47, § 6º): o CRM não separa insumo por nota, então a perda sai das compras mais
 * recentes que ainda têm crédito. Cada crédito responde pela parte dele (confirmado × unidades ÷ unidades da linha); perdidas
 * todas as que restam, vai o saldo inteiro. Nulo quando não há nada a estornar.
 */
export function creditReversalProposal(
  quantity: number,
  /** Da compra mais recente para a mais antiga. */
  credits: readonly CreditForReversal[],
): FiscalCreditLoss['proposal'] | null {
  let left = quantity;
  const total = { cbs: 0n, ibs: 0n };
  const parts: FiscalCreditLoss['proposal']['credits'] = [];
  for (const credit of credits) {
    const available = unitsLeft(credit);
    const take = Math.min(left, available);
    if (take <= 0) continue;
    const share = (field: 'cbs' | 'ibs'): bigint => {
      const balance = moneyToCents(credit.balance[field]);
      if (take === available) return balance;
      const units = BigInt(credit.units);
      const part = (moneyToCents(credit.confirmed[field]) * BigInt(take) * 2n + units) / (units * 2n);
      return part < balance ? part : balance;
    };
    const [cbs, ibs] = [share('cbs'), share('ibs')];
    left -= take;
    if (cbs + ibs === 0n) continue;
    total.cbs += cbs;
    total.ibs += ibs;
    parts.push({
      creditId: credit.creditId,
      noteNumber: credit.noteNumber,
      issuerName: credit.issuerName,
      quantity: take,
      cbs: centsToMoney(cbs),
      ibs: centsToMoney(ibs),
    });
  }
  return parts.length > 0 ? { cbs: centsToMoney(total.cbs), ibs: centsToMoney(total.ibs), credits: parts } : null;
}

/** Perdas em cada leitura; acima disso, `truncated`. */
export const FISCAL_CREDIT_LOSS_LIMIT = 100;
/** `GET /fiscal/credits/losses` (`fiscal.read`): perdas de insumo com crédito confirmado que ainda esperam a decisão. */
export const FiscalCreditLossQuerySchema = z.object({ unitId: UuidSchema.optional() });
export type FiscalCreditLossQuery = z.infer<typeof FiscalCreditLossQuerySchema>;
export const FiscalCreditLossListSchema = z
  .object({ items: z.array(FiscalCreditLossSchema), truncated: z.boolean() })
  .meta({ id: 'FiscalCreditLossList' });
export type FiscalCreditLossList = z.infer<typeof FiscalCreditLossListSchema>;

/**
 * `POST /fiscal/credits/losses/:source/:id/review`: estorna o valor proposto (o que a pessoa viu) ou registra por que não há
 * estorno. Uma decisão por perda.
 */
export const FiscalCreditLossReviewRequestSchema = z
  .discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('reversed'), expected: CreditAmountsSchema }),
    z.object({ outcome: z.literal('kept'), note: noteField }),
  ])
  .meta({ id: 'FiscalCreditLossReviewRequest' });
export type FiscalCreditLossReviewRequest = z.infer<typeof FiscalCreditLossReviewRequestSchema>;
