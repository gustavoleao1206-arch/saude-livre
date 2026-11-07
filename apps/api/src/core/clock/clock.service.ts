import { setTimeout as delay } from 'node:timers/promises';
import { Injectable } from '@nestjs/common';

/**
 * Relógio da aplicação. Toda regra de tempo (expiração de sessão, dispositivo confiável, TOTP,
 * bloqueio de login) usa este serviço em vez de `new Date()`, para os testes controlarem o tempo
 * (`overrideProvider(ClockService)`). Instantes gravados no banco também vêm daqui — não dos
 * `DEFAULT now()` das colunas —, para que as comparações usem um único relógio.
 */
@Injectable()
export class ClockService {
  now(): Date {
    return new Date();
  }

  /** Espera `ms` milissegundos (atraso progressivo do login). */
  async sleep(ms: number): Promise<void> {
    if (ms > 0) await delay(ms);
  }
}
