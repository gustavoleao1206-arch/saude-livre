import { gunzipSync, gzipSync } from 'node:zlib';
import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { AeadBox, type Bytes, deriveSubkey } from './secret-box.js';

/** Finalidade HKDF da subchave do XML das notas (separada da do certificado A1 e da dos dados pessoais). */
export const FISCAL_DOCUMENT_HKDF_INFO = 'sl:fiscal-doc:v1';

/** Nota dona do XML: a rede, o CNPJ emitente e a linha de `fiscal_documents`. */
export interface FiscalDocumentOwner {
  readonly tenantId: string;
  readonly legalEntityId: string;
  readonly documentId: string;
}

const aadOf = (owner: FiscalDocumentOwner): string =>
  `fiscal_document:${owner.tenantId}:${owner.legalEntityId}:${owner.documentId}:nfse_xml`;

const snapshotAadOf = (owner: FiscalDocumentOwner): string =>
  `fiscal_snapshot:${owner.tenantId}:${owner.legalEntityId}:${owner.documentId}:text`;

const distributionAadOf = (owner: FiscalDocumentOwner): string =>
  `fiscal_distribution:${owner.tenantId}:${owner.legalEntityId}:${owner.documentId}:xml`;

const inboundAadOf = (owner: FiscalDocumentOwner): string =>
  `nfe_document:${owner.tenantId}:${owner.legalEntityId}:${owner.documentId}:xml`;

/**
 * XML autorizado da NFS-e em repouso (ADR-0020 §5): traz o CPF ou o CNPJ e o nome do tomador. Mesmo esquema do
 * certificado A1 (AES-256-GCM, subchave HKDF da `DATA_ENCRYPTION_KEY`), com finalidade própria e os dados associados
 * presos à rede, ao CNPJ e à nota (um cifrado não serve em outra linha). Compactado (GZip) antes de cifrar.
 */
@Injectable()
export class FiscalDocumentCipher {
  private readonly box: AeadBox;

  constructor(@Inject(APP_ENV) env: Pick<Env, 'DATA_ENCRYPTION_KEY'>) {
    this.box = new AeadBox(deriveSubkey(env.DATA_ENCRYPTION_KEY, FISCAL_DOCUMENT_HKDF_INFO));
  }

  seal(owner: FiscalDocumentOwner, xml: string): Bytes {
    return this.box.seal(gzipSync(Buffer.from(xml, 'utf8')), aadOf(owner));
  }

  open(owner: FiscalDocumentOwner, sealed: Uint8Array): string {
    return gunzipSync(this.box.open(sealed, aadOf(owner))).toString('utf8');
  }

  /**
   * ADR-0049: o texto completo do retrato da nota quando a descrição leva o CPF do paciente (a cópia legível no banco
   * fica com o CPF mascarado). Dados associados próprios (`fiscal_snapshot`), presos à rede, ao CNPJ e à nota.
   */
  sealSnapshotText(owner: FiscalDocumentOwner, text: string): Bytes {
    return this.box.seal(gzipSync(Buffer.from(text, 'utf8')), snapshotAadOf(owner));
  }

  openSnapshotText(owner: FiscalDocumentOwner, sealed: Uint8Array): string {
    return gunzipSync(this.box.open(sealed, snapshotAadOf(owner))).toString('utf8');
  }

  /**
   * ADR-0050: o XML da nota ou do evento buscado no Ambiente Nacional (traz o CPF do tomador e a descrição do serviço).
   * Dados associados próprios (`fiscal_distribution`), presos à rede, ao CNPJ e à linha.
   */
  sealDistribution(owner: FiscalDocumentOwner, xml: string): Bytes {
    return this.box.seal(gzipSync(Buffer.from(xml, 'utf8')), distributionAadOf(owner));
  }

  openDistribution(owner: FiscalDocumentOwner, sealed: Uint8Array): string {
    return gunzipSync(this.box.open(sealed, distributionAadOf(owner))).toString('utf8');
  }

  /**
   * ADR-0054: o XML da NF-e de entrada, como o emitente a enviou. Dados associados próprios (`nfe_document`), presos à
   * rede, ao CNPJ destinatário e à linha. Guarda os bytes do arquivo: outra codificação estragaria a assinatura digital.
   */
  sealInbound(owner: FiscalDocumentOwner, file: Uint8Array): Bytes {
    return this.box.seal(gzipSync(file), inboundAadOf(owner));
  }

  openInbound(owner: FiscalDocumentOwner, sealed: Uint8Array): Buffer {
    return gunzipSync(this.box.open(sealed, inboundAadOf(owner)));
  }
}
