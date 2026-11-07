/**
 * Regras da contagem de falhas de credencial (M01 2.4.6), as MESMAS para a conta
 * (`users.failed_attempts`) e para o e-mail sem conta (`login_attempts`) — atraso e bloqueio
 * nunca revelam se o e-mail existe:
 * - a partir de 5 falhas, atraso progressivo (1 s, 2 s, 4 s, 8 s...);
 * - com 10 falhas, bloqueio de 15 minutos;
 * - bloqueio vencido zera a contagem; 24 h sem falhas também;
 * - sucesso zera a contagem, mas NUNCA apaga um bloqueio vigente.
 *
 * Funções puras sobre o estado lido SOB LOCK DE LINHA. Tentativas que conferem um segredo caro
 * (argon2) são RESERVADAS antes de conferir (`reserveAttempt`, contadas como falha) e acertadas
 * depois (`failAttempt`/`releaseAttempt`/`succeedAttempt`): requisições simultâneas não avaliam
 * mais de 10 senhas por período de bloqueio. O MFA, barato, conta a falha na própria transação
 * da verificação (`failAttempt` sem reserva).
 */

const MINUTE = 60_000;

export const DELAY_FROM_FAILURES = 5;
export const LOCK_THRESHOLD = 10;
export const LOCK_MINUTES = 15;
/** 24 h sem falhas zera a contagem (conta real e e-mail sem conta). */
export const FAILURE_TTL_MS = 24 * 60 * MINUTE;
const MAX_DELAY_MS = 8_000;

export interface AttemptState {
  readonly failedAttempts: number;
  readonly lockedUntil: Date | null;
  readonly lastFailedAt: Date | null;
}

export const EMPTY_ATTEMPTS: AttemptState = { failedAttempts: 0, lockedUntil: null, lastFailedAt: null };

/** Atraso aplicado com `failures` falhas já registradas: 1 s, 2 s, 4 s, 8 s, 8 s... */
export function progressiveDelayMs(failures: number): number {
  if (failures < DELAY_FROM_FAILURES) return 0;
  return Math.min(1_000 * 2 ** (failures - DELAY_FROM_FAILURES), MAX_DELAY_MS);
}

/** Falhas que ainda contam agora e o bloqueio vigente (nulo se não houver). */
export function currentAttempts(state: AttemptState, now: Date): { failures: number; lockedUntil: Date | null } {
  if (state.lockedUntil !== null) {
    return state.lockedUntil > now
      ? { failures: state.failedAttempts, lockedUntil: state.lockedUntil }
      : { failures: 0, lockedUntil: null };
  }
  if (state.lastFailedAt !== null && now.getTime() - state.lastFailedAt.getTime() > FAILURE_TTL_MS) {
    return { failures: 0, lockedUntil: null };
  }
  return { failures: state.failedAttempts, lockedUntil: null };
}

const retryAfterSeconds = (until: Date, now: Date): number =>
  Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
const lockFrom = (now: Date): Date => new Date(now.getTime() + LOCK_MINUTES * MINUTE);

export type Reservation =
  | { readonly kind: 'reserved'; readonly delayMs: number }
  | { readonly kind: 'locked'; readonly retryAfterSeconds: number; readonly lockedNow: boolean };

export interface FailureOutcome {
  /** Bloqueada (agora ou por outra tentativa): responder `auth.account_locked`. */
  readonly locked: boolean;
  /** Esta falha bloqueou a conta (auditar o bloqueio). */
  readonly lockedNow: boolean;
  readonly failures: number;
  readonly retryAfterSeconds: number;
}

/** Próximo estado a gravar (nulo = nada muda) e o resultado. */
export interface Transition<T> {
  readonly next: AttemptState | null;
  readonly result: T;
}

/**
 * Reserva uma tentativa ANTES de conferir o segredo: com bloqueio vigente, recusa; com 10
 * tentativas já contadas sem bloqueio (simultâneas ainda em curso, ou interrompidas), bloqueia
 * agora; senão, conta a tentativa como falha e devolve o atraso progressivo.
 */
export function reserveAttempt(state: AttemptState, now: Date): Transition<Reservation> {
  const current = currentAttempts(state, now);
  if (current.lockedUntil !== null) {
    return {
      next: null,
      result: { kind: 'locked', retryAfterSeconds: retryAfterSeconds(current.lockedUntil, now), lockedNow: false },
    };
  }
  if (current.failures >= LOCK_THRESHOLD) {
    return {
      next: { failedAttempts: current.failures, lockedUntil: lockFrom(now), lastFailedAt: now },
      result: { kind: 'locked', retryAfterSeconds: LOCK_MINUTES * 60, lockedNow: true },
    };
  }
  return {
    next: { failedAttempts: current.failures + 1, lockedUntil: null, lastFailedAt: now },
    result: { kind: 'reserved', delayMs: progressiveDelayMs(current.failures) },
  };
}

/**
 * Falha de credencial. `reserved`: a tentativa já foi contada na reserva (só confirma e
 * bloqueia na 10ª); sem reserva (MFA), conta agora.
 */
export function failAttempt(state: AttemptState, now: Date, reserved: boolean): Transition<FailureOutcome> {
  const current = currentAttempts(state, now);
  if (current.lockedUntil !== null) {
    return {
      next: null,
      result: {
        locked: true,
        lockedNow: false,
        failures: current.failures,
        retryAfterSeconds: retryAfterSeconds(current.lockedUntil, now),
      },
    };
  }
  const failures = reserved ? Math.max(current.failures, 1) : current.failures + 1;
  const lockedNow = failures >= LOCK_THRESHOLD;
  return {
    next: { failedAttempts: failures, lockedUntil: lockedNow ? lockFrom(now) : null, lastFailedAt: now },
    result: { locked: lockedNow, lockedNow, failures, retryAfterSeconds: LOCK_MINUTES * 60 },
  };
}

/**
 * Tentativa reservada cujo segredo CONFERIU, sem concluir o acesso agora (MFA pendente, conta
 * desativada, senha provisória vencida): desfaz a reserva — não conta como falha nem zera.
 */
export function releaseAttempt(state: AttemptState, now: Date): AttemptState | null {
  const current = currentAttempts(state, now);
  if (current.lockedUntil !== null) return null;
  return { failedAttempts: Math.max(current.failures - 1, 0), lockedUntil: null, lastFailedAt: state.lastFailedAt };
}

/** Sucesso: zera a contagem, sem apagar um bloqueio vigente. */
export function succeedAttempt(state: AttemptState, now: Date): AttemptState | null {
  if (currentAttempts(state, now).lockedUntil !== null) return null;
  const clean = state.failedAttempts === 0 && state.lockedUntil === null && state.lastFailedAt === null;
  return clean ? null : EMPTY_ATTEMPTS;
}
