import { z } from 'zod';
import {
  ApplicationDoseSchema,
  ApplicationSiteSchema,
  OfficialRecordEnvironmentSchema,
  RiaClinicalContextSchema,
} from './applications.js';
import { VaccineRouteSchema } from './catalog.js';
import { cleanText, CursorQuerySchema, IsoDateTimeSchema, pageOf, UuidSchema } from './common.js';
import { IsoDateSchema } from './patients.js';

/**
 * Envio ao DATASUS (0.88.0, ADR-0066, T-0103): a tela nova, com uma linha por APLICAÇÃO (o painel anterior mostra uma por
 * linha da fila), a retificação, as decisões e a configuração de cada unidade. Dado de saúde: leituras auditadas.
 */

// ---------------------------------------------------------------- situação

export const OFFICIAL_RECORD_GROUPS = ['action', 'processing', 'review', 'confirmed'] as const;
export const OfficialRecordGroupSchema = z.enum(OFFICIAL_RECORD_GROUPS).meta({ id: 'OfficialRecordGroup' });
export type OfficialRecordGroup = z.infer<typeof OfficialRecordGroupSchema>;
export const OFFICIAL_RECORD_GROUP_LABELS: Record<OfficialRecordGroup, string> = {
  action: 'Exigem ação',
  processing: 'Em processamento',
  review: 'Em conferência',
  confirmed: 'Confirmados',
};

/** A situação da aplicação, da mais urgente à encerrada. Cada uma pertence a um grupo; `null` = encerrada sem envio. */
export const OFFICIAL_RECORD_STATES = [
  'missing_data',
  'rejected',
  'exhausted',
  'exclusion_decision',
  'duplicate',
  'uncertain',
  /** A mesma dose tem outro registro que a RNDS guarda (ou pode guardar): este espera, para não ficar em dobro. */
  'previous_record',
  'before_start',
  'waiting_channel',
  'queued',
  'retrying',
  'sending',
  'replacing',
  'excluding',
  'confirmed',
  'homologated',
  'simulated',
  'external',
  'excluded',
  'kept',
  /** (0.95.0, ADR-0072) Aceito e depois corrigido na Central: o registro novo segue como retificação deste. */
  'corrected',
  'not_sent',
] as const;
export const OfficialRecordStateSchema = z.enum(OFFICIAL_RECORD_STATES).meta({ id: 'OfficialRecordState' });
export type OfficialRecordState = z.infer<typeof OfficialRecordStateSchema>;

export const OFFICIAL_RECORD_STATE_GROUP: Record<OfficialRecordState, OfficialRecordGroup | null> = {
  missing_data: 'action',
  rejected: 'action',
  exhausted: 'action',
  exclusion_decision: 'action',
  duplicate: 'review',
  uncertain: 'review',
  previous_record: 'review',
  before_start: 'review',
  waiting_channel: 'processing',
  queued: 'processing',
  retrying: 'processing',
  sending: 'processing',
  replacing: 'processing',
  excluding: 'processing',
  confirmed: 'confirmed',
  homologated: 'confirmed',
  simulated: 'confirmed',
  external: null,
  excluded: null,
  kept: null,
  corrected: null,
  not_sent: null,
};

export const OFFICIAL_RECORD_STATE_LABELS: Record<OfficialRecordState, string> = {
  missing_data: 'Falta um dado',
  rejected: 'Recusado pela RNDS',
  exhausted: 'Sem resposta da RNDS',
  exclusion_decision: 'Estornada depois do envio',
  duplicate: 'Já existe na RNDS',
  uncertain: 'Conferindo na RNDS',
  previous_record: 'Espera o registro anterior',
  before_start: 'Anterior ao início do envio',
  waiting_channel: 'Aguardando liberação',
  queued: 'Na fila',
  retrying: 'Nova tentativa programada',
  sending: 'Enviando',
  replacing: 'Retificação em envio',
  excluding: 'Exclusão em envio',
  confirmed: 'Confirmado pela RNDS',
  homologated: 'Aceito em homologação',
  simulated: 'Simulado, sem valor oficial',
  external: 'Registrada por outra via',
  excluded: 'Excluída da RNDS',
  kept: 'Mantida na RNDS',
  corrected: 'Corrigida por outro registro',
  not_sent: 'Estornada antes do envio',
};

export const officialRecordStatesOf = (group: OfficialRecordGroup): OfficialRecordState[] =>
  OFFICIAL_RECORD_STATES.filter((s) => OFFICIAL_RECORD_STATE_GROUP[s] === group);

/** O que resolve a pendência. A tela transforma em botão e em endereço; aqui não vai nenhum link. */
export const OFFICIAL_RECORD_TARGETS = [
  'patient',
  'professional',
  'unit',
  'vaccine',
  'product',
  'context',
  'responsible',
  'settings',
] as const;
export const OfficialRecordTargetSchema = z.enum(OFFICIAL_RECORD_TARGETS);
export type OfficialRecordTarget = z.infer<typeof OfficialRecordTargetSchema>;

export const OFFICIAL_RECORD_ACTIONS = [
  'fix',
  'complete_context',
  'retry',
  'check',
  'decide_exclusion',
  /** A RNDS recusou a exclusão ou a retificação: a pessoa pode desistir e deixar o registro como está. */
  'keep_record',
  'mark_external',
  'release',
  'replace',
  'open_settings',
] as const;
export const OfficialRecordActionSchema = z.enum(OFFICIAL_RECORD_ACTIONS);
export type OfficialRecordAction = z.infer<typeof OfficialRecordActionSchema>;

/** O motivo da pendência em português, sem dado da pessoa e sem o texto cru da RNDS. */
export const OfficialRecordIssueSchema = z
  .object({
    code: z.string(),
    message: z.string(),
    target: OfficialRecordTargetSchema.nullable(),
    /** O cadastro a abrir (pessoa, usuário, unidade, vacina ou apresentação). */
    targetId: UuidSchema.nullable(),
  })
  .meta({ id: 'OfficialRecordIssue' });
export type OfficialRecordIssue = z.infer<typeof OfficialRecordIssueSchema>;

// ---------------------------------------------------------------- lista e visão geral

const FilterSchema = z.object({
  /** Ausente = todas as unidades em que a pessoa pode ler aplicações. */
  unitId: UuidSchema.optional(),
  /** Pessoa, vacina, lote ou profissional. */
  search: z.string().trim().min(2, 'Digite ao menos 2 letras').max(80).optional(),
  vaccineId: UuidSchema.optional(),
  vaccinatorId: UuidSchema.optional(),
  /** Período pela data da aplicação, no fuso da unidade (AAAA-MM-DD, inclusive). */
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
});

/** `POST /official-records/overview` (`applications.read`). O texto vai no corpo: pode ser o nome de uma pessoa. */
export const OfficialRecordOverviewRequestSchema = FilterSchema.meta({ id: 'OfficialRecordOverviewRequest' });
export type OfficialRecordOverviewRequest = z.input<typeof OfficialRecordOverviewRequestSchema>;

/** `POST /official-records/applications/search` (`applications.read`; leitura auditada): prioridade primeiro. */
export const OfficialRecordSearchRequestSchema = FilterSchema.extend({
  ...CursorQuerySchema.shape,
  group: OfficialRecordGroupSchema.optional(),
  state: OfficialRecordStateSchema.optional(),
  /** Só o que passou do prazo ou está perto dele, sem confirmação. */
  deadline: z.enum(['late', 'soon']).optional(),
}).meta({ id: 'OfficialRecordSearchRequest' });
export type OfficialRecordSearchRequest = z.input<typeof OfficialRecordSearchRequestSchema>;

export const OFFICIAL_RECORD_CHANNEL_STATES = [
  'ready',
  'simulated',
  'disabled',
  'not_configured',
  'off',
  'cnes_missing',
  'cnes_mismatch',
  'credential_expired',
  'certificate_missing',
  'certificate_expired',
  'access_denied',
  'unavailable',
] as const;
export const OfficialRecordChannelStateSchema = z.enum(OFFICIAL_RECORD_CHANNEL_STATES);
export type OfficialRecordChannelState = z.infer<typeof OfficialRecordChannelStateSchema>;

/** A conexão da unidade em uma frase, com o que fazer. */
export const OFFICIAL_RECORD_CHANNEL_MESSAGES: Record<OfficialRecordChannelState, { label: string; message: string }> =
  {
    ready: { label: 'Conectada', message: 'A unidade está pronta para enviar.' },
    simulated: { label: 'Simulação', message: 'Modo de demonstração. Nenhum registro sai para a RNDS.' },
    disabled: {
      label: 'Envio desligado',
      message: 'O envio oficial ainda não foi liberado. As aplicações ficam guardadas na fila.',
    },
    not_configured: { label: 'Sem credencial', message: 'Falta cadastrar a credencial da unidade na RNDS.' },
    off: { label: 'Envio pausado', message: 'O envio desta unidade está pausado na configuração.' },
    cnes_missing: { label: 'Sem CNES', message: 'Falta o CNES no cadastro da unidade.' },
    cnes_mismatch: {
      label: 'CNES diferente',
      message: 'O CNES da unidade é diferente do CNES autorizado na credencial.',
    },
    credential_expired: {
      label: 'Credencial vencida',
      message: 'A credencial da RNDS venceu. Renove no portal do DATASUS.',
    },
    certificate_missing: { label: 'Sem certificado', message: 'Falta o certificado digital A1 do CNPJ da unidade.' },
    certificate_expired: {
      label: 'Certificado vencido',
      message: 'O certificado digital venceu. Envie o novo na configuração fiscal.',
    },
    access_denied: {
      label: 'Acesso recusado',
      message: 'A RNDS recusou a credencial da unidade. Confira o CNES e o certificado no portal do DATASUS.',
    },
    unavailable: {
      label: 'RNDS indisponível',
      message: 'A RNDS não respondeu. O envio será tentado de novo automaticamente.',
    },
  };

const count = z.number().int().min(0);
export const OfficialRecordOverviewSchema = z
  .object({
    refreshedAt: IsoDateTimeSchema,
    /** Muda quando algum envio do filtro muda. A tela consulta só este resumo e relê a lista quando a marca é outra. */
    revision: z.string().min(1).max(64),
    environment: OfficialRecordEnvironmentSchema.nullable(),
    units: z.array(
      z.object({
        id: UuidSchema,
        name: z.string(),
        timezone: z.string(),
        channel: OfficialRecordChannelStateSchema,
      }),
    ),
    /** Aplicações distintas em cada grupo, com os mesmos filtros da lista. */
    counts: z.object({
      action: count,
      processing: count,
      review: count,
      confirmed: count,
      closed: count,
      total: count,
    }),
    late: count,
    dueSoon: count,
    lastConfirmedAt: IsoDateTimeSchema.nullable(),
    /** Vacinas e profissionais presentes nas aplicações da unidade, para os filtros. */
    vaccines: z.array(z.object({ id: UuidSchema, name: z.string() })),
    vaccinators: z.array(z.object({ id: UuidSchema, name: z.string() })),
    canConfigure: z.boolean(),
  })
  .meta({ id: 'OfficialRecordOverview' });
export type OfficialRecordOverview = z.infer<typeof OfficialRecordOverviewSchema>;

export const OfficialRecordApplicationItemSchema = z
  .object({
    applicationId: UuidSchema,
    state: OfficialRecordStateSchema,
    group: OfficialRecordGroupSchema.nullable(),
    appliedAt: IsoDateTimeSchema,
    timezone: z.string(),
    /** Só enquanto falta a confirmação. */
    deadlineAt: IsoDateTimeSchema.nullable(),
    late: z.boolean(),
    dueSoon: z.boolean(),
    /** `document` é o CPF ou o CNS mascarado, ou nulo quando a ficha não tem nenhum. */
    patient: z.object({ personId: UuidSchema, name: z.string(), document: z.string().nullable() }),
    vaccine: z.object({ id: UuidSchema, name: z.string() }),
    dose: ApplicationDoseSchema,
    lotNumber: z.string(),
    unit: z.object({ id: UuidSchema, name: z.string() }),
    vaccinator: z.object({ id: UuidSchema, name: z.string() }),
    nextAttemptAt: IsoDateTimeSchema.nullable(),
    issue: OfficialRecordIssueSchema.nullable(),
    /** A única ação da linha, já filtrada pelas permissões de quem lê. */
    action: OfficialRecordActionSchema.nullable(),
  })
  .meta({ id: 'OfficialRecordApplicationItem' });
export type OfficialRecordApplicationItem = z.infer<typeof OfficialRecordApplicationItemSchema>;

export const OfficialRecordApplicationPageSchema = pageOf(OfficialRecordApplicationItemSchema).meta({
  id: 'OfficialRecordApplicationPage',
});
export type OfficialRecordApplicationPage = z.infer<typeof OfficialRecordApplicationPageSchema>;

// ---------------------------------------------------------------- painel lateral

export const OFFICIAL_RECORD_EVENT_KINDS = [
  'applied',
  'queued',
  'attempt',
  'query',
  'confirmed',
  'rejected',
  'postponed',
  'uncertain',
  'blocked',
  'resumed',
  'reversed',
  'decision',
  /** (0.95.0) A correção não mudou nenhum dado oficial: a RNDS já tem o registro certo. */
  'unchanged',
] as const;
export const OfficialRecordEventSchema = z
  .object({
    at: IsoDateTimeSchema,
    kind: z.enum(OFFICIAL_RECORD_EVENT_KINDS),
    title: z.string(),
    detail: z.string().nullable(),
    actor: z.string().nullable(),
  })
  .meta({ id: 'OfficialRecordEvent' });
export type OfficialRecordEvent = z.infer<typeof OfficialRecordEventSchema>;

export const OfficialRecordVersionSchema = z
  .object({
    number: z.number().int().min(1),
    externalId: z.string(),
    replacesExternalId: z.string().nullable(),
    environment: OfficialRecordEnvironmentSchema,
    confirmedAt: IsoDateTimeSchema,
    /** O motivo da retificação (só para quem pode retificar). */
    reason: z.string().nullable(),
    status: z.enum(['current', 'replaced', 'excluded']),
  })
  .meta({ id: 'OfficialRecordVersion' });
export type OfficialRecordVersion = z.infer<typeof OfficialRecordVersionSchema>;

/** `GET /official-records/applications/:id` (`applications.read` na unidade; leitura auditada). */
export const OfficialRecordDetailSchema = z
  .object({
    item: OfficialRecordApplicationItemSchema,
    recordedAt: IsoDateTimeSchema,
    route: VaccineRouteSchema,
    site: ApplicationSiteSchema,
    lotExpiresOn: z.iso.date(),
    manufacturer: z.string(),
    environment: OfficialRecordEnvironmentSchema.nullable(),
    channel: OfficialRecordChannelStateSchema,
    attempts: count,
    lastAttemptAt: IsoDateTimeSchema.nullable(),
    /**
     * O identificador local e o devolvido pela RNDS. O local é o id da aplicação; na correção que vai como retificação
     * (0.95.0, ADR-0072), é o do registro original, que a RNDS já conhece.
     */
    localId: UuidSchema,
    externalId: z.string().nullable(),
    /** Tudo o que falta, cada item com o cadastro que o resolve. */
    issues: z.array(OfficialRecordIssueSchema),
    /** Grupo de atendimento e condição maternal ainda não informados, e quem lê é quem aplicou. */
    canCompleteContext: z.boolean(),
    needsLeprosyContact: z.boolean(),
    events: z.array(OfficialRecordEventSchema),
    versions: z.array(OfficialRecordVersionSchema),
    actions: z.array(OfficialRecordActionSchema),
    /** Rótulos dos campos oficiais que mudaram desde a versão aceita (vazio = nada a retificar). */
    changes: z.array(z.string()),
    /** Em `previous_record`: a aplicação anterior da mesma dose, estornada, se quem lê tem acesso à unidade dela. */
    previousApplicationId: UuidSchema.nullable(),
    /** (0.95.0) Em `corrected`: o registro que nasceu da correção. */
    correctedById: UuidSchema.nullable(),
  })
  .meta({ id: 'OfficialRecordDetail' });
export type OfficialRecordDetail = z.infer<typeof OfficialRecordDetailSchema>;

// ---------------------------------------------------------------- ações

/**
 * `POST /official-records/applications/:id/resume` (`applications.write`, `Idempotency-Key`): `retry` devolve à fila o que
 * pode ser enviado de novo; `check` antecipa a consulta do resultado incerto. O confirmado nunca volta.
 */
export const OfficialRecordResumeRequestSchema = z
  .object({ mode: z.enum(['retry', 'check']) })
  .meta({ id: 'OfficialRecordResumeRequest' });
export type OfficialRecordResumeRequest = z.input<typeof OfficialRecordResumeRequestSchema>;

/** As duas causas que a Nota Técnica 9/2021-CGISD/DATASUS admite para a exclusão. */
export const OFFICIAL_RECORD_EXCLUSION_CAUSES = ['wrong_patient', 'duplicate'] as const;
export const OFFICIAL_RECORD_EXCLUSION_CAUSE_LABELS: Record<(typeof OFFICIAL_RECORD_EXCLUSION_CAUSES)[number], string> =
  {
    wrong_patient: 'O registro é de outra pessoa',
    duplicate: 'O mesmo registro foi enviado duas vezes',
  };

const decision = { reason: cleanText(10, 300), confirm: z.literal(true, { error: 'Confirme para continuar' }) };
/**
 * `POST /official-records/applications/:id/decision` (`applications.reverse`, `Idempotency-Key`): o que só uma pessoa decide.
 * - `replace`: retifica a dose aceita (uma vez, regra da RNDS), com os cadastros já corrigidos;
 * - `exclude` / `keep`: a dose estornada depois do envio; `keep` também encerra a exclusão ou a retificação que a RNDS
 *   recusou, e o registro fica lá como está;
 * - `external`: já foi registrada por outra via, nunca será enviada por aqui;
 * - `release`: anterior ao início do envio e comprovadamente sem registro; entra na fila.
 */
export const OfficialRecordDecisionRequestSchema = z
  .discriminatedUnion('decision', [
    z.object({ decision: z.literal('replace'), ...decision, ria: RiaClinicalContextSchema.optional() }),
    z.object({
      decision: z.literal('exclude'),
      ...decision,
      cause: z.enum(OFFICIAL_RECORD_EXCLUSION_CAUSES, { error: 'Escolha a causa' }),
    }),
    z.object({ decision: z.literal('keep'), ...decision }),
    z.object({ decision: z.literal('external'), ...decision }),
    z.object({ decision: z.literal('release'), ...decision }),
  ])
  .meta({ id: 'OfficialRecordDecisionRequest' });
export type OfficialRecordDecisionRequest = z.input<typeof OfficialRecordDecisionRequestSchema>;

/** `POST /official-records/external` (`applications.reverse`): as anteriores ao início, em lote, de uma unidade. */
export const OfficialRecordExternalBatchRequestSchema = z
  .object({
    unitId: UuidSchema,
    applicationIds: z.array(UuidSchema).min(1, 'Selecione ao menos uma aplicação').max(100, 'No máximo 100 por vez'),
    ...decision,
  })
  .meta({ id: 'OfficialRecordExternalBatchRequest' });
export type OfficialRecordExternalBatchRequest = z.input<typeof OfficialRecordExternalBatchRequestSchema>;
export const OfficialRecordExternalBatchResponseSchema = z
  .object({ marked: count, skipped: count })
  .meta({ id: 'OfficialRecordExternalBatchResponse' });
export type OfficialRecordExternalBatchResponse = z.infer<typeof OfficialRecordExternalBatchResponseSchema>;

/** `POST /official-records/resume` (`applications.write`): tenta de novo, em lote, o que parou e pode ser reenviado. */
export const OfficialRecordResumeBatchRequestSchema = z
  .object({
    unitId: UuidSchema,
    applicationIds: z.array(UuidSchema).min(1, 'Selecione ao menos uma aplicação').max(100, 'No máximo 100 por vez'),
  })
  .meta({ id: 'OfficialRecordResumeBatchRequest' });
export type OfficialRecordResumeBatchRequest = z.input<typeof OfficialRecordResumeBatchRequestSchema>;
export const OfficialRecordResumeBatchResponseSchema = z
  .object({ resumed: count, skipped: count })
  .meta({ id: 'OfficialRecordResumeBatchResponse' });
export type OfficialRecordResumeBatchResponse = z.infer<typeof OfficialRecordResumeBatchResponseSchema>;

// ---------------------------------------------------------------- configuração

export const OFFICIAL_RECORD_CHECKS = [
  'cnes',
  'credential',
  'certificate',
  'environment',
  'connection',
  'professionals',
  'vaccines',
  'queue',
] as const;
export const OfficialRecordCheckSchema = z.object({
  key: z.enum(OFFICIAL_RECORD_CHECKS),
  label: z.string(),
  status: z.enum(['ok', 'warning', 'pending']),
  message: z.string(),
});
export type OfficialRecordCheck = z.infer<typeof OfficialRecordCheckSchema>;

export const OfficialRecordUnitSettingsSchema = z
  .object({
    unit: z.object({
      id: UuidSchema,
      name: z.string(),
      uf: z.string(),
      cnes: z.string().nullable(),
      timezone: z.string(),
    }),
    channel: OfficialRecordChannelStateSchema,
    /** Nulo enquanto a unidade não tem credencial neste ambiente. */
    credential: z
      .object({
        requesterId: z.string(),
        authorizedCnes: z.string(),
        validUntil: z.iso.date().nullable(),
        sendsFrom: IsoDateTimeSchema.nullable(),
        enabled: z.boolean(),
        version: z.number().int().min(1),
        updated: z.object({ at: IsoDateTimeSchema, name: z.string() }),
      })
      .nullable(),
    certificate: z
      .object({ validUntil: IsoDateTimeSchema, expired: z.boolean(), daysLeft: z.number().int() })
      .nullable(),
    connection: z.object({ at: IsoDateTimeSchema, ok: z.boolean(), message: z.string() }).nullable(),
    checks: z.array(OfficialRecordCheckSchema),
    /** Tudo pronto para ligar: as conferências obrigatórias passaram e a conexão foi testada. */
    readyToEnable: z.boolean(),
  })
  .meta({ id: 'OfficialRecordUnitSettings' });
export type OfficialRecordUnitSettings = z.infer<typeof OfficialRecordUnitSettingsSchema>;

/** `GET /official-records/settings` (`admin.units.manage`). Segredos nunca saem: só a validade do certificado. */
export const OfficialRecordSettingsSchema = z
  .object({
    provider: z.enum(['disabled', 'simulated', 'fhir']),
    environment: OfficialRecordEnvironmentSchema.nullable(),
    units: z.array(OfficialRecordUnitSettingsSchema),
    terminology: z.object({
      profile: z.string(),
      profileDate: z.iso.date(),
      doses: z.string(),
      dosesDate: z.iso.date(),
      reviewedOn: z.iso.date(),
      reviewDueOn: z.iso.date(),
      overdue: z.boolean(),
    }),
  })
  .meta({ id: 'OfficialRecordSettings' });
export type OfficialRecordSettings = z.infer<typeof OfficialRecordSettingsSchema>;

/** `PUT /official-records/settings/:unitId` (`admin.units.manage`, `Idempotency-Key`). */
export const OfficialRecordSettingsUpdateSchema = z
  .object({
    requesterId: z
      .string()
      .trim()
      .regex(/^[0-9A-Za-z-]{1,40}$/, 'Use o identificador do solicitante, como aparece no portal'),
    authorizedCnes: z
      .string()
      .trim()
      .regex(/^\d{7}$/, 'O CNES tem 7 dígitos'),
    validUntil: IsoDateSchema.nullable().default(null),
    /** A partir de quando só o CRM envia as doses desta unidade. Nunca no passado. */
    sendsFrom: IsoDateTimeSchema.nullable().default(null),
    enabled: z.boolean().default(false),
    /** Confirma que nenhum outro sistema envia as doses desta unidade a partir de `sendsFrom`. */
    soleSender: z.boolean().default(false),
    /** Ausente na primeira gravação. */
    version: z.number().int().min(1).optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.enabled) return;
    if (!v.sendsFrom) ctx.addIssue({ code: 'custom', path: ['sendsFrom'], message: 'Informe o início do envio' });
    if (!v.soleSender)
      ctx.addIssue({ code: 'custom', path: ['soleSender'], message: 'Confirme que nenhum outro sistema vai enviar' });
  })
  .meta({ id: 'OfficialRecordSettingsUpdate' });
export type OfficialRecordSettingsUpdate = z.input<typeof OfficialRecordSettingsUpdateSchema>;

/** `POST /official-records/settings/:unitId/test`: autentica e lê a descrição do serviço. Não cria registro nenhum. */
export const OfficialRecordConnectionTestSchema = z
  .object({ ok: z.boolean(), message: z.string(), settings: OfficialRecordUnitSettingsSchema })
  .meta({ id: 'OfficialRecordConnectionTest' });
export type OfficialRecordConnectionTest = z.infer<typeof OfficialRecordConnectionTestSchema>;
