import forge from 'node-forge';
import { ICP_BRASIL_CNPJ_OID } from '../../src/modules/fiscal/a1-certificate.js';

/**
 * Certificado A1 SINTÉTICO para os testes (ADR-0020): autoassinado, com a extensão ICP-Brasil do CNPJ
 * (OtherName 2.16.76.1.3.3), empacotado em PKCS#12 com senha. Não vale na Sefin: serve para o envio, a cifragem e a
 * assinatura da DPS. Nunca use certificado real nos testes.
 */
export interface SyntheticA1Options {
  /** CNPJ gravado na extensão; `null` gera o certificado sem a extensão. */
  readonly cnpj: string | null;
  readonly password: string;
  readonly notBefore?: Date;
  readonly notAfter?: Date;
  readonly commonName?: string;
}

let cachedKeys: forge.pki.rsa.KeyPair | null = null;
/** Uma chave por processo de teste (gerar RSA 2048 custa). */
const keys = (): forge.pki.rsa.KeyPair => (cachedKeys ??= forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 }));

const cnpjAltName = (cnpj: string): forge.asn1.Asn1 => {
  const { asn1 } = forge;
  const otherName = asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, [
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer(ICP_BRASIL_CNPJ_OID).getBytes()),
    asn1.create(asn1.Class.CONTEXT_SPECIFIC, 0, true, [
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, cnpj),
    ]),
  ]);
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [otherName]);
};

export function syntheticA1(options: SyntheticA1Options): Buffer {
  const pair = keys();
  const cert = forge.pki.createCertificate();
  cert.publicKey = pair.publicKey;
  cert.serialNumber = '0a1b2c3d4e5f';
  const now = new Date();
  cert.validity.notBefore = options.notBefore ?? new Date(now.getTime() - 24 * 60 * 60 * 1000);
  cert.validity.notAfter = options.notAfter ?? new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
  const subject = [
    {
      name: 'commonName',
      value: options.commonName ?? `EMPRESA SINTETICA DE TESTE:${options.cnpj ?? '00000000000000'}`,
    },
    { name: 'countryName', value: 'BR' },
    { name: 'organizationName', value: 'ICP-Brasil (SINTETICO)' },
  ];
  cert.setSubject(subject);
  cert.setIssuer([
    { name: 'commonName', value: 'AC SINTETICA DE TESTE' },
    { name: 'countryName', value: 'BR' },
  ]);
  const extensions: object[] = [
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, keyEncipherment: true },
    { name: 'extKeyUsage', clientAuth: true, emailProtection: true },
  ];
  if (options.cnpj !== null) extensions.push({ id: '2.5.29.17', value: cnpjAltName(options.cnpj) });
  cert.setExtensions(extensions);
  cert.sign(pair.privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(pair.privateKey, [cert], options.password, { algorithm: '3des' });
  return Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary');
}
