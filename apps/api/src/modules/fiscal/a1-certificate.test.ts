import { describe, expect, it } from 'vitest';
import { syntheticA1 } from '../../../test/support/a1-fixture.js';
import { A1ParseError, parseA1 } from './a1-certificate.js';

const CNPJ = '11222333000181';

describe('parseA1 (ADR-0020): leitura do certificado A1 (.pfx)', () => {
  it('abre com a senha e devolve o CNPJ ICP-Brasil, a validade, o SHA-256 e as chaves em PEM', () => {
    const notAfter = new Date('2027-12-31T23:59:59Z');
    const a1 = parseA1(syntheticA1({ cnpj: CNPJ, password: 's3nha forte', notAfter }), 's3nha forte');
    expect(a1.cnpj).toBe(CNPJ);
    expect(a1.subjectName).toBe(`EMPRESA SINTETICA DE TESTE:${CNPJ}`);
    expect(a1.issuerName).toBe('AC SINTETICA DE TESTE');
    expect(a1.serialNumber).toBe('0A1B2C3D4E5F');
    expect(a1.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(a1.notAfter.toISOString()).toBe('2027-12-31T23:59:59.000Z');
    expect(a1.privateKeyPem).toContain('BEGIN RSA PRIVATE KEY');
    expect(a1.certificatePem).toContain('BEGIN CERTIFICATE');
    expect(a1.chainPem).toEqual([]);
  });

  it('senha errada, arquivo truncado ou que não é PKCS#12: recusa como ilegível', () => {
    const pfx = syntheticA1({ cnpj: CNPJ, password: 'certa' });
    const motivo = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return error instanceof A1ParseError ? error.reason : 'outro';
      }
      return 'aceitou';
    };
    expect(motivo(() => parseA1(pfx, 'errada'))).toBe('invalid');
    expect(motivo(() => parseA1(pfx.subarray(0, 100), 'certa'))).toBe('invalid');
    expect(motivo(() => parseA1(Buffer.from('não é um certificado'), 'certa'))).toBe('invalid');
  });

  it('certificado sem a extensão do CNPJ (não é e-CNPJ): recusa', () => {
    expect(() => parseA1(syntheticA1({ cnpj: null, password: 'x' }), 'x')).toThrow(
      expect.objectContaining({ reason: 'without_cnpj' }),
    );
  });

  it('a senha conta espaços (não é aparada)', () => {
    const pfx = syntheticA1({ cnpj: CNPJ, password: ' com espaço ' });
    expect(parseA1(pfx, ' com espaço ').cnpj).toBe(CNPJ);
    expect(() => parseA1(pfx, 'com espaço')).toThrow(A1ParseError);
  });
});
