import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import type { AuthUserLookup } from '../../core/tenancy/auth-lookup.service.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

const MINUTE = 60_000;

/** A partir de 5 falhas, atraso progressivo antes de conferir a senha (M01 2.4.6). */
export const DELAY_FROM_FAILURES = 5;
/** Com 10 falhas, bloqueio de 15 minutos. */
export const LOCK_THRESHOLD = 10;
export const LOCK_MINUTES = 15;
const MAX_DELAY_MS = 8_000;
/** Contadores de e-mails sem conta: em memória, por 24 h sem novas falhas. */
const UNKNOWN_TTL_MS = 24 * 60 * MINUTE;
const UNKNOWN_MAX_ENTRIES = 50_000;

/** Atraso aplicado com `failures` falhas já registradas: 1 s, 2 s, 4 s, 8 s, 8 s... */
export function progressiveDelayMs(failures: number): number {
  if (failures < DELAY_FROM_FAILURES) return 0;
  return Math.min(1_000 * 2 ** (failures - DELAY_FROM_FAILURES), MAX_DELAY_MS);
}

export type LoginGate = { locked: false; delayMs: number } | { locked: true; retryAfterSeconds: number };
export interface FailureResult {
  readonly locked: boolean;
  readonly retryAfterSeconds: number;
}

interface Counter {
  failedAttempts: number;
  lockedUntil: number | null;
  touchedAt: number;
}

/**
 * Contagem de falhas de login e de MFA (M01 2.4.6). A contagem é pelo E-MAIL INFORMADO, exista
 * ou não a conta, com as mesmas regras nos dois casos — a resposta nunca revela se o e-mail
 * existe:
 * - conta existente: `users.failed_attempts`/`locked_until` (persistente, sob lock de linha);
 * - e-mail sem conta: contador em memória com as mesmas regras (sem tenant onde gravar).
 * Um bloqueio vencido zera a contagem; sucesso também zera.
 */
@Injectable()
export class LoginAttemptsService {
  private readonly unknown = new Map<string, Counter>();

  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
  ) {}

  /** Antes de conferir a senha: bloqueio vigente ou atraso a aplicar. */
  gate(email: string, account: AuthUserLookup | null): LoginGate {
    const now = this.clock.now().getTime();
    const state = account
      ? { failedAttempts: account.failedAttempts, lockedUntil: account.lockedUntil?.getTime() ?? null }
      : this.unknownCounter(email, now);
    if (state.lockedUntil !== null && state.lockedUntil > now) {
      return { locked: true, retryAfterSeconds: Math.ceil((state.lockedUntil - now) / 1000) };
    }
    const failures = state.lockedUntil !== null ? 0 : state.failedAttempts;
    return { locked: false, delayMs: progressiveDelayMs(failures) };
  }

  /** Falha de senha: incrementa (e bloqueia na 10ª) e audita quando há conta. */
  async recordPasswordFailure(
    email: string,
    account: AuthUserLookup | null,
    client: ClientInfo,
  ): Promise<FailureResult> {
    if (!account) return this.recordUnknownFailure(email);
    return this.db.runAs({ tenantId: account.tenantId, userId: account.id }, async (tx) => {
      const result = await this.incrementUser(tx, account.id);
      await this.audit.record(
        {
          tenantId: account.tenantId,
          action: 'auth.login_failed',
          outcome: 'failure',
          entityType: 'user',
          entityId: account.id,
          entityLabel: result.name,
          changes: { reason: 'invalid_credentials', failedAttempts: result.failedAttempts },
          client,
        },
        tx,
      );
      if (result.locked) await this.auditLock(tx, account.tenantId, account.id, result.name, client);
      return { locked: result.locked, retryAfterSeconds: LOCK_MINUTES * 60 };
    });
  }

  /** Falha de MFA na verificação do login: mesma contagem da senha (impede força bruta do código). */
  async recordMfaFailure(
    tx: TenantTransactionClient,
    tenantId: string,
    userId: string,
    client: ClientInfo,
  ): Promise<FailureResult> {
    const result = await this.incrementUser(tx, userId);
    if (result.locked) await this.auditLock(tx, tenantId, userId, result.name, client);
    return { locked: result.locked, retryAfterSeconds: LOCK_MINUTES * 60 };
  }

  /** Sucesso: zera a contagem e o bloqueio. */
  async reset(tx: TenantTransactionClient, userId: string): Promise<void> {
    await tx.user.updateMany({
      where: { id: userId, OR: [{ failedAttempts: { gt: 0 } }, { lockedUntil: { not: null } }] },
      data: { failedAttempts: 0, lockedUntil: null },
    });
  }

  /** Bloqueio vigente da conta (verificação do MFA), em segundos. */
  async lockedFor(tx: TenantTransactionClient, userId: string): Promise<number | null> {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { lockedUntil: true } });
    const now = this.clock.now().getTime();
    const until = user?.lockedUntil?.getTime() ?? null;
    return until !== null && until > now ? Math.ceil((until - now) / 1000) : null;
  }

  private async incrementUser(
    tx: TenantTransactionClient,
    userId: string,
  ): Promise<{ locked: boolean; failedAttempts: number; name: string }> {
    // Lock de linha: tentativas simultâneas não se perdem na contagem.
    const rows = await tx.$queryRaw<{ failed_attempts: number; locked_until: Date | null; name: string }[]>`
      SELECT failed_attempts, locked_until, name FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    const row = rows[0];
    if (!row) return { locked: false, failedAttempts: 0, name: '' };
    const now = this.clock.now();
    const lockExpired = row.locked_until !== null && row.locked_until <= now;
    const failedAttempts = (lockExpired ? 0 : row.failed_attempts) + 1;
    const locked = failedAttempts >= LOCK_THRESHOLD;
    await tx.user.update({
      where: { id: userId },
      data: {
        failedAttempts,
        lockedUntil: locked ? new Date(now.getTime() + LOCK_MINUTES * MINUTE) : lockExpired ? null : row.locked_until,
      },
    });
    return { locked, failedAttempts, name: row.name };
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

  private keyOf(email: string): string {
    return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
  }

  private unknownCounter(email: string, now: number): Counter {
    const entry = this.unknown.get(this.keyOf(email));
    if (!entry || now - entry.touchedAt > UNKNOWN_TTL_MS)
      return { failedAttempts: 0, lockedUntil: null, touchedAt: now };
    return entry;
  }

  private recordUnknownFailure(email: string): FailureResult {
    const now = this.clock.now().getTime();
    const key = this.keyOf(email);
    const current = this.unknownCounter(email, now);
    const lockExpired = current.lockedUntil !== null && current.lockedUntil <= now;
    const failedAttempts = (lockExpired ? 0 : current.failedAttempts) + 1;
    const locked = failedAttempts >= LOCK_THRESHOLD;
    this.unknown.delete(key);
    if (this.unknown.size >= UNKNOWN_MAX_ENTRIES) {
      const oldest = this.unknown.keys().next().value;
      if (oldest !== undefined) this.unknown.delete(oldest);
    }
    this.unknown.set(key, {
      failedAttempts,
      lockedUntil: locked ? now + LOCK_MINUTES * MINUTE : lockExpired ? null : current.lockedUntil,
      touchedAt: now,
    });
    return { locked, retryAfterSeconds: LOCK_MINUTES * 60 };
  }
}
