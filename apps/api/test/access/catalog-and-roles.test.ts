import { isNetworkOnlyPermission, PERMISSION_CATALOG } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedPermissionCatalog } from '../../src/core/access/permission-catalog.js';
import {
  requiresMfa,
  SYSTEM_ROLES,
  syncSystemRoles,
  systemRolePermissions,
} from '../../src/core/access/system-roles.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createAppClient, createOwnerClient, dbError, resetTenantData } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';

describe('catálogo de permissões e papéis do sistema', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let a: TenantFixture;

  const inA = <T>(fn: Parameters<typeof runInTenantTransaction<T>>[2]) =>
    runInTenantTransaction(app, { tenantId: a.tenantId, userId: a.userId }, fn);

  const systemRoles = () =>
    inA((tx) =>
      tx.role.findMany({
        where: { isSystem: true },
        select: {
          id: true,
          systemKey: true,
          scope: true,
          name: true,
          permissions: { select: { permissionCode: true } },
        },
      }),
    );

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    await resetTenantData(owner);
    a = await createTenantFixture(app, 'a');
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  describe('semente do catálogo (papel de migração)', () => {
    it('é idempotente e reflete exatamente PERMISSION_CATALOG', async () => {
      await seedPermissionCatalog(owner);
      const second = await seedPermissionCatalog(owner);
      expect(second).toEqual({
        inserted: [],
        updated: [],
        unchanged: PERMISSION_CATALOG.length,
        stale: [],
        flagsChanged: [],
        granted: [],
      });
      const rows = await app.permission.findMany({ orderBy: { code: 'asc' } });
      expect(
        rows.map(({ code, module, description, sensitive, networkOnly }) => ({
          code,
          module,
          description,
          sensitive,
          networkOnly,
        })),
      ).toEqual(
        [...PERMISSION_CATALOG]
          .map(({ code, module, description, sensitive, networkOnly }) => ({
            code,
            module,
            description,
            sensitive,
            networkOnly,
          }))
          .sort((x, y) => x.code.localeCompare(y.code)),
      );
    });

    it('corrige divergências do banco e aponta mudança de flags', async () => {
      await owner.permission.update({ where: { code: 'crm.read' }, data: { description: 'Alterada à mão' } });
      await owner.permission.update({ where: { code: 'reports.read' }, data: { sensitive: true } });
      const result = await seedPermissionCatalog(owner);
      expect(result.updated.sort()).toEqual(['crm.read', 'reports.read']);
      expect(result.flagsChanged).toEqual(['reports.read']);
      const restored = await app.permission.findUnique({ where: { code: 'crm.read' } });
      expect(restored?.description).toBe(
        'Ver a lista de contatos do CRM (doses compradas e oportunidades) e o histórico de contatos',
      );
      expect((await seedPermissionCatalog(owner)).updated).toEqual([]);
    });
  });

  describe('sincronização dos 7 papéis do sistema (por tenant, como sl_app)', () => {
    it('cria os 7 papéis com as permissões padrão e é idempotente', async () => {
      const first = await inA((tx) => syncSystemRoles(tx, a.tenantId));
      expect(first.created).toHaveLength(7);
      const second = await inA((tx) => syncSystemRoles(tx, a.tenantId));
      expect(second).toEqual({ created: [], updated: [], unchanged: SYSTEM_ROLES.map((r) => r.key) });

      const roles = await systemRoles();
      expect(roles).toHaveLength(7);
      for (const definition of SYSTEM_ROLES) {
        const role = roles.find((r) => r.systemKey === definition.key);
        expect(role, definition.key).toBeDefined();
        expect(role!.scope).toBe(definition.scope);
        expect(role!.name).toBe(definition.name);
        expect(role!.permissions.map((p) => p.permissionCode).sort()).toEqual(systemRolePermissions(definition));
      }
    });

    it('papéis de unidade não têm permissão só de rede; MFA obrigatório só onde a seção 2.3 manda', async () => {
      const roles = await systemRoles();
      for (const role of roles.filter((r) => r.scope === 'unit')) {
        expect(
          role.permissions.some((p) => isNetworkOnlyPermission(p.permissionCode)),
          role.systemKey!,
        ).toBe(false);
      }
      const mfa = roles
        .filter((r) => requiresMfa(r.permissions.map((p) => p.permissionCode)))
        .map((r) => r.systemKey)
        .sort();
      expect(mfa).toEqual(['auditor', 'finance', 'network_admin', 'unit_manager']);
    });

    it('sem reset, mantém o ajuste feito pelo administrador; com reset, restaura o padrão', async () => {
      const reception = (await systemRoles()).find((r) => r.systemKey === 'reception')!;
      await inA(async (tx) => {
        await tx.rolePermission.deleteMany({ where: { roleId: reception.id, permissionCode: 'sales.read' } });
        await tx.rolePermission.create({
          data: { tenantId: a.tenantId, roleId: reception.id, permissionCode: 'reports.read' },
        });
      });

      const keep = await inA((tx) => syncSystemRoles(tx, a.tenantId));
      expect(keep.updated).toEqual([]);
      const kept = (await systemRoles()).find((r) => r.systemKey === 'reception')!;
      expect(kept.permissions.map((p) => p.permissionCode)).toContain('reports.read');

      const reset = await inA((tx) => syncSystemRoles(tx, a.tenantId, { resetPermissions: true }));
      expect(reset.updated).toEqual(['reception']);
      const restored = (await systemRoles()).find((r) => r.systemKey === 'reception')!;
      expect(restored.permissions.map((p) => p.permissionCode).sort()).toEqual(
        systemRolePermissions(SYSTEM_ROLES.find((d) => d.key === 'reception')!),
      );
    });

    it('papel do sistema não pode ser excluído nem perder a marca de sistema (gatilho)', async () => {
      const cashier = (await systemRoles()).find((r) => r.systemKey === 'cashier')!;
      expect(await dbError(inA((tx) => tx.role.delete({ where: { id: cashier.id } })))).toMatch(
        /papel do sistema não pode ser excluído/,
      );
      expect(
        await dbError(inA((tx) => tx.role.update({ where: { id: cashier.id }, data: { systemKey: 'outro' } }))),
      ).toMatch(/não podem ser alterados/);
    });

    it('cada tenant tem os próprios papéis do sistema', async () => {
      const b = await createTenantFixture(app, 'b');
      const created = await runInTenantTransaction(app, { tenantId: b.tenantId }, (tx) =>
        syncSystemRoles(tx, b.tenantId),
      );
      expect(created.created).toHaveLength(7);
      expect(await systemRoles()).toHaveLength(7);
    });
  });
});
