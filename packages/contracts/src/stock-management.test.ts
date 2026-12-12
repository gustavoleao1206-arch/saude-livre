import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_ROUTINES,
  STOCK_ALERT_KIND_LABELS,
  STOCK_ALERT_KINDS,
  STOCK_ALERT_RULE_CATALOG,
  STOCK_AUDIT_DOCUMENT_TYPE_LABELS,
  STOCK_DAILY_SUMMARY_ITEM_LABELS,
  STOCK_ROUTINE_CATALOG,
  STOCK_ROUTINE_COUNT_KEYS,
  STOCK_ROUTINE_COUNT_LABELS,
  STOCK_ROUTINES,
  STOCK_SCHEDULED_REPORT_CATALOG,
  STOCK_SCHEDULED_REPORT_KINDS,
  StockAlertRuleUpdateSchema,
  StockAuditMovementQuerySchema,
  stockAlertKeyOf,
  stockAlertRuleProblem,
  stockAlertSeverityOf,
  stockAlertThresholdOf,
} from './index.js';

const UUID = '0193b9e0-0000-7000-8000-000000000001';

describe('central de alertas (ADR-0045, etapa 5)', () => {
  it('todo tipo tem rótulo e regra; os travados são críticos e não dependem da central de avisos', () => {
    for (const kind of STOCK_ALERT_KINDS) {
      expect(STOCK_ALERT_KIND_LABELS[kind]).toBeTruthy();
      const def = STOCK_ALERT_RULE_CATALOG[kind];
      expect(def).toBeDefined();
      if (def.locked) {
        expect(def.defaultPriority).toBe('critical');
        expect(def.notificationRoutine).toBeNull();
        expect(def.threshold).toBeNull();
      }
      if (def.notificationRoutine) expect(NOTIFICATION_ROUTINES).toContain(def.notificationRoutine);
      if (def.threshold) {
        expect(def.threshold.min).toBeLessThanOrEqual(def.threshold.default);
        expect(def.threshold.default).toBeLessThanOrEqual(def.threshold.max);
      }
    }
    expect(Object.keys(STOCK_ALERT_RULE_CATALOG).sort()).toEqual([...STOCK_ALERT_KINDS].sort());
    // Segurança sanitária e integridade do saldo: nunca desligam.
    for (const kind of [
      'lot_expired_with_balance',
      'recall_active',
      'temperature_out_of_range',
      'quarantine_awaiting_evaluation',
      'ledger_divergence',
      'reservation_inconsistent',
    ] as const) {
      expect(STOCK_ALERT_RULE_CATALOG[kind].locked).toBe(true);
    }
    expect(STOCK_ALERT_RULE_CATALOG.acquisition_cost_increase.costs).toBe(true);
    expect(STOCK_ALERT_RULE_CATALOG.margin_below_target.costs).toBe(true);
  });

  it('a gravidade antiga sai da prioridade (alto e médio são "aviso") e a chave junta tipo, unidade e registro', () => {
    expect(stockAlertSeverityOf('critical')).toBe('critical');
    expect(stockAlertSeverityOf('high')).toBe('warning');
    expect(stockAlertSeverityOf('medium')).toBe('warning');
    expect(stockAlertSeverityOf('info')).toBe('info');
    expect(stockAlertKeyOf('below_minimum', UUID, UUID)).toBe(`below_minimum:${UUID}:${UUID}`);
    expect(stockAlertKeyOf('recall_active', null, UUID)).toBe(`recall_active:rede:${UUID}`);
  });

  it('a regra: travado não desliga nem muda de prioridade; o interruptor da central de avisos fica lá; limite no intervalo', () => {
    const on = { enabled: true, priority: null, threshold: null };
    expect(stockAlertRuleProblem('recall_active', on)).toBeNull();
    expect(stockAlertRuleProblem('recall_active', { ...on, enabled: false })).toMatch(/não pode ser desligado/);
    expect(stockAlertRuleProblem('recall_active', { ...on, priority: 'medium' })).toMatch(/não pode/);
    expect(stockAlertRuleProblem('daily_check_pending', { ...on, enabled: false })).toMatch(/Avisos/);
    expect(stockAlertRuleProblem('daily_check_pending', { ...on, priority: 'medium' })).toBeNull();
    expect(stockAlertRuleProblem('below_minimum', { ...on, enabled: false })).toBeNull();
    expect(stockAlertRuleProblem('below_minimum', { ...on, threshold: 5 })).toMatch(/não tem limite/);
    expect(stockAlertRuleProblem('rupture_forecast', { ...on, threshold: 0 })).toMatch(/entre 1 e 60/);
    expect(stockAlertRuleProblem('rupture_forecast', { ...on, threshold: 61 })).toMatch(/entre 1 e 60/);
    expect(stockAlertRuleProblem('rupture_forecast', { ...on, threshold: 14 })).toBeNull();
    expect(stockAlertThresholdOf('rupture_forecast', null)).toBe(7);
    expect(stockAlertThresholdOf('rupture_forecast', 14)).toBe(14);
    expect(stockAlertThresholdOf('no_movement', undefined)).toBe(90);
    expect(stockAlertThresholdOf('below_minimum', 3)).toBeNull();
    expect(StockAlertRuleUpdateSchema.safeParse({ enabled: true, priority: 'urgent', threshold: null }).success).toBe(
      false,
    );
    expect(StockAlertRuleUpdateSchema.safeParse({ enabled: true, priority: 'high', threshold: 1.5 }).success).toBe(
      false,
    );
  });
});

describe('rotinas, resumo e relatórios programados (ADR-0045, etapa 5)', () => {
  it('cada rotina tem catálogo, contagens com rótulo e, se for de relatório, o relatório dela', () => {
    expect(Object.keys(STOCK_ROUTINE_CATALOG).sort()).toEqual([...STOCK_ROUTINES].sort());
    for (const key of STOCK_ROUTINE_COUNT_KEYS) expect(STOCK_ROUTINE_COUNT_LABELS[key]).toBeTruthy();
    const reports = new Set<string>();
    for (const routine of STOCK_ROUTINES) {
      const def = STOCK_ROUTINE_CATALOG[routine];
      expect(def.counts.length).toBeGreaterThan(0);
      if (def.report) {
        reports.add(def.report);
        expect(STOCK_SCHEDULED_REPORT_CATALOG[def.report].cadence).toBe(def.cadence);
      } else {
        expect(def.cadence).toBe('daily');
      }
    }
    expect([...reports].sort()).toEqual([...STOCK_SCHEDULED_REPORT_KINDS].sort());
    expect(STOCK_SCHEDULED_REPORT_CATALOG.monthly_profitability.costsRequired).toBe(true);
    expect(STOCK_SCHEDULED_REPORT_CATALOG.monthly_suppliers.costsRequired).toBe(true);
    expect(STOCK_SCHEDULED_REPORT_CATALOG.weekly_stock.costsRequired).toBe(false);
    expect(Object.keys(STOCK_DAILY_SUMMARY_ITEM_LABELS)).toHaveLength(6);
  });

  it('o histórico filtra por quem registrou (pessoa ou "system") e por tipo; o documento tem rótulo', () => {
    expect(StockAuditMovementQuerySchema.safeParse({ recordedBy: 'system' }).success).toBe(true);
    expect(StockAuditMovementQuerySchema.safeParse({ recordedBy: UUID, kind: 'loss' }).success).toBe(true);
    expect(StockAuditMovementQuerySchema.safeParse({ recordedBy: 'outro' }).success).toBe(false);
    expect(StockAuditMovementQuerySchema.parse({}).limit).toBe(25);
    expect(STOCK_AUDIT_DOCUMENT_TYPE_LABELS.vaccine_application).toBe('Aplicação');
  });
});
