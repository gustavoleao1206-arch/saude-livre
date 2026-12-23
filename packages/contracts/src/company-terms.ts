import { z } from 'zod';
import { addDays, daysFrom } from './appointments.js';
import { CnpjValueSchema } from './br.js';
import {
  cleanMultilineText,
  cleanText,
  hasNoDuplicates,
  nullableFormField,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { PercentSchema, PercentValueSchema } from './finance.js';
import { MoneySchema, MoneyValueSchema } from './money.js';
import { IsoDateSchema } from './patients.js';

/*
 * (0.89.0, ADR-0067) As condições do contrato de empresa além dos termos de cobrança do M05, as tabelas de preço por
 * vigência, os aditivos e os prazos. Sem linha de condições, o contrato antigo continua valendo como sempre: pago pela
 * empresa, na unidade responsável e com a lista de preços do cadastro.
 */

// ---------------------------------------------------------------- condições

export const CONTRACT_KINDS = ['corporate', 'agreement', 'other'] as const;
export const ContractKindSchema = z.enum(CONTRACT_KINDS, { error: 'Selecione o tipo do contrato' });
export type ContractKind = z.infer<typeof ContractKindSchema>;
export const CONTRACT_KIND_LABELS: Record<ContractKind, string> = {
  corporate: 'Empresarial',
  agreement: 'Convênio',
  other: 'Outro',
};

/** Quem paga: a empresa (venda faturada) ou o beneficiário (venda à pessoa, no caixa, com o preço do convênio). */
export const CONTRACT_PAYERS = ['company', 'beneficiary'] as const;
export const ContractPayerSchema = z.enum(CONTRACT_PAYERS, { error: 'Selecione quem paga' });
export type ContractPayer = z.infer<typeof ContractPayerSchema>;
export const CONTRACT_PAYER_LABELS: Record<ContractPayer, string> = {
  company: 'A empresa, pela fatura',
  beneficiary: 'O beneficiário, no caixa',
};

export const CONTRACT_PAYMENT_METHODS = ['boleto', 'bank_transfer', 'pix', 'card', 'cash', 'other'] as const;
export const ContractPaymentMethodSchema = z.enum(CONTRACT_PAYMENT_METHODS, {
  error: 'Selecione a forma de pagamento',
});
export type ContractPaymentMethod = z.infer<typeof ContractPaymentMethodSchema>;
export const CONTRACT_PAYMENT_METHOD_LABELS: Record<ContractPaymentMethod, string> = {
  boleto: 'Boleto',
  bank_transfer: 'Transferência',
  pix: 'PIX',
  card: 'Cartão',
  cash: 'Dinheiro',
  other: 'Outra',
};

/** O fato que começa a contar o prazo de pagamento. */
export const CONTRACT_TERM_EVENTS = ['invoice_issue', 'invoice_receipt', 'service', 'month_end', 'other'] as const;
export const ContractTermEventSchema = z.enum(CONTRACT_TERM_EVENTS, { error: 'Selecione quando o prazo começa' });
export type ContractTermEvent = z.infer<typeof ContractTermEventSchema>;
export const CONTRACT_TERM_EVENT_LABELS: Record<ContractTermEvent, string> = {
  invoice_issue: 'Emissão da nota ou fatura',
  invoice_receipt: 'Recebimento da nota ou fatura',
  service: 'Aplicação ou atendimento',
  month_end: 'Fechamento do mês',
  other: 'Outro',
};

/** O sistema nunca renova sozinho: `automatic` é o que o texto do contrato diz, e gera o aviso. */
export const CONTRACT_RENEWALS = ['none', 'automatic', 'amendment'] as const;
export const ContractRenewalSchema = z.enum(CONTRACT_RENEWALS, { error: 'Selecione a renovação' });
export type ContractRenewal = z.infer<typeof ContractRenewalSchema>;
export const CONTRACT_RENEWAL_LABELS: Record<ContractRenewal, string> = {
  none: 'Sem renovação prevista',
  automatic: 'Automática, pelo texto do contrato',
  amendment: 'Só por aditivo',
};

export const CONTRACT_PARTY_ROLES = ['client', 'provider', 'payer', 'intermediary', 'unknown'] as const;
export const ContractPartyRoleSchema = z.enum(CONTRACT_PARTY_ROLES);
export type ContractPartyRole = z.infer<typeof ContractPartyRoleSchema>;
export const CONTRACT_PARTY_ROLE_LABELS: Record<ContractPartyRole, string> = {
  client: 'Cliente',
  provider: 'Prestadora',
  payer: 'Pagadora',
  intermediary: 'Interveniente',
  unknown: 'Papel não identificado',
};

export const ContractPartySchema = z
  .object({ role: ContractPartyRoleSchema, name: z.string(), cnpj: CnpjValueSchema.nullable() })
  .meta({ id: 'ContractParty' });
export type ContractParty = z.infer<typeof ContractPartySchema>;

export const MAX_CONTRACT_NOTICE_DAYS = 365;
export const MAX_CONTRACT_PRICE_ITEMS = 400;
/** Sem prazo de aviso no contrato, o vencimento e o reajuste avisam com esta antecedência. */
export const CONTRACT_DEFAULT_ALERT_DAYS = 30;

const optionalText = (min: number, max: number) => nullableFormField(cleanText(min, max));
const optionalLongText = (max: number) => nullableFormField(cleanMultilineText(1, max));
const noticeDays = z
  .number({ error: 'Informe os dias' })
  .int('Use um número inteiro de dias')
  .min(0, `De 0 a ${String(MAX_CONTRACT_NOTICE_DAYS)} dias`)
  .max(MAX_CONTRACT_NOTICE_DAYS, `De 0 a ${String(MAX_CONTRACT_NOTICE_DAYS)} dias`);

const termsInput = {
  /** O número escrito no contrato. O número do sistema continua sendo `number`. */
  externalNumber: optionalText(1, 60),
  kind: ContractKindSchema,
  object: optionalLongText(2000),
  signedOn: IsoDateSchema.nullable(),
  /** Prazo indeterminado escrito no contrato. Sem fim e sem isto, falta informar o fim. */
  indefinite: z.boolean(),
  representativeName: optionalText(2, 120),
  representativeRole: optionalText(2, 80),
  payer: ContractPayerSchema,
  /** A unidade que recebe, quando o contrato centraliza o recebimento. */
  receivingUnitId: z.uuid({ error: 'Selecione a unidade que recebe' }).nullable(),
  paymentMethod: ContractPaymentMethodSchema.nullable(),
  paymentTermEvent: ContractTermEventSchema.nullable(),
  discountNotes: optionalLongText(500),
  adjustmentIndex: optionalText(2, 80),
  adjustmentMonths: z.number({ error: 'Informe os meses' }).int().min(1).max(60).nullable(),
  nextAdjustmentOn: IsoDateSchema.nullable(),
  renewal: ContractRenewalSchema.nullable(),
  /** Antecedência, em dias corridos antes do fim, para renovar ou assinar o aditivo. */
  renewalNoticeDays: noticeDays.nullable(),
  /** A renovação depende de uma tabela de preços nova. */
  renewalNeedsPriceTable: z.boolean(),
  terminationNoticeDays: noticeDays.nullable(),
  terminationNotes: optionalLongText(1000),
  beneficiaries: optionalLongText(1000),
  /** O que o beneficiário precisa apresentar ou cumprir. */
  eligibility: optionalLongText(1000),
  /** Quem recebe os avisos do contrato na central. Sem ninguém, vale para quem gere as empresas. */
  responsibleUserId: z.uuid({ error: 'Selecione a pessoa' }).nullable(),
};

/** Condições na criação e na edição do rascunho. Ausente = mantém (na criação, o padrão). */
export const ContractTermsInputSchema = z.object(termsInput).partial().meta({ id: 'ContractTermsInput' });
export type ContractTermsInput = z.input<typeof ContractTermsInputSchema>;

export const ContractTermsSchema = z
  .object({
    externalNumber: z.string().nullable(),
    kind: ContractKindSchema,
    object: z.string().nullable(),
    signedOn: IsoDateSchema.nullable(),
    indefinite: z.boolean(),
    representativeName: z.string().nullable(),
    representativeRole: z.string().nullable(),
    parties: z.array(ContractPartySchema),
    payer: ContractPayerSchema,
    receivingUnitId: UuidSchema.nullable(),
    receivingUnitName: z.string().nullable(),
    paymentMethod: ContractPaymentMethodSchema.nullable(),
    paymentTermEvent: ContractTermEventSchema.nullable(),
    discountNotes: z.string().nullable(),
    adjustmentIndex: z.string().nullable(),
    adjustmentMonths: z.number().int().nullable(),
    nextAdjustmentOn: IsoDateSchema.nullable(),
    renewal: ContractRenewalSchema.nullable(),
    renewalNoticeDays: z.number().int().nullable(),
    renewalNeedsPriceTable: z.boolean(),
    terminationNoticeDays: z.number().int().nullable(),
    terminationNotes: z.string().nullable(),
    beneficiaries: z.string().nullable(),
    eligibility: z.string().nullable(),
    responsible: z.object({ userId: UuidSchema, name: z.string() }).nullable(),
  })
  .meta({ id: 'ContractTerms' });
export type ContractTerms = z.infer<typeof ContractTermsSchema>;

/** As condições de um contrato sem registro próprio (os anteriores à 0.89.0). */
export const DEFAULT_CONTRACT_TERMS: ContractTerms = {
  externalNumber: null,
  kind: 'corporate',
  object: null,
  signedOn: null,
  indefinite: false,
  representativeName: null,
  representativeRole: null,
  parties: [],
  payer: 'company',
  receivingUnitId: null,
  receivingUnitName: null,
  paymentMethod: null,
  paymentTermEvent: null,
  discountNotes: null,
  adjustmentIndex: null,
  adjustmentMonths: null,
  nextAdjustmentOn: null,
  renewal: null,
  renewalNoticeDays: null,
  renewalNeedsPriceTable: false,
  terminationNoticeDays: null,
  terminationNotes: null,
  beneficiaries: null,
  eligibility: null,
  responsible: null,
};

// ---------------------------------------------------------------- tabelas de preço

/** Vacina avulsa (preço por dose), serviço (preço por serviço) e pacote (preço do pacote inteiro). */
export const CONTRACT_PRICE_KINDS = ['vaccine', 'service', 'package'] as const;
export const ContractPriceKindSchema = z.enum(CONTRACT_PRICE_KINDS, { error: 'Selecione o tipo do item' });
export type ContractPriceKind = z.infer<typeof ContractPriceKindSchema>;
export const CONTRACT_PRICE_KIND_LABELS: Record<ContractPriceKind, string> = {
  vaccine: 'Dose avulsa',
  service: 'Serviço',
  package: 'Pacote',
};

export const ContractPriceItemSchema = z
  .object({
    itemKind: ContractPriceKindSchema,
    itemId: UuidSchema,
    itemName: z.string(),
    /** Nulo: vale em todas as unidades do contrato. */
    unitId: UuidSchema.nullable(),
    unitName: z.string().nullable(),
    /** Doses do pacote; 1 na dose avulsa e no serviço. */
    quantity: z.number().int().min(1),
    /** O preço que se cobra: por dose ou serviço; no pacote, o total. */
    price: MoneyValueSchema,
    /** O preço cheio, quando o contrato mostra o desconto. Só informação: o que se cobra é `price`. */
    listPrice: MoneyValueSchema.nullable(),
    discountPercent: PercentValueSchema.nullable(),
    paymentMethod: z.string().nullable(),
    /** Como o item está escrito no contrato. */
    description: z.string().nullable(),
  })
  .meta({ id: 'ContractPriceItem' });
export type ContractPriceItem = z.infer<typeof ContractPriceItemSchema>;

export const ContractPriceItemInputSchema = z
  .object({
    itemKind: ContractPriceKindSchema,
    itemId: z.uuid({ error: 'Selecione o item do catálogo' }),
    unitId: z.uuid({ error: 'Selecione a unidade' }).nullable().default(null),
    quantity: z.number({ error: 'Informe a quantidade' }).int().min(1).max(50).default(1),
    price: MoneySchema.refine((v) => Number(v) > 0, 'O preço precisa ser maior que zero'),
    listPrice: MoneySchema.refine((v) => Number(v) > 0, 'O preço cheio precisa ser maior que zero')
      .nullable()
      .default(null),
    discountPercent: PercentSchema.nullable().default(null),
    paymentMethod: optionalText(1, 120).default(null),
    description: optionalText(1, 300).default(null),
  })
  .superRefine((v, ctx) => {
    if (v.itemKind !== 'package' && v.quantity !== 1)
      ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'A quantidade é só do pacote' });
    if (v.listPrice !== null && Number(v.listPrice) < Number(v.price))
      ctx.addIssue({ code: 'custom', path: ['listPrice'], message: 'O preço cheio é menor que o cobrado' });
  })
  .meta({ id: 'ContractPriceItemInput' });
export type ContractPriceItemInput = z.input<typeof ContractPriceItemInputSchema>;
export type ContractPriceItemParsed = z.output<typeof ContractPriceItemInputSchema>;

/** A linha da tabela: o mesmo item pode ter um preço por unidade e outro para todas. */
export const contractPriceKey = (i: { itemKind: string; itemId: string; unitId?: string | null }): string =>
  `${i.itemKind}:${i.itemId}:${i.unitId ?? ''}`;

export const ContractPriceItemsInputSchema = z
  .array(ContractPriceItemInputSchema)
  .max(MAX_CONTRACT_PRICE_ITEMS, `Use no máximo ${String(MAX_CONTRACT_PRICE_ITEMS)} itens`)
  .refine((items) => hasNoDuplicates(items.map(contractPriceKey)), 'Cada item entra uma vez por unidade');

export const CONTRACT_PRICE_ORIGINS = ['manual', 'import', 'amendment'] as const;
export const ContractPriceOriginSchema = z.enum(CONTRACT_PRICE_ORIGINS);
export type ContractPriceOrigin = z.infer<typeof ContractPriceOriginSchema>;
export const CONTRACT_PRICE_ORIGIN_LABELS: Record<ContractPriceOrigin, string> = {
  manual: 'Cadastro manual',
  import: 'Contrato em PDF',
  amendment: 'Aditivo',
};

export const ContractPriceTableSchema = z
  .object({
    /** 0 é a lista do cadastro manual (`prices`); as versionadas começam em 1. */
    sequence: z.number().int().min(0),
    validFrom: IsoDateSchema,
    validTo: IsoDateSchema.nullable(),
    status: z.enum(['draft', 'approved']),
    origin: ContractPriceOriginSchema,
    /** A tabela que vale hoje (ou no início, se o contrato ainda não começou). */
    current: z.boolean(),
    items: z.array(ContractPriceItemSchema),
    created: PersonStampSchema.nullable(),
    approved: PersonStampSchema.nullable(),
  })
  .meta({ id: 'ContractPriceTable' });
export type ContractPriceTable = z.infer<typeof ContractPriceTableSchema>;

/**
 * A tabela que vale num dia: a aprovada mais nova que já começou e não terminou. Uma tabela com fim devolve a vez à
 * anterior só se a anterior ainda valer; senão, não há preço naquele dia.
 */
export function priceTableOn<
  T extends { sequence: number; validFrom: string; validTo: string | null; status: 'draft' | 'approved' },
>(tables: readonly T[], day: string): T | null {
  const started = tables
    .filter((t) => t.status === 'approved' && t.validFrom <= day)
    .sort((a, b) => b.validFrom.localeCompare(a.validFrom) || b.sequence - a.sequence);
  return started.find((t) => t.validTo === null || day <= t.validTo) ?? null;
}

/** O preço de um item numa unidade: o da própria unidade vale mais que o de todas. */
export function contractPriceFor<T extends { itemKind: string; itemId: string; unitId: string | null }>(
  items: readonly T[],
  item: { itemKind: string; itemId: string },
  unitId: string,
): T | null {
  const same = items.filter((i) => i.itemKind === item.itemKind && i.itemId === item.itemId);
  return same.find((i) => i.unitId === unitId) ?? same.find((i) => i.unitId === null) ?? null;
}

export const CONTRACT_PRICE_CHANGES = ['added', 'changed', 'removed', 'same'] as const;
export const ContractPriceChangeKindSchema = z.enum(CONTRACT_PRICE_CHANGES);
export type ContractPriceChangeKind = z.infer<typeof ContractPriceChangeKindSchema>;
export const CONTRACT_PRICE_CHANGE_LABELS: Record<ContractPriceChangeKind, string> = {
  added: 'Incluído',
  changed: 'Alterado',
  removed: 'Excluído',
  same: 'Sem mudança',
};

// ---------------------------------------------------------------- aditivos

export const CONTRACT_AMENDMENT_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const ContractAmendmentStatusSchema = z.enum(CONTRACT_AMENDMENT_STATUSES);
export type ContractAmendmentStatus = z.infer<typeof ContractAmendmentStatusSchema>;
export const CONTRACT_AMENDMENT_STATUS_LABELS: Record<ContractAmendmentStatus, string> = {
  pending: 'Aguardando aprovação',
  approved: 'Aprovado',
  rejected: 'Recusado',
};

/** Um termo que o aditivo muda, já em texto para a tela. */
export const ContractTermChangeSchema = z
  .object({ field: z.string(), label: z.string(), before: z.string().nullable(), after: z.string().nullable() })
  .meta({ id: 'ContractTermChange' });
export type ContractTermChange = z.infer<typeof ContractTermChangeSchema>;

export const ContractPriceChangeSchema = z
  .object({
    change: ContractPriceChangeKindSchema,
    itemKind: ContractPriceKindSchema,
    itemId: UuidSchema,
    itemName: z.string(),
    unitName: z.string().nullable(),
    before: MoneyValueSchema.nullable(),
    after: MoneyValueSchema.nullable(),
  })
  .meta({ id: 'ContractPriceChange' });
export type ContractPriceChange = z.infer<typeof ContractPriceChangeSchema>;

export const ContractAmendmentSchema = z
  .object({
    id: UuidSchema,
    sequence: z.number().int().min(1),
    externalNumber: z.string().nullable(),
    signedOn: IsoDateSchema.nullable(),
    effectiveOn: IsoDateSchema,
    status: ContractAmendmentStatusSchema,
    terms: z.array(ContractTermChangeSchema),
    /** Só o que muda; os itens iguais ficam na tabela nova, sem aparecer aqui. */
    prices: z.array(ContractPriceChangeSchema),
    /** Quantos itens da tabela anterior ficaram como estavam. */
    keptPrices: z.number().int().min(0),
    created: PersonStampSchema,
    approved: PersonStampSchema.nullable(),
    rejected: ReasonStampSchema.nullable(),
    /** Quem lançou não aprova (aprovação é sempre de outra pessoa). */
    canApprove: z.boolean(),
  })
  .meta({ id: 'ContractAmendment' });
export type ContractAmendment = z.infer<typeof ContractAmendmentSchema>;

/** `version` é a do contrato: se ele mudou depois da tela aberta, a aprovação para. */
export const ContractAmendmentApproveRequestSchema = z
  .object({ version: VersionSchema })
  .meta({ id: 'ContractAmendmentApproveRequest' });
export type ContractAmendmentApproveRequest = z.input<typeof ContractAmendmentApproveRequestSchema>;
export const ContractAmendmentRejectRequestSchema = z
  .object({ version: VersionSchema, reason: cleanMultilineText(3, 500) })
  .meta({ id: 'ContractAmendmentRejectRequest' });
export type ContractAmendmentRejectRequest = z.input<typeof ContractAmendmentRejectRequestSchema>;

/** Troca quem recebe os avisos. Não é termo do contrato: vale também no contrato ativo. */
export const ContractResponsibleRequestSchema = z
  .object({ responsibleUserId: z.uuid({ error: 'Selecione a pessoa' }).nullable() })
  .meta({ id: 'ContractResponsibleRequest' });
export type ContractResponsibleRequest = z.input<typeof ContractResponsibleRequestSchema>;
/** `GET /company-contracts/responsibles`: quem pode receber os avisos (pessoa ativa que lê empresas). */
export const ContractResponsibleListSchema = z
  .object({ items: z.array(z.object({ userId: UuidSchema, name: z.string() })) })
  .meta({ id: 'ContractResponsibleList' });
export type ContractResponsibleList = z.infer<typeof ContractResponsibleListSchema>;

// ---------------------------------------------------------------- vigência e prazos

/** A validade do contrato hoje, separada da situação administrativa. */
export const CONTRACT_VALIDITIES = ['in_force', 'starts_later', 'expired', 'none'] as const;
export const ContractValiditySchema = z.enum(CONTRACT_VALIDITIES);
export type ContractValidity = z.infer<typeof ContractValiditySchema>;

export function contractValidity(
  c: { status: string; startsOn: string; endsOn: string | null },
  today: string,
): ContractValidity {
  if (c.status !== 'active') return 'none';
  if (today < c.startsOn) return 'starts_later';
  return c.endsOn !== null && today > c.endsOn ? 'expired' : 'in_force';
}

const br = (iso: string): string => iso.split('-').reverse().join('/');

/** "Vale hoje, até 31/12/2027", "Começa em 01/01/2027", "Terminou em 31/12/2026". Nulo fora do contrato ativo. */
export function contractValidityLabel(c: {
  validity: ContractValidity;
  startsOn: string;
  endsOn: string | null;
}): string | null {
  if (c.validity === 'starts_later') return `Começa em ${br(c.startsOn)}`;
  if (c.validity === 'expired') return `Terminou em ${br(c.endsOn!)}`;
  if (c.validity === 'in_force') return c.endsOn ? `Vale hoje, até ${br(c.endsOn)}` : 'Vale hoje, sem data de fim';
  return null;
}

export const CONTRACT_DEADLINE_KINDS = ['starts', 'renewal', 'ends', 'adjustment'] as const;
export const ContractDeadlineKindSchema = z.enum(CONTRACT_DEADLINE_KINDS);
export type ContractDeadlineKind = z.infer<typeof ContractDeadlineKindSchema>;
export const CONTRACT_DEADLINE_LABELS: Record<ContractDeadlineKind, string> = {
  starts: 'Início da vigência',
  renewal: 'Renovação',
  ends: 'Fim da vigência',
  adjustment: 'Reajuste',
};

export const ContractDeadlineSchema = z
  .object({
    kind: ContractDeadlineKindSchema,
    /** O dia do fato: o fim da vigência, o reajuste, a data-limite do aditivo. */
    on: IsoDateSchema,
    /** O dia em que o aviso aparece na central; nulo quando o fato não avisa. */
    alertOn: IsoDateSchema.nullable(),
    state: z.enum(['upcoming', 'alert', 'overdue', 'done']),
    message: z.string(),
  })
  .meta({ id: 'ContractDeadline' });
export type ContractDeadline = z.infer<typeof ContractDeadlineSchema>;

export interface ContractDeadlineInput {
  readonly status: string;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly renewal: ContractRenewal | null;
  readonly renewalNoticeDays: number | null;
  readonly renewalNeedsPriceTable: boolean;
  readonly nextAdjustmentOn: string | null;
}

/**
 * Os prazos do contrato pelos termos confirmados. Dias corridos: 30 dias antes de 31/12/2027 é 01/12/2027. Nada aqui
 * renova o contrato: só diz o que falta e desde quando avisar.
 */
export function contractDeadlines(c: ContractDeadlineInput, today: string): ContractDeadline[] {
  const live = c.status === 'active' || c.status === 'draft';
  const stateOf = (on: string, alertOn: string | null): ContractDeadline['state'] => {
    if (!live) return 'done';
    if (alertOn === null) return on <= today ? 'done' : 'upcoming';
    return today > on ? 'overdue' : today >= alertOn ? 'alert' : 'upcoming';
  };
  const out: ContractDeadline[] = [
    {
      kind: 'starts',
      on: c.startsOn,
      alertOn: null,
      state: stateOf(c.startsOn, null),
      message: today < c.startsOn ? `Começa em ${br(c.startsOn)}` : `Começou em ${br(c.startsOn)}`,
    },
  ];
  if (c.nextAdjustmentOn) {
    const alertOn = addDays(c.nextAdjustmentOn, -CONTRACT_DEFAULT_ALERT_DAYS);
    out.push({
      kind: 'adjustment',
      on: c.nextAdjustmentOn,
      alertOn,
      state: stateOf(c.nextAdjustmentOn, alertOn),
      message: `Reajuste previsto para ${br(c.nextAdjustmentOn)}`,
    });
  }
  if (c.endsOn) {
    const needs = c.renewalNeedsPriceTable ? 'o aditivo e a nova tabela de preços' : 'o aditivo';
    if (c.renewal === 'amendment' || (c.renewal === 'automatic' && c.renewalNoticeDays !== null)) {
      const on = addDays(c.endsOn, -(c.renewalNoticeDays ?? CONTRACT_DEFAULT_ALERT_DAYS));
      out.push({
        kind: 'renewal',
        on,
        alertOn: on,
        // A data-limite é o próprio dia do aviso: depois dela o prazo já correu.
        state: !live ? 'done' : today > on ? 'overdue' : today === on ? 'alert' : 'upcoming',
        message:
          c.renewal === 'amendment'
            ? `Para renovar, ${needs} até ${br(on)}. O contrato termina em ${br(c.endsOn)}`
            : `O texto prevê renovação automática. Quem não quiser renovar avisa até ${br(on)}`,
      });
    }
    const alertOn = addDays(c.endsOn, -(c.renewalNoticeDays ?? CONTRACT_DEFAULT_ALERT_DAYS));
    out.push({
      kind: 'ends',
      on: c.endsOn,
      alertOn,
      state: stateOf(c.endsOn, alertOn),
      message: today > c.endsOn ? `Terminou em ${br(c.endsOn)}` : `Termina em ${br(c.endsOn)}`,
    });
  }
  return out.sort((a, b) => a.on.localeCompare(b.on));
}

/** O aviso que a central mostra para o contrato hoje; nulo quando não há o que lembrar. Um por contrato. */
export function contractAlert(
  c: ContractDeadlineInput,
  today: string,
): { kind: 'renewal' | 'ends' | 'adjustment'; at: string; severity: 'warning' | 'critical'; message: string } | null {
  if (c.status !== 'active') return null;
  const due = contractDeadlines(c, today).filter((d) => d.state === 'alert' || d.state === 'overdue');
  const pick = (kind: ContractDeadlineKind) => due.find((d) => d.kind === kind);
  const ended = pick('ends');
  if (ended?.state === 'overdue')
    return {
      kind: 'ends',
      at: ended.on,
      severity: 'critical',
      message: `A vigência terminou em ${br(ended.on)}. Registre o aditivo ou encerre o contrato`,
    };
  const renewal = pick('renewal');
  if (renewal) return { kind: 'renewal', at: renewal.on, severity: 'warning', message: renewal.message };
  if (ended)
    return { kind: 'ends', at: ended.alertOn!, severity: 'warning', message: `${ended.message}. Decida a renovação` };
  const adjustment = pick('adjustment');
  if (adjustment)
    return {
      kind: 'adjustment',
      at: adjustment.alertOn!,
      severity: 'warning',
      message:
        adjustment.state === 'overdue'
          ? `O reajuste previsto para ${br(adjustment.on)} (${String(daysFrom(adjustment.on, today))} dia(s) atrás) ainda não foi registrado`
          : adjustment.message,
    };
  return null;
}
