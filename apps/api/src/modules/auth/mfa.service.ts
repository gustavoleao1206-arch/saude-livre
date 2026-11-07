import { Injectable } from '@nestjs/common';
import type { MfaEnrollResponse } from '@sl/contracts';
import { AuditService } from '../../core/audit/audit.service.js';
import { SecretBox, TokenHasher } from '../../core/auth/auth-crypto.service.js';
import { generateRecoveryCodes } from '../../core/auth/recovery-codes.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { SessionService } from '../../core/auth/session.service.js';
import { base32Encode, generateTotpSecret, otpauthUri, verifyTotp } from '../../core/auth/totp.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { AuthStateService } from './auth-state.service.js';
import { accountLocked, type AuthStepResult } from './auth.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';

/** Nome exibido no aplicativo autenticador. */
export const TOTP_ISSUER = 'Saúde Livre';

/** Dados associados da cifra do segredo: o texto cifrado só vale para este usuário. */
const totpAad = (tenantId: string, userId: string): string => `mfa_totp:${tenantId}:${userId}`;

type VerifyOutcome =
  | { kind: 'ok'; result: AuthStepResult }
  | { kind: 'invalid'; field: 'code' | 'recoveryCode' }
  | { kind: 'locked'; retryAfterSeconds: number };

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
  ) {}

  /**
   * `POST /auth/mfa/verify` (passo `mfa_required`). Bloqueio, conferência e contagem da falha
   * acontecem numa ÚNICA transação com lock da linha do usuário: verificações simultâneas são
   * avaliadas uma de cada vez e nunca passam de 10 falhas por período de bloqueio.
   */
  async verify(
    auth: RequestAuth,
    input: { code?: string; recoveryCode?: string; rememberDevice: boolean },
    client: ClientInfo,
    deviceToken: string | null,
  ): Promise<AuthStepResult> {
    const { tenantId, userId } = auth.session;
    const outcome = await this.db.runAs({ tenantId, userId }, async (tx): Promise<VerifyOutcome> => {
      const { counter, retryAfterSeconds } = await this.attempts.lockForVerification(tx, userId);
      if (retryAfterSeconds !== null) return { kind: 'locked', retryAfterSeconds };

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
        return failure.locked
          ? { kind: 'locked', retryAfterSeconds: failure.retryAfterSeconds }
          : { kind: 'invalid', field: input.code !== undefined ? 'code' : 'recoveryCode' };
      }

      await this.attempts.reset(tx, userId);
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
    if (outcome.kind === 'locked') throw accountLocked(outcome.retryAfterSeconds);
    throw new ProblemException('auth.mfa_invalid', {
      errors: [{ path: outcome.field, message: INVALID_CODE_MESSAGE }],
    });
  }

  /** `POST /auth/mfa/enroll`: novo segredo (substitui um cadastro não confirmado). */
  async enroll(auth: RequestAuth): Promise<MfaEnrollResponse> {
    const { tenantId, userId } = auth.session;
    return this.db.runAs({ tenantId, userId }, async (tx) => {
      const existing = await tx.mfaTotp.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: { confirmedAt: true },
      });
      if (existing?.confirmedAt) throw new ProblemException('auth.mfa_already_enrolled');

      const secret = generateTotpSecret();
      const sealed = this.secrets.seal(secret, totpAad(tenantId, userId));
      const now = this.clock.now();
      await tx.mfaTotp.upsert({
        where: { tenantId_userId: { tenantId, userId } },
        create: { tenantId, userId, secretCiphertext: sealed, createdAt: now, updatedAt: now },
        update: { secretCiphertext: sealed, confirmedAt: null, lastUsedStep: null, updatedAt: now },
      });
      return {
        otpauthUri: otpauthUri({ secret, issuer: TOTP_ISSUER, account: auth.user.email }),
        secret: base32Encode(secret),
      };
    });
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
        select: { secretCiphertext: true, confirmedAt: true },
      });
      if (totp?.confirmedAt) throw new ProblemException('auth.mfa_already_enrolled');
      if (!totp) return null;
      const secret = this.secrets.open(totp.secretCiphertext, totpAad(tenantId, userId));
      const step = verifyTotp(secret, input.code, this.clock.now());
      if (step === null) return null;

      const now = this.clock.now();
      await tx.mfaTotp.update({
        where: { tenantId_userId: { tenantId, userId } },
        data: { confirmedAt: now, lastUsedStep: step, updatedAt: now },
      });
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
          changes: { recoveryCodes: recoveryCodes.length },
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
