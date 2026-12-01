import { Injectable } from '@nestjs/common';
import { ClockService } from '../clock/clock.service.js';
import { ipRateKey } from '../http/client-info.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type AttemptState, FAILURE_TTL_MS, type Transition } from './attempt-counter.js';
import { type Bytes, TokenHasher } from './auth-crypto.service.js';

interface Row {
  failed_attempts: number;
  locked_until: Date | null;
  last_failed_at: Date | null;
  lock_refusals: number;
}

/** A cada quantas gravações a limpeza das linhas vencidas roda (em lotes). */
const PURGE_EVERY = 200;
const PURGE_BATCH = 500;

/** E-mail como as chaves dos contadores o veem: NFC, sem espaços nas pontas, minúsculo. */
export const normalizeLoginEmail = (email: string): string => email.normalize('NFC').trim().toLowerCase();

/**
 * Origem de uma tentativa de login (revisão final do M01, S1): o dispositivo confiável VÁLIDO do
 * titular (segredo só dele) ou, sem ele, o IP (IPv6 pelo prefixo /64, `ipRateKey`).
 */
export type LoginOrigin =
  | { readonly kind: 'ip'; readonly key: string }
  | { readonly kind: 'device'; readonly key: string; readonly deviceId: string };

export const ipOrigin = (ip: string | null): LoginOrigin => ({ kind: 'ip', key: `ip:${ipRateKey(ip)}` });
export const deviceOrigin = (deviceId: string): LoginOrigin => ({
  kind: 'device',
  key: `device:${deviceId}`,
  deviceId,
});

/**
 * Contadores de falhas de SENHA no login (M01 2.4.6, revisão final S1/S7) na tabela global
 * `login_attempts` — persistente e compartilhada entre instâncias, com o mesmo trabalho de banco
 * para conta real e e-mail sem conta. Chaves (HMAC, nunca o e-mail):
 * - `emailKey`: contagem por e-mail, de todas as origens (só atraso);
 * - `originKey`: contagem por e-mail × origem (bloqueio de 15 min daquela origem).
 * `user_id` marca as linhas de conta real (só com uma conta no e-mail, M15b), para a nova senha provisória e o `admin:recover`
 * liberarem os bloqueios sem conhecer as origens (`login-attempt-queries.ts`). Fica no núcleo porque a tabela não é de tenant
 * (como o AuthLookupService, ADR-0008).
 */
@Injectable()
export class LoginAttemptStore {
  private writes = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenHasher,
    private readonly clock: ClockService,
  ) {}

  emailKey(email: string): Bytes {
    return this.tokens.hash('login_email', normalizeLoginEmail(email));
  }

  originKey(email: string, origin: LoginOrigin): Bytes {
    return this.tokens.hash('login_origin', `${normalizeLoginEmail(email)}\n${origin.key}`);
  }

  /**
   * Lê o contador sob lock de linha, aplica `decide` e grava o próximo estado (com `user_id`).
   *
   * `shared` (M15b, ADR-0028): o e-mail tem conta em mais de uma rede. A marca `user_id` sai da linha, para a nova senha
   * provisória de uma rede não zerar os contadores que também protegem a conta da outra.
   */
  async update<T>(
    key: Bytes,
    userId: string | null,
    decide: (state: AttemptState) => Transition<T>,
    shared = false,
  ): Promise<T> {
    const marker = shared ? null : userId;
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO login_attempts (key_hash, user_id) VALUES (${key}, ${marker}::uuid) ON CONFLICT (key_hash) DO NOTHING`;
      const rows = await tx.$queryRaw<Row[]>`
        SELECT failed_attempts, locked_until, last_failed_at, lock_refusals
        FROM login_attempts WHERE key_hash = ${key} FOR UPDATE`;
      const row = rows[0] ?? { failed_attempts: 0, locked_until: null, last_failed_at: null, lock_refusals: 0 };
      const { next, result } = decide({
        failedAttempts: row.failed_attempts,
        lockedUntil: row.locked_until,
        lastFailedAt: row.last_failed_at,
        lockRefusals: row.lock_refusals,
      });
      if (next) {
        await tx.$executeRaw`
          UPDATE login_attempts
          SET failed_attempts = ${next.failedAttempts}, locked_until = ${next.lockedUntil},
              last_failed_at = ${next.lastFailedAt}, lock_refusals = ${next.lockRefusals ?? 0},
              user_id = CASE WHEN ${shared} THEN NULL ELSE COALESCE(${marker}::uuid, user_id) END
          WHERE key_hash = ${key}`;
      }
      return result;
    });
    this.writes += 1;
    if (this.writes % PURGE_EVERY === 0) await this.purgeExpired();
    return result;
  }

  /** Estado atual do contador, sem lock (nulo se não houver linha). */
  async read(key: Bytes): Promise<AttemptState | null> {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT failed_attempts, locked_until, last_failed_at, lock_refusals FROM login_attempts WHERE key_hash = ${key}`;
    const row = rows[0];
    if (!row) return null;
    return {
      failedAttempts: row.failed_attempts,
      lockedUntil: row.locked_until,
      lastFailedAt: row.last_failed_at,
      lockRefusals: row.lock_refusals,
    };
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
