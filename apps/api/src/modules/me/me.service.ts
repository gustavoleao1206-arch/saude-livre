import { Injectable } from '@nestjs/common';
import type { SessionContext, SessionList, TrustedDeviceList } from '@sl/contracts';
import { effectivePermissions, roleLabel, userRequiresMfa } from '../../core/access/effective-permissions.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { CookieDirectives } from '../../core/auth/cookies.js';
import { hashPassword, verifyPassword } from '../../core/auth/passwords.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { SessionService } from '../../core/auth/session.service.js';
import {
  isTrustedDeviceValid,
  TrustedDeviceService,
  trustedDeviceExpiry,
} from '../../core/auth/trusted-device.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { type ClientInfo, ipHint } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { accountLocked, AuthService } from '../auth/auth.service.js';
import { LoginAttemptsService } from '../auth/login-attempts.service.js';

/**
 * Meu perfil (M01 4.2): contexto da sessão, unidade ativa, troca de senha, sessões e
 * dispositivos confiáveis do PRÓPRIO usuário. Tudo filtrado por `user_id` da sessão (e pelo
 * tenant via RLS); id de outro usuário responde `resource.not_found`.
 */
@Injectable()
export class MeService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly sessions: SessionService,
    private readonly devices: TrustedDeviceService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly attempts: LoginAttemptsService,
  ) {}

  /** `SessionContext` da sessão completa (permissões efetivas da unidade ativa). */
  async context(auth: RequestAuth): Promise<SessionContext> {
    const activeUnitId = auth.activeUnitId;
    // Sem unidade acessível não há contexto de trabalho (o shell exige ao menos uma).
    if (activeUnitId === null || auth.units.length === 0) throw new ProblemException('access.forbidden');
    const totp = await this.db.run((tx) =>
      tx.mfaTotp.findUnique({
        where: { tenantId_userId: { tenantId: auth.session.tenantId, userId: auth.user.id } },
        select: { confirmedAt: true },
      }),
    );
    return {
      user: {
        id: auth.user.id,
        name: auth.user.name,
        email: auth.user.email,
        avatarUrl: null,
        roleLabel: roleLabel(auth.grants, activeUnitId) || 'Usuário',
        mfaEnrolled: (totp?.confirmedAt ?? null) !== null,
        mfaRequired: userRequiresMfa(auth.grants),
        mustChangePassword: auth.user.mustChangePassword,
      },
      tenant: { id: auth.tenant.id, name: auth.tenant.name },
      units: auth.units.map((u) => ({ ...u })),
      activeUnitId,
      permissions: effectivePermissions(auth.grants, activeUnitId),
      session: {
        expiresAt: auth.session.expiresAt.toISOString(),
        idleExpiresAt: auth.session.idleExpiresAt.toISOString(),
      },
    };
  }

  /** Troca a unidade ativa (já validada contra os vínculos pelo controller). Token renovado. */
  async changeActiveUnit(
    auth: RequestAuth,
    unitId: string,
    client: ClientInfo,
  ): Promise<{ context: SessionContext; cookies: CookieDirectives }> {
    const previous = auth.activeUnitId;
    const session = await this.db.run(async (tx) => {
      const rotated = await this.sessions.rotate(tx, auth.session.id, { activeUnitId: unitId });
      await this.audit.record(
        {
          tenantId: auth.session.tenantId,
          action: 'me.active_unit_changed',
          outcome: 'success',
          actorUserId: auth.user.id,
          actorSessionId: auth.session.id,
          unitId,
          entityType: 'unit',
          entityId: unitId,
          entityLabel: auth.units.find((u) => u.id === unitId)?.code ?? null,
          changes: { from: previous, to: unitId },
          client,
        },
        tx,
      );
      return rotated;
    });
    const context = await this.context({ ...auth, activeUnitId: unitId, requestUnitId: unitId });
    return { context, cookies: { session } };
  }

  /**
   * Troca de senha pelo próprio usuário: confere a atual, aplica a política, encerra as outras
   * sessões, revoga TODOS os dispositivos confiáveis e renova o token da sessão atual.
   *
   * A senha atual é uma credencial: usa a MESMA contagem e o MESMO bloqueio do login (2.4.6) —
   * reserva antes de conferir, atraso progressivo, 423 enquanto houver bloqueio (até com a senha
   * certa) e, na 10ª falha, bloqueio da conta e encerramento da sessão usada nas tentativas.
   */
  async changePassword(
    auth: RequestAuth,
    input: { currentPassword: string; newPassword: string },
    client: ClientInfo,
  ): Promise<CookieDirectives> {
    const { tenantId } = auth.session;
    const userId = auth.user.id;
    const failureEvent = (reason: string) => ({
      tenantId,
      action: 'auth.password_changed' as const,
      outcome: 'failure' as const,
      actorUserId: userId,
      actorSessionId: auth.session.id,
      entityType: 'user' as const,
      entityId: userId,
      entityLabel: auth.user.name,
      changes: { reason },
      client,
    });

    const reservation = await this.attempts.reserveAccount(tenantId, userId);
    if (reservation.kind === 'locked') {
      await this.audit.record(failureEvent('account_locked'));
      throw accountLocked(reservation.retryAfterSeconds);
    }
    await this.clock.sleep(reservation.delayMs);

    const user = await this.db.run((tx) =>
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true, passwordHash: true } }),
    );
    if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
      const failure = await this.attempts.failAccount(tenantId, userId, client, async (tx, outcome) => {
        await this.audit.record(failureEvent(outcome.locked ? 'account_locked' : 'current_password_invalid'), tx);
        // Bloqueou agora: a sessão usada nas tentativas é encerrada.
        if (outcome.lockedNow) await this.sessions.revoke(tx, auth.session.id, 'account_locked');
      });
      if (failure.locked) throw accountLocked(failure.retryAfterSeconds);
      throw new ProblemException('auth.current_password_invalid');
    }
    // Senha atual certa: zera a contagem (sem apagar um bloqueio vigente).
    await this.attempts.succeedAccount(tenantId, userId);
    await this.auth.assertAcceptablePassword(input.newPassword, { user, tenant: auth.tenant });
    const passwordHash = await hashPassword(input.newPassword);

    const session = await this.db.run(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt: this.clock.now() } });
      const sessionsRevoked = await this.sessions.revokeUserSessions(tx, userId, 'password_changed', {
        exceptSessionId: auth.session.id,
      });
      const devicesRevoked = await this.devices.revokeUserDevices(tx, userId);
      await this.audit.record(
        {
          tenantId,
          action: 'auth.password_changed',
          outcome: 'success',
          actorUserId: userId,
          actorSessionId: auth.session.id,
          entityType: 'user',
          entityId: userId,
          entityLabel: user.name,
          changes: { reason: 'user_request', sessionsRevoked, devicesRevoked },
          client,
        },
        tx,
      );
      return this.sessions.rotate(tx, auth.session.id);
    });
    return { session, clearDevice: true };
  }

  async listSessions(auth: RequestAuth): Promise<SessionList> {
    const now = this.clock.now();
    const rows = await this.db.run((tx) =>
      tx.session.findMany({
        where: {
          userId: auth.user.id,
          revokedAt: null,
          authStep: null,
          expiresAt: { gt: now },
          idleExpiresAt: { gt: now },
        },
        select: { id: true, createdAt: true, lastSeenAt: true, expiresAt: true, ip: true, userAgent: true },
        orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
      }),
    );
    return {
      items: rows.map((s) => ({
        id: s.id,
        current: s.id === auth.session.id,
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
        ipHint: ipHint(s.ip),
        userAgent: s.userAgent,
      })),
    };
  }

  /** Encerra uma sessão do próprio usuário (a atual inclusive: equivale ao logout). */
  async revokeSession(auth: RequestAuth, sessionId: string, client: ClientInfo): Promise<CookieDirectives> {
    const revoked = await this.db.run(async (tx) => {
      const target = await tx.session.findFirst({
        where: { id: sessionId, userId: auth.user.id, revokedAt: null },
        select: { id: true },
      });
      if (!target) return false;
      await this.sessions.revoke(tx, target.id, 'revoked_by_user');
      await this.audit.record(
        {
          tenantId: auth.session.tenantId,
          action: 'auth.session_revoked',
          outcome: 'success',
          actorUserId: auth.user.id,
          actorSessionId: auth.session.id,
          entityType: 'session',
          entityId: target.id,
          entityLabel: auth.user.name,
          changes: { scope: target.id === auth.session.id ? 'current' : 'single' },
          client,
        },
        tx,
      );
      return true;
    });
    if (!revoked) throw new ProblemException('resource.not_found');
    return sessionId === auth.session.id ? { clearSession: true } : {};
  }

  /** Encerra as OUTRAS sessões e revoga os OUTROS dispositivos confiáveis. */
  async revokeOtherSessions(auth: RequestAuth, client: ClientInfo): Promise<void> {
    await this.db.run(async (tx) => {
      const sessionsRevoked = await this.sessions.revokeUserSessions(tx, auth.user.id, 'revoked_by_user', {
        exceptSessionId: auth.session.id,
      });
      const devicesRevoked = await this.devices.revokeUserDevices(tx, auth.user.id, {
        exceptDeviceId: auth.trustedDeviceId,
      });
      const base = {
        tenantId: auth.session.tenantId,
        outcome: 'success' as const,
        actorUserId: auth.user.id,
        actorSessionId: auth.session.id,
        entityLabel: auth.user.name,
        client,
      };
      await this.audit.record(
        {
          ...base,
          action: 'auth.session_revoked',
          entityType: 'session',
          changes: { scope: 'others', sessionsRevoked },
        },
        tx,
      );
      if (devicesRevoked > 0) {
        await this.audit.record(
          {
            ...base,
            action: 'auth.trusted_device_revoked',
            entityType: 'trusted_device',
            changes: { scope: 'others', devicesRevoked },
          },
          tx,
        );
      }
    });
  }

  async listTrustedDevices(auth: RequestAuth): Promise<TrustedDeviceList> {
    const now = this.clock.now();
    const reauthHours = auth.tenant.mfaReauthIdleHours;
    const rows = await this.db.run((tx) =>
      tx.trustedDevice.findMany({
        where: { userId: auth.user.id, revokedAt: null, expiresAt: { gt: now } },
        select: {
          id: true,
          userId: true,
          createdAt: true,
          lastUsedAt: true,
          expiresAt: true,
          revokedAt: true,
          userAgent: true,
        },
        orderBy: [{ lastUsedAt: 'desc' }, { id: 'desc' }],
      }),
    );
    return {
      items: rows
        .filter((d) => isTrustedDeviceValid(d, now, reauthHours))
        .map((d) => ({
          id: d.id,
          createdAt: d.createdAt.toISOString(),
          lastUsedAt: d.lastUsedAt.toISOString(),
          expiresAt: trustedDeviceExpiry(d, reauthHours).toISOString(),
          userAgent: d.userAgent,
          current: d.id === auth.trustedDeviceId,
        })),
    };
  }

  async revokeTrustedDevice(auth: RequestAuth, deviceId: string, client: ClientInfo): Promise<CookieDirectives> {
    const revoked = await this.db.run(async (tx) => {
      const ok = await this.devices.revoke(tx, deviceId, auth.user.id);
      if (!ok) return false;
      await this.audit.record(
        {
          tenantId: auth.session.tenantId,
          action: 'auth.trusted_device_revoked',
          outcome: 'success',
          actorUserId: auth.user.id,
          actorSessionId: auth.session.id,
          entityType: 'trusted_device',
          entityId: deviceId,
          entityLabel: auth.user.name,
          changes: { scope: deviceId === auth.trustedDeviceId ? 'current' : 'single' },
          client,
        },
        tx,
      );
      return true;
    });
    if (!revoked) throw new ProblemException('resource.not_found');
    return deviceId === auth.trustedDeviceId ? { clearDevice: true } : {};
  }

  /** Revoga TODOS os dispositivos confiáveis, inclusive o atual. */
  async revokeAllTrustedDevices(auth: RequestAuth, client: ClientInfo): Promise<CookieDirectives> {
    await this.db.run(async (tx) => {
      const devicesRevoked = await this.devices.revokeUserDevices(tx, auth.user.id);
      await this.audit.record(
        {
          tenantId: auth.session.tenantId,
          action: 'auth.trusted_device_revoked',
          outcome: 'success',
          actorUserId: auth.user.id,
          actorSessionId: auth.session.id,
          entityType: 'trusted_device',
          entityLabel: auth.user.name,
          changes: { scope: 'all', devicesRevoked },
          client,
        },
        tx,
      );
    });
    return { clearDevice: true };
  }
}
