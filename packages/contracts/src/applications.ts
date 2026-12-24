import { z } from 'zod';
import { VaccineCardGroupSchema, VaccineRouteSchema } from './catalog.js';
import { StockLossReasonSchema } from './stock.js';
import { CNS_HINT_PATTERN, CnsSchema } from './br.js';
import {
  cleanMultilineText,
  cleanText,
  IsoDateTimeSchema,
  listOf,
  nullableFormField,
  PersonStampSchema,
  ReasonStampSchema,
  UuidSchema,
} from './common.js';

/**
 * M08 — Registro de aplicações (Etapa 5, contratos 0.8.0; ADR-0013). A aplicação consome o direito
 * de dose da venda (M05) e uma dose do lote (M04) numa transação só; é imutável e só se corrige por
 * estorno, feito por outra pessoa. Dado de saúde: nada em URL nem em log, leitura do histórico
 * auditada.
 */

// ---------------------------------------------------------------- registro profissional

/** Conselho profissional do vacinador. A aplicação exige o registro preenchido. */
export const ProfessionalCouncilSchema = z.enum(['COREN', 'CRM', 'CRF']).meta({ id: 'ProfessionalCouncil' });
export type ProfessionalCouncil = z.infer<typeof ProfessionalCouncilSchema>;

const UF_PATTERN = /^(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$/;

export const ProfessionalRegistrySchema = z
  .object({
    council: ProfessionalCouncilSchema,
    number: z
      .string()
      .trim()
      .regex(/^[0-9A-Za-z.-]{3,20}$/, 'Número do registro inválido'),
    uf: z.string().trim().toUpperCase().regex(UF_PATTERN, 'UF inválida'),
  })
  .meta({ id: 'ProfessionalRegistry' });
export type ProfessionalRegistry = z.infer<typeof ProfessionalRegistrySchema>;

/**
 * Registro de ENTRADA (0.22.0, envio à RNDS): o conselho e o **CNS do vacinador**, que a RNDS exige no
 * Registro de Imunobiológico Administrado (o profissional lotado no CNES da unidade). `cns` ausente
 * mantém o atual (a tela que só conhece o conselho não o apaga); `null` ou vazio remove.
 */
export const ProfessionalRegistryInputSchema = ProfessionalRegistrySchema.extend({
  cns: nullableFormField(CnsSchema).optional(),
}).meta({ id: 'ProfessionalRegistryInput' });
export type ProfessionalRegistryInput = z.input<typeof ProfessionalRegistryInputSchema>;

/** `PUT /users/:id/professional-registry` (`admin.users.manage`); `null` remove o registro (com o CNS). */
export const ProfessionalRegistryUpdateRequestSchema = z
  .object({ registry: ProfessionalRegistryInputSchema.nullable() })
  .meta({ id: 'ProfessionalRegistryUpdateRequest' });
export type ProfessionalRegistryUpdateRequest = z.input<typeof ProfessionalRegistryUpdateRequestSchema>;

/** Registro de SAÍDA: o CNS nunca volta inteiro, só a dica com os 2 últimos dígitos (`••• •••• •••• ••34`). */
export const ProfessionalRegistryDetailSchema = ProfessionalRegistrySchema.extend({
  cnsHint: z.string().regex(CNS_HINT_PATTERN).nullable(),
}).meta({ id: 'ProfessionalRegistryDetail' });
export type ProfessionalRegistryDetail = z.infer<typeof ProfessionalRegistryDetailSchema>;

/** `GET`/`PUT /users/:id/professional-registry`: o registro do usuário, ou `null`. */
export const ProfessionalRegistryViewSchema = z
  .object({ registry: ProfessionalRegistryDetailSchema.nullable() })
  .meta({ id: 'ProfessionalRegistryView' });
export type ProfessionalRegistryView = z.infer<typeof ProfessionalRegistryViewSchema>;

// ---------------------------------------------------------------- dose, via e local

/** Dose no esquema, nos códigos usados pelo Ministério da Saúde (D1… e reforços). */
export const APPLICATION_DOSES = ['D1', 'D2', 'D3', 'D4', 'D5', 'REF', 'REF2', 'DU', 'DA'] as const;
export const ApplicationDoseSchema = z.enum(APPLICATION_DOSES, { error: 'Selecione a dose' });
export type ApplicationDose = z.infer<typeof ApplicationDoseSchema>;
export const APPLICATION_DOSE_LABELS: Record<ApplicationDose, string> = {
  D1: '1ª dose',
  D2: '2ª dose',
  D3: '3ª dose',
  D4: '4ª dose',
  D5: '5ª dose',
  REF: 'Reforço',
  REF2: '2º reforço',
  DU: 'Dose única',
  DA: 'Dose anual',
};

/** Local anatômico da aplicação. */
export const APPLICATION_SITES = [
  'left_deltoid',
  'right_deltoid',
  'left_vastus_lateralis',
  'right_vastus_lateralis',
  'left_ventrogluteal',
  'right_ventrogluteal',
  'left_arm',
  'right_arm',
  'mouth',
  'nose',
] as const;
export const ApplicationSiteSchema = z.enum(APPLICATION_SITES, { error: 'Selecione o local da aplicação' });
export type ApplicationSite = z.infer<typeof ApplicationSiteSchema>;
export const APPLICATION_SITE_LABELS: Record<ApplicationSite, string> = {
  left_deltoid: 'Deltoide esquerdo',
  right_deltoid: 'Deltoide direito',
  left_vastus_lateralis: 'Vasto lateral da coxa esquerda',
  right_vastus_lateralis: 'Vasto lateral da coxa direita',
  left_ventrogluteal: 'Ventroglútea esquerda',
  right_ventrogluteal: 'Ventroglútea direita',
  left_arm: 'Braço esquerdo (região do deltoide, intradérmica ou subcutânea)',
  right_arm: 'Braço direito (região do deltoide, intradérmica ou subcutânea)',
  mouth: 'Boca (oral)',
  nose: 'Narina (intranasal)',
};

// ---------------------------------------------------------------- triagem

export const ScreeningAnswerSchema = z.enum(['yes', 'no'], { error: 'Responda sim ou não' });
export type ScreeningAnswer = z.infer<typeof ScreeningAnswerSchema>;

/**
 * Pergunta da triagem pré-vacinal (lista inicial "a validar pelo RT", D2). `riskAnswer` é a resposta
 * que pede atenção; `blocking` impede aplicar com ela (senão, pede confirmação com motivo).
 */
export const ScreeningQuestionSchema = z
  .object({
    id: UuidSchema,
    text: z.string(),
    riskAnswer: ScreeningAnswerSchema,
    blocking: z.boolean(),
    position: z.number().int().min(1),
  })
  .meta({ id: 'ScreeningQuestion' });
export type ScreeningQuestion = z.infer<typeof ScreeningQuestionSchema>;

/** `GET /applications/screening` (`applications.write`): as perguntas em vigor, com a versão. */
export const ScreeningQuestionnaireSchema = z
  .object({ version: z.number().int().min(1), questions: z.array(ScreeningQuestionSchema) })
  .meta({ id: 'ScreeningQuestionnaire' });
export type ScreeningQuestionnaire = z.infer<typeof ScreeningQuestionnaireSchema>;

// ---------------------------------------------------------------- opções da aplicação

/** Lote disponível para a vacina na unidade, na ordem FEFO (o primeiro é o sugerido). */
export const ApplicationLotOptionSchema = z
  .object({
    lotId: UuidSchema,
    lotNumber: z.string(),
    expiresOn: z.iso.date(),
    productId: UuidSchema,
    tradeName: z.string(),
    manufacturer: z.string(),
    availableDoses: z.number().int().min(1),
    /**
     * (0.13.0, ADR-0018) O lote reservado para esta dose pelo agendamento: vem primeiro e conta a dose reservada
     * em `availableDoses`. Aplicar em outro lote libera a reserva. A API sempre envia (padrão `false` só para quem
     * monta a opção sem agenda, como os mocks).
     */
    reserved: z.boolean().default(false),
    /**
     * (0.40.0, ADR-0038) O frasco multidose aberto e não vencido deste lote na unidade: a próxima dose sai dele. O lote
     * com frasco aberto vem primeiro, porque é o que vence antes. Nulo sem frasco aberto (padrão para os mocks).
     */
    openVial: z
      .object({ remainingDoses: z.number().int().min(1), expiresAt: IsoDateTimeSchema })
      .nullable()
      .default(null),
  })
  .meta({ id: 'ApplicationLotOption' });
export type ApplicationLotOption = z.infer<typeof ApplicationLotOptionSchema>;

/** Consulta das opções: o direito de dose e a unidade onde será aplicado. */
export const ApplicationOptionsQuerySchema = z.object({
  unitId: z.uuid({ error: 'Selecione a unidade' }),
  entitlementId: z.uuid({ error: 'Selecione a dose' }),
});
export type ApplicationOptionsQuery = z.input<typeof ApplicationOptionsQuerySchema>;

/**
 * (0.37.0) Responsável que pode acompanhar o menor na aplicação: vínculo ativo e pessoa ativa. Só o id da pessoa
 * (o `guardianId` da aplicação) e o nome de exibição: quem aplica não lê a ficha do paciente (LGPD, mínimo necessário).
 */
export const ApplicationGuardianOptionSchema = z
  .object({ id: UuidSchema, displayName: z.string() })
  .meta({ id: 'ApplicationGuardianOption' });
export type ApplicationGuardianOption = z.infer<typeof ApplicationGuardianOptionSchema>;

/**
 * `GET /applications/options?unitId=&entitlementId=` (`applications.write` na unidade): o que a tela
 * precisa para aplicar aquele direito de dose.
 * - (0.37.0) `patient.guardians`: os responsáveis ativos do menor (vazio para adulto), na ordem do cadastro. A API
 *   sempre envia; opcional no esquema só para os dados fictícios do web.
 */
export const ApplicationOptionsSchema = z
  .object({
    entitlementId: UuidSchema,
    patient: z.object({
      personId: UuidSchema,
      name: z.string(),
      isMinor: z.boolean(),
      guardians: z.array(ApplicationGuardianOptionSchema).optional(),
    }),
    vaccine: z.object({ id: UuidSchema, name: z.string(), route: VaccineRouteSchema }),
    lots: z.array(ApplicationLotOptionSchema),
    /**
     * (0.90.0, ADR-0068) Lotes que não servem para aplicar agora, porque o que resta deles está num frasco aberto já
     * vencido, mas de onde pode ter saído uma dose aplicada antes: só valem com `appliedAt` anterior a
     * `openVial.expiresAt`. Fora da ordem FEFO, sem motivo a informar.
     */
    lateLots: z.array(ApplicationLotOptionSchema).optional(),
    /** Sem lote elegível, causas encontradas na unidade, sem quantidades ou dados de terceiros. */
    rndsMissing: z.array(z.string()).optional(),
    /** (0.88.0, ADR-0066) O que a tela já pode preencher, e a pergunta que só a BCG tem. */
    ria: z.object({ maternalNotApplicable: z.boolean(), leprosyContact: z.boolean() }).optional(),
    lotUnavailability: z
      .array(z.enum(['empty', 'pending', 'reserved', 'blocked', 'recalled', 'expired', 'expired_vial']))
      .optional(),
    screening: ScreeningQuestionnaireSchema,
    /** Doses desta vacina já aplicadas na pessoa (para sugerir a próxima). */
    previousDoses: z.array(z.object({ dose: ApplicationDoseSchema, appliedAt: IsoDateTimeSchema })),
  })
  .meta({ id: 'ApplicationOptions' });
export type ApplicationOptions = z.infer<typeof ApplicationOptionsSchema>;

// ---------------------------------------------------------------- aplicar

const reasonText = cleanText(3, 300);

// RIA-R 1.0.0, ValueSet BRGrupoAtendimento, códigos ativos para registro original.
// A opção 00 é de origem sem registro, nunca sugerida para uma nova aplicação.
export const RNDS_GROUP_CODES: readonly string[] = [
  '000101',
  '000103',
  '000104',
  '000105',
  '000107',
  '000109',
  '000110',
  '000115',
  '000116',
  '000117',
  '000118',
  '000119',
  '000120',
  '000121',
  '000122',
  '000123',
  '000210',
  '000302',
  '000401',
  '000402',
  '000403',
  '000501',
  '000502',
  '000503',
  '000504',
  '000505',
  '000506',
  '000507',
  '000601',
  '000602',
  '000703',
  '000704',
  '000801',
  '000802',
  '000901',
  '000902',
  '000903',
  '000904',
  '000905',
  '000906',
  '000907',
  '000908',
  '000909',
  '000910',
  '000911',
  '000912',
  '000913',
  '000914',
  '000915',
  '000916',
  '000917',
  '000918',
  '000919',
  '000920',
  '000921',
  '000922',
  '000923',
  '000924',
  '000925',
  '000926',
  '000927',
  '000928',
  '000929',
  '000930',
  '000931',
  '000932',
  '000933',
  '001001',
  '001002',
  '001003',
  '001004',
  '001005',
  '001006',
  '001101',
  '001102',
  '001201',
  '001301',
  '001401',
  '001501',
  '001502',
  '001601',
  '001701',
  '001801',
  '001901',
  '002001',
  '002101',
  '002201',
];
export const RiaClinicalContextSchema = z.object({
  group: z.string().refine((v) => RNDS_GROUP_CODES.includes(v), 'Use o código ativo do grupo de atendimento da RNDS'),
  maternal: z.enum(['1', '2', '3']),
  /** (0.88.0, ADR-0066) Contato com hanseníase: o perfil oficial só o exige na BCG. */
  leprosyContact: z.boolean().optional(),
});
export type RiaClinicalContext = z.infer<typeof RiaClinicalContextSchema>;

/** Contexto ausente, preenchido uma única vez pelo responsável pela aplicação. */
export const RiaContextCompletionSchema = z
  .object({
    unitId: UuidSchema,
    ria: RiaClinicalContextSchema,
    reason: cleanText(10, 300),
  })
  .meta({ id: 'RiaContextCompletion' });
export type RiaContextCompletion = z.infer<typeof RiaContextCompletionSchema>;

/**
 * `POST /applications` (`applications.write` na unidade, `Idempotency-Key`). O horário é o do
 * servidor, no fuso da unidade.
 * - `screening`: uma resposta por pergunta da versão informada (`application.screening_outdated`
 *   se a versão mudou);
 * - `riskConfirmation`: obrigatória quando alguma resposta é de risco e não bloqueia;
 * - `lotReason`: obrigatória quando o lote não é o primeiro do FEFO;
 * - `guardianId`: o responsável presente, obrigatório para menor de idade (`application.guardian_required`). (0.37.0)
 *   Informado, precisa ser um dos responsáveis ativos da pessoa (`ApplicationOptions.patient.guardians`): para o menor,
 *   `application.guardian_required`; para o adulto, `validation_failed` no campo.
 */
export const ApplicationCreateRequestSchema = z
  .object({
    unitId: z.uuid({ error: 'Selecione a unidade' }),
    entitlementId: UuidSchema,
    lotId: UuidSchema,
    dose: ApplicationDoseSchema,
    route: VaccineRouteSchema,
    site: ApplicationSiteSchema,
    screeningVersion: z.number().int().min(1),
    screening: z
      .array(z.object({ questionId: UuidSchema, answer: ScreeningAnswerSchema }))
      .min(1, 'Responda a triagem')
      .max(50),
    riskConfirmation: nullableFormField(reasonText).default(null),
    lotReason: nullableFormField(reasonText).default(null),
    /** Conferência do rótulo no fluxo profissional. Clientes anteriores informam apenas o id do lote. */
    verifiedLot: z.object({ lotNumber: z.string().min(1).max(200), expiresOn: z.iso.date() }).optional(),
    guardianId: UuidSchema.nullable().default(null),
    ria: RiaClinicalContextSchema.optional(),
    /**
     * (0.90.0, ADR-0068) A hora em que a dose foi aplicada. Ausente, vale a do servidor. Mais de 15 minutos atrás: motivo,
     * `applications.reverse` e até 7 dias.
     */
    appliedAt: IsoDateTimeSchema.optional(),
    backdateReason: nullableFormField(reasonText).default(null),
    /** (0.90.0) Observações do atendimento e orientações dadas à pessoa (guardadas cifradas). */
    notes: nullableFormField(cleanMultilineText(3, 2000)).default(null),
    guidance: nullableFormField(cleanMultilineText(3, 2000)).default(null),
    /**
     * (0.97.0, ADR-0074) O atendimento em que a dose foi aplicada. A API confere que ele está em andamento, é da mesma pessoa e
     * unidade, e está com quem registra. Ausente, como antes.
     */
    appointmentId: UuidSchema.nullable().default(null),
  })
  .meta({ id: 'ApplicationCreateRequest' });
export type ApplicationCreateRequest = z.input<typeof ApplicationCreateRequestSchema>;

/** `POST /applications/:id/reversal` (`applications.reverse`): por outra pessoa, com motivo. */
export const ApplicationReversalRequestSchema = z
  .object({
    reason: reasonText,
    /**
     * (0.19.1, M09 C-26) Produto descartado sem aplicação (lançamento feito por engano): a pessoa recupera a dose
     * contratada e o lote registra a perda física com este motivo, no lugar de a dose voltar ao estoque.
     */
    lossReason: StockLossReasonSchema.optional(),
    /**
     * (0.90.0, ADR-0068) O que houve com a dose física: `returned` (não usada, volta ao disponível), `discarded` (perda, com
     * `lossReason`) ou `quarantine` (usada em outra pessoa ou em dúvida: fica bloqueada para avaliação no Estoque).
     * Ausente: com `lossReason`, descarte; sem, a dose volta ao disponível, como antes.
     */
    doseOutcome: z.enum(['returned', 'discarded', 'quarantine'], { error: 'Diga o que houve com a dose' }).optional(),
  })
  .refine((v) => v.doseOutcome === undefined || (v.doseOutcome === 'discarded') === (v.lossReason !== undefined), {
    path: ['lossReason'],
    message: 'Informe o motivo do descarte',
  })
  .meta({ id: 'ApplicationReversalRequest' });
export type ApplicationReversalRequest = z.input<typeof ApplicationReversalRequestSchema>;

// ---------------------------------------------------------------- leitura

export const APPLICATION_ORIGIN_KINDS = ['package', 'single'] as const;
export const APPLICATION_ORIGIN_LABELS: Record<(typeof APPLICATION_ORIGIN_KINDS)[number], string> = {
  package: 'Pacote',
  single: 'Avulsa',
};
export const ApplicationOriginSchema = z
  .object({ kind: z.enum(APPLICATION_ORIGIN_KINDS), packageName: z.string().nullable() })
  .meta({ id: 'ApplicationOrigin' });
export type ApplicationOrigin = z.infer<typeof ApplicationOriginSchema>;

// ---------------------------------------------------------------- (0.19.3, M09 C-27b) envio oficial à RNDS

export const OFFICIAL_RECORD_STATUSES = ['pending', 'processing', 'confirmed', 'error', 'skipped'] as const;
export const OfficialRecordStatusSchema = z.enum(OFFICIAL_RECORD_STATUSES);
export type OfficialRecordStatus = z.infer<typeof OfficialRecordStatusSchema>;
export const OFFICIAL_RECORD_STATUS_LABELS: Record<OfficialRecordStatus, string> = {
  pending: 'Aguardando envio',
  processing: 'Enviando',
  confirmed: 'Envio confirmado',
  error: 'Erro no envio',
  skipped: 'Não enviada (estornada antes do envio)',
};
export const OFFICIAL_RECORD_ENVIRONMENTS = ['simulated', 'homologation', 'production'] as const;
export const OfficialRecordEnvironmentSchema = z.enum(OFFICIAL_RECORD_ENVIRONMENTS);
export type OfficialRecordEnvironment = z.infer<typeof OfficialRecordEnvironmentSchema>;

/** (0.88.0, ADR-0066) Por que uma linha `skipped` não segue: registrada por outra via, ou mantida depois do estorno. */
export const OfficialRecordResolutionSchema = z.enum(['external', 'kept']);
export type OfficialRecordResolution = z.infer<typeof OfficialRecordResolutionSchema>;

const OfficialSendSchema = z.object({
  status: OfficialRecordStatusSchema,
  resolution: OfficialRecordResolutionSchema.nullable().optional(),
  /** (0.88.0) O estorno de dose já confirmada espera a decisão de uma pessoa: nada sai sozinho. */
  awaitingDecision: z.boolean().optional(),
  /** Ambiente do transmissor que respondeu; `simulated` não tem valor oficial. */
  environment: OfficialRecordEnvironmentSchema.nullable(),
  /** Identificador devolvido pelo transmissor (só com `confirmed`). */
  externalId: z.string().nullable(),
  attempts: z.number().int().min(0),
  /** O último erro devolvido (código e mensagem do transmissor), mesmo depois de reprocessar. */
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  confirmedAt: IsoDateTimeSchema.nullable(),
  updatedAt: IsoDateTimeSchema,
});

/**
 * Situação do registro da aplicação na RNDS (ADR-0013, fila `rnds_outbox`): o envio do registro e, depois de um
 * estorno, o do cancelamento. Nulo nas aplicações anteriores à fila.
 */
export const ApplicationOfficialRecordSchema = OfficialSendSchema.extend({
  contextPending: z.boolean().optional(),
  cancellation: OfficialSendSchema.nullable(),
  /** (0.88.0) A retificação da dose aceita (uma por registro, regra da RNDS). */
  replacement: OfficialSendSchema.nullable().optional(),
}).meta({ id: 'ApplicationOfficialRecord' });
export type ApplicationOfficialRecord = z.infer<typeof ApplicationOfficialRecordSchema>;

/**
 * Rótulo da situação para a tela. "Envio confirmado" só aparece com a confirmação de um ambiente real; a do transmissor
 * simulado diz que é simulação, sem valor oficial.
 */
export const officialRecordLabel = (
  r: Pick<ApplicationOfficialRecord, 'status' | 'environment' | 'resolution' | 'awaitingDecision'>,
): string => {
  if (r.status === 'confirmed' && r.environment === 'simulated') return 'Envio simulado (sem valor oficial)';
  if (r.status === 'confirmed' && r.environment === 'homologation')
    return 'Confirmado em homologação (sem valor oficial)';
  if (r.resolution === 'external') return 'Registrada por outra via';
  if (r.resolution === 'kept') return 'Mantida na RNDS';
  if (r.awaitingDecision) return 'Aguardando decisão sobre a exclusão';
  return OFFICIAL_RECORD_STATUS_LABELS[r.status];
};

export const VaccineApplicationSchema = z
  .object({
    id: UuidSchema,
    patient: z.object({ personId: UuidSchema, name: z.string() }),
    guardian: z.object({ personId: UuidSchema, name: z.string() }).nullable(),
    unit: z.object({ id: UuidSchema, name: z.string() }),
    /** `cardGroup`: a linha do cartão de vacinas (0.9.0, `placeOnVaccinationCard`). */
    vaccine: z.object({ id: UuidSchema, name: z.string(), cardGroup: VaccineCardGroupSchema.nullable() }),
    product: z.object({ id: UuidSchema, tradeName: z.string(), manufacturer: z.string() }),
    lot: z.object({ id: UuidSchema, number: z.string(), expiresOn: z.iso.date() }),
    dose: ApplicationDoseSchema,
    route: VaccineRouteSchema,
    site: ApplicationSiteSchema,
    applied: PersonStampSchema,
    vaccinatorRegistry: ProfessionalRegistrySchema,
    entitlementId: UuidSchema,
    saleNumber: z.number().int().min(1),
    screeningVersion: z.number().int().min(1),
    /** Respostas de risco confirmadas e lote fora do FEFO (sem o texto do motivo). */
    alerts: z.array(z.enum(['screening_risk', 'lot_outside_fefo'])),
    reversed: ReasonStampSchema.nullable(),
    /** (0.19.1) Estorno com o produto descartado: a perda física ficou registrada no lote. */
    productDiscarded: z.boolean(),
    /** (0.19.1, M09) Origem da dose: pacote (com o nome) ou venda avulsa. */
    origin: ApplicationOriginSchema,
    /** (0.19.3, M09 C-27b) O envio oficial à RNDS (`POST /applications/:id/official-record/retry` reprocessa o erro). */
    officialRecord: ApplicationOfficialRecordSchema.nullable(),
  })
  .meta({ id: 'VaccineApplication' });
export type VaccineApplication = z.infer<typeof VaccineApplicationSchema>;

/**
 * `GET /patients/:id/applications` (`applications.read`): histórico da pessoa na rede, do mais
 * recente ao mais antigo, com as estornadas. Leitura auditada (`application.history_viewed`).
 */
export const VaccineApplicationListSchema = listOf(VaccineApplicationSchema).meta({ id: 'VaccineApplicationList' });
export type VaccineApplicationList = z.infer<typeof VaccineApplicationListSchema>;

// ---------------------------------------------------------------- (0.19.1, M09 C-26) pacientes por lote

/**
 * `GET /applications/by-lot?lotId=` (`applications.read`): as pessoas vacinadas com o lote, nas unidades em que quem lê
 * tem `applications.read`, da mais recente à mais antiga, com as estornadas. Leitura auditada
 * (`application.lot_patients_viewed`).
 */
export const ApplicationLotQuerySchema = z.object({ lotId: z.uuid({ error: 'Selecione o lote' }) });
export type ApplicationLotQuery = z.input<typeof ApplicationLotQuerySchema>;

export const ApplicationLotPatientSchema = z
  .object({
    applicationId: UuidSchema,
    patient: z.object({ personId: UuidSchema, name: z.string() }),
    unit: z.object({ id: UuidSchema, name: z.string() }),
    vaccineName: z.string(),
    dose: ApplicationDoseSchema,
    appliedAt: IsoDateTimeSchema,
    reversed: z.boolean(),
    origin: ApplicationOriginSchema,
  })
  .meta({ id: 'ApplicationLotPatient' });
export type ApplicationLotPatient = z.infer<typeof ApplicationLotPatientSchema>;

export const ApplicationLotPatientListSchema = z
  .object({
    lot: z.object({
      id: UuidSchema,
      number: z.string(),
      expiresOn: z.iso.date(),
      productName: z.string(),
      manufacturer: z.string(),
    }),
    items: z.array(ApplicationLotPatientSchema),
  })
  .meta({ id: 'ApplicationLotPatientList' });
export type ApplicationLotPatientList = z.infer<typeof ApplicationLotPatientListSchema>;
