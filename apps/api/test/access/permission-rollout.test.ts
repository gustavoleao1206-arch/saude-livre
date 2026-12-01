import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedPermissionCatalog } from '../../src/core/access/permission-catalog.js';
import { syncSystemRoles } from '../../src/core/access/system-roles.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';

/**
 * Permissões novas nos tenants que já existem (M02 3.6): o seed concede, UMA vez, o código que ele
 * mesmo inseriu aos papéis do sistema cuja regra o seleciona, pulando quem perdeu a leitura do
 * módulo, e audita como `role.updated` (`source: permission_rollout`). Simula a chegada do
 * `patients.write` apagando-o do catálogo, como estava antes do M02.
 */
describe('concessão das permissões novas pelo seed (M02 3.6)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;
  let b: TenantFixture;

  const inTenant = <T>(t: TenantFixture, fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: t.tenantId, userId: t.userId }, fn);
  const codesOf = async (t: TenantFixture) => {
    const roles = await inTenant(t, (tx) =>
      tx.role.findMany({
        where: { isSystem: true },
        select: { systemKey: true, permissions: { select: { permissionCode: true } } },
      }),
    );
    return Object.fromEntries(roles.map((r) => [r.systemKey!, r.permissions.map((p) => p.permissionCode).sort()]));
  };

  /** Volta ao estado "antes do M02": o código não existe no catálogo nem em papel algum. */
  async function removeCode(code: string): Promise<void> {
    for (const t of [a, b]) {
      await runInTenantTransaction(owner, { tenantId: t.tenantId }, (tx) =>
        tx.rolePermission.deleteMany({ where: { permissionCode: code } }),
      );
    }
    await owner.permission.delete({ where: { code } });
  }

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createTenantFixture(app, 'a');
    b = await createTenantFixture(app, 'b');
    for (const t of [a, b]) await inTenant(t, (tx) => syncSystemRoles(tx, t.tenantId));
  });

  afterAll(async () => {
    await seedPermissionCatalog(owner);
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('concede o código novo aos papéis do sistema que o selecionam, em cada tenant, e audita', async () => {
    // No tenant B, o administrador tirou a leitura de pacientes da Recepção: ela não ganha a escrita.
    await runInTenantTransaction(owner, { tenantId: b.tenantId }, async (tx) => {
      const reception = await tx.role.findFirstOrThrow({ where: { systemKey: 'reception' }, select: { id: true } });
      await tx.rolePermission.deleteMany({ where: { roleId: reception.id, permissionCode: 'patients.read' } });
    });
    await removeCode('patients.write');

    const result = await seedPermissionCatalog(owner);
    expect(result.inserted).toEqual(['patients.write']);
    expect(result.granted).toEqual(
      expect.arrayContaining([
        { tenantId: a.tenantId, roles: 3 },
        { tenantId: b.tenantId, roles: 2 },
      ]),
    );

    const codesA = await codesOf(a);
    for (const key of ['network_admin', 'unit_manager', 'reception'])
      expect(codesA[key], key).toContain('patients.write');
    for (const key of ['auditor', 'finance', 'cashier', 'vaccinator'])
      expect(codesA[key], key).not.toContain('patients.write');
    const codesB = await codesOf(b);
    expect(codesB.reception).not.toContain('patients.write');
    expect(codesB.unit_manager).toContain('patients.write');

    const events = await inTenant(a, (tx) =>
      tx.auditEvent.findMany({
        where: { action: 'role.updated' },
        select: { actorUserId: true, entityType: true, changes: true },
      }),
    );
    expect(events).toHaveLength(3);
    for (const event of events) {
      expect(event).toMatchObject({
        actorUserId: null,
        entityType: 'role',
        changes: { permissionsAdded: ['patients.write'], source: 'permission_rollout' },
      });
    }
  });

  it('código já introduzido nunca é concedido de novo (respeita o que o administrador retirou)', async () => {
    const reception = await inTenant(a, (tx) =>
      tx.role.findFirstOrThrow({ where: { systemKey: 'reception' }, select: { id: true } }),
    );
    await inTenant(a, (tx) =>
      tx.rolePermission.deleteMany({ where: { roleId: reception.id, permissionCode: 'patients.write' } }),
    );
    const again = await seedPermissionCatalog(owner);
    expect(again.inserted).toEqual([]);
    expect(again.granted).toEqual([]);
    expect((await codesOf(a)).reception).not.toContain('patients.write');
  });

  it('código novo do módulo sem leitura própria (admin) chega ao Administrador da rede (ADR-0033)', async () => {
    // Antes, o `admin.read` (que não existe) barrava todo código novo de administração nas redes existentes.
    await removeCode('admin.data.import');
    const result = await seedPermissionCatalog(owner);
    expect(result.inserted).toEqual(['admin.data.import']);
    for (const t of [a, b]) {
      const codes = await codesOf(t);
      expect(codes.network_admin, t.tenantId).toContain('admin.data.import');
      for (const key of ['unit_manager', 'reception', 'auditor', 'finance', 'cashier', 'vaccinator'])
        expect(codes[key], key).not.toContain('admin.data.import');
    }
  });

  it('papéis personalizados não mudam', async () => {
    await removeCode('patients.identifiers.reveal');
    await seedPermissionCatalog(owner);
    const custom = await inTenant(a, (tx) =>
      tx.role.findMany({ where: { isSystem: false }, select: { permissions: { select: { permissionCode: true } } } }),
    );
    for (const role of custom) {
      expect(role.permissions.map((p) => p.permissionCode)).not.toContain('patients.identifiers.reveal');
    }
  });
});
