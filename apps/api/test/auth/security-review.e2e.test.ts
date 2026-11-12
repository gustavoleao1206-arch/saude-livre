import { MfaEnrollResponseSchema, SessionListSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  MINUTE,
  signIn,
  TestBrowser,
  type TestApp,
  totpCode,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';

const WRONG = 'Senha errada mas comprida 1';
const NEW_PASSWORD = 'Cajueiro florido no quintal 31';
const DEVICE = 'sl_mfa_trust';
/** IPs de documentação (RFC 5737): o "atacante" e o titular em lugares diferentes. */
const ATTACKER_IP = '203.0.113.66';
const OWNER_IP = '198.51.100.10';

/*
 * Revisão final de segurança do M01 (11/11/2026): cada bloco reproduz um achado (S1, S2, S5, S7,
 * S8) pelo comportamento HTTP — os testes falhavam no código anterior à correção.
 */
describe('revisão final de segurança do M01 (sl_test)', () => {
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

  const login = (browser: TestBrowser, email: string, password: string) =>
    browser.post('/auth/login', { email, password });
  const lockFrom = async (ip: string, email: string) => {
    const attacker = new TestBrowser(t, ip);
    for (let i = 0; i < 9; i += 1) expectProblem(await login(attacker, email, WRONG), 401, 'auth.invalid_credentials');
    expectProblem(await login(attacker, email, WRONG), 423, 'auth.account_locked');
    return attacker;
  };
  const events = (action: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        select: { changes: true, entityId: true, entityLabel: true, actorSessionId: true },
      }),
    );
  const loginReception = async (ip?: string) => {
    const browser = new TestBrowser(t, ip);
    expect((await login(browser, net.reception.email, net.reception.password)).body).toEqual({
      status: 'authenticated',
    });
    return browser;
  };
  /** Administrador com a senha definitiva e um dispositivo confiável lembrado. */
  const adminWithDevice = async (ip: string) => {
    const browser = new TestBrowser(t, ip);
    const result = await signIn(browser, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    await browser.post('/auth/logout');
    expect(browser.cookies.has(DEVICE)).toBe(true);
    return { browser, secret: result.secret! };
  };

  describe('S1 — anônimo só com o e-mail não tranca o titular', () => {
    it('10 senhas erradas de um IP bloqueiam só aquele IP: o titular entra de outro lugar', async () => {
      const attacker = await lockFrom(ATTACKER_IP, net.reception.email);
      // Insistir (até com a senha certa) do IP bloqueado continua recusado.
      expectProblem(await login(attacker, net.reception.email, net.reception.password), 423, 'auth.account_locked');
      const owners = new TestBrowser(t, OWNER_IP);
      expect((await login(owners, net.reception.email, net.reception.password)).body).toEqual({
        status: 'authenticated',
      });
      const [lock] = await events('auth.account_locked');
      expect(lock).toMatchObject({ entityId: net.reception.id, entityLabel: 'Rita Recepção Fictícia' });
      expect(lock!.changes).toEqual({ lockedMinutes: 15, scope: 'ip' });
    });

    it('IPv6: trocar os 64 bits finais não abre uma origem nova', async () => {
      const attempt = (suffix: number) =>
        login(new TestBrowser(t, `2001:db8:aa:bb::${suffix.toString(16)}`), net.reception.email, WRONG);
      for (let i = 1; i <= 9; i += 1) expectProblem(await attempt(i), 401, 'auth.invalid_credentials');
      expectProblem(await attempt(10), 423, 'auth.account_locked');
      expectProblem(await attempt(11), 423, 'auth.account_locked');
      // Outro /64 é outra origem.
      expectProblem(
        await login(new TestBrowser(t, '2001:db8:aa:bc::1'), net.reception.email, WRONG),
        401,
        'auth.invalid_credentials',
      );
    });

    it('de todas as origens só há atraso progressivo, nunca bloqueio da conta', async () => {
      const sleepsOf = async (ip: string, password: string) => {
        const before = t.clock.sleeps.length;
        const res = await login(new TestBrowser(t, ip), net.reception.email, password);
        return { res, delayMs: t.clock.sleeps.slice(before).reduce((a, b) => a + b, 0) };
      };
      // 4 IPs × 5 falhas = 20 falhas do e-mail: nenhum IP chega a 10, o e-mail nunca bloqueia.
      const delays: number[] = [];
      for (let ip = 1; ip <= 4; ip += 1) {
        for (let i = 0; i < 5; i += 1) {
          const { res, delayMs } = await sleepsOf(`192.0.2.${ip}`, WRONG);
          expectProblem(res, 401, 'auth.invalid_credentials');
          delays.push(delayMs);
        }
      }
      expect(delays.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
      expect(delays.slice(5)).toEqual([1000, 2000, 4000, ...Array<number>(12).fill(8000)]);
      // O titular entra (com o atraso da contagem por e-mail), e a contagem zera.
      const ok = await sleepsOf(OWNER_IP, net.reception.password);
      expect(ok.res.body).toEqual({ status: 'authenticated' });
      expect(ok.delayMs).toBe(8000);
      expect((await sleepsOf('192.0.2.9', WRONG)).delayMs).toBe(0);
    });

    it('dispositivo confiável válido + senha certa entram mesmo com o IP bloqueado (auditado)', async () => {
      const { browser } = await adminWithDevice(OWNER_IP);
      // Alguém na mesma rede (mesmo IP) tranca o IP com senhas erradas.
      await lockFrom(OWNER_IP, net.admin.email);
      // O navegador do titular, com o dispositivo confiável: entra sem MFA, sem esperar.
      const before = t.clock.sleeps.length;
      expect((await login(browser, net.admin.email, PASSWORDS.adminNew)).body).toEqual({ status: 'authenticated' });
      expect(t.clock.sleeps.slice(before).every((ms) => ms === 0)).toBe(true);
      const used = await events('auth.mfa_trusted_device_used');
      expect(used.at(-1)!.changes).toEqual({ ipLocked: true });
      // Sem o dispositivo, do mesmo IP, continua bloqueado.
      expectProblem(
        await login(new TestBrowser(t, OWNER_IP), net.admin.email, PASSWORDS.adminNew),
        423,
        'auth.account_locked',
      );
    });

    it('a senha errada com o dispositivo confiável conta só naquele dispositivo', async () => {
      const { browser } = await adminWithDevice(OWNER_IP);
      for (let i = 0; i < 9; i += 1)
        expectProblem(await login(browser, net.admin.email, WRONG), 401, 'auth.invalid_credentials');
      expectProblem(await login(browser, net.admin.email, WRONG), 423, 'auth.account_locked');
      const [lock] = await events('auth.account_locked');
      expect(lock!.changes).toEqual({ lockedMinutes: 15, scope: 'device' });
      // Do mesmo IP, sem o cookie do dispositivo, a senha certa entra (pede o MFA).
      expect((await login(new TestBrowser(t, OWNER_IP), net.admin.email, PASSWORDS.adminNew)).body).toEqual({
        status: 'mfa_required',
      });
    });

    it('a sessão já aberta não é recusada pelo bloqueio do login (troca de senha)', async () => {
      const session = await loginReception(OWNER_IP);
      await lockFrom(OWNER_IP, net.reception.email);
      await lockFrom(ATTACKER_IP, net.reception.email);
      expectStatus(
        await session.put('/me/password', { currentPassword: net.reception.password, newPassword: NEW_PASSWORD }),
        204,
      );
    });

    it('senha atual errada conta na sessão: na 10ª a sessão é encerrada, a conta não é bloqueada', async () => {
      const session = await loginReception(OWNER_IP);
      const change = () => session.put('/me/password', { currentPassword: WRONG, newPassword: NEW_PASSWORD });
      for (let i = 0; i < 9; i += 1) expectProblem(await change(), 422, 'auth.current_password_invalid');
      const ended = expectProblem(await change(), 401, 'auth.session_expired');
      expect(ended.detail).toMatch(/excesso de tentativas/);
      expectProblem(await session.get('/me'), 401, 'auth.session_expired');
      // O login continua aberto, do mesmo IP.
      expect((await login(new TestBrowser(t, OWNER_IP), net.reception.email, net.reception.password)).body).toEqual({
        status: 'authenticated',
      });
      const reasons = await inTenant(owner, net.tenantId, (tx) =>
        tx.session.findMany({
          where: { userId: net.reception.id, revokedAt: { not: null } },
          select: { revokeReason: true },
        }),
      );
      expect(reasons.map((r) => r.revokeReason)).toEqual(['too_many_attempts']);
      const failures = (await events('auth.password_changed')).map((e) => (e.changes as { reason: string }).reason);
      expect(failures).toEqual([...Array<string>(9).fill('current_password_invalid'), 'too_many_attempts']);
    });

    it('nova senha provisória do administrador libera os bloqueios de todas as origens', async () => {
      const admin = new TestBrowser(t);
      await signIn(admin, t.clock, {
        email: net.admin.email,
        password: net.admin.temporaryPassword,
        newPassword: PASSWORDS.adminNew,
      });
      await lockFrom(ATTACKER_IP, net.reception.email);
      await lockFrom(OWNER_IP, net.reception.email);
      const locked = await admin.get(`/users/${net.reception.id}`);
      expect((locked.body as { lockedUntil: string | null }).lockedUntil).not.toBeNull();
      const reset = await admin.post(`/users/${net.reception.id}/reset-password`);
      expectStatus(reset, 200);
      const temporary = (reset.body as { temporaryPassword: string }).temporaryPassword;
      expect((await login(new TestBrowser(t, OWNER_IP), net.reception.email, temporary)).body).toEqual({
        status: 'password_change_required',
      });
      expect(
        ((await admin.get(`/users/${net.reception.id}`)).body as { lockedUntil: string | null }).lockedUntil,
      ).toBeNull();
    });
  });

  describe('S7 — a auditoria (imutável) não enche com recusas do bloqueio', () => {
    it('só a primeira recusa de cada janela de bloqueio é registrada', async () => {
      const attacker = await lockFrom(ATTACKER_IP, net.reception.email);
      for (let i = 0; i < 8; i += 1)
        expectProblem(await login(attacker, net.reception.email, WRONG), 423, 'auth.account_locked');
      const refused = (await events('auth.login_failed')).filter(
        (e) => (e.changes as { reason?: string }).reason === 'account_locked',
      );
      expect(refused).toHaveLength(1);
      // Nova janela (depois de vencer o bloqueio): a primeira recusa volta a ser registrada. A API
      // reinicia (o limite por IP do throttler conta em tempo real; a contagem do banco persiste).
      t.clock.advance(15 * MINUTE + 1000);
      const clock = t.clock;
      await t.close();
      t = await createTestApp({ clock });
      await lockFrom(ATTACKER_IP, net.reception.email);
      expectProblem(await login(attacker, net.reception.email, WRONG), 423, 'auth.account_locked');
      expectProblem(await login(attacker, net.reception.email, WRONG), 423, 'auth.account_locked');
      const after = (await events('auth.login_failed')).filter(
        (e) => (e.changes as { reason?: string }).reason === 'account_locked',
      );
      expect(after).toHaveLength(2);
    });
  });

  describe('S8 — força bruta do TOTP tem teto de longo prazo', () => {
    it('janelas que dobram (15, 30, 60, 120 min) e, na 50ª falha seguida, só o reset do MFA libera', async () => {
      const { secret: adminSecret } = await signIn(new TestBrowser(t), t.clock, {
        email: net.admin.email,
        password: net.admin.temporaryPassword,
        newPassword: PASSWORDS.adminNew,
        rememberDevice: false,
      });
      const { secret } = await signIn(new TestBrowser(t), t.clock, {
        email: net.manager.email,
        password: net.manager.password,
        rememberDevice: false,
      });
      const mfaStep = async () => {
        const browser = new TestBrowser(t);
        expect((await login(browser, net.manager.email, net.manager.password)).body).toEqual({
          status: 'mfa_required',
        });
        return browser;
      };
      const windows: number[] = [];
      for (let block = 0; block < 5; block += 1) {
        const browser = await mfaStep();
        for (let i = 0; i < 9; i += 1) {
          expectProblem(await browser.post('/auth/mfa/verify', { code: '000000' }), 401, 'auth.mfa_invalid');
        }
        const last = await browser.post('/auth/mfa/verify', { code: '000000' });
        if (block < 4) {
          const problem = expectProblem(last, 423, 'auth.account_locked');
          windows.push(problem.retryAfterSeconds! / 60);
          // O bloqueio vence, mas a contagem continua (falhas SEGUIDAS).
          t.clock.advance(problem.retryAfterSeconds! * 1000 + 1000);
        } else {
          expectProblem(last, 423, 'auth.mfa_locked');
        }
      }
      expect(windows).toEqual([15, 30, 60, 120]);
      const locks = (await events('auth.account_locked')).map((e) => e.changes);
      expect(locks).toEqual(
        [15, 30, 60, 120].map((m, i) => ({ lockedMinutes: m, scope: 'mfa', failedAttempts: (i + 1) * 10 })),
      );
      expect((await events('auth.mfa_locked')).map((e) => e.changes)).toEqual([{ failedAttempts: 50 }]);

      // Nem o código certo, nem um dia depois, nem com nova senha provisória: só o reset do MFA.
      t.clock.advance(24 * 60 * MINUTE);
      let browser = await mfaStep();
      t.clock.advance(31_000);
      expectProblem(
        await browser.post('/auth/mfa/verify', { code: totpCode(secret!, t.clock) }),
        423,
        'auth.mfa_locked',
      );
      const admin = new TestBrowser(t);
      await signIn(admin, t.clock, { email: net.admin.email, password: PASSWORDS.adminNew, secret: adminSecret! });
      const reset = await admin.post(`/users/${net.manager.id}/reset-password`);
      expectStatus(reset, 200);
      browser = new TestBrowser(t);
      const temporary = (reset.body as { temporaryPassword: string }).temporaryPassword;
      expect((await login(browser, net.manager.email, temporary)).body).toEqual({ status: 'mfa_required' });
      t.clock.advance(31_000);
      expectProblem(
        await browser.post('/auth/mfa/verify', { code: totpCode(secret!, t.clock) }),
        423,
        'auth.mfa_locked',
      );

      expectStatus(await admin.post(`/users/${net.manager.id}/reset-mfa`), 200);
      browser = new TestBrowser(t);
      expect((await login(browser, net.manager.email, temporary)).body).toEqual({ status: 'password_change_required' });
    });
  });

  describe('S2 — cadastrar o MFA numa sessão aberta exige a senha', () => {
    it('sessão completa (MFA opcional): sem a senha → 403; senha errada → 422; com a senha → segredo', async () => {
      const session = await loginReception();
      expectProblem(await session.post('/auth/mfa/enroll'), 403, 'auth.password_confirmation_required');
      expectProblem(await session.post('/auth/mfa/enroll', {}), 403, 'auth.password_confirmation_required');
      expectProblem(
        await session.post('/auth/mfa/enroll', { currentPassword: WRONG }),
        422,
        'auth.current_password_invalid',
      );
      const ok = await session.post('/auth/mfa/enroll', { currentPassword: net.reception.password });
      expectStatus(ok, 200);
      MfaEnrollResponseSchema.parse(ok.body);
    });

    it('primeiro acesso: sem a senha só dentro de 10 min da senha conferida', async () => {
      const first = new TestBrowser(t);
      expect((await login(first, net.manager.email, net.manager.password)).body).toEqual({
        status: 'mfa_enrollment_required',
      });
      expectStatus(await first.post('/auth/mfa/enroll'), 200);

      const late = new TestBrowser(t);
      await login(late, net.manager.email, net.manager.password);
      t.clock.advance(10 * MINUTE + 1000);
      expectProblem(await late.post('/auth/mfa/enroll'), 403, 'auth.password_confirmation_required');
      expectStatus(await late.post('/auth/mfa/enroll', { currentPassword: net.manager.password }), 200);
    });

    it('não substitui sem a senha o cadastro pendente de outra sessão; só quem iniciou confirma', async () => {
      const a = new TestBrowser(t);
      await login(a, net.manager.email, net.manager.password);
      const enrollA = MfaEnrollResponseSchema.parse((await a.post('/auth/mfa/enroll')).body);
      const b = new TestBrowser(t);
      await login(b, net.manager.email, net.manager.password);
      expectProblem(await b.post('/auth/mfa/enroll'), 403, 'auth.password_confirmation_required');
      // O segredo de A continua valendo, e B não confirma o cadastro de A.
      t.clock.advance(31_000);
      expectProblem(
        await b.post('/auth/mfa/enroll/confirm', { code: totpCode(enrollA.secret, t.clock) }),
        401,
        'auth.mfa_invalid',
      );
      const confirm = await a.post('/auth/mfa/enroll/confirm', {
        code: totpCode(enrollA.secret, t.clock),
        rememberDevice: false,
      });
      expect((confirm.body as { status: string }).status).toBe('authenticated');
    });

    it('confirmar o cadastro encerra as OUTRAS sessões e os dispositivos confiáveis do usuário', async () => {
      const a = await loginReception();
      const b = await loginReception();
      const enroll = MfaEnrollResponseSchema.parse(
        (await a.post('/auth/mfa/enroll', { currentPassword: net.reception.password })).body,
      );
      t.clock.advance(31_000);
      const confirm = await a.post('/auth/mfa/enroll/confirm', { code: totpCode(enroll.secret, t.clock) });
      expect((confirm.body as { status: string }).status).toBe('authenticated');
      expectStatus(await a.get('/me'), 200);
      expectProblem(await b.get('/me'), 401, 'auth.session_expired');
      const [enrolled] = await events('auth.mfa_enrolled');
      expect(enrolled!.changes).toMatchObject({ sessionsRevoked: 1, devicesRevoked: 0 });
    });

    it('10 senhas atuais erradas no cadastro encerram a sessão', async () => {
      const session = await loginReception();
      for (let i = 0; i < 9; i += 1) {
        expectProblem(
          await session.post('/auth/mfa/enroll', { currentPassword: WRONG }),
          422,
          'auth.current_password_invalid',
        );
      }
      expectProblem(await session.post('/auth/mfa/enroll', { currentPassword: WRONG }), 401, 'auth.session_expired');
      expectProblem(await session.get('/me'), 401, 'auth.session_expired');
    });
  });

  describe('S5 — senha certa com o MFA pendente deixa rastro e aparece para o titular', () => {
    it('auditoria auth.password_verified e a sessão aguardando MFA listada em Meu perfil, encerrável', async () => {
      const { browser: owners } = await adminWithDevice(OWNER_IP);
      expect((await login(owners, net.admin.email, PASSWORDS.adminNew)).body).toEqual({ status: 'authenticated' });

      // Alguém que sabe a senha, em outro computador, para no MFA.
      const intruder = new TestBrowser(t, ATTACKER_IP);
      expect((await login(intruder, net.admin.email, PASSWORDS.adminNew)).body).toEqual({ status: 'mfa_required' });
      const verified = await events('auth.password_verified');
      expect(verified.at(-1)).toMatchObject({ entityId: net.admin.id });
      expect(verified.at(-1)!.changes).toEqual({ pendingStep: 'mfa_required' });

      const list = SessionListSchema.parse((await owners.get('/me/sessions')).body);
      const pending = list.items.filter((s) => s.pendingStep !== null);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ pendingStep: 'mfa_required', current: false, ipHint: '203.0.x.x' });
      expect(pending[0]!.id).toBe(verified.at(-1)!.actorSessionId);
      expect(list.items.find((s) => s.current)!.pendingStep).toBeNull();

      expectStatus(await owners.delete(`/me/sessions/${pending[0]!.id}`), 204);
      expectProblem(await intruder.post('/auth/mfa/verify', { code: '000000' }), 401, 'auth.session_expired');
    });
  });
});
