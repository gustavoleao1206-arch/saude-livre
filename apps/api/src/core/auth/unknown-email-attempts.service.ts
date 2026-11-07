import { Injectable } from '@nestjs/common';
import { ClockService } from '../clock/clock.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FAILURE_TTL_MS, type AttemptState, type Transition } from './attempt-counter.js';
import { TokenHasher } from './auth-crypto.service.js';

interface Row {
  failed_attempts: number;
  locked_until: Date | null;
  last_failed_at: Date | null;
}

/** A cada quantas gravações a limpeza das linhas vencidas roda (em lotes). */
const PURGE_EVERY = 200;
const PURGE_BATCH = 500;

/** E-mail como a chave do contador o vê: NFC, sem espaços nas pontas, minúsculo. */
export const normalizeLoginEmail = (email: string): string => email.normalize('NFC').trim().toLowerCase();

/**
 * Contador de falhas de login de E-MAIL SEM CONTA (M01 2.4.6), na tabela global
 * `login_attempts` — persistente e compartilhado entre instâncias, com as mesmas regras e o
 * mesmo trabalho de banco da conta real (lock de linha + gravação numa transação). Fica no
 * núcleo porque a tabela não é de tenant (como o AuthLookupService, ADR-0008); a chave é o
 * HMAC do e-mail normalizado.
 */
@Injectable()
export class UnknownEmailAttempts {
  private writes = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenHasher,
    private readonly clock: ClockService,
  ) {}

  /** Lê o contador do e-mail sob lock de linha, aplica `decide` e grava o próximo estado. */
  async update<T>(email: string, decide: (state: AttemptState) => Transition<T>): Promise<T> {
    const key = this.tokens.hash('login_email', normalizeLoginEmail(email));
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO login_attempts (key_hash) VALUES (${key}) ON CONFLICT (key_hash) DO NOTHING`;
      const rows = await tx.$queryRaw<Row[]>`
        SELECT failed_attempts, locked_until, last_failed_at FROM login_attempts WHERE key_hash = ${key} FOR UPDATE`;
      const row = rows[0] ?? { failed_attempts: 0, locked_until: null, last_failed_at: null };
      const { next, result } = decide({
        failedAttempts: row.failed_attempts,
        lockedUntil: row.locked_until,
        lastFailedAt: row.last_failed_at,
      });
      if (next) {
        await tx.$executeRaw`
          UPDATE login_attempts
          SET failed_attempts = ${next.failedAttempts}, locked_until = ${next.lockedUntil}, last_failed_at = ${next.lastFailedAt}
          WHERE key_hash = ${key}`;
      }
      return result;
    });
    this.writes += 1;
    if (this.writes % PURGE_EVERY === 0) await this.purgeExpired();
    return result;
  }

  /** Apaga (em lote) os contadores que já não contam: bloqueio vencido ou 24 h sem falhas. */
  async purgeExpired(): Promise<number> {
    const now = this.clock.now();
    const stale = new Date(now.getTime() - FAILURE_TTL_MS);
    return this.prisma.$executeRaw`
      DELETE FROM login_attempts WHERE key_hash IN (
        SELECT key_hash FROM login_attempts
        WHERE (locked_until IS NOT NULL AND locked_until <= ${now})
           OR (locked_until IS NULL AND (last_failed_at IS NULL OR last_failed_at < ${stale}))
        LIMIT ${PURGE_BATCH})`;
  }
}
