import { describe, expect, it } from 'vitest';
import { TenantContext, TenantContextError, toTenantScope } from './tenant-context.js';

const TENANT = '019a5c1e-0000-7000-8000-000000000001';
const USER = '019a5c1e-0000-7000-8000-000000000002';

describe('TenantContext', () => {
  it('sem contexto, require() falha e get() é undefined', () => {
    const context = new TenantContext();
    expect(context.get()).toBeUndefined();
    expect(() => context.require()).toThrow(TenantContextError);
  });

  it('run() expõe o escopo congelado só dentro da execução (inclusive após await)', async () => {
    const context = new TenantContext();
    const seen = await context.run({ tenantId: TENANT, userId: USER, requestId: 'r1' }, async () => {
      await Promise.resolve();
      return context.require();
    });
    expect(seen).toEqual({ tenantId: TENANT, userId: USER, unitId: null, requestId: 'r1' });
    expect(Object.isFrozen(seen)).toBe(true);
    expect(context.get()).toBeUndefined();
  });

  it('recusa ids que não são UUID', () => {
    expect(() => toTenantScope({ tenantId: 'abc' })).toThrow(TenantContextError);
    expect(() => toTenantScope({ tenantId: TENANT, userId: "1' OR '1'='1" })).toThrow(TenantContextError);
    expect(() => toTenantScope({ tenantId: TENANT, unitId: '' })).toThrow(TenantContextError);
  });
});
