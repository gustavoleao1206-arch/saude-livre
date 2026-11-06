import { describe, expect, it } from 'vitest';
import { generateTemporaryPassword, hashPassword, temporaryPasswordExpiresAt, verifyPassword } from './passwords.js';

describe('senhas', () => {
  it('senha provisória: 4 grupos de 5, sem caracteres ambíguos, aleatória', () => {
    const generated = Array.from({ length: 200 }, generateTemporaryPassword);
    for (const password of generated) {
      expect(password).toMatch(/^[A-HJ-NP-Za-km-np-z2-9]{5}(?:-[A-HJ-NP-Za-km-np-z2-9]{5}){3}$/);
      expect(password).not.toMatch(/[01OIlo]/);
    }
    expect(new Set(generated).size).toBe(generated.length);
  });

  it('hash argon2id (19 MiB, t=2, p=1) confere só com a senha certa', async () => {
    const password = generateTemporaryPassword();
    const hash = await hashPassword(password);
    expect(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(hash).not.toContain(password);
    expect(await verifyPassword(hash, password)).toBe(true);
    expect(await verifyPassword(hash, `${password}x`)).toBe(false);
  });

  it('hash malformado conta como senha errada (sem exceção)', async () => {
    expect(await verifyPassword('não é um hash', 'qualquer')).toBe(false);
  });

  it('senha provisória vale 72 horas', () => {
    const now = new Date('2026-11-06T12:00:00.000Z');
    expect(temporaryPasswordExpiresAt(now).toISOString()).toBe('2026-11-09T12:00:00.000Z');
  });
});
