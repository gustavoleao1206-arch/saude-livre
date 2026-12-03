import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Transporter } from 'nodemailer';
import { describe, expect, it, vi } from 'vitest';
import { MailDispatcher, mailErrorSummary } from './mail-dispatcher.service.js';
import {
  DisabledMailSender,
  FileOutboxMailSender,
  type MailMessage,
  mailSenderFor,
  MemoryMailSender,
  SmtpMailSender,
} from './mail-sender.js';

const message: MailMessage = {
  to: 'pessoa@exemplo.test',
  subject: 'Redefinição de senha — Rede Fictícia',
  text: 'Link: http://localhost:3100/redefinir-senha#token=abc',
  html: '<p>Link</p>',
};

const env = {
  NODE_ENV: 'development' as const,
  MAIL_PROVIDER: 'disabled' as const,
  SMTP_PORT: 587,
  SMTP_SECURE: false,
};

describe('ADR-0035: emissor de e-mail', () => {
  it('a configuração escolhe o emissor; o simulado nunca vale em produção', () => {
    expect(mailSenderFor(env)).toBeInstanceOf(DisabledMailSender);
    expect(mailSenderFor({ ...env, MAIL_PROVIDER: 'simulated' })).toBeInstanceOf(MemoryMailSender);
    expect(mailSenderFor({ ...env, MAIL_PROVIDER: 'simulated', MAIL_OUTBOX_DIR: '/tmp/x' })).toBeInstanceOf(
      FileOutboxMailSender,
    );
    expect(mailSenderFor({ ...env, NODE_ENV: 'production', MAIL_PROVIDER: 'simulated' })).toBeInstanceOf(
      DisabledMailSender,
    );
    const smtp = mailSenderFor({
      ...env,
      MAIL_PROVIDER: 'smtp',
      SMTP_HOST: 'smtp.exemplo.test',
      MAIL_FROM: 'nao-responda@exemplo.test',
    });
    expect(smtp).toBeInstanceOf(SmtpMailSender);
    expect(smtp.mode).toBe('smtp');
  });

  it('desligado: enviar é erro (a API não oferece nada que dependa de e-mail)', async () => {
    await expect(new DisabledMailSender().send()).rejects.toThrow(/desligado/);
  });

  it('simulado na memória: guarda as mensagens', async () => {
    const memory = new MemoryMailSender();
    await memory.send(message);
    expect(memory.to('PESSOA@exemplo.test')).toEqual([message]);
    memory.clear();
    expect(memory.sent).toEqual([]);
  });

  it('simulado em arquivos: um JSON por mensagem, só para o dono', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'sl-mail-')), 'caixa');
    try {
      const sender = new FileOutboxMailSender(dir, () => new Date('2026-12-02T12:00:00.000Z'));
      await sender.send(message);
      await sender.send({ ...message, subject: 'Outra' });
      const files = readdirSync(dir).sort();
      expect(files).toHaveLength(2);
      expect(files[0]).toMatch(/^2026-12-02T12-00-00-000Z-[0-9a-f]{8}\.json$/);
      const saved = JSON.parse(readFileSync(join(dir, files[0]!), 'utf8')) as Record<string, unknown>;
      expect(saved).toMatchObject({ createdAt: '2026-12-02T12:00:00.000Z', to: message.to, text: message.text });
      expect(statSync(join(dir, files[0]!)).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(join(dir, '..'), { recursive: true, force: true });
    }
  });

  it('SMTP: remetente da configuração, texto e HTML; TLS obrigatório em produção', async () => {
    const sendMail = vi.fn(() => Promise.resolve({}));
    const sender = new SmtpMailSender(
      { host: 'smtp.exemplo.test', port: 587, secure: false, requireTls: true, from: 'Saúde Livre <n@exemplo.test>' },
      { sendMail } as unknown as Transporter,
    );
    await sender.send(message);
    expect(sendMail).toHaveBeenCalledWith({
      from: 'Saúde Livre <n@exemplo.test>',
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    // O transporte real: STARTTLS exigido, autenticação só com usuário, sem o registro do nodemailer.
    const real = new SmtpMailSender({
      host: 'smtp.exemplo.test',
      port: 587,
      secure: false,
      requireTls: true,
      user: 'usuario',
      password: 'segredo',
      from: 'n@exemplo.test',
    }) as unknown as { transport: { options: Record<string, unknown> } };
    expect(real.transport.options).toMatchObject({
      host: 'smtp.exemplo.test',
      port: 587,
      secure: false,
      requireTLS: true,
      logger: false,
      debug: false,
      connectionTimeout: 10_000,
      auth: { user: 'usuario', pass: 'segredo' },
    });
    const direct = new SmtpMailSender({
      host: 'smtp.exemplo.test',
      port: 465,
      secure: true,
      requireTls: true,
      from: 'n@exemplo.test',
    }) as unknown as { transport: { options: Record<string, unknown> } };
    expect(direct.transport.options).toMatchObject({ secure: true, requireTLS: false, auth: undefined });
  });
});

describe('ADR-0035: envio fora da requisição', () => {
  it('agenda para depois e espera no drain; desligado não envia', async () => {
    const memory = new MemoryMailSender();
    const dispatcher = new MailDispatcher(memory);
    expect(dispatcher.enabled).toBe(true);
    dispatcher.dispatch('password_reset', message);
    // Ainda não: o envio corre depois (a resposta não espera).
    expect(memory.sent).toEqual([]);
    await dispatcher.drain();
    expect(memory.sent).toEqual([message]);

    const off = new MailDispatcher(new DisabledMailSender());
    expect(off.enabled).toBe(false);
    off.dispatch('password_reset', message);
    await off.drain();
  });

  it('erro de envio vai ao log só com o tipo e o código, nunca com o destinatário, o assunto ou o link', async () => {
    const failing = {
      mode: 'smtp' as const,
      send: () =>
        Promise.reject(
          Object.assign(new Error('550 5.1.1 <pessoa@exemplo.test>: Recipient address rejected'), {
            code: 'EENVELOPE',
            responseCode: 550,
          }),
        ),
    };
    const dispatcher = new MailDispatcher(failing);
    const warn = vi.spyOn((dispatcher as unknown as { logger: { warn: () => void } }).logger, 'warn');
    warn.mockImplementation(() => undefined);
    dispatcher.dispatch('password_reset', message);
    await dispatcher.drain();
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('EENVELOPE');
    expect(logged).not.toContain('pessoa@exemplo.test');
    expect(logged).not.toContain('token');
    expect(logged).not.toContain('Redefinição');
    expect(mailErrorSummary(Object.assign(new Error('x'), { code: 'código com <e-mail@x.test>' }))).toEqual({
      err: 'Error',
    });
    expect(mailErrorSummary(null)).toEqual({ err: 'Error' });
  });
});
