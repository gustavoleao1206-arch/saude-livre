import { randomBytes } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { AuthStatus } from '@sl/contracts';
import { AuditService } from '../../core/audit/audit.service.js';
import { TokenHasher } from '../../core/auth/auth-crypto.service.js';
import type { CookieDirectives } from '../../core/auth/cookies.js';
import { isCommonPassword } from '../../core/auth/password-policy.js';
import { hashPassword, verifyPassword } from '../../core/auth/passwords.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { SessionService } from '../../core/auth/session.service.js';
import { TrustedDeviceService } from '../../core/auth/trusted-device.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { AuthLookupService } from '../../core/tenancy/auth-lookup.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { AuthStateService } from './auth-state.service.js';
import { nextAuthStep, toSessionStep } from './auth-steps.js';
import { LoginAttemptsService } from './login-attempts.service.js';

export interface AuthStepResult extends CookieDirectives {
  readonly status: AuthStatus;
}

/** Texto de `detail` do bloqueio (o web também tem `retryAfterSeconds`). */
export function lockedDetail(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Tente novamente em cerca de ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`;
}

export const accountLocked = (retryAfterSeconds: number): ProblemException =>
  new ProblemException('auth.account_locked', { retryAfterSeconds, detail: lockedDetail(retryAfterSeconds) });

/**
 * Login com e-mail e senha, troca obrigatória da senha provisória e logout (M01 2.4.5–2.4.9).
 * Mensagens sempre genéricas: e-mail inexistente e senha errada respondem igual
 * (`auth.invalid_credentials`), com o mesmo custo (hash fictício) e a mesma contagem de falhas.
 */
@Injectable()
export class AuthService implements OnModuleInit {
  private dummyHash?: Promise<string>;

  constructor(
    private readonly lookup: AuthLookupService,
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly attempts: LoginAttemptsService,
    private readonly state: AuthStateService,
    private readonly sessions: SessionService,
    private readonly devices: TrustedDeviceService,
    private readonly tokens: TokenHasher,
    private readonly audit: AuditService,
  ) {}

  /** Calcula o hash fictício na subida: a primeira tentativa com e-mail inexistente não fica mais lenta. */
  async onModuleInit(): Promise<void> {
    await this.getDummyHash();
  }

  async login(
    input: { email: string; password: string },
    client: ClientInfo,
    cookies: { sessionToken: string | null; deviceToken: string | null },
  ): Promise<AuthStepResult> {
    const account = await this.lookup.findUserByEmail(input.email);

    const gate = this.attempts.gate(input.email, account);
    if (gate.locked) {
      if (account) {
        await this.audit.record({
          tenantId: account.tenantId,
          action: 'auth.login_failed',
          outcome: 'failure',
          entityType: 'user',
          entityId: account.id,
          changes: { reason: 'account_locked' },
          client,
        });
      }
      throw accountLocked(gate.retryAfterSeconds);
    }
    await this.clock.sleep(gate.delayMs);

    // Sempre um argon2id: e-mail inexistente custa o mesmo que senha errada.
    const passwordOk = await verifyPassword(account?.passwordHash ?? (await this.getDummyHash()), input.password);
    if (!account || !passwordOk) {
      const failure = await this.attempts.recordPasswordFailure(input.email, account, client);
      if (failure.locked) throw accountLocked(failure.retryAfterSeconds);
      throw new ProblemException('auth.invalid_credentials');
    }

    // Daqui em diante a senha conferiu: só agora as respostas específicas (2.4.6).
    if (account.status !== 'active') {
      await this.auditLoginFailure(account.tenantId, account.id, 'account_disabled', client);
      throw new ProblemException('auth.account_disabled');
    }

    const outcome = await this.db.runAs({ tenantId: account.tenantId, userId: account.id }, async (tx) => {
      const state = await this.state.load(tx, account.tenantId, account.id);
      if (this.state.temporaryPasswordExpired(state)) return { expired: true as const };

      const device = state.mfaEnrolled
        ? await this.devices.findValid(tx, cookies.deviceToken, account.id, state.tenant.mfaReauthIdleHours)
        : null;
      const status = nextAuthStep({
        mfaEnrolled: state.mfaEnrolled,
        mfaSatisfied: device !== null,
        mustChangePassword: state.user.mustChangePassword,
        mfaRequired: state.mfaRequired,
      });
      // Com MFA pendente a contagem continua (zera só depois do código certo).
      if (status !== 'mfa_required') await this.attempts.reset(tx, account.id);

      const session = await this.sessions.create(tx, {
        tenantId: account.tenantId,
        userId: account.id,
        step: toSessionStep(status),
        tenant: state.tenant,
        activeUnitId: state.defaultUnitId,
        client,
      });
      if (device) {
        await this.devices.touch(tx, device, true);
        await this.audit.record(
          {
            tenantId: account.tenantId,
            action: 'auth.mfa_trusted_device_used',
            outcome: 'success',
            actorUserId: account.id,
            actorSessionId: session.id,
            entityType: 'trusted_device',
            entityId: device.id,
            entityLabel: state.user.name,
            client,
          },
          tx,
        );
      }
      if (status === 'authenticated') {
        await this.state.completeLogin(tx, state, session.id, client, device ? 'trusted_device' : 'password');
      }
      return { expired: false as const, status, session };
    });

    if (outcome.expired) {
      await this.auditLoginFailure(account.tenantId, account.id, 'temporary_password_expired', client);
      throw new ProblemException('auth.temporary_password_expired');
    }
    await this.endPreviousSession(cookies.sessionToken, outcome.session.id);
    return { status: outcome.status, session: outcome.session };
  }

  /**
   * Troca obrigatória da senha provisória (passo `password_change_required`). Recusa senha
   * comum e senha igual à provisória; encerra as outras sessões e revoga os dispositivos
   * confiáveis, menos o deste navegador (validado no MFA deste mesmo login).
   */
  async changeRequiredPassword(
    auth: RequestAuth,
    newPassword: string,
    client: ClientInfo,
    deviceToken: string | null,
  ): Promise<AuthStepResult> {
    const { tenantId, userId } = auth.session;
    const before = await this.db.runAs({ tenantId, userId }, (tx) => this.state.load(tx, tenantId, userId));

    if (this.state.temporaryPasswordExpired(before)) {
      await this.db.runAs({ tenantId, userId }, async (tx) => {
        await this.sessions.revoke(tx, auth.session.id, 'temporary_password_expired');
        await this.audit.record(
          {
            tenantId,
            action: 'auth.login_failed',
            outcome: 'failure',
            actorUserId: userId,
            actorSessionId: auth.session.id,
            entityType: 'user',
            entityId: userId,
            entityLabel: before.user.name,
            changes: { reason: 'temporary_password_expired' },
            client,
          },
          tx,
        );
      });
      throw new ProblemException('auth.temporary_password_expired');
    }
    await this.assertAcceptablePassword(newPassword, before);
    const passwordHash = await hashPassword(newPassword);

    return this.db.runAs({ tenantId, userId }, async (tx) => {
      const now = this.clock.now();
      await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          mustChangePassword: false,
          temporaryPasswordExpiresAt: null,
          passwordChangedAt: now,
          failedAttempts: 0,
          lockedUntil: null,
        },
      });
      const keep = await this.devices.findValid(tx, deviceToken, userId, before.tenant.mfaReauthIdleHours);
      const sessionsRevoked = await this.sessions.revokeUserSessions(tx, userId, 'password_changed', {
        exceptSessionId: auth.session.id,
      });
      const devicesRevoked = await this.devices.revokeUserDevices(tx, userId, { exceptDeviceId: keep?.id ?? null });
      await this.audit.record(
        {
          tenantId,
          action: 'auth.password_changed',
          outcome: 'success',
          actorUserId: userId,
          actorSessionId: auth.session.id,
          entityType: 'user',
          entityId: userId,
          entityLabel: before.user.name,
          changes: { reason: 'temporary_password', sessionsRevoked, devicesRevoked },
          client,
        },
        tx,
      );
      // Passos anteriores já cumpridos nesta sessão (o MFA, se cadastrado, vem antes da troca).
      const { status, session } = await this.state.advance(tx, {
        sessionId: auth.session.id,
        state: before,
        mfaSatisfied: true,
        mustChangePassword: false,
        client,
        via: 'password_change',
      });
      return { status, session };
    });
  }

  /** Encerra a sessão do cookie (se houver). Sempre 204: logout é idempotente. */
  async logout(sessionToken: string | null, client: ClientInfo): Promise<void> {
    if (!sessionToken) return;
    const found = await this.lookup.findSessionByTokenHash(this.tokens.hash('session', sessionToken));
    if (!found || found.revokedAt !== null) return;
    await this.db.runAs({ tenantId: found.tenantId, userId: found.userId }, async (tx) => {
      const revoked = await this.sessions.revoke(tx, found.id, 'logout');
      if (!revoked) return;
      await this.audit.record(
        {
          tenantId: found.tenantId,
          action: 'auth.logout',
          outcome: 'success',
          actorUserId: found.userId,
          actorSessionId: found.id,
          entityType: 'session',
          entityId: found.id,
          client,
        },
        tx,
      );
    });
  }

  /** Política de senha: lista de senhas comuns e reutilização da senha atual/provisória. */
  async assertAcceptablePassword(
    newPassword: string,
    state: { user: { name: string; email: string; passwordHash: string } },
  ): Promise<void> {
    if (isCommonPassword(newPassword, { name: state.user.name, email: state.user.email })) {
      throw new ProblemException('auth.password_too_common');
    }
    if (await verifyPassword(state.user.passwordHash, newPassword)) {
      throw new ProblemException('auth.password_reused');
    }
  }

  private async auditLoginFailure(tenantId: string, userId: string, reason: string, client: ClientInfo): Promise<void> {
    await this.audit.record({
      tenantId,
      action: 'auth.login_failed',
      outcome: 'failure',
      entityType: 'user',
      entityId: userId,
      changes: { reason },
      client,
    });
  }

  /** Um novo login no mesmo navegador encerra a sessão anterior (de qualquer usuário). */
  private async endPreviousSession(sessionToken: string | null, newSessionId: string): Promise<void> {
    if (!sessionToken) return;
    const previous = await this.lookup.findSessionByTokenHash(this.tokens.hash('session', sessionToken));
    if (!previous || previous.revokedAt !== null || previous.id === newSessionId) return;
    await this.db.runAs({ tenantId: previous.tenantId, userId: previous.userId }, (tx) =>
      this.sessions.revoke(tx, previous.id, 'replaced'),
    );
  }

  /** Hash argon2id de uma senha aleatória, calculado uma vez (comparação de e-mail inexistente). */
  private getDummyHash(): Promise<string> {
    this.dummyHash ??= hashPassword(randomBytes(32).toString('base64url'));
    return this.dummyHash;
  }
}
