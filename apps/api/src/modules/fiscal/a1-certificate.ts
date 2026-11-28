import { createHash } from 'node:crypto';
import forge from 'node-forge';

/** Extensão ICP-Brasil (OtherName) com o CNPJ do titular do e-CNPJ: a Sefin recusa sem ela (E1209, E0716). */
export const ICP_BRASIL_CNPJ_OID = '2.16.76.1.3.3';
const SUBJECT_ALT_NAME_OID = '2.5.29.17';

/** Por que o arquivo foi recusado (vira um problema da API no serviço). */
export type A1ParseFailure = 'invalid' | 'without_cnpj';

export class A1ParseError extends Error {
  override readonly name = 'A1ParseError';
  constructor(readonly reason: A1ParseFailure) {
    super(reason === 'invalid' ? 'certificado A1 ilegível' : 'certificado sem o CNPJ ICP-Brasil');
  }
}

/** O que o sistema usa do A1. As chaves em PEM só existem em memória, dentro da API. */
export interface A1Certificate {
  readonly cnpj: string;
  readonly subjectName: string;
  readonly issuerName: string;
  readonly serialNumber: string;
  /** SHA-256 do certificado (DER), em hexadecimal minúsculo. */
  readonly fingerprint: string;
  readonly notBefore: Date;
  readonly notAfter: Date;
  readonly privateKeyPem: string;
  readonly certificatePem: string;
  /** Demais certificados do arquivo (cadeia da AC), em PEM. */
  readonly chainPem: readonly string[];
}

const commonName = (name: forge.pki.Certificate['subject']): string => {
  const cn = name.getField('CN') as { value?: unknown } | null;
  return typeof cn?.value === 'string' && cn.value.length > 0
    ? cn.value
    : name.attributes.map((a) => a.value).join(', ');
};

/** Lê o CNPJ do OtherName 2.16.76.1.3.3 na extensão subjectAltName (texto ou octetos com 14 dígitos). */
export function cnpjOf(cert: forge.pki.Certificate): string | null {
  const ext = (cert.extensions as { id?: string; value?: string }[]).find((e) => e.id === SUBJECT_ALT_NAME_OID);
  if (!ext?.value) return null;
  let names: forge.asn1.Asn1;
  try {
    names = forge.asn1.fromDer(ext.value);
  } catch {
    return null;
  }
  for (const name of Array.isArray(names.value) ? names.value : []) {
    // GeneralName otherName: [0] { type-id OID, [0] EXPLICIT valor }
    // Em tag específica de contexto, `type` é o número da tag ([0] = otherName), não um tipo universal.
    const tagNumber = Number(name.type);
    if (name.tagClass !== forge.asn1.Class.CONTEXT_SPECIFIC || tagNumber !== 0 || !Array.isArray(name.value)) continue;
    const [oid, wrapped] = name.value;
    if (!oid || typeof oid.value !== 'string' || forge.asn1.derToOid(oid.value) !== ICP_BRASIL_CNPJ_OID) continue;
    const inner = Array.isArray(wrapped?.value) ? wrapped.value[0] : wrapped;
    const raw = typeof inner?.value === 'string' ? inner.value : '';
    const digits = /\d{14}/.exec(raw);
    if (digits) return digits[0];
  }
  return null;
}

/**
 * Abre o `.pfx` (PKCS#12) com a senha: a chave privada e o certificado dela (o de entidade final), mais a cadeia.
 * Recusa (`invalid`) arquivo ilegível, senha errada ou sem a chave; recusa (`without_cnpj`) sem a extensão do CNPJ.
 * A validade e o CNPJ da empresa são conferidos pelo serviço.
 */
export function parseA1(pfx: Uint8Array, password: string): A1Certificate {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    const der = forge.util.createBuffer(Buffer.from(pfx).toString('binary'));
    p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), false, password);
  } catch {
    throw new A1ParseError('invalid');
  }
  const bags = (type: string) => p12.getBags({ bagType: type })[type] ?? [];
  const key = [...bags(forge.pki.oids.pkcs8ShroudedKeyBag!), ...bags(forge.pki.oids.keyBag!)]
    .map((b) => b.key)
    .find((k): k is forge.pki.rsa.PrivateKey => k !== undefined && 'n' in k);
  const certs = bags(forge.pki.oids.certBag!)
    .map((b) => b.cert)
    .filter((c): c is forge.pki.Certificate => c !== undefined);
  if (!key) throw new A1ParseError('invalid');
  const leaf = certs.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n?.equals(key.n));
  if (!leaf) throw new A1ParseError('invalid');
  const cnpj = cnpjOf(leaf);
  if (!cnpj) throw new A1ParseError('without_cnpj');
  const der = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(leaf)).getBytes(), 'binary');
  return {
    cnpj,
    subjectName: commonName(leaf.subject),
    issuerName: commonName(leaf.issuer),
    serialNumber: leaf.serialNumber.toUpperCase(),
    fingerprint: createHash('sha256').update(der).digest('hex'),
    notBefore: leaf.validity.notBefore,
    notAfter: leaf.validity.notAfter,
    privateKeyPem: forge.pki.privateKeyToPem(key),
    certificatePem: forge.pki.certificateToPem(leaf),
    chainPem: certs.filter((c) => c !== leaf).map((c) => forge.pki.certificateToPem(c)),
  };
}
