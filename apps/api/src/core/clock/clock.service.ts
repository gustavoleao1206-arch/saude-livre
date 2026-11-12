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

  /** Relógio monotônico em ms, para medir durações (não é a hora do dia). */
  monotonicMs(): number {
    return performance.now();
  }

  /**
   * Espera até `startedMs + targetMs` no relógio monotônico: piso de tempo de resposta (a
   * resposta sai no mesmo instante, qualquer que tenha sido o trabalho feito até ali).
   */
  async sleepUntil(startedMs: number, targetMs: number): Promise<void> {
    const remaining = startedMs + targetMs - this.monotonicMs();
    if (remaining > 0) await delay(remaining);
  }
}
