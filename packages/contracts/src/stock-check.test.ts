import { describe, expect, it } from 'vitest';
import { ApplicationLotOptionSchema } from './applications.js';
import {
  NOTIFICATION_ROUTINE_CATALOG,
  NOTIFICATION_ROUTINES,
  NotificationSettingsUpdateSchema,
} from './notifications.js';
import {
  STOCK_ALERT_KIND_LABELS,
  STOCK_ALERT_KINDS,
  STOCK_INVENTORY_STATUS_LABELS,
  StockAlertSchema,
  StockInventoryCreateRequestSchema,
  StockInventoryListQuerySchema,
  StockLossCreateRequestSchema,
  StockOpenVialListQuerySchema,
} from './stock.js';

/** ADR-0038 (0.40.0): a conferência do dia, os avisos novos e o frasco multidose aberto. */
describe('conferência do estoque físico (0.40.0)', () => {
  const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;

  it('o inventário sem o tipo é o completo; a conferência do dia é pedida pelo tipo', () => {
    expect(StockInventoryCreateRequestSchema.parse({ unitId: uuid(1) })).toEqual({ unitId: uuid(1), scope: 'full' });
    expect(StockInventoryCreateRequestSchema.parse({ unitId: uuid(1), scope: 'daily' }).scope).toBe('daily');
    const r = StockInventoryCreateRequestSchema.safeParse({ unitId: uuid(1), scope: 'weekly' });
    expect(r.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['scope', 'Selecione o tipo de contagem'],
    ]);
    expect(StockInventoryListQuerySchema.parse({ scope: 'daily' }).scope).toBe('daily');
    expect(STOCK_INVENTORY_STATUS_LABELS.closed).toBe('Conferido sem diferença');
  });

  it('a perda informa o frasco aberto só quando houver', () => {
    const base = { unitId: uuid(1), lotId: uuid(2), doses: 3, reason: 'opened_vial_expired' };
    expect(StockLossCreateRequestSchema.parse(base).openVialId).toBeNull();
    expect(StockLossCreateRequestSchema.parse({ ...base, openVialId: uuid(3) }).openVialId).toBe(uuid(3));
    expect(StockLossCreateRequestSchema.safeParse({ ...base, openVialId: 'frasco' }).success).toBe(false);
  });

  it('os avisos novos têm rótulo e apontam a contagem, o frasco ou a unidade', () => {
    for (const kind of ['inventory_awaiting_approval', 'daily_check_pending', 'inventory_overdue', 'open_vial_expired'])
      expect(STOCK_ALERT_KINDS).toContain(kind);
    expect(Object.keys(STOCK_ALERT_KIND_LABELS).sort()).toEqual([...STOCK_ALERT_KINDS].sort());
    for (const entityType of ['stock_inventory', 'stock_open_vial', 'unit'])
      expect(
        StockAlertSchema.safeParse({
          kind: 'daily_check_pending',
          severity: 'info',
          // (0.55.0) A prioridade e a chave passaram a ser obrigatórias.
          priority: 'info',
          key: `daily_check_pending:${uuid(1)}:${uuid(2)}`,
          unitId: uuid(1),
          unitName: 'Unidade Fictícia',
          message: 'Conferência do estoque de hoje pendente',
          entityType,
          entityId: uuid(2),
          dueOn: null,
        }).success,
      ).toBe(true);
  });

  it('as rotinas novas ligam os avisos do estoque, e só o inventário atrasado tem prazo (1 a 180 dias)', () => {
    expect(NOTIFICATION_ROUTINE_CATALOG.daily_stock_check).toMatchObject({
      source: 'stock',
      kind: 'daily_check_pending',
    });
    expect(NOTIFICATION_ROUTINE_CATALOG.inventory_overdue).toMatchObject({
      source: 'stock',
      kind: 'inventory_overdue',
      days: { min: 1, max: 180, default: 30 },
    });
    expect(NOTIFICATION_ROUTINE_CATALOG.open_vial_expired).toMatchObject({ kind: 'open_vial_expired', days: null });
    // Toda rotina do estoque aponta um aviso que o estoque conhece.
    for (const r of NOTIFICATION_ROUTINES) {
      const entry = NOTIFICATION_ROUTINE_CATALOG[r];
      if (entry.source === 'stock') expect(STOCK_ALERT_KINDS).toContain(entry.kind);
    }
    const items = (overdue: number | null) =>
      NOTIFICATION_ROUTINES.map((routine) => ({
        routine,
        enabled: true,
        days: routine === 'inventory_overdue' ? overdue : (NOTIFICATION_ROUTINE_CATALOG[routine].days?.default ?? null),
      }));
    expect(NotificationSettingsUpdateSchema.safeParse({ items: items(30) }).success).toBe(true);
    for (const bad of [null, 0, 181]) {
      const r = NotificationSettingsUpdateSchema.safeParse({ items: items(bad) });
      expect(r.error?.issues.map((i) => i.message)).toEqual(['Informe de 1 a 180 dias']);
    }
  });

  it('a opção do lote traz o frasco aberto (nulo sem frasco), e a lista dos frascos mostra os abertos por padrão', () => {
    const lot = {
      lotId: uuid(1),
      lotNumber: 'MD1',
      expiresOn: '2027-06-30',
      productId: uuid(2),
      tradeName: 'Produto Multidose',
      manufacturer: 'Fabricante Fictício',
      availableDoses: 9,
    };
    expect(ApplicationLotOptionSchema.parse(lot).openVial).toBeNull();
    const aberto = { remainingDoses: 9, expiresAt: '2026-12-04T15:00:00.000Z' };
    expect(ApplicationLotOptionSchema.parse({ ...lot, openVial: aberto }).openVial).toEqual(aberto);
    expect(ApplicationLotOptionSchema.safeParse({ ...lot, openVial: { ...aberto, remainingDoses: 0 } }).success).toBe(
      false,
    );
    expect(StockOpenVialListQuerySchema.parse({}).status).toBe('open');
    expect(StockOpenVialListQuerySchema.parse({ status: 'discarded' }).status).toBe('discarded');
  });
});
