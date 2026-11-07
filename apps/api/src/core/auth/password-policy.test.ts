import { describe, expect, it } from 'vitest';
import { commonPasswordCount, isCommonPassword } from './password-policy.js';

describe('política de senha (lista de senhas comuns)', () => {
  it('carrega a lista versionada', () => {
    expect(commonPasswordCount()).toBeGreaterThan(5_000);
  });

  it.each([
    'senha123456789',
    'Senha@2026!',
    'SENHASENHA123',
    'S3nh@2026',
    'p@ssw0rd2026!',
    'password1234',
    '123456senha!',
    'Flamengo1981!',
    'corinthians2026',
    'Brasil@2025',
    'saudelivre2026',
    'Vacinação2026!',
    'jesus te ama 123',
    'qwertyuiop123',
    '1q2w3e4r5t6y',
    '123456789012',
    'abcdefghijkl',
    'aaaaaaaaaaaa',
    'abababababab',
    'zyxwvutsrqpo',
  ])('recusa "%s"', (password) => {
    expect(isCommonPassword(password)).toBe(true);
  });

  it.each([
    'Ipê amarelo na varanda 42',
    'correct horse battery staple',
    'Jangada azul sobre o recife 7',
    'tX9#vQ2$mL8!',
  ])('aceita "%s"', (password) => {
    expect(isCommonPassword(password)).toBe(false);
  });

  it('recusa o nome ou o e-mail do próprio usuário com enfeites', () => {
    const context = { name: 'Mariana Souza Lima', email: 'mariana.souza@exemplo.test' };
    expect(isCommonPassword('MarianaSouza2026!', context)).toBe(true);
    expect(isCommonPassword('souza@1234567', context)).toBe(true);
    expect(isCommonPassword('Ipê amarelo na varanda 42', context)).toBe(false);
  });
});
