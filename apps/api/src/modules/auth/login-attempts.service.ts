import { Injectable } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import {
  type AttemptState,
  currentAttempts,
  failAttempt,
  type FailureOutcome,
  LOCK_MINUTES,
  releaseAttempt,
  type Reservation,
  reserveAttempt,
  succeedAttempt,
} from '../../core/auth/attempt-counter.js';
import { UnknownEmailAttempts } from '../../core/auth/unknown-email-attempts.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import type { AuthUserLookup } from '../../core/tenancy/auth-lookup.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** Contador da conta lido sob lock de linha (com o nome, para a auditoria). */
export interface AccountAttempts extends AttemptState {
  readonly name: string;
}

interface UserCounterRow {
  failed_attempts: number;
  locked_until: Date | null;
  last_failed_at: Date | null;
  name: string;
}

/**
 * Contagem de falhas de credencial (M01 2.4.6; regras em `core/auth/attempt-counter.ts`). A
 * contagem do login é pelo E-MAIL INFORMADO, exista ou não a conta, com as mesmas regras e o
 * mesmo armazenamento persistente nos dois casos — a resposta nunca revela se o e-mail existe:
 * - conta existente: `users.failed_attempts`/`locked_until`/`last_failed_at`;
 * - e-mail sem conta: tabela global `login_attempts` (HMAC do e-mail).
 * Toda leitura do contador é feita SOB LOCK DE LINHA, na mesma transação que grava o próximo
 * estado: tentativas simultâneas não passam do limite. A mesma contagem vale para o MFA e para a
 * senha atual em `PUT /me/password`.
 */
@Injectable()
export class LoginAttemptsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly unknown: UnknownEmailAttempts,
  ) {}

  // ------------------------------------------------------------------ login (e-mail informado)

  /** Antes de conferir a senha: reserva a tentativa ou recusa (bloqueio). Audita o bloqueio da conta. */
  async reserveLogin(email: string, account: AuthUserLookup | null, client: ClientInfo): Promise<Reservation> {
    if (!account) return this.unknown.update(email, (state) => reserveAttempt(state, this.clock.now()));
    return this.db.runAs({ tenantId: account.tenantId, userId: account.id }, async (tx) => {
      const counter = await this.lockAccount(tx, account.id);
      const { next, result } = reserveAttempt(counter, this.clock.now());
      await this.save(tx, account.id, next);
      if (result.kind === 'locked') {
        await this.audit.record(
          {
            tenantId: account.tenantId,
            action: 'auth.login_failed',
            outcome: 'failure',
            entityType: 'user',
            entityId: account.id,
            entityLabel: counter.name,
            changes: { reason: 'account_locked' },
            client,
          },
          tx,
        );
        if (result.lockedNow) await this.auditLock(tx, account.tenantId, account.id, counter.name, client);
      }
      return result;
    });
  }

  /** Senha errada ou e-mail sem conta (a tentativa já foi contada na reserva); audita quando há conta. */
  async failLogin(email: string, account: AuthUserLookup | null, client: ClientInfo): Promise<FailureOutcome> {
    if (!account) return this.unknown.update(email, (state) => failAttempt(state, this.clock.now(), true));
    return this.failAccount(account.tenantId, account.id, client, async (tx, outcome, name) => {
      await this.audit.record(
        {
          tenantId: account.tenantId,
          action: 'auth.login_failed',
          outcome: 'failure',
          entityType: 'user',
          entityId: account.id,
          entityLabel: name,
          changes: { reason: 'invalid_credentials', failedAttempts: outcome.failures },
          client,
        },
        tx,
      );
    });
  }

  // ------------------------------------------------------------------ conta (na transação dada)

  /**
   * Senha certa sem concluir o acesso agora (MFA pendente, conta desativada, senha provisória
   * vencida): desfaz a reserva — não conta como falha nem zera a contagem.
   */
  async release(tx: TenantTransactionClient, userId: string): Promise<void> {
    const counter = await this.lockAccount(tx, userId);
    await this.save(tx, userId, releaseAttempt(counter, this.clock.now()));
  }

  /** Sucesso (senha, código ou senha atual certos): zera, sem apagar um bloqueio vigente. */
  async reset(tx: TenantTransactionClient, userId: string): Promise<void> {
    const counter = await this.lockAccount(tx, userId);
    await this.save(tx, userId, succeedAttempt(counter, this.clock.now()));
  }

  /**
   * Bloqueio vigente da conta, em segundos (nulo se não houver), lido sob lock de linha: a
   * verificação do MFA segura o lock até contar a falha, na mesma transação.
   */
  async lockForVerification(
    tx: TenantTransactionClient,
    userId: string,
  ): Promise<{ counter: AccountAttempts; retryAfterSeconds: number | null }> {
    const counter = await this.lockAccount(tx, userId);
    const now = this.clock.now();
    const { lockedUntil } = currentAttempts(counter, now);
    const retryAfterSeconds =
      lockedUntil === null ? null : Math.max(1, Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000));
    return { counter, retryAfterSeconds };
  }

  /** Falha de MFA, contada na transação da verificação (que já tem o lock da linha). */
  async recordMfaFailure(
    tx: TenantTransactionClient,
    tenantId: string,
    userId: string,
    counter: AccountAttempts,
    client: ClientInfo,
  ): Promise<FailureOutcome> {
    const { next, result } = failAttempt(counter, this.clock.now(), false);
    await this.save(tx, userId, next);
    if (result.lockedNow) await this.auditLock(tx, tenantId, userId, counter.name, client);
    return result;
  }

  // ------------------------------------------------------------------ conta (transação própria)

  /** Reserva uma tentativa da conta (ex.: senha atual em `PUT /me/password`). */
  async reserveAccount(tenantId: string, userId: string): Promise<Reservation> {
    return this.db.runAs({ tenantId, userId }, async (tx) => {
      const { next, result } = reserveAttempt(await this.lockAccount(tx, userId), this.clock.now());
      await this.save(tx, userId, next);
      return result;
    });
  }

  /**
   * Falha de uma tentativa reservada da conta; `record` grava, na mesma transação, a auditoria
   * e o que mais a falha exigir (ex.: encerrar a sessão quando bloqueia).
   */
  async failAccount(
    tenantId: string,
    userId: string,
    client: ClientInfo,
    record: (tx: TenantTransactionClient, outcome: FailureOutcome, name: string) => Promise<void>,
  ): Promise<FailureOutcome> {
    return this.db.runAs({ tenantId, userId }, async (tx) => {
      const counter = await this.lockAccount(tx, userId);
      const { next, result } = failAttempt(counter, this.clock.now(), true);
      await this.save(tx, userId, next);
      await record(tx, result, counter.name);
      if (result.lockedNow) await this.auditLock(tx, tenantId, userId, counter.name, client);
      return result;
    });
  }

  /** Sucesso de uma tentativa reservada da conta, em transação própria. */
  async succeedAccount(tenantId: string, userId: string): Promise<void> {
    await this.db.runAs({ tenantId, userId }, (tx) => this.reset(tx, userId));
  }

  // ------------------------------------------------------------------ internos

  private async lockAccount(tx: TenantTransactionClient, userId: string): Promise<AccountAttempts> {
    const rows = await tx.$queryRaw<UserCounterRow[]>`
      SELECT failed_attempts, locked_until, last_failed_at, name FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    const row = rows[0];
    if (!row) return { failedAttempts: 0, lockedUntil: null, lastFailedAt: null, name: '' };
    return {
      failedAttempts: row.failed_attempts,
      lockedUntil: row.locked_until,
      lastFailedAt: row.last_failed_at,
      name: row.name,
    };
  }

  private async save(tx: TenantTransactionClient, userId: string, next: AttemptState | null): Promise<void> {
    if (!next) return;
    await tx.user.update({
      where: { id: userId },
      data: { failedAttempts: next.failedAttempts, lockedUntil: next.lockedUntil, lastFailedAt: next.lastFailedAt },
    });
  }

  private auditLock(
    tx: TenantTransactionClient,
    tenantId: string,
    userId: string,
    name: string,
    client: ClientInfo,
  ): Promise<void> {
    return this.audit.record(
      {
        tenantId,
        action: 'auth.account_locked',
        outcome: 'success',
        entityType: 'user',
        entityId: userId,
        entityLabel: name,
        changes: { lockedMinutes: LOCK_MINUTES },
        client,
      },
      tx,
    );
  }
}
