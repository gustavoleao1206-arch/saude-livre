import { z } from 'zod';
import { IsoDateTimeSchema, listOf, UuidSchema } from './common.js';
import { FinanceAlertKindSchema } from './finance-reports.js';
import { SalesAlertKindSchema } from './sales.js';
import { StockAlertKindSchema, StockAlertSchema } from './stock.js';

// ADR-0025 (M14a e M14c): a central de avisos junta, na hora, os alertas que os módulos já calculam para quem lê, na
// unidade pedida. Sem tabela de avisos: só o "visto" por pessoa e a configuração das rotinas prontas da rede.

/** `companies` (0.89.0, ADR-0067): os prazos dos contratos de empresa. */
export const NOTIFICATION_SOURCES = ['stock', 'finance', 'sales', 'companies'] as const;
export const NotificationSourceSchema = z.enum(NOTIFICATION_SOURCES);
export type NotificationSource = z.infer<typeof NotificationSourceSchema>;
export const NOTIFICATION_SOURCE_LABELS: Record<NotificationSource, string> = {
  stock: 'Estoque',
  finance: 'Financeiro',
  sales: 'Vendas e caixa',
  companies: 'Empresas e contratos',
};

export const CONTRACT_ALERT_KINDS = ['contract_renewal', 'contract_ends', 'contract_adjustment'] as const;
export const ContractAlertKindSchema = z.enum(CONTRACT_ALERT_KINDS);
export type ContractAlertKind = z.infer<typeof ContractAlertKindSchema>;

/** `módulo:tipo:entidade` (a entidade, ou a unidade quando o alerta não aponta uma). */
export const NOTIFICATION_KEY_PATTERN = /^(stock|finance|sales|companies):[a-z_]{3,60}:[0-9a-z-]{4,36}$/;
export const NotificationKeySchema = z
  .string({ error: 'Chave do aviso inválida' })
  .max(120)
  .regex(NOTIFICATION_KEY_PATTERN, 'Chave do aviso inválida');

const common = {
  key: NotificationKeySchema,
  severity: z.enum(['info', 'warning', 'critical']),
  unitId: UuidSchema.nullable(),
  unitName: z.string().nullable(),
  /** Texto pt-BR pronto do módulo, sem dado pessoal. */
  message: z.string(),
  /** A entidade do alerta, para o link da tela (nula quando o alerta é da unidade). */
  refId: UuidSchema.nullable(),
  /** A data do alerta: o vencimento ou o momento em que nasceu. */
  at: z.string(),
  seen: z.boolean(),
};

export const NotificationSchema = z
  .discriminatedUnion('source', [
    z.object({
      source: z.literal('stock'),
      kind: StockAlertKindSchema,
      entityType: StockAlertSchema.shape.entityType,
      ...common,
    }),
    z.object({ source: z.literal('finance'), kind: FinanceAlertKindSchema, entityType: z.null(), ...common }),
    z.object({ source: z.literal('sales'), kind: SalesAlertKindSchema, entityType: z.null(), ...common }),
    z.object({ source: z.literal('companies'), kind: ContractAlertKindSchema, entityType: z.null(), ...common }),
  ])
  .meta({ id: 'Notification' });
export type Notification = z.infer<typeof NotificationSchema>;

export const NotificationListSchema = z
  .object({ items: z.array(NotificationSchema), unseen: z.number().int().min(0) })
  .meta({ id: 'NotificationList' });
export type NotificationList = z.infer<typeof NotificationListSchema>;

/** `GET /notifications?unitId` (sessão completa; cada módulo entra só com a leitura dele na unidade). */
export const NotificationQuerySchema = z.object({ unitId: z.uuid({ error: 'Selecione a unidade' }) });
export type NotificationQuery = z.input<typeof NotificationQuerySchema>;

/** `POST /notifications/seen` (`Idempotency-Key`): marca como vistos os avisos da própria pessoa. */
export const NotificationSeenRequestSchema = z
  .object({
    keys: z
      .array(NotificationKeySchema, { error: 'Informe os avisos' })
      .min(1, 'Informe os avisos')
      .max(200)
      .refine((keys) => new Set(keys).size === keys.length, 'O mesmo aviso aparece duas vezes'),
  })
  .meta({ id: 'NotificationSeenRequest' });
export type NotificationSeenRequest = z.input<typeof NotificationSeenRequestSchema>;
export const NotificationSeenResponseSchema = z
  .object({ marked: z.number().int().min(0) })
  .meta({ id: 'NotificationSeenResponse' });
export type NotificationSeenResponse = z.infer<typeof NotificationSeenResponseSchema>;

// ---------------------------------------------------------------- rotinas prontas (M14c)

export const NOTIFICATION_ROUTINES = [
  'temperature_reading_late',
  'lot_expiring',
  'transfer_to_receive',
  'package_dose_overdue',
  'title_overdue',
  'cash_session_day_over',
  // (0.40.0, ADR-0038) Conferência do estoque físico.
  'daily_stock_check',
  'inventory_overdue',
  'open_vial_expired',
] as const;
export const NotificationRoutineSchema = z.enum(NOTIFICATION_ROUTINES, { error: 'Selecione a rotina' });
export type NotificationRoutine = z.infer<typeof NotificationRoutineSchema>;

/** Catálogo fixo: de que módulo e de qual alerta vem cada rotina, o rótulo e o prazo em dias (quando houver). */
export const NOTIFICATION_ROUTINE_CATALOG: Record<
  NotificationRoutine,
  {
    readonly source: NotificationSource;
    readonly kind: string;
    readonly label: string;
    readonly days: { readonly min: number; readonly max: number; readonly default: number } | null;
  }
> = {
  temperature_reading_late: {
    source: 'stock',
    kind: 'temperature_reading_late',
    label: 'Temperatura sem registro no horário',
    days: null,
  },
  lot_expiring: {
    source: 'stock',
    kind: 'lot_expiring',
    label: 'Lote perto do vencimento',
    days: { min: 1, max: 90, default: 30 },
  },
  transfer_to_receive: {
    source: 'stock',
    kind: 'transfer_to_receive',
    label: 'Transferência a receber',
    days: null,
  },
  package_dose_overdue: {
    source: 'sales',
    kind: 'package_dose_overdue',
    label: 'Dose de pacote atrasada',
    days: null,
  },
  title_overdue: { source: 'finance', kind: 'title_overdue', label: 'Título vencido', days: null },
  cash_session_day_over: {
    source: 'sales',
    kind: 'cash_session_day_over',
    label: 'Caixa aberto de um dia anterior',
    days: null,
  },
  daily_stock_check: {
    source: 'stock',
    kind: 'daily_check_pending',
    label: 'Conferência do estoque do dia',
    days: null,
  },
  /** O prazo é o intervalo máximo entre dois inventários completos aprovados na unidade. */
  inventory_overdue: {
    source: 'stock',
    kind: 'inventory_overdue',
    label: 'Inventário completo atrasado',
    days: { min: 1, max: 180, default: 30 },
  },
  open_vial_expired: {
    source: 'stock',
    kind: 'open_vial_expired',
    label: 'Frasco multidose aberto vencido',
    days: null,
  },
};

export const NotificationSettingSchema = z
  .object({
    routine: NotificationRoutineSchema,
    enabled: z.boolean(),
    /** Prazo em dias, só nas rotinas que têm (`NOTIFICATION_ROUTINE_CATALOG[r].days`); senão, nulo. */
    days: z.number().int().nullable(),
    updatedAt: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'NotificationSetting' });
export type NotificationSetting = z.infer<typeof NotificationSettingSchema>;
export const NotificationSettingListSchema = listOf(NotificationSettingSchema).meta({ id: 'NotificationSettingList' });
export type NotificationSettingList = z.infer<typeof NotificationSettingListSchema>;

/** `PUT /notification-settings` (`admin.settings.manage`, só de rede): todas as rotinas, com o prazo quando houver. */
export const NotificationSettingsUpdateSchema = z
  .object({
    items: z
      .array(
        z.object({
          routine: NotificationRoutineSchema,
          enabled: z.boolean({ error: 'Informe se a rotina fica ligada' }),
          days: z.number({ error: 'Informe os dias' }).int().nullable().optional(),
        }),
      )
      .length(NOTIFICATION_ROUTINES.length, 'Envie todas as rotinas')
      .refine(
        (items) => new Set(items.map((i) => i.routine)).size === items.length,
        'A mesma rotina aparece duas vezes',
      )
      .superRefine((items, ctx) => {
        items.forEach((item, i) => {
          const days = NOTIFICATION_ROUTINE_CATALOG[item.routine].days;
          const value = item.days ?? null;
          if (days === null && value !== null) {
            ctx.addIssue({ code: 'custom', path: [i, 'days'], message: 'Esta rotina não tem prazo' });
          } else if (days && (value === null || value < days.min || value > days.max)) {
            ctx.addIssue({ code: 'custom', path: [i, 'days'], message: `Informe de ${days.min} a ${days.max} dias` });
          }
        });
      }),
  })
  .meta({ id: 'NotificationSettingsUpdate' });
export type NotificationSettingsUpdate = z.input<typeof NotificationSettingsUpdateSchema>;
