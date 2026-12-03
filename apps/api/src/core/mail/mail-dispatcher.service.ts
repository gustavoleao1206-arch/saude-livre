import { setTimeout as delay } from 'node:timers/promises';
import { Inject, Injectable, Logger, type BeforeApplicationShutdown } from '@nestjs/common';
import { MAIL_SENDER, type MailMessage, type MailSender } from './mail-sender.js';

/** Quanto o desligamento da API espera os envios em andamento. */
const SHUTDOWN_WAIT_MS = 15_000;

/** O que um erro de envio pode deixar no log: só o tipo e os códigos (a mensagem do SMTP pode trazer o endereço). */
export function mailErrorSummary(error: unknown): { err: string; code?: string; responseCode?: number } {
  const e = error as { name?: unknown; code?: unknown; responseCode?: unknown } | null;
  return {
    err: typeof e?.name === 'string' ? e.name : 'Error',
    ...(typeof e?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.code) ? { code: e.code } : {}),
    ...(typeof e?.responseCode === 'number' ? { responseCode: e.responseCode } : {}),
  };
}

/**
 * Envia os e-mails FORA da requisição (ADR-0035): a resposta não espera o SMTP, e o tempo dela não revela se havia
 * para quem enviar. Um erro de envio vai ao log só com o tipo da mensagem e o código do erro, nunca com o destinatário,
 * o assunto, o corpo ou o link. O desligamento da API espera os envios em andamento (até 15 s).
 */
@Injectable()
export class MailDispatcher implements BeforeApplicationShutdown {
  private readonly logger = new Logger('Mail');
  private readonly pending = new Set<Promise<void>>();

  constructor(@Inject(MAIL_SENDER) private readonly sender: MailSender) {}

  /** O envio está ligado (`MAIL_PROVIDER` diferente de `disabled`). */
  get enabled(): boolean {
    return this.sender.mode !== 'disabled';
  }

  /** Agenda o envio para depois da resposta. `kind` identifica a mensagem no log (ex.: `password_reset`). */
  dispatch(kind: string, message: MailMessage): void {
    if (!this.enabled) return;
    const job: Promise<void> = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => this.sender.send(message))
      .catch((error: unknown) => {
        this.logger.warn({ kind, ...mailErrorSummary(error) }, 'Falha no envio de e-mail');
      })
      .finally(() => {
        this.pending.delete(job);
      });
    this.pending.add(job);
  }

  /** Espera os envios agendados até aqui (e os que eles agendarem). Para os testes e o desligamento. */
  async drain(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  async beforeApplicationShutdown(): Promise<void> {
    await Promise.race([this.drain(), delay(SHUTDOWN_WAIT_MS, undefined, { ref: false })]);
  }
}
