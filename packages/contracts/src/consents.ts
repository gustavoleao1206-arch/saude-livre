import { z } from 'zod';
import { CnpjValueSchema } from './br.js';
import { cleanMultilineText, hasNoDuplicates, IsoDateTimeSchema, UuidSchema } from './common.js';

/*
 * M02 — consentimentos de comunicação (LGPD arts. 7º, 8º e 14) e termos (contratos 0.3.0).
 * Documento de referência: `.ai/architecture/M02-pacientes-clientes.md`, seções 2.4.5 e 2.4.6.
 *
 * - (0.48.0, ADR-0043) O cadastro autoriza a comunicação: sem registro, a pessoa está autorizada em todos
 *   os canais (o paciente, ao se cadastrar, já autoriza). Não se pede mais consentimento no cadastro.
 * - O registro vazio é o pedido para não receber (no contato do CRM ou na unificação), sempre respeitado.
 * - Cada registro traz o conjunto COMPLETO de canais autorizados para a finalidade depois dele:
 *   revogar só o SMS é um registro com os canais que continuam; revogar tudo, o conjunto vazio.
 * - Registros imutáveis (livro-razão). Revogar é sempre aceito, também para pessoa inativa.
 * - Menor de 18 anos: o registro com canais é do responsável legal. Aos 18 (ou sem o responsável legal
 *   efetivo), esse registro perde efeito e volta a valer o cadastro.
 */

/**
 * Finalidades. `vaccine_history_offers` (0.12.0, M11 decisão C4): lembretes e ofertas pelo histórico de
 * vacinas, com termo próprio (o atual "Ofertas e promoções" não diz que o histórico é usado). (0.48.0,
 * ADR-0043) O termo não é mais exigido: a lista de oportunidades do CRM vale pelo cadastro.
 */
export const CONSENT_PURPOSES = ['vaccination_reminders', 'promotions', 'vaccine_history_offers'] as const;
export const ConsentPurposeSchema = z.enum(CONSENT_PURPOSES, { error: 'Selecione a finalidade' });
export type ConsentPurpose = z.infer<typeof ConsentPurposeSchema>;
export const CONSENT_PURPOSE_LABELS: Record<ConsentPurpose, string> = {
  vaccination_reminders: 'Lembretes de vacinação',
  promotions: 'Ofertas e promoções',
  // Rótulo curto (cabe nos botões "Autorizar — …" e "Retirar canais — …" a 375 px); o termo diz tudo.
  vaccine_history_offers: 'Ofertas pelo histórico vacinal',
};

export const CONSENT_CHANNELS = ['whatsapp', 'sms', 'email', 'phone_call'] as const;
export const ConsentChannelSchema = z.enum(CONSENT_CHANNELS, { error: 'Selecione o canal' });
export type ConsentChannel = z.infer<typeof ConsentChannelSchema>;
export const CONSENT_CHANNEL_LABELS: Record<ConsentChannel, string> = {
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  email: 'E-mail',
  phone_call: 'Ligação',
};

export const CONSENT_METHODS = ['verbal_in_person', 'signed_form', 'digital'] as const;
export const ConsentMethodSchema = z.enum(CONSENT_METHODS, { error: 'Selecione como foi dado' });
export type ConsentMethod = z.infer<typeof ConsentMethodSchema>;
export const CONSENT_METHOD_LABELS: Record<ConsentMethod, string> = {
  verbal_in_person: 'Verbal, presencial',
  signed_form: 'Termo assinado',
  digital: 'Meio digital',
};

export const ConsentGivenBySchema = z.enum(['self', 'guardian'], { error: 'Selecione quem autorizou' });
export type ConsentGivenBy = z.infer<typeof ConsentGivenBySchema>;
export const CONSENT_GIVEN_BY_LABELS: Record<ConsentGivenBy, string> = {
  self: 'O próprio titular',
  guardian: 'Responsável legal',
};

const ChannelSetSchema = z
  .array(ConsentChannelSchema)
  .max(CONSENT_CHANNELS.length)
  .refine(hasNoDuplicates, 'Canal repetido');

type ConsentDraft = { channels?: readonly unknown[]; termId?: unknown };

const checkTerm = (c: ConsentDraft, ctx: z.core.$RefinementCtx) => {
  if ((c.channels?.length ?? 0) > 0 && typeof c.termId !== 'string') {
    ctx.addIssue({ code: 'custom', path: ['termId'], message: 'Escolha a versão do termo apresentada' });
  }
};

const consentBase = {
  purpose: ConsentPurposeSchema,
  /** Conjunto completo de canais autorizados DEPOIS deste registro (vazio = revoga tudo). */
  channels: ChannelSetSchema,
  /** Versão PUBLICADA do termo da mesma finalidade; obrigatória quando há algum canal. */
  termId: UuidSchema.nullable().optional(),
  givenBy: ConsentGivenBySchema,
  method: ConsentMethodSchema,
};

/**
 * `POST /patients/:id/consents` (`patients.write`, `Idempotency-Key`) → `ConsentEvent` (201).
 * - `givenByGuardianId`: responsável legal ATIVO e válido daquela pessoa (`consent.guardian_required`);
 * - termo em rascunho ou de outra finalidade → `consent.term_invalid`;
 * - três tipos de registro (0.3.2):
 *   - **revogação total** (`channels: []`): sempre aceita, também de pessoa inativa;
 *   - **revogação parcial** (só retira canais): precisa repetir QUEM autorizou (`givenBy` e
 *     `givenByGuardianId`) e o termo (`termId`) do último registro da finalidade. Os canais que ficam
 *     mantêm a mesma validade: a autorização do responsável que perdeu efeito aos 18 anos não passa
 *     a valer em nome de outra pessoa;
 *   - **autorização:** qualquer outro caso (canal novo ou outra pessoa autorizando), com todas as
 *     regras (pessoa ativa, termo publicado, menor só pelo responsável legal efetivo).
 */
export const ConsentRecordRequestSchema = z
  .object({ ...consentBase, givenByGuardianId: UuidSchema.optional() })
  .superRefine((c, ctx) => {
    checkTerm(c, ctx);
    if (c.givenBy === 'guardian' && !c.givenByGuardianId) {
      ctx.addIssue({ code: 'custom', path: ['givenByGuardianId'], message: 'Escolha o responsável legal' });
    }
    if (c.givenBy === 'self' && c.givenByGuardianId) {
      ctx.addIssue({ code: 'custom', path: ['givenByGuardianId'], message: 'Só quando o responsável autoriza' });
    }
  })
  .meta({ id: 'ConsentRecordRequest' });
export type ConsentRecordRequest = z.input<typeof ConsentRecordRequestSchema>;
export type ConsentRecordRequestParsed = z.output<typeof ConsentRecordRequestSchema>;

/**
 * Consentimento inicial no `POST /patients`. O responsável que autoriza é apontado pela posição
 * na lista `guardians` do mesmo corpo (`givenByGuardianIndex`), já cadastrado ou novo.
 */
export const InitialConsentInputSchema = z
  .object({ ...consentBase, givenByGuardianIndex: z.number().int().min(0).max(3).optional() })
  .superRefine((c, ctx) => {
    checkTerm(c, ctx);
    if (c.givenBy === 'guardian' && c.givenByGuardianIndex === undefined) {
      ctx.addIssue({ code: 'custom', path: ['givenByGuardianIndex'], message: 'Escolha o responsável legal' });
    }
    if (c.givenBy === 'self' && c.givenByGuardianIndex !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['givenByGuardianIndex'], message: 'Só quando o responsável autoriza' });
    }
  })
  .meta({ id: 'InitialConsentInput' });
export type InitialConsentInput = z.input<typeof InitialConsentInputSchema>;

const ActorRefSchema = z.object({ userId: UuidSchema, name: z.string() });

/**
 * Origem do registro: `recorded` (registrado na tela), `duplicate_merge` (gravado na unificação de
 * cadastros duplicados, com os canais comuns aos dois cadastros; 2.4.7) ou `crm_contact` (0.12.0: a pessoa
 * disse no contato do CRM que não quer mais receber, e a finalidade inteira foi revogada).
 */
export const ConsentOriginSchema = z.enum(['recorded', 'duplicate_merge', 'crm_contact']);
export type ConsentOrigin = z.infer<typeof ConsentOriginSchema>;
export const CONSENT_ORIGIN_LABELS: Record<ConsentOrigin, string> = {
  recorded: 'Registrado no atendimento',
  duplicate_merge: 'Unificação de cadastros duplicados',
  crm_contact: 'Pedido no contato do CRM',
};

export const ConsentEventSchema = z
  .object({
    id: UuidSchema,
    purpose: ConsentPurposeSchema,
    channels: z.array(ConsentChannelSchema),
    term: z.object({ id: UuidSchema, version: z.number().int().min(1) }).nullable(),
    givenBy: ConsentGivenBySchema,
    givenByGuardian: z.object({ id: UuidSchema, displayName: z.string() }).nullable(),
    method: ConsentMethodSchema,
    origin: ConsentOriginSchema,
    recordedBy: ActorRefSchema.nullable(),
    /** Unidade (e, por ela, o CNPJ) onde foi registrado. */
    unitName: z.string().nullable(),
    recordedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'ConsentEvent' });
export type ConsentEvent = z.infer<typeof ConsentEventSchema>;

/**
 * Por que "pode contatar?" responde não:
 * - `not_authorized`: a pessoa pediu para não receber, ou o canal está fora do último registro da finalidade
 *   (0.48.0: sem registro, todos os canais estão autorizados pelo cadastro);
 * - `giver_no_longer_valid`: não é mais devolvido (0.48.0, ADR-0043: o registro do responsável que perdeu
 *   efeito dá lugar ao cadastro); fica no enum por compatibilidade;
 * - `inactive`: pessoa inativa (nenhum inativo recebe comunicação);
 * - `no_contact`: sem telefone (WhatsApp/SMS/ligação) ou e-mail no cadastro (ou, no menor, nos
 *   responsáveis legais).
 */
export const CONTACT_BLOCK_REASONS = ['not_authorized', 'giver_no_longer_valid', 'inactive', 'no_contact'] as const;
export const ContactBlockReasonSchema = z.enum(CONTACT_BLOCK_REASONS);
export type ContactBlockReason = z.infer<typeof ContactBlockReasonSchema>;
export const CONTACT_BLOCK_REASON_LABELS: Record<ContactBlockReason, string> = {
  not_authorized: 'Não autorizado',
  giver_no_longer_valid: 'Autorização do responsável perdeu efeito',
  inactive: 'Cadastro inativo',
  no_contact: 'Sem contato para este canal',
};

/** Estado atual por finalidade × canal, já com o "pode contatar?" do backend. */
export const ConsentStatusSchema = z
  .object({
    purpose: ConsentPurposeSchema,
    channel: ConsentChannelSchema,
    /** O canal está no último registro da finalidade. */
    authorized: z.boolean(),
    canContact: z.boolean(),
    blockedBy: ContactBlockReasonSchema.nullable(),
    /** Horário do último registro da finalidade (nulo = nunca registrado). */
    since: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'ConsentStatus' });
export type ConsentStatus = z.infer<typeof ConsentStatusSchema>;

/** `GET /patients/:id/consents` (`patients.read`). */
export const PatientConsentsSchema = z
  .object({ current: z.array(ConsentStatusSchema), history: z.array(ConsentEventSchema) })
  .meta({ id: 'PatientConsents' });
export type PatientConsents = z.infer<typeof PatientConsentsSchema>;

// ---------------------------------------------------------------- termos

export const ConsentTermStatusSchema = z.enum(['draft', 'published'], { error: 'Selecione a situação' });
export type ConsentTermStatus = z.infer<typeof ConsentTermStatusSchema>;
export const CONSENT_TERM_STATUS_LABELS: Record<ConsentTermStatus, string> = {
  draft: 'Rascunho',
  published: 'Publicado',
};

export const CONSENT_TERM_BODY_MAX = 20_000;

/** CNPJ controlador nomeado no termo (decisão 9 do M02: mesmos donos, CNPJs diferentes). */
export const ConsentTermControllerSchema = z
  .object({ cnpj: CnpjValueSchema, corporateName: z.string() })
  .meta({ id: 'ConsentTermController' });
export type ConsentTermController = z.infer<typeof ConsentTermControllerSchema>;

export const ConsentTermSchema = z
  .object({
    id: UuidSchema,
    purpose: ConsentPurposeSchema,
    version: z.number().int().min(1),
    status: ConsentTermStatusSchema,
    body: z.string(),
    /**
     * Publicado: os CNPJs ativos gravados na publicação. Rascunho: prévia com os CNPJs ativos agora
     * (serão gravados ao publicar).
     */
    controllers: z.array(ConsentTermControllerSchema),
    /** Publicado sem algum CNPJ ativo hoje (unidade nova): publique uma nova versão. */
    controllersOutdated: z.boolean(),
    createdAt: IsoDateTimeSchema,
    publishedAt: IsoDateTimeSchema.nullable(),
    publishedBy: ActorRefSchema.nullable(),
  })
  .meta({ id: 'ConsentTerm' });
export type ConsentTerm = z.infer<typeof ConsentTermSchema>;

/**
 * `GET /consent-terms` (`patients.read`) → publicados; rascunhos só para `admin.settings.manage`
 * de rede. Ordem: finalidade, versão decrescente.
 */
export const ConsentTermListSchema = z.object({ items: z.array(ConsentTermSchema) }).meta({ id: 'ConsentTermList' });
export type ConsentTermList = z.infer<typeof ConsentTermListSchema>;

/**
 * `POST /consent-terms` (`admin.settings.manage` de rede) → `ConsentTerm` rascunho (201), com a
 * próxima versão da finalidade. `POST /consent-terms/:id/publish` publica (só rascunho → publicado).
 * Os textos de uma rede nova nascem como rascunho e passam pela assessoria jurídica.
 */
export const ConsentTermDraftRequestSchema = z
  .object({ purpose: ConsentPurposeSchema, body: cleanMultilineText(20, CONSENT_TERM_BODY_MAX) })
  .meta({ id: 'ConsentTermDraftRequest' });
export type ConsentTermDraftRequest = z.infer<typeof ConsentTermDraftRequestSchema>;
