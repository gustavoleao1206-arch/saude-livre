import { FINANCE_SYSTEM_CATEGORIES } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedPermissionCatalog } from '../../src/core/access/permission-catalog.js';
import { syncSystemRoles } from '../../src/core/access/system-roles.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';

/** Códigos que a Etapa 4a (0.5.0) introduz. */
const M05_CODES = [
  'sales.write',
  'sales.cash.operate',
  'sales.approve',
  'sales.prices.manage',
  'finance.write',
  'finance.approve',
  'finance.settings.manage',
];

/**
 * Chegada da Etapa 4a numa rede criada antes dela: o seed concede os códigos novos pela regra de cada
 * papel do sistema (M02 3.6), dá ao Caixa a consulta de pacientes (decisão 14), respeita a leitura que
 * o administrador retirou, semeia as alçadas de desconto (decisão 2) e as categorias do sistema.
 */
describe('rollout das permissões da Etapa 4a nas redes existentes', () => {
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

    // Volta ao estado "antes da Etapa 4a": sem os códigos novos, Caixa sem a consulta de pacientes,
    // sem alçadas de desconto nem categorias do sistema. No B, o administrador tinha tirado a leitura
    // de vendas da Recepção.
    for (const t of [a, b]) {
      await inTenant(t, async (tx) => {
        await tx.rolePermission.deleteMany({ where: { permissionCode: { in: M05_CODES } } });
        const cashier = await tx.role.findFirstOrThrow({ where: { systemKey: 'cashier' }, select: { id: true } });
        await tx.rolePermission.deleteMany({ where: { roleId: cashier.id, permissionCode: 'patients.read' } });
        const system = await tx.role.findMany({ where: { isSystem: true }, select: { id: true } });
        await tx.saleDiscountLimit.deleteMany({ where: { roleId: { in: system.map((r) => r.id) } } });
        // O gatilho recusa excluir categoria até para o dono: desligado só nesta transação (o DELETE tem gatilho
        // próprio desde o ADR-0034).
        await tx.$executeRaw`ALTER TABLE finance_categories DISABLE TRIGGER finance_categories_versioned_guard_on_delete`;
        await tx.financeCategory.deleteMany({ where: { systemKey: { not: null } } });
        await tx.$executeRaw`ALTER TABLE finance_categories ENABLE TRIGGER finance_categories_versioned_guard_on_delete`;
      });
    }
    await inTenant(b, async (tx) => {
      const reception = await tx.role.findFirstOrThrow({ where: { systemKey: 'reception' }, select: { id: true } });
      await tx.rolePermission.deleteMany({ where: { roleId: reception.id, permissionCode: 'sales.read' } });
    });
    await owner.permission.deleteMany({ where: { code: { in: M05_CODES } } });
  });

  afterAll(async () => {
    await seedPermissionCatalog(owner);
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('concede pela regra de cada papel, com a consulta de pacientes do Caixa, e semeia alçadas e categorias', async () => {
    const result = await seedPermissionCatalog(owner);
    expect([...result.inserted].sort()).toEqual([...M05_CODES].sort());

    const codesA = await codesOf(a);
    expect(codesA.unit_manager).toEqual(expect.arrayContaining(['sales.write', 'sales.cash.operate', 'sales.approve']));
    expect(codesA.unit_manager).not.toContain('sales.prices.manage');
    expect(codesA.reception).toEqual(expect.arrayContaining(['sales.write', 'sales.cash.operate']));
    expect(codesA.reception).not.toContain('sales.approve');
    expect(codesA.cashier).toEqual([
      'dashboard.view',
      // M09 (0.14.0): a regra atual do Caixa também consulta os pacotes (a rede do teste nasce com ela).
      'packages.read',
      'patients.read',
      'sales.cash.operate',
      'sales.read',
      'sales.write',
    ]);
    expect(codesA.finance).toEqual(
      expect.arrayContaining(['finance.write', 'finance.approve', 'finance.settings.manage']),
    );
    expect(codesA.finance?.some((c) => c.startsWith('sales.'))).toBe(false);
    expect(codesA.vaccinator?.some((c) => (M05_CODES as readonly string[]).includes(c))).toBe(false);
    expect(codesA.network_admin).toEqual(expect.arrayContaining(M05_CODES));

    // Sem sales.read, a Recepção do B não ganha nenhuma escrita de vendas.
    const codesB = await codesOf(b);
    expect(codesB.reception?.some((c) => c.startsWith('sales.'))).toBe(false);

    const limits = await inTenant(a, (tx) =>
      tx.saleDiscountLimit.findMany({ select: { maxPercent: true, roleId: true } }),
    );
    const roles = await inTenant(a, (tx) =>
      tx.role.findMany({ where: { isSystem: true }, select: { id: true, systemKey: true } }),
    );
    const limitOf = (key: string) => {
      const role = roles.find((r) => r.systemKey === key)!;
      return limits.find((l) => l.roleId === role.id)?.maxPercent.toFixed(2);
    };
    expect(limitOf('network_admin')).toBe('100.00');
    expect(limitOf('unit_manager')).toBe('15.00');
    expect(limitOf('reception')).toBe('5.00');
    expect(limitOf('cashier')).toBe('5.00');
    expect(limitOf('finance')).toBeUndefined();

    const categories = await inTenant(a, (tx) =>
      tx.financeCategory.findMany({ where: { systemKey: { not: null } }, select: { systemKey: true } }),
    );
    expect(categories.map((c) => c.systemKey).sort()).toEqual(FINANCE_SYSTEM_CATEGORIES.map((c) => c.key).sort());
  });

  it('rodar de novo não concede nada nem duplica alçadas e categorias', async () => {
    const result = await seedPermissionCatalog(owner);
    expect(result.inserted).toEqual([]);
    expect(result.granted).toEqual([]);
    const count = await inTenant(a, (tx) => tx.financeCategory.count({ where: { systemKey: { not: null } } }));
    expect(count).toBe(FINANCE_SYSTEM_CATEGORIES.length);
  });
});
