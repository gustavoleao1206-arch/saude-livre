import { CSRF_HEADER, CSRF_HEADER_VALUE } from '@sl/contracts';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EMPTY_ATTEMPTS } from '../../src/core/auth/attempt-counter.js';
import { ipOrigin, LoginAttemptStore } from '../../src/core/auth/login-attempt-store.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { LOGIN_FAILURE_FLOOR_MS, LOGIN_FAILURE_JITTER_MS } from '../../src/modules/auth/auth.service.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  FakeClock,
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

const WRONG = 'Senha errada mas comprida 1';
const NEW_PASSWORD = 'Cajueiro florido no quintal 31';

/** Respostas agrupadas por "status código". */
const tally = (responses: request.Response[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const res of responses) {
    const key = `${res.status} ${(res.body as { code?: string }).code ?? ''}`.trim();
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

describe('proteção do login (sl_test)', () => {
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

  /** Falhas SEGUIDAS do MFA da conta (S8). */
  const rowOf = (userId: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { mfaFailedAttempts: true, mfaLockedUntil: true } }),
    ).then((row) => ({ failedAttempts: row.mfaFailedAttempts, lockedUntil: row.mfaLockedUntil }));
  /** Contador de senha do e-mail × origem (IP) — revisão final do M01, S1. */
  const originRow = async (email: string, ip: string) => {
    const store = t.app.get(LoginAttemptStore);
    const state = (await store.read(store.originKey(email, ipOrigin(ip)))) ?? EMPTY_ATTEMPTS;
    return { failedAttempts: state.failedAttempts, lockedUntil: state.lockedUntil };
  };
  const countEvents = (action: string, reason?: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.count({
        where: { action, ...(reason ? { changes: { path: ['reason'], equals: reason } } : {}) },
      }),
    );
  /** Contadores de e-mails sem conta (tabela global, só HMACs; `user_id` nulo). */
  const unknownRows = () =>
    owner.$queryRaw<{ failed_attempts: number; locked_until: Date | null }[]>`
      SELECT failed_attempts, locked_until FROM login_attempts WHERE user_id IS NULL`;

  it('atraso progressivo a partir de 5 falhas, bloqueio de 15 min na 10ª e contagem zerada no sucesso', async () => {
    const browser = new TestBrowser(t);
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      const before = t.clock.sleeps.length;
      expectProblem(
        await browser.post('/auth/login', { email: net.reception.email, password: WRONG }),
        401,
        'auth.invalid_credentials',
      );
      delays.push(t.clock.sleeps.slice(before).reduce((a, b) => a + b, 0));
    }
    expect(delays).toEqual([0, 0, 0, 0, 0, 1000, 2000, 4000, 8000]);
    expect((await originRow(net.reception.email, browser.ip)).failedAttempts).toBe(9);

    // 10ª falha: bloqueio com horário de liberação.
    let res = await browser.post('/auth/login', { email: net.reception.email, password: WRONG });
    const problem = expectProblem(res, 423, 'auth.account_locked');
    expect(problem.retryAfterSeconds).toBe(15 * 60);
    expect(res.headers['retry-after']).toBe(String(15 * 60));
    expect(problem.detail).toBe('Tente novamente em cerca de 15 minutos.');
    expect((await originRow(net.reception.email, browser.ip)).lockedUntil).not.toBeNull();

    // Bloqueado (este IP): nem a senha certa entra (e não revela se conferiu).
    t.clock.advance(5 * MINUTE);
    res = await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expect(expectProblem(res, 423, 'auth.account_locked').retryAfterSeconds).toBe(10 * 60);

    // Depois de 15 min: entra, e a contagem volta a zero.
    t.clock.advance(10 * MINUTE + 1000);
    res = await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expect(res.body).toEqual({ status: 'authenticated' });
    expect(await originRow(net.reception.email, browser.ip)).toEqual({ failedAttempts: 0, lockedUntil: null });

    const actions = (
      await inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ select: { action: true, outcome: true } }))
    ).map((e) => `${e.action}:${e.outcome}`);
    expect(actions.filter((a) => a === 'auth.login_failed:failure').length).toBeGreaterThanOrEqual(10);
    expect(actions).toContain('auth.account_locked:success');
    expect(actions).toContain('auth.login_succeeded:success');
  });

  it('e-mail inexistente: mesma resposta, mesmo atraso e mesmo bloqueio (não revela a conta)', async () => {
    const browser = new TestBrowser(t);
    const responses = [];
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      responses.push(await browser.post('/auth/login', { email: 'ninguem@rede-demo.test', password: WRONG }));
    }
    for (const res of responses.slice(0, 9)) expectProblem(res, 401, 'auth.invalid_credentials');
    const locked = expectProblem(responses[9]!, 423, 'auth.account_locked');
    expect(locked.retryAfterSeconds).toBe(15 * 60);
    expect(t.clock.sleeps.filter((ms) => ms > 0)).toEqual([1000, 2000, 4000, 8000, 8000]);

    // Corpo idêntico ao de uma conta existente.
    const existing = new TestBrowser(t);
    const real = await existing.post('/auth/login', { email: net.reception.email, password: WRONG });
    expect(real.body).toEqual(responses[0]!.body);
    expect(Object.keys(real.headers).filter((h) => h.startsWith('set-cookie'))).toEqual(
      Object.keys(responses[0]!.headers).filter((h) => h.startsWith('set-cookie')),
    );
  });

  it('conta desativada só é informada com a senha certa', async () => {
    await inTenant(owner, net.tenantId, (tx) =>
      tx.user.update({ where: { id: net.reception.id }, data: { status: 'disabled' } }),
    );
    const browser = new TestBrowser(t);
    expectProblem(
      await browser.post('/auth/login', { email: net.reception.email, password: WRONG }),
      401,
      'auth.invalid_credentials',
    );
    expectProblem(
      await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password }),
      403,
      'auth.account_disabled',
    );
    expect(browser.cookies.size).toBe(0);
  });

  it('falhas de MFA contam para o bloqueio da conta', async () => {
    const browser = new TestBrowser(t);
    const { secret } = await signIn(browser, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
      rememberDevice: false,
    });
    await browser.post('/auth/logout');
    expect((await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew })).body).toEqual({
      status: 'mfa_required',
    });
    for (let attempt = 1; attempt <= 9; attempt += 1) {
      expectProblem(await browser.post('/auth/mfa/verify', { code: '000000' }), 401, 'auth.mfa_invalid');
    }
    expectProblem(await browser.post('/auth/mfa/verify', { code: '000000' }), 423, 'auth.account_locked');
    // Nem o código certo passa durante o bloqueio.
    t.clock.advance(31_000);
    expectProblem(
      await browser.post('/auth/mfa/verify', { code: totpCode(secret!, t.clock) }),
      423,
      'auth.account_locked',
    );
  });

  it('novo login com a senha certa não zera as falhas de MFA: a 10ª falha no total bloqueia (2.4.6)', async () => {
    const first = new TestBrowser(t);
    await signIn(first, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
      rememberDevice: false,
    });
    await first.post('/auth/logout');
    const login = async () => {
      const browser = new TestBrowser(t);
      const res = await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
      expect(res.body).toEqual({ status: 'mfa_required' });
      return browser;
    };

    let browser = await login();
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expectProblem(await browser.post('/auth/mfa/verify', { code: '000000' }), 401, 'auth.mfa_invalid');
    }
    // Quem sabe a senha entra de novo: a contagem continua (só o código certo a zera).
    browser = await login();
    expect((await rowOf(net.admin.id)).failedAttempts).toBe(5);
    for (let attempt = 6; attempt <= 9; attempt += 1) {
      expectProblem(await browser.post('/auth/mfa/verify', { code: '000000' }), 401, 'auth.mfa_invalid');
    }
    expectProblem(await browser.post('/auth/mfa/verify', { code: '000000' }), 423, 'auth.account_locked');
    const row = await rowOf(net.admin.id);
    expect(row.failedAttempts).toBe(10);
    expect(row.lockedUntil).not.toBeNull();
    expect(await countEvents('auth.account_locked')).toBe(1);
    expect(await countEvents('auth.mfa_failed')).toBe(10);
  });

  describe('tentativas simultâneas (contagem atômica sob lock de linha)', () => {
    it('MFA: códigos simultâneos em várias sessões não passam de 10 avaliações', async () => {
      const first = new TestBrowser(t);
      await signIn(first, t.clock, {
        email: net.admin.email,
        password: net.admin.temporaryPassword,
        newPassword: PASSWORDS.adminNew,
        rememberDevice: false,
      });
      await first.post('/auth/logout');
      const sessions: TestBrowser[] = [];
      for (let i = 0; i < 4; i += 1) {
        const browser = new TestBrowser(t);
        const login = await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
        expect(login.body).toEqual({ status: 'mfa_required' });
        sessions.push(browser);
      }
      // 40 códigos errados ao mesmo tempo, cada um de um IP.
      const responses = await Promise.all(
        sessions.flatMap((browser) =>
          Array.from({ length: 10 }, () => browser.clone().post('/auth/mfa/verify', { code: '000000' })),
        ),
      );
      expect(tally(responses)).toEqual({ '401 auth.mfa_invalid': 9, '423 auth.account_locked': 31 });
      const row = await rowOf(net.admin.id);
      expect(row.failedAttempts).toBe(10);
      expect(row.lockedUntil).not.toBeNull();
      expect(await countEvents('auth.mfa_failed')).toBe(10);
    });

    it('login: senhas erradas simultâneas de uma origem não passam de 10 avaliações (conta real e e-mail inexistente)', async () => {
      const burst = (email: string, ip: string) =>
        Promise.all(
          Array.from({ length: 19 }, () => new TestBrowser(t, ip).post('/auth/login', { email, password: WRONG })),
        );
      const real = await burst(net.reception.email, '192.0.2.10');
      expect(real.every((res) => res.status === 401 || res.status === 423)).toBe(true);
      expect(await countEvents('auth.login_failed', 'invalid_credentials')).toBeLessThanOrEqual(10);
      const realRow = await originRow(net.reception.email, '192.0.2.10');
      expect(realRow.failedAttempts).toBeLessThanOrEqual(10);
      expect(realRow.lockedUntil).not.toBeNull();

      const unknown = await burst('ninguem@rede-demo.test', '192.0.2.11');
      expect(unknown.every((res) => res.status === 401 || res.status === 423)).toBe(true);
      // Duas linhas, só com HMAC: a contagem por e-mail e a por e-mail × origem.
      expect(await unknownRows()).toHaveLength(2);
      const unknownRow = await originRow('ninguem@rede-demo.test', '192.0.2.11');
      expect(unknownRow.failedAttempts).toBeLessThanOrEqual(10);
      expect(unknownRow.lockedUntil).not.toBeNull();
    });

    it('login: um acerto no meio de um lote simultâneo não apaga o bloqueio', async () => {
      const passwords = [...Array<string>(19).fill(WRONG), net.reception.password];
      const ip = '192.0.2.12';
      const responses = await Promise.all(
        passwords.map((password) =>
          new TestBrowser(t, ip).post('/auth/login', { email: net.reception.email, password }),
        ),
      );
      expect(responses.filter((res) => res.status === 200).length).toBeLessThanOrEqual(1);
      // Bloqueio vigente da origem depois do lote (o limite por IP já impede uma 21ª requisição agora).
      const { lockedUntil } = await originRow(net.reception.email, ip);
      expect(lockedUntil!.getTime()).toBeGreaterThan(t.clock.now().getTime());
    });

    it('limite por sessão em /auth/mfa/verify, mesmo trocando de IP', async () => {
      const first = new TestBrowser(t);
      await signIn(first, t.clock, {
        email: net.admin.email,
        password: net.admin.temporaryPassword,
        newPassword: PASSWORDS.adminNew,
        rememberDevice: false,
      });
      await first.post('/auth/logout');
      const browser = new TestBrowser(t);
      await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
      const statuses: number[] = [];
      for (let i = 0; i < 15; i += 1)
        statuses.push((await browser.clone().post('/auth/mfa/verify', { code: '000000' })).status);
      expect(statuses).toEqual([...Array<number>(9).fill(401), ...Array<number>(6).fill(423)]);
      expectProblem(await browser.clone().post('/auth/mfa/verify', { code: '000000' }), 429, 'auth.rate_limited');
    });
  });

  describe('mesmas regras para conta real e e-mail inexistente (2.4.6)', () => {
    const UNKNOWN = 'ninguem@rede-demo.test';
    /** Cada e-mail tenta de um IP próprio e fixo (a origem do bloqueio), ou de IPs novos. */
    const ips: Record<string, string> = {};
    const attempt = async (email: string, fixedIp = false) => {
      const before = t.clock.sleeps.length;
      ips[email] ??= `192.0.2.${20 + Object.keys(ips).length}`;
      const browser = fixedIp ? new TestBrowser(t, ips[email]) : new TestBrowser(t);
      const res = await browser.post('/auth/login', { email, password: WRONG });
      return {
        status: res.status,
        code: (res.body as { code?: string }).code,
        delayMs: t.clock.sleeps.slice(before).reduce((a, b) => a + b, 0),
      };
    };
    const fail = async (email: string, times: number, fixedIp = false) => {
      for (let i = 0; i < times; i += 1) await attempt(email, fixedIp);
    };
    const restart = async () => {
      const clock = t.clock;
      await t.close();
      t = await createTestApp({ clock });
    };

    it('depois de 24 h sem falhas a contagem zera nos dois casos', async () => {
      await fail(net.reception.email, 5);
      await fail(UNKNOWN, 5);
      t.clock.advance(24 * HOUR + MINUTE);
      const real = await attempt(net.reception.email);
      expect(real).toEqual({ status: 401, code: 'auth.invalid_credentials', delayMs: 0 });
      expect(await attempt(UNKNOWN)).toEqual(real);
    });

    it('a contagem sobrevive ao reinício da API nos dois casos', async () => {
      await fail(net.reception.email, 5);
      await fail(UNKNOWN, 5);
      await restart();
      const real = await attempt(net.reception.email);
      expect(real).toEqual({ status: 401, code: 'auth.invalid_credentials', delayMs: 1000 });
      expect(await attempt(UNKNOWN)).toEqual(real);
    });

    it('o bloqueio (da origem) sobrevive ao reinício da API nos dois casos', async () => {
      await fail(net.reception.email, 10, true);
      await fail(UNKNOWN, 10, true);
      await restart();
      const real = await attempt(net.reception.email, true);
      expect(real).toMatchObject({ status: 423, code: 'auth.account_locked' });
      expect(await attempt(UNKNOWN, true)).toEqual(real);
    });
  });

  describe('tempo de resposta das falhas de login (2.4.6)', () => {
    const inRange = (floor: { elapsedMs: number; targetMs: number }) => {
      expect(floor.targetMs).toBeGreaterThanOrEqual(LOGIN_FAILURE_FLOOR_MS);
      expect(floor.targetMs).toBeLessThanOrEqual(LOGIN_FAILURE_FLOOR_MS + LOGIN_FAILURE_JITTER_MS);
      // O trabalho (banco + argon2) termina antes do piso: a resposta sai no piso, igual nos dois casos.
      expect(floor.elapsedMs).toBeLessThan(LOGIN_FAILURE_FLOOR_MS);
    };

    it('401 e 423 saem no mesmo piso de tempo para conta real e e-mail inexistente', async () => {
      const UNKNOWN = 'ninguem@rede-demo.test';
      for (let i = 0; i < 4; i += 1) {
        expectProblem(
          await new TestBrowser(t).post('/auth/login', { email: net.reception.email, password: WRONG }),
          401,
          'auth.invalid_credentials',
        );
        expectProblem(
          await new TestBrowser(t).post('/auth/login', { email: UNKNOWN, password: WRONG }),
          401,
          'auth.invalid_credentials',
        );
      }
      expect(t.clock.floors).toHaveLength(8);
      t.clock.floors.forEach(inRange);

      // Bloqueados os dois (cada um na sua origem), a recusa (423) também sai no piso.
      const ipOf = { [net.reception.email]: '192.0.2.40', [UNKNOWN]: '192.0.2.41' };
      for (let i = 0; i < 10; i += 1) {
        await new TestBrowser(t, ipOf[net.reception.email]).post('/auth/login', {
          email: net.reception.email,
          password: WRONG,
        });
        await new TestBrowser(t, ipOf[UNKNOWN]).post('/auth/login', { email: UNKNOWN, password: WRONG });
      }
      t.clock.floors.length = 0;
      for (const email of [net.reception.email, UNKNOWN]) {
        expectProblem(
          await new TestBrowser(t, ipOf[email]).post('/auth/login', { email, password: WRONG }),
          423,
          'auth.account_locked',
        );
      }
      expect(t.clock.floors).toHaveLength(2);
      t.clock.floors.forEach(inRange);
    });

    it('o piso é cumprido de verdade (relógio real)', async () => {
      const real = await createTestApp({ clock: new FakeClock(t.clock.now(), { waitFloors: true }) });
      try {
        const timed = async (email: string) => {
          const started = performance.now();
          const res = await new TestBrowser(real).post('/auth/login', { email, password: WRONG });
          expectProblem(res, 401, 'auth.invalid_credentials');
          return performance.now() - started;
        };
        const durations = await Promise.all([
          ...[1, 2, 3].map(() => timed(net.reception.email)),
          ...[1, 2, 3].map((i) => timed(`ninguem${i}@rede-demo.test`)),
        ]);
        for (const ms of durations) expect(ms).toBeGreaterThanOrEqual(LOGIN_FAILURE_FLOOR_MS - 2);
      } finally {
        await real.close();
      }
    });
  });

  describe('PUT /me/password (senha atual errada conta na sessão, não no login)', () => {
    const loginReception = async () => {
      const browser = new TestBrowser(t);
      const res = await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
      expect(res.body).toEqual({ status: 'authenticated' });
      return browser;
    };

    it('10 senhas atuais erradas (de qualquer IP) → sessão encerrada; o login continua aberto', async () => {
      const browser = await loginReception();
      const change = (currentPassword: string) =>
        browser.clone().put('/me/password', { currentPassword, newPassword: NEW_PASSWORD });
      for (let i = 1; i <= 9; i += 1) expectProblem(await change(WRONG), 422, 'auth.current_password_invalid');
      expect(t.clock.sleeps.filter((ms) => ms > 0)).toEqual([1000, 2000, 4000, 8000]);

      expectProblem(await change(WRONG), 401, 'auth.session_expired');
      expectProblem(await browser.get('/me'), 401, 'auth.session_expired');
      const login = await new TestBrowser(t).post('/auth/login', {
        email: net.reception.email,
        password: net.reception.password,
      });
      expect(login.body).toEqual({ status: 'authenticated' });
      const reasons = await inTenant(owner, net.tenantId, (tx) =>
        tx.session.findMany({ where: { userId: net.reception.id }, select: { revokeReason: true } }),
      );
      expect(reasons.map((r) => r.revokeReason).sort()).toEqual([null, 'too_many_attempts']);
      expect(await countEvents('auth.account_locked')).toBe(0);
    });

    it('com o login bloqueado nesta origem, a sessão aberta troca a senha com a senha atual certa', async () => {
      const browser = await loginReception();
      const attacker = new TestBrowser(t, browser.ip);
      for (let i = 0; i < 10; i += 1) {
        await attacker.post('/auth/login', { email: net.reception.email, password: WRONG });
      }
      expect((await originRow(net.reception.email, browser.ip)).lockedUntil).not.toBeNull();
      expectStatus(
        await browser.put('/me/password', { currentPassword: net.reception.password, newPassword: NEW_PASSWORD }),
        204,
      );
    });
  });

  it('limite por IP nas rotas de autenticação → 429 auth.rate_limited com Retry-After', async () => {
    const browser = new TestBrowser(t);
    for (let i = 0; i < 20; i += 1) {
      const res = await browser.post('/auth/login', { email: `x${i}@rede-demo.test`, password: WRONG });
      expectProblem(res, 401, 'auth.invalid_credentials');
    }
    const res = await browser.post('/auth/login', { email: 'x99@rede-demo.test', password: WRONG });
    const problem = expectProblem(res, 429, 'auth.rate_limited');
    expect(problem.retryAfterSeconds).toBeGreaterThan(0);
    expect(res.headers['retry-after']).toBe(String(problem.retryAfterSeconds));
    // Outro IP continua entrando.
    const other = new TestBrowser(t);
    expect(
      (await other.post('/auth/login', { email: net.reception.email, password: net.reception.password })).status,
    ).toBe(200);
  });

  it('sem limite por e-mail de qualquer IP: insistir no e-mail de outra pessoa não a tranca (S1)', async () => {
    // Antes: 20 requisições por minuto, de qualquer IP, bloqueavam o login daquele e-mail para todos.
    const statuses: number[] = [];
    for (let i = 0; i < 25; i += 1) {
      statuses.push(
        (await new TestBrowser(t).post('/auth/login', { email: net.reception.email, password: WRONG })).status,
      );
    }
    expect(statuses).toEqual(Array<number>(25).fill(401));
    const owners = await new TestBrowser(t).post('/auth/login', {
      email: net.reception.email,
      password: net.reception.password,
    });
    expect(owners.body).toEqual({ status: 'authenticated' });
  });

  describe('CSRF', () => {
    const server = () => t.app.getHttpServer();
    const origin = () => new URL(t.env.APP_ORIGIN).origin;
    const login = () => ({ email: net.reception.email, password: net.reception.password });

    it('exige o cabeçalho x-sl-requested-with em métodos que alteram estado', async () => {
      expectProblem(
        await request(server()).post('/api/v1/auth/login').set('Origin', origin()).send(login()),
        403,
        'auth.csrf_failed',
      );
      expectProblem(
        await request(server()).post('/api/v1/auth/login').set(CSRF_HEADER, 'xhr').send(login()),
        403,
        'auth.csrf_failed',
      );
    });

    it('recusa Origin diferente de APP_ORIGIN e navegador de outro site sem Origin', async () => {
      expectProblem(
        await request(server())
          .post('/api/v1/auth/login')
          .set(CSRF_HEADER, CSRF_HEADER_VALUE)
          .set('Origin', 'https://evil.example')
          .send(login()),
        403,
        'auth.csrf_failed',
      );
      expectProblem(
        await request(server())
          .post('/api/v1/auth/login')
          .set(CSRF_HEADER, CSRF_HEADER_VALUE)
          .set('Sec-Fetch-Site', 'cross-site')
          .send(login()),
        403,
        'auth.csrf_failed',
      );
    });

    it('aceita a origem do app e cliente sem Origin (servidor do Next) com o cabeçalho', async () => {
      expectStatus(
        await request(server())
          .post('/api/v1/auth/login')
          .set(CSRF_HEADER, CSRF_HEADER_VALUE)
          .set('Origin', origin())
          .send(login()),
        200,
      );
      expectStatus(
        await request(server())
          .post('/api/v1/auth/login')
          .set(CSRF_HEADER, CSRF_HEADER_VALUE)
          .set('X-Forwarded-For', '10.250.0.1')
          .send(login()),
        200,
      );
    });

    it('vale também com sessão: PUT sem cabeçalho é recusado, GET não precisa', async () => {
      const browser = new TestBrowser(t);
      await browser.post('/auth/login', login());
      expectStatus(await browser.get('/me'), 200);
      expectProblem(
        await browser.put('/me/active-unit', { unitId: net.reception.unitId }, { csrf: false }),
        403,
        'auth.csrf_failed',
      );
      expectStatus(await browser.put('/me/active-unit', { unitId: net.reception.unitId }), 200);
    });
  });
});

describe('cookies em produção (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp({ env: { NODE_ENV: 'production' } });
    net = await seedNetwork(owner, t.clock.now());
  });
  afterAll(async () => {
    await t.close();
    await owner.$disconnect();
  });

  it('__Host-sl_session e __Host-sl_mfa_trust com Secure, HttpOnly, SameSite=Lax, Path=/ e sem Domain', async () => {
    const browser = new TestBrowser(t);
    let res = await browser.post('/auth/login', { email: net.admin.email, password: net.admin.temporaryPassword });
    expect(res.body).toEqual({ status: 'password_change_required' });
    const session = setCookies(res).find((c) => c.startsWith('__Host-sl_session='))!;
    expect(session).toBeDefined();
    for (const flag of ['; Path=/', '; HttpOnly', '; Secure', '; SameSite=Lax']) expect(session).toContain(flag);
    expect(session).not.toMatch(/; Domain=/i);
    expect(browser.cookies.has('sl_session')).toBe(false);

    res = await browser.post('/auth/password/change-required', { newPassword: PASSWORDS.adminNew });
    expect(res.body).toEqual({ status: 'mfa_enrollment_required' });
    const { secret } = (await browser.post('/auth/mfa/enroll')).body as { secret: string };
    t.clock.advance(31_000);
    res = await browser.post('/auth/mfa/enroll/confirm', { code: totpCode(secret, t.clock) });
    const device = setCookies(res).find((c) => c.startsWith('__Host-sl_mfa_trust='))!;
    for (const flag of ['; Path=/', '; HttpOnly', '; Secure', '; SameSite=Lax']) expect(device).toContain(flag);
    expect(device).not.toMatch(/; Domain=/i);

    // O nome sem prefixo não é aceito em produção.
    const token = browser.cookies.get('__Host-sl_session')!;
    const impostor = new TestBrowser(t);
    impostor.cookies.set('sl_session', token);
    expectProblem(await impostor.get('/me'), 401, 'auth.unauthenticated');
    expectStatus(await browser.get('/me'), 200);
  });
});
