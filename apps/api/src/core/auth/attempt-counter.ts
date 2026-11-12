/**
 * Regras da contagem de falhas de SENHA no login (M01 2.4.6; revisão final do M01, S1/S7), as
 * MESMAS para a conta real e para o e-mail sem conta — atraso e bloqueio nunca revelam se o e-mail
 * existe. Duas contagens, ambas em `login_attempts` (chave = HMAC, nunca o e-mail):
 *
 * - por E-MAIL × ORIGEM (IP, IPv6 pelo /64, ou o dispositivo confiável válido do titular):
 *   a partir de 5 falhas, atraso progressivo; com 10, bloqueio de 15 minutos DAQUELA origem;
 *   bloqueio vencido zera; 24 h sem falhas também; sucesso zera, mas NUNCA apaga um bloqueio
 *   vigente. Quem erra de um IP não tranca o titular que entra de outro lugar;
 * - por E-MAIL (todas as origens): só atraso progressivo, sem bloqueio duro — freia a força bruta
 *   distribuída sem dar a um anônimo o poder de trancar a conta.
 *
 * Funções puras sobre o estado lido SOB LOCK DE LINHA. A tentativa da origem é RESERVADA antes de
 * conferir a senha (argon2, caro) e acertada depois (`failAttempt`/`releaseAttempt`/
 * `succeedAttempt`): requisições simultâneas não avaliam mais de 10 senhas por período de bloqueio.
 */

const MINUTE = 60_000;

export const DELAY_FROM_FAILURES = 5;
export const LOCK_THRESHOLD = 10;
export const LOCK_MINUTES = 15;
/** 24 h sem falhas zera a contagem. */
export const FAILURE_TTL_MS = 24 * 60 * MINUTE;
const MAX_DELAY_MS = 8_000;

export interface AttemptState {
  readonly failedAttempts: number;
  readonly lockedUntil: Date | null;
  readonly lastFailedAt: Date | null;
  /** Recusas na janela de bloqueio atual (S7: só a primeira é auditada). */
  readonly lockRefusals?: number;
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

export const retryAfterSeconds = (until: Date, now: Date): number =>
  Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
const lockFrom = (now: Date): Date => new Date(now.getTime() + LOCK_MINUTES * MINUTE);

export type Reservation =
  | { readonly kind: 'reserved'; readonly delayMs: number }
  | {
      readonly kind: 'locked';
      readonly retryAfterSeconds: number;
      /** Esta tentativa bloqueou a origem (auditar o bloqueio). */
      readonly lockedNow: boolean;
      /** Primeira recusa desta janela de bloqueio (a única auditada, S7). */
      readonly firstRefusal: boolean;
    };

export interface FailureOutcome {
  /** Bloqueada (agora ou por outra tentativa): responder `auth.account_locked`. */
  readonly locked: boolean;
  /** Esta falha bloqueou a origem (auditar o bloqueio). */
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
 * Reserva uma tentativa da ORIGEM antes de conferir a senha: com bloqueio vigente, recusa (e conta
 * a recusa); com 10 tentativas já contadas sem bloqueio (simultâneas ainda em curso, ou
 * interrompidas), bloqueia agora; senão, conta a tentativa como falha e devolve o atraso.
 */
export function reserveAttempt(state: AttemptState, now: Date): Transition<Reservation> {
  const current = currentAttempts(state, now);
  if (current.lockedUntil !== null) {
    const refusals = state.lockRefusals ?? 0;
    return {
      next: { ...state, lockRefusals: refusals + 1 },
      result: {
        kind: 'locked',
        retryAfterSeconds: retryAfterSeconds(current.lockedUntil, now),
        lockedNow: false,
        firstRefusal: refusals === 0,
      },
    };
  }
  if (current.failures >= LOCK_THRESHOLD) {
    return {
      next: { failedAttempts: current.failures, lockedUntil: lockFrom(now), lastFailedAt: now, lockRefusals: 1 },
      result: { kind: 'locked', retryAfterSeconds: LOCK_MINUTES * 60, lockedNow: true, firstRefusal: true },
    };
  }
  return {
    next: { failedAttempts: current.failures + 1, lockedUntil: null, lastFailedAt: now, lockRefusals: 0 },
    result: { kind: 'reserved', delayMs: progressiveDelayMs(current.failures) },
  };
}

/** Falha de uma tentativa reservada: já contada na reserva (só confirma e bloqueia na 10ª). */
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
    next: {
      failedAttempts: failures,
      lockedUntil: lockedNow ? lockFrom(now) : null,
      lastFailedAt: now,
      lockRefusals: 0,
    },
    result: { locked: lockedNow, lockedNow, failures, retryAfterSeconds: LOCK_MINUTES * 60 },
  };
}

/**
 * Tentativa reservada cuja senha CONFERIU, sem concluir o acesso (conta desativada, senha
 * provisória vencida): desfaz a reserva — não conta como falha nem zera.
 */
export function releaseAttempt(state: AttemptState, now: Date): AttemptState | null {
  const current = currentAttempts(state, now);
  if (current.lockedUntil !== null) return null;
  return {
    failedAttempts: Math.max(current.failures - 1, 0),
    lockedUntil: null,
    lastFailedAt: state.lastFailedAt,
    lockRefusals: 0,
  };
}

/** Sucesso: zera a contagem, sem apagar um bloqueio vigente. */
export function succeedAttempt(state: AttemptState, now: Date): AttemptState | null {
  if (currentAttempts(state, now).lockedUntil !== null) return null;
  const clean = state.failedAttempts === 0 && state.lockedUntil === null && state.lastFailedAt === null;
  return clean ? null : EMPTY_ATTEMPTS;
}

// ------------------------------------------------------------------ contagem por e-mail (só atraso)

/** Atraso da contagem por e-mail (todas as origens): progressivo, nunca bloqueia. */
export function emailDelayMs(state: AttemptState, now: Date): number {
  return progressiveDelayMs(currentAttempts({ ...state, lockedUntil: null }, now).failures);
}

/** Mais uma falha na contagem por e-mail (sem bloqueio; 24 h sem falhas recomeça do zero). */
export function countEmailFailure(state: AttemptState, now: Date): AttemptState {
  const failures = currentAttempts({ ...state, lockedUntil: null }, now).failures;
  return { failedAttempts: failures + 1, lockedUntil: null, lastFailedAt: now };
}
