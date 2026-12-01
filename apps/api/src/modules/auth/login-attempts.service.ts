import { Injectable } from '@nestjs/common';
import { type AuditEntry, AuditService } from '../../core/audit/audit.service.js';
import {
  countEmailFailure,
  currentAttempts,
  emailDelayMs,
  EMPTY_ATTEMPTS,
  failAttempt,
  type FailureOutcome,
  LOCK_MINUTES,
  releaseAttempt,
  reserveAttempt,
  succeedAttempt,
} from '../../core/auth/attempt-counter.js';
import {
  deviceOrigin,
  ipOrigin,
  LoginAttemptStore,
  type LoginOrigin,
} from '../../core/auth/login-attempt-store.service.js';
import { mfaAttemptGate, mfaFailure, type MfaFailureOutcome, type MfaGate } from '../../core/auth/mfa-attempts.js';
import { ClockService } from '../../core/clock/clock.service.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import type { AuthUserLookup } from '../../core/tenancy/auth-lookup.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** A marca `user_id` dos contadores: só quando o e-mail tem uma conta (M15b, ADR-0028). */
const markerOf = (accounts: readonly AuthUserLookup[]): string | null =>
  accounts.length === 1 ? accounts[0]!.id : null;

/** Resultado da reserva de uma tentativa de login. */
export type LoginReservation =
  | {
      readonly kind: 'reserved';
      readonly delayMs: number;
      readonly origin: LoginOrigin;
      /** Dispositivo confiável válido enquanto o IP desta tentativa está bloqueado (auditado). */
      readonly ipLockBypassed: boolean;
    }
  | { readonly kind: 'locked'; readonly retryAfterSeconds: number };

/** Contador do MFA lido sob lock de linha (com o nome, para a auditoria). */
export interface MfaCounter {
  readonly failedAttempts: number;
  readonly lockedUntil: Date | null;
  readonly name: string;
}

interface MfaCounterRow {
  mfa_failed_attempts: number;
  mfa_locked_until: Date | null;
  name: string;
}

/**
 * Contagem de falhas de credencial (M01 2.4.6; revisão final do M01, S1/S7/S8; regras em
 * `core/auth/attempt-counter.ts` e `core/auth/mfa-attempts.ts`).
 *
 * SENHA no login — pelo E-MAIL INFORMADO, exista ou não a conta (a resposta nunca revela se o
 * e-mail existe), em `login_attempts`:
 * - por e-mail × ORIGEM: bloqueio de 15 min na 10ª falha, só daquela origem. A origem é o
 *   dispositivo confiável VÁLIDO do titular (cookie secreto, preso ao usuário) ou, sem ele, o IP
 *   (IPv6 pelo /64). Quem só sabe o e-mail tranca a própria origem, nunca o titular: o
 *   dispositivo confiável válido + a senha certa entram mesmo com o IP bloqueado (auditado);
 * - por e-mail (todas as origens): só atraso progressivo, sem bloqueio duro;
 * - só a PRIMEIRA recusa de cada janela de bloqueio é auditada (S7: a trilha é imutável).
 *
 * MFA — falhas SEGUIDAS da conta (`users.mfa_*`), sob lock de linha: bloqueio que dobra a cada 10
 * e teto que exige o reset do MFA pelo administrador (S8).
 *
 * A senha atual em sessão já aberta (troca de senha, cadastro do MFA) conta na própria sessão
 * (`CurrentPasswordService`): o bloqueio do login nunca recusa uma sessão autenticada.
 */
@Injectable()
export class LoginAttemptsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly store: LoginAttemptStore,
  ) {}

  // ------------------------------------------------------------------ senha no login

  /**
   * Antes de conferir a senha: reserva a tentativa da origem ou recusa (bloqueio). Devolve o atraso
   * (o maior entre o da origem e o do e-mail; com dispositivo confiável válido, só o da origem).
   */
  async reserveLogin(
    email: string,
    accounts: readonly AuthUserLookup[],
    client: ClientInfo,
    trustedDeviceId: string | null,
  ): Promise<LoginReservation> {
    const now = this.clock.now();
    const origin = trustedDeviceId ? deviceOrigin(trustedDeviceId) : ipOrigin(client.ip);
    const result = await this.store.update(
      this.store.originKey(email, origin),
      markerOf(accounts),
      (state) => reserveAttempt(state, now),
      accounts.length > 1,
    );
    if (result.kind === 'locked') {
      // S7: um anônimo insistindo contra a origem bloqueada não enche a auditoria.
      const events: Omit<AuditEntry, 'tenantId' | 'entityType' | 'entityId' | 'client'>[] = [];
      if (result.firstRefusal) {
        events.push({
          action: 'auth.login_failed',
          outcome: 'failure',
          changes: { reason: 'account_locked', scope: origin.kind },
        });
      }
      if (result.lockedNow) events.push(this.lockEvent(origin));
      // M15b: cada rede com uma conta neste e-mail vê a recusa na própria auditoria.
      for (const account of accounts) await this.auditAccount(account, client, events);
      return { kind: 'locked', retryAfterSeconds: result.retryAfterSeconds };
    }
    if (origin.kind === 'device') {
      const ipState = await this.store.read(this.store.originKey(email, ipOrigin(client.ip)));
      const ipLockBypassed = ipState !== null && currentAttempts(ipState, now).lockedUntil !== null;
      return { kind: 'reserved', delayMs: result.delayMs, origin, ipLockBypassed };
    }
    const emailState = (await this.store.read(this.store.emailKey(email))) ?? EMPTY_ATTEMPTS;
    return {
      kind: 'reserved',
      delayMs: Math.max(result.delayMs, emailDelayMs(emailState, now)),
      origin,
      ipLockBypassed: false,
    };
  }

  /**
   * Senha errada ou e-mail sem conta (a tentativa já foi contada na reserva); audita em cada conta com o e-mail (uma
   * por rede, M15b).
   */
  async failLogin(
    email: string,
    accounts: readonly AuthUserLookup[],
    client: ClientInfo,
    origin: LoginOrigin,
  ): Promise<FailureOutcome> {
    const now = this.clock.now();
    const marker = markerOf(accounts);
    const shared = accounts.length > 1;
    const failure = await this.store.update(
      this.store.originKey(email, origin),
      marker,
      (state) => failAttempt(state, now, true),
      shared,
    );
    await this.store.update(
      this.store.emailKey(email),
      marker,
      (state) => ({ next: countEmailFailure(state, now), result: null }),
      shared,
    );
    for (const account of accounts) {
      await this.auditAccount(account, client, [
        {
          action: 'auth.login_failed',
          outcome: 'failure',
          changes: { reason: 'invalid_credentials', failedAttempts: failure.failures, scope: origin.kind },
        },
        ...(failure.lockedNow ? [this.lockEvent(origin)] : []),
      ]);
    }
    return failure;
  }

  /**
   * Senha certa e acesso concedido (ou passo pendente): zera a origem e o e-mail. `shared`: o e-mail tem conta em mais
   * de uma rede (a marca da conta sai das linhas, ADR-0028).
   */
  async succeedLogin(email: string, userId: string, origin: LoginOrigin, shared = false): Promise<void> {
    const now = this.clock.now();
    await this.store.update(
      this.store.originKey(email, origin),
      userId,
      (state) => ({ next: succeedAttempt(state, now), result: null }),
      shared,
    );
    await this.store.update(
      this.store.emailKey(email),
      userId,
      (state) => ({
        next: state.failedAttempts === 0 && state.lastFailedAt === null ? null : EMPTY_ATTEMPTS,
        result: null,
      }),
      shared,
    );
  }

  /**
   * Senha certa sem concluir o acesso (conta desativada, senha provisória vencida, escolha da rede pendente): desfaz a
   * reserva da origem — não conta como falha nem zera.
   */
  async releaseLogin(email: string, userId: string, origin: LoginOrigin, shared = false): Promise<void> {
    const now = this.clock.now();
    await this.store.update(
      this.store.originKey(email, origin),
      userId,
      (state) => ({ next: releaseAttempt(state, now), result: null }),
      shared,
    );
  }

  // ------------------------------------------------------------------ MFA (na transação dada)

  /**
   * Contador do MFA lido sob lock de linha e a decisão (aberto, bloqueado ou no teto): a
   * verificação segura o lock até contar a falha, na mesma transação.
   */
  async lockMfa(tx: TenantTransactionClient, userId: string): Promise<{ counter: MfaCounter; gate: MfaGate }> {
    const rows = await tx.$queryRaw<MfaCounterRow[]>`
      SELECT mfa_failed_attempts, mfa_locked_until, name FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    const row = rows[0];
    const counter: MfaCounter = row
      ? { failedAttempts: row.mfa_failed_attempts, lockedUntil: row.mfa_locked_until, name: row.name }
      : { failedAttempts: 0, lockedUntil: null, name: '' };
    return { counter, gate: mfaAttemptGate(counter, this.clock.now()) };
  }

  /** Código de MFA errado (depois do `lockMfa`): conta e audita a janela de bloqueio ou o teto. */
  async recordMfaFailure(
    tx: TenantTransactionClient,
    tenantId: string,
    userId: string,
    counter: MfaCounter,
    client: ClientInfo,
  ): Promise<MfaFailureOutcome> {
    const { next, result } = mfaFailure(counter, this.clock.now());
    await tx.user.update({
      where: { id: userId },
      data: {
        mfaFailedAttempts: next.failedAttempts,
        mfaLockedUntil: next.lockedUntil,
        mfaLastFailedAt: next.lastFailedAt,
      },
    });
    const target = { tenantId, entityType: 'user' as const, entityId: userId, entityLabel: counter.name, client };
    if (result.lockedNow) {
      await this.audit.record(
        {
          ...target,
          action: 'auth.account_locked',
          outcome: 'success',
          changes: { lockedMinutes: result.lockMinutes, scope: 'mfa', failedAttempts: result.failures },
        },
        tx,
      );
    }
    if (result.suspendedNow) {
      await this.audit.record(
        { ...target, action: 'auth.mfa_locked', outcome: 'success', changes: { failedAttempts: result.failures } },
        tx,
      );
    }
    return result;
  }

  /** Código de MFA certo: zera as falhas seguidas. */
  async resetMfa(tx: TenantTransactionClient, userId: string): Promise<void> {
    await tx.user.updateMany({
      where: { id: userId, OR: [{ mfaFailedAttempts: { gt: 0 } }, { mfaLockedUntil: { not: null } }] },
      data: { mfaFailedAttempts: 0, mfaLockedUntil: null },
    });
  }

  // ------------------------------------------------------------------ internos

  private lockEvent(origin: LoginOrigin): Omit<AuditEntry, 'tenantId'> {
    return {
      action: 'auth.account_locked',
      outcome: 'success',
      changes: { lockedMinutes: LOCK_MINUTES, scope: origin.kind },
    };
  }

  /** Eventos sobre a conta, numa transação do tenant, com o nome como rótulo do alvo. */
  private async auditAccount(
    account: AuthUserLookup,
    client: ClientInfo,
    events: readonly Omit<AuditEntry, 'tenantId'>[],
  ): Promise<void> {
    if (events.length === 0) return;
    await this.db.runAs({ tenantId: account.tenantId, userId: account.id }, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: account.id }, select: { name: true } });
      for (const event of events) {
        await this.audit.record(
          {
            ...event,
            tenantId: account.tenantId,
            entityType: 'user',
            entityId: account.id,
            entityLabel: user?.name ?? null,
            client,
          },
          tx,
        );
      }
    });
  }
}
