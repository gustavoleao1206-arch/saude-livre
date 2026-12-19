import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RECONCILIATION_FIRST_RUN_MS,
  RECONCILIATION_INTERVAL_MS,
  StockReconciliationService,
} from './stock-reconciliation.service.js';

const service = (env: 'test' | 'production') =>
  new StockReconciliationService(
    { activeTenantIds: vi.fn().mockResolvedValue([]) } as never,
    {} as never,
    {} as never,
    {} as never,
    { NODE_ENV: env },
  );

describe('agenda da conferência diária do razão', () => {
  afterEach(() => vi.useRealTimers());

  it('não roda na subida: a primeira passada vem 15 minutos depois e, então, a cada 24 h', () => {
    vi.useFakeTimers();
    const s = service('production');
    const run = vi
      .spyOn(s, 'runOnce')
      .mockResolvedValue({ tenants: 0, unitsWithDivergence: 0, entitiesWithCostDivergence: 0, recorded: 0 });
    s.onApplicationBootstrap();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RECONCILIATION_FIRST_RUN_MS);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(RECONCILIATION_INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(2);
    s.onModuleDestroy();
    vi.advanceTimersByTime(RECONCILIATION_INTERVAL_MS);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('a API fechada antes da primeira passada não roda nada; nos testes não agenda', () => {
    vi.useFakeTimers();
    const prod = service('production');
    const run = vi.spyOn(prod, 'runOnce');
    prod.onApplicationBootstrap();
    prod.onModuleDestroy();
    vi.advanceTimersByTime(RECONCILIATION_FIRST_RUN_MS * 2);
    expect(run).not.toHaveBeenCalled();
    const test = service('test');
    const none = vi.spyOn(test, 'runOnce');
    test.onApplicationBootstrap();
    vi.advanceTimersByTime(RECONCILIATION_FIRST_RUN_MS * 2);
    expect(none).not.toHaveBeenCalled();
  });
});
