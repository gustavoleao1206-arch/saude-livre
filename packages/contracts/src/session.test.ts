import { describe, expect, it } from 'vitest';
import { NotificationItemSchema, SessionContextSchema } from './session.js';

const unitA = {
  id: '0195f3a0-0000-7000-8000-000000000001',
  name: 'Unidade Centro',
  city: 'Recife',
  uf: 'PE',
  legalEntityId: '0195f3a0-0000-7000-8000-0000000000a1',
  legalEntityName: 'Clínica Exemplo Ltda',
};

const validSession = {
  user: {
    id: '0195f3a0-0000-7000-8000-0000000000f1',
    name: 'Usuária Fictícia',
    email: 'usuaria@example.com',
    avatarUrl: null,
    roleLabel: 'Administrador',
  },
  tenant: { id: '0195f3a0-0000-7000-8000-0000000000e1', name: 'Rede Exemplo' },
  units: [unitA],
  activeUnitId: unitA.id,
  permissions: ['dashboard.view', 'stock.read'],
};

describe('SessionContextSchema', () => {
  it('aceita uma sessão válida', () => {
    expect(SessionContextSchema.safeParse(validSession).success).toBe(true);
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

  it('rejeita UF inválida', () => {
    const result = SessionContextSchema.safeParse({ ...validSession, units: [{ ...unitA, uf: 'pe' }] });
    expect(result.success).toBe(false);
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

  it('aceita href interno', () => {
    expect(NotificationItemSchema.safeParse(base).success).toBe(true);
  });

  it('rejeita href externo (evita open redirect)', () => {
    expect(NotificationItemSchema.safeParse({ ...base, href: 'https://malicioso.example' }).success).toBe(false);
    expect(NotificationItemSchema.safeParse({ ...base, href: '//malicioso.example' }).success).toBe(false);
  });
});
