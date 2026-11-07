import { createHash } from 'node:crypto';
import { type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';

export const AUTH_RATE_LIMIT = 'sl:auth-rate-limit';

export interface AuthRateLimitOptions {
  /** Também limita pelo e-mail informado no corpo (login). */
  readonly byEmail?: boolean;
}

/**
 * Limites próprios das rotas de autenticação (M01 3.4), além do limite global:
 * - `auth`: por IP e por rota (login, MFA, troca de senha);
 * - `auth-email`: por e-mail informado (login), exista ou não a conta.
 * Estouro → 429 `auth.rate_limited` com `Retry-After` (AppThrottlerGuard).
 */
export const AuthRateLimit = (options: AuthRateLimitOptions = {}): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTH_RATE_LIMIT, options);

export const RATE_LIMITS = {
  /** Limite global por IP (todas as rotas). */
  global: { ttl: 60_000, limit: 300 },
  /** Por IP e rota de autenticação: uma recepção atrás do mesmo IP ainda consegue entrar. */
  authPerIp: { ttl: 60_000, limit: 20 },
  /**
   * Por e-mail no login, de qualquer IP. Acima do bloqueio da conta (10 falhas), que é a barreira
   * principal e responde com o horário de liberação; este limite só contém a insistência depois
   * do bloqueio (inclusive para e-mail inexistente).
   */
  authPerEmail: { ttl: 60_000, limit: 20 },
} as const;

const optionsOf = (context: ExecutionContext): AuthRateLimitOptions | undefined =>
  Reflect.getMetadata(AUTH_RATE_LIMIT, context.getHandler()) as AuthRateLimitOptions | undefined;

/** E-mail do corpo, normalizado e em hash (o armazenamento do limitador nunca guarda o e-mail). */
function emailTracker(req: Record<string, unknown>): string {
  const body = req.body as { email?: unknown } | undefined;
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  return `email:${createHash('sha256').update(email).digest('hex')}`;
}

export function throttlerOptions(): ThrottlerModuleOptions {
  return {
    throttlers: [
      { name: 'default', ...RATE_LIMITS.global },
      { name: 'auth', ...RATE_LIMITS.authPerIp, skipIf: (context) => optionsOf(context) === undefined },
      {
        name: 'auth-email',
        ...RATE_LIMITS.authPerEmail,
        skipIf: (context) => optionsOf(context)?.byEmail !== true,
        getTracker: emailTracker,
      },
    ],
  };
}
