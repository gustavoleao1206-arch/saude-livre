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
  setCookies,
  signIn,
  TestBrowser,
  type TestApp,
  totpCode,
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
    // (0.35.0) Cada unidade traz as permissões efetivas dela: as da ativa são as de `permissions`, e as de
    // Recife são as que valem depois da troca.
    expect(context.units.find((u) => u.id === context.activeUnitId)!.permissions).toEqual(context.permissions);
    expect(recife.permissions?.length).toBeGreaterThan(0);

    const before = browser.cookies.get(SESSION)!;
    let res = await browser.put('/me/active-unit', { unitId: recife.id });
    expectStatus(res, 200);
    context = SessionContextSchema.parse(res.body);
    expect(context.activeUnitId).toBe(recife.id);
    expect(context.permissions).toEqual(recife.permissions);
    expect(browser.cookies.get(SESSION)).not.toBe(before);
    const stale = browser.clone();
    stale.cookies.set(SESSION, before);
    // Recusado na hora (sem tolerância com o token antigo) e sem Set-Cookie: um pedido que estava no ar durante a
    // troca recebe esta resposta depois do cookie novo, e apagá-lo derrubaria a sessão que acabou de ser renovada.
    const late = await stale.get('/me');
    expectProblem(late, 401, 'auth.unauthenticated');
    expect(setCookies(late)).toEqual([]);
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

    const before = admin.cookies.get(SESSION)!;
    const res = await admin.put('/me/password', {
      currentPassword: PASSWORDS.adminNew,
      newPassword: PASSWORDS.adminNewer,
    });
    expectStatus(res, 204);
    expect(admin.cookies.get(SESSION)).not.toBe(before);
    expect(admin.cookies.has(DEVICE)).toBe(false);
    expectStatus(await admin.get('/me'), 200);
    // O token de antes da troca de senha: recusado, sem apagar o cookie novo (ver a troca de unidade).
    const stale = admin.clone();
    stale.cookies.set(SESSION, before);
    const late = await stale.get('/me');
    expectProblem(late, 401, 'auth.unauthenticated');
    expect(setCookies(late)).toEqual([]);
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

  it('dispositivos confiáveis e sessões de outro usuário do MESMO tenant não aparecem nem são revogados (filtro por usuário)', async () => {
    // O RLS só separa tenants: dentro da rede, a barreira é o filtro pelo usuário da sessão.
    const admin = new TestBrowser(t);
    await signIn(admin, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    const manager = new TestBrowser(t);
    await signIn(manager, t.clock, { email: net.manager.email, password: net.manager.password });
    const managerDevice = TrustedDeviceListSchema.parse((await manager.get('/me/trusted-devices')).body).items.find(
      (d) => d.current,
    )!;
    expect(managerDevice).toBeDefined();
    const rows = await inTenant(owner, net.tenantId, async (tx) => ({
      adminDevices: await tx.trustedDevice.findMany({ where: { userId: net.admin.id, revokedAt: null } }),
      managerSessions: await tx.session.findMany({ where: { userId: net.manager.id, revokedAt: null } }),
    }));
    expect(rows.adminDevices.length).toBeGreaterThan(0);
    expect(rows.managerSessions.length).toBeGreaterThan(0);

    // A lista traz exatamente os dispositivos do próprio usuário (nenhum do gerente).
    const listed = TrustedDeviceListSchema.parse((await admin.get('/me/trusted-devices')).body).items.map((d) => d.id);
    expect([...listed].sort()).toEqual(rows.adminDevices.map((d) => d.id).sort());
    const sessions = SessionListSchema.parse((await admin.get('/me/sessions')).body).items.map((s) => s.id);
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.filter((id) => rows.managerSessions.some((s) => s.id === id))).toEqual([]);

    // Revogar o dispositivo do gerente responde como id inexistente e não grava nada.
    expectProblem(await admin.delete(`/me/trusted-devices/${managerDevice.id}`), 404, 'resource.not_found');
    const after = await inTenant(owner, net.tenantId, (tx) =>
      tx.trustedDevice.findUniqueOrThrow({ where: { id: managerDevice.id }, select: { revokedAt: true } }),
    );
    expect(after.revokedAt).toBeNull();
    // O dispositivo do gerente continua dispensando o MFA dele.
    await manager.post('/auth/logout');
    expect(
      (await manager.post('/auth/login', { email: net.manager.email, password: net.manager.password })).body,
    ).toEqual({ status: 'authenticated' });
  });

  it.each([
    ['user_disabled', 0, 0],
    ['email_changed', 0, 0],
    ['password_reset_by_admin', 0, 0],
    ['mfa_reset', 0, 0],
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

  it('reset de MFA pelo administrador encerra as sessões: a sessão antiga não cadastra outro autenticador', async () => {
    const holder = new TestBrowser(t);
    await signIn(holder, t.clock, { email: net.manager.email, password: net.manager.password });
    // Cookie de sessão completa copiado para outro navegador (sessão roubada).
    const thief = holder.clone([SESSION]);
    expectProblem(await thief.post('/auth/mfa/enroll'), 409, 'auth.mfa_already_enrolled');

    // O que a C-03 fará em POST /users/:id/reset-mfa: revoga o acesso e apaga o MFA.
    const result = await t.app.get(TenantDb).runAs({ tenantId: net.tenantId }, async (tx) => {
      const revoked = await t.app.get(AccessRevocationService).revoke(tx, net.manager.id, 'mfa_reset');
      await tx.mfaTotp.deleteMany({ where: { userId: net.manager.id } });
      await tx.mfaRecoveryCode.deleteMany({ where: { userId: net.manager.id } });
      return revoked;
    });
    expect(result.sessionsRevoked).toBe(1);

    expectProblem(await thief.post('/auth/mfa/enroll'), 401, 'auth.session_expired');
    expectProblem(await thief.post('/auth/mfa/enroll/confirm', { code: '123456' }), 401, 'auth.unauthenticated');
    expectProblem(await holder.get('/me'), 401, 'auth.session_expired');
    const revoked = await inTenant(owner, net.tenantId, (tx) =>
      tx.session.findMany({ where: { userId: net.manager.id }, select: { revokeReason: true } }),
    );
    expect(revoked.map((s) => s.revokeReason)).toEqual(['mfa_reset']);

    // O titular entra de novo e é ele quem cadastra o novo autenticador.
    const again = new TestBrowser(t);
    const login = await again.post('/auth/login', { email: net.manager.email, password: net.manager.password });
    expect(login.body).toEqual({ status: 'mfa_enrollment_required' });
  });

  describe('exigência de MFA reavaliada na sessão completa', () => {
    /** Vínculo de rede de administrador concedido por fora (o que a C-03 fará em PUT /users/:id/memberships). */
    const grantNetworkAdmin = (userId: string) =>
      inTenant(owner, net.tenantId, async (tx) => {
        const role = await tx.role.findFirstOrThrow({ where: { systemKey: 'network_admin' }, select: { id: true } });
        await tx.membership.create({ data: { tenantId: net.tenantId, userId, roleId: role.id, unitId: null } });
      });
    const sessionRow = (browser: TestBrowser) =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.session.findMany({
          where: { userId: net.reception.id, revokedAt: null },
          select: {
            id: true,
            authStep: true,
            mfaVerifiedAt: true,
            tokenHash: true,
            expiresAt: true,
            idleExpiresAt: true,
          },
        }),
      ).then((rows) => {
        expect(browser.cookies.has(SESSION)).toBe(true);
        return rows;
      });

    it('papel sensível concedido durante a sessão sem MFA: volta ao cadastro do MFA com o MESMO token; o token muda ao cumprir o passo', async () => {
      const browser = await loginReception();
      expectStatus(await browser.get('/me'), 200);
      const token = browser.cookies.get(SESSION)!;
      const [full] = await sessionRow(browser);

      await grantNetworkAdmin(net.reception.id);
      const demoted = await browser.get('/me');
      expectProblem(demoted, 403, 'auth.mfa_enrollment_required');
      // Sem Set-Cookie de sessão na recusa: o GET /me costuma vir do servidor do web (Server
      // Component), que não repassa cookies ao navegador — o token do navegador tem de continuar valendo.
      expect(setCookies(demoted).filter((raw) => raw.startsWith(`${SESSION}=`))).toEqual([]);
      expect(browser.cookies.get(SESSION)).toBe(token);
      const [row] = await sessionRow(browser);
      expect(row).toMatchObject({ id: full!.id, authStep: 'mfa_enrollment_required', tokenHash: full!.tokenHash });
      // Prazos da pré-autenticação (15 min), contados do rebaixamento.
      expect(row!.expiresAt.getTime()).toBe(t.clock.now().getTime() + 15 * MINUTE);
      expect(row!.idleExpiresAt.getTime()).toBe(row!.expiresAt.getTime());

      // Só com o cookie que o navegador já tinha (nada absorvido da resposta): continua no passo.
      const viaWeb = new TestBrowser(t);
      viaWeb.cookies.set(SESSION, token);
      expectProblem(await viaWeb.get('/me'), 403, 'auth.mfa_enrollment_required');
      expectProblem(await viaWeb.get('/me/sessions'), 403, 'auth.mfa_enrollment_required');

      // O cadastro acontece no passo pendente, com o mesmo cookie, e devolve a sessão completa com
      // token NOVO (o privilégio subiu): o token anterior deixa de valer. A sessão rebaixada prova a
      // senha (S2): sem ela, uma sessão antiga (ou roubada) herdaria o papel novo.
      expectProblem(await viaWeb.post('/auth/mfa/enroll'), 403, 'auth.password_confirmation_required');
      const enroll = await viaWeb.post('/auth/mfa/enroll', { currentPassword: net.reception.password });
      expectStatus(enroll, 200);
      t.clock.advance(31_000);
      const confirm = await viaWeb.post('/auth/mfa/enroll/confirm', {
        code: totpCode((enroll.body as { secret: string }).secret, t.clock),
        rememberDevice: false,
      });
      expect((confirm.body as { status: string }).status).toBe('authenticated');
      expect(viaWeb.cookies.get(SESSION)).not.toBe(token);
      expectProblem(await browser.get('/me'), 401, 'auth.unauthenticated');
      const context = SessionContextSchema.parse((await viaWeb.get('/me')).body);
      expect(context.user).toMatchObject({ mfaRequired: true, mfaEnrolled: true });
      expect(context.permissions).toContain('admin.users.manage');
      const [after] = await sessionRow(viaWeb);
      expect(after).toMatchObject({ id: full!.id, authStep: null });
      expect(after!.mfaVerifiedAt).not.toBeNull();
      expect(after!.tokenHash).not.toBe(full!.tokenHash);
    });

    it('sessão rebaixada e sem o passo cumprido expira no prazo da pré-autenticação', async () => {
      const browser = await loginReception();
      await grantNetworkAdmin(net.reception.id);
      expectProblem(await browser.get('/me'), 403, 'auth.mfa_enrollment_required');
      t.clock.advance(14 * MINUTE);
      expectProblem(await browser.get('/me'), 403, 'auth.mfa_enrollment_required');
      t.clock.advance(MINUTE + 1000);
      expectProblem(await browser.get('/me'), 401, 'auth.session_expired');
    });

    it('MFA opcional ativado numa sessão: ela continua; as OUTRAS sessões são encerradas (S2)', async () => {
      const a = await loginReception();
      const b = await loginReception(new TestBrowser(t));
      const enroll = await a.post('/auth/mfa/enroll', { currentPassword: net.reception.password });
      expectStatus(enroll, 200);
      const secret = (enroll.body as { secret: string }).secret;
      t.clock.advance(31_000);
      const confirm = await a.post('/auth/mfa/enroll/confirm', {
        code: totpCode(secret, t.clock),
        rememberDevice: false,
      });
      expect((confirm.body as { status: string }).status).toBe('authenticated');
      expectProblem(await b.get('/me'), 401, 'auth.session_expired');

      // Papel sensível depois: a sessão que cumpriu o MFA no cadastro continua completa.
      await grantNetworkAdmin(net.reception.id);
      expectStatus(await a.get('/me'), 200);
      expect(SessionContextSchema.parse((await a.get('/me')).body).permissions).toContain('admin.users.manage');
      // Um login novo pede o código.
      const c = new TestBrowser(t);
      const login = await c.post('/auth/login', { email: net.reception.email, password: net.reception.password });
      expect(login.body).toEqual({ status: 'mfa_required' });
      t.clock.advance(31_000);
      const verify = await c.post('/auth/mfa/verify', { code: totpCode(secret, t.clock), rememberDevice: false });
      expect(verify.body).toEqual({ status: 'authenticated' });
    });

    it('login pelo dispositivo confiável registra o MFA cumprido na sessão', async () => {
      const first = new TestBrowser(t);
      await signIn(first, t.clock, {
        email: net.admin.email,
        password: net.admin.temporaryPassword,
        newPassword: PASSWORDS.adminNew,
      });
      await first.post('/auth/logout');
      const login = await first.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
      expect(login.body).toEqual({ status: 'authenticated' });
      const sessions = await inTenant(owner, net.tenantId, (tx) =>
        tx.session.findMany({ where: { userId: net.admin.id, revokedAt: null }, select: { mfaVerifiedAt: true } }),
      );
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.mfaVerifiedAt).not.toBeNull();
      expectStatus(await first.get('/me'), 200);
    });
  });
});
