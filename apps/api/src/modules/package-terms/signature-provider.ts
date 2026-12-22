import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';

/**
 * ADR-0065: o provedor de assinatura eletrônica. Nenhum está contratado: em produção o envio fica indisponível, e a tela
 * diz isso. `simulated` registra o envio sem chamar ninguém (só fora de produção). Um provedor de verdade entra aqui,
 * com o convite saindo por uma fila depois da gravação e o PDF assinado guardado com o comprovante.
 */
@Injectable()
export class SignatureProvider {
  constructor(@Inject(APP_ENV) private readonly env: Pick<Env, 'SIGNATURE_PROVIDER'>) {}

  get mode(): 'simulated' | 'unavailable' {
    return this.env.SIGNATURE_PROVIDER === 'simulated' ? 'simulated' : 'unavailable';
  }
}
