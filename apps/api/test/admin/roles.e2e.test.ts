import {
  NETWORK_ONLY_PERMISSION_CODES,
  PERMISSION_CATALOG,
  PermissionListSchema,
  type Role,
  RoleListSchema,
  RoleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { activeNetworkAdmins } from '../../src/core/access/last-admin.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import {
  createUser,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  type SystemRoleKey,
  systemRoleIds,
  unitId,
} from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { withNetworkAdminLockHeld } from '../support/locks.js';

const ALL_CODES = PERMISSION_CATALOG.map((p) => p.code);

describe('administração: papéis e permissões (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let roles: Record<SystemRoleKey, string>;
  let admin: TestBrowser;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    roles = await systemRoleIds(owner, net.tenantId);
    admin = await signInAdmin(t, net);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const audit = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));
  const getRole = async (id: string): Promise<Role> => RoleSchema.parse((await admin.get(`/roles/${id}`)).body);
  const createRole = async (body: object): Promise<Role> => {
    const res = await admin.post('/roles', body);
    expectStatus(res, 201);
    return RoleSchema.parse(res.body);
  };

  it('lista os papéis do sistema (membros distintos, MFA calculado) e o catálogo de permissões', async () => {
    const list = RoleListSchema.parse((await admin.get('/roles')).body).items;
    expect(list.map((r) => [r.name, r.scope, r.isSystem, r.requiresMfa, r.memberCount])).toEqual([
      ['Administrador da rede', 'network', true, true, 1],
      ['Aplicador (enfermagem)', 'unit', true, false, 0],
      ['Auditor', 'network', true, true, 0],
      ['Caixa', 'unit', true, false, 0],
      ['Financeiro', 'network', true, true, 0],
      // O gerente tem o papel em duas unidades: conta uma vez.
      ['Gerente de unidade', 'unit', true, true, 1],
      ['Recepção', 'unit', true, false, 1],
    ]);
    expect((await getRole(roles.network_admin)).permissions).toEqual(ALL_CODES);

    const permissions = PermissionListSchema.parse((await admin.get('/permissions')).body).items;
    expect(permissions.map((p) => p.code)).toEqual(ALL_CODES);
    expect(permissions.filter((p) => p.networkOnly).map((p) => p.code)).toEqual([...NETWORK_ONLY_PERMISSION_CODES]);
    expect(permissions.find((p) => p.code === 'admin.users.manage')).toMatchObject({
      sensitive: true,
      networkOnly: false,
    });
  });

  it('cria papel: só de rede recusada em papel de unidade, nome único (maiúsculas e NFC) e idempotência', async () => {
    let res = await admin.post('/roles', {
      name: 'Unidade com auditoria',
      scope: 'unit',
      permissions: ['dashboard.view', 'admin.audit.read'],
    });
    expect(expectProblem(res, 400, 'validation_failed').errors?.[0]?.path).toBe('permissions');

    const body = { name: 'Supervisão regional', scope: 'network', permissions: ['dashboard.view', 'reports.read'] };
    const headers = { 'Idempotency-Key': 'papel-supervisao-regional' };
    res = await admin.post('/roles', body, { headers });
    expectStatus(res, 201);
    const role = RoleSchema.parse(res.body);
    expect(role).toMatchObject({
      isSystem: false,
      requiresMfa: false,
      memberCount: 0,
      description: null,
      scope: 'network',
    });
    expect((await admin.post('/roles', body, { headers })).body).toEqual(res.body);
    expect(await inTenant(owner, net.tenantId, (tx) => tx.role.count({ where: { isSystem: false } }))).toBe(1);

    for (const name of ['SUPERVISÃO REGIONAL', 'Supervisão regional', 'administrador da rede']) {
      res = await admin.post('/roles', { ...body, name });
      expect(expectProblem(res, 409, 'role.name_duplicate').errors?.[0]?.path).toBe('name');
    }
    const [event] = await audit('role.created');
    expect(event).toMatchObject({ entityType: 'role', entityId: role.id, entityLabel: 'Supervisão regional' });
    expect(event!.changes).toEqual({
      name: 'Supervisão regional',
      description: null,
      scope: 'network',
      permissions: ['dashboard.view', 'reports.read'],
    });
  });

  it('altera papel: do sistema só as permissões; só de rede conferida com o escopo gravado; MFA recalculado', async () => {
    expectProblem(
      await admin.patch(`/roles/${roles.reception}`, { name: 'Recepcionista' }),
      409,
      'role.system_immutable',
    );
    expectProblem(
      await admin.patch(`/roles/${roles.reception}`, { description: 'Outra descrição qualquer' }),
      409,
      'role.system_immutable',
    );
    // O mesmo nome (formulário completo) não é renomear.
    let res = await admin.patch(`/roles/${roles.reception}`, {
      name: 'Recepção',
      permissions: ['dashboard.view', 'patients.read', 'appointments.read', 'sales.read', 'reports.read'],
    });
    expectStatus(res, 200);
    expect(RoleSchema.parse(res.body).permissions).toContain('reports.read');

    res = await admin.patch(`/roles/${roles.reception}`, { permissions: ['dashboard.view', 'admin.audit.read'] });
    expect(expectProblem(res, 422, 'access.network_only_permission').errors?.[0]?.path).toBe('permissions');
    const [denied] = await audit('auth.access_denied');
    expect(denied).toMatchObject({ entityType: 'role', entityId: roles.reception });
    expect(denied!.changes).toMatchObject({ rule: 'network_only', permissions: ['admin.audit.read'] });

    // Permissão sensível no papel: quem o tem passa a precisar de MFA na sessão já aberta.
    const reception = await signInWith(t, net.reception.email, net.reception.password);
    res = await admin.patch(`/roles/${roles.reception}`, {
      permissions: ['dashboard.view', 'patients.read', 'finance.read'],
    });
    expect(RoleSchema.parse(res.body).requiresMfa).toBe(true);
    expectProblem(await reception.get('/me'), 403, 'auth.mfa_enrollment_required');

    const updated = (await audit('role.updated')).at(-1)!;
    expect(updated.changes).toEqual({
      before: {},
      after: {},
      permissionsAdded: ['finance.read'],
      permissionsRemoved: ['appointments.read', 'sales.read', 'reports.read'],
    });
  });

  it('papel personalizado: renomeia, descrição em várias linhas, nome duplicado e id inexistente', async () => {
    const role = await createRole({ name: 'Conferência', scope: 'unit', permissions: ['dashboard.view'] });
    let res = await admin.patch(`/roles/${role.id}`, {
      name: 'Conferência de estoque',
      description: ' linha 1\r\nlinha 2 ',
    });
    expect(RoleSchema.parse(res.body)).toMatchObject({
      name: 'Conferência de estoque',
      description: 'linha 1\nlinha 2',
    });
    res = await admin.patch(`/roles/${role.id}`, { name: 'caixa' });
    expectProblem(res, 409, 'role.name_duplicate');
    expectProblem(await admin.patch(`/roles/${role.id}`, {}), 400, 'validation_failed');
    expectProblem(
      await admin.patch('/roles/019a0000-0000-7000-8000-000000000999', { name: 'Qualquer' }),
      404,
      'resource.not_found',
    );
    const [event] = await audit('role.updated');
    expect(event!.changes).toEqual({
      before: { name: 'Conferência', description: null },
      after: { name: 'Conferência de estoque', description: 'linha 1\nlinha 2' },
      permissionsAdded: [],
      permissionsRemoved: [],
    });
  });

  it('último administrador: tirar admin.roles.manage do papel de administrador é recusado (2.4.3)', async () => {
    const without = ALL_CODES.filter((c) => c !== 'admin.roles.manage');
    const res = await admin.patch(`/roles/${roles.network_admin}`, { permissions: without });
    expectProblem(res, 409, 'access.last_admin');
    expect((await getRole(roles.network_admin)).permissions).toEqual(ALL_CODES);
    // Com outro administrador por outro papel de rede, a mudança passa.
    const backup = await createRole({
      name: 'Administração reserva',
      scope: 'network',
      permissions: ['admin.users.manage', 'admin.roles.manage'],
    });
    await createUser(t, admin, { memberships: [{ roleId: backup.id, unitId: null }] });
    expectStatus(await admin.patch(`/roles/${roles.network_admin}`, { permissions: without }), 200);
  });

  it('último administrador: dois administradores tirando a gestão de usuários um do papel do outro ao mesmo tempo (2.4.3)', async () => {
    const reserve = await createRole({
      name: 'Administração reserva',
      scope: 'network',
      permissions: ['admin.users.manage', 'admin.roles.manage'],
    });
    const { browser } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: reserve.id, unitId: null }] },
      { login: true },
    );
    const admin2 = browser!;
    const adminCodes = (await getRole(roles.network_admin)).permissions;
    // Cada mudança, sozinha, deixa um administrador; as duas juntas, nenhum. Sobreposição
    // garantida: as duas requisições ficam paradas na trava do tenant até o teste soltá-la.
    const {
      result: [a, b],
      waited,
    } = await withNetworkAdminLockHeld(
      owner,
      net.tenantId,
      () =>
        Promise.all([
          admin.patch(`/roles/${reserve.id}`, { permissions: ['admin.roles.manage'] }),
          admin2.patch(`/roles/${roles.network_admin}`, {
            permissions: adminCodes.filter((code) => code !== 'admin.users.manage'),
          }),
        ]),
      { waiters: 2 },
    );
    expect(waited).toBe(2);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expectProblem(a.status === 200 ? b : a, 409, 'access.last_admin');
    expect(await inTenant(owner, net.tenantId, (tx) => activeNetworkAdmins(tx))).toHaveLength(1);
  });

  it('quem gerencia papéis só inclui permissões que tem em vínculo de rede (sem autoescalada)', async () => {
    const managerRole = await createRole({
      name: 'Gestão de papéis',
      scope: 'network',
      permissions: ['admin.roles.manage', 'dashboard.view'],
    });
    const { browser } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: managerRole.id, unitId: null }] },
      { login: true },
    );
    const gestor = browser!;
    expectStatus(await gestor.get('/roles'), 200);
    expectStatus(await gestor.get('/permissions'), 200);

    let res = await gestor.post('/roles', {
      name: 'Financeiro paralelo',
      scope: 'network',
      permissions: ['finance.read'],
    });
    expect(expectProblem(res, 403, 'access.cannot_grant_permission').errors).toEqual([
      { path: 'permissions', message: 'Você só pode incluir permissões que você tem na rede' },
    ]);
    // O próprio papel não ganha permissão nova.
    res = await gestor.patch(`/roles/${managerRole.id}`, {
      permissions: ['admin.roles.manage', 'dashboard.view', 'admin.users.manage'],
    });
    expectProblem(res, 403, 'access.cannot_grant_permission');
    expect((await getRole(managerRole.id)).permissions).toEqual(['dashboard.view', 'admin.roles.manage']);
    // Contido: cria; e retirar permissões de outro papel é permitido.
    expectStatus(
      await gestor.post('/roles', { name: 'Só painel', scope: 'unit', permissions: ['dashboard.view'] }),
      201,
    );
    expectStatus(await gestor.patch(`/roles/${roles.cashier}`, { permissions: ['dashboard.view'] }), 200);

    const denied = await audit('auth.access_denied');
    expect(denied.map((e) => (e.changes as { reason: string }).reason)).toEqual([
      'access.cannot_grant_permission',
      'access.cannot_grant_permission',
    ]);
    expect(denied[1]).toMatchObject({ entityType: 'role', entityId: managerRole.id });
    expect(denied[1]!.changes).toMatchObject({ permissions: ['admin.users.manage'] });
  });

  it('exclui só papel personalizado sem vínculos (inclusive de usuário desativado)', async () => {
    expectProblem(await admin.delete(`/roles/${roles.cashier}`), 409, 'role.system_immutable');
    const role = await createRole({ name: 'Temporário', scope: 'unit', permissions: ['dashboard.view'] });
    const { created } = await createUser(t, admin, {
      memberships: [{ roleId: role.id, unitId: unitId(net, 'REC-01') }],
    });
    expect((await getRole(role.id)).memberCount).toBe(1);
    expectProblem(await admin.delete(`/roles/${role.id}`), 409, 'role.in_use');
    expectStatus(await admin.post(`/users/${created.user.id}/deactivate`), 200);
    expectProblem(await admin.delete(`/roles/${role.id}`), 409, 'role.in_use');
    expectStatus(
      await admin.put(`/users/${created.user.id}/memberships`, {
        memberships: [{ roleId: roles.cashier, unitId: unitId(net, 'REC-01') }],
      }),
      200,
    );
    expectStatus(await admin.delete(`/roles/${role.id}`), 204);
    expectProblem(await admin.get(`/roles/${role.id}`), 404, 'resource.not_found');
    expectProblem(await admin.delete(`/roles/${role.id}`), 404, 'resource.not_found');
    const [event] = await audit('role.deleted');
    expect(event).toMatchObject({ entityId: role.id, entityLabel: 'Temporário' });
    expect(event!.changes).toEqual({ name: 'Temporário', scope: 'unit', permissions: ['dashboard.view'] });
  });

  it('sem admin.roles.manage de rede → 403', async () => {
    const manager = await signInWith(t, net.manager.email, net.manager.password);
    for (const path of ['/roles', '/permissions', `/roles/${roles.cashier}`]) {
      expectProblem(await manager.get(path), 403, 'access.forbidden');
    }
    expectProblem(await manager.delete(`/roles/${roles.cashier}`), 403, 'access.forbidden');
  });
});
