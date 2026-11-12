/**
 * Códigos de MFA errados SEGUIDOS (revisão final do M01, S8) — `users.mfa_*`, lidos sob lock de
 * linha na transação da verificação. Antes o MFA usava a contagem do login (10 falhas → 15 min,
 * zerada ao vencer o bloqueio): quem soubesse a senha tinha ~960 palpites por dia, sem fim. Agora:
 * - a contagem não expira com o tempo: zera só com um código certo ou o reset do MFA;
 * - a cada `MFA_LOCK_EVERY` falhas seguidas, bloqueio que dobra (15, 30, 60, 120 min);
 * - no teto (`MFA_FAILURE_CEILING`), o MFA fica bloqueado até o administrador redefini-lo
 *   (`auth.mfa_locked`). O dispositivo confiável válido continua dispensando o código.
 * Só quem já sabe a senha chega a este passo: o teto não é uma alavanca para anônimos.
 */

const MINUTE = 60_000;

export const MFA_LOCK_EVERY = 10;
export const MFA_BASE_LOCK_MINUTES = 15;
export const MFA_FAILURE_CEILING = 50;

export interface MfaAttemptState {
  readonly failedAttempts: number;
  readonly lockedUntil: Date | null;
}

/** Duração do bloqueio aplicado ao atingir `failures` (múltiplo de 10): 15 × 2^(n−1) minutos. */
export const mfaLockMinutes = (failures: number): number =>
  MFA_BASE_LOCK_MINUTES * 2 ** (Math.floor(failures / MFA_LOCK_EVERY) - 1);

export type MfaGate =
  | { readonly kind: 'open' }
  | { readonly kind: 'locked'; readonly retryAfterSeconds: number }
  | { readonly kind: 'suspended' };

/** Antes de conferir o código: bloqueio temporário vigente ou teto atingido. */
export function mfaAttemptGate(state: MfaAttemptState, now: Date): MfaGate {
  if (state.failedAttempts >= MFA_FAILURE_CEILING) return { kind: 'suspended' };
  if (state.lockedUntil !== null && state.lockedUntil > now) {
    return {
      kind: 'locked',
      retryAfterSeconds: Math.max(1, Math.ceil((state.lockedUntil.getTime() - now.getTime()) / 1000)),
    };
  }
  return { kind: 'open' };
}

export interface MfaFailureOutcome {
  readonly failures: number;
  /** Esta falha abriu uma janela de bloqueio (auditar). */
  readonly lockedNow: boolean;
  /** Esta falha atingiu o teto (auditar `auth.mfa_locked`). */
  readonly suspendedNow: boolean;
  readonly lockMinutes: number;
  readonly retryAfterSeconds: number;
}

/** Código errado (já passou pelo `mfaAttemptGate`): conta e, a cada 10, bloqueia ou suspende. */
export function mfaFailure(
  state: MfaAttemptState,
  now: Date,
): { next: MfaAttemptState & { lastFailedAt: Date }; result: MfaFailureOutcome } {
  const failures = state.failedAttempts + 1;
  const suspendedNow = failures >= MFA_FAILURE_CEILING;
  const lockedNow = !suspendedNow && failures % MFA_LOCK_EVERY === 0;
  const lockMinutes = lockedNow ? mfaLockMinutes(failures) : 0;
  return {
    next: {
      failedAttempts: failures,
      lockedUntil: lockedNow ? new Date(now.getTime() + lockMinutes * MINUTE) : null,
      lastFailedAt: now,
    },
    result: { failures, lockedNow, suspendedNow, lockMinutes, retryAfterSeconds: lockMinutes * 60 },
  };
}
