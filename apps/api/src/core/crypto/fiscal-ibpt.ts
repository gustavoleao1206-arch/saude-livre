import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { AeadBox, type Bytes, deriveSubkey } from './secret-box.js';

/** Finalidade HKDF da subchave do token do IBPT (separada da do certificado A1). */
export const FISCAL_IBPT_HKDF_INFO = 'sl:fiscal-ibpt:v1';

/** Dono do token: a rede e o CNPJ (há um token por CNPJ). */
export interface FiscalIbptTokenOwner {
  readonly tenantId: string;
  readonly legalEntityId: string;
}

const aadOf = (owner: FiscalIbptTokenOwner): string => `fiscal_ibpt:${owner.tenantId}:${owner.legalEntityId}:token`;

/**
 * Token da API do IBPT (ADR-0049 etapa 2): AES-256-GCM com subchave própria e dados associados presos à rede e ao CNPJ
 * (o cifrado de um não serve no outro). Nunca vai para a resposta, para a auditoria ou para logs; só a consulta ao IBPT
 * o decifra.
 */
@Injectable()
export class FiscalIbptTokenCipher {
  private readonly box: AeadBox;

  constructor(@Inject(APP_ENV) env: Pick<Env, 'DATA_ENCRYPTION_KEY'>) {
    this.box = new AeadBox(deriveSubkey(env.DATA_ENCRYPTION_KEY, FISCAL_IBPT_HKDF_INFO));
  }

  seal(owner: FiscalIbptTokenOwner, token: string): Bytes {
    return this.box.seal(Buffer.from(token, 'utf8'), aadOf(owner));
  }

  open(owner: FiscalIbptTokenOwner, sealed: Uint8Array): string {
    return this.box.open(sealed, aadOf(owner)).toString('utf8');
  }
}
