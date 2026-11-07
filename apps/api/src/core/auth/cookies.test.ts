import { describe, expect, it } from 'vitest';
import { authCookieNames, authCookieOptions } from './cookies.js';

describe('cookies de autenticação', () => {
  it('produção: prefixo __Host-, Secure, HttpOnly, SameSite=Lax, Path=/ e sem Domain', () => {
    const env = { NODE_ENV: 'production' } as const;
    expect(authCookieNames(env)).toEqual({ session: '__Host-sl_session', trustedDevice: '__Host-sl_mfa_trust' });
    const options = authCookieOptions(env, new Date('2026-11-07T00:00:00Z'));
    expect(options).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
    expect(options).not.toHaveProperty('domain');
  });

  it('desenvolvimento e testes (HTTP): sem prefixo e sem Secure', () => {
    for (const NODE_ENV of ['development', 'test'] as const) {
      expect(authCookieNames({ NODE_ENV })).toEqual({ session: 'sl_session', trustedDevice: 'sl_mfa_trust' });
      expect(authCookieOptions({ NODE_ENV }).secure).toBe(false);
    }
  });
});
