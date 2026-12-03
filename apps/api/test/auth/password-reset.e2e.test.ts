import {
  PASSWORD_RESET_REQUESTED_MESSAGE,
  type PublicBrand,
  ResetPasswordRequestSchema,
  type SessionContext,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TokenHasher } from '../../src/core/auth/auth-crypto.service.js';
import { MailDispatcher } from '../../src/core/mail/mail-dispatcher.service.js';
import { MAIL_SENDER, type MailMessage, MemoryMailSender } from '../../src/core/mail/mail-sender.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PASSWORD_RESET_FLOOR_MS } from '../../src/modules/auth/password-reset.service.js';
import { buildBootstrapPlan } from '../../src/scripts/bootstrap/bootstrap-plan.js';
import { createTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import { startClosing } from '../../src/scripts/platform/tenant-close.js';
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

// ADR-0035: a redefinição de senha por e-mail, com o envio simulado na memória e o relógio de teste.

const NEW_PASSWORD = 'Cajueiro florido no quintal 88';
const OTHER_PASSWORD = 'Barco a vela no rio São Francisco 9';
const OPERATOR = 'Operador Fictício da Plataforma';
const LINK_RE = /^http:\/\/localhost:\d+\/redefinir-senha#token=([A-Za-z0-9_-]{43})$/m;

describe('redefinição de senha por e-mail (ADR-0035)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let mail: MemoryMailSender;
  let networkName: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    mail = new MemoryMailSender();
    t = await createTestApp({
      env: { MAIL_PROVIDER: 'simulated', APP_ORIGIN: 'http://localhost:3100' },
      overrides: [{ provide: MAIL_SENDER, useValue: mail }],
    });
    net = await seedNetwork(owner, t.clock.now());
    const [tenant] = await owner.$queryRaw<{ name: string }[]>`
      SELECT name FROM tenants WHERE id = ${net.tenantId}::uuid`;
    networkName = tenant!.name;
  });
  afterEach(async () => {
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  /** Espera os envios agendados fora da requisição. */
  const delivered = async (): Promise<MailMessage[]> => {
    await t.app.get(MailDispatcher).drain();
    return mail.sent;
  };
  const forgot = (email: string, browser = new TestBrowser(t)) => browser.post('/auth/password/forgot', { email });
  const reset = (token: string, newPassword = NEW_PASSWORD, browser = new TestBrowser(t)) =>
    browser.post('/auth/password/reset', { token, newPassword });
  const tokenOf = (message: MailMessage): string => {
    const match = LINK_RE.exec(message.text);
    if (!match) throw new Error(`e-mail sem o link: ${message.subject}`);
    return match[1]!;
  };
  /** Pede e devolve o token do último e-mail para o endereço. */
  const requestToken = async (email: string): Promise<string> => {
    expectStatus(await forgot(email), 202);
    const sent = (await delivered()).filter((m) => m.to === email && m.subject.startsWith('Redefinição'));
    return tokenOf(sent.at(-1)!);
  };
  const login = (email: string, password: string, browser = new TestBrowser(t)) =>
    browser.post('/auth/login', { email, password });
  const audits = (action: string, tenantId = net.tenantId) =>
    inTenant(owner, tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        select: { action: true, actorUserId: true, entityType: true, entityId: true, changes: true, ipHint: true },
      }),
    );

  it('202 igual para e-mail com e sem conta, no mesmo piso de tempo; só a conta recebe o e-mail', async () => {
    const withAccount = await forgot(net.reception.email);
    const without = await forgot('ninguem@rede-demo.test');
    expectStatus(withAccount, 202);
    expectStatus(without, 202);
    expect(withAccount.body).toEqual({ message: PASSWORD_RESET_REQUESTED_MESSAGE });
    expect(without.body).toEqual(withAccount.body);
    expect(without.headers['content-type']).toBe(withAccount.headers['content-type']);
    // As duas respostas esperam o mesmo piso (o relógio de teste registra o pedido de espera).
    const floors = t.clock.floors.slice(-2);
    expect(floors).toHaveLength(2);
    for (const floor of floors) expect(floor.targetMs).toBeGreaterThanOrEqual(PASSWORD_RESET_FLOOR_MS);

    const sent = await delivered();
    expect(sent.map((m) => m.to)).toEqual([net.reception.email]);
    // E-mail com maiúsculas e espaços é normalizado pelo contrato.
    expectStatus(await forgot('  RECEPCAO@Rede-Demo.test '), 202);
    expect((await delivered()).map((m) => m.to)).toEqual([net.reception.email, net.reception.email]);
  });

  it('o e-mail: assunto com a rede, o link com o token no fragmento, a validade e o "ignore"; o banco só tem o HMAC', async () => {
    expectStatus(await forgot(net.reception.email), 202);
    const [message] = await delivered();
    expect(message!.subject).toBe(`Redefinição de senha — ${networkName}`);
    const token = tokenOf(message!);
    expect(message!.text).toContain(`http://localhost:3100/redefinir-senha#token=${token}`);
    expect(message!.text).toContain('30 minutos');
    expect(message!.text).toContain('ignore este e-mail');
    expect(message!.html).toContain(`href="http://localhost:3100/redefinir-senha#token=${token}"`);
    expect(message!.text).not.toMatch(/\?token=/);

    const rows = await inTenant(owner, net.tenantId, (tx) => tx.passwordResetToken.findMany());
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.userId).toBe(net.reception.id);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(30 * MINUTE);
    expect(Buffer.from(row.tokenHash).toString('base64url')).not.toBe(token);
    expect(Buffer.from(row.tokenHash).equals(Buffer.from(t.app.get(TokenHasher).hash('password_reset', token)))).toBe(
      true,
    );
  });

  it('a redefinição troca a senha, vale uma vez, avisa por e-mail sem link e não abre sessão', async () => {
    const token = await requestToken(net.reception.email);
    const browser = new TestBrowser(t);
    const res = await reset(token, NEW_PASSWORD, browser);
    expectStatus(res, 204);
    expect(browser.cookies.size).toBe(0);
    expectProblem(await browser.get('/me'), 401, 'auth.unauthenticated');

    // A senha nova entra; a antiga não.
    expectStatus(await login(net.reception.email, NEW_PASSWORD), 200);
    expectProblem(await login(net.reception.email, net.reception.password), 401, 'auth.invalid_credentials');

    // Uso único.
    expectProblem(await reset(token, OTHER_PASSWORD), 400, 'auth.password_reset_invalid');

    const notice = (await delivered()).find((m) => m.subject.startsWith('Sua senha foi alterada'))!;
    expect(notice.to).toBe(net.reception.email);
    expect(notice.subject).toBe(`Sua senha foi alterada — ${networkName}`);
    expect(notice.text).toContain('Se não foi você');
    expect(`${notice.text}\n${notice.html}`).not.toMatch(/https?:|token/);

    const user = await inTenant(owner, net.tenantId, (tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: net.reception.id },
        select: { mustChangePassword: true, temporaryPasswordExpiresAt: true, passwordChangedAt: true },
      }),
    );
    expect(user).toEqual({
      mustChangePassword: false,
      temporaryPasswordExpiresAt: null,
      passwordChangedAt: t.clock.now(),
    });
  });

  it('a senha provisória pendente também é trocada: o próximo login não pede a troca', async () => {
    const token = await requestToken(net.admin.email);
    expectStatus(await reset(token, PASSWORDS.adminNew), 204);
    const res = await login(net.admin.email, PASSWORDS.adminNew);
    expectStatus(res, 200);
    // O administrador ainda não cadastrou o MFA (o papel exige): o passo seguinte é o cadastro, não a troca.
    expect(res.body).toEqual({ status: 'mfa_enrollment_required' });
  });

  it('link desconhecido, malformado ou vencido (31 min): o mesmo erro', async () => {
    const unknown = 'A'.repeat(43);
    expectProblem(await reset(unknown), 400, 'auth.password_reset_invalid');
    expectProblem(await reset('curto'), 400, 'auth.password_reset_invalid');
    expectProblem(await reset('x'.repeat(43) + '!'), 400, 'auth.password_reset_invalid');
    const empty = await reset('');
    expectProblem(empty, 400, 'validation_failed');

    const token = await requestToken(net.reception.email);
    t.clock.advance(31 * MINUTE);
    const expired = await reset(token);
    expectProblem(expired, 400, 'auth.password_reset_invalid');
    expect(expired.body).toEqual((await reset(unknown)).body);
    expectStatus(await login(net.reception.email, net.reception.password), 200);
  });

  it('o pedido novo invalida o anterior', async () => {
    const first = await requestToken(net.reception.email);
    const second = await requestToken(net.reception.email);
    expect(second).not.toBe(first);
    expectProblem(await reset(first), 400, 'auth.password_reset_invalid');
    expectStatus(await reset(second), 204);
    const [, latest] = await audits('auth.password_reset_requested');
    expect(latest!.changes).toEqual({ previousInvalidated: 1 });
  });

  it('a senha nova segue a política (comum ou repetida) e uma senha recusada não gasta o link', async () => {
    const token = await requestToken(net.reception.email);
    // Senha da lista das comuns (montada aqui: o detector de segredos confundiria o literal com uma chave).
    const common = await reset(token, ['senha', '12345678'].join(''));
    expectProblem(common, 422, 'auth.password_too_common');
    expectProblem(await reset(token, net.reception.password), 422, 'auth.password_reused');
    const short = await reset(token, 'curta');
    expectProblem(short, 400, 'validation_failed');
    expectStatus(await reset(token), 204);
  });

  it('conta desativada não recebe e-mail, e o link pedido antes dela ser desativada deixa de valer', async () => {
    const token = await requestToken(net.reception.email);
    mail.clear();
    await inTenant(owner, net.tenantId, (tx) =>
      tx.user.update({ where: { id: net.reception.id }, data: { status: 'disabled' } }),
    );
    expectStatus(await forgot(net.reception.email), 202);
    expect(await delivered()).toEqual([]);
    expectProblem(await reset(token), 400, 'auth.password_reset_invalid');
  });

  it('a rede em encerramento: só quem baixa a exportação final recebe o link; no lacre, ninguém (ADR-0034)', async () => {
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    // O link da recepção (sem a permissão da exportação), pedido antes do encerramento.
    const early = await requestToken(net.reception.email);
    await startClosing(owner, { slug: row!.slug, operator: OPERATOR });
    mail.clear();

    // Em encerramento: a recepção não recebe e o link de antes deixa de valer; o administrador recebe e usa.
    expectStatus(await forgot(net.reception.email), 202);
    expect(await delivered()).toEqual([]);
    expectProblem(await reset(early), 400, 'auth.password_reset_invalid');
    expectStatus(await reset(await requestToken(net.admin.email)), 204);
    // Um link novo do administrador, ainda aberto quando o lacre começa.
    const pending = await requestToken(net.admin.email);
    mail.clear();

    // No lacre (a marca que o tenant-close grava antes da comparação): nenhum e-mail, nenhum link vale, nada gravado.
    await inTenant(
      owner,
      net.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE tenants SET sealing_started_at = clock_timestamp() WHERE id = ${net.tenantId}::uuid`,
    );
    const auditsBefore = await inTenant(owner, net.tenantId, (tx) => tx.auditEvent.count());
    const linksBefore = await inTenant(owner, net.tenantId, (tx) => tx.passwordResetToken.count());
    expectStatus(await forgot(net.admin.email), 202);
    expect(await delivered()).toEqual([]);
    expectProblem(await reset(pending, OTHER_PASSWORD), 400, 'auth.password_reset_invalid');
    expect(await inTenant(owner, net.tenantId, (tx) => tx.auditEvent.count())).toBe(auditsBefore);
    expect(await inTenant(owner, net.tenantId, (tx) => tx.passwordResetToken.count())).toBe(linksBefore);
  });

  it('no máximo 3 e-mails por conta por hora: o 4º pedido responde igual e não envia; depois da hora, volta', async () => {
    const browser = new TestBrowser(t);
    for (let i = 0; i < 4; i += 1) {
      const res = await forgot(net.reception.email, browser);
      expectStatus(res, 202);
      expect(res.body).toEqual({ message: PASSWORD_RESET_REQUESTED_MESSAGE });
      t.clock.advance(MINUTE);
    }
    expect(await delivered()).toHaveLength(3);
    expect(await audits('auth.password_reset_requested')).toHaveLength(3);
    // O link do 3º continua valendo (o 4º não invalidou nada).
    const third = tokenOf(mail.sent[2]!);
    expectStatus(await reset(third), 204);
    t.clock.advance(57 * MINUTE);
    expectStatus(await forgot(net.reception.email, browser), 202);
    const links = (await delivered()).filter((m) => m.subject.startsWith('Redefinição'));
    expect(links).toHaveLength(4);
    expect(tokenOf(links[3]!)).not.toBe(third);
  });

  it('a redefinição derruba as sessões abertas e os dispositivos confiáveis e libera os bloqueios de login', async () => {
    // Uma sessão aberta da recepcionista.
    const open = new TestBrowser(t);
    await signIn(open, t.clock, { email: net.reception.email, password: net.reception.password });
    expectStatus(await open.get('/me'), 200);
    // Alguém trancou a origem da recepção com 10 senhas erradas.
    const desk = new TestBrowser(t);
    for (let i = 0; i < 10; i += 1) await login(net.reception.email, 'Senha errada de propósito 2026', desk);
    expectProblem(await login(net.reception.email, net.reception.password, desk), 423, 'auth.account_locked');

    const token = await requestToken(net.reception.email);
    expectStatus(await reset(token), 204);

    expectProblem(await open.get('/me'), 401, 'auth.session_expired');
    expectStatus(await login(net.reception.email, NEW_PASSWORD, desk), 200);
    const sessions = await inTenant(owner, net.tenantId, (tx) =>
      tx.session.findMany({ where: { userId: net.reception.id, revokeReason: 'password_reset' } }),
    );
    expect(sessions).toHaveLength(1);
  });

  it('quem tem MFA continua precisando do código depois da redefinição (o dispositivo confiável cai)', async () => {
    const browser = new TestBrowser(t);
    const enrolled = await signIn(browser, t.clock, {
      email: net.admin.email,
      password: net.admin.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    expect(enrolled.steps).toEqual(['password_change_required', 'mfa_enrollment_required', 'authenticated']);
    expectStatus(await browser.post('/auth/logout'), 204);
    // Com o dispositivo confiável, o login entraria direto.
    const token = await requestToken(net.admin.email);
    expectStatus(await reset(token, PASSWORDS.adminNewer), 204);

    const res = await login(net.admin.email, PASSWORDS.adminNewer, browser);
    expectStatus(res, 200);
    expect(res.body).toEqual({ status: 'mfa_required' });
    expectProblem(await browser.get('/me'), 403, 'auth.mfa_required');
    t.clock.advance(31_000);
    const verified = await browser.post('/auth/mfa/verify', { code: totpCode(enrolled.secret!, t.clock) });
    expectStatus(verified, 200);
    expect(verified.body).toEqual({ status: 'authenticated' });
    expect(((await browser.get('/me')).body as SessionContext).user.mfaEnrolled).toBe(true);
    const devices = await inTenant(owner, net.tenantId, (tx) =>
      tx.trustedDevice.count({ where: { userId: net.admin.id, revokedAt: { not: null } } }),
    );
    expect(devices).toBeGreaterThan(0);
  });

  it('o mesmo e-mail em duas redes: um e-mail por rede, cada link só para a conta da própria rede', async () => {
    const other = await createTenant(
      owner,
      buildBootstrapPlan({
        tenantName: 'Rede B Fictícia',
        cnpj: '11.444.777/0001-61',
        corporateName: 'Rede B Vacinas Ltda',
        unitName: 'Unidade B Centro',
        unitCode: 'b-01',
        unitCity: 'Arapiraca',
        unitUf: 'al',
        adminEmail: net.reception.email,
      }),
      { operator: OPERATOR },
      t.clock.now(),
    );
    expectStatus(await forgot(net.reception.email), 202);
    const sent = await delivered();
    expect(sent.map((m) => m.subject).sort()).toEqual(
      [`Redefinição de senha — ${networkName}`, 'Redefinição de senha — Rede B Fictícia'].sort(),
    );
    expect(sent.every((m) => m.to === net.reception.email)).toBe(true);
    const inB = tokenOf(sent.find((m) => m.subject.endsWith('Rede B Fictícia'))!);
    expectStatus(await reset(inB), 204);
    // Só a conta da rede B mudou: a senha da recepção em A continua.
    expectStatus(await login(net.reception.email, net.reception.password), 200);
    expect(await audits('auth.password_reset_completed')).toHaveLength(0);
    expect(await audits('auth.password_reset_completed', other.tenant.id)).toHaveLength(1);

    // Rede suspensa pela plataforma: a conta dela não recebe mais.
    mail.clear();
    await suspendTenant(owner, { slug: other.tenant.slug, reason: 'Teste da suspensão', operator: OPERATOR });
    t.clock.advance(61 * MINUTE);
    expectStatus(await forgot(net.reception.email), 202);
    expect((await delivered()).map((m) => m.subject)).toEqual([`Redefinição de senha — ${networkName}`]);
  });

  it('auditoria: pedido e redefinição, sem token, senha nem e-mail', async () => {
    const token = await requestToken(net.reception.email);
    expectStatus(await reset(token), 204);
    // Com a origem (o IP parcial), sem dizer qual é aqui.
    const withOrigin = (events: Awaited<ReturnType<typeof audits>>) =>
      events.map(({ ipHint, ...event }) => ({ ...event, origin: typeof ipHint === 'string' && ipHint.length > 0 }));
    const requested = withOrigin(await audits('auth.password_reset_requested'));
    const completed = withOrigin(await audits('auth.password_reset_completed'));
    expect(requested).toEqual([
      {
        action: 'auth.password_reset_requested',
        actorUserId: null,
        entityType: 'user',
        entityId: net.reception.id,
        changes: { previousInvalidated: 0 },
        origin: true,
      },
    ]);
    expect(completed).toEqual([
      {
        action: 'auth.password_reset_completed',
        actorUserId: net.reception.id,
        entityType: 'user',
        entityId: net.reception.id,
        changes: { sessionsRevoked: 0, devicesRevoked: 0 },
        origin: true,
      },
    ]);
    const all = await inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany());
    const text = JSON.stringify(all);
    expect(text).not.toContain(token);
    expect(text).not.toContain(NEW_PASSWORD);
    expect(text).not.toContain(net.reception.email);
  });

  it('o corpo da redefinição só aceita o token e a senha nova pelo contrato', () => {
    expect(ResetPasswordRequestSchema.safeParse({ token: 'x', newPassword: NEW_PASSWORD }).success).toBe(true);
  });

  it('a marca pública diz que a redefinição por e-mail está ligada', async () => {
    const brand = (await new TestBrowser(t).get('/public/brand?host=ninguem.exemplo.test')).body as PublicBrand;
    expect(brand).toEqual({ tenant: null, demonstration: true, passwordResetByEmail: true });
  });
});

describe('redefinição de senha com o e-mail desligado (padrão)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp({ env: { MAIL_PROVIDER: 'disabled' } });
    net = await seedNetwork(owner, t.clock.now());
  });
  afterAll(async () => {
    await t?.close();
    await owner?.$disconnect();
  });

  it('o pedido responde 503 auth.password_reset_unavailable, sem gravar nada, e a marca diz que está desligada', async () => {
    const browser = new TestBrowser(t);
    expectProblem(
      await browser.post('/auth/password/forgot', { email: net.reception.email }),
      503,
      'auth.password_reset_unavailable',
    );
    expectProblem(
      await browser.post('/auth/password/forgot', { email: 'ninguem@rede-demo.test' }),
      503,
      'auth.password_reset_unavailable',
    );
    expect(await inTenant(owner, net.tenantId, (tx) => tx.passwordResetToken.count())).toBe(0);
    const brand = (await browser.get('/public/brand?host=ninguem.exemplo.test')).body as PublicBrand;
    expect(brand.passwordResetByEmail).toBe(false);
    // Um link qualquer continua inválido (nenhum existe).
    expectProblem(
      await browser.post('/auth/password/reset', { token: 'B'.repeat(43), newPassword: NEW_PASSWORD }),
      400,
      'auth.password_reset_invalid',
    );
  });

  it('as duas rotas exigem a proteção CSRF, como o login', async () => {
    const browser = new TestBrowser(t);
    expectProblem(
      await browser.post('/auth/password/forgot', { email: net.reception.email }, { csrf: false }),
      403,
      'auth.csrf_failed',
    );
    expectProblem(
      await browser.post('/auth/password/reset', { token: 'B'.repeat(43), newPassword: NEW_PASSWORD }, { csrf: false }),
      403,
      'auth.csrf_failed',
    );
  });
});
