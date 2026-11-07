import { describe, expect, it } from 'vitest';
import {
  type AttemptState,
  currentAttempts,
  EMPTY_ATTEMPTS,
  failAttempt,
  FAILURE_TTL_MS,
  LOCK_MINUTES,
  releaseAttempt,
  reserveAttempt,
  succeedAttempt,
} from './attempt-counter.js';

const NOW = new Date('2026-11-06T12:00:00Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);
const state = (
  failedAttempts: number,
  lockedUntil: Date | null = null,
  lastFailedAt: Date | null = NOW,
): AttemptState => ({
  failedAttempts,
  lockedUntil,
  lastFailedAt,
});

describe('contagem de falhas de credencial (M01 2.4.6)', () => {
  it('reserva conta a tentativa antes de conferir e devolve o atraso das falhas anteriores', () => {
    expect(reserveAttempt(EMPTY_ATTEMPTS, NOW)).toEqual({
      next: { failedAttempts: 1, lockedUntil: null, lastFailedAt: NOW },
      result: { kind: 'reserved', delayMs: 0 },
    });
    expect(reserveAttempt(state(5), NOW).result).toEqual({ kind: 'reserved', delayMs: 1000 });
  });

  it('10 tentativas em curso sem resultado: a 11ª bloqueia na hora (simultâneas)', () => {
    const { next, result } = reserveAttempt(state(10), NOW);
    expect(result).toEqual({ kind: 'locked', retryAfterSeconds: LOCK_MINUTES * 60, lockedNow: true });
    expect(next?.lockedUntil).toEqual(at(LOCK_MINUTES * 60_000));
  });

  it('bloqueio vigente recusa; vencido zera a contagem', () => {
    const locked = state(10, at(5 * 60_000));
    expect(reserveAttempt(locked, NOW)).toEqual({
      next: null,
      result: { kind: 'locked', retryAfterSeconds: 300, lockedNow: false },
    });
    expect(currentAttempts(state(10, at(-1)), NOW)).toEqual({ failures: 0, lockedUntil: null });
  });

  it('24 h sem falhas zera a contagem', () => {
    expect(currentAttempts(state(7, null, at(-FAILURE_TTL_MS)), NOW).failures).toBe(7);
    expect(currentAttempts(state(7, null, at(-FAILURE_TTL_MS - 1)), NOW).failures).toBe(0);
  });

  it('falha reservada só confirma; sem reserva (MFA) conta agora; a 10ª bloqueia', () => {
    expect(failAttempt(state(3), NOW, true).result).toMatchObject({ locked: false, failures: 3 });
    expect(failAttempt(state(3), NOW, false).result).toMatchObject({ locked: false, failures: 4 });
    const tenth = failAttempt(state(9), NOW, false);
    expect(tenth.result).toMatchObject({ locked: true, lockedNow: true, failures: 10 });
    expect(tenth.next?.lockedUntil).toEqual(at(LOCK_MINUTES * 60_000));
    // Já bloqueada por outra tentativa: não muda nada.
    expect(failAttempt(state(10, at(60_000)), NOW, true)).toMatchObject({ next: null, result: { lockedNow: false } });
  });

  it('senha certa com MFA pendente desfaz a reserva; sucesso zera sem apagar bloqueio vigente', () => {
    expect(releaseAttempt(state(4), NOW)?.failedAttempts).toBe(3);
    expect(releaseAttempt(state(0), NOW)?.failedAttempts).toBe(0);
    expect(succeedAttempt(state(4), NOW)).toEqual(EMPTY_ATTEMPTS);
    expect(succeedAttempt(EMPTY_ATTEMPTS, NOW)).toBeNull();
    expect(succeedAttempt(state(10, at(60_000)), NOW)).toBeNull();
    expect(releaseAttempt(state(10, at(60_000)), NOW)).toBeNull();
  });
});
