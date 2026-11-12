import { AUDIT_ACTIONS, type AuditAction } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { cleanUserAgent, ipHint, normalizeIp } from '../http/client-info.js';
import { AUDIT_CHANGE_FIELDS, maskChanges, maskEmail, maskWithFields } from './masking.js';

describe('mascaramento da auditoria', () => {
  it('oculta senha, token, segredo, códigos e hashes em qualquer nível, mesmo em campo permitido', () => {
    const allowed = [
      'password',
      'newPassword',
      'temporaryPassword',
      'sessionToken',
      'secret',
      'code',
      'recoveryCodes',
      'passwordHash',
      'nested.totpSecret',
      'nested.name',
      'unitCode',
      'email',
      'count',
    ];
    const masked = maskWithFields(allowed, {
      password: 'x',
      newPassword: 'y',
      temporaryPassword: 'z',
      sessionToken: 't',
      secret: 's',
      code: '123456',
      recoveryCodes: ['A'],
      passwordHash: '$argon2id$',
      nested: { totpSecret: 'k', name: 'Ana' },
      unitCode: 'MCZ-01',
      email: 'ana.souza@exemplo.test',
      count: 3,
    });
    expect(masked).toEqual({
      password: '[oculto]',
      newPassword: '[oculto]',
      temporaryPassword: '[oculto]',
      sessionToken: '[oculto]',
      secret: '[oculto]',
      code: '[oculto]',
      recoveryCodes: '[oculto]',
      passwordHash: '[oculto]',
      nested: { totpSecret: '[oculto]', name: 'Ana' },
      unitCode: 'MCZ-01',
      email: 'a***@exemplo.test',
      count: 3,
    });
    expect(maskEmail('x@y.test')).toBe('x***@y.test');
    expect(maskChanges('auth.login_failed', null)).toBeNull();
  });

  it('lista de campos permitidos por ação: o que não está na lista vira [oculto]', () => {
    const masked = maskChanges('auth.login_failed', {
      reason: 'invalid_credentials',
      failedAttempts: 3,
      telefone: '82 99999-0000',
      phone: '+55 82 99999-0000',
      documento: '123.456.789-09',
      cns: '700000000000000',
      rg: '1234567',
      birthDate: '1990-01-01',
      endereco: 'Rua das Flores, 10',
      pin: '1234',
      apiKey: 'chave',
      privateKey: 'chave-privada',
      authorization: 'Bearer abc',
      verificationCode: '123456',
      note: 'senha provisória: Abc123!xyz',
      nested: { reason: 'x' },
    });
    expect(masked).toEqual({
      reason: 'invalid_credentials',
      failedAttempts: 3,
      telefone: '[oculto]',
      phone: '[oculto]',
      documento: '[oculto]',
      cns: '[oculto]',
      rg: '[oculto]',
      birthDate: '[oculto]',
      endereco: '[oculto]',
      pin: '[oculto]',
      apiKey: '[oculto]',
      privateKey: '[oculto]',
      authorization: '[oculto]',
      verificationCode: '[oculto]',
      note: '[oculto]',
      nested: '[oculto]',
    });
  });

  it('ação sem lista declarada: tudo oculto (a ação nova precisa declarar os campos)', () => {
    const future = 'module.future_action' as AuditAction;
    expect(AUDIT_CHANGE_FIELDS[future]).toBeUndefined();
    expect(maskChanges(future, { name: 'Ana', email: 'ana@exemplo.test' })).toEqual({
      name: '[oculto]',
      email: '[oculto]',
    });
  });

  it('toda ação do catálogo declara a sua lista de campos', () => {
    expect(AUDIT_ACTIONS.filter((action) => AUDIT_CHANGE_FIELDS[action] === undefined)).toEqual([]);
  });

  it('administração: antes/depois mascarado; senha provisória e e-mail completo nunca entram', () => {
    // Valor fictício de baixa entropia (o gitleaks trata texto aleatório como segredo).
    const fakeTemporary = 'x'.repeat(23);
    expect(
      maskChanges('user.email_changed', {
        before: { email: 'ana.souza@exemplo.test' },
        after: { email: 'ana.s@outro.test' },
        sessionsRevoked: 2,
        temporaryPassword: fakeTemporary,
      }),
    ).toEqual({
      before: { email: 'a***@exemplo.test' },
      after: { email: 'a***@outro.test' },
      sessionsRevoked: 2,
      temporaryPassword: '[oculto]',
    });
    expect(
      maskChanges('user.password_reset_by_admin', {
        expiresAt: '2026-11-09T12:00:00.000Z',
        temporaryPassword: fakeTemporary,
        credentials: { temporaryPassword: 'x' },
      }),
    ).toEqual({ expiresAt: '2026-11-09T12:00:00.000Z', temporaryPassword: '[oculto]', credentials: '[oculto]' });
    expect(
      maskChanges('unit.updated', { before: { unitCode: 'MCZ-01', code: 'x' }, after: { unitCode: 'MCZ-02' } }),
    ).toEqual({
      before: { unitCode: 'MCZ-01', code: '[oculto]' },
      after: { unitCode: 'MCZ-02' },
    });
  });

  it('caminhos aninhados (antes/depois) e listas', () => {
    const masked = maskWithFields(['before.name', 'after.name', 'roles.roleId'], {
      before: { name: 'Ana', telefone: '1' },
      after: { name: 'Ana Souza', cpf: '12345678909' },
      roles: [{ roleId: 'r1', secret: 'x', extra: 1 }],
    });
    expect(masked).toEqual({
      before: { name: 'Ana', telefone: '[oculto]' },
      after: { name: 'Ana Souza', cpf: '[oculto]' },
      roles: [{ roleId: 'r1', secret: '[oculto]', extra: '[oculto]' }],
    });
  });

  it('chaves sensíveis novas são ocultadas mesmo se alguém as permitir', () => {
    const keys = ['telefone', 'phone', 'documento', 'cns', 'rg', 'pin', 'apiKey', 'privateKey', 'authorization'];
    const masked = maskWithFields(keys, Object.fromEntries(keys.map((k) => [k, 'valor'])));
    expect(Object.values(masked ?? {})).toEqual(keys.map(() => '[oculto]'));
  });

  it('e-mail dentro de texto livre também é mascarado', () => {
    expect(maskWithFields(['reason'], { reason: 'Fulano <fulano@exemplo.test> e ciclano@exemplo.test' })).toEqual({
      reason: 'Fulano <f***@exemplo.test> e c***@exemplo.test',
    });
  });

  it('IP parcial (IPv4 e IPv6) e normalização', () => {
    expect(ipHint('177.12.34.56')).toBe('177.12.x.x');
    expect(ipHint('::ffff:10.1.2.3')).toBe('10.1.x.x');
    expect(ipHint('2804:14c:65:8000::1')).toBe('2804:14c:x:x');
    expect(ipHint('não é ip')).toBeNull();
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
  });

  it('User-Agent sem controles e com no máximo 512 caracteres', () => {
    expect(cleanUserAgent('Mozilla\u0000/5.0\n')).toBe('Mozilla/5.0');
    expect(cleanUserAgent('a'.repeat(600))).toHaveLength(512);
    expect(cleanUserAgent(undefined)).toBeNull();
  });
});
