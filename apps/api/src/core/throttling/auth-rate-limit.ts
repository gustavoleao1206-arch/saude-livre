import { createHash } from 'node:crypto';
import { type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import { authCookieNames } from '../auth/cookies.js';
import type { Env } from '../config/env.js';
import { ipRateKey } from '../http/client-info.js';

export const AUTH_RATE_LIMIT = 'sl:auth-rate-limit';

export interface AuthRateLimitOptions {
  /** Também limita pela sessão do cookie, de qualquer IP (MFA, senha atual). */
  readonly bySession?: boolean;
}

/**
 * Limites próprios das rotas de autenticação (M01 3.4), além do limite global:
 * - `auth`: por IP (IPv6 pelo /64) e por rota (login, MFA, troca de senha);
 * - `auth-session`: por sessão (verificação do MFA, troca de senha), mesmo trocando de IP.
 * Estouro → 429 `auth.rate_limited` com `Retry-After` (AppThrottlerGuard).
 *
 * Revisão final do M01 (S1): saiu o limite por E-MAIL de qualquer IP (20/min). Como o bloqueio
 * global da conta, ele deixava qualquer um, só com o e-mail, manter o login do titular recusado
 * (~20 requisições por minuto de dois IPs bastavam). A força bruta distribuída é contida pelo
 * bloqueio por e-mail × origem e pelo atraso progressivo da contagem por e-mail.
 */
export const AuthRateLimit = (options: AuthRateLimitOptions = {}): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTH_RATE_LIMIT, options);

export const RATE_LIMITS = {
  /** Limite global por IP (todas as rotas). */
  global: { ttl: 60_000, limit: 300 },
  /** Por IP e rota de autenticação: uma recepção atrás do mesmo IP ainda consegue entrar. */
  authPerIp: { ttl: 60_000, limit: 20 },
  /**
   * Por sessão (cookie), de qualquer IP. Defesa extra: as barreiras principais são o bloqueio do
   * MFA e a contagem da senha atual na sessão (contados sob lock de linha); sem este limite, uma
   * sessão usada de muitos IPs só esbarraria no limite por IP.
   */
  authPerSession: { ttl: 60_000, limit: 15 },
} as const;

const optionsOf = (context: ExecutionContext): AuthRateLimitOptions | undefined =>
  Reflect.getMetadata(AUTH_RATE_LIMIT, context.getHandler()) as AuthRateLimitOptions | undefined;

/** Token de sessão do cookie (sem cookie, a rota responde 401 no SessionGuard). */
function sessionToken(req: Record<string, unknown>, cookieName: string): string | null {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[cookieName];
  return typeof value === 'string' && value !== '' ? value : null;
}

export function throttlerOptions(env: Pick<Env, 'NODE_ENV' | 'APP_ORIGIN'>): ThrottlerModuleOptions {
  const cookieName = authCookieNames(env).session;
  return {
    // Balde por "origem" (`ipRateKey`): IPv4 inteiro, IPv6 pelo prefixo /64 — a mesma chave dos
    // bloqueios de login por origem. Explícito aqui para não depender do padrão da biblioteca.
    getTracker: (req: Record<string, unknown>) => ipRateKey(req.ip as string | undefined),
    throttlers: [
      { name: 'default', ...RATE_LIMITS.global },
      { name: 'auth', ...RATE_LIMITS.authPerIp, skipIf: (context) => optionsOf(context) === undefined },
      {
        name: 'auth-session',
        ...RATE_LIMITS.authPerSession,
        skipIf: (context) =>
          optionsOf(context)?.bySession !== true ||
          sessionToken(context.switchToHttp().getRequest<Record<string, unknown>>(), cookieName) === null,
        // Hash do token (o armazenamento do limitador nunca guarda o token).
        getTracker: (req: Record<string, unknown>) =>
          `session:${createHash('sha256')
            .update(sessionToken(req, cookieName) ?? '')
            .digest('hex')}`,
      },
    ],
  };
}
