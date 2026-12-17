import { z } from 'zod';
import { ApplicationDoseSchema } from './applications.js';
import { VACCINE_CARD_GROUPS, VaccineCardGroupSchema } from './catalog.js';
import {
  CursorQuerySchema,
  hasNoDuplicates,
  IsoDateTimeSchema,
  pageOf,
  PersonStampSchema,
  UuidSchema,
} from './common.js';
import { type ConsentPurpose, ConsentChannelSchema } from './consents.js';
import { MoneyValueSchema } from './money.js';
import { PhoneSchema } from './patients.js';

/*
 * M11 — CRM comercial, modo A (0.12.0, ADR-0017; `.ai/architecture/M11-chatbot.md` 3.1): a lista de contatos
 * da recepção, por unidade, calculada na hora pelo cartão de vacinas (`vaccinationStatus`). Nada é enviado
 * pelo sistema: a recepção liga ou escreve pelo canal autorizado e registra o resultado.
 *
 * - **Doses compradas** (`purchased`): direito de dose pendente vendido na unidade e que a pessoa já pode
 *   tomar pelo calendário. Lembrete de serviço já comprado, com o consentimento `vaccination_reminders`.
 * - **Oportunidades** (`offers`): dose "pode tomar agora" sem direito pendente da mesma linha, com o preço
 *   vigente na unidade (C7). Exige o consentimento `vaccine_history_offers` (C4).
 *
 * A pessoa aparece numa unidade só (C9): a da última aplicação na rede; senão, a da última venda em que é
 * beneficiária; senão, a do cadastro. Nas doses compradas, vale a unidade da venda. Depois de um contato em
 * que foi alcançada, sai das duas listas por 30 dias (C10). Ler: `crm.read`; registrar: `crm.contact` (C11).
 */

export const CRM_LISTS = ['purchased', 'offers'] as const;
export const CrmListSchema = z.enum(CRM_LISTS, { error: 'Selecione a lista' });
export type CrmList = z.infer<typeof CrmListSchema>;
export const CRM_LIST_LABELS: Record<CrmList, string> = {
  purchased: 'Doses compradas',
  offers: 'Oportunidades',
};

/** O consentimento que cada lista exige (finalidade do M02). */
export const CRM_LIST_PURPOSE: Record<CrmList, ConsentPurpose> = {
  purchased: 'vaccination_reminders',
  offers: 'vaccine_history_offers',
};

/** Dias fora das listas depois de um contato em que a pessoa foi alcançada (C10). */
export const CRM_CONTACT_COOLDOWN_DAYS = 30;

export const CRM_CONTACT_OUTCOMES = [
  'will_come',
  'bought',
  'no_answer',
  'not_interested',
  'wrong_number',
  'opted_out',
] as const;
export const CrmContactOutcomeSchema = z.enum(CRM_CONTACT_OUTCOMES, { error: 'Selecione o resultado do contato' });
export type CrmContactOutcome = z.infer<typeof CrmContactOutcomeSchema>;
export const CRM_CONTACT_OUTCOME_LABELS: Record<CrmContactOutcome, string> = {
  will_come: 'Vai à unidade',
  bought: 'Comprou ou agendou',
  no_answer: 'Não atendeu',
  not_interested: 'Sem interesse agora',
  wrong_number: 'Contato errado',
  opted_out: 'Não quer mais receber',
};

/**
 * (0.23.0, C-23, G12) Motivos da anulação de um registro de contato (lista fechada, sem texto livre, como o
 * registro). `POST /crm/contacts/:id/void` com `crm.contact`: o autor nas primeiras 24 horas; depois, ou num
 * contato de outra pessoa, só quem tem `crm.void` (Gerente e Administrador). O registro anulado fica no histórico,
 * marcado, e sai da lista e do resfriamento; a revogação gravada junto ("não quer mais receber") **não** volta.
 */
export const CRM_CONTACT_VOID_REASONS = ['wrong_person', 'wrong_outcome', 'wrong_channel', 'duplicate'] as const;
export const CrmContactVoidReasonSchema = z.enum(CRM_CONTACT_VOID_REASONS, { error: 'Selecione o motivo' });
export type CrmContactVoidReason = z.infer<typeof CrmContactVoidReasonSchema>;
export const CRM_CONTACT_VOID_REASON_LABELS: Record<CrmContactVoidReason, string> = {
  wrong_person: 'Registrado na pessoa errada',
  wrong_outcome: 'Resultado errado',
  wrong_channel: 'Canal errado',
  duplicate: 'Registro em dobro',
};
/** Prazo em que o autor anula o próprio registro sem o Gerente. */
export const CRM_CONTACT_VOID_WINDOW_HOURS = 24;

/**
 * Resultados em que a pessoa foi alcançada: ela sai das listas por 30 dias. "Não atendeu" e "contato errado"
 * deixam a pessoa na lista, com o último contato à mostra; "não quer mais receber" revoga a finalidade da
 * lista inteira (todos os canais), pelo fluxo do M02, e a tira de vez.
 */
export const CRM_REACHED_OUTCOMES: readonly CrmContactOutcome[] = ['will_come', 'bought', 'not_interested'];

// ---------------------------------------------------------------- lista de contatos

/** `GET /crm/contact-list` (`crm.read` na unidade). Leitura auditada, sem nomes. */
export const CrmContactListQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  list: CrmListSchema,
  /** Contatos autorizados com dose pendente de pacote, antes da paginação. */
  origin: z.literal('package').optional(),
  /** Só as pessoas com dose desta linha do cartão. */
  group: VaccineCardGroupSchema.optional(),
});
export type CrmContactListQuery = z.input<typeof CrmContactListQuerySchema>;
export type CrmContactListQueryParsed = z.output<typeof CrmContactListQuerySchema>;

/** Preço vigente na unidade de uma vacina da linha (oportunidades, C7). */
export const CrmVaccinePriceSchema = z
  .object({ vaccineId: UuidSchema, vaccineName: z.string(), price: MoneyValueSchema })
  .meta({ id: 'CrmVaccinePrice' });
export type CrmVaccinePrice = z.infer<typeof CrmVaccinePriceSchema>;

/** Direito de dose pendente, vendido na unidade (doses compradas). */
export const CrmPurchasedDoseSchema = z
  .object({
    entitlementId: UuidSchema,
    saleId: UuidSchema,
    saleNumber: z.number().int().min(1),
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    doseIndex: z.number().int().min(1),
  })
  .meta({ id: 'CrmPurchasedDose' });
export type CrmPurchasedDose = z.infer<typeof CrmPurchasedDoseSchema>;

/** Uma linha do cartão que a pessoa já pode tomar, pelo calendário (`vaccinationStatus`, situação `due`). */
export const CrmDueLineSchema = z
  .object({
    group: VaccineCardGroupSchema,
    dose: ApplicationDoseSchema,
    /** Desde quando a dose pode ser tomada. */
    dueFrom: z.iso.date(),
    note: z.string().nullable(),
    /** Oportunidades: as vacinas ativas da linha com preço vigente na unidade. Vazio nas doses compradas. */
    prices: z.array(CrmVaccinePriceSchema),
    /** Doses compradas: os direitos pendentes da linha. Vazio nas oportunidades. */
    purchased: z.array(CrmPurchasedDoseSchema),
  })
  .meta({ id: 'CrmDueLine' });
export type CrmDueLine = z.infer<typeof CrmDueLineSchema>;

export const CRM_CONTACT_RELATIONS = ['self', 'guardian'] as const;
export const CrmContactRelationSchema = z.enum(CRM_CONTACT_RELATIONS);
export type CrmContactRelation = z.infer<typeof CrmContactRelationSchema>;
export const CRM_CONTACT_RELATION_LABELS: Record<CrmContactRelation, string> = {
  self: 'A própria pessoa',
  guardian: 'Responsável legal',
};

/**
 * Quem atende: a própria pessoa ou, no menor, o responsável legal que deu o consentimento. Só os contatos dos
 * canais autorizados: telefones com ligação, SMS ou WhatsApp; o e-mail com o canal e-mail.
 */
export const CrmContactPersonSchema = z
  .object({
    personId: UuidSchema,
    name: z.string(),
    relation: CrmContactRelationSchema,
    phones: z.array(PhoneSchema),
    email: z.string().nullable(),
  })
  .meta({ id: 'CrmContactPerson' });
export type CrmContactPerson = z.infer<typeof CrmContactPersonSchema>;

export const CrmLastContactSchema = z
  .object({ at: IsoDateTimeSchema, outcome: CrmContactOutcomeSchema, channel: ConsentChannelSchema })
  .meta({ id: 'CrmLastContact' });
export type CrmLastContact = z.infer<typeof CrmLastContactSchema>;

export const CrmContactListItemSchema = z
  .object({
    person: z.object({ id: UuidSchema, name: z.string(), age: z.number().int().min(0).nullable() }),
    contact: CrmContactPersonSchema,
    /** Canais autorizados para a finalidade da lista, com o contato preenchido. */
    channels: z.array(ConsentChannelSchema).min(1),
    lines: z.array(CrmDueLineSchema).min(1),
    lastContact: CrmLastContactSchema.nullable(),
  })
  .meta({ id: 'CrmContactListItem' });
export type CrmContactListItem = z.infer<typeof CrmContactListItemSchema>;

export const CrmContactListPageSchema = pageOf(CrmContactListItemSchema)
  .extend({
    /** O dia (no fuso da unidade) em que a situação vacinal foi calculada. */
    evaluatedOn: z.iso.date(),
    /** Versão das regras do calendário (`VACCINATION_SCHEDULE_VERSION`). */
    scheduleVersion: z.string(),
  })
  .meta({ id: 'CrmContactListPage' });
export type CrmContactListPage = z.infer<typeof CrmContactListPageSchema>;

// ---------------------------------------------------------------- registro do contato

/**
 * `POST /crm/contacts` (`crm.contact` na unidade, `Idempotency-Key`) → `CrmContact` (201). Sem texto livre:
 * a conversa não fica no sistema. A API confere de novo que a pessoa está na lista da unidade, que o canal
 * está autorizado (`crm.channel_not_allowed`) e que as linhas estão entre as dela (`crm.not_in_list`).
 */
export const CrmContactCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    personId: z.uuid({ error: 'Selecione a pessoa' }),
    list: CrmListSchema,
    /** Revalida a mesma origem do contato mostrado à recepção. */
    origin: z.literal('package').optional(),
    channel: ConsentChannelSchema,
    outcome: CrmContactOutcomeSchema,
    /** As linhas do cartão de que se falou no contato. */
    groups: z
      .array(VaccineCardGroupSchema)
      .min(1, 'Escolha ao menos uma vacina')
      .max(VACCINE_CARD_GROUPS.length)
      .refine(hasNoDuplicates, 'Vacina repetida'),
  })
  .meta({ id: 'CrmContactCreateRequest' });
export type CrmContactCreateRequest = z.input<typeof CrmContactCreateRequestSchema>;

const CrmPersonRefSchema = z.object({ personId: UuidSchema, name: z.string() });

export const CrmContactSchema = z
  .object({
    id: UuidSchema,
    unitId: UuidSchema,
    list: CrmListSchema,
    person: CrmPersonRefSchema,
    contacted: CrmPersonRefSchema.extend({ relation: CrmContactRelationSchema }),
    channel: ConsentChannelSchema,
    outcome: CrmContactOutcomeSchema,
    groups: z.array(VaccineCardGroupSchema),
    /** "Não quer mais receber": a finalidade da lista foi revogada (todos os canais) no mesmo registro. */
    consentRevoked: z.boolean(),
    created: PersonStampSchema,
    /** (0.23.0) A anulação: quem, quando e o motivo. */
    voided: PersonStampSchema.extend({ reason: CrmContactVoidReasonSchema }).nullable(),
  })
  .meta({ id: 'CrmContact' });

export const CrmContactVoidRequestSchema = z
  .object({ reason: CrmContactVoidReasonSchema })
  .meta({ id: 'CrmContactVoidRequest' });
export type CrmContactVoidRequest = z.input<typeof CrmContactVoidRequestSchema>;
export type CrmContact = z.infer<typeof CrmContactSchema>;

/** `GET /crm/contacts` (`crm.read` na unidade): os contatos registrados na unidade, do mais novo ao mais antigo. */
export const CrmContactHistoryQuerySchema = CursorQuerySchema.extend({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  personId: z.uuid().optional(),
});
export type CrmContactHistoryQuery = z.input<typeof CrmContactHistoryQuerySchema>;
export type CrmContactHistoryQueryParsed = z.output<typeof CrmContactHistoryQuerySchema>;
export const CrmContactPageSchema = pageOf(CrmContactSchema).meta({ id: 'CrmContactPage' });
export type CrmContactPage = z.infer<typeof CrmContactPageSchema>;
