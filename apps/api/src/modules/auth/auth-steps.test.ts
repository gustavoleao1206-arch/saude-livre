import { describe, expect, it } from 'vitest';
import { nextAuthStep } from './auth-steps.js';
import { LOCK_THRESHOLD, progressiveDelayMs } from '../../core/auth/attempt-counter.js';

describe('ordem dos passos do login (M01 2.4.9)', () => {
  const base = { mfaEnrolled: false, mfaSatisfied: false, mustChangePassword: false, mfaRequired: false };

  it('MFA cadastrado vem antes da troca da senha provisória', () => {
    expect(nextAuthStep({ ...base, mfaEnrolled: true, mustChangePassword: true, mfaRequired: true })).toBe(
      'mfa_required',
    );
    expect(
      nextAuthStep({ ...base, mfaEnrolled: true, mfaSatisfied: true, mustChangePassword: true, mfaRequired: true }),
    ).toBe('password_change_required');
  });

  it('troca → cadastro do MFA → autenticado', () => {
    expect(nextAuthStep({ ...base, mustChangePassword: true, mfaRequired: true })).toBe('password_change_required');
    expect(nextAuthStep({ ...base, mfaRequired: true })).toBe('mfa_enrollment_required');
    expect(nextAuthStep({ ...base, mfaEnrolled: true, mfaSatisfied: true, mfaRequired: true })).toBe('authenticated');
    expect(nextAuthStep(base)).toBe('authenticated');
  });

  it('MFA opcional já ativado também é pedido', () => {
    expect(nextAuthStep({ ...base, mfaEnrolled: true })).toBe('mfa_required');
  });
});

describe('atraso progressivo e bloqueio', () => {
  it('sem atraso até 4 falhas; 1, 2, 4, 8 e 8 s da 5ª à 9ª', () => {
    expect([0, 1, 2, 3, 4].map(progressiveDelayMs)).toEqual([0, 0, 0, 0, 0]);
    expect([5, 6, 7, 8, 9].map(progressiveDelayMs)).toEqual([1000, 2000, 4000, 8000, 8000]);
    expect(LOCK_THRESHOLD).toBe(10);
  });
});
