import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { buildBootstrapPlan } from '../../src/scripts/bootstrap/bootstrap-plan.js';
import {
  createTenant,
  listTenants,
  PlatformRefusedError,
  reactivateTenant,
  suspendTenant,
} from '../../src/scripts/platform/platform-ops.js';
import { type NetworkFixture, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createTestApp, expectProblem, expectStatus, signIn, TestBrowser, type TestApp } from '../support/auth-app.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';

// M15a e M15c: comandos da plataforma (criar, suspender, reativar, listar) e a auditoria da plataforma.

const OPERATOR = 'Operador Fictício da Plataforma';
const secondNetwork = (email = 'admin@rede-b.test', name = 'Rede B Fictícia') =>
  buildBootstrapPlan({
    tenantName: name,
    cnpj: '11.444.777/0001-61',
    corporateName: 'Rede B Vacinas Ltda',
    unitName: 'Unidade B Centro',
    unitCode: 'b-01',
    unitCity: 'Arapiraca',
    unitUf: 'al',
    adminEmail: email,
  });

describe('plataforma (M15a e M15c)', () => {
  let owner: PrismaClient;
  let appDb: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let demoSlug: string;

  const tenantCount = async () => {
    const [row] = await owner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM tenants`;
    return row?.n ?? 0;
  };
  const events = () =>
    owner.platformEvent.findMany({
      orderBy: { occurredAt: 'asc' },
      select: { action: true, tenantId: true, operator: true, details: true },
    });

  beforeAll(async () => {
    owner = createOwnerClient();
    appDb = createAppClient();
    t = await createTestApp();
  });

  beforeEach(async () => {
    net = await seedNetwork(owner);
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    demoSlug = row!.slug;
  });

  afterAll(async () => {
    await t?.close();
    await appDb?.$disconnect();
    await owner?.$disconnect();
  });

  it('cria a segunda rede ao lado da primeira, isolada, e registra na auditoria da plataforma', async () => {
    const created = await createTenant(owner, secondNetwork(), { operator: OPERATOR });
    expect(await tenantCount()).toBe(2);
    expect(created.units).toHaveLength(1);
    expect(created.rolesCreated).toHaveLength(7);

    // Cada rede só enxerga a si mesma (sl_app, RLS).
    for (const id of [net.tenantId, created.tenant.id]) {
      const seen = await runInTenantTransaction(appDb, { tenantId: id }, async (tx) => ({
        tenants: await tx.tenant.findMany({ select: { id: true } }),
        units: await tx.unit.count(),
        users: await tx.user.findMany({ select: { email: true } }),
      }));
      expect(seen.tenants).toEqual([{ id }]);
      expect(seen.units).toBe(id === net.tenantId ? 4 : 1);
      if (id === created.tenant.id) expect(seen.users.map((u) => u.email)).toEqual(['admin@rede-b.test']);
    }
    const recorded = await events();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      action: 'tenant.created',
      tenantId: created.tenant.id,
      operator: OPERATOR,
      details: { slug: 'rede-b-ficticia', external: false, units: 1 },
    });

    // O administrador da rede nova entra pela tela de login de sempre (troca a senha provisória).
    const browser = new TestBrowser(t);
    const res = await browser.post('/auth/login', {
      email: 'admin@rede-b.test',
      password: created.credentials.temporaryPassword,
    });
    expectStatus(res, 200);
    expect((res.body as { status: string }).status).toBe('password_change_required');
  });

  it('trava a rede de fora do grupo sem o contrato SaaS e os documentos da LGPD (decisão M15-1)', async () => {
    for (const refs of [{}, { saasContractRef: 'CONTRATO-FICTICIO-1' }, { lgpdDocsRef: '  ' }]) {
      await expect(
        createTenant(owner, secondNetwork(), { operator: OPERATOR, external: true, ...refs }),
      ).rejects.toBeInstanceOf(PlatformRefusedError);
    }
    expect(await tenantCount()).toBe(1);
    expect(await events()).toEqual([]);

    // O banco também recusa marcar uma rede como externa sem as referências.
    expect(
      await dbError(
        runInTenantTransaction(owner, { tenantId: net.tenantId }, (tx) =>
          tx.tenant.update({ where: { id: net.tenantId }, data: { external: true } }),
        ),
      ),
    ).toContain('tenants_external_docs_check');

    const created = await createTenant(owner, secondNetwork(), {
      operator: OPERATOR,
      external: true,
      saasContractRef: 'CONTRATO-FICTICIO-1',
      lgpdDocsRef: 'LGPD-FICTICIO-1',
    });
    const [row] = await owner.$queryRaw<{ external: boolean; saas_contract_ref: string; lgpd_docs_ref: string }[]>`
      SELECT external, saas_contract_ref, lgpd_docs_ref FROM tenants WHERE id = ${created.tenant.id}::uuid`;
    expect(row).toEqual({ external: true, saas_contract_ref: 'CONTRATO-FICTICIO-1', lgpd_docs_ref: 'LGPD-FICTICIO-1' });
  });

  it('suspende: a sessão aberta cai, o login é recusado depois da senha e a outra rede segue normal; reativa', async () => {
    const other = await createTenant(owner, secondNetwork(), { operator: OPERATOR });
    // Uma sessão aberta na outra rede (pela troca da senha provisória), que não pode cair com a suspensão.
    const otherBrowser = new TestBrowser(t);
    await signIn(otherBrowser, t.clock, {
      email: 'admin@rede-b.test',
      password: other.credentials.temporaryPassword,
      newPassword: PASSWORDS.adminNew,
    });
    expectStatus(await otherBrowser.get('/me'), 200);
    const browser = new TestBrowser(t);
    await signIn(browser, t.clock, { email: net.reception.email, password: PASSWORDS.reception });
    expectStatus(await browser.get('/me'), 200);

    const suspended = await suspendTenant(owner, {
      slug: demoSlug,
      reason: 'Teste fictício de suspensão',
      operator: OPERATOR,
    });
    expect(suspended.sessionsRevoked).toBeGreaterThanOrEqual(1);
    expectProblem(await browser.get('/me'), 403, 'auth.tenant_suspended');
    expectProblem(await browser.get('/me'), 401, 'auth.unauthenticated');
    expectStatus(await otherBrowser.get('/me'), 200);

    // Senha certa: a resposta diz que a rede está suspensa. Senha errada: a resposta de sempre, sem vazar a situação.
    const again = new TestBrowser(t);
    expectProblem(
      await again.post('/auth/login', { email: net.reception.email, password: PASSWORDS.reception }),
      403,
      'auth.tenant_suspended',
    );
    expectProblem(
      await new TestBrowser(t).post('/auth/login', {
        email: net.reception.email,
        password: 'Senha errada de propósito 1',
      }),
      401,
      'auth.invalid_credentials',
    );
    const otherLogin = await new TestBrowser(t).post('/auth/login', {
      email: 'admin@rede-b.test',
      password: PASSWORDS.adminNew,
    });
    expectStatus(otherLogin, 200);

    await expect(
      suspendTenant(owner, { slug: demoSlug, reason: 'De novo', operator: OPERATOR }),
    ).rejects.toBeInstanceOf(PlatformRefusedError);

    // O que o sistema ganhou com a rede parada nasce na volta dela: aqui, uma conta e uma categoria (ADR-0058).
    const faltando = () =>
      runInTenantTransaction(owner, { tenantId: net.tenantId }, async (tx) => ({
        contas: await tx.accountingAccount.count({ where: { systemKey: 'depreciation' } }),
        categorias: await tx.financeCategory.count({ where: { systemKey: 'fixed_asset_sales' } }),
      }));
    await runInTenantTransaction(owner, { tenantId: net.tenantId }, async (tx) => {
      await tx.accountingAccount.deleteMany({ where: { systemKey: 'depreciation' } });
      await tx.$executeRaw`ALTER TABLE finance_categories DISABLE TRIGGER finance_categories_versioned_guard_on_delete`;
      await tx.financeCategory.deleteMany({ where: { systemKey: 'fixed_asset_sales' } });
      await tx.$executeRaw`ALTER TABLE finance_categories ENABLE TRIGGER finance_categories_versioned_guard_on_delete`;
    });
    expect(await faltando()).toEqual({ contas: 0, categorias: 0 });

    await reactivateTenant(owner, { slug: demoSlug, operator: OPERATOR });
    expect(await faltando()).toEqual({ contas: 1, categorias: 1 });
    const back = new TestBrowser(t);
    await signIn(back, t.clock, { email: net.reception.email, password: PASSWORDS.reception });
    expectStatus(await back.get('/me'), 200);
    await expect(reactivateTenant(owner, { slug: demoSlug, operator: OPERATOR })).rejects.toBeInstanceOf(
      PlatformRefusedError,
    );

    const [row] = await owner.$queryRaw<{ status: string; suspended_at: Date | null; suspend_reason: string | null }[]>`
      SELECT status, suspended_at, suspend_reason FROM tenants WHERE id = ${net.tenantId}::uuid`;
    expect(row).toEqual({ status: 'active', suspended_at: null, suspend_reason: null });
    expect((await events()).map((e) => e.action)).toEqual(['tenant.created', 'tenant.suspended', 'tenant.reactivated']);
  });

  it('lista as redes só com números, e recusa operador ausente e rede desconhecida', async () => {
    await createTenant(owner, secondNetwork(), { operator: OPERATOR });
    const rows = await listTenants(owner, OPERATOR);
    expect(rows.map((r) => ({ slug: r.slug, status: r.status, units: r.units, activeUsers: r.activeUsers }))).toEqual([
      { slug: 'rede-b-ficticia', status: 'active', units: 1, activeUsers: 1 },
      { slug: demoSlug, status: 'active', units: 4, activeUsers: 3 },
    ]);
    expect((await events()).at(-1)).toMatchObject({
      action: 'tenants.listed',
      tenantId: null,
      details: { tenants: 2 },
    });

    await expect(listTenants(owner, ' ')).rejects.toBeInstanceOf(PlatformRefusedError);
    await expect(
      suspendTenant(owner, { slug: 'rede-que-nao-existe', reason: 'Motivo fictício', operator: OPERATOR }),
    ).rejects.toBeInstanceOf(PlatformRefusedError);
    await expect(suspendTenant(owner, { slug: demoSlug, reason: 'x', operator: OPERATOR })).rejects.toBeInstanceOf(
      PlatformRefusedError,
    );
  });

  it('a auditoria da plataforma só recebe inclusão e fica fora do alcance da aplicação', async () => {
    await createTenant(owner, secondNetwork(), { operator: OPERATOR });
    expect(await dbError(owner.$executeRaw`UPDATE platform_events SET operator = 'outro operador'`)).toContain(
      'platform_events',
    );
    expect(await dbError(owner.$executeRaw`DELETE FROM platform_events`)).toContain('platform_events');
    expect(await dbError(appDb.$queryRaw`SELECT count(*) FROM platform_events`)).toContain('permission denied');
    expect(
      await dbError(
        appDb.$executeRaw`INSERT INTO platform_events (operator, action) VALUES ('intruso', 'tenants.listed')`,
      ),
    ).toContain('permission denied');
    // A aplicação também não muda a situação da rede (só o comando da plataforma, com o papel de migração).
    expect(
      await dbError(
        runInTenantTransaction(appDb, { tenantId: net.tenantId }, (tx) =>
          tx.tenant.update({ where: { id: net.tenantId }, data: { status: 'inactive' } }),
        ),
      ),
    ).toMatch(/permission denied|tenants_suspension_check/);
    expect(await events()).toHaveLength(1);
  });
});
