import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadEnv, parseTrustProxy, TRUST_PROXY_MAX_HOPS } from './env.js';

/** Ambiente mínimo válido (chaves aleatórias geradas na hora). */
const base = (extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  DATABASE_URL: 'postgresql://sl_app:x@127.0.0.1:5433/sl_test',
  SESSION_PEPPER: randomBytes(32).toString('base64'),
  DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  ...extra,
});

describe('TRUST_PROXY (esquema de ambiente da API)', () => {
  it('padrão seguro: sem a variável (ou vazia), não confia em proxy nenhum', () => {
    expect(loadEnv(base()).TRUST_PROXY).toBe(false);
    expect(loadEnv(base({ TRUST_PROXY: '' })).TRUST_PROXY).toBe(false);
    expect(loadEnv(base({ TRUST_PROXY: 'false' })).TRUST_PROXY).toBe(false);
  });

  it('aceita true/false (compatibilidade), número de saltos e listas de sub-redes do Express', () => {
    const cases: Array<[string, unknown]> = [
      ['true', true],
      ['TRUE', true],
      ['0', 0],
      ['1', 1],
      [String(TRUST_PROXY_MAX_HOPS), TRUST_PROXY_MAX_HOPS],
      ['loopback', ['loopback']],
      ['Loopback', ['loopback']],
      ['uniquelocal', ['uniquelocal']],
      ['loopback, linklocal,uniquelocal', ['loopback', 'linklocal', 'uniquelocal']],
      ['172.18.0.3', ['172.18.0.3']],
      ['10.0.1.0/24', ['10.0.1.0/24']],
      ['loopback,10.0.0.0/8,fd00::/8', ['loopback', '10.0.0.0/8', 'fd00::/8']],
      ['::1', ['::1']],
      ['0.0.0.0/0', ['0.0.0.0/0']],
      ['2804:14c::/32', ['2804:14c::/32']],
    ];
    for (const [raw, expected] of cases) {
      expect(parseTrustProxy(raw), raw).toEqual(expected);
      expect(loadEnv(base({ TRUST_PROXY: raw })).TRUST_PROXY, raw).toEqual(expected);
    }
  });

  it('recusa valor que o Express interpretaria de outro jeito (ou que é engano), sem repetir o valor', () => {
    const invalid = [
      'yes',
      'on',
      '-1',
      '1.5',
      String(TRUST_PROXY_MAX_HOPS + 1),
      'loopback,',
      ',loopback',
      'loopback,,uniquelocal',
      'loopback,true',
      'loopback 10.0.0.0/8',
      '10.0.0.0/33',
      'fd00::/129',
      '10.0.0.0/',
      '10.0.0.0/8/8',
      '10.0.0.0/08x',
      '10.0.0.256',
      'localhost',
      '*',
      'segredo-que-nao-pode-aparecer',
    ];
    for (const raw of invalid) {
      expect(parseTrustProxy(raw), raw).toBeNull();
      let message = '';
      try {
        loadEnv(base({ TRUST_PROXY: raw }));
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, raw).toMatch(/^Configuração de ambiente inválida — TRUST_PROXY: TRUST_PROXY deve ser/);
      expect(message).not.toContain('segredo-que-nao-pode-aparecer');
    }
  });
});
