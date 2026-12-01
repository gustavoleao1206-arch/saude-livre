import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ipOrigin } from './login-attempt-store.service.js';
import { type LoginChoice, LoginChoiceSealer } from './login-choice.js';

const key = () => ({ DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64') });

describe('escolha da rede no login (M15b, ADR-0028)', () => {
  const env = key();
  const sealer = new LoginChoiceSealer(env);
  const now = new Date('2026-12-01T12:00:00Z');
  const choice: LoginChoice = {
    email: 'pessoa@exemplo.test',
    origin: ipOrigin('203.0.113.7'),
    candidates: [
      { tenantId: randomUUID(), userId: randomUUID() },
      { tenantId: randomUUID(), userId: randomUUID() },
    ],
    expiresAt: new Date(now.getTime() + 120_000),
  };

  it('abre o que selou, sem nada legível no cookie', () => {
    const sealed = sealer.seal(choice);
    expect(sealed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain('pessoa');
    expect(Buffer.from(sealed, 'base64url').toString('latin1')).not.toContain(choice.candidates[0]!.tenantId);
    expect(sealer.open(sealed, now)).toEqual(choice);
  });

  it('recusa vencida, adulterada, de outra chave, curta demais e lixo', () => {
    const sealed = sealer.seal(choice);
    expect(sealer.open(sealed, new Date(now.getTime() + 120_000))).toBeNull();
    const bytes = Buffer.from(sealed, 'base64url');
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    expect(sealer.open(bytes.toString('base64url'), now)).toBeNull();
    expect(new LoginChoiceSealer(key()).open(sealed, now)).toBeNull();
    expect(sealer.open(sealer.seal({ ...choice, candidates: choice.candidates.slice(0, 1) }), now)).toBeNull();
    expect(sealer.open('não-é-base64url!', now)).toBeNull();
    expect(sealer.open('a'.repeat(5000), now)).toBeNull();
    expect(sealer.open(null, now)).toBeNull();
  });
});
