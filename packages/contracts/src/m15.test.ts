import { describe, expect, it } from 'vitest';
import { PERMISSION_CATALOG } from './permissions.js';
import { problemCodeInfo } from './problems.js';
import { normalizeHostname, PublicBrandQuerySchema } from './tenant-brand.js';
import { TENANT_LIMIT_NEAR_RATIO, TenantLimitsSchema } from './tenant-limits.js';
import {
  CreateTenantExportRequestSchema,
  TENANT_EXPORT_DOWNLOAD_HOURS,
  TENANT_EXPORT_MAX_DOWNLOADS,
  TENANT_EXPORT_STATUS_LABELS,
  TENANT_EXPORT_STATUSES,
  TenantExportSchema,
} from './tenant-exports.js';

describe('M15: exportação completa da rede (0.30.1, ADR-0027)', () => {
  it('a permissão é só de rede e sensível (MFA)', () => {
    const entry = PERMISSION_CATALOG.find((p) => p.code === 'admin.data.export');
    expect(entry).toMatchObject({ module: 'admin', sensitive: true, networkOnly: true });
  });

  it('o pedido exige a confirmação explícita e nenhum outro campo', () => {
    expect(CreateTenantExportRequestSchema.safeParse({ confirm: true }).success).toBe(true);
    expect(CreateTenantExportRequestSchema.safeParse({}).success).toBe(false);
    expect(CreateTenantExportRequestSchema.safeParse({ confirm: false }).success).toBe(false);
    expect(CreateTenantExportRequestSchema.safeParse({ confirm: true, tables: ['patients'] }).success).toBe(false);
  });

  it('situações com rótulo, prazos e problemas do catálogo', () => {
    for (const status of TENANT_EXPORT_STATUSES) expect(TENANT_EXPORT_STATUS_LABELS[status]).toBeTruthy();
    expect(TENANT_EXPORT_DOWNLOAD_HOURS).toBe(72);
    expect(TENANT_EXPORT_MAX_DOWNLOADS).toBe(5);
    expect(problemCodeInfo('tenant_export.already_open').status).toBe(409);
    expect(problemCodeInfo('tenant_export.download_limit_reached').status).toBe(429);
  });

  it('o arquivo só com SHA-256 em hexadecimal', () => {
    const base = {
      id: '019a0000-0000-7000-8000-000000000001',
      status: 'ready',
      requested: { at: '2026-12-01T12:00:00.000Z', userId: '019a0000-0000-7000-8000-000000000002', name: 'Admin' },
      expiresAt: '2026-12-04T12:00:00.000Z',
      readyAt: '2026-12-01T13:00:00.000Z',
      file: { name: 'exportacao-rede-20261201-1300.zip', size: 10, sha256: 'a'.repeat(64), tables: 1, rows: 1 },
      downloads: 0,
      maxDownloads: 5,
      lastDownloadAt: null,
      delivered: null,
      canceled: null,
      expiredAt: null,
    };
    expect(TenantExportSchema.safeParse(base).success).toBe(true);
    expect(TenantExportSchema.safeParse({ ...base, file: { ...base.file, sha256: 'xyz' } }).success).toBe(false);
  });
});

describe('M15d: endereço da marca (0.30.3, ADR-0029)', () => {
  it('normaliza minúsculas, porta e ponto final; recusa IP, curinga, esquema e lixo', () => {
    expect(normalizeHostname('Clinica.Exemplo.TEST:3100')).toBe('clinica.exemplo.test');
    expect(normalizeHostname('ccasaude.com.')).toBe('ccasaude.com');
    expect(normalizeHostname('localhost')).toBe('localhost');
    for (const bad of ['10.0.0.1', '*.exemplo.test', 'http://x', '-a.test', 'a..b', '', 'a_b.test', 'x'.repeat(64)]) {
      expect(normalizeHostname(bad), bad).toBeNull();
    }
    expect(PublicBrandQuerySchema.parse({ host: 'WWW.CCASAUDE.COM' })).toEqual({ host: 'www.ccasaude.com' });
    expect(PublicBrandQuerySchema.safeParse({ host: '192.168.0.1' }).success).toBe(false);
  });
});

describe('M15e: limites por rede (0.30.4, ADR-0031)', () => {
  it('sem limite, o limite e o restante vêm nulos; o aviso começa em 80%', () => {
    expect(TENANT_LIMIT_NEAR_RATIO).toBe(0.8);
    const free = { active: 3, max: null, remaining: null, near: false };
    expect(TenantLimitsSchema.safeParse({ units: free, activeUsers: free }).success).toBe(true);
    expect(
      TenantLimitsSchema.safeParse({ units: free, activeUsers: { active: 5, max: 0, remaining: 0, near: true } })
        .success,
    ).toBe(false);
    expect(problemCodeInfo('tenant.user_limit_reached').status).toBe(409);
    expect(problemCodeInfo('tenant.unit_limit_reached').status).toBe(409);
  });
});
