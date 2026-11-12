import type { ProblemCode } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../../src/bootstrap.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import {
  cnpjFrom,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  type SystemRoleKey,
  systemRoleIds,
  unitId,
} from '../support/admin.js';
import { createAppClient, createOwnerClient } from '../support/db.js';
import { createTenantFixture, type TenantFixture } from '../support/fixtures.js';

type Call = readonly ['get' | 'post' | 'patch' | 'put' | 'delete', string, object?];
/** Rota + se é das que o gerente de unidade acessa (gestão de usuários). */
type Route = readonly ['get' | 'post' | 'patch' | 'put' | 'delete', string, object?, 'users'?];

const itemsOf = (res: { body: unknown }): unknown[] => (res.body as { items: unknown[] }).items;

/**
 * Suíte de isolamento da administração (M01 3.6): acesso cruzado entre tenants (registro de outra
 * rede responde como inexistente) e entre níveis de acesso (cada rota exige a sua permissão).
 */
describe('administração: isolamento entre tenants e níveis de acesso (sl_test)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let other: TenantFixture;
  let roles: Record<SystemRoleKey, string>;
  let admin: TestBrowser;
  let manager: TestBrowser;
  let reception: TestBrowser;

  beforeAll(async () => {
    owner = createOwnerClient();
    app = createAppClient();
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    // Outra rede no mesmo banco, com uma linha em cada tabela (criada pelo papel da aplicação).
    other = await createTenantFixture(app, 'vizinha');
    roles = await systemRoleIds(owner, net.tenantId);
    admin = await signInAdmin(t, net);
    manager = await signInWith(t, net.manager.email, net.manager.password);
    reception = await signInWith(t, net.reception.email, net.reception.password);
  });
  afterAll(async () => {
    expectNoInternalFields([...admin.responses, ...manager.responses, ...reception.responses]);
    await t.close();
    await app.$disconnect();
    await owner.$disconnect();
  });

  it('registro de outro tenant responde resource.not_found em todas as rotas com :id', async () => {
    const calls: Call[] = [
      ['get', `/legal-entities/${other.legalEntityId}`],
      ['patch', `/legal-entities/${other.legalEntityId}`, { corporateName: 'Invasão Ltda' }],
      ['post', `/legal-entities/${other.legalEntityId}/deactivate`],
      ['post', `/legal-entities/${other.legalEntityId}/reactivate`],
      ['get', `/units/${other.unitId}`],
      ['patch', `/units/${other.unitId}`, { name: 'Invasão' }],
      ['post', `/units/${other.unitId}/deactivate`],
      ['post', `/units/${other.unitId}/reactivate`],
      ['get', `/users/${other.userId}`],
      ['patch', `/users/${other.userId}`, { name: 'Invasão' }],
      ['post', `/users/${other.userId}/reset-password`],
      ['post', `/users/${other.userId}/reset-mfa`],
      ['post', `/users/${other.userId}/deactivate`],
      ['post', `/users/${other.user2Id}/reactivate`],
      ['get', `/users/${other.userId}/memberships`],
      [
        'put',
        `/users/${other.userId}/memberships`,
        { memberships: [{ roleId: roles.cashier, unitId: unitId(net, 'MCZ-01') }] },
      ],
      ['get', `/roles/${other.unitRoleId}`],
      ['patch', `/roles/${other.unitRoleId}`, { name: 'Invasão' }],
      ['delete', `/roles/${other.unitRoleId}`],
    ];
    for (const [method, path, body] of calls) {
      const res = await admin.send(method, path, body);
      expectProblem(res, 404, 'resource.not_found');
    }
    // Nada mudou na outra rede.
    const untouched = await runInTenantTransaction(app, { tenantId: other.tenantId }, async (tx) => ({
      legalEntity: await tx.legalEntity.findUniqueOrThrow({ where: { id: other.legalEntityId } }),
      user: await tx.user.findUniqueOrThrow({ where: { id: other.userId } }),
      role: await tx.role.findUniqueOrThrow({ where: { id: other.unitRoleId } }),
      sessions: await tx.session.count({ where: { userId: other.userId, revokedAt: null } }),
    }));
    expect(untouched.legalEntity).toMatchObject({ corporateName: 'Empresa vizinha Ltda', status: 'active' });
    expect(untouched.user).toMatchObject({ name: 'Usuário vizinha', status: 'active' });
    expect(untouched.role.name).toBe('Unidade vizinha');
    expect(untouched.sessions).toBe(1);
  });

  it('referências a papel, unidade ou CNPJ de outro tenant são recusadas como inexistentes', async () => {
    let res = await admin.post('/units', {
      legalEntityId: other.legalEntityId,
      name: 'Unidade Cruzada',
      code: 'CRZ-01',
      city: 'Maceió',
      uf: 'AL',
      timezone: 'America/Maceio',
    });
    expect(expectProblem(res, 400, 'validation_failed').errors?.[0]?.path).toBe('legalEntityId');
    res = await admin.post('/users', {
      name: 'Pessoa Cruzada',
      email: 'cruzada@rede-demo.test',
      memberships: [
        { roleId: other.unitRoleId, unitId: unitId(net, 'MCZ-01') },
        { roleId: roles.cashier, unitId: other.unitId },
      ],
    });
    expect(expectProblem(res, 400, 'validation_failed').errors).toEqual([
      { path: 'memberships.0.roleId', message: 'Papel não encontrado' },
      { path: 'memberships.1.unitId', message: 'Unidade não encontrada' },
    ]);
    res = await admin.put(`/users/${net.reception.id}/memberships`, {
      memberships: [{ roleId: other.networkRoleId, unitId: null }],
    });
    expectProblem(res, 400, 'validation_failed');
    // Cursor apontando para registro de outra rede: inválido (não revela nada).
    const cursor = Buffer.from(JSON.stringify(['id', other.userId])).toString('base64url');
    expectProblem(await admin.get(`/users?cursor=${cursor}`), 400, 'validation_failed');
  });

  it('listas, buscas e opções nunca trazem dados de outro tenant', async () => {
    const ids = (res: { body: unknown }) => (itemsOf(res) as { id: string }[]).map((i) => i.id);
    const foreign = [
      other.legalEntityId,
      other.unitId,
      other.userId,
      other.user2Id,
      other.networkRoleId,
      other.unitRoleId,
      other.auditEventId,
    ];
    const lists = await Promise.all([
      admin.get('/legal-entities?limit=100'),
      admin.get('/units?limit=100'),
      admin.get('/users?limit=100'),
      admin.get('/roles'),
      admin.get('/audit-events?limit=100'),
      admin.get('/lookups/users?limit=50'),
      admin.get('/lookups/assignable-roles'),
      admin.get(`/lookups/assignable-roles?unitId=${unitId(net, 'MCZ-01')}`),
    ]);
    for (const res of lists) {
      expectStatus(res, 200);
      for (const id of ids(res)) expect(foreign).not.toContain(id);
    }
    expect((await admin.get('/lookups/users?q=vizinha')).body).toEqual({ items: [] });
    expect((await admin.get(`/lookups/assignable-roles?unitId=${other.unitId}`)).body).toEqual({ items: [] });
    expect(itemsOf(await admin.get(`/audit-events?entityId=${other.user2Id}`))).toEqual([]);
    expect(itemsOf(await admin.get(`/users?roleId=${other.unitRoleId}`))).toEqual([]);
    expect(itemsOf(await admin.get(`/units?legalEntityId=${other.legalEntityId}`))).toEqual([]);
    // O CNPJ da outra rede é o mesmo da rede de demonstração: único POR tenant.
    expect(itemsOf(await admin.get('/legal-entities?q=11222333'))).toHaveLength(1);
    expectStatus(
      await admin.post('/legal-entities', { cnpj: cnpjFrom('556677880001'), corporateName: 'Própria Ltda' }),
      201,
    );
  });

  it('cada rota exige a sua permissão: recepção não acessa nada; gerente só usuários e opções', async () => {
    const userId = net.reception.id;
    const adminRoutes: Route[] = [
      ['get', '/legal-entities'],
      ['post', '/legal-entities', {}],
      ['get', `/legal-entities/${other.legalEntityId}`],
      ['patch', `/legal-entities/${other.legalEntityId}`, {}],
      ['post', `/legal-entities/${other.legalEntityId}/deactivate`],
      ['post', `/legal-entities/${other.legalEntityId}/reactivate`],
      ['get', '/units'],
      ['post', '/units', {}],
      ['get', `/units/${other.unitId}`],
      ['patch', `/units/${other.unitId}`, {}],
      ['post', `/units/${other.unitId}/deactivate`],
      ['post', `/units/${other.unitId}/reactivate`],
      ['get', '/roles'],
      ['post', '/roles', {}],
      ['get', `/roles/${roles.cashier}`],
      ['patch', `/roles/${roles.cashier}`, {}],
      ['delete', `/roles/${roles.cashier}`],
      ['get', '/permissions'],
      ['get', '/audit-events'],
      ['get', '/settings/security'],
      ['patch', '/settings/security', {}],
      ['get', '/users', undefined, 'users'],
      ['post', '/users', {}, 'users'],
      ['get', `/users/${userId}`, undefined, 'users'],
      ['patch', `/users/${userId}`, {}, 'users'],
      ['post', `/users/${userId}/reset-password`, undefined, 'users'],
      ['post', `/users/${userId}/reset-mfa`, undefined, 'users'],
      ['post', `/users/${userId}/deactivate`, undefined, 'users'],
      ['post', `/users/${userId}/reactivate`, undefined, 'users'],
      ['get', `/users/${userId}/memberships`, undefined, 'users'],
      ['put', `/users/${userId}/memberships`, {}, 'users'],
      ['get', '/lookups/assignable-roles', undefined, 'users'],
      ['get', '/lookups/users', undefined, 'users'],
    ];
    const before = await deniedCount();
    for (const [method, path, body] of adminRoutes) {
      expectProblem(await reception.send(method, path, body), 403, 'access.forbidden');
    }
    for (const [method, path, body, kind] of adminRoutes) {
      const res = await manager.send(method, path, body);
      if (kind === 'users') {
        // Passa pela permissão; o resultado depende da rota (validação, contenção...).
        expect(res.status, `${method} ${path}`).not.toBe(403);
      } else {
        expectProblem(res, 403, 'access.forbidden');
      }
    }
    const network = adminRoutes.filter((r) => r[3] !== 'users').length;
    expect((await deniedCount()) - before).toBe(adminRoutes.length + network);

    // A recusa ao gerente é sempre pela permissão de rede.
    const last = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({
        where: { action: 'auth.access_denied', actorUserId: net.manager.id },
        orderBy: { id: 'desc' },
      }),
    );
    expect(last.changes).toMatchObject({ scope: 'network', reason: 'access.forbidden' satisfies ProblemCode });
  });

  it('o OpenAPI publica todas as rotas de administração com operationId e erros Problem', () => {
    const document = buildOpenApiDocument(t.app);
    const expected: Record<string, string[]> = {
      '/api/v1/legal-entities': ['get', 'post'],
      '/api/v1/legal-entities/{id}': ['get', 'patch'],
      '/api/v1/legal-entities/{id}/deactivate': ['post'],
      '/api/v1/legal-entities/{id}/reactivate': ['post'],
      '/api/v1/units': ['get', 'post'],
      '/api/v1/units/{id}': ['get', 'patch'],
      '/api/v1/units/{id}/deactivate': ['post'],
      '/api/v1/units/{id}/reactivate': ['post'],
      '/api/v1/users': ['get', 'post'],
      '/api/v1/users/{id}': ['get', 'patch'],
      '/api/v1/users/{id}/reset-password': ['post'],
      '/api/v1/users/{id}/reset-mfa': ['post'],
      '/api/v1/users/{id}/deactivate': ['post'],
      '/api/v1/users/{id}/reactivate': ['post'],
      '/api/v1/users/{id}/memberships': ['get', 'put'],
      '/api/v1/roles': ['get', 'post'],
      '/api/v1/roles/{id}': ['get', 'patch', 'delete'],
      '/api/v1/permissions': ['get'],
      '/api/v1/lookups/assignable-roles': ['get'],
      '/api/v1/lookups/users': ['get'],
      '/api/v1/audit-events': ['get'],
      '/api/v1/settings/security': ['get', 'patch'],
    };
    const operationIds = new Set<string>();
    for (const [path, methods] of Object.entries(expected)) {
      const item = document.paths[path] as Record<string, { operationId?: string; responses: Record<string, unknown> }>;
      expect(item, path).toBeDefined();
      for (const method of methods) {
        const operation = item[method];
        expect(operation?.operationId, `${method} ${path}`).toBeTruthy();
        operationIds.add(operation!.operationId!);
        expect(Object.keys(operation!.responses)).toContain('403');
      }
    }
    expect(operationIds.size).toBe(Object.values(expected).flat().length);
    // Parâmetros de query expandidos (o web tipa os filtros).
    const listUsers = document.paths['/api/v1/users']!.get as { parameters: { name: string; in: string }[] };
    expect(
      listUsers.parameters
        .filter((p) => p.in === 'query')
        .map((p) => p.name)
        .sort(),
    ).toEqual(['cursor', 'limit', 'q', 'roleId', 'status', 'unitId'].sort());
    const createUserOp = document.paths['/api/v1/users']!.post as { parameters?: { name: string; in: string }[] };
    expect(createUserOp.parameters?.some((p) => p.in === 'header' && p.name === 'Idempotency-Key')).toBe(true);
  });

  const deniedCount = () =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.count({ where: { action: 'auth.access_denied' } }));
});
