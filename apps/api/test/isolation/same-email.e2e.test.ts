import type { SessionContext, User } from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/core/auth/passwords.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { buildBootstrapPlan } from '../../src/scripts/bootstrap/bootstrap-plan.js';
import { createTenant, reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import { startClosing } from '../../src/scripts/platform/tenant-close.js';
import { signInAdmin } from '../support/admin.js';
import { type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  totpCode,
  TestBrowser,
  type TestApp,
} from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';

// M15b (decisão M15-2; ADR-0008 revisto e ADR-0028): o mesmo e-mail em TRÊS redes, com senhas diferentes. A pessoa
// escolhe a rede depois da senha; quem não sabe a senha não descobre em quais redes o e-mail existe.

const OPERATOR = 'Operador Fictício da Plataforma';
const SHARED = 'pessoa.multirrede@exemplo.test';
const P1 = 'Senha da pessoa nas redes A e B 2026';
const P2 = 'Outra senha só da rede C 2026';
const WRONG = 'Senha errada de propósito 2026';
const CHOICE_COOKIE = 'sl_login_choice';

interface Rede {
  readonly tenantId: string;
  readonly name: string;
  readonly slug: string;
  readonly userId: string;
}

interface LoginBody {
  status: string;
  tenants?: { id: string; name: string }[];
}

describe('o mesmo e-mail em três redes (M15b)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let A: Rede;
  let B: Rede;
  let C: Rede;

  const plan = (n: string, cnpj: string) =>
    buildBootstrapPlan({
      tenantName: `Rede ${n} Fictícia`,
      cnpj,
      corporateName: `Rede ${n} Vacinas Ltda`,
      unitName: `Unidade ${n} Centro`,
      unitCode: `${n.toLowerCase()}-01`,
      unitCity: 'Arapiraca',
      unitUf: 'al',
      adminEmail: `admin@rede-${n.toLowerCase()}.test`,
    });

  /** Conta com senha definitiva e o papel da recepção (sem MFA obrigatório) na primeira unidade. */
  const addShared = async (tenantId: string, password: string, name: string): Promise<string> => {
    const passwordHash = await hashPassword(password);
    return runInTenantTransaction(owner, { tenantId }, async (tx) => {
      const role = await tx.role.findFirstOrThrow({
        where: { tenantId, systemKey: 'reception' },
        select: { id: true },
      });
      const unit = await tx.unit.findFirstOrThrow({
        where: { tenantId },
        orderBy: { code: 'asc' },
        select: { id: true },
      });
      const user = await tx.user.create({
        data: { tenantId, email: SHARED, name, passwordHash, mustChangePassword: false },
        select: { id: true },
      });
      await tx.membership.create({ data: { tenantId, userId: user.id, roleId: role.id, unitId: unit.id } });
      return user.id;
    });
  };
  const rede = async (tenantId: string, userId: string): Promise<Rede> => {
    const [row] = await owner.$queryRaw<{ name: string; slug: string }[]>`
      SELECT name, slug FROM tenants WHERE id = ${tenantId}::uuid`;
    return { tenantId, userId, name: row!.name, slug: row!.slug };
  };
  const loginAs = async (password: string, browser = new TestBrowser(t)) => {
    const res = await browser.post('/auth/login', { email: SHARED, password });
    return { browser, res, body: res.body as LoginBody };
  };
  const me = async (browser: TestBrowser) => {
    const res = await browser.get('/me');
    expectStatus(res, 200);
    return res.body as SessionContext;
  };
  const auditCount = (tenantId: string, action: string) =>
    runInTenantTransaction(owner, { tenantId }, (tx) =>
      tx.auditEvent.count({ where: { tenantId, action, entityType: 'user' } }),
    );

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    net = await seedNetwork(owner);
    const b = await createTenant(owner, plan('B', '11.444.777/0001-61'), { operator: OPERATOR });
    const c = await createTenant(owner, plan('C', '11.222.333/0001-81'), { operator: OPERATOR });
    A = await rede(net.tenantId, await addShared(net.tenantId, P1, 'Pessoa Multirrede em A'));
    B = await rede(b.tenant.id, await addShared(b.tenant.id, P1, 'Pessoa Multirrede em B'));
    C = await rede(c.tenant.id, await addShared(c.tenant.id, P2, 'Pessoa Multirrede em C'));
  });

  afterAll(async () => {
    await t?.close();
    await owner?.$disconnect();
  });

  it('a senha das redes A e B pede a escolha só entre elas; escolher abre a sessão só naquela rede', async () => {
    const { browser, res, body } = await loginAs(P1);
    expectStatus(res, 200);
    expect(body.status).toBe('tenant_selection_required');
    expect(body.tenants).toEqual(
      [A, B].map((r) => ({ id: r.tenantId, name: r.name })).sort((x, y) => x.name.localeCompare(y.name, 'pt-BR')),
    );
    // A rede C (outra senha) não aparece; nada de sessão antes da escolha.
    expect(JSON.stringify(body)).not.toContain(C.tenantId);
    expect(browser.cookies.has('sl_session')).toBe(false);
    expect(browser.cookies.has(CHOICE_COOKIE)).toBe(true);
    expectProblem(await browser.get('/me'), 401, 'auth.unauthenticated');
    const saved = browser.cookies.get(CHOICE_COOKIE)!;

    // A rede C não está na escolha: recusada como escolha vencida (sem dizer por quê).
    expectProblem(await browser.post('/auth/login/tenant', { tenantId: C.tenantId }), 401, 'auth.login_choice_expired');

    const chosen = await browser.post('/auth/login/tenant', { tenantId: A.tenantId });
    expectStatus(chosen, 200);
    expect(chosen.body).toEqual({ status: 'authenticated' });
    expect(browser.cookies.has(CHOICE_COOKIE)).toBe(false);
    const ctx = await me(browser);
    expect(ctx.tenant.id).toBe(A.tenantId);
    expect(ctx.user.id).toBe(A.userId);

    // Escolha adulterada ou de outro navegador (sem o cookie): recusada.
    const other = new TestBrowser(t);
    expectProblem(await other.post('/auth/login/tenant', { tenantId: B.tenantId }), 401, 'auth.login_choice_expired');
    other.cookies.set(CHOICE_COOKIE, `${saved.slice(0, -4)}AAAA`);
    expectProblem(await other.post('/auth/login/tenant', { tenantId: B.tenantId }), 401, 'auth.login_choice_expired');
    expectProblem(await other.post('/auth/login/tenant', { tenantId: 'x' }), 400, 'validation_failed');

    // Depois de 2 minutos, a escolha vence.
    const late = await loginAs(P1);
    t.clock.advance(121_000);
    expectProblem(
      await late.browser.post('/auth/login/tenant', { tenantId: B.tenantId }),
      401,
      'auth.login_choice_expired',
    );

    // A auditoria de cada rede registra a senha conferida com a escolha pendente (S5) e, em A, a entrada.
    expect(await auditCount(A.tenantId, 'auth.password_verified')).toBeGreaterThanOrEqual(1);
    expect(await auditCount(B.tenantId, 'auth.password_verified')).toBeGreaterThanOrEqual(1);
    expect(await auditCount(C.tenantId, 'auth.password_verified')).toBe(0);
    expect(await auditCount(A.tenantId, 'auth.login_succeeded')).toBe(1);
  });

  it('a senha só da rede C entra direto nela, sem escolha', async () => {
    const { browser, body } = await loginAs(P2);
    expect(body).toEqual({ status: 'authenticated' });
    const ctx = await me(browser);
    expect(ctx.tenant.id).toBe(C.tenantId);
    expect(ctx.user.id).toBe(C.userId);
  });

  it('senha errada responde igual a um e-mail inexistente, e cada rede vê a falha da própria conta', async () => {
    const before = await Promise.all([A, B, C].map((r) => auditCount(r.tenantId, 'auth.login_failed')));
    const wrong = await loginAs(WRONG);
    const nobody = await new TestBrowser(t).post('/auth/login', {
      email: 'ninguem.multirrede@exemplo.test',
      password: WRONG,
    });
    expectProblem(wrong.res, 401, 'auth.invalid_credentials');
    expect(wrong.res.status).toBe(nobody.status);
    expect(wrong.res.body).toEqual(nobody.body);
    expect(wrong.res.headers['content-type']).toBe(nobody.headers['content-type']);
    expect(wrong.browser.cookies.has(CHOICE_COOKIE)).toBe(false);
    const after = await Promise.all([A, B, C].map((r) => auditCount(r.tenantId, 'auth.login_failed')));
    expect(after.map((n, i) => n - before[i]!)).toEqual([1, 1, 1]);
  });

  it('o administrador de uma rede cadastra e muda para um e-mail que existe em outra, sem descobrir nada', async () => {
    const admin = await signInAdmin(t, net);
    const [role] = await runInTenantTransaction(owner, { tenantId: A.tenantId }, (tx) =>
      tx.role.findMany({ where: { tenantId: A.tenantId, systemKey: 'cashier' }, select: { id: true } }),
    );
    const body = (email: string) => ({
      name: 'Pessoa Cadastrada Fictícia',
      email,
      memberships: [{ roleId: role!.id, unitId: net.reception.unitId }],
    });
    // O e-mail do administrador da rede C: aceito como qualquer e-mail novo.
    const created = await admin.post('/users', body('admin@rede-c.test'));
    expectStatus(created, 201);
    // Dentro da mesma rede, o e-mail continua único.
    expectProblem(await admin.post('/users', body('ADMIN@rede-c.test')), 409, 'identity.email_duplicate');
    expectProblem(await admin.post('/users', body(SHARED)), 409, 'identity.email_duplicate');
    // Mudar o e-mail para um que só existe na rede B: aceito.
    const userId = (created.body as { user: User }).user.id;
    expectStatus(await admin.patch(`/users/${userId}`, { email: 'admin@rede-b.test' }), 200);
  });

  it('cada rede com o próprio MFA: o dispositivo confiável de uma não vale na outra', async () => {
    for (const r of [A, B]) {
      await runInTenantTransaction(owner, { tenantId: r.tenantId }, (tx) =>
        tx.tenant.update({ where: { id: r.tenantId }, data: { mfaRequiredForAll: true } }),
      );
    }
    const browser = new TestBrowser(t);
    await loginAs(P1, browser);
    const inA = await browser.post('/auth/login/tenant', { tenantId: A.tenantId });
    expect(inA.body).toEqual({ status: 'mfa_enrollment_required' });
    const enroll = await browser.post('/auth/mfa/enroll');
    const secret = (enroll.body as { secret: string }).secret;
    t.clock.advance(31_000);
    const confirmed = await browser.post('/auth/mfa/enroll/confirm', {
      code: totpCode(secret, t.clock),
      rememberDevice: true,
    });
    expectStatus(confirmed, 200);
    expect((await me(browser)).tenant.id).toBe(A.tenantId);
    expectStatus(await browser.post('/auth/logout'), 204);

    // O dispositivo confiável é da conta de A: em B, o MFA de B continua pedido.
    await loginAs(P1, browser);
    expect((await browser.post('/auth/login/tenant', { tenantId: B.tenantId })).body).toEqual({
      status: 'mfa_enrollment_required',
    });
    // De volta a A, o dispositivo confiável de A dispensa o código.
    await loginAs(P1, browser);
    expect((await browser.post('/auth/login/tenant', { tenantId: A.tenantId })).body).toEqual({
      status: 'authenticated',
    });
    expect((await me(browser)).user.id).toBe(A.userId);
  });

  it('rede suspensa entre as escolhidas: só ela recusa, depois da escolha', async () => {
    await suspendTenant(owner, { slug: B.slug, reason: 'Teste fictício de suspensão', operator: OPERATOR });
    const first = await loginAs(P1);
    expect(first.body.status).toBe('tenant_selection_required');
    expectProblem(
      await first.browser.post('/auth/login/tenant', { tenantId: B.tenantId }),
      403,
      'auth.tenant_suspended',
    );
  });

  it('a rede em encerramento ou no lacre não entra na escolha nem recebe registro do login nas outras (ADR-0034, C1)', async () => {
    /** Tudo o que a rede B guarda do login: a auditoria, as sessões e as tentativas da conta. */
    const traceOfB = () =>
      runInTenantTransaction(owner, { tenantId: B.tenantId }, async (tx) => ({
        audits: await tx.auditEvent.count({ where: { tenantId: B.tenantId } }),
        sessions: await tx.session.count({ where: { tenantId: B.tenantId } }),
        user: await tx.user.findUniqueOrThrow({
          where: { id: B.userId },
          select: { failedAttempts: true, lastFailedAt: true, lastLoginAt: true },
        }),
      }));
    const statusOfB = async () => {
      const [row] = await owner.$queryRaw<
        { status: string; suspended_at: Date | null; closing_started_at: Date | null }[]
      >`SELECT status, suspended_at, closing_started_at FROM tenants WHERE id = ${B.tenantId}::uuid`;
      return row!;
    };

    // B (suspensa no teste anterior) entra em encerramento: a conta compartilhada lá é da recepção, sem a permissão
    // da exportação final. B sai da escolha: a senha de A e B entra direto em A, e nada é gravado em B.
    const suspendedAt = (await statusOfB()).suspended_at;
    expect(suspendedAt).not.toBeNull();
    await startClosing(owner, { slug: B.slug, operator: OPERATOR });
    const before = await traceOfB();
    const sessionsOfA = () =>
      runInTenantTransaction(owner, { tenantId: A.tenantId }, (tx) =>
        tx.session.count({ where: { userId: A.userId } }),
      );
    const inA = await sessionsOfA();
    const closing = await loginAs(P1);
    // A conta de A já tem o MFA (o teste anterior ligou o MFA para todos em A): o código é o próximo passo, em A.
    expect(closing.body).toEqual({ status: 'mfa_required' });
    expect(closing.browser.cookies.has(CHOICE_COOKIE)).toBe(false);
    expect(await sessionsOfA()).toBe(inA + 1);
    expect(await traceOfB()).toEqual(before);

    // Cancelar o encerramento de uma rede que estava suspensa a devolve suspensa, com a data de antes (C8).
    expect(await reactivateTenant(owner, { slug: B.slug, operator: OPERATOR })).toMatchObject({
      canceledClosing: true,
      restoredSuspension: true,
      unsealed: false,
    });
    expect(await statusOfB()).toEqual({ status: 'inactive', suspended_at: suspendedAt, closing_started_at: null });

    // De novo em encerramento e já no lacre (a marca que o tenant-close grava antes da comparação): a busca do login
    // não acha a conta de B. A senha de A e B entra direto em A, a senha errada só conta em A e C, e B fica intacta,
    // como fica depois do lacre (a eliminação não encontra registro novo).
    await startClosing(owner, { slug: B.slug, operator: OPERATOR });
    await runInTenantTransaction(
      owner,
      { tenantId: B.tenantId },
      (tx) => tx.$executeRaw`UPDATE tenants SET sealing_started_at = clock_timestamp() WHERE id = ${B.tenantId}::uuid`,
    );
    const sealing = await traceOfB();
    const direct = await loginAs(P1);
    expect(direct.body).toEqual({ status: 'mfa_required' });
    expect(await sessionsOfA()).toBe(inA + 2);
    const failedBefore = await Promise.all([A, C].map((r) => auditCount(r.tenantId, 'auth.login_failed')));
    expectProblem((await loginAs(WRONG)).res, 401, 'auth.invalid_credentials');
    const failedAfter = await Promise.all([A, C].map((r) => auditCount(r.tenantId, 'auth.login_failed')));
    expect(failedAfter.map((n, i) => n - failedBefore[i]!)).toEqual([1, 1]);
    expect(await traceOfB()).toEqual(sealing);
    const [found] = await owner.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM auth_find_users_by_email(${SHARED}) WHERE tenant_id = ${B.tenantId}::uuid`;
    expect(found!.n).toBe(0);
  });

  it('contadores por e-mail e origem: 10 falhas trancam a origem para o e-mail em todas as redes', async () => {
    const browser = new TestBrowser(t);
    for (let i = 0; i < 9; i++) {
      expectProblem(
        await browser.post('/auth/login', { email: SHARED, password: WRONG }),
        401,
        'auth.invalid_credentials',
      );
    }
    // A 10ª falha já tranca a origem (M01 2.4.6).
    expectProblem(await browser.post('/auth/login', { email: SHARED, password: WRONG }), 423, 'auth.account_locked');
    // Da mesma origem, nem a senha certa de C entra; de outra origem, entra.
    expectProblem(await browser.post('/auth/login', { email: SHARED, password: P2 }), 423, 'auth.account_locked');
    const elsewhere = await loginAs(P2);
    expect(elsewhere.body).toEqual({ status: 'authenticated' });
  });
});
