import { describe, expect, it } from 'vitest';
import { cleanUserAgent, ipHint, normalizeIp } from '../http/client-info.js';
import { maskChanges, maskEmail } from './masking.js';

describe('mascaramento da auditoria', () => {
  it('oculta senha, token, segredo, códigos e hashes em qualquer nível', () => {
    const masked = maskChanges({
      password: 'x',
      newPassword: 'y',
      temporaryPassword: 'z',
      sessionToken: 't',
      secret: 's',
      code: '123456',
      recoveryCodes: ['A'],
      passwordHash: '$argon2id$',
      nested: { totpSecret: 'k', name: 'Ana' },
      unitCode: 'MCZ-01',
      email: 'ana.souza@exemplo.test',
      count: 3,
    });
    expect(masked).toEqual({
      password: '[oculto]',
      newPassword: '[oculto]',
      temporaryPassword: '[oculto]',
      sessionToken: '[oculto]',
      secret: '[oculto]',
      code: '[oculto]',
      recoveryCodes: '[oculto]',
      passwordHash: '[oculto]',
      nested: { totpSecret: '[oculto]', name: 'Ana' },
      unitCode: 'MCZ-01',
      email: 'a***@exemplo.test',
      count: 3,
    });
    expect(maskEmail('x@y.test')).toBe('x***@y.test');
    expect(maskChanges(null)).toBeNull();
  });

  it('IP parcial (IPv4 e IPv6) e normalização', () => {
    expect(ipHint('177.12.34.56')).toBe('177.12.x.x');
    expect(ipHint('::ffff:10.1.2.3')).toBe('10.1.x.x');
    expect(ipHint('2804:14c:65:8000::1')).toBe('2804:14c:x:x');
    expect(ipHint('não é ip')).toBeNull();
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
  });

  it('User-Agent sem controles e com no máximo 512 caracteres', () => {
    expect(cleanUserAgent('Mozilla\u0000/5.0\n')).toBe('Mozilla/5.0');
    expect(cleanUserAgent('a'.repeat(600))).toHaveLength(512);
    expect(cleanUserAgent(undefined)).toBeNull();
  });
});
