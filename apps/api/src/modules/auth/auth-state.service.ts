import { Injectable } from '@nestjs/common';
import type { AuthStatus } from '@sl/contracts';
import { AccessService } from '../../core/access/access.service.js';
import { userRequiresMfa } from '../../core/access/effective-permissions.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { CookieDirectives } from '../../core/auth/cookies.js';
import type { AuthTenantState } from '../../core/auth/request-auth.js';
import { type IssuedSession, SessionService } from '../../core/auth/session.service.js';
import { TrustedDeviceService } from '../../core/auth/trusted-device.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { nextAuthStep, toSessionStep } from './auth-steps.js';

/** Estado do usuário que decide o próximo passo do login. */
export interface LoginState {
  readonly user: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly passwordHash: string;
    readonly status: string;
    readonly mustChangePassword: boolean;
    readonly temporaryPasswordExpiresAt: Date | null;
  };
  readonly tenant: AuthTenantState;
  readonly mfaEnrolled: boolean;
  readonly mfaRequired: boolean;
  /** Primeira unidade acessível (unidade ativa inicial da sessão completa). */
  readonly defaultUnitId: string | null;
}

/**
 * Leitura do estado do login e conclusão de passos, compartilhadas pelo login, pela
 * verificação/cadastro do MFA e pela troca obrigatória de senha.
 */
@Injectable()
export class AuthStateService {
  constructor(
    private readonly access: AccessService,
    private readonly sessions: SessionService,
    private readonly devices: TrustedDeviceService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async load(tx: TenantTransactionClient, tenantId: string, userId: string): Promise<LoginState> {
    // Consultas em sequência: uma transação usa uma única conexão.
    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        passwordHash: true,
        status: true,
        mustChangePassword: true,
        temporaryPasswordExpiresAt: true,
      },
    });
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        sessionIdleMinutes: true,
        sessionMaxHours: true,
        mfaReauthIdleHours: true,
        mfaRequiredForAll: true,
      },
    });
    const totp = await tx.mfaTotp.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
      select: { confirmedAt: true },
    });
    const access = await this.access.load(tx, userId);
    return {
      user,
      tenant,
      mfaEnrolled: (totp?.confirmedAt ?? null) !== null,
      mfaRequired: userRequiresMfa(access.grants, tenant.mfaRequiredForAll),
      defaultUnitId: access.units[0]?.id ?? null,
    };
  }

  /** Senha provisória vencida (72 h). */
  temporaryPasswordExpired(state: LoginState): boolean {
    const expiresAt = state.user.temporaryPasswordExpiresAt;
    return state.user.mustChangePassword && (expiresAt === null || expiresAt <= this.clock.now());
  }

  /**
   * Leva uma sessão existente ao próximo passo (token novo). Ao concluir o login, registra
   * `auth.login_succeeded` e `last_login_at`.
   */
  async advance(
    tx: TenantTransactionClient,
    input: {
      sessionId: string;
      state: LoginState;
      mfaSatisfied: boolean;
      mustChangePassword?: boolean;
      mfaEnrolled?: boolean;
      mfaVerified?: boolean;
      /** Senha conferida agora (troca da senha provisória). */
      passwordVerified?: boolean;
      client: ClientInfo;
      via: string;
    },
  ): Promise<{ status: AuthStatus; session: IssuedSession }> {
    const { state } = input;
    const status = nextAuthStep({
      mfaEnrolled: input.mfaEnrolled ?? state.mfaEnrolled,
      mfaSatisfied: input.mfaSatisfied,
      mustChangePassword: input.mustChangePassword ?? state.user.mustChangePassword,
      mfaRequired: state.mfaRequired,
    });
    const session = await this.sessions.advance(tx, input.sessionId, {
      step: toSessionStep(status),
      tenant: state.tenant,
      activeUnitId: status === 'authenticated' ? state.defaultUnitId : null,
      mfaVerified: input.mfaVerified ?? false,
      passwordVerified: input.passwordVerified ?? false,
    });
    if (status === 'authenticated') await this.completeLogin(tx, state, session.id, input.client, input.via);
    return { status, session };
  }

  async completeLogin(
    tx: TenantTransactionClient,
    state: LoginState,
    sessionId: string,
    client: ClientInfo,
    via: string,
  ): Promise<void> {
    await tx.user.update({ where: { id: state.user.id }, data: { lastLoginAt: this.clock.now() } });
    await this.audit.record(
      {
        tenantId: state.tenant.id,
        action: 'auth.login_succeeded',
        outcome: 'success',
        actorUserId: state.user.id,
        actorSessionId: sessionId,
        entityType: 'user',
        entityId: state.user.id,
        entityLabel: state.user.name,
        changes: { via },
        client,
      },
      tx,
    );
  }

  /**
   * "Lembrar este dispositivo" depois de um MFA bem-sucedido: substitui o dispositivo do cookie
   * (se for deste usuário) por um novo; sem lembrar, revoga o do cookie e manda apagá-lo.
   */
  async rememberDevice(
    tx: TenantTransactionClient,
    input: {
      tenantId: string;
      userId: string;
      remember: boolean;
      currentToken: string | null;
      client: ClientInfo;
    },
  ): Promise<Pick<CookieDirectives, 'device' | 'clearDevice'>> {
    const current = await this.devices.findByToken(tx, input.currentToken);
    if (current && current.userId === input.userId) await this.devices.revoke(tx, current.id, input.userId);
    if (!input.remember) return { clearDevice: current !== null || input.currentToken !== null };
    const device = await this.devices.create(tx, {
      tenantId: input.tenantId,
      userId: input.userId,
      userAgent: input.client.userAgent,
    });
    return { device: { token: device.token, expiresAt: device.expiresAt } };
  }
}
