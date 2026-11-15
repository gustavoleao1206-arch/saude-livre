import { describe, expect, it } from 'vitest';
import type { AccessGrant, AccessibleUnit } from '../auth/request-auth.js';
import { canSeeUser, type GrantLike, grantRefusal, manageRefusal, operatorScope } from './admin-scope.js';
import { SYSTEM_ROLES, systemRolePermissions } from './system-roles.js';

const A = '019a0000-0000-7000-8000-00000000000a';
const B = '019a0000-0000-7000-8000-00000000000b';
const C = '019a0000-0000-7000-8000-00000000000c';
const OPERATOR = '019a0000-0000-7000-8000-0000000000f1';
const TARGET = '019a0000-0000-7000-8000-0000000000f2';

const perms = (key: string) => systemRolePermissions(SYSTEM_ROLES.find((r) => r.key === key)!);
const grant = (unitId: string | null, permissions: readonly string[]): AccessGrant => ({
  membershipId: `m-${unitId}`,
  roleId: `r-${unitId}`,
  roleName: 'Papel',
  roleScope: unitId === null ? 'network' : 'unit',
  unitId,
  permissions,
});
const unit = (id: string): AccessibleUnit => ({
  id,
  name: id,
  code: 'X-01',
  city: 'Maceió',
  uf: 'AL',
  timezone: 'America/Maceio',
  legalEntityId: id,
  legalEntityName: 'CNPJ',
  legalEntityCnpj: '11222333000181',
});
const auth = (grants: AccessGrant[], units: string[]) => ({
  user: {
    id: OPERATOR,
    name: 'Operador',
    email: 'op@exemplo.test',
    mustChangePassword: false,
    temporaryPasswordExpiresAt: null,
  },
  grants,
  units: units.map(unit),
});

const admin = operatorScope(auth([grant(null, perms('network_admin'))], [A, B, C]));
const managerAB = operatorScope(auth([grant(A, perms('unit_manager')), grant(B, perms('unit_manager'))], [A, B, C]));
const reception = (unitId: string): GrantLike => ({ unitId, permissions: perms('reception') });

describe('alcance de quem gerencia usuários (M01 3.6)', () => {
  it('gerencia a rede inteira só com admin.users.manage em vínculo de rede', () => {
    expect(admin).toMatchObject({ networkManager: true, managedUnitIds: 'all' });
    expect(managerAB.networkManager).toBe(false);
    expect([...(managerAB.managedUnitIds as Set<string>)].sort()).toEqual([A, B]);
  });

  it('unidade inativa (fora de auth.units) deixa de ser gerenciada pelo vínculo de unidade', () => {
    const scope = operatorScope(auth([grant(A, perms('unit_manager')), grant(B, perms('unit_manager'))], [A]));
    expect([...(scope.managedUnitIds as Set<string>)]).toEqual([A]);
  });

  it('leitura (3.6.6): gerente vê só quem tem vínculo nas unidades que gerencia', () => {
    expect(canSeeUser(managerAB, [reception(A)])).toBe(true);
    expect(canSeeUser(managerAB, [reception(C), reception(B)])).toBe(true);
    expect(canSeeUser(managerAB, [reception(C)])).toBe(false);
    expect(canSeeUser(managerAB, [{ unitId: null, permissions: perms('auditor') }])).toBe(false);
    expect(canSeeUser(admin, [reception(C)])).toBe(true);
    expect(canSeeUser(admin, [])).toBe(true);
  });

  it('escrita (3.6.3–3.6.5): própria conta, alvo de rede, unidade fora do alcance e permissões a mais', () => {
    expect(manageRefusal(managerAB, OPERATOR, [reception(A)])).toBe('self');
    expect(manageRefusal(admin, OPERATOR, [])).toBe('self');
    expect(manageRefusal(managerAB, TARGET, [reception(A), { unitId: null, permissions: ['dashboard.view'] }])).toBe(
      'network_target',
    );
    expect(manageRefusal(managerAB, TARGET, [reception(A), reception(C)])).toBe('unit_out_of_scope');
    // Outro gerente na mesma unidade: mesmas permissões, mas com poder de aprovação → só a rede (decisão 17).
    expect(manageRefusal(managerAB, TARGET, [{ unitId: A, permissions: perms('unit_manager') }])).toBe(
      'approval_network_only',
    );
    expect(manageRefusal(managerAB, TARGET, [{ unitId: A, permissions: perms('cashier') }])).toBeNull();
    // Código fora do catálogo (permissão retirada) não conta dos dois lados.
    expect(
      manageRefusal(managerAB, TARGET, [{ unitId: A, permissions: ['dashboard.view', 'sales.read', 'codigo.futuro'] }]),
    ).toBeNull();
    const weakManager = operatorScope(auth([grant(A, ['admin.users.manage', 'dashboard.view'])], [A]));
    expect(manageRefusal(weakManager, TARGET, [reception(A)])).toBe('permissions_exceed');
    expect(
      manageRefusal(admin, TARGET, [reception(A), reception(C), { unitId: null, permissions: perms('auditor') }]),
    ).toBeNull();
  });

  it('contenção usa as permissões de rede do operador em todas as unidades', () => {
    const networkReader = operatorScope(
      auth([grant(A, ['admin.users.manage']), grant(null, ['dashboard.view', 'sales.read'])], [A]),
    );
    expect(
      manageRefusal(networkReader, TARGET, [{ unitId: A, permissions: ['dashboard.view', 'sales.read'] }]),
    ).toBeNull();
    expect(manageRefusal(networkReader, TARGET, [{ unitId: A, permissions: ['patients.read'] }])).toBe(
      'permissions_exceed',
    );
  });

  it('permissão só de rede num vínculo de unidade do operador não conta para a contenção', () => {
    const tricky = operatorScope(auth([grant(A, ['admin.users.manage', 'admin.audit.read'])], [A]));
    expect(manageRefusal(tricky, TARGET, [{ unitId: A, permissions: ['admin.audit.read'] }])).toBeNull();
    // O alvo também não "tem" a permissão só de rede no vínculo de unidade (é ignorada dos dois lados),
    // mas um papel de REDE com ela não pode ser concedido por quem não gerencia a rede.
    expect(grantRefusal(tricky, { scope: 'network', permissions: ['admin.audit.read'] }, null)).toBe('network_role');
  });

  it('concessão (3.6.2): papel de rede, unidade fora do alcance e permissões a mais', () => {
    expect(grantRefusal(managerAB, { scope: 'network', permissions: ['dashboard.view'] }, null)).toBe('network_role');
    expect(grantRefusal(managerAB, { scope: 'unit', permissions: perms('reception') }, C)).toBe('unit_out_of_scope');
    expect(grantRefusal(managerAB, { scope: 'unit', permissions: perms('reception') }, A)).toBeNull();
    expect(grantRefusal(managerAB, { scope: 'unit', permissions: perms('unit_manager') }, B)).toBe(
      'approval_network_only',
    );
    expect(grantRefusal(managerAB, { scope: 'unit', permissions: perms('cashier') }, B)).toBeNull();
    const weakManager = operatorScope(auth([grant(A, ['admin.users.manage', 'dashboard.view'])], [A]));
    expect(grantRefusal(weakManager, { scope: 'unit', permissions: perms('cashier') }, A)).toBe('permissions_exceed');
    expect(grantRefusal(admin, { scope: 'network', permissions: perms('network_admin') }, null)).toBeNull();
    const networkWithout = operatorScope(auth([grant(null, ['admin.users.manage', 'dashboard.view'])], [A]));
    expect(grantRefusal(networkWithout, { scope: 'network', permissions: perms('auditor') }, null)).toBe(
      'permissions_exceed',
    );
    expect(grantRefusal(networkWithout, { scope: 'unit', permissions: ['dashboard.view'] }, C)).toBeNull();
  });

  it('decisão 17 (Etapa 4): papel com permissão de aprovação só pela rede — o Gerente não cria um "sósia"', () => {
    for (const code of ['stock.adjust', 'stock.quality.release', 'purchases.approve', 'sales.approve']) {
      expect(grantRefusal(managerAB, { scope: 'unit', permissions: ['dashboard.view', code] }, A), code).toBe(
        'approval_network_only',
      );
      expect(manageRefusal(managerAB, TARGET, [{ unitId: A, permissions: ['dashboard.view', code] }]), code).toBe(
        'approval_network_only',
      );
    }
    // Recepção, Caixa e Aplicador continuam com o Gerente.
    for (const key of ['reception', 'cashier', 'vaccinator']) {
      expect(grantRefusal(managerAB, { scope: 'unit', permissions: perms(key) }, A), key).toBeNull();
    }
    // Quem gerencia a rede concede e gerencia o Gerente.
    expect(grantRefusal(admin, { scope: 'unit', permissions: perms('unit_manager') }, A)).toBeNull();
    expect(manageRefusal(admin, TARGET, [{ unitId: A, permissions: perms('unit_manager') }])).toBeNull();
  });
});
