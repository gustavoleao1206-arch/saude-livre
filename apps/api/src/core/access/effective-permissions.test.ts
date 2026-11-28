import { describe, expect, it } from 'vitest';
import type { AccessGrant } from '../auth/request-auth.js';
import { effectivePermissions, networkPermissions, roleLabel, userRequiresMfa } from './effective-permissions.js';

const UNIT_A = '019a0000-0000-7000-8000-00000000000a';
const UNIT_B = '019a0000-0000-7000-8000-00000000000b';

const grant = (unitId: string | null, permissions: string[], roleName = 'Papel'): AccessGrant => ({
  membershipId: `m-${roleName}`,
  roleId: `r-${roleName}`,
  roleName,
  roleScope: unitId === null ? 'network' : 'unit',
  unitId,
  permissions,
});

describe('permissões efetivas (M01 3.6.1)', () => {
  it('vínculos da unidade (sem networkOnly) ∪ vínculos de rede', () => {
    const grants = [
      grant(UNIT_A, ['dashboard.view', 'admin.users.manage', 'admin.units.manage'], 'Gerente'),
      grant(UNIT_B, ['sales.read'], 'Caixa'),
      grant(null, ['reports.read'], 'Relatórios'),
    ];
    expect(effectivePermissions(grants, UNIT_A)).toEqual(['admin.users.manage', 'dashboard.view', 'reports.read']);
    expect(effectivePermissions(grants, UNIT_B)).toEqual(['reports.read', 'sales.read']);
    expect(effectivePermissions(grants, null)).toEqual(['reports.read']);
  });

  it('permissão só de rede vale a partir de vínculo de rede', () => {
    const grants = [grant(null, ['admin.units.manage', 'admin.audit.read'])];
    expect(effectivePermissions(grants, UNIT_A)).toEqual(['admin.audit.read', 'admin.units.manage']);
    expect(networkPermissions(grants)).toEqual(['admin.audit.read', 'admin.units.manage']);
    expect(networkPermissions([grant(UNIT_A, ['admin.users.manage'])])).toEqual([]);
  });

  it('ignora códigos fora do catálogo', () => {
    expect(effectivePermissions([grant(null, ['dashboard.view', 'codigo.inexistente'])], UNIT_A)).toEqual([
      'dashboard.view',
    ]);
  });

  it('MFA exigido quando algum papel tem permissão sensível', () => {
    expect(userRequiresMfa([grant(UNIT_A, ['dashboard.view', 'sales.read'])])).toBe(false);
    expect(userRequiresMfa([grant(UNIT_A, ['dashboard.view']), grant(UNIT_B, ['finance.read'])])).toBe(true);
  });

  it('com MFA_SENSITIVE_ROLES=off, só o "MFA para todos" da rede exige', () => {
    const original = process.env.MFA_SENSITIVE_ROLES;
    process.env.MFA_SENSITIVE_ROLES = 'off';
    try {
      const sensivel = [grant(UNIT_B, ['finance.read'])];
      expect(userRequiresMfa(sensivel)).toBe(false);
      expect(userRequiresMfa(sensivel, true)).toBe(true);
    } finally {
      if (original === undefined) delete process.env.MFA_SENSITIVE_ROLES;
      else process.env.MFA_SENSITIVE_ROLES = original;
    }
  });

  it('rótulo com os papéis de rede e da unidade', () => {
    const grants = [grant(UNIT_A, ['dashboard.view'], 'Recepção'), grant(null, ['reports.read'], 'Auditor')];
    expect(roleLabel(grants, UNIT_A)).toBe('Auditor, Recepção');
    expect(roleLabel(grants, UNIT_B)).toBe('Auditor');
  });
});
