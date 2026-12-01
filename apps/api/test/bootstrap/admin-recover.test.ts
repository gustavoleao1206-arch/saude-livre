import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_ROLES, systemRolePermissions } from '../../src/core/access/system-roles.js';
import { verifyPassword } from '../../src/core/auth/passwords.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { buildBootstrapPlan } from '../../src/scripts/bootstrap/bootstrap-plan.js';
import { type BootstrapResult, runBootstrap } from '../../src/scripts/bootstrap/run-bootstrap.js';
import {
  findRecoveryTarget,
  RecoveryInputError,
  RecoveryRefusedError,
  runAdminRecovery,
} from '../../src/scripts/recover/run-recovery.js';
import { createAppClient, createOwnerClient, resetTenantData } from '../support/db.js';
import { createTenantFixture, FAKE_PASSWORD_HASH } from '../support/fixtures.js';

const run = promisify(execFile);
const API_DIR = fileURLToPath(new URL('../..', import.meta.url));
const TSX = fileURLToPath(new URL('../../node_modules/.bin/tsx', import.meta.url));
const TEMP_PASSWORD_RE = /[A-HJ-NP-Za-km-np-z2-9]{5}(?:-[A-HJ-NP-Za-km-np-z2-9]{5}){3}/g;
const HOUR = 3_600_000;
const ADMIN_EMAIL = 'admin.recupera@exemplo.test';
const LOCKOUT_CRITICAL = ['admin.roles.manage', 'admin.users.manage'];

const plan = () =>
  buildBootstrapPlan({
    tenantName: 'Rede Recuperação',
    cnpj: '11.444.777/0001-61',
    corporateName: 'Recuperação Vacinas Ltda',
    unitName: 'Unidade Centro',
    unitCode: 'mcz-01',
    unitCity: 'Maceió',
    unitUf: 'AL',
    adminEmail: ADMIN_EMAIL,
  });

describe('admin:recover (recuperação local de lock-out do administrador)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  let boot: BootstrapResult;

  const tenantId = () => boot.tenant.id;
  const adminId = () => boot.admin.id;

  /** Estado da conta do administrador lido como sl_app (RLS), como a API fará. */
  const adminState = (tid = tenantId(), userId = adminId()) =>
    runInTenantTransaction(app, { tenantId: tid }, async (tx) => ({
      user: await tx.user.findUniqueOrThrow({ where: { id: userId } }),
      totp: await tx.mfaTotp.findMany({ where: { userId } }),
      recoveryCodes: await tx.mfaRecoveryCode.findMany({ where: { userId } }),
      sessions: await tx.session.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
      devices: await tx.trustedDevice.findMany({ where: { userId } }),
      memberships: await tx.membership.findMany({ where: { userId }, include: { role: true } }),
      adminRolePermissions: (await tx.rolePermission.findMany({ where: { role: { systemKey: 'network_admin' } } })).map(
        (p) => p.permissionCode,
      ),
      audit: await tx.auditEvent.findMany({ orderBy: { occurredAt: 'asc' } }),
      loginAttempts: Number(
        (
          await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM login_attempts WHERE user_id = ${userId}::uuid`
        )[0]!.n,
      ),
    }));

  /** Simula o lock-out: MFA perdido, senha provisória vencida, conta bloqueada e sessões vivas. */
  const lockOut = (now = Date.now()) =>
    runInTenantTransaction(app, { tenantId: tenantId() }, async (tx) => {
      const tid = tenantId();
      const userId = adminId();
      await tx.user.update({
        where: { id: userId },
        data: {
          mustChangePassword: true,
          temporaryPasswordExpiresAt: new Date(now - HOUR),
          // MFA (S8): falhas seguidas no teto e janela de bloqueio vigente.
          mfaFailedAttempts: 50,
          mfaLockedUntil: new Date(now + 0.25 * HOUR),
        },
      });
      // Login (S1): bloqueio por origem da conta, na tabela global (só HMACs + user_id).
      await tx.$executeRaw`
        INSERT INTO login_attempts (key_hash, user_id, failed_attempts, locked_until, last_failed_at)
        VALUES (${randomBytes(32)}, ${userId}::uuid, 10, ${new Date(now + 0.2 * HOUR)}, ${new Date(now)})`;
      await tx.mfaTotp.create({
        data: { tenantId: tid, userId, secretCiphertext: randomBytes(48), confirmedAt: new Date(now - 48 * HOUR) },
      });
      await tx.mfaRecoveryCode.createMany({
        data: [1, 2, 3].map(() => ({ tenantId: tid, userId, codeHash: randomBytes(32) })),
      });
      await tx.session.createMany({
        data: [
          { idleExpiresAt: new Date(now + 0.5 * HOUR), expiresAt: new Date(now + 12 * HOUR) },
          { idleExpiresAt: new Date(now + 0.5 * HOUR), expiresAt: new Date(now + 12 * HOUR) },
        ].map((s) => ({ tenantId: tid, userId, tokenHash: randomBytes(32), ...s })),
      });
      await tx.trustedDevice.create({
        data: { tenantId: tid, userId, tokenHash: randomBytes(32), expiresAt: new Date(now + 24 * HOUR) },
      });
    });

  beforeAll(() => {
    owner = createOwnerClient();
    app = createAppClient();
  });

  beforeEach(async () => {
    await resetTenantData(owner);
    boot = await runBootstrap(owner, plan());
  });

  afterAll(async () => {
    await app?.$disconnect();
    await owner?.$disconnect();
  });

  it('restaura o acesso: nova senha provisória de 72 h, MFA apagado, sessões e dispositivos revogados, bloqueio zerado', async () => {
    await lockOut();
    const now = new Date();
    const result = await runAdminRecovery(owner, { email: ' Admin.Recupera@Exemplo.TEST ' }, now);
    const state = await adminState();

    expect(result.user).toEqual({ id: adminId(), name: boot.admin.name, email: ADMIN_EMAIL });
    expect(result.tenant).toEqual({ id: tenantId(), name: 'Rede Recuperação' });
    expect(result.timezone).toBe('America/Maceio');
    expect(result.credentials.expiresAt.getTime()).toBe(now.getTime() + 72 * HOUR);

    expect(state.user).toMatchObject({
      status: 'active',
      mustChangePassword: true,
      mfaFailedAttempts: 0,
      mfaLockedUntil: null,
      passwordChangedAt: now,
      temporaryPasswordExpiresAt: result.credentials.expiresAt,
    });
    expect(await verifyPassword(state.user.passwordHash, result.credentials.temporaryPassword)).toBe(true);
    expect(await verifyPassword(state.user.passwordHash, boot.credentials.temporaryPassword)).toBe(false);
    // Os bloqueios do login por origem também saem.
    expect(state.loginAttempts).toBe(0);

    expect(state.totp).toHaveLength(0);
    expect(state.recoveryCodes).toHaveLength(0);
    expect(state.sessions).toHaveLength(2);
    expect(state.sessions.every((s) => s.revokedAt?.getTime() === now.getTime())).toBe(true);
    expect(state.sessions.every((s) => s.revokeReason === 'admin_recover')).toBe(true);
    expect(state.devices.every((d) => d.revokedAt?.getTime() === now.getTime())).toBe(true);

    expect(state.memberships).toHaveLength(1);
    expect(state.memberships[0]).toMatchObject({ unitId: null, role: { systemKey: 'network_admin' } });

    expect(result.actions).toMatchObject({
      reactivated: false,
      membershipCreated: false,
      permissionsRestored: [],
      mfaRemoved: true,
      recoveryCodesRemoved: 3,
      sessionsRevoked: 2,
      trustedDevicesRevoked: 1,
    });

    const recovery = state.audit.filter((e) => (e.changes as { origin?: string } | null)?.origin === 'admin:recover');
    expect(recovery.map((e) => e.action).sort()).toEqual(['user.mfa_reset', 'user.password_reset_by_admin']);
    expect(recovery.every((e) => e.actorUserId === null && e.entityId === adminId() && e.outcome === 'success')).toBe(
      true,
    );
    expect(recovery.every((e) => e.entityType === 'user' && e.entityLabel === boot.admin.name)).toBe(true);
    const auditText = JSON.stringify(state.audit);
    expect(auditText).not.toContain(result.credentials.temporaryPassword);
    expect(auditText).not.toContain('exemplo.test');
  });

  it('reativa administrador desativado e recria o vínculo de rede e as permissões críticas do papel', async () => {
    await runInTenantTransaction(owner, { tenantId: tenantId() }, async (tx) => {
      await tx.user.update({ where: { id: adminId() }, data: { status: 'disabled' } });
      await tx.membership.deleteMany({ where: { userId: adminId() } });
      await tx.rolePermission.deleteMany({
        where: { role: { systemKey: 'network_admin' }, permissionCode: { in: LOCKOUT_CRITICAL } },
      });
    });

    const result = await runAdminRecovery(owner, { email: ADMIN_EMAIL });
    const state = await adminState();

    expect(state.user.status).toBe('active');
    expect(state.memberships).toHaveLength(1);
    expect(state.memberships[0]).toMatchObject({ unitId: null, role: { systemKey: 'network_admin' } });
    expect(state.adminRolePermissions).toEqual(expect.arrayContaining(LOCKOUT_CRITICAL));
    expect(result.actions).toMatchObject({
      reactivated: true,
      membershipCreated: true,
      permissionsRestored: LOCKOUT_CRITICAL,
      mfaRemoved: false,
      sessionsRevoked: 0,
    });

    const recovery = state.audit.filter((e) => (e.changes as { origin?: string } | null)?.origin === 'admin:recover');
    expect(recovery.map((e) => e.action).sort()).toEqual([
      'role.updated',
      'user.memberships_replaced',
      'user.password_reset_by_admin',
      'user.reactivated',
    ]);
  });

  it('devolve ao papel de administrador TODO o padrão dele (permissão que ninguém mais conseguiria conceder)', async () => {
    const removed = ['admin.audit.read', 'admin.settings.manage', 'admin.units.manage'];
    await runInTenantTransaction(owner, { tenantId: tenantId() }, (tx) =>
      tx.rolePermission.deleteMany({
        where: { role: { systemKey: 'network_admin' }, permissionCode: { in: removed } },
      }),
    );

    const result = await runAdminRecovery(owner, { email: ADMIN_EMAIL });
    const state = await adminState();

    expect(result.actions.permissionsRestored).toEqual(removed);
    expect([...state.adminRolePermissions].sort()).toEqual(
      systemRolePermissions(SYSTEM_ROLES.find((r) => r.key === 'network_admin')!),
    );
    const [event] = state.audit.filter(
      (e) => e.action === 'role.updated' && (e.changes as { origin?: string } | null)?.origin === 'admin:recover',
    );
    expect(event!.changes).toEqual({ origin: 'admin:recover', permissionsAdded: removed });
  });

  it('usuário de rede sem papéis do sistema (rede antiga): cria os papéis e o vínculo de administrador', async () => {
    const other = await createTenantFixture(app, 'outra');
    const result = await runAdminRecovery(owner, { email: other.email });
    const state = await adminState(other.tenantId, other.userId);

    expect(result.actions.systemRolesCreated).toHaveLength(7);
    expect(result.actions.membershipCreated).toBe(true);
    expect(state.memberships.some((m) => m.role.systemKey === 'network_admin' && m.unitId === null)).toBe(true);
    expect(state.totp).toHaveLength(0);
    expect(state.sessions.every((s) => s.revokedAt !== null)).toBe(true);
  });

  it('isolamento: recuperar o administrador de uma rede não toca em outra', async () => {
    const other = await createTenantFixture(app, 'vizinha');
    await lockOut();
    await runAdminRecovery(owner, { email: ADMIN_EMAIL });

    const neighbour = await adminState(other.tenantId, other.userId);
    expect(neighbour.totp).toHaveLength(1);
    expect(neighbour.recoveryCodes).toHaveLength(1);
    expect(neighbour.sessions.every((s) => s.revokedAt === null)).toBe(true);
    expect(neighbour.devices.every((d) => d.revokedAt === null)).toBe(true);
    expect(neighbour.audit.map((e) => e.action)).toEqual(['user.created']);
  });

  it('M15b: o e-mail em duas redes exige --tenant; recupera só a conta da rede escolhida', async () => {
    const other = await createTenantFixture(app, 'gemea');
    // A outra rede ganha uma conta com o mesmo e-mail do administrador (o e-mail é único só por rede, ADR-0028).
    const twin = await runInTenantTransaction(app, { tenantId: other.tenantId }, (tx) =>
      tx.user.create({
        data: {
          tenantId: other.tenantId,
          email: ADMIN_EMAIL,
          name: 'Homônimo Fictício',
          passwordHash: FAKE_PASSWORD_HASH,
          mustChangePassword: false,
        },
        select: { id: true },
      }),
    );
    await lockOut();
    const before = await adminState();
    await expect(runAdminRecovery(owner, { email: ADMIN_EMAIL })).rejects.toThrow(/2 redes.*--tenant/);
    await expect(
      runAdminRecovery(owner, { email: ADMIN_EMAIL, tenantSlug: 'rede-inexistente' }),
    ).rejects.toBeInstanceOf(RecoveryRefusedError);
    expect(await adminState()).toEqual(before);

    const [row] = await owner.$queryRaw<
      { slug: string }[]
    >`SELECT slug FROM tenants WHERE id = ${boot.tenant.id}::uuid`;
    const target = await findRecoveryTarget(owner, ADMIN_EMAIL, row!.slug);
    expect(target.user.id).toBe(boot.admin.id);
    const result = await runAdminRecovery(owner, {
      email: ADMIN_EMAIL,
      tenantSlug: row!.slug,
      expectedUserId: boot.admin.id,
    });
    expect(result.user.id).toBe(boot.admin.id);
    // A conta homônima da outra rede fica intacta.
    const [untouched] = await runInTenantTransaction(owner, { tenantId: other.tenantId }, (tx) =>
      tx.user.findMany({ where: { id: twin.id }, select: { passwordHash: true, mustChangePassword: true } }),
    );
    expect(untouched).toEqual({ passwordHash: FAKE_PASSWORD_HASH, mustChangePassword: false });
  });

  it('e-mail inexistente, inválido ou de outro usuário (confirmação): recusa sem gravar nada', async () => {
    await lockOut();
    const before = await adminState();

    await expect(runAdminRecovery(owner, { email: 'ninguem@exemplo.test' })).rejects.toBeInstanceOf(
      RecoveryRefusedError,
    );
    await expect(runAdminRecovery(owner, { email: 'sem-arroba' })).rejects.toBeInstanceOf(RecoveryInputError);
    await expect(
      runAdminRecovery(owner, { email: ADMIN_EMAIL, expectedUserId: '0190a000-0000-7000-8000-000000000000' }),
    ).rejects.toBeInstanceOf(RecoveryRefusedError);

    expect(await adminState()).toEqual(before);
  });

  it('findRecoveryTarget descreve a conta antes da confirmação, sem gravar', async () => {
    await lockOut();
    const before = await adminState();
    const target = await findRecoveryTarget(owner, ADMIN_EMAIL.toUpperCase());

    expect(target).toEqual({
      tenant: { id: tenantId(), name: 'Rede Recuperação' },
      user: { id: adminId(), name: boot.admin.name, email: ADMIN_EMAIL, status: 'active' },
      isNetworkAdmin: true,
      mfaEnrolled: true,
      activeSessions: 2,
      activeTrustedDevices: 1,
      // O bloqueio mais longo: a janela do MFA (0,25 h) vence depois do bloqueio por origem (0,2 h).
      lockedUntil: before.user.mfaLockedUntil,
    });
    expect(await adminState()).toEqual(before);
    await expect(findRecoveryTarget(owner, 'ninguem@exemplo.test')).rejects.toBeInstanceOf(RecoveryRefusedError);
  });

  describe('linha de comando', () => {
    let dir: string;

    const cli = (args: string[], env: Record<string, string> = {}) =>
      run(TSX, ['src/scripts/admin-recover.ts', ...args], {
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

    const passwordHash = async () => (await adminState()).user.passwordHash;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'sl-recover-'));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('fora de um terminal exige --yes e um destino para a senha; sem eles não grava nada', async () => {
      const hash = await passwordHash();

      const noConfirm = await cli(['--non-interactive', '--email', ADMIN_EMAIL, '--print-password']);
      expect(noConfirm.code).toBe(1);
      expect(noConfirm.stderr).toContain('--yes');

      const noOutput = await cli(['--non-interactive', '--yes', '--email', ADMIN_EMAIL]);
      expect(noOutput.code).toBe(1);
      expect(noOutput.stderr).toContain('--credentials-file');

      const noEmail = await cli(['--non-interactive', '--yes', '--print-password']);
      expect(noEmail.code).toBe(1);
      expect(noEmail.stderr).toContain('--email');

      for (const r of [noConfirm, noOutput, noEmail]) {
        expect(`${r.stdout}${r.stderr}`.match(TEMP_PASSWORD_RE)).toBeNull();
      }
      expect(await passwordHash()).toBe(hash);
    });

    it('--credentials-file: senha nova no arquivo 0600 (nunca no stdout); e-mail inexistente sai com código 2', async () => {
      await lockOut();
      const path = join(dir, 'senha-recuperada.txt');
      const ok = await cli(['--non-interactive', '--yes', '--credentials-file', path], {
        SL_RECOVER_EMAIL: ADMIN_EMAIL,
      });
      expect(ok.code, ok.stderr).toBe(0);
      expect(ok.stdout).toContain(boot.admin.name);
      expect(ok.stdout).toContain(path);
      expect(`${ok.stdout}${ok.stderr}`.match(TEMP_PASSWORD_RE)).toBeNull();

      expect((await stat(path)).mode & 0o777).toBe(0o600);
      const saved = (await readFile(path, 'utf8')).match(TEMP_PASSWORD_RE);
      expect(saved).toHaveLength(1);
      const state = await adminState();
      expect(await verifyPassword(state.user.passwordHash, saved![0])).toBe(true);
      expect(state.user.mfaLockedUntil).toBeNull();
      expect(state.loginAttempts).toBe(0);
      expect(state.totp).toHaveLength(0);

      const otherPath = join(dir, 'inexistente.txt');
      const unknown = await cli([
        '--non-interactive',
        '--yes',
        '--email',
        'ninguem@exemplo.test',
        '--credentials-file',
        otherPath,
      ]);
      expect(unknown.code).toBe(2);
      expect(unknown.stderr).toContain('Nenhum usuário');
      await expect(stat(otherPath)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });
});
