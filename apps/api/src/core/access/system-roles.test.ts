import { isNetworkOnlyPermission, PERMISSION_CATALOG } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { requiresMfa, SYSTEM_ROLES, systemRolePermissions } from './system-roles.js';

const byKey = Object.fromEntries(SYSTEM_ROLES.map((r) => [r.key, systemRolePermissions(r)]));
const sorted = (codes: string[]) => [...codes].sort();

const READS_BY_UNIT = [
  'applications.read',
  'appointments.read',
  'crm.read',
  'finance.read',
  'fiscal.read',
  'packages.read',
  'patients.read',
  'purchases.read',
  'reports.read',
  'sales.read',
  'stock.read',
  'suppliers.read',
];

describe('papéis do sistema (M01, seção 2.3)', () => {
  it('são 7, com chaves e nomes únicos', () => {
    expect(SYSTEM_ROLES).toHaveLength(7);
    expect(new Set(SYSTEM_ROLES.map((r) => r.key)).size).toBe(7);
    expect(new Set(SYSTEM_ROLES.map((r) => r.name.toLowerCase())).size).toBe(7);
  });

  it('permissões padrão com o catálogo atual', () => {
    expect(byKey.network_admin).toEqual(sorted(PERMISSION_CATALOG.map((p) => p.code)));
    expect(byKey.unit_manager).toEqual(sorted(['dashboard.view', 'admin.users.manage', ...READS_BY_UNIT]));
    expect(byKey.finance).toEqual(['dashboard.view', 'finance.read', 'reports.read']);
    expect(byKey.reception).toEqual(['appointments.read', 'dashboard.view', 'patients.read', 'sales.read']);
    expect(byKey.cashier).toEqual(['dashboard.view', 'sales.read']);
    expect(byKey.vaccinator).toEqual(['applications.read', 'appointments.read', 'dashboard.view', 'stock.read']);
    expect(byKey.auditor).toEqual(sorted(['dashboard.view', 'admin.audit.read', ...READS_BY_UNIT]));
  });

  it('escopos: administrador, financeiro e auditor de rede; os demais de unidade', () => {
    const scopes = Object.fromEntries(SYSTEM_ROLES.map((r) => [r.key, r.scope]));
    expect(scopes).toEqual({
      network_admin: 'network',
      unit_manager: 'unit',
      finance: 'network',
      reception: 'unit',
      cashier: 'unit',
      vaccinator: 'unit',
      auditor: 'network',
    });
  });

  it('papel de unidade nunca recebe permissão só de rede, mesmo que a regra a selecione', () => {
    for (const role of SYSTEM_ROLES.filter((r) => r.scope === 'unit')) {
      const codes = systemRolePermissions({ ...role, select: () => true });
      expect(
        codes.some((c) => isNetworkOnlyPermission(c)),
        role.key,
      ).toBe(false);
    }
  });

  it('MFA obrigatório para administrador, gerente, financeiro e auditor; opcional para os demais', () => {
    const mfa = SYSTEM_ROLES.filter((r) => requiresMfa(systemRolePermissions(r))).map((r) => r.key);
    expect(mfa.sort()).toEqual(['auditor', 'finance', 'network_admin', 'unit_manager']);
  });

  it('permissão sensível nova em módulo de recepção/caixa/aplicador não entra nesses papéis', () => {
    const catalog = [
      ...PERMISSION_CATALOG,
      { code: 'sales.refund', module: 'sales', sensitive: true, networkOnly: false },
      { code: 'patients.write', module: 'patients', sensitive: false, networkOnly: false },
    ];
    const reception = SYSTEM_ROLES.find((r) => r.key === 'reception')!;
    const cashier = SYSTEM_ROLES.find((r) => r.key === 'cashier')!;
    expect(systemRolePermissions(reception, catalog)).toContain('patients.write');
    expect(systemRolePermissions(reception, catalog)).not.toContain('sales.refund');
    expect(systemRolePermissions(cashier, catalog)).not.toContain('sales.refund');
  });
});
