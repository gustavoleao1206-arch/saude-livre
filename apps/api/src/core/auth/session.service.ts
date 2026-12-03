import { Injectable } from '@nestjs/common';
import { ClockService } from '../clock/clock.service.js';
import type { ClientInfo } from '../http/client-info.js';
import type { PendingAuthStep } from '../tenancy/auth-lookup.service.js';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';
import { TokenHasher } from './auth-crypto.service.js';
import type { AuthTenantState } from './request-auth.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Validade da sessão pré-autenticação (passos pendentes do login): curta e sem renovação. */
export const PRE_AUTH_TTL_MINUTES = 15;
/** `last_seen_at`/`idle_expires_at` são atualizados no máximo uma vez por minuto. */
export const TOUCH_INTERVAL_MS = MINUTE;

/** Motivos de encerramento gravados em `sessions.revoke_reason`. */
export type RevokeReason =
  | 'logout'
  | 'replaced'
  | 'password_changed'
  | 'revoked_by_user'
  | 'user_disabled'
  | 'temporary_password_expired'
  | 'email_changed'
  | 'password_reset_by_admin'
  /** (ADR-0035) Senha redefinida pelo link do e-mail. */
  | 'password_reset'
  | 'mfa_reset'
  | 'account_locked'
  /** 10 senhas atuais erradas nesta sessão (troca de senha, cadastro do MFA). */
  | 'too_many_attempts'
  /** Cadastro do MFA confirmado em outra sessão do usuário. */
  | 'mfa_enrolled';

export interface IssuedSession {
  readonly id: string;
  /** Vai só para o cookie. */
  readonly token: string;
  readonly expiresAt: Date;
  readonly idleExpiresAt: Date;
}

type TenantSettings = Pick<AuthTenantState, 'sessionIdleMinutes' | 'sessionMaxHours'>;

/** Prazos de uma sessão completa: inatividade e duração máxima do tenant (M01 2.4.7). */
export function fullSessionWindow(now: Date, tenant: TenantSettings): { idleExpiresAt: Date; expiresAt: Date } {
  const expiresAt = new Date(now.getTime() + tenant.sessionMaxHours * HOUR);
  const idle = new Date(now.getTime() + tenant.sessionIdleMinutes * MINUTE);
  return { expiresAt, idleExpiresAt: idle < expiresAt ? idle : expiresAt };
}

export function preAuthWindow(now: Date): { idleExpiresAt: Date; expiresAt: Date } {
  const expiresAt = new Date(now.getTime() + PRE_AUTH_TTL_MINUTES * MINUTE);
  return { expiresAt, idleExpiresAt: expiresAt };
}

/**
 * Sessões opacas: token aleatório de 256 bits no cookie, só o HMAC no banco. O token é
 * RENOVADO (novo token, mesma linha) a cada passo do login e sempre que o privilégio SOBE (MFA
 * cumprido, troca de senha, login) — um token conhecido antes da mudança deixa de valer (fixação
 * de sessão). O rebaixamento a um passo pendente (`demote`) mantém o token.
 *
 * `mfa_verified_at` = MFA cumprido NESTA sessão (código, cadastro ou dispositivo confiável):
 * o SessionGuard recusa sessão completa sem ele quando algum papel do usuário exige MFA.
 *
 * `password_verified_at` = senha conferida NESTA sessão (login, troca de senha, senha atual
 * confirmada). Decide se o cadastro do MFA precisa da senha atual (revisão final do M01, S2) e é
 * limpo no rebaixamento: a sessão rebaixada precisa provar a senha de novo.
 */
/** Motivos de encerramento das sessões que também revogam os links .ics do usuário (M07). */
const FEED_REVOKE_REASONS = new Set<string>([
  'password_changed',
  'password_reset_by_admin',
  'password_reset',
  'user_disabled',
  'email_changed',
  'mfa_reset',
]);

@Injectable()
export class SessionService {
  constructor(
    private readonly clock: ClockService,
    private readonly tokens: TokenHasher,
  ) {}

  async create(
    tx: TenantTransactionClient,
    input: {
      tenantId: string;
      userId: string;
      step: PendingAuthStep | null;
      tenant: TenantSettings;
      activeUnitId: string | null;
      client: ClientInfo;
      /** MFA já cumprido neste login (dispositivo confiável válido). */
      mfaVerified?: boolean;
    },
  ): Promise<IssuedSession> {
    const now = this.clock.now();
    const window = input.step === null ? fullSessionWindow(now, input.tenant) : preAuthWindow(now);
    const issued = this.tokens.issue('session');
    const row = await tx.session.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        tokenHash: issued.hash,
        authStep: input.step,
        activeUnitId: input.step === null ? input.activeUnitId : null,
        mfaVerifiedAt: input.mfaVerified ? now : null,
        // Toda sessão nasce de um login com a senha conferida.
        passwordVerifiedAt: now,
        createdAt: now,
        lastSeenAt: now,
        idleExpiresAt: window.idleExpiresAt,
        expiresAt: window.expiresAt,
        ip: input.client.ip,
        userAgent: input.client.userAgent,
      },
      select: { id: true },
    });
    return { id: row.id, token: issued.token, ...window };
  }

  /**
   * Avança a sessão para o próximo passo (ou para a sessão completa, `step = null`) com token
   * novo. Ao virar sessão completa, os prazos passam a ser os do tenant, contados de agora.
   */
  async advance(
    tx: TenantTransactionClient,
    sessionId: string,
    input: {
      step: PendingAuthStep | null;
      tenant: TenantSettings;
      activeUnitId?: string | null;
      mfaVerified?: boolean;
      /** Senha conferida agora (troca da senha provisória). */
      passwordVerified?: boolean;
    },
  ): Promise<IssuedSession> {
    const now = this.clock.now();
    const window = input.step === null ? fullSessionWindow(now, input.tenant) : preAuthWindow(now);
    const issued = this.tokens.issue('session');
    await tx.session.update({
      where: { id: sessionId },
      data: {
        tokenHash: issued.hash,
        authStep: input.step,
        lastSeenAt: now,
        idleExpiresAt: window.idleExpiresAt,
        expiresAt: window.expiresAt,
        ...(input.activeUnitId === undefined ? {} : { activeUnitId: input.activeUnitId }),
        ...(input.mfaVerified ? { mfaVerifiedAt: now } : {}),
        ...(input.passwordVerified ? { passwordVerifiedAt: now } : {}),
      },
    });
    return { id: sessionId, token: issued.token, ...window };
  }

  /**
   * REBAIXA uma sessão completa a um passo pendente do login (ex.: papel sensível concedido depois
   * do login, sem MFA cumprido nesta sessão), SEM trocar o token: grava só o passo e encurta os
   * prazos para os da pré-autenticação (nunca além dos atuais).
   *
   * Por que sem token novo: o rebaixamento acontece dentro de uma recusa (403 do passo pendente),
   * muitas vezes num `GET /me` feito pelo servidor do web, que não consegue repassar um
   * `Set-Cookie` ao navegador — o usuário ficaria com o token antigo, que deixaria de valer, e
   * cairia no login. Manter o token não abre brecha: o privilégio só DESCE (quem conhecia o token
   * passa a poder menos), e o token é trocado quando o privilégio volta a subir, ao cumprir o passo
   * (`advance`).
   *
   * A senha conferida no login deixa de valer (`password_verified_at` nulo): o cadastro do MFA na
   * sessão rebaixada exige a senha atual (revisão final do M01, S2) — senão uma sessão antiga, ou
   * roubada, herdaria o privilégio novo cadastrando o autenticador sem a senha.
   */
  async demote(
    tx: TenantTransactionClient,
    sessionId: string,
    current: { readonly expiresAt: Date; readonly idleExpiresAt: Date },
    step: PendingAuthStep,
  ): Promise<{ idleExpiresAt: Date; expiresAt: Date; lastSeenAt: Date; passwordVerifiedAt: null }> {
    const now = this.clock.now();
    const window = preAuthWindow(now);
    const earliest = (a: Date, b: Date) => (a < b ? a : b);
    const expiresAt = earliest(window.expiresAt, current.expiresAt);
    const idleExpiresAt = earliest(window.idleExpiresAt, earliest(current.idleExpiresAt, expiresAt));
    await tx.session.update({
      where: { id: sessionId },
      data: { authStep: step, lastSeenAt: now, idleExpiresAt, expiresAt, passwordVerifiedAt: null },
    });
    return { idleExpiresAt, expiresAt, lastSeenAt: now, passwordVerifiedAt: null };
  }

  /**
   * Token novo para a mesma sessão (mudança de privilégio), mantendo os prazos. `mfaVerified`
   * registra o MFA cumprido agora (cadastro do MFA opcional numa sessão completa).
   */
  async rotate(
    tx: TenantTransactionClient,
    sessionId: string,
    data: { activeUnitId?: string; mfaVerified?: boolean; passwordVerified?: boolean } = {},
  ): Promise<IssuedSession> {
    const issued = this.tokens.issue('session');
    const row = await tx.session.update({
      where: { id: sessionId },
      data: {
        tokenHash: issued.hash,
        ...(data.activeUnitId === undefined ? {} : { activeUnitId: data.activeUnitId }),
        ...(data.mfaVerified ? { mfaVerifiedAt: this.clock.now() } : {}),
        ...(data.passwordVerified ? { passwordVerifiedAt: this.clock.now() } : {}),
      },
      select: { id: true, expiresAt: true, idleExpiresAt: true },
    });
    return { id: row.id, token: issued.token, expiresAt: row.expiresAt, idleExpiresAt: row.idleExpiresAt };
  }

  /** Encerra sessões ainda abertas do usuário (opcionalmente mantendo uma). Devolve quantas. */
  async revokeUserSessions(
    tx: TenantTransactionClient,
    userId: string,
    reason: RevokeReason,
    options: { exceptSessionId?: string } = {},
  ): Promise<number> {
    const result = await tx.session.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(options.exceptSessionId ? { id: { not: options.exceptSessionId } } : {}),
      },
      data: { revokedAt: this.clock.now(), revokeReason: reason },
    });
    // (M07) O link de assinatura .ics cai junto quando o acesso cai: troca ou reset de senha, desativação, e-mail
    // e reset de MFA ("encerrar outras sessões" e o cadastro do MFA não derrubam o link).
    if (FEED_REVOKE_REASONS.has(reason)) {
      await tx.calendarFeed.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: this.clock.now(), revokeReason: 'access_lost' },
      });
    }
    return result.count;
  }

  async revoke(tx: TenantTransactionClient, sessionId: string, reason: RevokeReason): Promise<boolean> {
    const result = await tx.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: this.clock.now(), revokeReason: reason },
    });
    return result.count > 0;
  }
}
