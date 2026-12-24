import { z } from 'zod';
import {
  APPLICATION_ORIGIN_KINDS,
  ApplicationDoseSchema,
  ApplicationLotOptionSchema,
  ApplicationOriginSchema,
  ApplicationSiteSchema,
  OfficialRecordEnvironmentSchema,
  OfficialRecordStatusSchema,
  ProfessionalCouncilSchema,
  ProfessionalRegistrySchema,
  VaccineApplicationSchema,
} from './applications.js';
import {
  cleanMultilineText,
  cleanText,
  CursorSchema,
  IsoDateTimeSchema,
  limitSchema,
  nullableFormField,
  PersonStampSchema,
  searchText,
  UuidSchema,
} from './common.js';
import { SalePaymentStatusSchema } from './sales.js';

/**
 * Central de Vacinação (0.90.0, ADR-0068), no lugar da tela Aplicações. A fila mostra cada dose contratada uma vez, com
 * as situações clínica, financeira, da agenda e do envio separadas. A busca por pessoa vai sempre no corpo do pedido, e
 * abrir ou consultar nunca registra aplicação nem mexe no estoque.
 */

// ---------------------------------------------------------------- pessoa

/** Código curto da pessoa, para conferir homônimos sem mostrar CPF: os 8 últimos caracteres do identificador. */
export const patientCode = (personId: string): string => personId.replaceAll('-', '').slice(-8).toUpperCase();
const PATIENT_CODE = /^[0-9A-F]{8}$/;

export const VaccinationPersonSchema = z
  .object({
    personId: UuidSchema,
    name: z.string(),
    birthDate: z.iso.date().nullable(),
    code: z.string().regex(PATIENT_CODE),
  })
  .meta({ id: 'VaccinationPerson' });
export type VaccinationPerson = z.infer<typeof VaccinationPersonSchema>;

const UnitRefSchema = z.object({ id: UuidSchema, name: z.string() });
const VaccineRefSchema = z.object({ id: UuidSchema, name: z.string() });

// ---------------------------------------------------------------- fila

/**
 * Atalhos da fila. "Agendadas" (com horário) e "Pendentes" (sem horário) somam "Todas em aberto". "Reservadas" são as
 * agendadas que já têm lote separado: aparecem também em "Agendadas", e os números não se somam.
 */
export const VACCINATION_QUEUE_STATUSES = ['open', 'reserved', 'scheduled', 'unscheduled'] as const;
export const VaccinationQueueStatusSchema = z.enum(VACCINATION_QUEUE_STATUSES);
export type VaccinationQueueStatus = z.infer<typeof VaccinationQueueStatusSchema>;
export const VACCINATION_QUEUE_STATUS_LABELS: Record<VaccinationQueueStatus, string> = {
  open: 'Todas em aberto',
  reserved: 'Reservadas',
  scheduled: 'Agendadas',
  unscheduled: 'Pendentes',
};

export const VACCINATION_QUEUE_PERIODS = ['today', 'previous', 'undated', 'next', 'all'] as const;
export const VaccinationQueuePeriodSchema = z.enum([...VACCINATION_QUEUE_PERIODS, 'range']);
export type VaccinationQueuePeriod = z.infer<typeof VaccinationQueuePeriodSchema>;
export const VACCINATION_QUEUE_PERIOD_LABELS: Record<VaccinationQueuePeriod, string> = {
  today: 'Hoje',
  previous: 'Dias anteriores',
  undated: 'Sem data',
  next: 'Próximos dias',
  all: 'Todas as datas',
  range: 'Escolher período',
};

/** Os recortes dos indicadores que não são só um filtro. */
export const VACCINATION_QUEUE_FOCUSES = ['waiting', 'overdue'] as const;
export const VaccinationQueueFocusSchema = z.enum(VACCINATION_QUEUE_FOCUSES);
export type VaccinationQueueFocus = z.infer<typeof VaccinationQueueFocusSchema>;

export const VACCINATION_PAYMENT_FILTERS = ['paid', 'partial', 'unpaid'] as const;
export const VaccinationPaymentFilterSchema = z.enum(VACCINATION_PAYMENT_FILTERS);
export type VaccinationPaymentFilter = z.infer<typeof VaccinationPaymentFilterSchema>;
export const VACCINATION_PAYMENT_FILTER_LABELS: Record<VaccinationPaymentFilter, string> = {
  paid: 'Paga',
  partial: 'Paga em parte',
  unpaid: 'Em aberto',
};

/** (0.97.0, ADR-0074) A origem da dose na sala: compra da pessoa, venda para empresa ou pacote. */
export const VACCINATION_ORIGINS = ['private', 'company', 'package'] as const;
export const VaccinationOriginSchema = z.enum(VACCINATION_ORIGINS);
export type VaccinationOrigin = z.infer<typeof VaccinationOriginSchema>;
export const VACCINATION_ORIGIN_LABELS: Record<VaccinationOrigin, string> = {
  private: 'Avulsa',
  company: 'Convênio',
  package: 'Pacote',
};

const search = searchText(100).default('');
/** `null`: todas as unidades em que quem consulta pode ver a Central. */
const unitScope = UuidSchema.nullable();

const rangeRule = (q: { from?: string | null; to?: string | null }): boolean => !q.from || !q.to || q.from <= q.to;
const RANGE_ERROR = { path: ['to'], message: 'A data final não pode ser anterior à inicial' };

export const VaccinationQueueRequestSchema = z
  .object({
    unitId: unitScope,
    status: VaccinationQueueStatusSchema.default('open'),
    period: VaccinationQueuePeriodSchema.default('today'),
    from: z.iso.date().nullable().default(null),
    to: z.iso.date().nullable().default(null),
    focus: VaccinationQueueFocusSchema.nullable().default(null),
    /** Nome, código da pessoa, número da venda ou CPF completo (o CPF só com `patients.read`). */
    search,
    personId: UuidSchema.nullable().default(null),
    entitlementId: UuidSchema.nullable().default(null),
    vaccineId: UuidSchema.nullable().default(null),
    /** O lote já reservado para a dose. */
    lot: searchText(60).default(''),
    /** `single` é tudo o que não é pacote; (0.97.0) `private` e `company` separam a compra da pessoa e a da empresa. */
    origin: z
      .enum([...APPLICATION_ORIGIN_KINDS, 'private', 'company'])
      .nullable()
      .default(null),
    /** Só com `sales.read`. "Paga" inclui a venda quitada que teve devolução de outra dose. */
    payment: VaccinationPaymentFilterSchema.nullable().default(null),
    cursor: CursorSchema.nullable().default(null),
    limit: limitSchema(25, 100),
  })
  .refine((q) => q.period !== 'range' || (q.from !== null && q.to !== null), {
    path: ['from'],
    message: 'Informe o começo e o fim do período',
  })
  .refine(rangeRule, RANGE_ERROR)
  .meta({ id: 'VaccinationQueueRequest' });
export type VaccinationQueueRequest = z.input<typeof VaccinationQueueRequestSchema>;
export type VaccinationQueueFilters = z.output<typeof VaccinationQueueRequestSchema>;

/** De onde vem a data da dose. */
export const VACCINATION_DAY_BASES = ['appointment', 'forecast', 'no_show', 'interval', 'sale'] as const;
export const VaccinationDayBasisSchema = z.enum(VACCINATION_DAY_BASES);
export type VaccinationDayBasis = z.infer<typeof VaccinationDayBasisSchema>;
export const VACCINATION_DAY_BASIS_LABELS: Record<VaccinationDayBasis, string> = {
  appointment: 'Horário marcado',
  forecast: 'Retorno validado',
  no_show: 'Faltou neste dia',
  interval: 'Intervalo do pacote',
  sale: 'Comprada para aplicar na hora',
};

/** Por que a dose está sem data. */
export const VACCINATION_UNDATED_REASONS = ['ready', 'after_previous', 'review'] as const;
export const VaccinationUndatedReasonSchema = z.enum(VACCINATION_UNDATED_REASONS);
export type VaccinationUndatedReason = z.infer<typeof VaccinationUndatedReasonSchema>;
export const VACCINATION_UNDATED_REASON_LABELS: Record<VaccinationUndatedReason, string> = {
  ready: 'Já pode ser agendada',
  after_previous: 'Depois da dose anterior',
  review: 'Data para o profissional definir',
};

/** O que impede a aplicação na unidade, com o que fazer. */
export const VACCINATION_BLOCK_CODES = [
  'no_person',
  'package_unpaid',
  'past_deadline',
  'other_company',
  'package_unit',
  'registry_missing',
  'guardian_missing',
  'lot_empty',
  'lot_pending',
  'lot_reserved',
  'lot_blocked',
  'lot_recalled',
  'lot_expired',
  'lot_expired_vial',
] as const;
export const VaccinationBlockCodeSchema = z.enum(VACCINATION_BLOCK_CODES);
export type VaccinationBlockCode = z.infer<typeof VaccinationBlockCodeSchema>;
export const VACCINATION_BLOCKS: Record<VaccinationBlockCode, { readonly title: string; readonly how: string }> = {
  no_person: {
    title: 'Falta dizer quem vai receber a dose',
    how: 'Escolha a pessoa na venda, em Vendas e Caixa.',
  },
  package_unpaid: {
    title: 'O pacote ainda não foi pago',
    how: 'Receba o pagamento em Vendas e Caixa. A dose é liberada na hora.',
  },
  past_deadline: {
    title: 'Passou o prazo de uso deste pacote',
    how: 'Fale com a gerência: o prazo é o da data da venda.',
  },
  other_company: {
    title: 'A venda é de outro CNPJ',
    how: 'Aplique na unidade que vendeu, ou peça à administração para ligar o acerto entre os CNPJs.',
  },
  package_unit: {
    title: 'O pacote não vale nesta unidade',
    how: 'Aplique numa das unidades autorizadas pelo pacote.',
  },
  registry_missing: {
    title: 'Falta o seu registro profissional',
    how: 'Peça à administração para cadastrar o seu conselho e número em Usuários.',
  },
  guardian_missing: {
    title: 'Falta um responsável no cadastro',
    how: 'A pessoa é menor de idade. Vincule o responsável na ficha antes de aplicar.',
  },
  lot_empty: {
    title: 'Sem doses desta vacina na unidade',
    how: 'Registre a entrada ou peça a transferência no Estoque.',
  },
  lot_pending: {
    title: 'O lote ainda não foi conferido',
    how: 'Termine a conferência da entrada no Estoque.',
  },
  lot_reserved: {
    title: 'As doses desta vacina estão reservadas',
    how: 'Veja no Estoque ou na Agenda quem tem a reserva.',
  },
  lot_blocked: {
    title: 'O lote está bloqueado ou em quarentena',
    how: 'Só o responsável libera, no Estoque.',
  },
  lot_recalled: {
    title: 'O lote está em recolhimento',
    how: 'Não use. Siga o recolhimento no Estoque.',
  },
  lot_expired: {
    title: 'O lote está vencido',
    how: 'Não use. Registre a perda no Estoque e escolha outro lote.',
  },
  lot_expired_vial: {
    title: 'O frasco aberto venceu',
    how: 'Descarte o frasco no Estoque antes de abrir outro.',
  },
};

export const VaccinationForecastStatusSchema = z.enum(['review', 'confirmed', 'done', 'superseded', 'cancelled']);
export type VaccinationForecastStatus = z.infer<typeof VaccinationForecastStatusSchema>;
export const VACCINATION_FORECAST_STATUS_LABELS: Record<VaccinationForecastStatus, string> = {
  review: 'Para revisão',
  confirmed: 'Validada',
  done: 'Aplicada',
  superseded: 'Substituída',
  cancelled: 'Cancelada',
};
export const VaccinationForecastBasisSchema = z.enum(['manual', 'package', 'schedule'], {
  error: 'Selecione o fundamento',
});
export type VaccinationForecastBasis = z.infer<typeof VaccinationForecastBasisSchema>;
export const VACCINATION_FORECAST_BASIS_LABELS: Record<VaccinationForecastBasis, string> = {
  manual: 'Definida pelo profissional',
  package: 'Intervalo do pacote contratado',
  schedule: 'Calendário de vacinação',
};

/** O saldo do pacote: as doses contratadas, uma vez cada. */
export const VaccinationPackageBalanceSchema = z.object({
  total: z.number().int().min(0),
  applied: z.number().int().min(0),
  open: z.number().int().min(0),
  cancelled: z.number().int().min(0),
});
export type VaccinationPackageBalance = z.infer<typeof VaccinationPackageBalanceSchema>;

const ACTIVE_APPOINTMENTS = ['scheduled', 'confirmed', 'arrived', 'in_service'] as const;

/** Uma dose contratada em aberto. O pagamento só vem para quem lê vendas. */
export const VaccinationDoseSchema = z
  .object({
    entitlementId: UuidSchema,
    /** Vazio na dose de empresa que ainda não tem a pessoa definida. */
    patient: VaccinationPersonSchema.nullable(),
    vaccine: VaccineRefSchema,
    /** A dose desta vacina na compra: 2 de 3. */
    number: z.number().int().min(1),
    count: z.number().int().min(1),
    origin: ApplicationOriginSchema,
    /** (0.97.0) */
    originKind: VaccinationOriginSchema.optional(),
    packageBalance: VaccinationPackageBalanceSchema.nullable(),
    /** A unidade em que a dose entra na fila: a do horário marcado ou, sem ele, a que vendeu. */
    unit: UnitRefSchema,
    soldUnit: UnitRefSchema,
    saleNumber: z.number().int().min(0),
    situation: z.enum(['unscheduled', 'scheduled', 'reserved']),
    appointment: z
      .object({ id: UuidSchema, startsAt: IsoDateTimeSchema, status: z.enum(ACTIVE_APPOINTMENTS) })
      .nullable(),
    reservedLot: z.string().nullable(),
    day: z.iso.date().nullable(),
    dayBasis: VaccinationDayBasisSchema.nullable(),
    undatedReason: VaccinationUndatedReasonSchema.nullable(),
    /** Chegou, está em atendimento ou comprou hoje para aplicar na hora. */
    waiting: z.boolean(),
    /** Retorno sem horário, com a data já passada. */
    overdue: z.boolean(),
    forecast: z
      .object({
        id: UuidSchema,
        status: z.enum(['review', 'confirmed']),
        dueOn: z.iso.date().nullable(),
        basis: VaccinationForecastBasisSchema,
      })
      .nullable(),
    usableUntil: z.iso.date().nullable(),
    /** O que já se sabe que impede a aplicação na unidade da fila. */
    block: VaccinationBlockCodeSchema.nullable(),
    payment: SalePaymentStatusSchema.nullable(),
  })
  .meta({ id: 'VaccinationDose' });
export type VaccinationDose = z.infer<typeof VaccinationDoseSchema>;

const StatusCountsSchema = z.object({
  open: z.number().int().min(0),
  reserved: z.number().int().min(0),
  scheduled: z.number().int().min(0),
  unscheduled: z.number().int().min(0),
});
export type VaccinationStatusCounts = z.infer<typeof StatusCountsSchema>;
const PeriodCountsSchema = z.object({
  today: z.number().int().min(0),
  previous: z.number().int().min(0),
  undated: z.number().int().min(0),
  next: z.number().int().min(0),
  all: z.number().int().min(0),
});
export type VaccinationPeriodCounts = z.infer<typeof PeriodCountsSchema>;

/**
 * `POST /vaccination-center/doses/query`: a fila. As contagens usam os mesmos filtros da lista, menos o próprio grupo:
 * as das situações ignoram a situação escolhida, e as dos períodos ignoram o período. Vêm só na primeira página.
 */
export const VaccinationQueuePageSchema = z
  .object({
    today: z.iso.date(),
    items: z.array(VaccinationDoseSchema),
    nextCursor: z.string().nullable(),
    counts: z.object({ status: StatusCountsSchema, period: PeriodCountsSchema }).nullable(),
    /** Na busca por pessoa: as doses em aberto dela que estão na fila de outra unidade, sem dado financeiro. */
    elsewhere: z.array(
      z.object({
        entitlementId: UuidSchema,
        patient: VaccinationPersonSchema,
        vaccine: VaccineRefSchema,
        unit: UnitRefSchema,
        /** Nulo: vale na unidade escolhida e pode ser aplicada nela. */
        block: VaccinationBlockCodeSchema.nullable(),
      }),
    ),
    /** Quem procura chegou ao limite de buscas por hora: a fila da unidade responde, e as outras não foram procuradas. */
    elsewhereLimited: z.boolean(),
  })
  .meta({ id: 'VaccinationQueuePage' });
export type VaccinationQueuePage = z.infer<typeof VaccinationQueuePageSchema>;

// ---------------------------------------------------------------- resumo

export const VaccinationSummaryRequestSchema = z
  .object({ unitId: unitScope })
  .meta({ id: 'VaccinationSummaryRequest' });
export type VaccinationSummaryRequest = z.input<typeof VaccinationSummaryRequestSchema>;

export const VaccinationUnitTotalsSchema = z.object({
  unit: UnitRefSchema,
  status: StatusCountsSchema,
  waiting: z.number().int().min(0),
  overdue: z.number().int().min(0),
  appliedToday: z.number().int().min(0).nullable(),
  /** Quem consulta pode registrar aplicação nesta unidade. */
  canApply: z.boolean(),
});
export type VaccinationUnitTotals = z.infer<typeof VaccinationUnitTotalsSchema>;

/**
 * `POST /vaccination-center/summary`. Cada número usa a regra da lista que ele abre. Vem nulo o que a pessoa não pode ver
 * em nenhuma das unidades. As pendências do DataSUS vêm do resumo da tela de Envios.
 */
export const VaccinationSummarySchema = z
  .object({
    asOf: IsoDateTimeSchema,
    today: z.iso.date(),
    unit: UnitRefSchema.nullable(),
    indicators: z.object({
      waiting: z.number().int().min(0),
      appliedToday: z.number().int().min(0).nullable(),
      paidNotApplied: z.number().int().min(0).nullable(),
      overdue: z.number().int().min(0),
    }),
    status: StatusCountsSchema,
    period: PeriodCountsSchema,
    /** Datas esperando a validação de um profissional. */
    forecastsToReview: z.number().int().min(0),
    openReactions: z.number().int().min(0).nullable(),
    reactionsToFollowUp: z.number().int().min(0).nullable(),
    units: z.array(VaccinationUnitTotalsSchema),
  })
  .meta({ id: 'VaccinationSummary' });
export type VaccinationSummary = z.infer<typeof VaccinationSummarySchema>;

// ---------------------------------------------------------------- conferência de uma dose

export const VaccinationHistoryEntrySchema = z.object({
  id: UuidSchema,
  source: z.enum(['application', 'external']),
  vaccineName: z.string(),
  dose: ApplicationDoseSchema,
  on: z.iso.date(),
  place: z.string(),
  lotNumber: z.string().nullable(),
  /** Da mesma vacina ou da mesma linha do cartão. */
  sameSeries: z.boolean(),
});
export type VaccinationHistoryEntry = z.infer<typeof VaccinationHistoryEntrySchema>;

export const VACCINATION_ALERT_KINDS = ['reaction', 'screening_risk', 'same_vaccine_recent'] as const;
export const VaccinationAlertSchema = z.object({
  kind: z.enum(VACCINATION_ALERT_KINDS),
  on: z.iso.date(),
  vaccineName: z.string(),
});
export type VaccinationAlert = z.infer<typeof VaccinationAlertSchema>;
export const VACCINATION_ALERT_LABELS: Record<(typeof VACCINATION_ALERT_KINDS)[number], string> = {
  reaction: 'Reação registrada',
  screening_risk: 'Aplicada com resposta de risco na triagem',
  same_vaccine_recent: 'Recebeu esta vacina há menos de 28 dias',
};

export const VACCINATION_TERM_STATUSES = ['not_required', 'not_sent', 'sent', 'signed', 'cancelled'] as const;
export const VaccinationTermStatusSchema = z.enum(VACCINATION_TERM_STATUSES);
export type VaccinationTermStatus = z.infer<typeof VaccinationTermStatusSchema>;
export const VACCINATION_TERM_STATUS_LABELS: Record<VaccinationTermStatus, string> = {
  not_required: 'Não se aplica',
  not_sent: 'Ainda não enviado para assinatura',
  sent: 'Enviado, esperando assinatura',
  signed: 'Assinado',
  cancelled: 'Cancelado',
};

/**
 * `GET /vaccination-center/doses/:id?unitId=` (`applications.write` na unidade, leitura auditada): tudo o que o painel
 * mostra antes de aplicar. Nunca falha por bloqueio: `blocks` diz o que impede e como resolver.
 */
export const VaccinationDoseContextQuerySchema = z.object({ unitId: UuidSchema });
export type VaccinationDoseContextQuery = z.input<typeof VaccinationDoseContextQuerySchema>;

export const VaccinationDoseContextSchema = z
  .object({
    dose: VaccinationDoseSchema,
    unit: UnitRefSchema,
    patient: VaccinationPersonSchema.extend({
      isMinor: z.boolean(),
      guardians: z.array(z.object({ id: UuidSchema, displayName: z.string() })),
    }).nullable(),
    alerts: z.array(VaccinationAlertSchema),
    sale: z.object({
      number: z.number().int().min(0),
      soldAt: IsoDateTimeSchema,
      /** Só com `sales.read` na unidade que vendeu. */
      buyer: z.string().nullable(),
      financialResponsible: z.string().nullable(),
      showsPeople: z.boolean(),
    }),
    term: VaccinationTermStatusSchema,
    history: z.array(VaccinationHistoryEntrySchema),
    blocks: z.array(VaccinationBlockCodeSchema),
    /** As outras doses em aberto da mesma pessoa que valem nesta unidade, para conferir em sequência. */
    siblings: z.array(
      z.object({
        entitlementId: UuidSchema,
        vaccineName: z.string(),
        number: z.number().int().min(1),
        count: z.number().int().min(1),
        day: z.iso.date().nullable(),
        waiting: z.boolean(),
        /** Do mesmo item da compra: é a sequência desta dose, e não a de outra venda da mesma vacina. */
        sameItem: z.boolean(),
      }),
    ),
    permissions: z.object({ backdate: z.boolean(), forecast: z.boolean() }),
  })
  .meta({ id: 'VaccinationDoseContext' });
export type VaccinationDoseContext = z.infer<typeof VaccinationDoseContextSchema>;

// ---------------------------------------------------------------- hora efetiva

/** Até aqui, a diferença entre a hora informada e a da gravação é ajuste normal. */
export const APPLICATION_TIME_TOLERANCE_MINUTES = 15;
/** Até quantos dias atrás um registro pode ser feito, com motivo e `applications.reverse`. */
export const APPLICATION_BACKDATE_MAX_DAYS = 7;

export const isBackdated = (appliedAt: string | Date, now: Date): boolean =>
  now.getTime() - new Date(appliedAt).getTime() > APPLICATION_TIME_TOLERANCE_MINUTES * 60_000;

// ---------------------------------------------------------------- histórico

export const VACCINATION_RECORD_STATUSES = ['valid', 'corrected', 'reversed'] as const;
export const VaccinationRecordStatusSchema = z.enum(VACCINATION_RECORD_STATUSES);
export type VaccinationRecordStatus = z.infer<typeof VaccinationRecordStatusSchema>;
export const VACCINATION_RECORD_STATUS_LABELS: Record<VaccinationRecordStatus, string> = {
  valid: 'Valendo',
  corrected: 'Substituída por correção',
  reversed: 'Estornada',
};

export const VaccinationHistoryRequestSchema = z
  .object({
    unitId: unitScope,
    from: z.iso.date().nullable().default(null),
    to: z.iso.date().nullable().default(null),
    status: VaccinationRecordStatusSchema.nullable().default('valid'),
    search,
    personId: UuidSchema.nullable().default(null),
    vaccineId: UuidSchema.nullable().default(null),
    lot: searchText(60).default(''),
    /** (0.97.0) Quem aplicou. */
    professionalId: UuidSchema.nullable().default(null),
    /** (0.97.0) `payment` só com `sales.read`. */
    origin: VaccinationOriginSchema.nullable().default(null),
    payment: VaccinationPaymentFilterSchema.nullable().default(null),
    cursor: CursorSchema.nullable().default(null),
    limit: limitSchema(25, 100),
  })
  .refine(rangeRule, RANGE_ERROR)
  .meta({ id: 'VaccinationHistoryRequest' });
export type VaccinationHistoryRequest = z.input<typeof VaccinationHistoryRequestSchema>;
export type VaccinationHistoryFilters = z.output<typeof VaccinationHistoryRequestSchema>;

export const VaccinationHistoryRowSchema = z
  .object({
    applicationId: UuidSchema,
    patient: VaccinationPersonSchema,
    vaccineName: z.string(),
    productName: z.string(),
    manufacturer: z.string(),
    lotNumber: z.string(),
    dose: ApplicationDoseSchema,
    appliedAt: IsoDateTimeSchema,
    vaccinatorName: z.string(),
    unit: UnitRefSchema,
    origin: ApplicationOriginSchema,
    status: VaccinationRecordStatusSchema,
    /** Este registro corrige outro. */
    correction: z.boolean(),
    /** A situação do envio, só para mostrar: quem cuida é a tela de Envios. */
    official: z
      .object({ status: OfficialRecordStatusSchema, environment: OfficialRecordEnvironmentSchema.nullable() })
      .nullable(),
    reactions: z.number().int().min(0),
  })
  .meta({ id: 'VaccinationHistoryRow' });
export type VaccinationHistoryRow = z.infer<typeof VaccinationHistoryRowSchema>;

/** `POST /vaccination-center/applications/query` (`applications.read`, leitura auditada). */
export const VaccinationHistoryPageSchema = z
  .object({
    today: z.iso.date(),
    items: z.array(VaccinationHistoryRowSchema),
    nextCursor: z.string().nullable(),
    total: z.number().int().min(0).nullable(),
  })
  .meta({ id: 'VaccinationHistoryPage' });
export type VaccinationHistoryPage = z.infer<typeof VaccinationHistoryPageSchema>;

// ---------------------------------------------------------------- reações

export const REACTION_SEVERITIES = ['unclassified', 'not_serious', 'serious'] as const;
export const ReactionSeveritySchema = z.enum(REACTION_SEVERITIES, { error: 'Selecione a gravidade' });
export type ReactionSeverity = z.infer<typeof ReactionSeveritySchema>;
export const REACTION_SEVERITY_LABELS: Record<ReactionSeverity, string> = {
  unclassified: 'A classificar',
  not_serious: 'Não grave',
  serious: 'Grave',
};
export const ReactionStatusSchema = z.enum(['open', 'closed']);
export type ReactionStatus = z.infer<typeof ReactionStatusSchema>;
export const REACTION_STATUS_LABELS: Record<ReactionStatus, string> = {
  open: 'Em acompanhamento',
  closed: 'Encerrada',
};
export const REACTION_NOTIFICATIONS = ['pending', 'notified', 'not_applicable'] as const;
export const ReactionNotificationSchema = z.enum(REACTION_NOTIFICATIONS, { error: 'Diga se já foi notificada' });
export type ReactionNotification = z.infer<typeof ReactionNotificationSchema>;
export const REACTION_NOTIFICATION_LABELS: Record<ReactionNotification, string> = {
  pending: 'Falta notificar no e-SUS Notifica',
  notified: 'Notificada no e-SUS Notifica',
  not_applicable: 'Não precisa notificar',
};
export const ReactionEntryKindSchema = z.enum(['report', 'follow_up', 'correction', 'closing', 'reopening']);
export type ReactionEntryKind = z.infer<typeof ReactionEntryKindSchema>;
export const REACTION_ENTRY_KIND_LABELS: Record<ReactionEntryKind, string> = {
  report: 'Relato inicial',
  follow_up: 'Acompanhamento',
  correction: 'Correção',
  closing: 'Encerramento',
  reopening: 'Reabertura',
};

const reactionText = cleanMultilineText(3, 4000);
const reactionState = {
  onsetAt: IsoDateTimeSchema,
  severity: ReactionSeveritySchema,
  followUpOn: z.iso.date().nullable().default(null),
  notification: ReactionNotificationSchema,
  notifiedOn: z.iso.date().nullable().default(null),
  notificationProtocol: nullableFormField(cleanText(1, 60)).default(null),
  description: reactionText,
  conduct: nullableFormField(reactionText).default(null),
};
const notifiedRule = (v: { notification: ReactionNotification; notifiedOn: string | null }): boolean =>
  (v.notification === 'notified') === (v.notifiedOn !== null);
const NOTIFIED_ERROR = { path: ['notifiedOn'], message: 'Informe o dia da notificação' };

/** `POST /vaccination-center/reactions` (`applications.write` na unidade da aplicação, `Idempotency-Key`). */
export const ReactionCreateRequestSchema = z
  .object({ applicationId: UuidSchema, ...reactionState })
  .refine(notifiedRule, NOTIFIED_ERROR)
  .meta({ id: 'ReactionCreateRequest' });
export type ReactionCreateRequest = z.input<typeof ReactionCreateRequestSchema>;

/** `POST /vaccination-center/reactions/:id/entries`: a situação inteira de agora. O que já foi anotado não muda. */
export const ReactionEntryRequestSchema = z
  .object({
    kind: z.enum(['follow_up', 'correction', 'closing', 'reopening']),
    /** A última anotação que a pessoa leu: outra depois dela pede para conferir de novo. */
    lastSeq: z.number().int().min(1),
    ...reactionState,
  })
  .refine(notifiedRule, NOTIFIED_ERROR)
  .refine((v) => v.kind !== 'closing' || v.followUpOn === null, {
    path: ['followUpOn'],
    message: 'O caso encerrado não tem próximo contato',
  })
  .meta({ id: 'ReactionEntryRequest' });
export type ReactionEntryRequest = z.input<typeof ReactionEntryRequestSchema>;

export const ReactionRowSchema = z
  .object({
    id: UuidSchema,
    applicationId: UuidSchema,
    patient: VaccinationPersonSchema,
    vaccineName: z.string(),
    lotNumber: z.string(),
    appliedAt: IsoDateTimeSchema,
    unit: UnitRefSchema,
    onsetAt: IsoDateTimeSchema,
    severity: ReactionSeveritySchema,
    status: ReactionStatusSchema,
    followUpOn: z.iso.date().nullable(),
    followUpLate: z.boolean(),
    notification: ReactionNotificationSchema,
    createdAt: IsoDateTimeSchema,
  })
  .meta({ id: 'ReactionRow' });
export type ReactionRow = z.infer<typeof ReactionRowSchema>;

export const ReactionQueryRequestSchema = z
  .object({
    unitId: unitScope,
    status: ReactionStatusSchema.nullable().default('open'),
    severity: ReactionSeveritySchema.nullable().default(null),
    /** Só as que têm o próximo contato para hoje ou atrasado. */
    followUpDue: z.boolean().default(false),
    from: z.iso.date().nullable().default(null),
    to: z.iso.date().nullable().default(null),
    search,
    lot: searchText(60).default(''),
    cursor: CursorSchema.nullable().default(null),
    limit: limitSchema(25, 100),
  })
  .refine(rangeRule, RANGE_ERROR)
  .meta({ id: 'ReactionQueryRequest' });
export type ReactionQueryRequest = z.input<typeof ReactionQueryRequestSchema>;
export type ReactionFilters = z.output<typeof ReactionQueryRequestSchema>;

export const ReactionPageSchema = z
  .object({
    today: z.iso.date(),
    items: z.array(ReactionRowSchema),
    nextCursor: z.string().nullable(),
    counts: z
      .object({
        open: z.number().int().min(0),
        closed: z.number().int().min(0),
        followUpDue: z.number().int().min(0),
        serious: z.number().int().min(0),
      })
      .nullable(),
  })
  .meta({ id: 'ReactionPage' });
export type ReactionPage = z.infer<typeof ReactionPageSchema>;

export const ReactionEntrySchema = z.object({
  seq: z.number().int().min(1),
  kind: ReactionEntryKindSchema,
  onsetAt: IsoDateTimeSchema,
  severity: ReactionSeveritySchema,
  status: ReactionStatusSchema,
  followUpOn: z.iso.date().nullable(),
  notification: ReactionNotificationSchema,
  notifiedOn: z.iso.date().nullable(),
  notificationProtocol: z.string().nullable(),
  /** Nulo para quem não pode ler o relato (só `applications.write` ou `applications.reverse` na unidade). */
  description: z.string().nullable(),
  conduct: z.string().nullable(),
  recorded: PersonStampSchema,
  registry: ProfessionalRegistrySchema,
});
export type ReactionEntry = z.infer<typeof ReactionEntrySchema>;

/** `GET /vaccination-center/reactions/:id` (`applications.read`, leitura auditada): do mais recente ao mais antigo. */
export const ReactionDetailSchema = ReactionRowSchema.extend({
  entries: z.array(ReactionEntrySchema).min(1),
  canReadText: z.boolean(),
  canWrite: z.boolean(),
}).meta({ id: 'ReactionDetail' });
export type ReactionDetail = z.infer<typeof ReactionDetailSchema>;

// ---------------------------------------------------------------- um registro por inteiro

export const VaccinationRecordChangeSchema = z.object({
  field: z.enum(['lot', 'product', 'dose', 'route', 'site', 'appliedAt']),
  before: z.string(),
  after: z.string(),
});
export type VaccinationRecordChange = z.infer<typeof VaccinationRecordChangeSchema>;

/**
 * `GET /vaccination-center/applications/:id` (`applications.read`, leitura auditada): o registro, os textos (só para quem
 * aplica ou corrige na unidade), as correções com o antes e o depois, e as reações.
 */
export const VaccinationRecordDetailSchema = z
  .object({
    application: VaccineApplicationSchema,
    patient: VaccinationPersonSchema,
    status: VaccinationRecordStatusSchema,
    recordedAt: IsoDateTimeSchema,
    backdated: z.boolean(),
    canReadText: z.boolean(),
    backdateReason: z.string().nullable(),
    notes: z.string().nullable(),
    guidance: z.string().nullable(),
    /** Da primeira à última, quando houve correção: o que mudou, quem corrigiu e por quê. */
    corrections: z.array(
      z.object({
        fromId: UuidSchema,
        toId: UuidSchema,
        by: PersonStampSchema,
        reason: z.string().nullable(),
        changes: z.array(VaccinationRecordChangeSchema),
      }),
    ),
    /** A que vale hoje, quando este registro foi substituído. */
    currentId: UuidSchema.nullable(),
    reactions: z.array(ReactionRowSchema),
    permissions: z.object({
      correct: z.boolean(),
      reverse: z.boolean(),
      react: z.boolean(),
      forecast: z.boolean(),
    }),
  })
  .meta({ id: 'VaccinationRecordDetail' });
export type VaccinationRecordDetail = z.infer<typeof VaccinationRecordDetailSchema>;

// ---------------------------------------------------------------- corrigir e estornar

/** O que houve com a dose física no estorno. */
export const REVERSAL_DOSE_OUTCOMES = ['returned', 'discarded', 'quarantine'] as const;
export const REVERSAL_DOSE_OUTCOME_LABELS: Record<(typeof REVERSAL_DOSE_OUTCOMES)[number], string> = {
  returned: 'Não foi usada e continuou conservada',
  discarded: 'Foi descartada',
  quarantine: 'Foi usada em outra pessoa, ou há dúvida',
};

/**
 * (0.95.0, ADR-0072) O que a correção faz com o registro oficial da dose. A tela mostra antes de gravar; quem corrige já tem
 * a permissão, o motivo e a confirmação que a retificação oficial exige.
 */
export const RECTIFICATION_OFFICIAL_EFFECTS = [
  'first_send',
  'replace',
  'checking',
  'already_replaced',
  'other_system',
  'before_start',
] as const;
export type RectificationOfficialEffect = (typeof RECTIFICATION_OFFICIAL_EFFECTS)[number];
export const RECTIFICATION_OFFICIAL_EFFECT_MESSAGES: Record<RectificationOfficialEffect, string> = {
  first_send: 'Este registro ainda não foi enviado ao DATASUS por aqui. Quando o envio acontecer, vai só o corrigido.',
  replace:
    'A RNDS já tem este registro. Ao gravar, a correção vai para lá como retificação oficial: o mesmo registro é atualizado, sem excluir nem duplicar a dose. A RNDS aceita uma retificação por registro.',
  checking:
    'O envio deste registro está em conferência na RNDS. A correção espera a resposta e segue sozinha. Se a RNDS já tiver usado a única retificação desta dose, uma pessoa decide em Envio ao DATASUS.',
  already_replaced:
    'A RNDS aceita uma retificação por registro, e a desta dose já foi usada. A correção vale no CRM, mas a RNDS continua com a versão anterior até uma pessoa decidir em Envio ao DATASUS.',
  other_system:
    'Esta dose foi registrada por outra via. Corrija também no sistema que a registrou: por aqui, nada sai sem a decisão de uma pessoa.',
  before_start:
    'A dose é anterior ao início do envio desta unidade. Confira o registro no sistema anterior: por aqui, nada sai sem a decisão de uma pessoa.',
};

/** `GET /applications/:id/rectification`: os lotes que podem ser o certo, inclusive o já registrado. */
export const RectificationOptionsSchema = z
  .object({
    current: z.object({ lotId: UuidSchema, lotNumber: z.string(), expiresOn: z.iso.date() }),
    lots: z.array(ApplicationLotOptionSchema),
    /** A venda ou o nascimento: a hora corrigida não pode ser anterior. */
    earliest: IsoDateTimeSchema,
    /** (0.95.0) O que acontece no envio ao DATASUS ao gravar; nulo quando a dose não tem envio. */
    officialEffect: z.enum(RECTIFICATION_OFFICIAL_EFFECTS).nullable(),
  })
  .meta({ id: 'RectificationOptions' });
export type RectificationOptions = z.infer<typeof RectificationOptionsSchema>;

/**
 * `POST /applications/:id/rectification` (`applications.reverse` na unidade, por outra pessoa, `Idempotency-Key`). A dose
 * foi aplicada, e o registro ficou errado: o original fica guardado como substituído, e nasce o certo. Trocar a pessoa, a
 * vacina ou o vacinador não é correção: é estorno e novo registro.
 */
export const ApplicationRectificationRequestSchema = z
  .object({
    lotId: UuidSchema,
    dose: ApplicationDoseSchema,
    site: ApplicationSiteSchema,
    appliedAt: IsoDateTimeSchema,
    reason: cleanText(10, 300),
  })
  .meta({ id: 'ApplicationRectificationRequest' });
export type ApplicationRectificationRequest = z.input<typeof ApplicationRectificationRequestSchema>;

// ---------------------------------------------------------------- comprovante e etiqueta

export const VaccinationDocumentRequestSchema = z
  .object({ kind: z.enum(['receipt', 'label']) })
  .meta({ id: 'VaccinationDocumentRequest' });
export type VaccinationDocumentRequest = z.input<typeof VaccinationDocumentRequestSchema>;

/**
 * `POST /vaccination-center/applications/:id/document` (`applications.read`, auditado): os dados do comprovante e da
 * etiqueta. Emitir de novo não registra aplicação nem mexe no estoque.
 */
export const VaccinationDocumentSchema = z
  .object({
    application: VaccineApplicationSchema,
    patient: VaccinationPersonSchema,
    unit: z.object({ name: z.string(), legalName: z.string(), cnpj: z.string(), address: z.string().nullable() }),
    guidance: z.string().nullable(),
    nextDue: z.object({ on: z.iso.date(), vaccineName: z.string() }).nullable(),
    issuedAt: IsoDateTimeSchema,
    issuedBy: z.string(),
  })
  .meta({ id: 'VaccinationDocument' });
export type VaccinationDocument = z.infer<typeof VaccinationDocumentSchema>;

// ---------------------------------------------------------------- aprazamento

export const VaccinationForecastSchema = z
  .object({
    id: UuidSchema,
    unit: UnitRefSchema,
    vaccine: VaccineRefSchema,
    entitlementId: UuidSchema.nullable(),
    dose: ApplicationDoseSchema.nullable(),
    dueOn: z.iso.date().nullable(),
    basis: VaccinationForecastBasisSchema,
    ruleVersion: z.string().nullable(),
    status: VaccinationForecastStatusSchema,
    /** Só para quem aplica na unidade. */
    note: z.string().nullable(),
    created: PersonStampSchema,
    confirmed: PersonStampSchema.extend({
      council: ProfessionalCouncilSchema,
      number: z.string(),
      uf: z.string(),
    }).nullable(),
    ended: PersonStampSchema.extend({ note: z.string().nullable() }).nullable(),
  })
  .meta({ id: 'VaccinationForecast' });
export type VaccinationForecast = z.infer<typeof VaccinationForecastSchema>;

export const VACCINATION_RETURN_VIEWS = ['overdue', 'next', 'review', 'scheduled', 'all'] as const;
export const VaccinationReturnViewSchema = z.enum(VACCINATION_RETURN_VIEWS);
export type VaccinationReturnView = z.infer<typeof VaccinationReturnViewSchema>;
export const VACCINATION_RETURN_VIEW_LABELS: Record<VaccinationReturnView, string> = {
  overdue: 'Atrasados',
  next: 'Próximos',
  review: 'Para revisão',
  scheduled: 'Com horário',
  all: 'Todos',
};

export const VaccinationReturnsRequestSchema = z
  .object({
    unitId: unitScope,
    view: VaccinationReturnViewSchema.default('overdue'),
    from: z.iso.date().nullable().default(null),
    to: z.iso.date().nullable().default(null),
    search,
    vaccineId: UuidSchema.nullable().default(null),
    cursor: CursorSchema.nullable().default(null),
    limit: limitSchema(25, 100),
  })
  .refine(rangeRule, RANGE_ERROR)
  .meta({ id: 'VaccinationReturnsRequest' });
export type VaccinationReturnsRequest = z.input<typeof VaccinationReturnsRequestSchema>;
export type VaccinationReturnsFilters = z.output<typeof VaccinationReturnsRequestSchema>;

/** Um retorno: a dose contratada que tem data ou espera uma, ou a previsão de uma dose ainda não contratada. */
export const VaccinationReturnSchema = z
  .object({
    key: z.string(),
    entitlementId: UuidSchema.nullable(),
    patient: VaccinationPersonSchema,
    vaccine: VaccineRefSchema,
    unit: UnitRefSchema,
    /** 2 de 3, na dose contratada. */
    number: z.number().int().min(1).nullable(),
    count: z.number().int().min(1).nullable(),
    dose: ApplicationDoseSchema.nullable(),
    day: z.iso.date().nullable(),
    dayBasis: VaccinationDayBasisSchema.nullable(),
    overdue: z.boolean(),
    appointment: z
      .object({ id: UuidSchema, startsAt: IsoDateTimeSchema, status: z.enum(ACTIVE_APPOINTMENTS) })
      .nullable(),
    forecast: z
      .object({
        id: UuidSchema,
        status: z.enum(['review', 'confirmed']),
        dueOn: z.iso.date().nullable(),
        basis: VaccinationForecastBasisSchema,
      })
      .nullable(),
  })
  .meta({ id: 'VaccinationReturn' });
export type VaccinationReturn = z.infer<typeof VaccinationReturnSchema>;

export const VaccinationReturnsPageSchema = z
  .object({
    today: z.iso.date(),
    items: z.array(VaccinationReturnSchema),
    nextCursor: z.string().nullable(),
    counts: z
      .object({
        overdue: z.number().int().min(0),
        next: z.number().int().min(0),
        review: z.number().int().min(0),
        scheduled: z.number().int().min(0),
        all: z.number().int().min(0),
      })
      .nullable(),
  })
  .meta({ id: 'VaccinationReturnsPage' });
export type VaccinationReturnsPage = z.infer<typeof VaccinationReturnsPageSchema>;

/** `POST /vaccination-center/forecasts/suggestion` (`applications.write`): datas calculadas, nunca uma prescrição. */
export const VaccinationForecastSuggestionRequestSchema = z
  .object({ unitId: UuidSchema, personId: UuidSchema, vaccineId: UuidSchema, entitlementId: UuidSchema.nullable() })
  .meta({ id: 'VaccinationForecastSuggestionRequest' });
export type VaccinationForecastSuggestionRequest = z.input<typeof VaccinationForecastSuggestionRequestSchema>;

/** Por que o sistema não calcula a data: o profissional define. */
export const VACCINATION_REVIEW_REASONS = ['rules_not_approved', 'no_rule', 'no_birth_date', 'no_interval'] as const;
export const VACCINATION_REVIEW_REASON_LABELS: Record<(typeof VACCINATION_REVIEW_REASONS)[number], string> = {
  rules_not_approved: 'As regras do calendário ainda não foram aprovadas pelo responsável técnico.',
  no_rule: 'O calendário não tem uma próxima dose desta vacina para a pessoa.',
  no_birth_date: 'Falta a data de nascimento no cadastro.',
  no_interval: 'O pacote não informa o intervalo desta dose.',
};
export const VaccinationForecastSuggestionSchema = z
  .object({
    options: z.array(
      z.object({
        basis: z.enum(['package', 'schedule']),
        dueOn: z.iso.date(),
        dose: ApplicationDoseSchema.nullable(),
        /** De onde saiu a conta, em palavras. */
        explanation: z.string(),
        ruleVersion: z.string().nullable(),
        /** Falso na data do calendário com a versão das regras sem aprovação: só entra para revisão. */
        canConfirm: z.boolean(),
      }),
    ),
    reviewReasons: z.array(z.enum(VACCINATION_REVIEW_REASONS)),
    current: VaccinationForecastSchema.nullable(),
    /** Sem o registro profissional, a data fica para outro profissional validar. */
    canConfirm: z.boolean(),
  })
  .meta({ id: 'VaccinationForecastSuggestion' });
export type VaccinationForecastSuggestion = z.infer<typeof VaccinationForecastSuggestionSchema>;

/**
 * `POST /vaccination-center/forecasts` (`applications.write`, `Idempotency-Key`): grava a previsão e encerra a que
 * valia. Não marca horário nem reserva dose. `confirm` exige o registro profissional de quem grava.
 */
export const VaccinationForecastCreateRequestSchema = z
  .object({
    unitId: UuidSchema,
    personId: UuidSchema,
    vaccineId: UuidSchema,
    entitlementId: UuidSchema.nullable().default(null),
    dose: ApplicationDoseSchema.nullable().default(null),
    dueOn: z.iso.date().nullable().default(null),
    basis: VaccinationForecastBasisSchema,
    note: nullableFormField(cleanMultilineText(3, 500)).default(null),
    confirm: z.boolean(),
    /** A previsão que a tela mostrava: se outra pessoa já mudou, o pedido é recusado. */
    replacesId: UuidSchema.nullable().default(null),
  })
  .refine((v) => !v.confirm || v.dueOn !== null, { path: ['dueOn'], message: 'Informe a data do retorno' })
  .meta({ id: 'VaccinationForecastCreateRequest' });
export type VaccinationForecastCreateRequest = z.input<typeof VaccinationForecastCreateRequestSchema>;

/** `POST /vaccination-center/forecasts/:id/cancellation` (`applications.write`, `Idempotency-Key`). */
export const VaccinationForecastCancelRequestSchema = z
  .object({ reason: cleanText(3, 300) })
  .meta({ id: 'VaccinationForecastCancelRequest' });
export type VaccinationForecastCancelRequest = z.input<typeof VaccinationForecastCancelRequestSchema>;

/** `GET /vaccination-center/schedule-rules`: a versão das regras em uso e se o responsável técnico a aprovou. */
export const ScheduleRulesSchema = z
  .object({
    version: z.string(),
    approved: z.boolean(),
    decision: PersonStampSchema.extend({
      kind: z.enum(['approved', 'revoked']),
      note: z.string().nullable(),
      registry: ProfessionalRegistrySchema,
    }).nullable(),
    canDecide: z.boolean(),
  })
  .meta({ id: 'ScheduleRules' });
export type ScheduleRules = z.infer<typeof ScheduleRulesSchema>;

/** `POST /vaccination-center/schedule-rules/decision` (`stock.clinical.publish` na rede, com registro profissional). */
export const ScheduleRulesDecisionRequestSchema = z
  .object({
    version: z.string().min(3).max(120),
    decision: z.enum(['approved', 'revoked']),
    note: nullableFormField(cleanText(3, 300)).default(null),
  })
  .refine((v) => v.decision === 'approved' || v.note !== null, { path: ['note'], message: 'Informe o motivo' })
  .meta({ id: 'ScheduleRulesDecisionRequest' });
export type ScheduleRulesDecisionRequest = z.input<typeof ScheduleRulesDecisionRequestSchema>;

// ---------------------------------------------------------------- pessoas e linha do tempo

/** `POST /vaccination-center/people/query` (`applications.read`): acha a pessoa para abrir a carteira. */
export const VaccinationPeopleRequestSchema = z
  .object({ unitId: unitScope, search: searchText(100).refine((v) => v.length >= 3, 'Digite ao menos 3 caracteres') })
  .meta({ id: 'VaccinationPeopleRequest' });
export type VaccinationPeopleRequest = z.input<typeof VaccinationPeopleRequestSchema>;
export const VaccinationPeopleSchema = z
  .object({ items: z.array(VaccinationPersonSchema), more: z.boolean() })
  .meta({ id: 'VaccinationPeople' });
export type VaccinationPeople = z.infer<typeof VaccinationPeopleSchema>;

export const VACCINATION_TIMELINE_KINDS = [
  'applied',
  'corrected',
  'reversed',
  'external',
  'reaction',
  'forecast',
  'forecast_ended',
  'scheduled',
  'rescheduled',
  'no_show',
  'appointment_cancelled',
] as const;
export const VaccinationTimelineKindSchema = z.enum(VACCINATION_TIMELINE_KINDS);
export type VaccinationTimelineKind = z.infer<typeof VaccinationTimelineKindSchema>;
export const VACCINATION_TIMELINE_LABELS: Record<VaccinationTimelineKind, string> = {
  applied: 'Dose aplicada',
  corrected: 'Registro corrigido',
  reversed: 'Aplicação estornada',
  external: 'Dose de outro local',
  reaction: 'Reação registrada',
  forecast: 'Retorno previsto',
  forecast_ended: 'Previsão encerrada',
  scheduled: 'Horário marcado',
  rescheduled: 'Horário remarcado',
  no_show: 'Falta',
  appointment_cancelled: 'Horário cancelado',
};
export const VaccinationTimelineEventSchema = z.object({
  key: z.string(),
  kind: VaccinationTimelineKindSchema,
  at: IsoDateTimeSchema,
  /** A data vale o dia inteiro (dose de outro local). */
  dayOnly: z.boolean(),
  title: z.string(),
  detail: z.string().nullable(),
  unitName: z.string().nullable(),
  applicationId: UuidSchema.nullable(),
  reactionId: UuidSchema.nullable(),
});
export type VaccinationTimelineEvent = z.infer<typeof VaccinationTimelineEventSchema>;

/**
 * `GET /vaccination-center/people/:id` (`applications.read`, leitura auditada): o que a carteira não mostra. As doses
 * confirmadas e as de outro local continuam em `GET /patients/:id/vaccination-record`.
 */
export const VaccinationPersonViewSchema = z
  .object({
    patient: VaccinationPersonSchema,
    /** Contratadas e ainda não aplicadas, nas unidades de quem consulta. */
    contracted: z.array(VaccinationDoseSchema),
    /** As que valem e as encerradas, da mais recente à mais antiga. */
    forecasts: z.array(VaccinationForecastSchema),
    timeline: z.array(VaccinationTimelineEventSchema),
  })
  .meta({ id: 'VaccinationPersonView' });
export type VaccinationPersonView = z.infer<typeof VaccinationPersonViewSchema>;
