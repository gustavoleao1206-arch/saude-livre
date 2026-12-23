import { z } from 'zod';
import {
  CursorSchema,
  IsoDateTimeSchema,
  limitSchema,
  PersonStampSchema,
  searchText,
  UuidSchema,
  VersionSchema,
} from './common.js';
import { SignedMoneyValueSchema } from './finance.js';
import { SalePaymentStatusSchema } from './sales.js';
import {
  VACCINATION_ORIGINS,
  VaccinationAlertSchema,
  VaccinationBlockCodeSchema,
  VaccinationOriginSchema,
  VaccinationPaymentFilterSchema,
  VaccinationPersonSchema,
  VaccinationTermStatusSchema,
} from './vaccination-center.js';

/**
 * Sala de vacinação por atendimento e Visão geral da gestão (0.97.0, ADR-0074). O atendimento é a linha da agenda (M07c): a
 * chegada, o início, a conclusão e a saída continuam nas operações dela. Nada aqui registra aplicação.
 */

const count = z.number().int().min(0);
const UnitRefSchema = z.object({ id: UuidSchema, name: z.string() });
const VaccineRefSchema = z.object({ id: UuidSchema, name: z.string() });
const PersonRefSchema = z.object({ id: UuidSchema, name: z.string() });

/** Código curto do atendimento: diferencia dois atendimentos da mesma pessoa. */
export const attendanceCode = (appointmentId: string): string =>
  appointmentId.replaceAll('-', '').slice(-6).toUpperCase();

// ---------------------------------------------------------------- a fila por atendimento

/**
 * As etapas da sala. Na fila: chegou e espera. Em atendimento: iniciado e não encerrado. A chegar: previsto para hoje, sem
 * chegada. `purchase` é a compra de hoje para aplicar na hora que não está em nenhum atendimento, e fica à parte.
 * `started` são os atendimentos iniciados no período: a lista que justifica a espera média.
 */
export const VACCINATION_ROOM_STAGES = ['waiting', 'in_service', 'expected', 'purchase', 'started'] as const;
export const VaccinationRoomStageSchema = z.enum(VACCINATION_ROOM_STAGES);
export type VaccinationRoomStage = z.infer<typeof VaccinationRoomStageSchema>;
export const VACCINATION_ROOM_STAGE_LABELS: Record<VaccinationRoomStage, string> = {
  waiting: 'Na fila',
  in_service: 'Em atendimento',
  expected: 'A chegar',
  purchase: 'Compras de hoje fora da fila',
  started: 'Atendimentos iniciados',
};

/** Até um ano por consulta. */
export const VACCINATION_OVERVIEW_MAX_DAYS = 366;
const withinAYear = (from: string, to: string): boolean =>
  Date.parse(to) - Date.parse(from) < VACCINATION_OVERVIEW_MAX_DAYS * 86_400_000;

export const VaccinationRoomRequestSchema = z
  .object({
    /** `null`: todas as unidades em que quem consulta pode ver a Central. */
    unitId: UuidSchema.nullable(),
    stage: VaccinationRoomStageSchema.default('waiting'),
    /** Nome, código da pessoa, número da venda ou CPF completo (o CPF só com `patients.read`). */
    search: searchText(100).default(''),
    vaccineId: UuidSchema.nullable().default(null),
    /** O lote reservado para a dose. */
    lot: searchText(60).default(''),
    origin: z.enum(VACCINATION_ORIGINS).nullable().default(null),
    /** Só com `sales.read`. */
    payment: VaccinationPaymentFilterSchema.nullable().default(null),
    /** Quem está com o atendimento. Só muda "Em atendimento", "Atendimentos iniciados" e "Doses aplicadas". */
    professionalId: UuidSchema.nullable().default(null),
    /** Só em `started`. */
    from: z.iso.date().nullable().default(null),
    to: z.iso.date().nullable().default(null),
    cursor: CursorSchema.nullable().default(null),
    limit: limitSchema(25, 100),
  })
  .refine((q) => q.stage !== 'started' || (q.from !== null && q.to !== null), {
    path: ['from'],
    message: 'Informe o começo e o fim do período',
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    path: ['to'],
    message: 'A data final não pode ser anterior à inicial',
  })
  .refine((q) => !q.from || !q.to || withinAYear(q.from, q.to), {
    path: ['to'],
    message: 'Escolha um período de até um ano',
  })
  .meta({ id: 'VaccinationRoomRequest' });
export type VaccinationRoomRequest = z.input<typeof VaccinationRoomRequestSchema>;
export type VaccinationRoomFilters = z.output<typeof VaccinationRoomRequestSchema>;

/** Uma dose do atendimento. Sem `entitlementId`: a vacina foi marcada na agenda e ainda não foi vendida. */
export const VaccinationAttendanceDoseSchema = z
  .object({
    entitlementId: UuidSchema.nullable(),
    vaccine: VaccineRefSchema,
    /** A dose desta vacina na compra (2 de 3); nulos quando ainda não foi vendida. */
    number: z.number().int().min(1).nullable(),
    count: z.number().int().min(1).nullable(),
    origin: VaccinationOriginSchema.nullable(),
    packageName: z.string().nullable(),
    saleNumber: count.nullable(),
    /**
     * `applied` só com a aplicação que vale; `reversed`: foi registrada aqui e estornada depois; `released`: saiu deste
     * atendimento sem ser aplicada.
     */
    status: z.enum(['open', 'applied', 'released', 'reversed']),
    applicationId: UuidSchema.nullable(),
    reservedLot: z.string().nullable(),
    block: VaccinationBlockCodeSchema.nullable(),
    payment: SalePaymentStatusSchema.nullable(),
  })
  .meta({ id: 'VaccinationAttendanceDose' });
export type VaccinationAttendanceDose = z.infer<typeof VaccinationAttendanceDoseSchema>;

export const VACCINATION_ATTENDANCE_STATUSES = [
  'scheduled',
  'confirmed',
  'arrived',
  'in_service',
  'completed',
  'left',
  'no_show',
  'cancelled',
  'rescheduled',
] as const;

/** Uma linha por atendimento, com as doses agrupadas. As horas são as gravadas no servidor; sem registro, nulas. */
export const VaccinationAttendanceSchema = z
  .object({
    /** O id do atendimento; na compra sem chegada, a pessoa e a unidade. */
    key: z.string(),
    /** Na compra: o atendimento que a pessoa já tem hoje nesta unidade, com a situação dele, ou nulo. A dose está fora dele. */
    appointmentId: UuidSchema.nullable(),
    code: z.string().nullable(),
    version: VersionSchema.nullable(),
    stage: z.enum(['waiting', 'in_service', 'expected', 'purchase', 'done']),
    status: z.enum(VACCINATION_ATTENDANCE_STATUSES).nullable(),
    kind: z.enum(['scheduled', 'fit_in', 'walk_in']).nullable(),
    patient: VaccinationPersonSchema,
    unit: UnitRefSchema,
    /** O horário marcado; nulo no encaixe por chegada e na compra. */
    startsAt: IsoDateTimeSchema.nullable(),
    arrivedAt: IsoDateTimeSchema.nullable(),
    startedAt: IsoDateTimeSchema.nullable(),
    finishedAt: IsoDateTimeSchema.nullable(),
    /** Da chegada ao início ou, sem início, até agora. Nulo sem a hora da chegada. */
    waitMinutes: count.nullable(),
    /**
     * Do início à conclusão ou até agora: não se mistura com a espera. Nulo quando ninguém encerrou no dia: a rotina da noite
     * fecha o atendimento esquecido, e a hora dela não é a de quem atendeu.
     */
    serviceMinutes: count.nullable(),
    /** Quem está com o atendimento agora (o último a assumir). */
    professional: PersonRefSchema.nullable(),
    mine: z.boolean(),
    doses: z.array(VaccinationAttendanceDoseSchema),
  })
  .meta({ id: 'VaccinationAttendance' });
export type VaccinationAttendance = z.infer<typeof VaccinationAttendanceSchema>;

const RoomCountsSchema = z.object({
  waiting: count,
  in_service: count,
  expected: count,
  purchase: count,
  /** Doses aplicadas hoje; nulo para quem não lê aplicações em nenhuma das unidades. */
  applied: count.nullable(),
});
export type VaccinationRoomCounts = z.infer<typeof RoomCountsSchema>;

/**
 * `POST /vaccination-center/room/query`. `counts` são os totais da unidade, sem busca nem filtro; `matches`, com eles, em cada
 * etapa (nulo quando não há busca nem filtro). As duas contagens e o próximo da fila vêm só na primeira página.
 */
export const VaccinationRoomPageSchema = z
  .object({
    asOf: IsoDateTimeSchema,
    today: z.iso.date(),
    items: z.array(VaccinationAttendanceSchema),
    nextCursor: z.string().nullable(),
    /** Quantos atendimentos a etapa pedida tem com a busca e os filtros, em todas as páginas. */
    total: count.nullable(),
    counts: RoomCountsSchema.nullable(),
    matches: RoomCountsSchema.nullable(),
    /** O primeiro da fila na unidade pedida ou, em "todas", na unidade ativa. */
    next: z
      .object({
        appointmentId: UuidSchema,
        unit: UnitRefSchema,
        patient: VaccinationPersonSchema,
        /** Falso: ele espera, mas está fora da busca ou dos filtros de agora. */
        inResults: z.boolean(),
      })
      .nullable(),
  })
  .meta({ id: 'VaccinationRoomPage' });
export type VaccinationRoomPage = z.infer<typeof VaccinationRoomPageSchema>;

// ---------------------------------------------------------------- um atendimento por inteiro

/** Por que outra pessoa assumiu. Lista fechada: nada de texto livre com dado da pessoa. */
export const ATTENDANCE_TRANSFER_REASONS = ['shift_change', 'absence', 'support', 'wrong_start'] as const;
export const AttendanceTransferReasonSchema = z.enum(ATTENDANCE_TRANSFER_REASONS, { error: 'Escolha o motivo' });
export type AttendanceTransferReason = z.infer<typeof AttendanceTransferReasonSchema>;
export const ATTENDANCE_TRANSFER_REASON_LABELS: Record<AttendanceTransferReason, string> = {
  shift_change: 'Troca de turno',
  absence: 'Quem começou precisou se ausentar',
  support: 'Divisão do trabalho na sala',
  wrong_start: 'O atendimento foi iniciado por engano',
};

/**
 * `GET /vaccination-center/attendances/:id` (leitura auditada). Pagador e responsável financeiro só com `sales.read`; alertas e
 * responsáveis só para quem vê dados clínicos na unidade.
 */
export const VaccinationAttendanceDetailSchema = z
  .object({
    asOf: IsoDateTimeSchema,
    attendance: VaccinationAttendanceSchema,
    patient: VaccinationPersonSchema.extend({
      isMinor: z.boolean(),
      guardians: z.array(z.object({ id: UuidSchema, displayName: z.string() })),
    }),
    /** Nulo: quem consulta não vê dado clínico nesta unidade. */
    alerts: z.array(VaccinationAlertSchema).nullable(),
    sales: z.array(
      z.object({
        number: count,
        soldAt: IsoDateTimeSchema,
        unit: UnitRefSchema,
        packageName: z.string().nullable(),
        term: VaccinationTermStatusSchema,
        buyer: z.string().nullable(),
        financialResponsible: z.string().nullable(),
        showsPeople: z.boolean(),
      }),
    ),
    /** O que a pessoa comprou hoje para aplicar agora e não está em nenhum atendimento: a conferência é à parte. */
    purchases: z.array(VaccinationAttendanceDoseSchema),
    arrived: PersonStampSchema.nullable(),
    started: PersonStampSchema.nullable(),
    transfers: z.array(
      z.object({
        at: IsoDateTimeSchema,
        from: PersonRefSchema,
        to: PersonRefSchema,
        reason: AttendanceTransferReasonSchema,
      }),
    ),
    permissions: z.object({
      checkIn: z.boolean(),
      start: z.boolean(),
      transfer: z.boolean(),
      apply: z.boolean(),
      complete: z.boolean(),
      leave: z.boolean(),
    }),
  })
  .meta({ id: 'VaccinationAttendanceDetail' });
export type VaccinationAttendanceDetail = z.infer<typeof VaccinationAttendanceDetailSchema>;

/** `POST /vaccination-center/attendances/:id/transfer` (`appointments.attend` e `applications.write`, `Idempotency-Key`). */
export const AttendanceTransferRequestSchema = z
  .object({ version: VersionSchema, reason: AttendanceTransferReasonSchema })
  .meta({ id: 'AttendanceTransferRequest' });
export type AttendanceTransferRequest = z.input<typeof AttendanceTransferRequestSchema>;

// ---------------------------------------------------------------- o que houve com a gravação

/**
 * `GET /vaccination-center/doses/:id/outcome?unitId=` (`applications.write` na unidade): depois de uma gravação sem resposta,
 * diz se a dose foi registrada antes de alguém repetir. Só leitura.
 */
export const VaccinationDoseOutcomeSchema = z
  .object({
    entitlementId: UuidSchema,
    /** `closed`: a dose saiu da fila sem aplicação (venda cancelada, por exemplo). */
    state: z.enum(['open', 'applied', 'closed']),
    application: z
      .object({
        id: UuidSchema,
        appliedAt: IsoDateTimeSchema,
        recordedAt: IsoDateTimeSchema,
        vaccinatorName: z.string(),
        lotNumber: z.string(),
        /** Registrada por quem está na sessão. */
        mine: z.boolean(),
      })
      .nullable(),
  })
  .meta({ id: 'VaccinationDoseOutcome' });
export type VaccinationDoseOutcome = z.infer<typeof VaccinationDoseOutcomeSchema>;

// ---------------------------------------------------------------- opções dos filtros

/** `GET /vaccination-center/professionals`: quem já aplicou ou iniciou atendimento nas unidades de quem consulta. */
export const VaccinationProfessionalsSchema = z
  .object({ items: z.array(PersonRefSchema) })
  .meta({ id: 'VaccinationProfessionals' });
export type VaccinationProfessionals = z.infer<typeof VaccinationProfessionalsSchema>;

// ---------------------------------------------------------------- Visão geral

export const VACCINATION_OVERVIEW_FILTERS = ['period', 'unit', 'vaccine', 'professional'] as const;
export type VaccinationOverviewFilter = (typeof VACCINATION_OVERVIEW_FILTERS)[number];

/** O que cada número conta e quais filtros o mudam. A tela escreve isso ao lado do número. */
export const VACCINATION_OVERVIEW_METRICS = {
  waiting: {
    label: 'Aguardando agora',
    unit: 'atendimentos',
    help: 'Quem já chegou e espera o início.',
    filters: ['unit', 'vaccine'],
  },
  appliedToday: {
    label: 'Aplicadas hoje',
    unit: 'doses',
    help: 'Aplicações que valem, com a hora de hoje na unidade.',
    filters: ['unit', 'vaccine', 'professional'],
  },
  paidNotApplied: {
    label: 'Pagas sem aplicação',
    unit: 'doses',
    help: 'Todas as doses em aberto de vendas quitadas, de qualquer data.',
    filters: ['unit', 'vaccine'],
  },
  overdue: {
    label: 'Retornos em atraso',
    unit: 'doses',
    help: 'Venceram até ontem e continuam sem horário.',
    filters: ['unit', 'vaccine'],
  },
  open: {
    label: 'Vendidas em aberto',
    unit: 'doses',
    help: 'Todas as doses contratadas ainda não aplicadas, pagas ou não.',
    filters: ['unit', 'vaccine'],
  },
  applied: {
    label: 'Aplicadas no período',
    unit: 'doses',
    help: 'Aplicações que valem, pela hora da aplicação.',
    filters: ['period', 'unit', 'vaccine', 'professional'],
  },
  wait: {
    label: 'Espera média',
    unit: 'minutos',
    help: 'Da chegada ao início, nos atendimentos iniciados no período.',
    filters: ['period', 'unit', 'vaccine', 'professional'],
  },
  revenue: {
    label: 'Faturamento das doses aplicadas',
    unit: 'reais',
    help: 'A receita reconhecida na aplicação, na unidade que vendeu, com a parte de cada dose do pacote. Não inclui serviços nem é o que entrou no caixa.',
    filters: ['period', 'unit', 'vaccine', 'professional'],
  },
  official: {
    label: 'Envio ao DATASUS',
    unit: 'registros',
    help: 'A fila de envios da unidade, de qualquer data.',
    filters: ['unit'],
  },
} as const satisfies Record<
  string,
  { label: string; unit: string; help: string; filters: readonly VaccinationOverviewFilter[] }
>;
export type VaccinationOverviewMetric = keyof typeof VACCINATION_OVERVIEW_METRICS;

const overviewPeriod = {
  unitId: UuidSchema.nullable(),
  from: z.iso.date({ error: 'Informe o começo do período' }),
  to: z.iso.date({ error: 'Informe o fim do período' }),
  vaccineId: UuidSchema.nullable().default(null),
  professionalId: UuidSchema.nullable().default(null),
};
const periodRule = (q: { from: string; to: string }): boolean => q.from <= q.to && withinAYear(q.from, q.to);
const PERIOD_ERROR = { path: ['to'], message: 'Escolha um período de até um ano, com o fim depois do começo' };

export const VaccinationOverviewRequestSchema = z
  .object(overviewPeriod)
  .refine(periodRule, PERIOD_ERROR)
  .meta({ id: 'VaccinationOverviewRequest' });
export type VaccinationOverviewRequest = z.input<typeof VaccinationOverviewRequestSchema>;
export type VaccinationOverviewFilters = z.output<typeof VaccinationOverviewRequestSchema>;

/**
 * Os números de uma unidade ou do consolidado. Nulo: quem consulta não tem acesso àquele dado (a tela diz "sem acesso").
 * Atendimento, dose e dinheiro ficam em campos separados.
 */
export const VaccinationOverviewNumbersSchema = z.object({
  waiting: count,
  inService: count,
  appliedToday: count.nullable(),
  paidNotApplied: count.nullable(),
  overdue: count,
  open: count,
  applied: count.nullable(),
  wait: z.object({
    averageMinutes: count.nullable(),
    /** Atendimentos iniciados no período com a hora da chegada. */
    measured: count,
    /** Iniciados sem a hora da chegada: ficam fora da média. */
    withoutArrival: count,
  }),
  /** Receita reconhecida nas doses aplicadas, na unidade que vendeu. */
  revenue: z.object({ amount: SignedMoneyValueSchema, doses: z.number().int() }).nullable(),
});
export type VaccinationOverviewNumbers = z.infer<typeof VaccinationOverviewNumbersSchema>;

export const VaccinationOfficialStateSchema = z.object({
  /** Falso: envio desligado. Nada é transmitido, e as pendências ficam guardadas. */
  enabled: z.boolean(),
  pending: count,
  errors: count,
  review: count,
  late: count,
});
export type VaccinationOfficialState = z.infer<typeof VaccinationOfficialStateSchema>;

export const VaccinationOverviewSchema = z
  .object({
    asOf: IsoDateTimeSchema,
    today: z.iso.date(),
    from: z.iso.date(),
    to: z.iso.date(),
    total: VaccinationOverviewNumbersSchema,
    units: z.array(
      VaccinationOverviewNumbersSchema.extend({
        unit: UnitRefSchema,
        /** Nulo sem `applications.read` na unidade. */
        official: VaccinationOfficialStateSchema.nullable(),
      }),
    ),
    /** Quem aplicou no período, do maior para o menor. Nulo sem acesso ao histórico. */
    professionals: z
      .array(
        z.object({
          professional: PersonRefSchema,
          applied: count,
          /** Pessoas diferentes atendidas. */
          people: count,
          /** Do início à conclusão, nos atendimentos iniciados no período e encerrados no mesmo dia; nulo sem nenhum. */
          averageServiceMinutes: count.nullable(),
        }),
      )
      .nullable(),
  })
  .meta({ id: 'VaccinationOverview' });
export type VaccinationOverview = z.infer<typeof VaccinationOverviewSchema>;

export const VaccinationRevenueRequestSchema = z
  .object({ ...overviewPeriod, cursor: CursorSchema.nullable().default(null), limit: limitSchema(25, 100) })
  .refine(periodRule, PERIOD_ERROR)
  .meta({ id: 'VaccinationRevenueRequest' });
export type VaccinationRevenueRequest = z.input<typeof VaccinationRevenueRequestSchema>;
export type VaccinationRevenueFilters = z.output<typeof VaccinationRevenueRequestSchema>;

export const VACCINATION_REVENUE_KIND_LABELS = {
  dose_applied: 'Dose aplicada',
  dose_reversed: 'Estorno',
  adjustment: 'Ajuste do valor da venda',
} as const;

/** `POST /vaccination-center/overview/revenue` (`dashboard.management.read`): os lançamentos que formam o faturamento. */
export const VaccinationRevenuePageSchema = z
  .object({
    items: z.array(
      z.object({
        id: UuidSchema,
        kind: z.enum(['dose_applied', 'dose_reversed', 'adjustment']),
        on: z.iso.date(),
        amount: SignedMoneyValueSchema,
        saleNumber: count,
        vaccineName: z.string(),
        origin: VaccinationOriginSchema,
        packageName: z.string().nullable(),
        soldUnit: UnitRefSchema,
        appliedUnit: UnitRefSchema,
        /** Nulo sem acesso ao registro na unidade que aplicou. */
        applicationId: UuidSchema.nullable(),
      }),
    ),
    nextCursor: z.string().nullable(),
    total: z.object({ amount: SignedMoneyValueSchema, entries: count }).nullable(),
  })
  .meta({ id: 'VaccinationRevenuePage' });
export type VaccinationRevenuePage = z.infer<typeof VaccinationRevenuePageSchema>;
