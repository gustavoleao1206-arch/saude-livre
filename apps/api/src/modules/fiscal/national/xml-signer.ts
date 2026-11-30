import { SignedXml } from 'xml-crypto';

/*
 * Assinatura XML-DSig envelopada dos documentos da NFS-e nacional (ADR-0020): a DPS assina `infDPS`; o pedido de
 * evento assina `infPedReg`. A assinatura vai depois do elemento assinado, sem prefixo de namespace (E1228), com a
 * canonicalização C14N 1.0 e o certificado do A1 em `KeyInfo/X509Data`.
 *
 * O algoritmo não está fixado na documentação aberta (a Swagger só abre com certificado): fica em
 * `NFSE_SIGNATURE_ALGORITHM`, e o primeiro envio à Produção Restrita confirma (E0714 = assinatura recusada).
 */

export type NfseSignatureAlgorithm = 'rsa-sha256' | 'rsa-sha1';

const ALGORITHMS: Record<NfseSignatureAlgorithm, { signature: string; digest: string }> = {
  'rsa-sha256': {
    signature: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    digest: 'http://www.w3.org/2001/04/xmlenc#sha256',
  },
  'rsa-sha1': {
    signature: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
    digest: 'http://www.w3.org/2000/09/xmldsig#sha1',
  },
};

const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';

export interface XmlSigningKey {
  readonly privateKeyPem: string;
  readonly certificatePem: string;
}

/** Só o conteúdo em Base64 do certificado (sem as linhas BEGIN/END), como vai no X509Certificate. */
const certificateBody = (pem: string): string =>
  pem
    .replace(/-----BEGIN CERTIFICATE-----/, '')
    .replace(/-----END CERTIFICATE-----/, '')
    .replace(/\s+/g, '');

/**
 * Assina o elemento `elementName` (que tem o atributo `Id`) e devolve o XML com a `Signature` logo depois dele.
 * O XML de entrada não pode ter espaços entre os elementos: o texto assinado é o enviado.
 */
export function signXml(
  xml: string,
  elementName: string,
  key: XmlSigningKey,
  algorithm: NfseSignatureAlgorithm,
): string {
  const { signature, digest } = ALGORITHMS[algorithm];
  const xpath = `//*[local-name(.)='${elementName}']`;
  const signer = new SignedXml({
    privateKey: key.privateKeyPem,
    publicCert: key.certificatePem,
    signatureAlgorithm: signature,
    canonicalizationAlgorithm: C14N,
    getKeyInfoContent: () =>
      `<X509Data><X509Certificate>${certificateBody(key.certificatePem)}</X509Certificate></X509Data>`,
  });
  signer.addReference({ xpath, transforms: [ENVELOPED, C14N], digestAlgorithm: digest });
  signer.computeSignature(xml, { location: { reference: xpath, action: 'after' } });
  return signer.getSignedXml();
}
