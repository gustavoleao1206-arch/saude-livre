import { describe, expect, it } from 'vitest';
import { passwordChangedMessage, passwordResetLink, passwordResetMessage } from './password-reset-mail.js';

describe('ADR-0035: textos dos e-mails da redefinição de senha', () => {
  // Um token fictício no formato do de verdade (43 caracteres base64url).
  const token = `${'Ab_-'.repeat(10)}xyz`;

  it('o link usa só a origem da configuração e leva o token no fragmento', () => {
    expect(passwordResetLink('https://ccasaude.exemplo.test', token)).toBe(
      `https://ccasaude.exemplo.test/redefinir-senha#token=${token}`,
    );
    // Um caminho ou query na configuração não entra no link.
    expect(passwordResetLink('https://ccasaude.exemplo.test/qualquer?x=1', token)).toBe(
      `https://ccasaude.exemplo.test/redefinir-senha#token=${token}`,
    );
  });

  it('o pedido: assunto com a rede, link, validade e "se não foi você, ignore"', () => {
    const link = passwordResetLink('http://localhost:3100', token);
    const m = passwordResetMessage({
      to: 'pessoa@exemplo.test',
      personName: 'Maria da Silva Fictícia',
      networkName: 'Rede Fictícia',
      link,
    });
    expect(m.to).toBe('pessoa@exemplo.test');
    expect(m.subject).toBe('Redefinição de senha — Rede Fictícia');
    expect(m.text).toContain('Olá, Maria.');
    expect(m.text).toContain(link);
    expect(m.text).toContain('30 minutos');
    expect(m.text).toContain('Se não foi você que pediu, ignore este e-mail');
    expect(m.html).toContain(`href="${link}"`);
  });

  it('o HTML escapa o nome da rede e da pessoa; o assunto fica numa linha só', () => {
    const m = passwordResetMessage({
      to: 'pessoa@exemplo.test',
      personName: '<b>Ana</b>',
      networkName: 'Rede <script>alert(1)</script>\r\nBcc: x@exemplo.test',
      link: 'http://localhost:3100/redefinir-senha#token=a"b',
    });
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('&lt;script&gt;');
    expect(m.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(m.html).toContain('token=a&quot;b');
  });

  it('o aviso de senha alterada não tem link', () => {
    const m = passwordChangedMessage({ to: 'pessoa@exemplo.test', personName: 'Maria', networkName: 'Rede Fictícia' });
    expect(m.subject).toBe('Sua senha foi alterada — Rede Fictícia');
    expect(m.text).toContain('Se não foi você, procure agora o administrador da sua unidade.');
    expect(`${m.text}${m.html}`).not.toMatch(/https?:|href=|token/);
  });
});
