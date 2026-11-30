import type { ProblemCode } from '@sl/contracts';

/** Erros de qualquer rota de sessão completa com permissão (guards globais). */
export const ADMIN_READ_PROBLEMS = [
  'auth.unauthenticated',
  'auth.session_expired',
  // M15a: a rede suspensa pela plataforma encerra a sessão na próxima requisição.
  'auth.tenant_suspended',
  'auth.mfa_required',
  'auth.password_change_required',
  'auth.mfa_enrollment_required',
  'access.forbidden',
  'access.unit_not_allowed',
] as const satisfies readonly ProblemCode[];

/** Rotas que alteram estado: também CSRF e validação do contrato. */
export const ADMIN_WRITE_PROBLEMS = [
  ...ADMIN_READ_PROBLEMS,
  'auth.csrf_failed',
  'validation_failed',
] as const satisfies readonly ProblemCode[];
