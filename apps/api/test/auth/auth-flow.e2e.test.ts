import { MfaEnrollConfirmResponseSchema, MfaEnrollResponseSchema, SessionContextSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateTemporaryPassword, hashPassword } from '../../src/core/auth/passwords.js';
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

/** Texto que nunca pode aparecer em corpo de resposta. */
const FORBIDDEN_IN_BODIES = [
  '$argon2',
  'passwordHash',
  'password_hash',
  'tokenHash',
  'token_hash',
  'secretCiphertext',
  'secret_ciphertext',
  'failedAttempts',
  'lockedUntil',
  'codeHash',
];

describe('autenticação ponta a ponta (sl_test)', () => {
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

  const auditActions = async () =>
    (
      await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({ orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }], select: { action: true } }),
      )
    ).map((e) => e.action);

  it('senha provisória → troca → cadastro do MFA → login com MFA → dispositivo confiável por 4 h', async () => {
    const browser = new TestBrowser(t);

    // 1) Senha provisória: e-mail com maiúsculas/espaços é normalizado pelo contrato.
    let res = await browser.post('/auth/login', {
      email: '  ADMIN@Rede-Demo.test ',
      password: net.admin.temporaryPassword,
    });
    expectStatus(res, 200);
    expect(res.body).toEqual({ status: 'password_change_required' });
    const loginCookie = setCookies(res).find((c) => c.startsWith(`${SESSION}=`))!;
    expect(loginCookie).toMatch(/; Path=\//);
    expect(loginCookie).toMatch(/; HttpOnly/);
    expect(loginCookie).toMatch(/; SameSite=Lax/);
    expect(loginCookie).not.toMatch(/; Secure/);
    expect(loginCookie).not.toMatch(/; Domain=/i);

    // Sessão pré-auth: rotas autenticadas e de outros passos respondem com o código do passo.
    expectProblem(await browser.get('/me'), 403, 'auth.password_change_required');
    expectProblem(await browser.post('/auth/mfa/verify', { code: '123456' }), 403, 'auth.password_change_required');
    expectProblem(await browser.post('/auth/mfa/enroll'), 403, 'auth.password_change_required');

    // 2) Troca obrigatória: senha comum e senha igual à provisória são recusadas.
    let problem = expectProblem(
      await browser.post('/auth/password/change-required', { newPassword: 'Senha@123456789' }),
      422,
      'auth.password_too_common',
    );
    expect(problem.errors?.[0]?.path).toBe('newPassword');
    expectProblem(
      await browser.post('/auth/password/change-required', { newPassword: net.admin.temporaryPassword }),
      422,
      'auth.password_reused',
    );
    problem = expectProblem(
      await browser.post('/auth/password/change-required', { newPassword: 'curta' }),
      400,
      'validation_failed',
    );
    expect(problem.errors?.[0]?.path).toBe('newPassword');
    const preAuthToken = browser.cookies.get(SESSION);
    res = await browser.post('/auth/password/change-required', { newPassword: PASSWORDS.adminNew });
    expectStatus(res, 200);
    expect(res.body).toEqual({ status: 'mfa_enrollment_required' });
    expect(browser.cookies.get(SESSION)).not.toBe(preAuthToken); // token renovado a cada passo

    // O token anterior deixa de valer.
    const stale = browser.clone();
    stale.cookies.set(SESSION, preAuthToken!);
    expectProblem(await stale.get('/me'), 401, 'auth.unauthenticated');

    // 3) Cadastro do MFA (administrador: obrigatório).
    expectProblem(await browser.get('/me'), 403, 'auth.mfa_enrollment_required');
    res = await browser.post('/auth/mfa/enroll');
    expectStatus(res, 200);
    const enrolled = MfaEnrollResponseSchema.parse(res.body);
    expect(enrolled.otpauthUri).toContain('issuer=Sa%C3%BAde%20Livre');
    expect(Object.keys(res.body as object).sort()).toEqual(['otpauthUri', 'secret']);
    expectProblem(await browser.post('/auth/mfa/enroll/confirm', { code: '000000' }), 401, 'auth.mfa_invalid');
    t.clock.advance(31_000);
    res = await browser.post('/auth/mfa/enroll/confirm', { code: totpCode(enrolled.secret, t.clock) });
    expectStatus(res, 200);
    const confirmed = MfaEnrollConfirmResponseSchema.parse(res.body);
    expect(confirmed.status).toBe('authenticated');
    expect(new Set(confirmed.recoveryCodes).size).toBe(10);
    expect(browser.cookies.has(DEVICE)).toBe(true); // "lembrar este dispositivo" é o padrão
    const deviceCookie = setCookies(res).find((c) => c.startsWith(`${DEVICE}=`))!;
    expect(deviceCookie).toMatch(/; HttpOnly/);
    expect(deviceCookie).toMatch(/; SameSite=Lax/);

    // 4) Sessão completa: contexto conforme o contrato.
    res = await browser.get('/me');
    expectStatus(res, 200);
    const context = SessionContextSchema.parse(res.body);
    expect(context.user).toMatchObject({
      id: net.admin.id,
      email: 'admin@rede-demo.test',
      mfaEnrolled: true,
      mfaRequired: true,
      mustChangePassword: false,
      roleLabel: 'Administrador da rede',
    });
    expect(context.units.map((u) => u.code).sort()).toEqual(['FOR-01', 'MCZ-01', 'REC-01', 'SSA-01']);
    expect(context.permissions).toContain('admin.units.manage');
    expect(new Date(context.session.idleExpiresAt).getTime()).toBe(t.clock.now().getTime() + 30 * MINUTE);
    expectProblem(await browser.post('/auth/mfa/enroll'), 409, 'auth.mfa_already_enrolled');
    expectProblem(await browser.post('/auth/mfa/verify', { code: '123456' }), 403, 'access.forbidden');

    // 5) Logout: a sessão acaba, o dispositivo confiável continua.
    res = await browser.post('/auth/logout');
    expectStatus(res, 204);
    expect(browser.cookies.has(SESSION)).toBe(false);
    expect(browser.cookies.has(DEVICE)).toBe(true);
    expectProblem(await browser.get('/me'), 401, 'auth.unauthenticated');

    // 6) Outro computador (sem o cookie do dispositivo): MFA pedido; sem "lembrar", nada é gravado.
    const other = new TestBrowser(t);
    res = await other.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
    expect(res.body).toEqual({ status: 'mfa_required' });
    t.clock.advance(31_000);
    const devicesBefore = await inTenant(owner, net.tenantId, (tx) => tx.trustedDevice.count());
    res = await other.post('/auth/mfa/verify', { code: totpCode(enrolled.secret, t.clock), rememberDevice: false });
    expect(res.body).toEqual({ status: 'authenticated' });
    expect(other.cookies.has(DEVICE)).toBe(false);
    expect(setCookies(res).some((c) => c.startsWith(`${DEVICE}=`))).toBe(false);
    expect(await inTenant(owner, net.tenantId, (tx) => tx.trustedDevice.count())).toBe(devicesBefore);

    // 7) Mesmo navegador do cadastro, 3 h 59 min depois: o dispositivo confiável dispensa o MFA.
    t.clock.advance(3 * HOUR + 59 * MINUTE);
    res = await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
    expect(res.body).toEqual({ status: 'authenticated' });
    expect((await auditActions()).filter((a) => a === 'auth.mfa_trusted_device_used')).toHaveLength(1);
    await browser.post('/auth/logout');

    // 8) Janela deslizante: o último uso foi renovado; mais 3 h 59 min ainda dispensa.
    t.clock.advance(3 * HOUR + 59 * MINUTE);
    res = await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
    expect(res.body).toEqual({ status: 'authenticated' });
    await browser.post('/auth/logout');

    // 9) Mais de 4 h sem uso: o MFA volta a ser pedido.
    t.clock.advance(4 * HOUR + MINUTE);
    res = await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
    expect(res.body).toEqual({ status: 'mfa_required' });

    // Código de recuperação: vale uma vez.
    res = await browser.post('/auth/mfa/verify', { recoveryCode: confirmed.recoveryCodes[0]!.toLowerCase() });
    expect(res.body).toEqual({ status: 'authenticated' });
    await browser.post('/auth/logout');
    const again = new TestBrowser(t);
    await again.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
    problem = expectProblem(
      await again.post('/auth/mfa/verify', { recoveryCode: confirmed.recoveryCodes[0] }),
      401,
      'auth.mfa_invalid',
    );
    expect(problem.errors?.[0]?.path).toBe('recoveryCode');

    // Auditoria do fluxo (sem segredos em `changes`).
    const actions = await auditActions();
    for (const action of [
      'auth.password_changed',
      'auth.mfa_enrolled',
      'auth.login_succeeded',
      'auth.logout',
      'auth.mfa_verified',
      'auth.recovery_code_used',
      'auth.mfa_failed',
    ]) {
      expect(actions, action).toContain(action);
    }
    const events = await inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany());
    const dump = JSON.stringify(events);
    for (const secret of [
      net.admin.temporaryPassword,
      PASSWORDS.adminNew,
      enrolled.secret,
      ...confirmed.recoveryCodes,
      ...[...browser.cookies.values()],
    ]) {
      expect(dump).not.toContain(secret);
    }
    expect(events.every((e) => e.ipHint === null || /^\d+\.\d+\.x\.x$/.test(e.ipHint))).toBe(true);

    // Nenhuma resposta vaza hash, segredo cifrado, contadores ou tokens no corpo.
    const tokens = [...browser.cookies.values(), ...other.cookies.values(), preAuthToken!];
    for (const { route, res: response } of [...browser.responses, ...other.responses, ...again.responses]) {
      const body = JSON.stringify(response.body ?? '');
      for (const text of [...FORBIDDEN_IN_BODIES, ...tokens, net.admin.temporaryPassword, PASSWORDS.adminNew]) {
        expect(body, route).not.toContain(text);
      }
      if (route !== 'POST /auth/mfa/enroll') expect(body, route).not.toContain(enrolled.secret);
      if (route !== 'POST /auth/mfa/enroll/confirm') {
        for (const code of confirmed.recoveryCodes) expect(body, route).not.toContain(code);
      }
    }
  });

  it('o dispositivo confiável é renovado a cada requisição autenticada (janela deslizante)', async () => {
    const browser = new TestBrowser(t);
    const { secret } = await signIn(browser, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    expect(secret).toBeDefined();
    await browser.post('/auth/logout');

    // Login com o dispositivo e uso contínuo por 5 h (requisições a cada 25 min).
    t.clock.advance(HOUR);
    expect((await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew })).body).toEqual({
      status: 'authenticated',
    });
    for (let i = 0; i < 12; i += 1) {
      t.clock.advance(25 * MINUTE);
      expectStatus(await browser.get('/me'), 200);
    }
    await browser.post('/auth/logout');
    // 5 h depois do último login, mas a 1 min do último uso: sem MFA.
    t.clock.advance(MINUTE);
    expect((await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew })).body).toEqual({
      status: 'authenticated',
    });
    const list = await browser.get('/me/trusted-devices');
    expect((list.body as { items: { current: boolean }[] }).items).toEqual([
      expect.objectContaining({ current: true }),
    ]);
  });

  it('teto absoluto de 7 dias: mesmo em uso, o dispositivo confiável expira', async () => {
    // Janela de 24 h para chegar aos 7 dias com poucos logins.
    await inTenant(owner, net.tenantId, (tx) =>
      tx.tenant.update({ where: { id: net.tenantId }, data: { mfaReauthIdleHours: 24 } }),
    );
    const browser = new TestBrowser(t);
    await signIn(browser, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    await browser.post('/auth/logout');
    for (let day = 1; day <= 7; day += 1) {
      t.clock.advance(23 * HOUR); // até 161 h: dentro do teto de 168 h
      const res = await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
      expect(res.body, `login ${day}`).toEqual({ status: 'authenticated' });
      await browser.post('/auth/logout');
    }
    t.clock.advance(23 * HOUR); // 184 h: último uso há 23 h, mas passou do teto
    const res = await browser.post('/auth/login', { email: net.admin.email, password: PASSWORDS.adminNew });
    expect(res.body).toEqual({ status: 'mfa_required' });
  });

  it('usuário sem papel sensível entra direto; MFA opcional pode ser ativado em Meu perfil', async () => {
    const browser = new TestBrowser(t);
    let res = await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expect(res.body).toEqual({ status: 'authenticated' });
    res = await browser.get('/me');
    const context = SessionContextSchema.parse(res.body);
    expect(context.user).toMatchObject({ mfaEnrolled: false, mfaRequired: false, roleLabel: 'Recepção' });
    expect(context.units.map((u) => u.code)).toEqual(['MCZ-01']);
    expect(context.permissions).not.toContain('admin.users.manage');

    // Ativação opcional com sessão completa: exige a senha atual (S2); token renovado, recuperação gerada.
    const before = browser.cookies.get(SESSION);
    expectProblem(await browser.post('/auth/mfa/enroll'), 403, 'auth.password_confirmation_required');
    res = await browser.post('/auth/mfa/enroll', { currentPassword: net.reception.password });
    const { secret } = MfaEnrollResponseSchema.parse(res.body);
    t.clock.advance(31_000);
    res = await browser.post('/auth/mfa/enroll/confirm', { code: totpCode(secret, t.clock), rememberDevice: false });
    expect(MfaEnrollConfirmResponseSchema.parse(res.body).status).toBe('authenticated');
    expect(browser.cookies.get(SESSION)).not.toBe(before);
    expect(browser.cookies.has(DEVICE)).toBe(false);
    expect(SessionContextSchema.parse((await browser.get('/me')).body).user.mfaEnrolled).toBe(true);

    // Com MFA ativado, o próximo login pede o código (e o mesmo código não vale duas vezes).
    await browser.post('/auth/logout');
    res = await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expect(res.body).toEqual({ status: 'mfa_required' });
    t.clock.advance(31_000);
    const code = totpCode(secret, t.clock);
    expect((await browser.post('/auth/mfa/verify', { code, rememberDevice: false })).body).toEqual({
      status: 'authenticated',
    });
    await browser.post('/auth/logout');
    await browser.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expectProblem(await browser.post('/auth/mfa/verify', { code }), 401, 'auth.mfa_invalid');
  });

  it('MFA cadastrado é pedido ANTES da troca de uma nova senha provisória', async () => {
    const browser = new TestBrowser(t);
    const { secret } = await signIn(browser, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
      rememberDevice: false,
    });
    // O administrador recebe outra senha provisória (o reset pelo painel chega na C-03).
    // Senha provisória gerada como o sistema gera (nada fixo no código).
    const temporary = generateTemporaryPassword();
    const temporaryHash = await hashPassword(temporary);
    await inTenant(owner, net.tenantId, async (tx) => {
      await tx.user.update({
        where: { id: net.admin.id },
        data: {
          passwordHash: temporaryHash,
          mustChangePassword: true,
          temporaryPasswordExpiresAt: new Date(t.clock.now().getTime() + 72 * HOUR),
        },
      });
    });
    const fresh = new TestBrowser(t);
    let res = await fresh.post('/auth/login', { email: net.admin.email, password: temporary });
    expect(res.body).toEqual({ status: 'mfa_required' });
    expectProblem(
      await fresh.post('/auth/password/change-required', { newPassword: PASSWORDS.adminNewer }),
      403,
      'auth.mfa_required',
    );
    t.clock.advance(31_000);
    res = await fresh.post('/auth/mfa/verify', { code: totpCode(secret!, t.clock) });
    expect(res.body).toEqual({ status: 'password_change_required' });
    expect(fresh.cookies.has(DEVICE)).toBe(true);
    res = await fresh.post('/auth/password/change-required', { newPassword: PASSWORDS.adminNewer });
    expect(res.body).toEqual({ status: 'authenticated' });
    // O dispositivo lembrado neste mesmo login sobrevive à troca (os demais são revogados).
    const devices = await inTenant(owner, net.tenantId, (tx) =>
      tx.trustedDevice.findMany({ where: { userId: net.admin.id, revokedAt: null } }),
    );
    expect(devices).toHaveLength(1);
  });

  it('senha provisória vencida (72 h) só é informada depois de a senha conferir', async () => {
    t.clock.advance(72 * HOUR + MINUTE);
    const browser = new TestBrowser(t);
    expectProblem(
      await browser.post('/auth/login', { email: net.admin.email, password: 'Senha-errada-qualquer-1' }),
      401,
      'auth.invalid_credentials',
    );
    expectProblem(
      await browser.post('/auth/login', { email: net.admin.email, password: net.admin.temporaryPassword }),
      401,
      'auth.temporary_password_expired',
    );
    expect(browser.cookies.has(SESSION)).toBe(false);
  });

  it('o cookie de dispositivo confiável é preso ao usuário: não dispensa o MFA de outra pessoa', async () => {
    // A recepcionista ativa o MFA opcional sem lembrar o dispositivo.
    const reception = new TestBrowser(t);
    await reception.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    const { secret } = MfaEnrollResponseSchema.parse(
      (await reception.post('/auth/mfa/enroll', { currentPassword: net.reception.password })).body,
    );
    t.clock.advance(31_000);
    await reception.post('/auth/mfa/enroll/confirm', { code: totpCode(secret, t.clock), rememberDevice: false });

    // O administrador lembra este computador.
    const shared = new TestBrowser(t);
    await signIn(shared, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    await shared.post('/auth/logout');
    expect(shared.cookies.has(DEVICE)).toBe(true);

    // No mesmo computador, a recepcionista ainda precisa do código.
    const res = await shared.post('/auth/login', { email: net.reception.email, password: net.reception.password });
    expect(res.body).toEqual({ status: 'mfa_required' });
  });

  it('código de recuperação é preso ao titular: o de outro usuário do mesmo tenant não cumpre o MFA', async () => {
    // O hash do código não leva o usuário: a barreira é o filtro pelo titular da sessão.
    const admin = await signIn(new TestBrowser(t), t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    const manager = await signIn(new TestBrowser(t), t.clock, {
      email: net.manager.email,
      password: net.manager.password,
    });
    expect(admin.recoveryCodes).toHaveLength(10);
    expect(manager.recoveryCodes).toHaveLength(10);

    // Quem sabe a senha do gerente tenta passar pelo MFA dele com um código do administrador.
    const browser = new TestBrowser(t);
    const login = await browser.post('/auth/login', { email: net.manager.email, password: net.manager.password });
    expect(login.body).toEqual({ status: 'mfa_required' });
    for (const recoveryCode of [admin.recoveryCodes![0]!, admin.recoveryCodes![1]!.toLowerCase()]) {
      const problem = expectProblem(await browser.post('/auth/mfa/verify', { recoveryCode }), 401, 'auth.mfa_invalid');
      expect(problem.errors?.[0]?.path).toBe('recoveryCode');
    }
    expectProblem(await browser.get('/me'), 403, 'auth.mfa_required');
    const state = await inTenant(owner, net.tenantId, async (tx) => ({
      adminUnused: await tx.mfaRecoveryCode.count({ where: { userId: net.admin.id, usedAt: null } }),
      managerUnused: await tx.mfaRecoveryCode.count({ where: { userId: net.manager.id, usedAt: null } }),
      failedAttempts: Object.fromEntries(
        (
          await tx.user.findMany({
            where: { id: { in: [net.admin.id, net.manager.id] } },
            select: { id: true, mfaFailedAttempts: true },
          })
        ).map((u) => [u.id === net.admin.id ? 'admin' : 'manager', u.mfaFailedAttempts]),
      ),
    }));
    // Os códigos do administrador continuam intactos e as falhas contam para o titular da sessão.
    expect(state).toEqual({ adminUnused: 10, managerUnused: 10, failedAttempts: { admin: 0, manager: 2 } });

    // Controle positivo: o código do próprio gerente passa.
    const ok = await browser.post('/auth/mfa/verify', { recoveryCode: manager.recoveryCodes![0] });
    expect(ok.body).toEqual({ status: 'authenticated' });
  });
});
