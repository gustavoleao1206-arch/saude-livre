import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isValidCnpj } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { verifyPassword } from '../../src/core/auth/passwords.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { buildBootstrapPlan, buildDemoPlan, DEFAULT_ADMIN_NAME } from '../../src/scripts/bootstrap/bootstrap-plan.js';
import { BootstrapRefusedError, runBootstrap } from '../../src/scripts/bootstrap/run-bootstrap.js';
import { createAppClient, createOwnerClient, resetTenantData } from '../support/db.js';

const run = promisify(execFile);
const API_DIR = fileURLToPath(new URL('../..', import.meta.url));
const TSX = fileURLToPath(new URL('../../node_modules/.bin/tsx', import.meta.url));
const TEMP_PASSWORD_RE = /[A-HJ-NP-Za-km-np-z2-9]{5}(?:-[A-HJ-NP-Za-km-np-z2-9]{5}){3}/g;
const NORDESTE = ['AL', 'BA', 'CE', 'MA', 'PB', 'PE', 'PI', 'RN', 'SE'];

const standardInput = {
  tenantName: 'Rede Saúde Teste',
  cnpj: '11.444.777/0001-61',
  corporateName: 'Saúde Teste Vacinas Ltda',
  unitName: 'Unidade Centro',
  unitCode: 'mcz-01',
  unitCity: 'Maceió',
  unitUf: 'al',
  adminEmail: 'Admin.Teste@Exemplo.test',
};

describe('admin:bootstrap (primeiro acesso)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;

  /** Lê tudo de um tenant como sl_app (RLS), como a API fará. */
  const snapshot = (tenantId: string) =>
    runInTenantTransaction(app, { tenantId }, async (tx) => ({
      tenant: await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } }),
      legalEntities: await tx.legalEntity.findMany({ orderBy: { cnpj: 'asc' } }),
      units: await tx.unit.findMany({ orderBy: { code: 'asc' } }),
      users: await tx.user.findMany(),
      roles: await tx.role.findMany({ where: { isSystem: true } }),
      memberships: await tx.membership.findMany({ include: { role: true } }),
      audit: await tx.auditEvent.findMany({ orderBy: { action: 'asc' } }),
    }));

  const tenantCount = async () => {
    // Política owner_bootstrap_check: o dono enxerga todos os tenants.
    const [row] = await owner.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM tenants`;
    return row?.n;
  };

  beforeAll(() => {
    owner = createOwnerClient();
    app = createAppClient();
  });

  beforeEach(async () => {
    await resetTenantData(owner);
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('cria tenant, CNPJ, unidade, 7 papéis e o administrador com senha provisória de 72 h', async () => {
    const now = new Date();
    const result = await runBootstrap(owner, buildBootstrapPlan(standardInput), now);
    const data = await snapshot(result.tenant.id);

    expect(data.tenant).toMatchObject({
      name: 'Rede Saúde Teste',
      slug: 'rede-saude-teste',
      status: 'active',
      sessionIdleMinutes: 30,
      sessionMaxHours: 12,
      mfaReauthIdleHours: 4,
    });
    expect(data.legalEntities.map((l) => l.cnpj)).toEqual(['11444777000161']);
    expect(data.units).toHaveLength(1);
    expect(data.units[0]).toMatchObject({ code: 'MCZ-01', uf: 'AL', timezone: 'America/Maceio' });
    expect(data.roles).toHaveLength(7);

    expect(data.users).toHaveLength(1);
    const admin = data.users[0]!;
    expect(admin).toMatchObject({
      name: DEFAULT_ADMIN_NAME,
      email: 'admin.teste@exemplo.test',
      status: 'active',
      mustChangePassword: true,
      failedAttempts: 0,
    });
    expect(admin.temporaryPasswordExpiresAt?.getTime()).toBe(now.getTime() + 72 * 3_600_000);
    expect(admin.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(admin.passwordHash).not.toContain(result.credentials.temporaryPassword);
    expect(await verifyPassword(admin.passwordHash, result.credentials.temporaryPassword)).toBe(true);

    expect(data.memberships).toHaveLength(1);
    expect(data.memberships[0]).toMatchObject({ userId: admin.id, unitId: null });
    expect(data.memberships[0]!.role).toMatchObject({ systemKey: 'network_admin', scope: 'network' });

    expect(data.audit.map((e) => e.action)).toEqual(['legal_entity.created', 'unit.created', 'user.created']);
    expect(JSON.stringify(data.audit)).not.toContain(result.credentials.temporaryPassword);
    expect(JSON.stringify(data.audit)).not.toContain('exemplo.test');
  });

  it('recusa a segunda execução sem gravar nada', async () => {
    await runBootstrap(owner, buildBootstrapPlan(standardInput));
    await expect(
      runBootstrap(owner, buildBootstrapPlan({ ...standardInput, adminEmail: 'outro@exemplo.test' })),
    ).rejects.toBeInstanceOf(BootstrapRefusedError);
    await expect(runBootstrap(owner, buildDemoPlan())).rejects.toBeInstanceOf(BootstrapRefusedError);
    expect(await tenantCount()).toBe(1);
  });

  it('--demo cria rede fictícia: 2 CNPJs (um alfanumérico) e 3+ unidades no Nordeste; só em banco vazio', async () => {
    const result = await runBootstrap(owner, buildDemoPlan());
    const data = await snapshot(result.tenant.id);
    expect(data.legalEntities).toHaveLength(2);
    expect(data.legalEntities.every((l) => isValidCnpj(l.cnpj))).toBe(true);
    expect(data.legalEntities.some((l) => /[A-Z]/.test(l.cnpj))).toBe(true);
    expect(data.units.length).toBeGreaterThanOrEqual(3);
    expect(data.units.every((u) => NORDESTE.includes(u.uf))).toBe(true);
    expect(data.users[0]).toMatchObject({ name: DEFAULT_ADMIN_NAME, email: 'admin@rede-demo.test' });
    await expect(runBootstrap(owner, buildDemoPlan())).rejects.toBeInstanceOf(BootstrapRefusedError);
  });

  describe('linha de comando', () => {
    const cli = (args: string[], env: Record<string, string> = {}) =>
      run(TSX, ['src/scripts/admin-bootstrap.ts', ...args], {
        cwd: API_DIR,
        env: { ...process.env, ...env },
        timeout: 60_000,
      }).then(
        (r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
        (e: { code?: number; stdout?: string; stderr?: string }) => ({
          code: e.code ?? -1,
          stdout: e.stdout ?? '',
          stderr: e.stderr ?? '',
        }),
      );

    const env = {
      SL_BOOTSTRAP_TENANT_NAME: standardInput.tenantName,
      SL_BOOTSTRAP_CNPJ: standardInput.cnpj,
      SL_BOOTSTRAP_CORPORATE_NAME: standardInput.corporateName,
      SL_BOOTSTRAP_UNIT_NAME: standardInput.unitName,
      SL_BOOTSTRAP_UNIT_CODE: standardInput.unitCode,
      SL_BOOTSTRAP_UNIT_CITY: standardInput.unitCity,
      SL_BOOTSTRAP_UNIT_UF: standardInput.unitUf,
      SL_BOOTSTRAP_ADMIN_EMAIL: standardInput.adminEmail,
    };
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'sl-bootstrap-'));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('fora de um terminal, sem --credentials-file nem --print-password: recusa sem gravar e sem exibir senha', async () => {
      const refused = await cli(['--non-interactive'], env);
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('--credentials-file');
      expect(refused.stderr).toContain('--print-password');
      expect(`${refused.stdout}${refused.stderr}`.match(TEMP_PASSWORD_RE)).toBeNull();
      expect(await tenantCount()).toBe(0);
    });

    it('--credentials-file grava a senha num arquivo 0600 (nunca no stdout); segunda execução sai com código 2', async () => {
      const path = join(dir, 'senha-admin.txt');
      const first = await cli(['--non-interactive', '--credentials-file', path], env);
      expect(first.code, first.stderr).toBe(0);
      expect(first.stdout).toContain('SENHA PROVISÓRIA');
      expect(first.stdout).toContain(path);
      expect(first.stdout).toContain(DEFAULT_ADMIN_NAME);
      expect(`${first.stdout}${first.stderr}`.match(TEMP_PASSWORD_RE)).toBeNull();

      expect((await stat(path)).mode & 0o777).toBe(0o600);
      const saved = (await readFile(path, 'utf8')).match(TEMP_PASSWORD_RE);
      expect(saved).toHaveLength(1);
      const [admin] = await owner.$queryRaw<{ password_hash: string }[]>`
        SELECT password_hash FROM users WHERE email = ${'admin.teste@exemplo.test'}`;
      expect(await verifyPassword(admin!.password_hash, saved![0])).toBe(true);

      // Arquivo já existente: recusa antes de tocar no banco (e não sobrescreve).
      const existing = await cli(['--non-interactive', '--credentials-file', path], env);
      expect(existing.code).toBe(1);
      expect(existing.stderr).toContain('já existe');
      expect((await readFile(path, 'utf8')).match(TEMP_PASSWORD_RE)).toEqual(saved);

      // Bootstrap recusado (já há rede): o arquivo novo não fica para trás.
      const otherPath = join(dir, 'segunda.txt');
      const second = await cli(['--non-interactive', '--credentials-file', otherPath], env);
      expect(second.code).toBe(2);
      expect(second.stderr).toContain('só roda em banco vazio');
      await expect(stat(otherPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await tenantCount()).toBe(1);
    });

    it('--demo com --print-password (opt-in explícito): senha uma vez no stdout e aviso no stderr; dado inválido sai com código 1', async () => {
      const missing = await cli([
        '--non-interactive',
        '--print-password',
        '--tenant-name',
        'Rede X',
        '--cnpj',
        '11.222.333/0001-82',
      ]);
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain('--cnpj');
      expect(missing.stderr).toContain('CNPJ inválido');
      expect(missing.stderr).toContain('--admin-email');
      expect(await tenantCount()).toBe(0);

      const demo = await cli(['--demo', '--non-interactive', '--print-password', '--admin-email', 'demo@exemplo.test']);
      expect(demo.code, demo.stderr).toBe(0);
      expect(demo.stdout).toContain('DEMONSTRAÇÃO');
      expect(demo.stdout.match(TEMP_PASSWORD_RE)).toHaveLength(1);
      expect(demo.stderr).toContain('não é um terminal');
      expect(demo.stderr.match(TEMP_PASSWORD_RE)).toBeNull();
    });
  });
});
