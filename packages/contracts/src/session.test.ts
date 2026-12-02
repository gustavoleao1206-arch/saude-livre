import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NotificationItemSchema, SessionContextSchema, SessionUnitSchema } from './session.js';

const unitA = {
  id: '0195f3a0-0000-7000-8000-000000000001',
  name: 'Unidade Centro',
  code: 'REC-01',
  city: 'Recife',
  uf: 'PE',
  timezone: 'America/Recife',
  legalEntityId: '0195f3a0-0000-7000-8000-0000000000a1',
  legalEntityName: 'Clínica Exemplo Ltda',
  legalEntityCnpj: '11222333000181',
};

const validSession = {
  user: {
    id: '0195f3a0-0000-7000-8000-0000000000f1',
    name: 'Usuária Fictícia',
    email: 'usuaria@example.com',
    avatarUrl: null,
    roleLabel: 'Administrador',
    mfaEnrolled: true,
    mfaRequired: true,
    mustChangePassword: false,
  },
  tenant: { id: '0195f3a0-0000-7000-8000-0000000000e1', name: 'Rede Exemplo' },
  units: [unitA],
  activeUnitId: unitA.id,
  permissions: ['dashboard.view', 'stock.read'],
  networkPermissions: [],
  session: { expiresAt: '2026-11-06T23:00:00Z', idleExpiresAt: '2026-11-06T12:30:00Z' },
};

describe('SessionContextSchema', () => {
  it('aceita uma sessão válida', () => {
    expect(SessionContextSchema.safeParse(validSession).success).toBe(true);
  });

  it('exige os campos novos da 0.2.0 (MFA, fuso/código da unidade e prazos da sessão)', () => {
    const { session: _session, ...withoutSession } = validSession;
    expect(SessionContextSchema.safeParse(withoutSession).success).toBe(false);
    expect(SessionContextSchema.safeParse({ ...validSession, units: [{ ...unitA, timezone: 'UTC' }] }).success).toBe(
      false,
    );
    const { mfaRequired: _mfa, ...userWithoutMfa } = validSession.user;
    expect(SessionContextSchema.safeParse({ ...validSession, user: userWithoutMfa }).success).toBe(false);
  });

  it('rejeita unidade ativa que não pertence ao usuário', () => {
    const result = SessionContextSchema.safeParse({
      ...validSession,
      activeUnitId: '0195f3a0-0000-7000-8000-000000000999',
    });
    expect(result.success).toBe(false);
  });

  it('rejeita código de permissão desconhecido', () => {
    const result = SessionContextSchema.safeParse({ ...validSession, permissions: ['root.all'] });
    expect(result.success).toBe(false);
  });

  it('(0.35.0) aceita as permissões de cada unidade, só do catálogo, e continua válido sem elas', () => {
    const withPermissions = { ...validSession, units: [{ ...unitA, permissions: ['appointments.read'] }] };
    expect(SessionContextSchema.safeParse(withPermissions).success).toBe(true);
    const unknown = { ...validSession, units: [{ ...unitA, permissions: ['root.all'] }] };
    expect(SessionContextSchema.safeParse(unknown).success).toBe(false);
    expect(SessionContextSchema.safeParse(validSession).success).toBe(true);
  });

  it('rejeita UF inválida', () => {
    const result = SessionContextSchema.safeParse({ ...validSession, units: [{ ...unitA, uf: 'pe' }] });
    expect(result.success).toBe(false);
  });

  it('tem id no OpenAPI (componentes nomeados)', () => {
    expect(z.globalRegistry.get(SessionContextSchema)?.id).toBe('SessionContext');
    expect(z.globalRegistry.get(SessionUnitSchema)?.id).toBe('SessionUnit');
    expect(z.globalRegistry.get(NotificationItemSchema)?.id).toBe('NotificationItem');
  });
});

describe('NotificationItemSchema', () => {
  const base = {
    id: '0195f3a0-0000-7000-8000-000000000010',
    kind: 'lot_expiring',
    title: 'Lote vencendo',
    description: 'Lote ABC123 vence em 10 dias',
    createdAt: '2026-11-06T12:00:00Z',
    readAt: null,
    href: '/estoque/lotes/abc',
  };
  const withHref = (href: string | null) => NotificationItemSchema.safeParse({ ...base, href }).success;

  it('aceita href interno (com query e âncora) e null', () => {
    expect(withHref('/estoque/lotes/abc')).toBe(true);
    expect(withHref('/estoque/lotes/123?x=1#y')).toBe(true);
    expect(withHref('/')).toBe(true);
    expect(withHref(null)).toBe(true);
  });

  it('rejeita href externo (evita open redirect)', () => {
    const external = [
      'https://malicioso.example',
      '//malicioso.example',
      '/\\evil.com',
      '/\\/evil.com',
      '/a\\b',
      '/\t/evil.com',
      '/\n/evil.com',
      '/ /evil.com',
      'javascript:alert(1)',
      'estoque',
      '',
    ];
    for (const href of external) {
      expect(withHref(href), JSON.stringify(href)).toBe(false);
      // Sanidade: o que o navegador faria com os casos de barra invertida.
      if (href.startsWith('/\\'))
        expect(new URL(href, 'https://app.exemplo.test').origin).not.toBe('https://app.exemplo.test');
    }
  });
});
