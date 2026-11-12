import { Injectable } from '@nestjs/common';
import { type MfaEnrollRequest, type MfaEnrollResponse, MFA_ENROLL_PASSWORD_WINDOW_MINUTES } from '@sl/contracts';
import { AuditService } from '../../core/audit/audit.service.js';
import { TokenHasher } from '../../core/auth/auth-crypto.service.js';
import { SecretBox } from '../../core/crypto/secret-box.js';
import { generateRecoveryCodes } from '../../core/auth/recovery-codes.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { SessionService } from '../../core/auth/session.service.js';
import { TrustedDeviceService } from '../../core/auth/trusted-device.service.js';
import { base32Encode, generateTotpSecret, otpauthUri, verifyTotp } from '../../core/auth/totp.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { AuthStateService } from './auth-state.service.js';
import { accountLocked, type AuthStepResult } from './auth.service.js';
import { CurrentPasswordService } from './current-password.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';

/** Nome exibido no aplicativo autenticador. */
export const TOTP_ISSUER = 'Saúde Livre';

/** Dados associados da cifra do segredo: o texto cifrado só vale para este usuário. */
const totpAad = (tenantId: string, userId: string): string => `mfa_totp:${tenantId}:${userId}`;

type VerifyOutcome =
  | { kind: 'ok'; result: AuthStepResult }
  | { kind: 'invalid'; field: 'code' | 'recoveryCode' }
  | { kind: 'locked'; retryAfterSeconds: number }
  | { kind: 'suspended' };

const MINUTE = 60_000;

const INVALID_CODE_MESSAGE = 'Código inválido. Confira o aplicativo autenticador e tente de novo.';

/**
 * MFA TOTP (M01 2.4.8): verificação no login (código do app ou de recuperação), cadastro
 * (passo `mfa_enrollment_required` ou MFA opcional numa sessão completa) e dispositivo
 * confiável. O segredo fica cifrado (AES-256-GCM); os códigos de recuperação, só como HMAC.
 */
@Injectable()
export class MfaService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly secrets: SecretBox,
    private readonly tokens: TokenHasher,
    private readonly sessions: SessionService,
    private readonly state: AuthStateService,
    private readonly attempts: LoginAttemptsService,
    private readonly audit: AuditService,
    private readonly devices: TrustedDeviceService,
    private readonly currentPassword: CurrentPasswordService,
  ) {}

  /**
   * `POST /auth/mfa/verify` (passo `mfa_required`). Bloqueio, conferência e contagem da falha
   * acontecem numa ÚNICA transação com lock da linha do usuário: verificações simultâneas são
   * avaliadas uma de cada vez e nunca passam de 10 falhas por janela de bloqueio. As falhas são
   * SEGUIDAS (S8): a janela dobra a cada 10 e, no teto, só o reset do administrador libera
   * (`auth.mfa_locked`).
   */
  async verify(
    auth: RequestAuth,
    input: { code?: string; recoveryCode?: string; rememberDevice: boolean },
    client: ClientInfo,
    deviceToken: string | null,
  ): Promise<AuthStepResult> {
    const { tenantId, userId } = auth.session;
    const outcome = await this.db.runAs({ tenantId, userId }, async (tx): Promise<VerifyOutcome> => {
      const { counter, gate } = await this.attempts.lockMfa(tx, userId);
      if (gate.kind === 'suspended') return { kind: 'suspended' };
      if (gate.kind === 'locked') return { kind: 'locked', retryAfterSeconds: gate.retryAfterSeconds };

      const method = input.code !== undefined ? 'totp' : 'recovery_code';
      const accepted =
        input.code !== undefined
          ? await this.acceptTotp(tx, tenantId, userId, input.code)
          : await this.acceptRecoveryCode(tx, userId, input.recoveryCode ?? '');
      if (!accepted) {
        // Falha contada na MESMA transação (com o lock), e auditada junto.
        const failure = await this.attempts.recordMfaFailure(tx, tenantId, userId, counter, client);
        await this.audit.record(
          {
            tenantId,
            action: 'auth.mfa_failed',
            outcome: 'failure',
            actorUserId: userId,
            actorSessionId: auth.session.id,
            entityType: 'user',
            entityId: userId,
            entityLabel: auth.user.name,
            changes: { method },
            client,
          },
          tx,
        );
        if (failure.suspendedNow) return { kind: 'suspended' };
        return failure.lockedNow
          ? { kind: 'locked', retryAfterSeconds: failure.retryAfterSeconds }
          : { kind: 'invalid', field: input.code !== undefined ? 'code' : 'recoveryCode' };
      }

      await this.attempts.resetMfa(tx, userId);
      const state = await this.state.load(tx, tenantId, userId);
      const audited = {
        tenantId,
        actorUserId: userId,
        actorSessionId: auth.session.id,
        entityType: 'user' as const,
        entityId: userId,
        entityLabel: state.user.name,
        client,
      };
      await this.audit.record({ ...audited, action: 'auth.mfa_verified', outcome: 'success', changes: { method } }, tx);
      if (method === 'recovery_code') {
        const remaining = await tx.mfaRecoveryCode.count({ where: { userId, usedAt: null } });
        await this.audit.record(
          { ...audited, action: 'auth.recovery_code_used', outcome: 'success', changes: { remaining } },
          tx,
        );
      }
      const deviceDirectives = await this.state.rememberDevice(tx, {
        tenantId,
        userId,
        remember: input.rememberDevice,
        currentToken: deviceToken,
        client,
      });
      const { status, session } = await this.state.advance(tx, {
        sessionId: auth.session.id,
        state,
        mfaSatisfied: true,
        mfaVerified: true,
        client,
        via: method,
      });
      return { kind: 'ok', result: { status, session, ...deviceDirectives } };
    });

    if (outcome.kind === 'ok') return outcome.result;
    if (outcome.kind === 'suspended') throw new ProblemException('auth.mfa_locked');
    if (outcome.kind === 'locked') throw accountLocked(outcome.retryAfterSeconds);
    throw new ProblemException('auth.mfa_invalid', {
      errors: [{ path: outcome.field, message: INVALID_CODE_MESSAGE }],
    });
  }

  /**
   * `POST /auth/mfa/enroll`: novo segredo. Revisão final do M01 (S2) — quem cadastra o autenticador
   * prova ser o titular:
   * - a senha atual (`currentPassword`) é exigida, EXCETO na sessão pré-autenticação do primeiro
   *   acesso (passo `mfa_enrollment_required`) com a senha conferida há no máximo
   *   `MFA_ENROLL_PASSWORD_WINDOW_MINUTES` — numa sessão completa (MFA opcional) e na sessão
   *   rebaixada ao passo do cadastro (`password_verified_at` limpo), sempre;
   * - um cadastro não confirmado iniciado por OUTRA sessão só é substituído com a senha atual;
   * sem ela → `auth.password_confirmation_required`. A senha atual errada conta na sessão
   * (`CurrentPasswordService`).
   */
  async enroll(auth: RequestAuth, input: MfaEnrollRequest, client: ClientInfo): Promise<MfaEnrollResponse> {
    const { tenantId, userId } = auth.session;
    const pending = await this.db.runAs({ tenantId, userId }, (tx) =>
      tx.mfaTotp.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: { confirmedAt: true, enrollingSessionId: true },
      }),
    );
    // Já cadastrado: a resposta não depende da senha (nem a confere).
    if (pending?.confirmedAt) throw new ProblemException('auth.mfa_already_enrolled');

    let proven = false;
    if (input.currentPassword !== undefined) {
      await this.currentPassword.verify(auth, input.currentPassword, (reason) => ({
        tenantId,
        action: 'auth.mfa_enrolled',
        outcome: 'failure',
        actorUserId: userId,
        actorSessionId: auth.session.id,
        entityType: 'user',
        entityId: userId,
        entityLabel: auth.user.name,
        changes: { reason },
        client,
      }));
      proven = true;
    } else if (!this.freshFirstAccess(auth) || this.pendingElsewhere(pending, auth.session.id)) {
      throw new ProblemException('auth.password_confirmation_required');
    }

    return this.db.runAs({ tenantId, userId }, async (tx) => {
      const existing = await tx.mfaTotp.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: { confirmedAt: true, enrollingSessionId: true },
      });
      if (existing?.confirmedAt) throw new ProblemException('auth.mfa_already_enrolled');
      if (!proven && this.pendingElsewhere(existing, auth.session.id)) {
        throw new ProblemException('auth.password_confirmation_required');
      }

      const secret = generateTotpSecret();
      const sealed = this.secrets.seal(secret, totpAad(tenantId, userId));
      const now = this.clock.now();
      await tx.mfaTotp.upsert({
        where: { tenantId_userId: { tenantId, userId } },
        create: {
          tenantId,
          userId,
          secretCiphertext: sealed,
          enrollingSessionId: auth.session.id,
          createdAt: now,
          updatedAt: now,
        },
        update: {
          secretCiphertext: sealed,
          confirmedAt: null,
          lastUsedStep: null,
          enrollingSessionId: auth.session.id,
          updatedAt: now,
        },
      });
      return {
        otpauthUri: otpauthUri({ secret, issuer: TOTP_ISSUER, account: auth.user.email }),
        secret: base32Encode(secret),
      };
    });
  }

  /** Primeiro acesso: sessão pré-auth no passo do cadastro, com a senha conferida há pouco. */
  private freshFirstAccess(auth: RequestAuth): boolean {
    const verifiedAt = auth.session.passwordVerifiedAt;
    return (
      auth.session.authStep === 'mfa_enrollment_required' &&
      verifiedAt !== null &&
      this.clock.now().getTime() - verifiedAt.getTime() <= MFA_ENROLL_PASSWORD_WINDOW_MINUTES * MINUTE
    );
  }

  /** Há um cadastro não confirmado iniciado por outra sessão (ou de origem desconhecida). */
  private pendingElsewhere(
    pending: { confirmedAt: Date | null; enrollingSessionId: string | null } | null,
    sessionId: string,
  ): boolean {
    return pending !== null && pending.confirmedAt === null && pending.enrollingSessionId !== sessionId;
  }

  /** `POST /auth/mfa/enroll/confirm`: confirma com um código e gera os 10 códigos de recuperação. */
  async confirmEnrollment(
    auth: RequestAuth,
    input: { code: string; rememberDevice: boolean },
    client: ClientInfo,
    deviceToken: string | null,
  ): Promise<AuthStepResult & { recoveryCodes: string[] }> {
    const { tenantId, userId } = auth.session;
    const outcome = await this.db.runAs({ tenantId, userId }, async (tx) => {
      const totp = await tx.mfaTotp.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: { secretCiphertext: true, confirmedAt: true, enrollingSessionId: true },
      });
      if (totp?.confirmedAt) throw new ProblemException('auth.mfa_already_enrolled');
      // Só a sessão que iniciou o cadastro (e viu o segredo) confirma (S2).
      if (!totp || totp.enrollingSessionId !== auth.session.id) return null;
      const secret = this.secrets.open(totp.secretCiphertext, totpAad(tenantId, userId));
      const step = verifyTotp(secret, input.code, this.clock.now());
      if (step === null) return null;

      const now = this.clock.now();
      await tx.mfaTotp.update({
        where: { tenantId_userId: { tenantId, userId } },
        data: { confirmedAt: now, lastUsedStep: step, enrollingSessionId: null, updatedAt: now },
      });
      // S2: o autenticador novo encerra as OUTRAS sessões e TODOS os dispositivos confiáveis
      // anteriores — quem cadastrou no lugar do titular não segue com outra sessão aberta.
      const sessionsRevoked = await this.sessions.revokeUserSessions(tx, userId, 'mfa_enrolled', {
        exceptSessionId: auth.session.id,
      });
      const devicesRevoked = await this.devices.revokeUserDevices(tx, userId);
      const recoveryCodes = generateRecoveryCodes();
      await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
      await tx.mfaRecoveryCode.createMany({
        data: recoveryCodes.map((code) => ({
          tenantId,
          userId,
          codeHash: this.tokens.hash('recovery_code', code),
          createdAt: now,
        })),
      });
      await this.audit.record(
        {
          tenantId,
          action: 'auth.mfa_enrolled',
          outcome: 'success',
          actorUserId: userId,
          actorSessionId: auth.session.id,
          entityType: 'user',
          entityId: userId,
          entityLabel: auth.user.name,
          changes: { recoveryCodes: recoveryCodes.length, sessionsRevoked, devicesRevoked },
          client,
        },
        tx,
      );
      const deviceDirectives = await this.state.rememberDevice(tx, {
        tenantId,
        userId,
        remember: input.rememberDevice,
        currentToken: deviceToken,
        client,
      });

      if (auth.session.authStep === null) {
        // MFA opcional ativado numa sessão completa: mudança de privilégio → token novo, e o
        // MFA fica registrado como cumprido nesta sessão.
        const session = await this.sessions.rotate(tx, auth.session.id, { mfaVerified: true });
        return { status: 'authenticated' as const, session, recoveryCodes, ...deviceDirectives };
      }
      const state = await this.state.load(tx, tenantId, userId);
      const { status, session } = await this.state.advance(tx, {
        sessionId: auth.session.id,
        state,
        mfaSatisfied: true,
        mfaVerified: true,
        client,
        via: 'mfa_enrollment',
      });
      return { status, session, recoveryCodes, ...deviceDirectives };
    });
    if (outcome) return outcome;

    await this.audit.record({
      tenantId,
      action: 'auth.mfa_failed',
      outcome: 'failure',
      actorUserId: userId,
      actorSessionId: auth.session.id,
      entityType: 'user',
      entityId: userId,
      entityLabel: auth.user.name,
      changes: { method: 'totp', stage: 'enrollment' },
      client,
    });
    throw new ProblemException('auth.mfa_invalid');
  }

  /** Código TOTP certo e de passo posterior ao último aceito (anti-replay atômico). */
  private async acceptTotp(
    tx: TenantTransactionClient,
    tenantId: string,
    userId: string,
    code: string,
  ): Promise<boolean> {
    const totp = await tx.mfaTotp.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
      select: { secretCiphertext: true, confirmedAt: true, lastUsedStep: true },
    });
    if (!totp?.confirmedAt) return false;
    const secret = this.secrets.open(totp.secretCiphertext, totpAad(tenantId, userId));
    const step = verifyTotp(secret, code, this.clock.now(), { lastUsedStep: totp.lastUsedStep });
    if (step === null) return false;
    // Só um pedido consegue gravar este passo: dois envios simultâneos do mesmo código não passam.
    const claimed = await tx.mfaTotp.updateMany({
      where: { tenantId, userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
      data: { lastUsedStep: step, updatedAt: this.clock.now() },
    });
    return claimed.count === 1;
  }

  /** Código de recuperação ainda não usado (uso único, marcado atomicamente). */
  private async acceptRecoveryCode(tx: TenantTransactionClient, userId: string, code: string): Promise<boolean> {
    const claimed = await tx.mfaRecoveryCode.updateMany({
      where: { userId, codeHash: this.tokens.hash('recovery_code', code), usedAt: null },
      data: { usedAt: this.clock.now() },
    });
    return claimed.count === 1;
  }
}
