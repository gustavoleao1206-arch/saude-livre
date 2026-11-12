import { describe, expect, it } from 'vitest';
import {
  MFA_FAILURE_CEILING,
  MFA_LOCK_EVERY,
  mfaAttemptGate,
  mfaFailure,
  mfaLockMinutes,
  type MfaAttemptState,
} from './mfa-attempts.js';

const NOW = new Date('2026-11-11T12:00:00Z');
const MINUTE = 60_000;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const state = (failedAttempts: number, lockedUntil: Date | null = null): MfaAttemptState => ({
  failedAttempts,
  lockedUntil,
});

describe('falhas seguidas do MFA (revisão final do M01, S8)', () => {
  it('bloqueio a cada 10 falhas seguidas, dobrando: 15, 30, 60, 120 min; teto em 50', () => {
    expect(MFA_LOCK_EVERY).toBe(10);
    expect(MFA_FAILURE_CEILING).toBe(50);
    expect([10, 20, 30, 40].map(mfaLockMinutes)).toEqual([15, 30, 60, 120]);
  });

  it('falha comum só conta; a 10ª bloqueia 15 min; a 20ª, 30 min', () => {
    expect(mfaFailure(state(3), NOW)).toEqual({
      next: { failedAttempts: 4, lockedUntil: null, lastFailedAt: NOW },
      result: { failures: 4, lockedNow: false, suspendedNow: false, lockMinutes: 0, retryAfterSeconds: 0 },
    });
    expect(mfaFailure(state(9), NOW)).toMatchObject({
      next: { failedAttempts: 10, lockedUntil: at(15 * MINUTE) },
      result: { lockedNow: true, lockMinutes: 15, retryAfterSeconds: 15 * 60 },
    });
    expect(mfaFailure(state(19), NOW).result).toMatchObject({ lockedNow: true, lockMinutes: 30 });
  });

  it('o bloqueio vencido NÃO zera a contagem (falhas seguidas, sem prazo)', () => {
    expect(mfaAttemptGate(state(10, at(-1)), NOW)).toEqual({ kind: 'open' });
    expect(mfaFailure(state(10, at(-1)), NOW).result.failures).toBe(11);
  });

  it('bloqueio vigente recusa com o tempo restante; no teto, só o reset do administrador libera', () => {
    expect(mfaAttemptGate(state(10, at(5 * MINUTE)), NOW)).toEqual({ kind: 'locked', retryAfterSeconds: 300 });
    const last = mfaFailure(state(49), NOW);
    expect(last.result).toMatchObject({ failures: 50, suspendedNow: true, lockedNow: false });
    expect(last.next.lockedUntil).toBeNull();
    expect(mfaAttemptGate(state(50), NOW)).toEqual({ kind: 'suspended' });
    expect(mfaAttemptGate(state(50), at(365 * 24 * 60 * MINUTE))).toEqual({ kind: 'suspended' });
  });
});
