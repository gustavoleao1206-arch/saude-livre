import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BlindIndex, foreignDocumentValue, parseForeignDocumentValue, PiiCipher } from './pii.js';
import { AeadBox, deriveSubkey, SecretBox, SecretBoxError } from './secret-box.js';

const env = {
  DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  BLIND_INDEX_KEY: randomBytes(32).toString('base64'),
};
const TENANT = '01900000-0000-7000-8000-00000000000a';
const OTHER_TENANT = '01900000-0000-7000-8000-00000000000b';
const PATIENT = '01900000-0000-7000-8000-000000000001';
const OTHER_PATIENT = '01900000-0000-7000-8000-000000000002';
const CPF = '52998224725';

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
    const other = new SecretBox({ DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
    expect(() => other.open(sealed, 'aad')).toThrow(SecretBoxError);
  });

  it('a chave do TOTP continua a DATA_ENCRYPTION_KEY direta (segredos do M01 seguem legíveis)', () => {
    const direct = new AeadBox(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
    expect(direct.open(box.seal(secret, 'x'), 'x')).toEqual(secret);
  });
});

describe('PiiCipher (ADR-0009)', () => {
  const pii = new PiiCipher(env);
  const owner = { tenantId: TENANT, patientId: PATIENT };

  it('cifra o CPF sem deixar o número no texto cifrado e decifra no mesmo dono e campo', () => {
    const sealed = pii.seal(owner, 'cpf', CPF);
    expect(Buffer.from(sealed).includes(Buffer.from(CPF))).toBe(false);
    expect(pii.open(owner, 'cpf', sealed)).toBe(CPF);
  });

  it('texto cifrado copiado para outra pessoa, outro tenant ou outro campo não decifra', () => {
    const sealed = pii.seal(owner, 'cpf', CPF);
    expect(() => pii.open({ ...owner, patientId: OTHER_PATIENT }, 'cpf', sealed)).toThrow(SecretBoxError);
    expect(() => pii.open({ ...owner, tenantId: OTHER_TENANT }, 'cpf', sealed)).toThrow(SecretBoxError);
    expect(() => pii.open(owner, 'cns', sealed)).toThrow(SecretBoxError);
  });

  it('usa subchave própria (HKDF): a chave do TOTP não abre o dado pessoal', () => {
    const sealed = pii.seal(owner, 'cpf', CPF);
    const totp = new SecretBox(env);
    expect(() => totp.open(sealed, `patient:${TENANT}:${PATIENT}:cpf`)).toThrow(SecretBoxError);
    const subkey = deriveSubkey(env.DATA_ENCRYPTION_KEY, 'sl:pii:v1');
    expect(subkey.equals(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'))).toBe(false);
    expect(new AeadBox(subkey).open(sealed, `patient:${TENANT}:${PATIENT}:cpf`).toString()).toBe(CPF);
  });
});

describe('BlindIndex', () => {
  const index = new BlindIndex(env);

  it('estável para o mesmo campo, tenant e valor; diferente entre tenants e campos', () => {
    const a = index.of('cpf', TENANT, CPF);
    expect(a).toHaveLength(32);
    expect(index.of('cpf', TENANT, CPF)).toEqual(a);
    expect(index.of('cpf', OTHER_TENANT, CPF)).not.toEqual(a);
    expect(index.of('cns', TENANT, CPF)).not.toEqual(a);
  });

  it('depende da BLIND_INDEX_KEY (sem a chave, nada é recalculável)', () => {
    const other = new BlindIndex({ BLIND_INDEX_KEY: randomBytes(32).toString('base64') });
    expect(other.of('cpf', TENANT, CPF)).not.toEqual(index.of('cpf', TENANT, CPF));
  });

  it('documento estrangeiro como tipo:país:número', () => {
    const value = foreignDocumentValue({ type: 'passport', country: 'PT', number: 'AB123456' });
    expect(value).toBe('passport:PT:AB123456');
    expect(parseForeignDocumentValue(value)).toEqual({ type: 'passport', country: 'PT', number: 'AB123456' });
  });
});
