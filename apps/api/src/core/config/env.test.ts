import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadEnv, parseTrustProxy, TRUST_PROXY_MAX_HOPS } from './env.js';

/** Ambiente mínimo válido (chaves aleatórias geradas na hora). */
const base = (extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  DATABASE_URL: 'postgresql://sl_app:x@127.0.0.1:5433/sl_test',
  SESSION_PEPPER: randomBytes(32).toString('base64'),
  DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  BLIND_INDEX_KEY: randomBytes(32).toString('base64'),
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

describe('NODE_ENV × APP_ORIGIN (S9: sem NODE_ENV a API não pode cair em desenvolvimento num servidor)', () => {
  const messageOf = (extra: Record<string, string | undefined>): string => {
    try {
      loadEnv(base(extra));
      return '';
    } catch (error) {
      return (error as Error).message;
    }
  };

  it('desenvolvimento local continua funcionando sem NODE_ENV (origem HTTP de loopback)', () => {
    for (const origin of [
      'http://localhost:3100',
      'http://127.0.0.1:3100',
      'http://[::1]:3100',
      'http://web.localhost',
    ]) {
      const env = loadEnv(base({ APP_ORIGIN: origin }));
      expect(env.NODE_ENV, origin).toBe('development');
    }
    expect(loadEnv(base()).NODE_ENV).toBe('development');
  });

  it('sem NODE_ENV e com origem que não é de loopback: recusa subir', () => {
    for (const origin of ['https://crm.exemplo.test', 'http://10.0.0.5:3100', 'http://crm.exemplo.test']) {
      expect(messageOf({ APP_ORIGIN: origin }), origin).toMatch(/NODE_ENV: Defina NODE_ENV/);
    }
  });

  it('origem HTTPS exige NODE_ENV=production', () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(messageOf({ NODE_ENV, APP_ORIGIN: 'https://crm.exemplo.test' })).toMatch(/NODE_ENV: .*HTTPS/);
    }
    expect(loadEnv(base({ NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' })).NODE_ENV).toBe(
      'production',
    );
  });

  it('produção em HTTP só em loopback (E2E local com o build de produção)', () => {
    expect(loadEnv(base({ NODE_ENV: 'production', APP_ORIGIN: 'http://localhost:3206' })).NODE_ENV).toBe('production');
    expect(messageOf({ NODE_ENV: 'production', APP_ORIGIN: 'http://crm.exemplo.test' })).toMatch(/APP_ORIGIN: .*HTTPS/);
  });
});

describe('CNPJ_LOOKUP_PROVIDER (ADR-0022)', () => {
  const https = { NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' };
  it('padrão: simulada fora de produção e a BrasilAPI em produção', () => {
    expect(loadEnv(base()).CNPJ_LOOKUP_PROVIDER).toBe('simulated');
    expect(loadEnv(base(https)).CNPJ_LOOKUP_PROVIDER).toBe('brasilapi');
    expect(loadEnv(base({ ...https, CNPJ_LOOKUP_PROVIDER: 'disabled' })).CNPJ_LOOKUP_PROVIDER).toBe('disabled');
  });
  it('a simulada não sobe em produção, e valor desconhecido é recusado', () => {
    expect(() => loadEnv(base({ ...https, CNPJ_LOOKUP_PROVIDER: 'simulated' }))).toThrow(/CNPJ_LOOKUP_PROVIDER/);
    expect(() => loadEnv(base({ CNPJ_LOOKUP_PROVIDER: 'serpro' }))).toThrow(/CNPJ_LOOKUP_PROVIDER/);
  });
});

describe('CPF_LOOKUP_PROVIDER (ADR-0012)', () => {
  const https = { NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' };
  it('padrão: simulada fora de produção e desligada em produção', () => {
    expect(loadEnv(base()).CPF_LOOKUP_PROVIDER).toBe('simulated');
    expect(loadEnv(base(https)).CPF_LOOKUP_PROVIDER).toBe('disabled');
    expect(loadEnv(base({ CPF_LOOKUP_PROVIDER: 'disabled' })).CPF_LOOKUP_PROVIDER).toBe('disabled');
  });
  it('a simulada não sobe em produção, e valor desconhecido é recusado', () => {
    expect(() => loadEnv(base({ ...https, CPF_LOOKUP_PROVIDER: 'simulated' }))).toThrow(/CPF_LOOKUP_PROVIDER/);
    expect(() => loadEnv(base({ CPF_LOOKUP_PROVIDER: 'serpro' }))).toThrow(/CPF_LOOKUP_PROVIDER/);
  });
});

describe('DATA_ENVIRONMENT (M15d, ADR-0029: "Ambiente de demonstração" só fora de produção)', () => {
  const https = { NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' };

  it('padrão demonstration, inclusive em produção (a homologação tem dados fictícios)', () => {
    expect(loadEnv(base()).DATA_ENVIRONMENT).toBe('demonstration');
    expect(loadEnv(base(https)).DATA_ENVIRONMENT).toBe('demonstration');
  });

  it('real só com NODE_ENV=production; valor desconhecido é recusado', () => {
    expect(loadEnv(base({ ...https, DATA_ENVIRONMENT: 'real' })).DATA_ENVIRONMENT).toBe('real');
    expect(() => loadEnv(base({ DATA_ENVIRONMENT: 'real' }))).toThrow(/DATA_ENVIRONMENT/);
    expect(() => loadEnv(base({ DATA_ENVIRONMENT: 'producao' }))).toThrow(/DATA_ENVIRONMENT/);
  });
});
