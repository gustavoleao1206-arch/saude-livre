import { SessionContextSchema, SessionListSchema, TrustedDeviceListSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccessRevocationService } from '../../src/core/auth/access-revocation.service.js';
import { TenantDb } from '../../src/core/tenancy/tenant-db.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  HOUR,
  MINUTE,
  signIn,
  TestBrowser,
  type TestApp,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';

const SESSION = 'sl_session';
const DEVICE = 'sl_mfa_trust';

describe('sessões e Meu perfil (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
  });
  afterEach(async () => {
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const loginReception = async (browser = new TestBrowser(t)) => {
    const res = await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expect(res.body).toEqual({ status: 'authenticated' });
    return browser;
  };

  it('expira por inatividade (30 min, renovada pelo uso) e limpa o cookie', async () => {
    const browser = await loginReception();
    for (let i = 0; i < 3; i += 1) {
      t.clock.advance(29 * MINUTE);
      const res = await browser.get('/me');
      expectStatus(res, 200);
      const { session } = SessionContextSchema.parse(res.body);
      expect(new Date(session.idleExpiresAt).getTime()).toBe(t.clock.now().getTime() + 30 * MINUTE);
    }
    t.clock.advance(30 * MINUTE + 1000);
    expectProblem(await browser.get('/me'), 401, 'auth.session_expired');
    expect(browser.cookies.has(SESSION)).toBe(false);
  });

  it('expira pela duração máxima do tenant mesmo em uso (e a inatividade nunca passa dela)', async () => {
    await inTenant(owner, net.tenantId, (tx) =>
      tx.tenant.update({ where: { id: net.tenantId }, data: { sessionMaxHours: 1 } }),
    );
    const start = t.clock.now().getTime();
    const browser = await loginReception();
    t.clock.advance(25 * MINUTE);
    let context = SessionContextSchema.parse((await browser.get('/me')).body);
    expect(new Date(context.session.expiresAt).getTime()).toBe(start + HOUR);
    t.clock.advance(25 * MINUTE);
    context = SessionContextSchema.parse((await browser.get('/me')).body);
    expect(new Date(context.session.idleExpiresAt).getTime()).toBe(start + HOUR); // limitada ao máximo
    t.clock.advance(11 * MINUTE);
    expectProblem(await browser.get('/me'), 401, 'auth.session_expired');
  });

  it('last_seen_at é gravado no máximo uma vez por minuto', async () => {
    const browser = await loginReception();
    const lastSeen = async () =>
      (
        await inTenant(owner, net.tenantId, (tx) =>
          tx.session.findFirstOrThrow({ where: { userId: net.reception.id }, select: { lastSeenAt: true } }),
        )
      ).lastSeenAt.getTime();
    const first = await lastSeen();
    t.clock.advance(30_000);
    await browser.get('/me');
    expect(await lastSeen()).toBe(first);
    t.clock.advance(31_000);
    await browser.get('/me');
    expect(await lastSeen()).toBe(t.clock.now().getTime());
  });

  it('usuário desativado durante a sessão perde o acesso na requisição seguinte', async () => {
    const browser = await loginReception();
    await inTenant(owner, net.tenantId, (tx) =>
      tx.user.update({ where: { id: net.reception.id }, data: { status: 'disabled' } }),
    );
    expectProblem(await browser.get('/me'), 401, 'auth.session_expired');
    const session = await inTenant(owner, net.tenantId, (tx) =>
      tx.session.findFirstOrThrow({ where: { userId: net.reception.id } }),
    );
    expect(session.revokeReason).toBe('user_disabled');
  });

  it('troca de unidade ativa: valida vínculos, renova o token e audita', async () => {
    const browser = new TestBrowser(t);
    await signIn(browser, t.clock, { email: net.manager.email, password: net.manager.password });
    let context = SessionContextSchema.parse((await browser.get('/me')).body);
    expect(context.units.map((u) => u.code).sort()).toEqual(['MCZ-01', 'REC-01']);
    const recife = context.units.find((u) => u.code === 'REC-01')!;
    const salvador = net.units.find((u) => u.code === 'SSA-01')!;

    const before = browser.cookies.get(SESSION)!;
    let res = await browser.put('/me/active-unit', { unitId: recife.id });
    expectStatus(res, 200);
    context = SessionContextSchema.parse(res.body);
    expect(context.activeUnitId).toBe(recife.id);
    expect(browser.cookies.get(SESSION)).not.toBe(before);
    const stale = browser.clone();
    stale.cookies.set(SESSION, before);
    expectProblem(await stale.get('/me'), 401, 'auth.unauthenticated');
    expect(SessionContextSchema.parse((await browser.get('/me')).body).activeUnitId).toBe(recife.id);

    res = await browser.put('/me/active-unit', { unitId: salvador.id });
    const problem = expectProblem(res, 403, 'access.unit_not_allowed');
    expect(problem.errors?.[0]?.path).toBe('unitId');
    expectProblem(await browser.put('/me/active-unit', { unitId: 'x' }), 400, 'validation_failed');

    // Cabeçalho X-Unit-Id também é validado contra os vínculos.
    expectProblem(await browser.get('/me', { headers: { 'x-unit-id': salvador.id } }), 403, 'access.unit_not_allowed');
    expectProblem(await browser.get('/me', { headers: { 'x-unit-id': 'nao-e-uuid' } }), 403, 'access.unit_not_allowed');
    expectStatus(await browser.get('/me', { headers: { 'x-unit-id': recife.id } }), 200);

    const events = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: { in: ['me.active_unit_changed', 'auth.access_denied'] } },
        orderBy: { id: 'asc' },
      }),
    );
    expect(events.map((e) => e.action)).toEqual([
      'me.active_unit_changed',
      'auth.access_denied',
      'auth.access_denied',
      'auth.access_denied',
    ]);
    expect(events[0]).toMatchObject({ unitId: recife.id, unitName: recife.name, outcome: 'success' });
    expect(events[1]).toMatchObject({ outcome: 'denied', actorUserId: net.manager.id });
  });

  it('troca de senha: confere a atual, aplica a política, encerra as outras sessões e revoga os dispositivos', async () => {
    const admin = new TestBrowser(t);
    const { secret } = await signIn(admin, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    const second = new TestBrowser(t);
    await signIn(second, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret });
    expect(admin.cookies.has(DEVICE) && second.cookies.has(DEVICE)).toBe(true);

    let problem = expectProblem(
      await admin.put('/me/password', { currentPassword: 'Nao e a senha atual 1', newPassword: PASSWORDS.adminNewer }),
      422,
      'auth.current_password_invalid',
    );
    expect(problem.errors?.[0]?.path).toBe('currentPassword');
    problem = expectProblem(
      await admin.put('/me/password', { currentPassword: PASSWORDS.adminNew, newPassword: 'Brasil@2026!!' }),
      422,
      'auth.password_too_common',
    );
    expectProblem(
      await admin.put('/me/password', { currentPassword: PASSWORDS.adminNew, newPassword: PASSWORDS.adminNew }),
      400,
      'validation_failed',
    );

    const before = admin.cookies.get(SESSION);
    const res = await admin.put('/me/password', {
      currentPassword: PASSWORDS.adminNew,
      newPassword: PASSWORDS.adminNewer,
    });
    expectStatus(res, 204);
    expect(admin.cookies.get(SESSION)).not.toBe(before);
    expect(admin.cookies.has(DEVICE)).toBe(false);
    expectStatus(await admin.get('/me'), 200);
    expectProblem(await second.get('/me'), 401, 'auth.session_expired');
    const devices = await inTenant(owner, net.tenantId, (tx) =>
      tx.trustedDevice.count({ where: { userId: net.admin.id, revokedAt: null } }),
    );
    expect(devices).toBe(0);

    // O dispositivo do outro navegador não dispensa mais o MFA.
    second.cookies.delete(SESSION);
    const login = await second.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNewer });
    expect(login.body).toEqual({ status: 'mfa_required' });
    expectProblem(
      await second.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew }),
      401,
      'auth.invalid_credentials',
    );
  });

  it('lista e encerra sessões do próprio usuário', async () => {
    const first = await loginReception();
    const second = await loginReception();
    let res = await first.get('/me/sessions');
    let list = SessionListSchema.parse(res.body);
    expect(list.items).toHaveLength(2);
    expect(list.items.filter((s) => s.current)).toHaveLength(1);
    expect(list.items.every((s) => /^10\.\d+\.x\.x$/.test(s.ipHint ?? ''))).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/tokenHash|token_hash|"ip"/);

    const otherId = list.items.find((s) => !s.current)!.id;
    expectProblem(await first.delete('/me/sessions/nao-e-uuid'), 400, 'validation_failed');
    expectProblem(await first.delete(`/me/sessions/${net.units[0]!.id}`), 404, 'resource.not_found');
    expectStatus(await first.delete(`/me/sessions/${otherId}`), 204);
    expectProblem(await second.get('/me'), 401, 'auth.session_expired');

    // Sessão de outro usuário não aparece nem pode ser encerrada.
    const manager = new TestBrowser(t);
    await signIn(manager, t.clock, { email: net.manager.email, password: net.manager.password });
    const managerSession = SessionListSchema.parse((await manager.get('/me/sessions')).body).items[0]!;
    expectProblem(await first.delete(`/me/sessions/${managerSession.id}`), 404, 'resource.not_found');
    expectStatus(await manager.get('/me'), 200);

    // Encerrar as outras: só a atual continua.
    const third = await loginReception();
    expectStatus(await first.delete('/me/sessions'), 204);
    expectProblem(await third.get('/me'), 401, 'auth.session_expired');
    list = SessionListSchema.parse((await first.get('/me/sessions')).body);
    expect(list.items.map((s) => s.current)).toEqual([true]);

    // Encerrar a atual equivale ao logout.
    const currentId = list.items[0]!.id;
    res = await first.delete(`/me/sessions/${currentId}`);
    expectStatus(res, 204);
    expect(first.cookies.has(SESSION)).toBe(false);
  });

  it('lista e revoga dispositivos confiáveis (um, todos e os outros)', async () => {
    const a = new TestBrowser(t);
    const { secret } = await signIn(a, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    const b = new TestBrowser(t);
    await signIn(b, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret });
    const c = new TestBrowser(t);
    await signIn(c, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret });

    let list = TrustedDeviceListSchema.parse((await a.get('/me/trusted-devices')).body);
    expect(list.items).toHaveLength(3);
    const mine = list.items.find((d) => d.current)!;
    expect(new Date(mine.expiresAt).getTime()).toBe(new Date(mine.lastUsedAt).getTime() + 4 * HOUR);
    expect(JSON.stringify(list)).not.toMatch(/tokenHash|token_hash/);

    // Remover um dispositivo de outro navegador.
    const bDevice = TrustedDeviceListSchema.parse((await b.get('/me/trusted-devices')).body).items.find(
      (d) => d.current,
    )!;
    expectStatus(await a.delete(`/me/trusted-devices/${bDevice.id}`), 204);
    expectProblem(await a.delete(`/me/trusted-devices/${bDevice.id}`), 404, 'resource.not_found');
    await b.post('/auth/logout');
    expect((await b.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew })).body).toEqual({
      status: 'mfa_required',
    });

    // Encerrar as outras sessões também revoga os OUTROS dispositivos (o atual continua).
    expectStatus(await a.delete('/me/sessions'), 204);
    list = TrustedDeviceListSchema.parse((await a.get('/me/trusted-devices')).body);
    expect(list.items.map((d) => d.id)).toEqual([mine.id]);
    expectProblem(await c.get('/me'), 401, 'auth.session_expired');

    // Remover todos: inclusive o atual, com o cookie apagado.
    expectStatus(await a.delete('/me/trusted-devices'), 204);
    expect(a.cookies.has(DEVICE)).toBe(false);
    expect(TrustedDeviceListSchema.parse((await a.get('/me/trusted-devices')).body).items).toEqual([]);
    await a.post('/auth/logout');
    expect((await a.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew })).body).toEqual({
      status: 'mfa_required',
    });

    const actions = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'auth.trusted_device_revoked' }, select: { changes: true } }),
    );
    expect(actions.map((e) => (e.changes as { scope: string }).scope).sort()).toEqual(['all', 'others', 'single']);
  });

  it.each([
    ['user_disabled', 0, 0],
    ['email_changed', 0, 0],
    ['password_reset_by_admin', 0, 0],
    ['mfa_reset', 2, 0],
  ] as const)(
    'revogação administrativa (%s): sessões abertas restantes = %i, dispositivos = %i',
    async (reason, sessionsLeft, devicesLeft) => {
      const a = new TestBrowser(t);
      const { secret } = await signIn(a, t.clock, {
        email: net.admin.email,
        password: net.admin.temporaryPassword,
        newPassword: PASSWORDS.adminNew,
      });
      const b = new TestBrowser(t);
      await signIn(b, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret });

      const result = await t.app
        .get(TenantDb)
        .runAs({ tenantId: net.tenantId }, (tx) => t.app.get(AccessRevocationService).revoke(tx, net.admin.id, reason));
      expect(result.devicesRevoked).toBe(2);
      const counts = await inTenant(owner, net.tenantId, async (tx) => ({
        sessions: await tx.session.count({ where: { userId: net.admin.id, revokedAt: null } }),
        devices: await tx.trustedDevice.count({ where: { userId: net.admin.id, revokedAt: null } }),
      }));
      expect(counts).toEqual({ sessions: sessionsLeft, devices: devicesLeft });
      if (sessionsLeft === 0) expectProblem(await a.get('/me'), 401, 'auth.session_expired');
      else expectStatus(await a.get('/me'), 200);
    },
  );
});
