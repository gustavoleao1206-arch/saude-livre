import { randomBytes } from 'node:crypto';
import {
  AuditEventPageSchema,
  CreateUserRequestSchema,
  CreateUserResponseSchema,
  MembershipListSchema,
  SessionContextSchema,
  TemporaryPasswordSchema,
  type User,
  UserPageSchema,
  UserSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IdempotencyService } from '../../src/core/idempotency/idempotency.service.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  HOUR,
  MINUTE,
  TestBrowser,
  type TestApp,
} from '../support/auth-app.js';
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
import { createAppClient, createOwnerClient } from '../support/db.js';
import { createTenantFixture } from '../support/fixtures.js';
import { withNetworkAdminLockHeld } from '../support/locks.js';

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const IDEM = 'Idempotency-Key';
const TEMP_PASSWORD = /^[A-HJ-NP-Za-km-z2-9]{5}(-[A-HJ-NP-Za-km-z2-9]{5}){3}$/;

describe('administração: usuários e vínculos (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let roles: Record<SystemRoleKey, string>;
  let admin: TestBrowser;
  let MCZ: string;
  let REC: string;
  let SSA: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    roles = await systemRoleIds(owner, net.tenantId);
    admin = await signInAdmin(t, net);
    [MCZ, REC, SSA] = [unitId(net, 'MCZ-01'), unitId(net, 'REC-01'), unitId(net, 'SSA-01')];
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
  const allAuditText = async () =>
    JSON.stringify(await inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany()));
  const userRow = (id: string) => inTenant(owner, net.tenantId, (tx) => tx.user.findUniqueOrThrow({ where: { id } }));
  const getUser = async (browser: TestBrowser, id: string): Promise<User> => {
    const res = await browser.get(`/users/${id}`);
    expectStatus(res, 200);
    return UserSchema.parse(res.body);
  };

  describe('cadastro', () => {
    it('senha provisória gerada e exibida uma vez (72 h, troca obrigatória); auditoria sem a senha', async () => {
      const body = {
        name: 'Nova Pessoa Fictícia',
        email: '  Nova.Pessoa@Rede-Demo.TEST ',
        memberships: [{ roleId: roles.reception, unitId: MCZ }],
      };
      const headers = { [IDEM]: '2f6f0d1e-cadastro-nova-pessoa' };
      const res = await admin.post('/users', body, { headers });
      expectStatus(res, 201);
      const { user, credentials } = CreateUserResponseSchema.parse(res.body);
      expect(user).toMatchObject({
        name: 'Nova Pessoa Fictícia',
        email: 'nova.pessoa@rede-demo.test',
        status: 'active',
        mustChangePassword: true,
        mfaEnrolled: false,
        mfaRequired: false,
        lockedUntil: null,
        lastLoginAt: null,
      });
      expect(user.memberships).toEqual([
        expect.objectContaining({ roleId: roles.reception, roleName: 'Recepção', roleScope: 'unit', unitId: MCZ }),
      ]);
      expect(credentials.temporaryPassword).toMatch(TEMP_PASSWORD);
      expect(new Date(credentials.expiresAt).getTime()).toBe(t.clock.now().getTime() + 72 * HOUR);

      // A repetição com a mesma chave não reenvia a senha nem duplica o usuário.
      const again = await admin.post('/users', body, { headers });
      expect(expectProblem(again, 409, 'conflict.idempotency').detail).toMatch(/não é exibida de novo/);
      expect(await inTenant(owner, net.tenantId, (tx) => tx.user.count({ where: { email: user.email } }))).toBe(1);
      const key = await inTenant(owner, net.tenantId, (tx) => tx.idempotencyKey.findFirstOrThrow());
      expect(key).toMatchObject({ statusCode: 201, response: null });

      // A senha provisória só serve para trocar a senha.
      const browser = new TestBrowser(t);
      const login = await browser.post('/auth/login', { email: user.email, password: credentials.temporaryPassword });
      expect(login.body).toEqual({ status: 'password_change_required' });

      const [event] = (await audit('user.created')).filter((e) => e.actorUserId !== null);
      expect(event).toMatchObject({ entityType: 'user', entityId: user.id, entityLabel: 'Nova Pessoa Fictícia' });
      expect(event!.changes).toEqual({
        name: 'Nova Pessoa Fictícia',
        memberships: [
          { roleId: roles.reception, roleName: 'Recepção', unitId: MCZ, unitName: 'Demo Maceió - Ponta Verde' },
        ],
      });
      expect(await allAuditText()).not.toContain(credentials.temporaryPassword);
      const { updatedAt: _updatedAt, ...stable } = user;
      expect(await getUser(admin, user.id)).toMatchObject(stable);
      expect(JSON.stringify((await admin.get(`/users/${user.id}`)).body)).not.toContain('temporaryPassword');
    });

    it('valida vínculos (escopo, papel e unidade) e e-mail único na rede (M15b: outra rede pode ter o mesmo)', async () => {
      const base = { name: 'Pessoa Inválida', email: 'invalida@rede-demo.test' };
      const fail = async (memberships: unknown, status: number, code: Parameters<typeof expectProblem>[2]) =>
        expectProblem(await admin.post('/users', { ...base, memberships }), status, code);

      let problem = await fail([{ roleId: roles.auditor, unitId: MCZ }], 400, 'validation_failed');
      expect(problem.errors).toEqual([
        { path: 'memberships.0.unitId', message: 'Papel de rede vale para todas as unidades: não informe a unidade' },
      ]);
      problem = await fail(
        [
          { roleId: roles.cashier, unitId: MCZ },
          { roleId: roles.reception, unitId: null },
        ],
        400,
        'validation_failed',
      );
      expect(problem.errors).toEqual([{ path: 'memberships.1.unitId', message: 'Selecione a unidade' }]);
      problem = await fail([{ roleId: '019a0000-0000-7000-8000-000000000999', unitId: MCZ }], 400, 'validation_failed');
      expect(problem.errors?.[0]?.path).toBe('memberships.0.roleId');
      problem = await fail(
        [{ roleId: roles.cashier, unitId: '019a0000-0000-7000-8000-000000000999' }],
        400,
        'validation_failed',
      );
      expect(problem.errors?.[0]).toEqual({ path: 'memberships.0.unitId', message: 'Unidade não encontrada' });
      await fail([], 400, 'validation_failed');
      await fail(
        [
          { roleId: roles.cashier, unitId: MCZ },
          { roleId: roles.cashier, unitId: MCZ },
        ],
        400,
        'validation_failed',
      );

      expectStatus(await admin.post(`/units/${unitId(net, 'FOR-01')}/deactivate`), 200);
      problem = await fail([{ roleId: roles.cashier, unitId: unitId(net, 'FOR-01') }], 403, 'access.unit_not_allowed');
      expect(problem.errors?.[0]?.path).toBe('memberships.0.unitId');

      const duplicate = await admin.post('/users', {
        ...base,
        email: 'RECEPCAO@rede-demo.test',
        memberships: [{ roleId: roles.cashier, unitId: MCZ }],
      });
      expect(expectProblem(duplicate, 409, 'identity.email_duplicate').errors?.[0]?.path).toBe('email');
      // E-mail de usuário de OUTRO tenant: aceito como qualquer e-mail novo (M15b, ADR-0028), sem revelar a outra rede.
      const app = createAppClient();
      try {
        const other = await createTenantFixture(app, 'outra');
        const res = await admin.post('/users', {
          ...base,
          email: other.email,
          memberships: [{ roleId: roles.cashier, unitId: MCZ }],
        });
        expectStatus(res, 201);
      } finally {
        await app.$disconnect();
      }
      expect(await inTenant(owner, net.tenantId, (tx) => tx.user.count({ where: { name: base.name } }))).toBe(1);
    });
  });

  describe('regras de contenção (M01 3.6)', () => {
    it('gerente concede só papéis de unidade nas unidades que gerencia e vê só os usuários delas (3.6.2/3.6.6)', async () => {
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      const created = await createUser(t, manager, { memberships: [{ roleId: roles.cashier, unitId: REC }] });
      expect(created.created.user.memberships[0]).toMatchObject({ roleName: 'Caixa', unitId: REC });

      let res = await manager.post('/users', {
        name: 'Auditor Fictício',
        email: 'auditor.ficticio@rede-demo.test',
        memberships: [{ roleId: roles.auditor, unitId: null }],
      });
      expect(expectProblem(res, 403, 'access.cannot_grant_permission').errors).toEqual([
        { path: 'memberships.0.roleId', message: 'Só quem gerencia usuários da rede inteira concede papéis de rede' },
      ]);
      res = await manager.post('/users', {
        name: 'Caixa Salvador',
        email: 'caixa.salvador@rede-demo.test',
        memberships: [{ roleId: roles.cashier, unitId: SSA }],
      });
      expect(expectProblem(res, 403, 'access.cannot_grant_permission').errors?.[0]?.message).toBe(
        'Você não gerencia usuários nesta unidade',
      );

      const salvador = await createUser(t, admin, { memberships: [{ roleId: roles.reception, unitId: SSA }] });
      const visible = UserPageSchema.parse((await manager.get('/users?limit=100')).body).items.map((u) => u.id);
      expect(visible.sort()).toEqual([created.created.user.id, net.manager.id, net.reception.id].sort());
      expectProblem(await manager.get(`/users/${salvador.created.user.id}`), 404, 'resource.not_found');
      expectProblem(await manager.get(`/users/${net.admin.id}`), 404, 'resource.not_found');
      expectProblem(await manager.get(`/users/${net.admin.id}/memberships`), 404, 'resource.not_found');
      expectProblem(await manager.post(`/users/${net.admin.id}/deactivate`), 404, 'resource.not_found');
      expect(UserPageSchema.parse((await manager.get(`/users?unitId=${SSA}`)).body).items).toEqual([]);

      const denied = await audit('auth.access_denied');
      expect(denied.map((e) => (e.changes as { rule?: string }).rule)).toEqual(['network_role', 'unit_out_of_scope']);
      expect(denied[0]).toMatchObject({ actorUserId: net.manager.id, outcome: 'denied' });
      expect(denied[0]!.changes).toMatchObject({
        reason: 'access.cannot_grant_permission',
        route: 'POST /api/v1/users',
        roleId: roles.auditor,
      });
    });

    it('escrita sobre o alvo: própria conta, alvo com vínculo de rede, outra unidade e permissões a mais', async () => {
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      const networkToo = await createUser(t, admin, {
        memberships: [
          { roleId: roles.reception, unitId: MCZ },
          { roleId: roles.auditor, unitId: null },
        ],
      });
      const twoUnits = await createUser(t, admin, {
        memberships: [
          { roleId: roles.reception, unitId: MCZ },
          { roleId: roles.reception, unitId: SSA },
        ],
      });
      // Visíveis (vínculo em MCZ-01), mas fora do alcance de escrita do gerente.
      for (const target of [networkToo, twoUnits]) {
        const id = target.created.user.id;
        expectStatus(await manager.get(`/users/${id}`), 200);
        expectProblem(await manager.patch(`/users/${id}`, { name: 'Outro Nome' }), 403, 'access.cannot_manage_target');
        expectProblem(await manager.post(`/users/${id}/reset-password`), 403, 'access.cannot_manage_target');
        expectProblem(
          await manager.put(`/users/${id}/memberships`, { memberships: [{ roleId: roles.cashier, unitId: MCZ }] }),
          403,
          'access.cannot_manage_target',
        );
      }
      // Própria conta: nunca por /users/:id (use /me).
      expectProblem(
        await manager.patch(`/users/${net.manager.id}`, { name: 'Gil' }),
        403,
        'access.cannot_manage_target',
      );
      expectProblem(
        await manager.put(`/users/${net.manager.id}/memberships`, {
          memberships: [{ roleId: roles.cashier, unitId: MCZ }],
        }),
        403,
        'access.cannot_edit_own_memberships',
      );
      expectProblem(await admin.post(`/users/${net.admin.id}/deactivate`), 403, 'access.cannot_manage_target');
      expectProblem(await admin.post(`/users/${net.admin.id}/reset-mfa`), 403, 'access.cannot_manage_target');
      // O gerente gerencia quem está contido nas suas unidades e permissões.
      expectStatus(await manager.patch(`/users/${net.reception.id}`, { name: 'Rita Recepção Alterada' }), 200);

      const rules = (await audit('auth.access_denied')).map((e) => [
        (e.changes as { reason: string }).reason,
        (e.changes as { rule?: string }).rule,
        e.entityId,
      ]);
      expect(rules).toEqual([
        ...['network_target', 'network_target', 'network_target'].map((r) => [
          'access.cannot_manage_target',
          r,
          networkToo.created.user.id,
        ]),
        ...['unit_out_of_scope', 'unit_out_of_scope', 'unit_out_of_scope'].map((r) => [
          'access.cannot_manage_target',
          r,
          twoUnits.created.user.id,
        ]),
        ['access.cannot_manage_target', 'self', net.manager.id],
        ['access.cannot_edit_own_memberships', 'self', net.manager.id],
        ['access.cannot_manage_target', 'self', net.admin.id],
        ['access.cannot_manage_target', 'self', net.admin.id],
      ]);
    });

    it('operador com menos permissões: não gerencia nem concede além do que tem (3.6.2/3.6.4)', async () => {
      // Papel personalizado: gerencia usuários, mas só tem o que o Caixa tem (painel, vendas, caixa, a
      // consulta de pacientes da decisão 14 da Etapa 4 e a de pacotes do M09).
      const res = await admin.post('/roles', {
        name: 'Supervisor de caixa',
        scope: 'unit',
        permissions: [
          'admin.users.manage',
          'dashboard.view',
          'packages.read',
          'patients.read',
          'sales.read',
          'sales.write',
          'sales.cash.operate',
        ],
      });
      expectStatus(res, 201);
      const supervisorRole = (res.body as { id: string }).id;
      const { browser } = await createUser(
        t,
        admin,
        { memberships: [{ roleId: supervisorRole, unitId: MCZ }] },
        { login: true },
      );
      const supervisor = browser!;

      // Recepção cadastra pacientes e tem agendamentos: além do supervisor.
      expectStatus(await supervisor.get(`/users/${net.reception.id}`), 200);
      expectProblem(await supervisor.post(`/users/${net.reception.id}/deactivate`), 403, 'access.cannot_manage_target');
      const grant = await supervisor.post('/users', {
        name: 'Recepção Nova',
        email: 'recepcao.nova@rede-demo.test',
        memberships: [{ roleId: roles.reception, unitId: MCZ }],
      });
      expect(expectProblem(grant, 403, 'access.cannot_grant_permission').errors?.[0]?.message).toBe(
        'Este papel tem permissões que você não tem nesta unidade',
      );
      // Caixa (painel, vendas, caixa e consulta de pacientes) está contido.
      const cashier = await createUser(t, supervisor, { memberships: [{ roleId: roles.cashier, unitId: MCZ }] });
      expectStatus(await supervisor.post(`/users/${cashier.created.user.id}/deactivate`), 200);
      // assignable-roles já vem filtrado pela mesma regra.
      const options = (await supervisor.get(`/lookups/assignable-roles?unitId=${MCZ}`)).body as {
        items: { name: string }[];
      };
      expect(options.items.map((o) => o.name)).toEqual(['Caixa', 'Supervisor de caixa']);
    });
  });

  describe('ids (UUID) em maiúsculas', () => {
    const mfaCount = (userId: string) => inTenant(owner, net.tenantId, (tx) => tx.mfaTotp.count({ where: { userId } }));

    it('o próprio id em maiúsculas não contorna a regra da própria conta em nenhuma escrita (3.6.3)', async () => {
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      const self = net.manager.id.toUpperCase();
      expectProblem(
        await manager.patch(`/users/${self}`, { name: 'Gil Renomeado' }),
        403,
        'access.cannot_manage_target',
      );
      expectProblem(await manager.post(`/users/${self}/reset-password`), 403, 'access.cannot_manage_target');
      expectProblem(await manager.post(`/users/${self}/reset-mfa`), 403, 'access.cannot_manage_target');
      expectProblem(await manager.post(`/users/${self}/deactivate`), 403, 'access.cannot_manage_target');
      expectProblem(await manager.post(`/users/${self}/reactivate`), 403, 'access.cannot_manage_target');
      expectProblem(
        await manager.put(`/users/${self}/memberships`, { memberships: [{ roleId: roles.unit_manager, unitId: MCZ }] }),
        403,
        'access.cannot_edit_own_memberships',
      );

      expect(await userRow(net.manager.id)).toMatchObject({
        name: 'Gil Gerente Fictício',
        status: 'active',
        mustChangePassword: false,
      });
      expect(
        await inTenant(owner, net.tenantId, (tx) => tx.membership.count({ where: { userId: net.manager.id } })),
      ).toBe(2);
      expect(await mfaCount(net.manager.id)).toBe(1);
      expectStatus(await manager.get('/me'), 200);
      // As recusas são auditadas com o id canônico (o filtro da auditoria compara texto).
      const denied = await audit('auth.access_denied');
      expect(denied.map((e) => [(e.changes as { rule?: string }).rule, e.entityId])).toEqual(
        Array.from({ length: 6 }, () => ['self', net.manager.id]),
      );
    });

    it('o único administrador não redefine o próprio MFA com o id em maiúsculas (3.6.3 e 2.4.3)', async () => {
      expect(await mfaCount(net.admin.id)).toBe(1);
      expectProblem(
        await admin.post(`/users/${net.admin.id.toUpperCase()}/reset-mfa`),
        403,
        'access.cannot_manage_target',
      );
      expect(await mfaCount(net.admin.id)).toBe(1);
      expectStatus(await admin.get('/me'), 200);
    });

    it('sessão roubada: nova senha + reset de MFA simultâneos na própria conta não tomam a conta', async () => {
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      const before = await userRow(net.manager.id);
      const self = net.manager.id.toUpperCase();
      const [password, mfa] = await Promise.all([
        manager.post(`/users/${self}/reset-password`),
        manager.post(`/users/${self}/reset-mfa`),
      ]);
      expectProblem(password, 403, 'access.cannot_manage_target');
      expectProblem(mfa, 403, 'access.cannot_manage_target');
      const after = await userRow(net.manager.id);
      expect(after.passwordHash).toBe(before.passwordHash);
      expect(after.mustChangePassword).toBe(false);
      expect(await mfaCount(net.manager.id)).toBe(1);
      expectStatus(await manager.get('/me'), 200);
    });

    it('sobre outro usuário: age no registro certo, normaliza corpo, query e X-Unit-Id e audita o id canônico', async () => {
      const RECEPTION = net.reception.id.toUpperCase();
      let res = await admin.patch(`/users/${RECEPTION}`, { name: 'Rita Caixa Alta' });
      expect(UserSchema.parse(res.body)).toMatchObject({ id: net.reception.id, name: 'Rita Caixa Alta' });
      const [updated] = await audit('user.updated');
      expect(updated!.entityId).toBe(net.reception.id);
      for (const entityId of [net.reception.id, RECEPTION]) {
        const page = AuditEventPageSchema.parse(
          (await admin.get(`/audit-events?action=user.updated&entityId=${entityId}`)).body,
        );
        expect(page.items.map((e) => e.entityId)).toEqual([net.reception.id]);
      }

      // Vínculos com ids em maiúsculas: o atual é mantido (mesmo id) e só o novo entra.
      const [current] = MembershipListSchema.parse((await admin.get(`/users/${RECEPTION}/memberships`)).body).items;
      res = await admin.put(`/users/${RECEPTION}/memberships`, {
        memberships: [
          { roleId: roles.reception.toUpperCase(), unitId: MCZ.toUpperCase() },
          { roleId: roles.cashier.toUpperCase(), unitId: REC.toUpperCase() },
        ],
      });
      expectStatus(res, 200);
      const items = MembershipListSchema.parse(res.body).items;
      expect(items.map((m) => [m.roleId, m.unitId])).toEqual([
        [roles.reception, MCZ],
        [roles.cashier, REC],
      ]);
      expect(items.find((m) => m.roleId === roles.reception)!.id).toBe(current!.id);
      const [replaced] = await audit('user.memberships_replaced');
      expect(replaced!.entityId).toBe(net.reception.id);
      expect(replaced!.changes).toEqual({
        added: [{ roleId: roles.cashier, roleName: 'Caixa', unitId: REC, unitName: 'Demo Recife - Boa Viagem' }],
        removed: [],
      });
      // Vínculo repetido que só difere na caixa: recusado como o contrato recusa o repetido.
      res = await admin.put(`/users/${RECEPTION}/memberships`, {
        memberships: [
          { roleId: roles.cashier, unitId: REC },
          { roleId: roles.cashier.toUpperCase(), unitId: REC.toUpperCase() },
        ],
      });
      expect(expectProblem(res, 400, 'validation_failed').errors).toEqual([
        { path: 'memberships', message: 'Vínculo repetido' },
      ]);

      // Filtros da lista, cabeçalho X-Unit-Id e troca da unidade ativa.
      const names = UserPageSchema.parse(
        (await admin.get(`/users?roleId=${roles.unit_manager.toUpperCase()}`)).body,
      ).items.map((u) => u.name);
      expect(names).toEqual(['Gil Gerente Fictício']);
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      expectStatus(await manager.get('/users', { headers: { 'x-unit-id': REC.toUpperCase() } }), 200);
      res = await manager.put('/me/active-unit', { unitId: REC.toUpperCase() });
      expectStatus(res, 200);
      expect(SessionContextSchema.parse(res.body).activeUnitId).toBe(REC);
    });
  });

  describe('Idempotency-Key com requisições simultâneas', () => {
    const EMAIL = 'em.andamento@rede-demo.test';
    const bodyFor = () => ({
      name: 'Pessoa Em Andamento',
      email: EMAIL,
      memberships: [{ roleId: roles.cashier, unitId: MCZ }],
    });
    const keyRow = (key: string) => {
      const now = t.clock.now();
      return {
        tenantId: net.tenantId,
        userId: net.admin.id,
        key,
        method: 'POST',
        path: '/api/v1/users',
        requestHash: t.app
          .get(IdempotencyService)
          .requestHash('POST', '/api/v1/users', CreateUserRequestSchema.parse(bodyFor())),
        createdAt: now,
        expiresAt: new Date(now.getTime() + 24 * HOUR),
      };
    };
    const usersWithEmail = () => inTenant(owner, net.tenantId, (tx) => tx.user.count({ where: { email: EMAIL } }));

    it('repetição enquanto a primeira ainda roda → conflict.idempotency "em andamento", sem cadastrar', async () => {
      const key = 'chave-em-andamento-0001';
      await inTenant(owner, net.tenantId, (tx) => tx.idempotencyKey.create({ data: keyRow(key) }));
      const res = await admin.post('/users', bodyFor(), { headers: { [IDEM]: key } });
      expect(expectProblem(res, 409, 'conflict.idempotency').detail).toBe(
        'A solicitação com esta chave ainda está em andamento.',
      );
      expect(await usersWithEmail()).toBe(0);
    });

    it('corrida na reserva da chave (violação de unicidade) → conflict.idempotency, não 500', async () => {
      const key = 'chave-corrida-reserva-0001';
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let signalXid!: (xid: string) => void;
      const xid = new Promise<string>((resolve) => (signalXid = resolve));
      // A "outra requisição" reserva a mesma chave numa transação ainda não confirmada.
      const holder = runInTenantTransaction(
        owner,
        { tenantId: net.tenantId },
        async (tx) => {
          await tx.idempotencyKey.create({ data: keyRow(key) });
          const [row] = await tx.$queryRaw<{ xid: string }[]>`
            SELECT transactionid::text AS xid FROM pg_locks
            WHERE pid = pg_backend_pid() AND locktype = 'transactionid' AND granted`;
          signalXid(row!.xid);
          await released;
        },
        { timeout: 60_000 },
      );
      const ownXid = await xid;
      const pending = admin.post('/users', bodyFor(), { headers: { [IDEM]: key } });
      // A reserva da API fica parada no índice único, esperando a transação do teste.
      let waiting = 0;
      try {
        for (let i = 0; i < 250 && waiting === 0; i += 1) {
          const [row] = await owner.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_locks
            WHERE locktype = 'transactionid' AND NOT granted AND transactionid::text = ${ownXid}`;
          waiting = row?.n ?? 0;
          if (waiting === 0) await pause(20);
        }
      } finally {
        release();
        await holder;
      }
      expect(waiting).toBe(1);
      const res = await pending;
      expect(expectProblem(res, 409, 'conflict.idempotency').detail).toBe(
        'A solicitação com esta chave ainda está em andamento.',
      );
      expect(await usersWithEmail()).toBe(0);
    });

    it('duplo clique: dois POST /users iguais ao mesmo tempo → um 201 e um 409, um usuário e uma chave', async () => {
      const headers = { [IDEM]: 'chave-duplo-clique-0001' };
      const responses = await Promise.all([
        admin.post('/users', bodyFor(), { headers }),
        admin.post('/users', bodyFor(), { headers }),
      ]);
      expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
      expectProblem(
        responses.find((r) => r.status === 409)!,
        409,
        'conflict.idempotency',
      );
      expect(await usersWithEmail()).toBe(1);
      expect(await inTenant(owner, net.tenantId, (tx) => tx.idempotencyKey.count())).toBe(1);
    });
  });

  describe('ações sobre o usuário', () => {
    it('PATCH: nome audita user.updated; mudar o e-mail derruba as sessões e audita o e-mail mascarado', async () => {
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      let res = await admin.patch(`/users/${net.reception.id}`, { name: 'Rita Nova Recepção' });
      expect(UserSchema.parse(res.body).name).toBe('Rita Nova Recepção');
      expectStatus(await reception.get('/me'), 200);

      res = await admin.patch(`/users/${net.reception.id}`, { email: 'RITA.NOVA@rede-demo.test' });
      expect(UserSchema.parse(res.body).email).toBe('rita.nova@rede-demo.test');
      expectProblem(await reception.get('/me'), 401, 'auth.session_expired');
      expectStatus(
        await signInWith(t, 'rita.nova@rede-demo.test', net.reception.password).then((b) => b.get('/me')),
        200,
      );

      expectProblem(
        await admin.patch(`/users/${net.reception.id}`, { email: net.manager.email }),
        409,
        'identity.email_duplicate',
      );
      // Sem mudança real: nada é gravado.
      expectStatus(await admin.patch(`/users/${net.reception.id}`, { name: 'Rita Nova Recepção' }), 200);
      expectProblem(await admin.patch(`/users/${net.reception.id}`, {}), 400, 'validation_failed');
      expectProblem(
        await admin.patch(`/users/${net.reception.id}`, { email: 'nao-e-email' }),
        400,
        'validation_failed',
      );

      expect((await audit('user.updated')).map((e) => e.changes)).toEqual([
        { before: { name: 'Rita Recepção Fictícia' }, after: { name: 'Rita Nova Recepção' } },
      ]);
      const [emailChanged] = await audit('user.email_changed');
      expect(emailChanged!.changes).toEqual({
        before: { email: 'r***@rede-demo.test' },
        after: { email: 'r***@rede-demo.test' },
        sessionsRevoked: 1,
        devicesRevoked: 0,
      });
      expect(await allAuditText()).not.toContain('rita.nova@rede-demo.test');
    });

    it('nova senha provisória: a anterior deixa de valer, sessões revogadas e bloqueio liberado', async () => {
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      // Bloqueios vigentes: a janela do MFA (S8) e o login de uma origem (S1).
      await inTenant(owner, net.tenantId, async (tx) => {
        await tx.user.update({
          where: { id: net.reception.id },
          data: { mfaFailedAttempts: 10, mfaLockedUntil: new Date(t.clock.now().getTime() + 15 * MINUTE) },
        });
        await tx.$executeRaw`
          INSERT INTO login_attempts (key_hash, user_id, failed_attempts, locked_until, last_failed_at)
          VALUES (${randomBytes(32)}, ${net.reception.id}::uuid, 10,
                  ${new Date(t.clock.now().getTime() + 20 * MINUTE)}, ${t.clock.now()})`;
      });
      expect((await getUser(admin, net.reception.id)).lockedUntil).toBe(
        new Date(t.clock.now().getTime() + 20 * MINUTE).toISOString(),
      );

      const headers = { [IDEM]: 'reset-senha-recepcao-0001' };
      const res = await admin.post(`/users/${net.reception.id}/reset-password`, undefined, { headers });
      expectStatus(res, 200);
      const credentials = TemporaryPasswordSchema.parse(res.body);
      expect(credentials.temporaryPassword).toMatch(TEMP_PASSWORD);
      expect(
        expectProblem(
          await admin.post(`/users/${net.reception.id}/reset-password`, undefined, { headers }),
          409,
          'conflict.idempotency',
        ).detail,
      ).toMatch(/não é exibida de novo/);

      expectProblem(await reception.get('/me'), 401, 'auth.session_expired');
      const browser = new TestBrowser(t);
      expectProblem(
        await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password }),
        401,
        'auth.invalid_credentials',
      );
      const login = await browser.post('/auth/login', {
        email: net.reception.email,
        password: credentials.temporaryPassword,
      });
      expect(login.body).toEqual({ status: 'password_change_required' });

      const user = await getUser(admin, net.reception.id);
      expect(user).toMatchObject({ mustChangePassword: true, lockedUntil: null });
      // Os bloqueios do login saem; as falhas SEGUIDAS do MFA continuam (o teto só sai com o reset do MFA).
      const counters = await inTenant(owner, net.tenantId, async (tx) => ({
        mfa: await tx.user.findUniqueOrThrow({ where: { id: net.reception.id }, select: { mfaFailedAttempts: true } }),
        login: await tx.$queryRaw<{ n: bigint }[]>`
          SELECT count(*) AS n FROM login_attempts WHERE user_id = ${net.reception.id}::uuid AND locked_until IS NOT NULL`,
      }));
      expect(counters.mfa.mfaFailedAttempts).toBe(10);
      expect(Number(counters.login[0]!.n)).toBe(0);
      const [event] = await audit('user.password_reset_by_admin');
      expect(event!.changes).toEqual({ expiresAt: credentials.expiresAt, sessionsRevoked: 1, devicesRevoked: 0 });
      expect(await allAuditText()).not.toContain(credentials.temporaryPassword);
    });

    it('reset de MFA: apaga o autenticador, encerra as sessões e o cadastro volta no próximo login', async () => {
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      expect((await getUser(admin, net.manager.id)).mfaEnrolled).toBe(true);
      const res = await admin.post(`/users/${net.manager.id}/reset-mfa`);
      expect(UserSchema.parse(res.body)).toMatchObject({ mfaEnrolled: false, mfaRequired: true });
      expectProblem(await manager.get('/me'), 401, 'auth.session_expired');
      const login = await new TestBrowser(t).post('/auth/login', {
        email: net.manager.email,
        password: net.manager.password,
      });
      expect(login.body).toEqual({ status: 'mfa_enrollment_required' });
      const [event] = await audit('user.mfa_reset');
      expect(event!.changes).toMatchObject({ hadMfa: true, sessionsRevoked: 1 });
      expect(
        await inTenant(owner, net.tenantId, (tx) => tx.mfaRecoveryCode.count({ where: { userId: net.manager.id } })),
      ).toBe(0);
    });

    it('desativa (revoga o acesso) e reativa, de forma idempotente', async () => {
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      let res = await admin.post(`/users/${net.reception.id}/deactivate`);
      expect(UserSchema.parse(res.body).status).toBe('disabled');
      expectStatus(await admin.post(`/users/${net.reception.id}/deactivate`), 200);
      expectProblem(await reception.get('/me'), 401, 'auth.session_expired');
      expectProblem(
        await new TestBrowser(t).post('/auth/login', { email: net.reception.email, password: net.reception.password }),
        403,
        'auth.account_disabled',
      );
      res = await admin.post(`/users/${net.reception.id}/reactivate`);
      expect(UserSchema.parse(res.body).status).toBe('active');
      expectStatus(await (await signInWith(t, net.reception.email, net.reception.password)).get('/me'), 200);
      expect((await audit('user.deactivated')).map((e) => e.changes)).toEqual([
        { sessionsRevoked: 1, devicesRevoked: 0 },
      ]);
      expect(await audit('user.reactivated')).toHaveLength(1);
      expect((await userRow(net.reception.id)).status).toBe('active');
    });

    it('vínculos: GET e PUT mantêm os que continuam e auditam o que entrou e saiu', async () => {
      let res = await admin.get(`/users/${net.reception.id}/memberships`);
      const [original] = MembershipListSchema.parse(res.body).items;
      expect(original).toMatchObject({ roleId: roles.reception, unitId: MCZ, unitName: 'Demo Maceió - Ponta Verde' });

      res = await admin.put(`/users/${net.reception.id}/memberships`, {
        memberships: [
          { roleId: roles.cashier, unitId: REC },
          { roleId: roles.reception, unitId: MCZ },
          { roleId: roles.finance, unitId: null },
        ],
      });
      const items = MembershipListSchema.parse(res.body).items;
      expect(items.map((m) => [m.roleName, m.unitName])).toEqual([
        ['Financeiro', null],
        ['Recepção', 'Demo Maceió - Ponta Verde'],
        ['Caixa', 'Demo Recife - Boa Viagem'],
      ]);
      expect(items.find((m) => m.roleId === roles.reception)!.id).toBe(original!.id);
      expect((await getUser(admin, net.reception.id)).mfaRequired).toBe(true);

      res = await admin.put(`/users/${net.reception.id}/memberships`, {
        memberships: [{ roleId: roles.cashier, unitId: REC }],
      });
      expect(MembershipListSchema.parse(res.body).items.map((m) => m.roleName)).toEqual(['Caixa']);
      // Igual ao atual: nada muda nem é auditado.
      expectStatus(
        await admin.put(`/users/${net.reception.id}/memberships`, {
          memberships: [{ roleId: roles.cashier, unitId: REC }],
        }),
        200,
      );

      const events = await audit('user.memberships_replaced');
      expect(events.map((e) => e.entityType)).toEqual(['membership', 'membership']);
      expect(events[0]!.changes).toEqual({
        added: [
          { roleId: roles.cashier, roleName: 'Caixa', unitId: REC, unitName: 'Demo Recife - Boa Viagem' },
          { roleId: roles.finance, roleName: 'Financeiro', unitId: null, unitName: null },
        ],
        removed: [],
      });
      expect((events[1]!.changes as { removed: unknown[] }).removed).toHaveLength(2);

      // Gerente: troca vínculos dentro das suas unidades.
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      res = await manager.put(`/users/${net.reception.id}/memberships`, {
        memberships: [{ roleId: roles.vaccinator, unitId: MCZ }],
      });
      expect(MembershipListSchema.parse(res.body).items.map((m) => m.roleName)).toEqual(['Aplicador (enfermagem)']);
    });

    it('vínculos: mantém o de unidade desativada ao editar os demais; vínculo novo nela continua recusado', async () => {
      const { created } = await createUser(t, admin, {
        memberships: [
          { roleId: roles.cashier, unitId: MCZ },
          { roleId: roles.cashier, unitId: SSA },
        ],
      });
      const id = created.user.id;
      expectStatus(await admin.post(`/units/${SSA}/deactivate`), 200);
      const current = MembershipListSchema.parse((await admin.get(`/users/${id}/memberships`)).body).items;
      expect(current.map((m) => m.unitId).sort()).toEqual([MCZ, SSA].sort());
      const asInput = current.map((m) => ({ roleId: m.roleId, unitId: m.unitId }));

      // GET → PUT sem mudança: nada a gravar.
      expectStatus(await admin.put(`/users/${id}/memberships`, { memberships: asInput }), 200);
      // Mantém os dois e acrescenta Recepção@REC.
      let res = await admin.put(`/users/${id}/memberships`, {
        memberships: [...asInput, { roleId: roles.reception, unitId: REC }],
      });
      expectStatus(res, 200);
      const items = MembershipListSchema.parse(res.body).items;
      expect(items).toHaveLength(3);
      expect(items.find((m) => m.unitId === SSA)).toEqual(current.find((m) => m.unitId === SSA));
      // Vínculo NOVO em unidade desativada: recusado.
      res = await admin.put(`/users/${id}/memberships`, {
        memberships: [...asInput, { roleId: roles.reception, unitId: SSA }],
      });
      expect(expectProblem(res, 403, 'access.unit_not_allowed').errors).toEqual([
        { path: 'memberships.2.unitId', message: 'A unidade está desativada' },
      ]);
      // Reativada a unidade, o vínculo continua lá.
      expectStatus(await admin.post(`/units/${SSA}/reactivate`), 200);
      const after = MembershipListSchema.parse((await admin.get(`/users/${id}/memberships`)).body).items;
      expect(after.map((m) => m.id).sort()).toEqual(items.map((m) => m.id).sort());
      const events = await audit('user.memberships_replaced');
      expect(events.map((e) => e.changes)).toEqual([
        {
          added: [{ roleId: roles.reception, roleName: 'Recepção', unitId: REC, unitName: 'Demo Recife - Boa Viagem' }],
          removed: [],
        },
      ]);
    });

    it('último administrador: dois administradores não desativam um ao outro ao mesmo tempo (2.4.3)', async () => {
      const second = await createUser(
        t,
        admin,
        { name: 'Segunda Administradora', memberships: [{ roleId: roles.network_admin, unitId: null }] },
        { login: true },
      );
      const admin2 = second.browser!;
      const admin2Id = second.created.user.id;
      // Sobreposição garantida: as duas requisições ficam paradas na trava do tenant antes de
      // qualquer uma conferir o conjunto de administradores (sem a trava, as duas passariam).
      const {
        result: [a, b],
        waited,
      } = await withNetworkAdminLockHeld(
        owner,
        net.tenantId,
        () =>
          Promise.all([admin.post(`/users/${admin2Id}/deactivate`), admin2.post(`/users/${net.admin.id}/deactivate`)]),
        { waiters: 2 },
      );
      expect(waited).toBe(2);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expectProblem(a.status === 200 ? b : a, 409, 'access.last_admin');
      const active = await inTenant(owner, net.tenantId, (tx) =>
        tx.user.count({ where: { id: { in: [net.admin.id, admin2Id] }, status: 'active' } }),
      );
      expect(active).toBe(1);
    });
  });

  describe('lista', () => {
    it('filtros (situação, unidade, papel), busca com curingas escapados e paginação por cursor', async () => {
      for (const name of ['Ana Paginação', 'Bruno Paginação', 'Carla Paginação']) {
        await createUser(t, admin, { name, memberships: [{ roleId: roles.cashier, unitId: REC }] });
      }
      const all = UserPageSchema.parse((await admin.get('/users?limit=100')).body).items;
      expect(all.map((u) => u.name)).toEqual([
        'Ana Paginação',
        'Bruno Paginação',
        'Carla Paginação',
        'Gil Gerente Fictício',
        'Luis Thiago Leão Amorim',
        'Rita Recepção Fictícia',
      ]);
      const names: string[] = [];
      let cursor: string | null = null;
      do {
        const page = UserPageSchema.parse((await admin.get(`/users?limit=2${cursor ? `&cursor=${cursor}` : ''}`)).body);
        names.push(...page.items.map((u) => u.name));
        cursor = page.nextCursor;
      } while (cursor);
      expect(names).toEqual(all.map((u) => u.name));

      const names$ = async (query: string) =>
        UserPageSchema.parse((await admin.get(`/users?${query}`)).body).items.map((u) => u.name);
      expect(await names$('q=paginação')).toHaveLength(3);
      expect(await names$('q=RECEPCAO%40')).toEqual(['Rita Recepção Fictícia']);
      expect(await names$('q=%25')).toEqual([]);
      expect(await names$('q=_')).toEqual([]);
      expect(await names$(`roleId=${roles.unit_manager}`)).toEqual(['Gil Gerente Fictício']);
      // Filtro por unidade inclui quem tem vínculo de rede.
      expect(await names$(`unitId=${MCZ}`)).toEqual([
        'Gil Gerente Fictício',
        'Luis Thiago Leão Amorim',
        'Rita Recepção Fictícia',
      ]);
      expectStatus(await admin.post(`/users/${net.reception.id}/deactivate`), 200);
      expect(await names$('status=disabled')).toEqual(['Rita Recepção Fictícia']);
      expectProblem(await admin.get('/users?status=inactive'), 400, 'validation_failed');
    });

    const rest = async (browser: TestBrowser, cursor: string | null, limit = 2): Promise<string[]> => {
      const names: string[] = [];
      while (cursor) {
        const res = await browser.get(`/users?limit=${limit}&cursor=${cursor}`);
        expectStatus(res, 200);
        const page = UserPageSchema.parse(res.body);
        names.push(...page.items.map((u) => u.name));
        cursor = page.nextCursor;
      }
      return names;
    };

    it('cursor: renomear o último item da página não pula nem repete os demais', async () => {
      // Para um nome posterior: os seguintes continuam aparecendo (o renomeado reaparece no fim).
      let first = UserPageSchema.parse((await admin.get('/users?limit=1')).body);
      expect(first.items.map((u) => u.name)).toEqual(['Gil Gerente Fictício']);
      expectStatus(await admin.patch(`/users/${net.manager.id}`, { name: 'Zuleica Gerente Fictícia' }), 200);
      expect(await rest(admin, first.nextCursor)).toEqual([
        'Luis Thiago Leão Amorim',
        'Rita Recepção Fictícia',
        'Zuleica Gerente Fictícia',
      ]);
      // Para um nome anterior: nada da página já vista se repete.
      first = UserPageSchema.parse((await admin.get('/users?limit=2')).body);
      expect(first.items.map((u) => u.name)).toEqual(['Luis Thiago Leão Amorim', 'Rita Recepção Fictícia']);
      expectStatus(await admin.patch(`/users/${net.reception.id}`, { name: 'Aaron Recepção Fictício' }), 200);
      expect(await rest(admin, first.nextCursor)).toEqual(['Zuleica Gerente Fictícia']);
    });

    it('cursor do gerente continua valendo se o usuário da posição sai do alcance dele', async () => {
      for (const [name, unit] of [
        ['Ana Paginação', MCZ],
        ['Bruno Paginação', REC],
      ] as const) {
        await createUser(t, admin, { name, memberships: [{ roleId: roles.cashier, unitId: unit }] });
      }
      const bruno = UserPageSchema.parse((await admin.get('/users?q=Bruno')).body).items[0]!;
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      const first = UserPageSchema.parse((await manager.get('/users?limit=2')).body);
      expect(first.items.map((u) => u.name)).toEqual(['Ana Paginação', 'Bruno Paginação']);
      // O administrador leva o Bruno para a SSA (fora do alcance do gerente).
      expectStatus(
        await admin.put(`/users/${bruno.id}/memberships`, { memberships: [{ roleId: roles.cashier, unitId: SSA }] }),
        200,
      );
      expect(await rest(manager, first.nextCursor)).toEqual(['Gil Gerente Fictício', 'Rita Recepção Fictícia']);
      // O cursor é opaco, preso a quem o recebeu e à lista: não vale para outra pessoa nem lista.
      const cursor = first.nextCursor!;
      expect(cursor).not.toMatch(/Bruno|Paginação/);
      expect(Buffer.from(cursor, 'base64url').toString('latin1')).not.toContain('Bruno');
      expectProblem(await admin.get(`/users?cursor=${cursor}`), 400, 'validation_failed');
      const adminCursor = UserPageSchema.parse((await admin.get('/users?limit=1')).body).nextCursor!;
      expectStatus(await admin.get(`/users?cursor=${adminCursor}`), 200);
      expectProblem(await admin.get(`/units?cursor=${adminCursor}`), 400, 'validation_failed');
      const tampered = `${cursor.slice(0, -2)}${cursor.endsWith('AA') ? 'BB' : 'AA'}`;
      expectProblem(await manager.get(`/users?cursor=${tampered}`), 400, 'validation_failed');
    });

    it('sem admin.users.manage → 403; id inválido → 400; inexistente → 404', async () => {
      const reception = await signInWith(t, net.reception.email, net.reception.password);
      expectProblem(await reception.get('/users'), 403, 'access.forbidden');
      expectProblem(await reception.post(`/users/${net.manager.id}/deactivate`), 403, 'access.forbidden');
      expectProblem(await admin.get('/users/123'), 400, 'validation_failed');
      expectProblem(await admin.get('/users/019a0000-0000-7000-8000-000000000999'), 404, 'resource.not_found');
      // Gerente com a unidade ativa em outra unidade sem gestão: a permissão vale na unidade da requisição.
      const manager = await signInWith(t, net.manager.email, net.manager.password);
      expectStatus(await manager.get('/users', { headers: { 'x-unit-id': REC } }), 200);
    });
  });
});
