import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedPermissionCatalog } from '../../src/core/access/permission-catalog.js';
import { syncSystemRoles } from '../../src/core/access/system-roles.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';

/** Códigos que o M07a (0.13.0) introduz. */
const M07A_CODES = ['appointments.manage', 'appointments.settings'];
/** Códigos que vieram depois (M07c, 0.49.0): também não existiam "antes do M07a". */
const LATER_CODES = ['appointments.attend', 'appointments.fit_in_extra'];

/**
 * Chegada do M07a numa rede criada antes dele (AG6): o seed concede os dois códigos novos pela regra de cada papel do
 * sistema. O Gerente recebe os dois; a Recepção só agenda (`appointments.manage`); o Aplicador continua só vendo a
 * lista do dia; o papel em que o administrador tirou `appointments.read` não ganha nada.
 */
describe('rollout das permissões do M07a nas redes existentes', () => {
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
      // Volta ao estado "antes do M07a".
      await inTenant(t, (tx) =>
        tx.rolePermission.deleteMany({ where: { permissionCode: { in: [...M07A_CODES, ...LATER_CODES] } } }),
      );
    }
    // No B, o administrador tinha tirado a agenda da Recepção.
    await inTenant(b, async (tx) => {
      const reception = await tx.role.findFirstOrThrow({ where: { systemKey: 'reception' }, select: { id: true } });
      await tx.rolePermission.deleteMany({ where: { roleId: reception.id, permissionCode: 'appointments.read' } });
    });
    await owner.permission.deleteMany({ where: { code: { in: M07A_CODES } } });
  });

  afterAll(async () => {
    await seedPermissionCatalog(owner);
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('o Gerente recebe a agenda e a grade; a Recepção só agenda; o Aplicador continua só vendo', async () => {
    const result = await seedPermissionCatalog(owner);
    expect([...result.inserted].sort()).toEqual(M07A_CODES);
    const codesA = await codesOf(a);
    expect(codesA.unit_manager).toEqual(expect.arrayContaining(['appointments.read', ...M07A_CODES]));
    expect(codesA.network_admin).toEqual(expect.arrayContaining(M07A_CODES));
    expect(codesA.reception).toContain('appointments.manage');
    expect(codesA.reception).not.toContain('appointments.settings');
    expect(codesA.vaccinator).toContain('appointments.read');
    expect(codesA.vaccinator?.some((c) => M07A_CODES.includes(c))).toBe(false);
    for (const key of ['cashier', 'finance', 'auditor']) {
      expect(
        codesA[key]?.some((c) => M07A_CODES.includes(c)),
        key,
      ).toBe(false);
    }
    // Sem a leitura da agenda, a Recepção do B não ganha a escrita.
    expect((await codesOf(b)).reception?.some((c) => c.startsWith('appointments.'))).toBe(false);
  });

  it('rodar o seed de novo não muda nada', async () => {
    const again = await seedPermissionCatalog(owner);
    expect(again.inserted).toEqual([]);
    expect(again.granted).toEqual([]);
  });
});
