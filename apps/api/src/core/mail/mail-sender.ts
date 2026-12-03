import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTransport, type Transporter } from 'nodemailer';

export const MAIL_SENDER = Symbol('MAIL_SENDER');

/** `disabled` (padrão), `simulated` (fora de produção) ou `smtp` (ADR-0035). */
export type MailMode = 'disabled' | 'simulated' | 'smtp';

/** Uma mensagem: um destinatário, o assunto, o texto simples e, opcional, um HTML simples. */
export interface MailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
}

/**
 * Envio de e-mail por adaptador (ADR-0035), como o WhatsApp (ADR-0019) e o emissor fiscal (ADR-0015). Quem envia
 * nunca loga o destinatário, o assunto nem o corpo (o link leva o token).
 */
export interface MailSender {
  readonly mode: MailMode;
  send(message: MailMessage): Promise<void>;
}

/** Desligado (padrão): a API não oferece nada que dependa de e-mail; enviar é erro de programação. */
export class DisabledMailSender implements MailSender {
  readonly mode = 'disabled' as const;

  send(): Promise<void> {
    return Promise.reject(new Error('Envio de e-mail desligado (MAIL_PROVIDER=disabled)'));
  }
}

/** Teto das mensagens guardadas na memória (as mais antigas saem). */
const MEMORY_LIMIT = 200;

/**
 * Simulado na memória (testes da API, ou `simulated` sem `MAIL_OUTBOX_DIR`): nada sai da máquina; as mensagens ficam
 * em `sent`, da mais antiga.
 */
export class MemoryMailSender implements MailSender {
  readonly mode = 'simulated' as const;
  readonly sent: MailMessage[] = [];

  send(message: MailMessage): Promise<void> {
    this.sent.push({ ...message });
    if (this.sent.length > MEMORY_LIMIT) this.sent.splice(0, this.sent.length - MEMORY_LIMIT);
    return Promise.resolve();
  }

  /** As mensagens para um endereço (comparação sem caixa). */
  to(address: string): MailMessage[] {
    const wanted = address.toLowerCase();
    return this.sent.filter((m) => m.to.toLowerCase() === wanted);
  }

  clear(): void {
    this.sent.length = 0;
  }
}

/**
 * Simulado em arquivos (`simulated` com `MAIL_OUTBOX_DIR`, fora de produção): cada mensagem vira um JSON na pasta,
 * para o desenvolvimento e o E2E abrirem o link. A pasta e os arquivos só para o dono (o link vale como senha).
 */
export class FileOutboxMailSender implements MailSender {
  readonly mode = 'simulated' as const;

  constructor(
    private readonly dir: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async send(message: MailMessage): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const at = this.now();
    const name = `${at.toISOString().replace(/[:.]/g, '-')}-${randomBytes(4).toString('hex')}.json`;
    const body = { createdAt: at.toISOString(), ...message };
    await writeFile(join(this.dir, name), `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  }
}

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  /** TLS desde a conexão (465). Sem ele, STARTTLS. */
  readonly secure: boolean;
  /** Recusa enviar sem TLS (STARTTLS obrigatório): sempre em produção. */
  readonly requireTls: boolean;
  readonly user?: string | undefined;
  readonly password?: string | undefined;
  readonly from: string;
}

/** Prazos do SMTP: um servidor lento não segura o envio (que já corre fora da requisição) por minutos. */
const SMTP_TIMEOUTS = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 } as const;

/**
 * SMTP genérico (`nodemailer`, aprovado no M01): a caixa da empresa, Google Workspace, Brevo, Amazon SES... A senha vem
 * do ambiente do servidor. Sem o registro do `nodemailer` (`logger: false`): o tráfego SMTP leva o destinatário e o link.
 */
export class SmtpMailSender implements MailSender {
  readonly mode = 'smtp' as const;
  private readonly transport: Transporter;

  constructor(
    private readonly config: SmtpConfig,
    transport?: Transporter,
  ) {
    this.transport =
      transport ??
      createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        requireTLS: !config.secure && config.requireTls,
        auth: config.user ? { user: config.user, pass: config.password ?? '' } : undefined,
        logger: false,
        debug: false,
        ...SMTP_TIMEOUTS,
      });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.config.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      ...(message.html ? { html: message.html } : {}),
    });
  }
}

/** O emissor da configuração (o `simulated` só fora de produção: o `env.ts` recusa em produção). */
export function mailSenderFor(env: {
  NODE_ENV: 'development' | 'test' | 'production';
  MAIL_PROVIDER: MailMode;
  MAIL_OUTBOX_DIR?: string | undefined;
  MAIL_FROM?: string | undefined;
  SMTP_HOST?: string | undefined;
  SMTP_PORT: number;
  SMTP_SECURE: boolean;
  SMTP_USER?: string | undefined;
  SMTP_PASSWORD?: string | undefined;
}): MailSender {
  if (env.MAIL_PROVIDER === 'smtp') {
    return new SmtpMailSender({
      host: env.SMTP_HOST!,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      requireTls: env.NODE_ENV === 'production',
      user: env.SMTP_USER,
      password: env.SMTP_PASSWORD,
      from: env.MAIL_FROM!,
    });
  }
  if (env.MAIL_PROVIDER === 'simulated' && env.NODE_ENV !== 'production') {
    return env.MAIL_OUTBOX_DIR ? new FileOutboxMailSender(env.MAIL_OUTBOX_DIR) : new MemoryMailSender();
  }
  return new DisabledMailSender();
}
