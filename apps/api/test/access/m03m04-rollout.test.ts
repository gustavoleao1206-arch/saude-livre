import { PERMISSION_CATALOG } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedPermissionCatalog } from '../../src/core/access/permission-catalog.js';
import { syncSystemRoles } from '../../src/core/access/system-roles.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';

/** Códigos que o M03/M04 (0.4.0) introduz. */
const M04_CODES = PERMISSION_CATALOG.map((p) => p.code).filter(
  (code) => /^(stock|purchases|suppliers)\./.test(code) && !code.endsWith('.read'),
);
/** Leituras que já existiam e que o Financeiro passa a ter (ROLE_RULE_ROLLOUTS). */
const FINANCE_READS = ['stock.read', 'purchases.read', 'suppliers.read'];

/**
 * Chegada do M03/M04 numa rede criada antes dele: o seed concede os códigos novos pela regra de cada
 * papel do sistema (M02 3.6), leva junto as leituras que o Financeiro passou a ter, respeita a leitura
 * que o administrador retirou e semeia as alçadas padrão (decisão 4).
 */
describe('rollout das permissões do M03/M04 nas redes existentes', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;
  let b: TenantFixture;

  const inTenant = <T>(t: TenantFixture, fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(owner, { tenantId: t.tenantId }, fn);
  const codesOf = async (t: TenantFixture) => {
    const roles = await runInTenantTransaction(app, { tenantId: t.tenantId, userId: t.userId }, (tx) =>
      tx.role.findMany({
        where: { isSystem: true },
        select: { systemKey: true, permissions: { select: { permissionCode: true } } },
      }),
    );
    return Object.fromEntries(roles.map((r) => [r.systemKey!, r.permissions.map((p) => p.permissionCode).sort()]));
  };

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createTenantFixture(app, 'a');
    b = await createTenantFixture(app, 'b');
    for (const t of [a, b]) {
      await runInTenantTransaction(app, { tenantId: t.tenantId, userId: t.userId }, (tx) =>
        syncSystemRoles(tx, t.tenantId),
      );
    }

    // Volta ao estado "antes do M03/M04": sem os códigos novos, Financeiro sem as leituras, sem alçadas
    // dos papéis do sistema. No B, o administrador tinha tirado a leitura de estoque do Aplicador.
    for (const t of [a, b]) {
      await inTenant(t, async (tx) => {
        await tx.rolePermission.deleteMany({ where: { permissionCode: { in: M04_CODES } } });
        const finance = await tx.role.findFirstOrThrow({ where: { systemKey: 'finance' }, select: { id: true } });
        await tx.rolePermission.deleteMany({ where: { roleId: finance.id, permissionCode: { in: FINANCE_READS } } });
        const system = await tx.role.findMany({ where: { isSystem: true }, select: { id: true } });
        await tx.purchaseApprovalLimit.deleteMany({ where: { roleId: { in: system.map((r) => r.id) } } });
      });
    }
    await inTenant(b, async (tx) => {
      const vaccinator = await tx.role.findFirstOrThrow({ where: { systemKey: 'vaccinator' }, select: { id: true } });
      await tx.rolePermission.deleteMany({ where: { roleId: vaccinator.id, permissionCode: 'stock.read' } });
    });
    await owner.permission.deleteMany({ where: { code: { in: M04_CODES } } });
  });

  afterAll(async () => {
    await seedPermissionCatalog(owner);
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('concede pela regra de cada papel, com as leituras do Financeiro, e semeia as alçadas', async () => {
    const result = await seedPermissionCatalog(owner);
    expect([...result.inserted].sort()).toEqual([...M04_CODES].sort());

    const codesA = await codesOf(a);
    expect(codesA.finance).toEqual(expect.arrayContaining([...FINANCE_READS, 'purchases.approve', 'suppliers.manage']));
    expect(codesA.finance).not.toContain('purchases.write');
    expect(codesA.unit_manager).toEqual(
      expect.arrayContaining([
        'stock.receive',
        'stock.adjust',
        'stock.quality.release',
        'purchases.write',
        'purchases.approve',
      ]),
    );
    expect(codesA.unit_manager).not.toContain('stock.catalog.manage');
    expect(codesA.vaccinator).toEqual(
      expect.arrayContaining(['stock.receive', 'stock.loss', 'stock.block', 'stock.count', 'stock.temperature.record']),
    );
    expect(codesA.vaccinator).not.toContain('stock.adjust');
    expect(codesA.network_admin).toEqual(expect.arrayContaining(M04_CODES));
    for (const key of ['reception', 'cashier']) {
      expect(
        codesA[key]?.some((c) => (M04_CODES as readonly string[]).includes(c)),
        key,
      ).toBe(false);
    }

    // Sem stock.read, o Aplicador do B não ganha nenhuma escrita de estoque.
    const codesB = await codesOf(b);
    expect(codesB.vaccinator?.some((c) => c.startsWith('stock.'))).toBe(false);

    const limits = await inTenant(a, (tx) =>
      tx.purchaseApprovalLimit.findMany({ select: { maxTotal: true, roleId: true } }),
    );
    const roles = await inTenant(a, (tx) =>
      tx.role.findMany({ where: { isSystem: true }, select: { id: true, systemKey: true } }),
    );
    const limitOf = (key: string) => {
      const role = roles.find((r) => r.systemKey === key)!;
      return limits.find((l) => l.roleId === role.id);
    };
    expect(limitOf('unit_manager')?.maxTotal?.toString()).toBe('20000');
    expect(limitOf('finance')).toMatchObject({ maxTotal: null });
    expect(limitOf('network_admin')).toMatchObject({ maxTotal: null });
    expect(limitOf('auditor')).toBeUndefined();
  });

  it('rodar o seed de novo não muda nada (as leituras do Financeiro não voltam se o administrador tirar)', async () => {
    await inTenant(a, async (tx) => {
      const finance = await tx.role.findFirstOrThrow({ where: { systemKey: 'finance' }, select: { id: true } });
      await tx.rolePermission.deleteMany({ where: { roleId: finance.id, permissionCode: 'suppliers.read' } });
    });
    const again = await seedPermissionCatalog(owner);
    expect(again.inserted).toEqual([]);
    expect(again.granted).toEqual([]);
    expect((await codesOf(a)).finance).not.toContain('suppliers.read');
  });

  it('rede nova nasce com as alçadas padrão', async () => {
    const c = await createTenantFixture(app, 'c');
    await runInTenantTransaction(app, { tenantId: c.tenantId, userId: c.userId }, (tx) =>
      syncSystemRoles(tx, c.tenantId),
    );
    const limits = await runInTenantTransaction(app, { tenantId: c.tenantId, userId: c.userId }, (tx) =>
      tx.purchaseApprovalLimit.count(),
    );
    // 3 papéis do sistema + a linha da fixture (papel de rede personalizado).
    expect(limits).toBe(4);
  });
});
