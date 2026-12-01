import { Inject, Injectable } from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { TokenHasher } from './auth-crypto.service.js';

/** Instruções de cookie produzidas pelos serviços e aplicadas na resposta pelo controller. */
export interface CookieDirectives {
  /** Sessão emitida/renovada: grava o cookie com o token novo. */
  readonly session?: { readonly token: string; readonly expiresAt: Date };
  readonly clearSession?: boolean;
  /** Dispositivo confiável criado ("lembrar este dispositivo"). */
  readonly device?: { readonly token: string; readonly expiresAt: Date };
  readonly clearDevice?: boolean;
  /** (M15b, ADR-0028) Escolha da rede depois da senha, cifrada, por 2 minutos. */
  readonly loginChoice?: { readonly value: string; readonly expiresAt: Date };
  readonly clearLoginChoice?: boolean;
}

export interface AuthCookieNames {
  readonly session: string;
  readonly trustedDevice: string;
  readonly loginChoice: string;
}

type CookieEnv = Pick<Env, 'NODE_ENV' | 'APP_ORIGIN'>;

/**
 * Cookies `Secure` com prefixo `__Host-`: em produção e sempre que o web é servido por HTTPS
 * (S9 — um `NODE_ENV` errado não derruba a proteção; o `loadEnv` também recusa HTTPS fora de
 * produção).
 */
export const usesSecureCookies = (env: CookieEnv): boolean =>
  env.NODE_ENV === 'production' || env.APP_ORIGIN.startsWith('https:');

/**
 * Nomes dos cookies. Com `usesSecureCookies` usam o prefixo `__Host-` (o navegador só aceita com
 * `Secure`, `Path=/` e sem `Domain`: não podem ser plantados por subdomínio). Em desenvolvimento
 * e testes (HTTP), o prefixo cai porque exige HTTPS.
 */
export function authCookieNames(env: CookieEnv): AuthCookieNames {
  const prefix = usesSecureCookies(env) ? '__Host-' : '';
  return {
    session: `${prefix}sl_session`,
    trustedDevice: `${prefix}sl_mfa_trust`,
    loginChoice: `${prefix}sl_login_choice`,
  };
}

/** `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` em produção (ou HTTPS), sem `Domain`. */
export function authCookieOptions(env: CookieEnv, expires?: Date): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: usesSecureCookies(env),
    path: '/',
    ...(expires ? { expires } : {}),
  };
}

/** Leitura e escrita dos cookies de sessão e de dispositivo confiável. */
@Injectable()
export class AuthCookies {
  readonly names: AuthCookieNames;

  constructor(@Inject(APP_ENV) private readonly env: Env) {
    this.names = authCookieNames(env);
  }

  /** Token de sessão do cookie, se tiver o formato emitido pela API. */
  readSession(req: Request): string | null {
    return this.read(req, this.names.session);
  }

  readTrustedDevice(req: Request): string | null {
    return this.read(req, this.names.trustedDevice);
  }

  setSession(res: Response, token: string, expiresAt: Date): void {
    res.cookie(this.names.session, token, authCookieOptions(this.env, expiresAt));
  }

  clearSession(res: Response): void {
    res.clearCookie(this.names.session, authCookieOptions(this.env));
  }

  setTrustedDevice(res: Response, token: string, expiresAt: Date): void {
    res.cookie(this.names.trustedDevice, token, authCookieOptions(this.env, expiresAt));
  }

  clearTrustedDevice(res: Response): void {
    res.clearCookie(this.names.trustedDevice, authCookieOptions(this.env));
  }

  /** Escolha da rede (texto cifrado em base64url, até 2048 caracteres; o conteúdo é conferido ao abrir). */
  readLoginChoice(req: Request): string | null {
    const cookies = (req as { cookies?: Record<string, unknown> }).cookies;
    const value = cookies?.[this.names.loginChoice];
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,2048}$/.test(value) ? value : null;
  }

  setLoginChoice(res: Response, value: string, expiresAt: Date): void {
    res.cookie(this.names.loginChoice, value, authCookieOptions(this.env, expiresAt));
  }

  clearLoginChoice(res: Response): void {
    res.clearCookie(this.names.loginChoice, authCookieOptions(this.env));
  }

  apply(res: Response, directives: CookieDirectives): void {
    if (directives.session) this.setSession(res, directives.session.token, directives.session.expiresAt);
    else if (directives.clearSession) this.clearSession(res);
    if (directives.device) this.setTrustedDevice(res, directives.device.token, directives.device.expiresAt);
    else if (directives.clearDevice) this.clearTrustedDevice(res);
    if (directives.loginChoice) {
      this.setLoginChoice(res, directives.loginChoice.value, directives.loginChoice.expiresAt);
    } else if (directives.clearLoginChoice) this.clearLoginChoice(res);
  }

  private read(req: Request, name: string): string | null {
    const cookies = (req as { cookies?: Record<string, unknown> }).cookies;
    const value = cookies?.[name];
    return TokenHasher.isWellFormed(value) ? value : null;
  }
}
