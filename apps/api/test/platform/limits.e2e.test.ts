import type { TenantLimits, User } from '@sl/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PlatformRefusedError, setTenantLimits } from '../../src/scripts/platform/platform-ops.js';
import { signInAdmin, signInWith } from '../support/admin.js';
import { type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createTestApp, expectProblem, expectStatus, type TestBrowser, type TestApp } from '../support/auth-app.js';
import { createAppClient, createOwnerClient, dbError } from '../support/db.js';

// M15e (ADR-0031): limites operacionais por rede — unidades e usuários ativos, gravados pela plataforma.

const OPERATOR = 'Operador Fictício da Plataforma';

describe('limites por rede (M15e, ADR-0031)', () => {
  let owner: PrismaClient;
  let appDb: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let slug: string;
  let admin: TestBrowser;
  let cashierRoleId: string;
  let legalEntityId: string;

  const limits = async (browser = admin) => {
    const res = await browser.get('/settings/limits');
    expectStatus(res, 200);
    return res.body as TenantLimits;
  };
  const newUser = (n: number) =>
    admin.post('/users', {
      name: `Pessoa Limite ${n}`,
      email: `limite.${n}.${Date.now()}@rede-demo.test`,
      memberships: [{ roleId: cashierRoleId, unitId: net.reception.unitId }],
    });
  const newUnit = (code: string) =>
    admin.post(
      '/units',
      { legalEntityId, name: `Unidade ${code}`, code, city: 'Maceió', uf: 'AL', timezone: 'America/Maceio' },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } },
    );

  beforeAll(async () => {
    owner = createOwnerClient();
    appDb = createAppClient();
    t = await createTestApp();
  });

  beforeEach(async () => {
    net = await seedNetwork(owner);
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    slug = row!.slug;
    admin = await signInAdmin(t, net);
    const ids = await runInTenantTransaction(owner, { tenantId: net.tenantId }, async (tx) => ({
      role: await tx.role.findFirstOrThrow({ where: { tenantId: net.tenantId, systemKey: 'cashier' } }),
      legalEntity: await tx.legalEntity.findFirstOrThrow({ where: { tenantId: net.tenantId }, orderBy: { id: 'asc' } }),
    }));
    cashierRoleId = ids.role.id;
    legalEntityId = ids.legalEntity.id;
  });

  afterAll(async () => {
    await t?.close();
    await appDb?.$disconnect();
    await owner?.$disconnect();
  });

  it('sem limite (o padrão), nada barra e nada avisa', async () => {
    expect(await limits()).toEqual({
      units: { active: 4, max: null, remaining: null, near: false },
      activeUsers: { active: 3, max: null, remaining: null, near: false },
    });
    expectStatus(await newUser(1), 201);
  });

  it('usuários: avisa perto do limite, barra criar e reativar no limite, libera ao desativar', async () => {
    const result = await setTenantLimits(owner, { slug, users: 5, operator: OPERATOR });
    expect(result).toMatchObject({ maxActiveUsers: 5, activeUsers: 3, overUsers: false });
    expect((await limits()).activeUsers).toEqual({ active: 3, max: 5, remaining: 2, near: false });
    const fourth = await newUser(4);
    expectStatus(fourth, 201);
    expect((await limits()).activeUsers).toMatchObject({ active: 4, remaining: 1, near: true });
    expectStatus(await newUser(5), 201);
    const refused = expectProblem(await newUser(6), 409, 'tenant.user_limit_reached');
    expect(refused.detail).toBe('A rede tem 5 de 5 usuários ativos.');

    // Desativar libera a vaga; reativar no limite é recusado.
    const id = (fourth.body as { user: User }).user.id;
    expectStatus(await admin.post(`/users/${id}/deactivate`), 200);
    expectStatus(await newUser(7), 201);
    expectProblem(await admin.post(`/users/${id}/reactivate`), 409, 'tenant.user_limit_reached');

    // Baixar o limite abaixo do uso não tira o acesso de ninguém: o comando avisa e só barra o próximo.
    const lowered = await setTenantLimits(owner, { slug, users: 2, operator: OPERATOR });
    expect(lowered).toMatchObject({ maxActiveUsers: 2, activeUsers: 5, overUsers: true });
    const reception = await signInWith(t, net.reception.email, net.reception.password);
    expectStatus(await reception.get('/me'), 200);
    expect((await limits()).activeUsers).toEqual({ active: 5, max: 2, remaining: 0, near: true });
  });

  it('unidades: barra criar e reativar no limite', async () => {
    await setTenantLimits(owner, { slug, units: 5, operator: OPERATOR });
    const created = await newUnit('LIM-01');
    expectStatus(created, 201);
    expectProblem(await newUnit('LIM-02'), 409, 'tenant.unit_limit_reached');
    const id = (created.body as { id: string }).id;
    expectStatus(await admin.post(`/units/${id}/deactivate`), 200);
    expectStatus(await newUnit('LIM-03'), 201);
    expectProblem(await admin.post(`/units/${id}/reactivate`), 409, 'tenant.unit_limit_reached');
    expect((await limits()).units).toEqual({ active: 5, max: 5, remaining: 0, near: true });
  });

  it('só a plataforma grava; o aviso é de quem gere usuários, unidades ou as configurações', async () => {
    await setTenantLimits(owner, { slug, units: 10, users: 20, operator: OPERATOR });
    await setTenantLimits(owner, { slug, units: null, operator: OPERATOR });
    const [row] = await owner.$queryRaw<{ max_units: number | null; max_active_users: number | null }[]>`
      SELECT max_units, max_active_users FROM tenants WHERE id = ${net.tenantId}::uuid`;
    expect(row).toEqual({ max_units: null, max_active_users: 20 });
    const events = await owner.platformEvent.findMany({
      where: { action: 'tenant.limits_updated' },
      orderBy: { id: 'asc' },
      select: { details: true },
    });
    expect(events.map((e) => e.details)).toEqual([
      { slug, before: { units: null, users: null }, after: { units: 10, users: 20 } },
      { slug, before: { units: 10, users: 20 }, after: { units: null, users: 20 } },
    ]);
    await expect(setTenantLimits(owner, { slug, users: 0, operator: OPERATOR })).rejects.toBeInstanceOf(
      PlatformRefusedError,
    );
    await expect(setTenantLimits(owner, { slug, operator: OPERATOR })).rejects.toBeInstanceOf(PlatformRefusedError);

    // O sl_app não muda os limites, a situação nem a marca de rede externa (privilégio por coluna).
    for (const sql of [
      `UPDATE tenants SET max_units = 999 WHERE id = '${net.tenantId}'`,
      `UPDATE tenants SET status = 'inactive', suspended_at = now(), suspend_reason = 'Intruso' WHERE id = '${net.tenantId}'`,
      `UPDATE tenants SET external = true, saas_contract_ref = 'x', lgpd_docs_ref = 'y' WHERE id = '${net.tenantId}'`,
    ]) {
      expect(
        await dbError(runInTenantTransaction(appDb, { tenantId: net.tenantId }, (tx) => tx.$executeRawUnsafe(sql))),
      ).toMatch(/permission denied/);
    }
    // As configurações de segurança continuam pela API.
    expectStatus(await admin.patch('/settings/security', { mfaReauthIdleHours: 6 }), 200);

    const reception = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(await reception.get('/settings/limits'), 403, 'access.forbidden');
    const manager = await signInWith(t, net.manager.email, net.manager.password);
    expect((await limits(manager)).activeUsers.max).toBe(20);
  });
});
