import { describe, expect, it } from 'vitest';
import { PERMISSION_CATALOG } from './permissions.js';
import { problemCodeInfo } from './problems.js';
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
