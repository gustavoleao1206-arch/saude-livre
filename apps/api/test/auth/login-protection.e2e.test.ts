import { CSRF_HEADER, CSRF_HEADER_VALUE } from '@sl/contracts';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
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

  const userRow = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: net.reception.id },
        select: { failedAttempts: true, lockedUntil: true },
      }),
    );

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
    expect((await userRow()).failedAttempts).toBe(9);

    // 10ª falha: bloqueio com horário de liberação.
    let res = await browser.post('/auth/login', { email: net.reception.email, password: WRONG });
    const problem = expectProblem(res, 423, 'auth.account_locked');
    expect(problem.retryAfterSeconds).toBe(15 * 60);
    expect(res.headers['retry-after']).toBe(String(15 * 60));
    expect(problem.detail).toBe('Tente novamente em cerca de 15 minutos.');
    expect((await userRow()).lockedUntil).not.toBeNull();

    // Bloqueado: nem a senha certa entra (e não revela se conferiu).
    t.clock.advance(5 * MINUTE);
    res = await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expect(expectProblem(res, 423, 'auth.account_locked').retryAfterSeconds).toBe(10 * 60);

    // Depois de 15 min: entra, e a contagem volta a zero.
    t.clock.advance(10 * MINUTE + 1000);
    res = await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expect(res.body).toEqual({ status: 'authenticated' });
    expect(await userRow()).toEqual({ failedAttempts: 0, lockedUntil: null });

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

  it('limite por e-mail informado, mesmo trocando de IP', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      statuses.push(
        (await new TestBrowser(t).post('/auth/login', { email: 'alvo@rede-demo.test', password: WRONG })).status,
      );
    }
    // 9 falhas, bloqueio na 10ª e bloqueado até a 20ª; a 21ª estoura o limite por e-mail.
    expect(statuses).toEqual([...Array<number>(9).fill(401), ...Array<number>(11).fill(423)]);
    const last = await new TestBrowser(t).post('/auth/login', { email: 'alvo@rede-demo.test', password: WRONG });
    expectProblem(last, 429, 'auth.rate_limited');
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
