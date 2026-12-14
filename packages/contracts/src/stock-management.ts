import { z } from 'zod';
import { CursorQuerySchema, IsoDateTimeSchema, pageOf, UuidSchema } from './common.js';
import { NotificationRoutineSchema, type NotificationRoutine } from './notifications.js';
import { IsoDateSchema } from './patients.js';
import {
  StockAlertKindSchema,
  StockAlertPrioritySchema,
  StockMovementKindSchema,
  type StockAlertKind,
  type StockAlertPriority,
} from './stock.js';

/*
 * Central do estoque, etapa 5 (ADR-0045; contratos 0.55.0): inteligência gerencial.
 * A automação avisa, conta e guarda; quem decide é uma pessoa. Nenhuma rotina movimenta estoque, compra, muda preço ou
 * descarta, e nada sai do servidor (sem e-mail, WhatsApp ou SMS: o canal é decisão do proprietário).
 * - Regras dos alertas (seção 40).
 * - Rotinas automáticas com registro de execução, falha e nova tentativa; resumo gerencial diário (seção 41).
 * - Relatórios programados guardados no sistema (seções 41 e 43).
 * - Histórico das movimentações com saldo anterior e posterior (seção 47).
 */

const Count = z.number().int().min(0);

// ---------------------------------------------------------------- regras dos alertas (seção 40)

export interface StockAlertThresholdDef {
  readonly unit: 'days' | 'percent';
  /** Rótulo do campo na tela. */
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly default: number;
}

export interface StockAlertRuleDef {
  /** Prioridade do tipo sem regra própria (o aviso "cedo", como o lote a mais de 30 dias, fica informativo). */
  readonly defaultPriority: StockAlertPriority;
  /** Travado: não desliga nem muda de prioridade (segurança sanitária e integridade do saldo). */
  readonly locked: boolean;
  /** O interruptor fica na central de avisos (M14): a regra daqui só muda a prioridade. */
  readonly notificationRoutine: NotificationRoutine | null;
  readonly threshold: StockAlertThresholdDef | null;
  /** Só aparece para quem tem `stock.costs.read`. */
  readonly costs: boolean;
}

const rule = (
  defaultPriority: StockAlertPriority,
  extra: Partial<Omit<StockAlertRuleDef, 'defaultPriority'>> = {},
): StockAlertRuleDef => ({
  defaultPriority,
  locked: false,
  notificationRoutine: null,
  threshold: null,
  costs: false,
  ...extra,
});

export const STOCK_ALERT_RULE_CATALOG: Record<StockAlertKind, StockAlertRuleDef> = {
  lot_expiring: rule('high'),
  lot_expired_with_balance: rule('critical', { locked: true }),
  below_minimum: rule('high'),
  recall_active: rule('critical', { locked: true }),
  temperature_out_of_range: rule('critical', { locked: true }),
  temperature_reading_late: rule('high'),
  purchase_awaiting_approval: rule('info'),
  receipt_without_order: rule('info'),
  receipt_price_above_order: rule('high'),
  stock_request_pending: rule('high'),
  ledger_divergence: rule('critical', { locked: true }),
  appointment_doses_unreserved: rule('high'),
  transfer_to_receive: rule('high'),
  transfer_discrepancy: rule('high'),
  inventory_awaiting_approval: rule('high'),
  daily_check_pending: rule('high', { notificationRoutine: 'daily_stock_check' }),
  inventory_overdue: rule('high', { notificationRoutine: 'inventory_overdue' }),
  open_vial_expired: rule('critical', { notificationRoutine: 'open_vial_expired' }),
  quarantine_awaiting_evaluation: rule('critical', { locked: true }),
  equipment_service_due: rule('high'),
  out_of_stock: rule('critical'),
  rupture_forecast: rule('high', {
    threshold: { unit: 'days', label: 'Avisar quando faltar em até', min: 1, max: 60, default: 7 },
  }),
  above_maximum: rule('medium'),
  package_coverage_gap: rule('high'),
  purchase_overdue: rule('medium', {
    threshold: { unit: 'days', label: 'Tolerância depois da data prevista', min: 0, max: 30, default: 0 },
  }),
  acquisition_cost_increase: rule('medium', {
    costs: true,
    threshold: { unit: 'percent', label: 'Avisar quando subir mais de', min: 1, max: 100, default: 10 },
  }),
  margin_below_target: rule('medium', { costs: true }),
  no_movement: rule('info', {
    threshold: { unit: 'days', label: 'Sem saída há pelo menos', min: 30, max: 365, default: 90 },
  }),
  reservation_inconsistent: rule('critical', { locked: true }),
  // (0.57.0) Cadastro pendente do saldo inicial: crítico e travado, como a quarentena.
  registration_pending: rule('critical', { locked: true }),
};

/** O limite em vigor do tipo (o da regra ou o padrão). */
export function stockAlertThresholdOf(kind: StockAlertKind, threshold: number | null | undefined): number | null {
  const def = STOCK_ALERT_RULE_CATALOG[kind].threshold;
  return def ? (threshold ?? def.default) : null;
}

export const StockAlertThresholdDefSchema = z.object({
  unit: z.enum(['days', 'percent']),
  label: z.string(),
  min: z.number().int(),
  max: z.number().int(),
  default: z.number().int(),
});

export const StockAlertRuleSchema = z
  .object({
    kind: StockAlertKindSchema,
    label: z.string(),
    /** Ligado (nos tipos da central de avisos, o interruptor de lá; aqui só leitura). */
    enabled: z.boolean(),
    enabledEditable: z.boolean(),
    /** Prioridade em vigor (a da regra ou a padrão). */
    priority: StockAlertPrioritySchema,
    defaultPriority: StockAlertPrioritySchema,
    customPriority: z.boolean(),
    /** Limite em vigor, nos tipos que têm limite. */
    threshold: z.number().int().nullable(),
    thresholdDef: StockAlertThresholdDefSchema.nullable(),
    locked: z.boolean(),
    notificationRoutine: NotificationRoutineSchema.nullable(),
    costs: z.boolean(),
    updatedAt: IsoDateTimeSchema.nullable(),
    updatedBy: z.string().nullable(),
  })
  .meta({ id: 'StockAlertRule' });
export type StockAlertRule = z.infer<typeof StockAlertRuleSchema>;

/** `GET /stock/alert-rules` (`stock.read`): todos os tipos, na ordem do catálogo (os de custo só com `stock.costs.read`). */
export const StockAlertRuleListSchema = z
  .object({ items: z.array(StockAlertRuleSchema), canManage: z.boolean() })
  .meta({ id: 'StockAlertRuleList' });
export type StockAlertRuleList = z.infer<typeof StockAlertRuleListSchema>;

/**
 * `PUT /stock/alert-rules/:kind` (`stock.settings.manage` na rede toda; auditado). `priority: null` volta à padrão;
 * `threshold: null` volta ao limite padrão. Tipo travado: só aceita `enabled: true` e `priority: null`
 * (`409 stock.alert_rule_locked`). Tipo da central de avisos: `enabled` tem de ser `true` (o interruptor é lá).
 */
export const StockAlertRuleUpdateSchema = z
  .object({
    enabled: z.boolean({ error: 'Informe se o alerta fica ligado' }),
    priority: StockAlertPrioritySchema.nullable(),
    threshold: z.number({ error: 'Informe um número inteiro' }).int({ error: 'Informe um número inteiro' }).nullable(),
  })
  .meta({ id: 'StockAlertRuleUpdate' });
export type StockAlertRuleUpdate = z.infer<typeof StockAlertRuleUpdateSchema>;

/** Confere o limite contra o catálogo (a API e o formulário usam a mesma regra). */
export function stockAlertRuleProblem(kind: StockAlertKind, input: StockAlertRuleUpdate): string | null {
  const def = STOCK_ALERT_RULE_CATALOG[kind];
  if (def.locked && (!input.enabled || input.priority !== null))
    return 'Este alerta não pode ser desligado nem mudar de prioridade.';
  if (def.notificationRoutine && !input.enabled) return 'Ligue e desligue este alerta em Configurações › Avisos.';
  if (input.threshold === null) return null;
  if (!def.threshold) return 'Este alerta não tem limite.';
  if (input.threshold < def.threshold.min || input.threshold > def.threshold.max) {
    return `Informe um valor entre ${String(def.threshold.min)} e ${String(def.threshold.max)}.`;
  }
  return null;
}

// ---------------------------------------------------------------- relatórios programados (seções 41 e 43)

export const STOCK_SCHEDULED_REPORT_KINDS = [
  'weekly_stock',
  'monthly_losses',
  'monthly_profitability',
  'monthly_suppliers',
] as const;
export const StockScheduledReportKindSchema = z.enum(STOCK_SCHEDULED_REPORT_KINDS, { error: 'Selecione o relatório' });
export type StockScheduledReportKind = z.infer<typeof StockScheduledReportKindSchema>;

export const STOCK_SCHEDULED_REPORT_CATALOG: Record<
  StockScheduledReportKind,
  { readonly label: string; readonly cadence: 'weekly' | 'monthly'; readonly costsRequired: boolean }
> = {
  weekly_stock: { label: 'Relatório semanal de estoque', cadence: 'weekly', costsRequired: false },
  monthly_losses: { label: 'Relatório mensal de perdas', cadence: 'monthly', costsRequired: false },
  monthly_profitability: { label: 'Relatório mensal de rentabilidade', cadence: 'monthly', costsRequired: true },
  monthly_suppliers: { label: 'Relatório mensal de fornecedores', cadence: 'monthly', costsRequired: true },
};

export const STOCK_SCHEDULED_REPORT_COLUMN_TYPES = ['text', 'integer', 'money', 'percent', 'date'] as const;
export const StockScheduledReportColumnSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(STOCK_SCHEDULED_REPORT_COLUMN_TYPES),
  /** Coluna de custo: some sem `stock.costs.read`. */
  cost: z.boolean(),
});
export type StockScheduledReportColumn = z.infer<typeof StockScheduledReportColumnSchema>;

/** Valor de célula: dinheiro em texto decimal ("1234.50"), percentual em número (12.5), data ISO. */
export const StockScheduledReportCellSchema = z.union([z.string(), z.number(), z.null()]);

export const StockScheduledReportSummarySchema = z
  .object({
    id: UuidSchema,
    kind: StockScheduledReportKindSchema,
    label: z.string(),
    periodKey: z.string(),
    periodFrom: IsoDateSchema,
    periodTo: IsoDateSchema,
    generatedAt: IsoDateTimeSchema,
    rowCount: Count,
  })
  .meta({ id: 'StockScheduledReportSummary' });
export type StockScheduledReportSummary = z.infer<typeof StockScheduledReportSummarySchema>;

/** `GET /stock/scheduled-reports` (`stock.read`): os mais novos primeiro; rentabilidade e fornecedores só com custos. */
export const StockScheduledReportListQuerySchema = CursorQuerySchema.extend({
  kind: StockScheduledReportKindSchema.optional(),
});
export type StockScheduledReportListQuery = z.input<typeof StockScheduledReportListQuerySchema>;
export type StockScheduledReportListQueryParsed = z.output<typeof StockScheduledReportListQuerySchema>;
export const StockScheduledReportPageSchema = pageOf(StockScheduledReportSummarySchema).meta({
  id: 'StockScheduledReportPage',
});
export type StockScheduledReportPage = z.infer<typeof StockScheduledReportPageSchema>;

/**
 * `GET /stock/scheduled-reports/:id` (`stock.read`): as linhas das unidades que a pessoa lê; sem `stock.costs.read`,
 * sem as colunas de custo. `GET /stock/scheduled-reports/:id/export` (`reports.export`, auditado): o mesmo em CSV.
 */
export const StockScheduledReportSchema = StockScheduledReportSummarySchema.extend({
  /** Nome da rede (identificação da empresa no relatório). */
  company: z.string(),
  columns: z.array(StockScheduledReportColumnSchema),
  rows: z.array(z.record(z.string(), StockScheduledReportCellSchema)),
  totals: z.record(z.string(), StockScheduledReportCellSchema).nullable(),
  /** Colunas de custo escondidas (sem `stock.costs.read`). */
  costsHidden: z.boolean(),
  /** Linhas de unidades que a pessoa não lê ficaram de fora. */
  unitsHidden: z.boolean(),
  /** Observações do relatório (de onde vêm os números, o que não entra). */
  notes: z.array(z.string()),
}).meta({ id: 'StockScheduledReport' });
export type StockScheduledReport = z.infer<typeof StockScheduledReportSchema>;

// ---------------------------------------------------------------- rotinas automáticas (seção 41)

export const STOCK_ROUTINES = [
  'daily_expiry',
  'daily_critical_stock',
  'daily_reservations',
  'daily_appointments',
  'daily_rupture',
  'daily_transfer_suggestions',
  'daily_purchase_suggestions',
  'daily_integrity',
  'weekly_stock_report',
  'monthly_losses_report',
  'monthly_profitability_report',
  'monthly_suppliers_report',
] as const;
export const StockRoutineSchema = z.enum(STOCK_ROUTINES, { error: 'Selecione a rotina' });
export type StockRoutine = z.infer<typeof StockRoutineSchema>;

/** Contagens que cada rotina guarda por unidade (nunca dado pessoal). */
export const STOCK_ROUTINE_COUNT_KEYS = [
  'expiring30Lots',
  'expiring30Doses',
  'expiring60Doses',
  'expiring90Doses',
  'expiredWithBalanceLots',
  'awaitingDisposalDoses',
  'belowMinimum',
  'outOfStock',
  'aboveMaximum',
  'activeReservations',
  'reservedDoses',
  'reservationDivergences',
  'appointments7d',
  'doses7d',
  'dosesWithoutStock7d',
  'rupture7d',
  'rupture15d',
  'rupture30d',
  'transferSuggestions',
  'transferSuggestedDoses',
  'pendingTransfers',
  'purchaseRecommended',
  'purchaseRecommendedDoses',
  'ledgerDivergences',
  'blockedMismatches',
  'expiredFreeLots',
  'reportRows',
  // (0.57.0, ADR-0045) Cadastro pendente do saldo inicial.
  'pendingRegistrationDoses',
  'pendingLedgerDivergences',
] as const;
export const StockRoutineCountKeySchema = z.enum(STOCK_ROUTINE_COUNT_KEYS);
export type StockRoutineCountKey = z.infer<typeof StockRoutineCountKeySchema>;
export const STOCK_ROUTINE_COUNT_LABELS: Record<StockRoutineCountKey, string> = {
  expiring30Lots: 'Lotes que vencem em 30 dias',
  expiring30Doses: 'Doses que vencem em 30 dias',
  expiring60Doses: 'Doses que vencem em 60 dias',
  expiring90Doses: 'Doses que vencem em 90 dias',
  expiredWithBalanceLots: 'Lotes vencidos com saldo',
  awaitingDisposalDoses: 'Doses vencidas aguardando descarte',
  belowMinimum: 'Vacinas abaixo do mínimo',
  outOfStock: 'Vacinas com estoque zerado',
  aboveMaximum: 'Vacinas acima do máximo',
  activeReservations: 'Reservas ativas',
  reservedDoses: 'Doses reservadas',
  reservationDivergences: 'Saldos com reserva inconsistente',
  appointments7d: 'Agendamentos nos próximos 7 dias',
  doses7d: 'Doses agendadas nos próximos 7 dias',
  dosesWithoutStock7d: 'Doses agendadas sem estoque reservado',
  rupture7d: 'Vacinas que podem faltar em 7 dias',
  rupture15d: 'Vacinas que podem faltar em 15 dias',
  rupture30d: 'Vacinas que podem faltar em 30 dias',
  transferSuggestions: 'Transferências sugeridas',
  transferSuggestedDoses: 'Doses em transferências sugeridas',
  pendingTransfers: 'Transferências pendentes',
  purchaseRecommended: 'Compras recomendadas',
  purchaseRecommendedDoses: 'Doses em compras recomendadas',
  ledgerDivergences: 'Saldos divergentes do livro-razão',
  blockedMismatches: 'Bloqueado diferente dos bloqueios abertos',
  expiredFreeLots: 'Lotes vencidos com dose livre',
  reportRows: 'Linhas do relatório',
  pendingRegistrationDoses: 'Doses com cadastro pendente',
  pendingLedgerDivergences: 'Cadastros pendentes divergentes do livro-razão',
};

export const STOCK_ROUTINE_CADENCES = ['daily', 'weekly', 'monthly'] as const;
export type StockRoutineCadence = (typeof STOCK_ROUTINE_CADENCES)[number];

export const STOCK_ROUTINE_CATALOG: Record<
  StockRoutine,
  {
    readonly label: string;
    readonly cadence: StockRoutineCadence;
    readonly description: string;
    readonly counts: readonly StockRoutineCountKey[];
    readonly report: StockScheduledReportKind | null;
  }
> = {
  daily_expiry: {
    label: 'Análise diária de vencimentos',
    cadence: 'daily',
    description: 'Lotes e doses que vencem em 30, 60 e 90 dias, vencidos com saldo e doses aguardando descarte.',
    counts: [
      'expiring30Lots',
      'expiring30Doses',
      'expiring60Doses',
      'expiring90Doses',
      'expiredWithBalanceLots',
      'awaitingDisposalDoses',
    ],
    report: null,
  },
  daily_critical_stock: {
    label: 'Análise diária de estoque crítico',
    cadence: 'daily',
    description: 'Vacinas abaixo do mínimo, com estoque zerado e acima do máximo, por unidade.',
    counts: ['belowMinimum', 'outOfStock', 'aboveMaximum'],
    report: null,
  },
  daily_reservations: {
    label: 'Análise diária de reservas',
    cadence: 'daily',
    description: 'Reservas ativas, doses reservadas e saldos em que o reservado não bate com as reservas da agenda.',
    counts: ['activeReservations', 'reservedDoses', 'reservationDivergences'],
    report: null,
  },
  daily_appointments: {
    label: 'Verificação dos agendamentos futuros',
    cadence: 'daily',
    description: 'Agendamentos e doses dos próximos 7 dias e as doses ainda sem estoque reservado.',
    counts: ['appointments7d', 'doses7d', 'dosesWithoutStock7d'],
    report: null,
  },
  daily_rupture: {
    label: 'Atualização da previsão de ruptura',
    cadence: 'daily',
    description: 'Vacinas que podem faltar em 7, 15 e 30 dias, pela saída média, pela agenda e pelos pacotes.',
    counts: ['rupture7d', 'rupture15d', 'rupture30d'],
    report: null,
  },
  daily_transfer_suggestions: {
    label: 'Atualização das sugestões de transferência',
    cadence: 'daily',
    description: 'Transferências sugeridas entre as unidades e as transferências pendentes.',
    counts: ['transferSuggestions', 'transferSuggestedDoses', 'pendingTransfers'],
    report: null,
  },
  daily_purchase_suggestions: {
    label: 'Atualização das sugestões de compra',
    cadence: 'daily',
    description: 'Vacinas com compra recomendada e as doses sugeridas (a compra continua sendo de uma pessoa).',
    counts: ['purchaseRecommended', 'purchaseRecommendedDoses'],
    report: null,
  },
  daily_integrity: {
    label: 'Conferência de integridade do estoque',
    cadence: 'daily',
    description:
      'Saldo × livro-razão, reservado × reservas da agenda, bloqueado × bloqueios abertos, lotes vencidos com dose livre e cadastros pendentes × o razão deles (tudo deve dar zero), e as doses com cadastro pendente.',
    counts: [
      'ledgerDivergences',
      'reservationDivergences',
      'blockedMismatches',
      'expiredFreeLots',
      'pendingLedgerDivergences',
      'pendingRegistrationDoses',
    ],
    report: null,
  },
  weekly_stock_report: {
    label: 'Relatório semanal de estoque',
    cadence: 'weekly',
    description: 'Posição do estoque por unidade e vacina na segunda-feira, com a situação de cada uma.',
    counts: ['reportRows'],
    report: 'weekly_stock',
  },
  monthly_losses_report: {
    label: 'Relatório mensal de perdas',
    cadence: 'monthly',
    description: 'Perdas do mês anterior por unidade, vacina e motivo.',
    counts: ['reportRows'],
    report: 'monthly_losses',
  },
  monthly_profitability_report: {
    label: 'Relatório mensal de rentabilidade',
    cadence: 'monthly',
    description: 'Receita, custo e margem do mês anterior por unidade e vacina (só com permissão de custos).',
    counts: ['reportRows'],
    report: 'monthly_profitability',
  },
  monthly_suppliers_report: {
    label: 'Relatório mensal de fornecedores',
    cadence: 'monthly',
    description: 'Compras do mês anterior por fornecedor e vacina, com o custo por dose (só com permissão de custos).',
    counts: ['reportRows'],
    report: 'monthly_suppliers',
  },
};

/** Novas tentativas automáticas depois de uma falha (minutos); depois, só "Reprocessar". */
export const STOCK_ROUTINE_RETRY_MINUTES = [15, 60, 240] as const;
/** Hora local (fuso da primeira unidade da rede) a partir da qual as rotinas do dia rodam. */
export const STOCK_ROUTINE_START_HOUR = 6;

export const STOCK_ROUTINE_RUN_STATUSES = ['running', 'succeeded', 'failed'] as const;
export const StockRoutineRunStatusSchema = z.enum(STOCK_ROUTINE_RUN_STATUSES);
export type StockRoutineRunStatus = z.infer<typeof StockRoutineRunStatusSchema>;
export const STOCK_ROUTINE_RUN_STATUS_LABELS: Record<StockRoutineRunStatus, string> = {
  running: 'Rodando',
  succeeded: 'Concluída',
  failed: 'Falhou',
};

export const StockRoutineCountsSchema = z.partialRecord(StockRoutineCountKeySchema, Count);
export type StockRoutineCounts = z.infer<typeof StockRoutineCountsSchema>;

export const StockRoutineRunSchema = z
  .object({
    id: UuidSchema,
    routine: StockRoutineSchema,
    periodKey: z.string(),
    periodFrom: IsoDateSchema,
    periodTo: IsoDateSchema,
    attempt: z.number().int().min(1),
    status: StockRoutineRunStatusSchema,
    startedAt: IsoDateTimeSchema,
    finishedAt: IsoDateTimeSchema.nullable(),
    /** Próxima tentativa automática (só na falha, até a terceira). */
    nextAttemptAt: IsoDateTimeSchema.nullable(),
    /** Código técnico do erro (nunca dado pessoal). */
    errorCode: z.string().nullable(),
    /** Quem pediu o reprocessamento; vazio = a própria rotina. */
    requestedBy: z.string().nullable(),
    /** Contagens das unidades que a pessoa lê (somadas em `totals`). */
    totals: StockRoutineCountsSchema.nullable(),
    units: z.array(z.object({ unitId: UuidSchema, unitName: z.string(), counts: StockRoutineCountsSchema })).nullable(),
    /** O relatório gravado (rotinas de relatório). */
    reportId: UuidSchema.nullable(),
  })
  .meta({ id: 'StockRoutineRun' });
export type StockRoutineRun = z.infer<typeof StockRoutineRunSchema>;

export const StockRoutineStateSchema = z
  .object({
    routine: StockRoutineSchema,
    label: z.string(),
    cadence: z.enum(STOCK_ROUTINE_CADENCES),
    description: z.string(),
    /** O período que a rotina deve cobrir agora (dia, semana ISO ou mês) e se já está devida. */
    currentPeriodKey: z.string(),
    due: z.boolean(),
    lastRun: StockRoutineRunSchema.nullable(),
    lastSuccessAt: IsoDateTimeSchema.nullable(),
    /** Pode reprocessar: o período atual está devido, sem execução concluída e sem uma rodando. */
    canReprocess: z.boolean(),
  })
  .meta({ id: 'StockRoutineState' });
export type StockRoutineState = z.infer<typeof StockRoutineStateSchema>;

/** `GET /stock/routines` (`stock.read`). */
export const StockRoutineListSchema = z
  .object({
    items: z.array(StockRoutineStateSchema),
    /** Fuso usado para o dia das rotinas (o da primeira unidade da rede). */
    timezone: z.string(),
    canManage: z.boolean(),
  })
  .meta({ id: 'StockRoutineList' });
export type StockRoutineList = z.infer<typeof StockRoutineListSchema>;

/** `GET /stock/routines/runs` (`stock.read`): o histórico de execuções, as mais novas primeiro. */
export const StockRoutineRunListQuerySchema = CursorQuerySchema.extend({ routine: StockRoutineSchema.optional() });
export type StockRoutineRunListQuery = z.input<typeof StockRoutineRunListQuerySchema>;
export type StockRoutineRunListQueryParsed = z.output<typeof StockRoutineRunListQuerySchema>;
export const StockRoutineRunPageSchema = pageOf(StockRoutineRunSchema).meta({ id: 'StockRoutineRunPage' });
export type StockRoutineRunPage = z.infer<typeof StockRoutineRunPageSchema>;

/*
 * `POST /stock/routines/:routine/run` (`stock.settings.manage` na rede toda; auditado): reprocessa o período atual.
 * Roda na hora e responde 200 com a execução já terminada (concluída ou falha, com o código). `409 stock.routine_not_due` (período ainda não chegou), `409 stock.routine_done` (já
 * concluída) e `409 stock.routine_running` (uma rodando).
 */

// ---------------------------------------------------------------- resumo gerencial diário (seção 41)

export const STOCK_DAILY_SUMMARY_ITEMS = [
  'criticalStock',
  'expiring30Doses',
  'purchaseRecommended',
  'pendingTransfers',
  'rupture7d',
  'integrityIssues',
  // (0.57.0, ADR-0045) Doses do saldo inicial com cadastro pendente.
  'registrationPending',
] as const;
export const StockDailySummaryItemKeySchema = z.enum(STOCK_DAILY_SUMMARY_ITEMS);
export type StockDailySummaryItemKey = z.infer<typeof StockDailySummaryItemKeySchema>;
export const STOCK_DAILY_SUMMARY_ITEM_LABELS: Record<StockDailySummaryItemKey, string> = {
  criticalStock: 'Vacinas com estoque crítico',
  expiring30Doses: 'Doses que vencem em 30 dias',
  purchaseRecommended: 'Compras recomendadas',
  pendingTransfers: 'Transferências pendentes',
  rupture7d: 'Vacinas que podem faltar em 7 dias',
  integrityIssues: 'Problemas na conferência de integridade',
  registrationPending: 'Doses com cadastro pendente',
};

/** `GET /stock/daily-summary?unitId` (`stock.read`): o retrato das rotinas do dia, nas unidades que a pessoa lê. */
export const StockDailySummaryQuerySchema = z.object({ unitId: UuidSchema.optional() });
export type StockDailySummaryQuery = z.input<typeof StockDailySummaryQuerySchema>;
export const StockDailySummarySchema = z
  .object({
    /** O dia das rotinas (vazio enquanto nenhuma rodou hoje). */
    date: IsoDateSchema.nullable(),
    generatedAt: IsoDateTimeSchema.nullable(),
    /** "Estoque Saúde Livre: 5 vacinas com estoque crítico, …" (vazio sem rotina do dia). */
    text: z.string().nullable(),
    items: z.array(
      z.object({
        key: StockDailySummaryItemKeySchema,
        label: z.string(),
        value: Count,
        /** Contagem por unidade × vacina, somada entre as unidades. */
        routine: StockRoutineSchema,
      }),
    ),
    /** Rotinas do dia que ainda não concluíram (o resumo fica parcial). */
    missing: z.array(StockRoutineSchema),
  })
  .meta({ id: 'StockDailySummary' });
export type StockDailySummary = z.infer<typeof StockDailySummarySchema>;

// ---------------------------------------------------------------- histórico das movimentações (seção 47)

export const STOCK_AUDIT_DOCUMENT_TYPES = [
  'receipt',
  'stock_transfer',
  'stock_inventory',
  'stock_block',
  'stock_request',
  'stock_disposal',
  'vaccine_application',
  'sale',
] as const;
export const StockAuditDocumentTypeSchema = z.enum(STOCK_AUDIT_DOCUMENT_TYPES);
export type StockAuditDocumentType = z.infer<typeof StockAuditDocumentTypeSchema>;
export const STOCK_AUDIT_DOCUMENT_TYPE_LABELS: Record<StockAuditDocumentType, string> = {
  receipt: 'Nota fiscal',
  stock_transfer: 'Transferência',
  stock_inventory: 'Contagem do estoque',
  stock_block: 'Bloqueio',
  stock_request: 'Pedido de aprovação',
  stock_disposal: 'Descarte',
  vaccine_application: 'Aplicação',
  sale: 'Venda',
};

const BalanceSnapshotSchema = z.object({
  onHand: z.number().int(),
  reserved: z.number().int(),
  blocked: z.number().int(),
  /** Físico − reservado − bloqueado. */
  available: z.number().int(),
});

/**
 * `GET /stock/audit/movements` (`stock.read` na unidade): sem `unitId`, todas as unidades que a pessoa lê. `recordedBy:
 * 'system'` filtra as rotinas. Período pelo dia da unidade, até 366 dias.
 */
export const StockAuditMovementQuerySchema = CursorQuerySchema.extend({
  unitId: UuidSchema.optional(),
  vaccineId: UuidSchema.optional(),
  lotId: UuidSchema.optional(),
  kind: StockMovementKindSchema.optional(),
  recordedBy: z.union([UuidSchema, z.literal('system')]).optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
});
export type StockAuditMovementQuery = z.input<typeof StockAuditMovementQuerySchema>;
export type StockAuditMovementQueryParsed = z.output<typeof StockAuditMovementQuerySchema>;

export const StockAuditMovementSchema = z
  .object({
    id: UuidSchema,
    recordedAt: IsoDateTimeSchema,
    unitId: UuidSchema,
    unitName: z.string(),
    kind: StockMovementKindSchema,
    vaccineId: UuidSchema,
    vaccineName: z.string(),
    tradeName: z.string(),
    lotId: UuidSchema,
    lotNumber: z.string(),
    expiresOn: IsoDateSchema,
    onHandDelta: z.number().int(),
    reservedDelta: z.number().int(),
    blockedDelta: z.number().int(),
    /** Saldo do lote na unidade antes e depois deste movimento (soma do livro-razão, na ordem do registro). */
    before: BalanceSnapshotSchema,
    after: BalanceSnapshotSchema,
    /** O documento ligado (sem o nome da pessoa vacinada). */
    document: z.object({ type: StockAuditDocumentTypeSchema, id: UuidSchema, label: z.string() }).nullable(),
    reason: z.string().nullable(),
    note: z.string().nullable(),
    /** Quem registrou; vazio = rotina do sistema. */
    recordedBy: z.object({ id: UuidSchema, name: z.string() }).nullable(),
    /** Quem autorizou (pedido aprovado, contagem aprovada ou avaliação técnica), quando houver. */
    authorizedBy: z.object({ id: UuidSchema, name: z.string() }).nullable(),
    reversesId: UuidSchema.nullable(),
    reversedById: UuidSchema.nullable(),
  })
  .meta({ id: 'StockAuditMovement' });
export type StockAuditMovement = z.infer<typeof StockAuditMovementSchema>;
export const StockAuditMovementPageSchema = pageOf(StockAuditMovementSchema).meta({ id: 'StockAuditMovementPage' });
export type StockAuditMovementPage = z.infer<typeof StockAuditMovementPageSchema>;

/** Linhas máximas do CSV do histórico (`GET /stock/audit/movements/export`, `reports.export`, auditado). */
export const STOCK_AUDIT_EXPORT_MAX_ROWS = 20_000;
/** Período máximo do histórico (dias). */
export const STOCK_AUDIT_MAX_DAYS = 366;
