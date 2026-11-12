import type { AuthStatus } from '@sl/contracts';
import type { PendingAuthStep } from '../../core/tenancy/auth-lookup.service.js';

export interface AuthStepInput {
  /** O usuário tem MFA confirmado. */
  readonly mfaEnrolled: boolean;
  /** O MFA já foi cumprido neste login (código verificado ou dispositivo confiável válido). */
  readonly mfaSatisfied: boolean;
  /** Senha provisória pendente de troca. */
  readonly mustChangePassword: boolean;
  /** Algum papel do usuário exige MFA. */
  readonly mfaRequired: boolean;
}

/**
 * Próximo passo do login (M01 2.4.9 — a API devolve sempre o PRÓXIMO pendente):
 * 1. MFA cadastrado e não cumprido → `mfa_required` (antes da troca: quem só conhece a senha
 *    provisória não troca a senha no lugar do titular);
 * 2. senha provisória → `password_change_required`;
 * 3. papel exige MFA e não há cadastro → `mfa_enrollment_required`;
 * 4. `authenticated`.
 */
export function nextAuthStep(input: AuthStepInput): AuthStatus {
  if (input.mfaEnrolled && !input.mfaSatisfied) return 'mfa_required';
  if (input.mustChangePassword) return 'password_change_required';
  if (input.mfaRequired && !input.mfaEnrolled) return 'mfa_enrollment_required';
  return 'authenticated';
}

/** `authenticated` vira `null` (sessão completa) para a coluna `sessions.auth_step`. */
export const toSessionStep = (status: AuthStatus): PendingAuthStep | null =>
  status === 'authenticated' ? null : status;
