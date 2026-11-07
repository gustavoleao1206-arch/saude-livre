import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, otpauthUri, totp, totpStep, verifyTotp } from './totp.js';

/** Semente dos apêndices das RFCs (SHA-1): "12345678901234567890" em ASCII. */
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');

describe('HOTP (RFC 4226, apêndice D)', () => {
  it('confere os 10 valores oficiais (6 dígitos)', () => {
    const expected = [
      '755224',
      '287082',
      '359152',
      '969429',
      '338314',
      '254676',
      '287922',
      '162583',
      '399871',
      '520489',
    ];
    expect(expected.map((_, counter) => hotp(RFC_SECRET, BigInt(counter)))).toEqual(expected);
  });
});

describe('TOTP (RFC 6238, apêndice B — SHA-1, 8 dígitos, passo de 30 s)', () => {
  const vectors: [number, string, string][] = [
    [59, '0000000000000001', '94287082'],
    [1111111109, '00000000023523EC', '07081804'],
    [1111111111, '00000000023523ED', '14050471'],
    [1234567890, '000000000273EF07', '89005924'],
    [2000000000, '0000000003F940AA', '69279037'],
    [20000000000, '0000000027BC86AA', '65353130'],
  ];
  it.each(vectors)('T=%i → passo %s → %s', (seconds, stepHex, code) => {
    const at = new Date(seconds * 1000);
    expect(totpStep(at).toString(16).toUpperCase().padStart(16, '0')).toBe(stepHex);
    expect(totp(RFC_SECRET, at, 8)).toBe(code);
  });
});

describe('verificação', () => {
  const secret = Buffer.from('segredo-de-teste-20b', 'ascii');
  const now = new Date('2026-11-06T12:00:15.000Z');

  it('aceita o passo atual e os vizinhos (±30 s), recusa fora da janela', () => {
    const step = totpStep(now);
    expect(verifyTotp(secret, totp(secret, now), now)).toBe(step);
    expect(verifyTotp(secret, totp(secret, new Date(now.getTime() - 30_000)), now)).toBe(step - 1n);
    expect(verifyTotp(secret, totp(secret, new Date(now.getTime() + 30_000)), now)).toBe(step + 1n);
    expect(verifyTotp(secret, totp(secret, new Date(now.getTime() - 61_000)), now)).toBeNull();
    expect(verifyTotp(secret, totp(secret, new Date(now.getTime() + 61_000)), now)).toBeNull();
  });

  it('anti-replay: recusa o passo já usado e qualquer passo anterior', () => {
    const step = totpStep(now);
    const code = totp(secret, now);
    expect(verifyTotp(secret, code, now, { lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, totp(secret, new Date(now.getTime() - 30_000)), now, { lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, code, now, { lastUsedStep: step - 1n })).toBe(step);
  });

  it('recusa formato inválido e código errado', () => {
    expect(verifyTotp(secret, '12345', now)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
    const wrong = String((Number(totp(secret, now)) + 1) % 1_000_000).padStart(6, '0');
    expect(verifyTotp(secret, wrong, now)).toBeNull();
  });
});

describe('base32 e URI do QR', () => {
  it('base32 (RFC 4648) ida e volta, sem preenchimento', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    expect(base32Encode(RFC_SECRET)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('otpauth com emissor, conta, algoritmo, dígitos e período', () => {
    const uri = otpauthUri({ secret: RFC_SECRET, issuer: 'Saúde Livre', account: 'ana@exemplo.test' });
    expect(uri.startsWith('otpauth://totp/Sa%C3%BAde%20Livre:ana%40exemplo.test?')).toBe(true);
    const params = new URL(uri).searchParams;
    expect(params.get('secret')).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(params.get('issuer')).toBe('Saúde Livre');
    expect([params.get('algorithm'), params.get('digits'), params.get('period')]).toEqual(['SHA1', '6', '30']);
  });
});
