import { z } from 'zod';
import {
  booleanQuery,
  cleanMultilineText,
  cleanText,
  CursorQuerySchema,
  IsoDateTimeSchema,
  nullableFormField,
  pageOf,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { FinanceTitleStatusSchema, SignedMoneyValueSchema } from './finance.js';
import { MoneySchema, MoneyValueSchema, moneyToCents, UnitPriceValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';
import { StockLotRefSchema } from './stock.js';

// ADR-0030 (M10c): operações entre CNPJs da mesma rede. A chave da rede (desligada por padrão), o razão do acerto
// (o repasse da dose aplicada em outro CNPJ e o custo da transferência entre CNPJs), o extrato e o fechamento mensal,
// que gera um título a pagar no CNPJ devedor e um a receber no credor (M06). Nenhuma resposta traz pessoa.

/** Taxa máxima por dose, em reais (a taxa começa em zero, decisão M10-5). */
export const INTERCOMPANY_MAX_FEE_PER_DOSE = '1000.00';

export const INTERCOMPANY_ENTRY_KINDS = ['dose', 'transfer'] as const;
export const IntercompanyEntryKindSchema = z.enum(INTERCOMPANY_ENTRY_KINDS, { error: 'Selecione o tipo' });
export type IntercompanyEntryKind = z.infer<typeof IntercompanyEntryKindSchema>;
export const INTERCOMPANY_ENTRY_KIND_LABELS: Record<IntercompanyEntryKind, string> = {
  dose: 'Dose aplicada em outro CNPJ',
  transfer: 'Transferência de estoque',
};

export const INTERCOMPANY_CLOSING_STATUSES = ['closed', 'reversed'] as const;
export const IntercompanyClosingStatusSchema = z.enum(INTERCOMPANY_CLOSING_STATUSES, {
  error: 'Selecione a situação',
});
export type IntercompanyClosingStatus = z.infer<typeof IntercompanyClosingStatusSchema>;
export const INTERCOMPANY_CLOSING_STATUS_LABELS: Record<IntercompanyClosingStatus, string> = {
  closed: 'Fechado',
  reversed: 'Estornado',
};

/** Mês de competência ("AAAA-MM"). */
export const COMPETENCE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const CompetenceSchema = z
  .string({ error: 'Informe o mês' })
  .regex(COMPETENCE_PATTERN, 'Use o mês no formato AAAA-MM')
  .meta({ description: 'Mês de competência (AAAA-MM)', example: '2026-11' });

/**
 * Valor de uma linha do acerto: `round(doses × custo, 2) + doses × taxa` (a mesma conta do CHECK do banco). O custo
 * tem 4 casas e a taxa 2; as doses são negativas no estorno. Devolve centavos.
 */
export function intercompanyAmountCents(doses: number, unitCost: string, feePerDose: string): bigint {
  const [whole = '0', frac = ''] = unitCost.replace('-', '').split('.');
  const ticks = BigInt(whole) * 10_000n + BigInt((frac + '0000').slice(0, 4));
  const n = BigInt(Math.abs(doses));
  // Arredonda metade para longe do zero, como o round() do PostgreSQL em numeric.
  const costCents = (ticks * n + 50n) / 100n;
  const total = costCents + n * moneyToCents(feePerDose);
  return doses < 0 ? -total : total;
}

// ---------------------------------------------------------------- configuração da rede

/**
 * `GET /finance/intercompany/settings` (`finance.read` ou `admin.settings.manage`, de rede). Sem configuração gravada,
 * a chave está desligada, a taxa é zero e a versão é 0.
 */
export const IntercompanySettingsSchema = z
  .object({
    /** Doses e transferências entre CNPJs diferentes da rede (desligada até a palavra do contador). */
    crossEntityEnabled: z.boolean(),
    /** Taxa fixa por dose aplicada em outro CNPJ, somada ao custo do lote (M10-5). */
    feePerDose: MoneyValueSchema,
    version: z.number().int().min(0),
    updated: PersonStampSchema.nullable(),
  })
  .meta({ id: 'IntercompanySettings' });
export type IntercompanySettings = z.infer<typeof IntercompanySettingsSchema>;

/**
 * `PATCH /finance/intercompany/settings`: a chave pede `admin.settings.manage` e a taxa `finance.settings.manage`, as
 * duas de rede. A taxa vale para as doses aplicadas depois da mudança (o que já foi lançado não muda).
 */
export const IntercompanySettingsUpdateSchema = z
  .object({
    version: z.number({ error: 'Versão inválida' }).int().min(0),
    crossEntityEnabled: z.boolean({ error: 'Informe se a chave fica ligada' }).optional(),
    feePerDose: MoneySchema.refine(
      (v) => moneyToCents(v) <= moneyToCents(INTERCOMPANY_MAX_FEE_PER_DOSE),
      'A taxa por dose vai até R$ 1.000,00',
    ).optional(),
  })
  .refine((v) => v.crossEntityEnabled !== undefined || v.feePerDose !== undefined, 'Informe a chave ou a taxa')
  .meta({ id: 'IntercompanySettingsUpdate' });
export type IntercompanySettingsUpdate = z.input<typeof IntercompanySettingsUpdateSchema>;

// ---------------------------------------------------------------- extrato

/** Um CNPJ da rede (dado de empresa, sem pessoa). */
export const IntercompanyEntitySchema = z
  .object({ legalEntityId: UuidSchema, name: z.string(), cnpj: z.string() })
  .meta({ id: 'IntercompanyEntity' });
export type IntercompanyEntity = z.infer<typeof IntercompanyEntitySchema>;

const UnitRefSchema = z.object({ id: UuidSchema, name: z.string() });

/** O CNPJ e a unidade de um lado da linha: na dose, a que aplicou ou a que vendeu; na transferência, origem e destino. */
export const IntercompanyPartySchema = IntercompanyEntitySchema.extend({ unit: UnitRefSchema }).meta({
  id: 'IntercompanyParty',
});
export type IntercompanyParty = z.infer<typeof IntercompanyPartySchema>;

export const IntercompanyEntrySchema = z
  .object({
    id: UuidSchema,
    kind: IntercompanyEntryKindSchema,
    /** Linha de estorno (o estorno da aplicação): doses e valor negativos. */
    reversal: z.boolean(),
    reversesEntryId: UuidSchema.nullable(),
    competence: CompetenceSchema,
    occurredAt: IsoDateTimeSchema,
    /** Quem recebe: na dose, o CNPJ que aplicou; na transferência, a origem. */
    creditor: IntercompanyPartySchema,
    /** Quem paga: na dose, o CNPJ da venda; na transferência, o destino. */
    debtor: IntercompanyPartySchema,
    lot: StockLotRefSchema,
    vaccineName: z.string(),
    doses: z.number().int(),
    /** Custo do lote por dose, congelado no lançamento (média ponderada pelos recebimentos; sem custo, zero). */
    unitCost: UnitPriceValueSchema,
    /** Taxa da rede na hora da aplicação (zero na transferência). */
    feePerDose: MoneyValueSchema,
    amount: SignedMoneyValueSchema,
    /** Número da transferência (só na transferência). */
    transferNumber: z.number().int().min(1).nullable(),
    /** O fechamento valendo em que a linha entrou (nulo: em aberto). */
    closing: z.object({ id: UuidSchema, number: z.number().int().min(1) }).nullable(),
  })
  .meta({ id: 'IntercompanyEntry' });
export type IntercompanyEntry = z.infer<typeof IntercompanyEntrySchema>;

export const IntercompanyEntryPageSchema = pageOf(IntercompanyEntrySchema).meta({ id: 'IntercompanyEntryPage' });
export type IntercompanyEntryPage = z.infer<typeof IntercompanyEntryPageSchema>;

/** `GET /finance/intercompany/entries` (`finance.read`, de rede): o extrato, da linha mais recente à mais antiga. */
export const IntercompanyEntryListQuerySchema = CursorQuerySchema.extend({
  competence: CompetenceSchema.optional(),
  /** O CNPJ de qualquer um dos lados. */
  legalEntityId: UuidSchema.optional(),
  /** (0.86.0) Com `legalEntityId`: só as linhas entre os dois. */
  otherLegalEntityId: UuidSchema.optional(),
  kind: IntercompanyEntryKindSchema.optional(),
  /** `true`: só as que ainda não entraram num fechamento valendo. */
  open: booleanQuery().optional(),
  closingId: UuidSchema.optional(),
});
export type IntercompanyEntryListQuery = z.input<typeof IntercompanyEntryListQuerySchema>;
export type IntercompanyEntryListQueryParsed = z.output<typeof IntercompanyEntryListQuerySchema>;

// ---------------------------------------------------------------- prévia e fechamento

/** O saldo de um par de CNPJs: o credor recebe o líquido do devedor. */
export const IntercompanyPairSchema = z
  .object({
    creditor: IntercompanyEntitySchema,
    debtor: IntercompanyEntitySchema,
    /** O que o devedor deve ao credor, somado. */
    creditAmount: SignedMoneyValueSchema,
    /** O que o credor deve ao devedor, somado (abate do outro lado). */
    debitAmount: SignedMoneyValueSchema,
    /** O líquido, nunca negativo (zero: não gera título). */
    netAmount: MoneyValueSchema,
    entries: z.number().int().min(1),
  })
  .meta({ id: 'IntercompanyPair' });
export type IntercompanyPair = z.infer<typeof IntercompanyPairSchema>;

/** `GET /finance/intercompany/balances?competence` (`finance.read`, de rede): a prévia do fechamento do mês. */
export const IntercompanyBalanceQuerySchema = z.object({ competence: CompetenceSchema });
export type IntercompanyBalanceQuery = z.input<typeof IntercompanyBalanceQuerySchema>;

export const IntercompanyBalanceSchema = z
  .object({
    competence: CompetenceSchema,
    /** O mês já terminou em todos os fusos das unidades da rede. */
    monthEnded: z.boolean(),
    /** O fechamento valendo do mês, se houver. */
    closing: z.object({ id: UuidSchema, number: z.number().int().min(1) }).nullable(),
    /** Linhas em aberto até o mês (inclusive as de meses anteriores sem fechamento). */
    entries: z.number().int().min(0),
    pairs: z.array(IntercompanyPairSchema),
    /** Dá para fechar agora: mês encerrado, sem fechamento valendo e com linhas em aberto. */
    closable: z.boolean(),
  })
  .meta({ id: 'IntercompanyBalance' });
export type IntercompanyBalance = z.infer<typeof IntercompanyBalanceSchema>;

/** (0.86.0, ADR-0064) A conta de um dos lados do acerto e o que falta nela. */
export const IntercompanyTitleSideSchema = z.object({
  titleId: UuidSchema,
  status: FinanceTitleStatusSchema,
  openAmount: MoneyValueSchema,
  /** A pagar: ainda precisa da conferência ou da aprovação de outra pessoa antes da baixa. */
  blocked: z.boolean(),
});
export type IntercompanyTitleSide = z.infer<typeof IntercompanyTitleSideSchema>;

export const IntercompanyClosingPairSchema = IntercompanyPairSchema.extend({
  /** As unidades em que os títulos entraram (a mais antiga de cada CNPJ; pergunta Q2 do ADR-0030). */
  creditorUnit: UnitRefSchema,
  debtorUnit: UnitRefSchema,
  /** Os títulos do M06 (nulos com o líquido zero). */
  receivableTitleId: UuidSchema.nullable(),
  payableTitleId: UuidSchema.nullable(),
  /** (0.86.0) Como está cada lado; nulos com o líquido zero. */
  receivable: IntercompanyTitleSideSchema.nullable(),
  payable: IntercompanyTitleSideSchema.nullable(),
}).meta({ id: 'IntercompanyClosingPair' });
export type IntercompanyClosingPair = z.infer<typeof IntercompanyClosingPairSchema>;

export const IntercompanyClosingSchema = z
  .object({
    id: UuidSchema,
    number: z.number().int().min(1),
    competence: CompetenceSchema,
    status: IntercompanyClosingStatusSchema,
    dueOn: IsoDateSchema,
    note: z.string().nullable(),
    entries: z.number().int().min(0),
    pairs: z.array(IntercompanyClosingPairSchema),
    closed: PersonStampSchema,
    reversed: ReasonStampSchema.nullable(),
    version: VersionSchema,
    /** O que o usuário atual pode fazer agora (a API confere de novo). */
    can: z.object({ reverse: z.boolean() }),
  })
  .meta({ id: 'IntercompanyClosing' });
export type IntercompanyClosing = z.infer<typeof IntercompanyClosingSchema>;

export const IntercompanyClosingPageSchema = pageOf(IntercompanyClosingSchema).meta({
  id: 'IntercompanyClosingPage',
});
export type IntercompanyClosingPage = z.infer<typeof IntercompanyClosingPageSchema>;

/** `GET /finance/intercompany/closings` (`finance.read`, de rede): do fechamento mais recente ao mais antigo. */
export const IntercompanyClosingListQuerySchema = CursorQuerySchema.extend({
  status: IntercompanyClosingStatusSchema.optional(),
});
export type IntercompanyClosingListQuery = z.input<typeof IntercompanyClosingListQuerySchema>;
export type IntercompanyClosingListQueryParsed = z.output<typeof IntercompanyClosingListQuerySchema>;

/**
 * `POST /finance/intercompany/closings` (`finance.intercompany.close`, de rede, `Idempotency-Key`): fecha o mês já
 * encerrado com as linhas em aberto até ele. O vencimento é o dos dois títulos de cada par (hoje ou depois).
 */
export const IntercompanyClosingCreateSchema = z
  .object({
    competence: CompetenceSchema,
    dueOn: IsoDateSchema,
    note: nullableFormField(cleanMultilineText(1, 500)).optional(),
  })
  .meta({ id: 'IntercompanyClosingCreate' });
export type IntercompanyClosingCreate = z.input<typeof IntercompanyClosingCreateSchema>;

/**
 * `POST /finance/intercompany/closings/:id/reverse` (`finance.approve`, de rede, outra pessoa, `Idempotency-Key`): só
 * sem baixa nos títulos. Cancela os títulos, e as linhas voltam para o próximo fechamento.
 */
export const IntercompanyClosingReverseSchema = z
  .object({ version: VersionSchema, reason: cleanMultilineText(3, 500) })
  .meta({ id: 'IntercompanyClosingReverse' });
export type IntercompanyClosingReverse = z.input<typeof IntercompanyClosingReverseSchema>;

/** O mês de competência ("AAAA-MM") de uma data local ("AAAA-MM-DD"). */
export const competenceOf = (localDate: string): string => localDate.slice(0, 7);

/** O primeiro dia do mês seguinte à competência ("AAAA-MM-DD"). */
export function firstDayAfter(competence: string): string {
  const [y, m] = competence.split('-').map(Number) as [number, number];
  return m === 12 ? `${String(y + 1)}-01-01` : `${String(y)}-${String(m + 1).padStart(2, '0')}-01`;
}

// ---------------------------------------------------------------- quem deve a quem (0.86.0, ADR-0064)

const positionSource = z.object({
  entries: z.number().int().min(0),
  doses: z.number().int(),
  amount: SignedMoneyValueSchema,
});

/**
 * O que um CNPJ deve ao outro hoje. Os valores com sinal são do ponto de vista do devedor: positivo aumenta o que ele deve, negativo
 * abate. `toClose` + a soma de `open` dos fechamentos = `total`.
 */
export const IntercompanyPositionPairSchema = z
  .object({
    debtor: IntercompanyEntitySchema,
    creditor: IntercompanyEntitySchema,
    /** Nunca negativo. Zero: os dois lados se compensam. */
    total: MoneyValueSchema,
    /** As linhas que ainda não entraram num fechamento, por motivo. */
    toClose: z.object({
      amount: SignedMoneyValueSchema,
      dose: positionSource,
      transfer: positionSource,
      since: CompetenceSchema.nullable(),
    }),
    /** Os fechamentos com saldo. */
    closings: z.array(
      z.object({
        id: UuidSchema,
        number: z.number().int().min(1),
        competence: CompetenceSchema,
        dueOn: IsoDateSchema,
        /** O líquido do fechamento e o que falta pagar dele. */
        netAmount: SignedMoneyValueSchema,
        open: SignedMoneyValueSchema,
        /** Só um dos lados foi baixado: quanto falta registrar, e em qual conta. */
        unmatched: z.object({ side: z.enum(['receivable', 'payable']), amount: MoneyValueSchema }).nullable(),
        debtorUnit: UnitRefSchema,
        creditorUnit: UnitRefSchema,
      }),
    ),
  })
  .meta({ id: 'IntercompanyPositionPair' });
export type IntercompanyPositionPair = z.infer<typeof IntercompanyPositionPairSchema>;

/** `GET /finance/intercompany/position` (`finance.read`, de rede). */
export const IntercompanyPositionSchema = z
  .object({ asOf: IsoDateTimeSchema, pairs: z.array(IntercompanyPositionPairSchema) })
  .meta({ id: 'IntercompanyPosition' });
export type IntercompanyPosition = z.infer<typeof IntercompanyPositionSchema>;

/**
 * `POST /finance/intercompany/closings/:id/settlements` (`finance.write`, de rede, `Idempotency-Key`): paga o acerto na conta do
 * devedor e o recebe na conta do credor, numa operação só. As duas baixas ficam ligadas, e o estorno de uma desfaz a outra. O CRM só
 * registra: quem faz o pagamento é o banco.
 */
export const IntercompanySettlementRequestSchema = z
  .object({
    creditorLegalEntityId: z.uuid({ error: 'Selecione o CNPJ que recebe' }),
    debtorLegalEntityId: z.uuid({ error: 'Selecione o CNPJ que paga' }),
    amount: MoneySchema.refine((v) => moneyToCents(v) > 0n, 'O valor precisa ser maior que zero'),
    settledOn: IsoDateSchema,
    debtorAccountId: z.uuid({ error: 'Selecione a conta de quem paga' }),
    creditorAccountId: z.uuid({ error: 'Selecione a conta de quem recebe' }),
    reference: nullableFormField(cleanText(1, 120)).default(null),
  })
  .meta({ id: 'IntercompanySettlementRequest' });
export type IntercompanySettlementRequest = z.input<typeof IntercompanySettlementRequestSchema>;
export type IntercompanySettlementInput = z.output<typeof IntercompanySettlementRequestSchema>;
