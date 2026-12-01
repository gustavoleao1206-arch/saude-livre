import { describe, expect, it } from 'vitest';
import { authCookieNames, authCookieOptions, usesSecureCookies } from './cookies.js';

const HTTP_LOCAL = 'http://localhost:3100';

describe('cookies de autenticação', () => {
  it('produção: prefixo __Host-, Secure, HttpOnly, SameSite=Lax, Path=/ e sem Domain', () => {
    const env = { NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' } as const;
    expect(authCookieNames(env)).toEqual({
      session: '__Host-sl_session',
      trustedDevice: '__Host-sl_mfa_trust',
      loginChoice: '__Host-sl_login_choice',
    });
    const options = authCookieOptions(env, new Date('2026-11-07T00:00:00Z'));
    expect(options).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
    expect(options).not.toHaveProperty('domain');
  });

  it('desenvolvimento e testes (HTTP): sem prefixo e sem Secure', () => {
    for (const NODE_ENV of ['development', 'test'] as const) {
      const env = { NODE_ENV, APP_ORIGIN: HTTP_LOCAL };
      expect(authCookieNames(env)).toEqual({
        session: 'sl_session',
        trustedDevice: 'sl_mfa_trust',
        loginChoice: 'sl_login_choice',
      });
      expect(authCookieOptions(env).secure).toBe(false);
    }
  });

  it('APP_ORIGIN em HTTPS também liga __Host- e Secure, qualquer que seja o NODE_ENV (S9)', () => {
    for (const NODE_ENV of ['development', 'test', 'production'] as const) {
      const env = { NODE_ENV, APP_ORIGIN: 'https://crm.exemplo.test' };
      expect(usesSecureCookies(env)).toBe(true);
      expect(authCookieNames(env).session).toBe('__Host-sl_session');
      expect(authCookieOptions(env).secure).toBe(true);
    }
  });
});
