import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Env } from '../config/env.js';
import { SecretBox, SecretBoxError, TokenHasher } from './auth-crypto.service.js';
import { generateRecoveryCodes } from './recovery-codes.js';

const env = {
  SESSION_PEPPER: randomBytes(32).toString('base64'),
  DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
} as Env;

describe('TokenHasher', () => {
  const hasher = new TokenHasher(env);

  it('emite token de 256 bits (base64url) e guarda só o HMAC de 32 bytes', () => {
    const issued = hasher.issue('session');
    expect(issued.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.hash).toHaveLength(32);
    expect(Buffer.from(issued.hash).toString('hex')).not.toContain(Buffer.from(issued.token).toString('hex'));
    expect(hasher.hash('session', issued.token)).toEqual(issued.hash);
    expect(TokenHasher.isWellFormed(issued.token)).toBe(true);
    expect(TokenHasher.isWellFormed('curto')).toBe(false);
  });

  it('separa finalidades e depende do pepper', () => {
    const { token } = hasher.issue('session');
    expect(hasher.hash('trusted_device', token)).not.toEqual(hasher.hash('session', token));
    const other = new TokenHasher({ ...env, SESSION_PEPPER: randomBytes(32).toString('base64') });
    expect(other.hash('session', token)).not.toEqual(hasher.hash('session', token));
  });
});

describe('SecretBox (AES-256-GCM)', () => {
  const box = new SecretBox(env);
  const secret = randomBytes(20);

  it('cifra com versão da chave, nonce e tag; decifra só com o mesmo aad', () => {
    const sealed = box.seal(secret, 'mfa_totp:t1:u1');
    expect(sealed[0]).toBe(1);
    expect(sealed.length).toBe(1 + 12 + 16 + 20);
    expect(Buffer.from(sealed).includes(secret)).toBe(false);
    expect(box.open(sealed, 'mfa_totp:t1:u1')).toEqual(secret);
    expect(() => box.open(sealed, 'mfa_totp:t1:u2')).toThrow(SecretBoxError);
  });

  it('recusa texto adulterado, versão desconhecida e chave diferente', () => {
    const sealed = box.seal(secret, 'aad');
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1]! ^= 1;
    expect(() => box.open(tampered, 'aad')).toThrow(SecretBoxError);
    const version = Buffer.from(sealed);
    version[0] = 9;
    expect(() => box.open(version, 'aad')).toThrow(SecretBoxError);
    const other = new SecretBox({ ...env, DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
    expect(() => other.open(sealed, 'aad')).toThrow(SecretBoxError);
  });
});

describe('códigos de recuperação', () => {
  it('10 códigos distintos no formato XXXXX-XXXXX, sem caracteres ambíguos', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
  });
});
