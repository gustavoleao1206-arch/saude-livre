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

describe('DOCUMENT_READER (ADR-0037)', () => {
  const https = { NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' };
  const key = 'sk-ant-chave-ficticia-de-teste-0000';
  it('padrão: simulada fora de produção e desligada em produção', () => {
    expect(loadEnv(base()).DOCUMENT_READER).toBe('simulated');
    expect(loadEnv(base(https)).DOCUMENT_READER).toBe('disabled');
    expect(loadEnv(base({ ...https, DOCUMENT_READER: 'anthropic', ANTHROPIC_API_KEY: key })).DOCUMENT_READER).toBe(
      'anthropic',
    );
  });
  it('a simulada não sobe em produção, e a Anthropic exige a chave', () => {
    expect(() => loadEnv(base({ ...https, DOCUMENT_READER: 'simulated' }))).toThrow(/DOCUMENT_READER/);
    expect(() => loadEnv(base({ ...https, DOCUMENT_READER: 'anthropic' }))).toThrow(/DOCUMENT_READER/);
    expect(() => loadEnv(base({ DOCUMENT_READER: 'openai' }))).toThrow(/DOCUMENT_READER/);
  });
  it('o erro não mostra a chave', () => {
    let message = '';
    try {
      loadEnv(base({ ...https, DOCUMENT_READER: 'simulated', ANTHROPIC_API_KEY: key }));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/DOCUMENT_READER/);
    expect(message).not.toContain(key);
  });
});

describe('DOCUMENT_OCR (ADR-0064)', () => {
  it('desligado em todo ambiente até alguém ligar, e só com o programa conhecido', () => {
    expect(loadEnv(base()).DOCUMENT_OCR).toBe('disabled');
    expect(loadEnv(base({ NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' })).DOCUMENT_OCR).toBe(
      'disabled',
    );
    expect(loadEnv(base({ DOCUMENT_OCR: 'tesseract' })).DOCUMENT_OCR).toBe('tesseract');
    expect(() => loadEnv(base({ DOCUMENT_OCR: 'nuvem' }))).toThrow(/DOCUMENT_OCR/);
  });
});

describe('CPF_LOOKUP_PROVIDER (ADR-0012, ADR-0046)', () => {
  const https = { NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' };
  /** Chaves fictícias, só para o teste do esquema (nunca as reais). */
  const chaves = { ASSERTIVA_CLIENT_ID: 'cliente-ficticio-123', ASSERTIVA_CLIENT_SECRET: 'segredo-ficticio-456' };
  it('padrão: simulada fora de produção e desligada em produção', () => {
    expect(loadEnv(base()).CPF_LOOKUP_PROVIDER).toBe('simulated');
    expect(loadEnv(base(https)).CPF_LOOKUP_PROVIDER).toBe('disabled');
    expect(loadEnv(base({ CPF_LOOKUP_PROVIDER: 'disabled' })).CPF_LOOKUP_PROVIDER).toBe('disabled');
  });
  it('a simulada não sobe em produção, e valor desconhecido é recusado', () => {
    expect(() => loadEnv(base({ ...https, CPF_LOOKUP_PROVIDER: 'simulated' }))).toThrow(/CPF_LOOKUP_PROVIDER/);
    expect(() => loadEnv(base({ CPF_LOOKUP_PROVIDER: 'serpro' }))).toThrow(/CPF_LOOKUP_PROVIDER/);
  });
  it('a Assertiva sobe em produção com as duas chaves', () => {
    const env = loadEnv(base({ ...https, ...chaves, CPF_LOOKUP_PROVIDER: 'assertiva' }));
    expect(env.CPF_LOOKUP_PROVIDER).toBe('assertiva');
    expect(env.ASSERTIVA_CLIENT_ID).toBe(chaves.ASSERTIVA_CLIENT_ID);
    expect(env.ASSERTIVA_CLIENT_SECRET).toBe(chaves.ASSERTIVA_CLIENT_SECRET);
  });
  it('a Assertiva se recusa a subir sem uma das chaves, e a mensagem não mostra a outra', () => {
    for (const falta of ['ASSERTIVA_CLIENT_ID', 'ASSERTIVA_CLIENT_SECRET'] as const) {
      const message = (() => {
        try {
          loadEnv(base({ ...https, ...chaves, [falta]: undefined, CPF_LOOKUP_PROVIDER: 'assertiva' }));
        } catch (error) {
          return (error as Error).message;
        }
        return 'subiu';
      })();
      expect(message, falta).toMatch(/ASSERTIVA_CLIENT_ID e ASSERTIVA_CLIENT_SECRET/);
      expect(message).not.toContain(chaves.ASSERTIVA_CLIENT_ID);
      expect(message).not.toContain(chaves.ASSERTIVA_CLIENT_SECRET);
    }
    expect(() =>
      loadEnv(
        base({
          ...https,
          ASSERTIVA_CLIENT_ID: '  ',
          ASSERTIVA_CLIENT_SECRET: chaves.ASSERTIVA_CLIENT_SECRET,
          CPF_LOOKUP_PROVIDER: 'assertiva',
        }),
      ),
    ).toThrow(/ASSERTIVA_CLIENT_ID/);
  });
  it('a Assertiva só vale em produção: o desenvolvimento usa só dados fictícios', () => {
    expect(() => loadEnv(base({ ...chaves, CPF_LOOKUP_PROVIDER: 'assertiva' }))).toThrow(
      /Assertiva só vale em produção/,
    );
  });
  it('as chaves sozinhas não ligam a Assertiva', () => {
    expect(loadEnv(base({ ...https, ...chaves })).CPF_LOOKUP_PROVIDER).toBe('disabled');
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

describe('MAIL_PROVIDER e SMTP (ADR-0035: redefinição de senha por e-mail)', () => {
  const https = { NODE_ENV: 'production', APP_ORIGIN: 'https://crm.exemplo.test' };
  const smtp = {
    MAIL_PROVIDER: 'smtp',
    SMTP_HOST: 'smtp.exemplo.test',
    MAIL_FROM: 'Saúde Livre <nao-responda@exemplo.test>',
  };
  const messageOf = (extra: Record<string, string | undefined>): string => {
    try {
      loadEnv(base(extra));
      return '';
    } catch (error) {
      return (error as Error).message;
    }
  };

  it('padrão disabled, inclusive em produção (sem SMTP definido, nada muda para quem usa)', () => {
    expect(loadEnv(base()).MAIL_PROVIDER).toBe('disabled');
    expect(loadEnv(base(https)).MAIL_PROVIDER).toBe('disabled');
    expect(loadEnv(base()).SMTP_PORT).toBe(587);
    expect(loadEnv(base()).SMTP_SECURE).toBe(false);
  });

  it('o simulado só fora de produção', () => {
    expect(loadEnv(base({ MAIL_PROVIDER: 'simulated', MAIL_OUTBOX_DIR: '/tmp/caixa' })).MAIL_OUTBOX_DIR).toBe(
      '/tmp/caixa',
    );
    expect(messageOf({ ...https, MAIL_PROVIDER: 'simulated' })).toMatch(/MAIL_PROVIDER: O e-mail simulado/);
    expect(messageOf({ MAIL_PROVIDER: 'sendgrid' })).toMatch(/MAIL_PROVIDER/);
  });

  it('o SMTP exige o servidor e o remetente; usuário e senha vão juntos', () => {
    const env = loadEnv(base({ ...https, ...smtp, SMTP_PORT: '465', SMTP_SECURE: 'true' }));
    expect(env).toMatchObject({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.exemplo.test', SMTP_PORT: 465 });
    expect(env.SMTP_SECURE).toBe(true);
    expect(messageOf({ ...smtp, SMTP_HOST: undefined })).toMatch(/MAIL_PROVIDER: O envio por SMTP exige/);
    expect(messageOf({ ...smtp, MAIL_FROM: undefined })).toMatch(/MAIL_PROVIDER: O envio por SMTP exige/);
    expect(messageOf({ ...smtp, SMTP_USER: 'usuario' })).toMatch(/SMTP_USER: SMTP_USER e SMTP_PASSWORD/);
    expect(messageOf({ ...smtp, SMTP_PASSWORD: 'segredo-que-nao-pode-aparecer' })).toMatch(/SMTP_USER/);
    expect(messageOf({ ...smtp, SMTP_SECURE: 'sim' })).toMatch(/SMTP_SECURE/);
    expect(messageOf({ ...smtp, SMTP_PORT: '0' })).toMatch(/SMTP_PORT/);
  });

  it('o remetente numa linha só (vai para o cabeçalho From), sem repetir valores na mensagem de erro', () => {
    for (const from of ['nao-responda@exemplo.test', 'Saúde Livre <nao-responda@exemplo.test>']) {
      expect(loadEnv(base({ ...smtp, MAIL_FROM: from })).MAIL_FROM, from).toBe(from);
    }
    for (const from of [
      'sem-arroba',
      'Nome <a@b>',
      'Nome <a@exemplo.test>\r\nBcc: alvo@exemplo.test',
      'a@exemplo.test\nX: y',
      '"Aspas" <a@exemplo.test>',
    ]) {
      const message = messageOf({ ...smtp, MAIL_FROM: from });
      expect(message, from).toMatch(/MAIL_FROM: MAIL_FROM deve ser/);
      expect(message).not.toContain('alvo@exemplo.test');
    }
    // A senha nunca aparece na mensagem de erro.
    expect(
      messageOf({ ...smtp, SMTP_HOST: undefined, SMTP_USER: 'u', SMTP_PASSWORD: 'segredo-do-smtp' }),
    ).not.toContain('segredo-do-smtp');
  });
});
