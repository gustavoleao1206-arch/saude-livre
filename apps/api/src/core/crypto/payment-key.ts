import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { AeadBox, type Bytes, deriveSubkey } from './secret-box.js';

/** Finalidade HKDF da subchave da chave PIX de devolução (separada da dos dados pessoais). */
export const PAYMENT_KEY_HKDF_INFO = 'sl:payment-key:v1';

/** Registro dono da chave: o pedido de cancelamento ou a devolução criada na aprovação. */
export interface PaymentKeyOwner {
  readonly tenantId: string;
  readonly kind: 'sale_request' | 'sale_refund';
  readonly id: string;
}

const aadOf = (owner: PaymentKeyOwner): string => `${owner.kind}:${owner.tenantId}:${owner.id}:payment_key`;

/**
 * Chave PIX do pagador para a devolução (2.4.16, S7; ADR-0009): AES-256-GCM com subchave própria e
 * dados associados presos ao registro. Nunca vai para o JSON do pedido, para a auditoria ou para
 * logs; a tela vê só os últimos caracteres. Ao virar devolução, é decifrada e cifrada de novo para
 * a linha da devolução.
 */
@Injectable()
export class PaymentKeyCipher {
  private readonly box: AeadBox;

  constructor(@Inject(APP_ENV) env: Pick<Env, 'DATA_ENCRYPTION_KEY'>) {
    this.box = new AeadBox(deriveSubkey(env.DATA_ENCRYPTION_KEY, PAYMENT_KEY_HKDF_INFO));
  }

  seal(owner: PaymentKeyOwner, key: string): Bytes {
    return this.box.seal(Buffer.from(key, 'utf8'), aadOf(owner));
  }

  open(owner: PaymentKeyOwner, sealed: Uint8Array): string {
    return this.box.open(sealed, aadOf(owner)).toString('utf8');
  }
}

/** Últimos 4 caracteres (a tela mostra "•••• 1234"); chaves curtas não mostram nada. */
export const paymentKeyHint = (key: string): string => (key.length > 6 ? key.slice(-4) : '');
