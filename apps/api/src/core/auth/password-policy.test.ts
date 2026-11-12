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

  describe('separadores internos, dígitos e senhas-padrão (contexto do administrador)', () => {
    const ADMIN = {
      name: 'Luis Thiago Leão Amorim',
      email: 'luis.amorim@exemplo.test',
      tenantName: 'Rede Demo Vacinas Nordeste',
    };

    it.each([
      '123456789101',
      '1234567891011',
      '123456789987',
      '147258369147',
      '123456789010',
      '102030405060',
      '123412341234',
      '201920202021',
      'Mudar@123456',
      'Mudar123456!',
      'Trocar@123456',
      'Alterar@12345',
      'Bemvindo@2026',
      'Bemvindo@123',
      'Temporaria@123',
      'Provisoria@123',
      'Senha@Forte123',
      'Senha.Forte.2026',
      'S3nh@.F0rt3.2026',
      'Saude@Livre2026',
      'Saude.Livre.2026',
      'Jesus@Cristo123',
      'LuisThiago2026',
      'ThiagoAmorim1984',
      'Thiago@Amorim1',
      'Luis.Amorim.2026',
      'AmorimLeao2026',
      'RedeDemo2026!!',
    ])('recusa "%s"', (password) => {
      expect(isCommonPassword(password, ADMIN)).toBe(true);
    });

    it.each([
      'Ipê amarelo na varanda 42',
      'correct horse battery staple',
      'Jangada azul sobre o recife 7',
      'Coqueiral ao vento de março 2027',
      'Maré cheia em Pajuçara às 6h',
      'tX9#vQ2$mL8!',
      'a7!N9#a2$4%8',
      '804271936155',
    ])('aceita "%s"', (password) => {
      expect(isCommonPassword(password, ADMIN)).toBe(false);
    });
  });

  it('recusa o nome ou o e-mail do próprio usuário com enfeites', () => {
    const context = { name: 'Mariana Souza Lima', email: 'mariana.souza@exemplo.test' };
    expect(isCommonPassword('MarianaSouza2026!', context)).toBe(true);
    expect(isCommonPassword('souza@1234567', context)).toBe(true);
    expect(isCommonPassword('Ipê amarelo na varanda 42', context)).toBe(false);
  });
});
