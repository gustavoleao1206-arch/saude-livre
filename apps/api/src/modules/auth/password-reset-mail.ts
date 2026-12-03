import { PASSWORD_RESET_PATH, PASSWORD_RESET_TOKEN_MINUTES } from '@sl/contracts';
import type { MailMessage } from '../../core/mail/mail-sender.js';

/**
 * Os textos dos e-mails da redefinição de senha (ADR-0035): texto simples, com um HTML simples ao lado, sem imagem
 * nem rastreio. O link vem da configuração (`APP_ORIGIN`), nunca do cabeçalho `Host`, e o token vai no fragmento.
 */

/** Para o HTML: o nome da rede e o da pessoa vêm do cadastro. */
const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Uma linha só (o assunto vai para um cabeçalho). */
const oneLine = (value: string): string => value.replace(/[\r\n\t]+/g, ' ').trim();

const firstName = (name: string): string => oneLine(name).split(' ')[0] ?? '';

/** `https://origem/redefinir-senha#token=<token>`: o fragmento não vai ao servidor, aos logs nem ao `Referer`. */
export function passwordResetLink(appOrigin: string, token: string): string {
  return `${new URL(appOrigin).origin}${PASSWORD_RESET_PATH}#token=${encodeURIComponent(token)}`;
}

const paragraphs = (lines: readonly string[]): string =>
  lines.map((line) => `<p style="margin:0 0 16px">${line}</p>`).join('\n');

const htmlPage = (body: string): string =>
  '<!doctype html>\n<html lang="pt-BR"><body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;' +
  `line-height:1.5;color:#1f2937">\n${body}\n</body></html>`;

export interface ResetMailInput {
  readonly to: string;
  readonly personName: string;
  readonly networkName: string;
  readonly link: string;
}

/** "Redefinição de senha — <rede>": o link, a validade e o "se não foi você, ignore". */
export function passwordResetMessage(input: ResetMailInput): MailMessage {
  const network = oneLine(input.networkName);
  const name = firstName(input.personName);
  const greeting = name ? `Olá, ${name}.` : 'Olá.';
  const intro = `Recebemos um pedido para criar uma senha nova para a sua conta na rede ${network}, no Saúde Livre.`;
  const validity = `O link vale por ${PASSWORD_RESET_TOKEN_MINUTES} minutos e uma vez só.`;
  const ignore = 'Se não foi você que pediu, ignore este e-mail: a sua senha continua a mesma.';
  const automatic = 'Esta mensagem é automática. Não responda.';
  const text = [
    greeting,
    '',
    intro,
    '',
    'Para criar a senha nova, abra o link abaixo:',
    input.link,
    '',
    validity,
    ignore,
    '',
    automatic,
    '',
  ].join('\n');
  const html = htmlPage(
    paragraphs([
      escapeHtml(greeting),
      escapeHtml(intro),
      `<a href="${escapeHtml(input.link)}" style="display:inline-block;padding:10px 18px;background:#0f766e;` +
        'color:#ffffff;text-decoration:none;border-radius:6px">Criar senha nova</a>',
      `Se o botão não abrir, copie este endereço no navegador:<br>${escapeHtml(input.link)}`,
      `${escapeHtml(validity)} ${escapeHtml(ignore)}`,
      `<span style="color:#6b7280;font-size:13px">${escapeHtml(automatic)}</span>`,
    ]),
  );
  return { to: input.to, subject: `Redefinição de senha — ${network}`, text, html };
}

export interface ChangedMailInput {
  readonly to: string;
  readonly personName: string;
  readonly networkName: string;
}

/** "Sua senha foi alterada": aviso depois da redefinição, SEM link (um aviso com link ensinaria a clicar em golpes). */
export function passwordChangedMessage(input: ChangedMailInput): MailMessage {
  const network = oneLine(input.networkName);
  const name = firstName(input.personName);
  const greeting = name ? `Olá, ${name}.` : 'Olá.';
  const done =
    `A senha da sua conta na rede ${network}, no Saúde Livre, acabou de ser alterada pelo link de redefinição ` +
    'enviado para este e-mail. As sessões abertas foram encerradas.';
  const alert = 'Se não foi você, procure agora o administrador da sua unidade.';
  const automatic = 'Esta mensagem é automática. Não responda.';
  const text = [greeting, '', done, '', alert, '', automatic, ''].join('\n');
  const html = htmlPage(
    paragraphs([
      escapeHtml(greeting),
      escapeHtml(done),
      `<strong>${escapeHtml(alert)}</strong>`,
      `<span style="color:#6b7280;font-size:13px">${escapeHtml(automatic)}</span>`,
    ]),
  );
  return { to: input.to, subject: `Sua senha foi alterada — ${network}`, text, html };
}
