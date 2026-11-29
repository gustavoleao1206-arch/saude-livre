import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { AeadBox, type Bytes, deriveSubkey } from './secret-box.js';

/** Finalidade HKDF da subchave dos certificados A1 (separada da dos dados pessoais e da chave PIX). */
export const FISCAL_CERTIFICATE_HKDF_INFO = 'sl:fiscal-cert:v1';

/** Certificado dono do segredo: a rede, o CNPJ e a linha de `fiscal_certificates`. */
export interface FiscalCertificateOwner {
  readonly tenantId: string;
  readonly legalEntityId: string;
  readonly certificateId: string;
}

type Part = 'pfx' | 'password';

const aadOf = (owner: FiscalCertificateOwner, part: Part): string =>
  `fiscal_certificate:${owner.tenantId}:${owner.legalEntityId}:${owner.certificateId}:${part}`;

/**
 * Arquivo `.pfx` e senha do certificado A1 (ADR-0020, decisão F3): AES-256-GCM com subchave própria e dados
 * associados presos à rede, ao CNPJ e ao certificado (um cifrado não serve em outra linha). Nunca vão para a
 * resposta, para a auditoria ou para logs; só o emissor nacional os decifra, na hora de emitir.
 */
@Injectable()
export class FiscalCertificateCipher {
  private readonly box: AeadBox;

  constructor(@Inject(APP_ENV) env: Pick<Env, 'DATA_ENCRYPTION_KEY'>) {
    this.box = new AeadBox(deriveSubkey(env.DATA_ENCRYPTION_KEY, FISCAL_CERTIFICATE_HKDF_INFO));
  }

  seal(owner: FiscalCertificateOwner, pfx: Uint8Array, password: string): { pfx: Bytes; password: Bytes } {
    return {
      pfx: this.box.seal(Buffer.from(pfx), aadOf(owner, 'pfx')),
      password: this.box.seal(Buffer.from(password, 'utf8'), aadOf(owner, 'password')),
    };
  }

  open(
    owner: FiscalCertificateOwner,
    sealed: { pfx: Uint8Array; password: Uint8Array },
  ): { pfx: Buffer; password: string } {
    return {
      pfx: this.box.open(sealed.pfx, aadOf(owner, 'pfx')),
      password: this.box.open(sealed.password, aadOf(owner, 'password')).toString('utf8'),
    };
  }
}
