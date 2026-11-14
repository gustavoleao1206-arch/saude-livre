import { isApprovalPermission, type RoleScope } from '@sl/contracts';
import type { AccessGrant, RequestAuth } from '../auth/request-auth.js';
import { effectivePermissions, networkPermissions } from './effective-permissions.js';

/**
 * Regras de contenção da gestão de usuários (M01 3.6.2–3.6.6), em funções puras: o serviço
 * carrega os vínculos e decide com elas; os testes unitários cobrem cada regra.
 */

const MANAGE_USERS = 'admin.users.manage';

/** Vínculo (papel × unidade) com as permissões do papel; `unitId` nulo = rede. */
export type GrantLike = Pick<AccessGrant, 'unitId' | 'permissions'>;

/** Alcance de quem gerencia usuários. */
export interface OperatorScope {
  readonly userId: string;
  readonly grants: readonly GrantLike[];
  /** Tem `admin.users.manage` em vínculo de rede (gerencia a rede inteira, 3.6.5). */
  readonly networkManager: boolean;
  /** Unidades em que tem `admin.users.manage` (`'all'` para quem gerencia a rede). */
  readonly managedUnitIds: 'all' | ReadonlySet<string>;
}

/** Motivo de recusa gravado na auditoria (`changes.rule`). */
export type ManageRefusal =
  'self' | 'network_target' | 'unit_out_of_scope' | 'permissions_exceed' | 'approval_network_only';
export type GrantRefusal = 'network_role' | 'unit_out_of_scope' | 'permissions_exceed' | 'approval_network_only';

/**
 * Decisão 17 da Etapa 4 (aprovador "sósia"): papel com permissão de APROVAÇÃO (controle duplo de
 * outra pessoa) só é concedido — e quem o tem só é gerenciado — por quem gerencia a rede. Senão o
 * Gerente criaria um segundo usuário com o próprio papel para aprovar os próprios pedidos.
 */
const hasApproval = (permissions: readonly string[]): boolean => permissions.some(isApprovalPermission);

const asGrants = (grants: readonly GrantLike[]): AccessGrant[] =>
  grants.map((g, i) => ({
    membershipId: String(i),
    roleId: String(i),
    roleName: '',
    roleScope: g.unitId === null ? 'network' : 'unit',
    unitId: g.unitId,
    permissions: g.permissions,
  }));

/** Permissões efetivas de um conjunto de vínculos numa unidade (nulo = só as de rede). */
export const permissionsAt = (grants: readonly GrantLike[], unitId: string | null): string[] =>
  unitId === null ? networkPermissions(asGrants(grants)) : effectivePermissions(asGrants(grants), unitId);

const isSubset = (items: readonly string[], of: readonly string[]): boolean => {
  const set = new Set(of);
  return items.every((item) => set.has(item));
};

/**
 * Alcance do operador. Unidades gerenciadas por vínculo de unidade só contam enquanto ativas e
 * acessíveis (`auth.units`); quem tem a permissão na rede gerencia todas, inclusive as inativas.
 */
export function operatorScope(auth: Pick<RequestAuth, 'user' | 'grants' | 'units'>): OperatorScope {
  const grants = auth.grants;
  if (networkPermissions(grants).includes(MANAGE_USERS)) {
    return { userId: auth.user.id, grants, networkManager: true, managedUnitIds: 'all' };
  }
  const accessible = new Set(auth.units.map((u) => u.id));
  const managed = new Set<string>();
  for (const grant of grants) {
    if (grant.unitId === null || !accessible.has(grant.unitId)) continue;
    if (effectivePermissions(grants, grant.unitId).includes(MANAGE_USERS)) managed.add(grant.unitId);
  }
  return { userId: auth.user.id, grants, networkManager: false, managedUnitIds: managed };
}

export const managesUnit = (scope: OperatorScope, unitId: string): boolean =>
  scope.managedUnitIds === 'all' || scope.managedUnitIds.has(unitId);

/** Ids das unidades gerenciadas (para filtrar consultas); `null` = todas. */
export const managedUnitList = (scope: OperatorScope): string[] | null =>
  scope.managedUnitIds === 'all' ? null : [...scope.managedUnitIds];

/**
 * Leitura (3.6.6): quem gerencia a rede vê todos; quem gerencia unidades vê só usuários com
 * vínculo em alguma unidade que gerencia. Os demais respondem `resource.not_found`.
 */
export function canSeeUser(scope: OperatorScope, target: readonly GrantLike[]): boolean {
  if (scope.networkManager) return true;
  return target.some((g) => g.unitId !== null && managesUnit(scope, g.unitId));
}

/**
 * Escrita sobre o alvo (3.6.3–3.6.5): nunca sobre a própria conta; alvo com vínculo de rede só
 * por quem gerencia a rede; todos os vínculos do alvo em unidades gerenciadas; alvo com permissão
 * de aprovação só por quem gerencia a rede (decisão 17); permissões efetivas do alvo contidas nas
 * do operador, unidade a unidade (e nas de rede).
 */
export function manageRefusal(
  scope: OperatorScope,
  targetId: string,
  target: readonly GrantLike[],
): ManageRefusal | null {
  if (targetId === scope.userId) return 'self';
  if (target.some((g) => g.unitId === null) && !scope.networkManager) return 'network_target';
  if (target.some((g) => g.unitId !== null && !managesUnit(scope, g.unitId))) return 'unit_out_of_scope';
  if (!scope.networkManager && target.some((g) => hasApproval(g.permissions))) return 'approval_network_only';
  const units = [null, ...new Set(target.map((g) => g.unitId).filter((id): id is string => id !== null))];
  for (const unitId of units) {
    if (!isSubset(permissionsAt(target, unitId), permissionsAt(scope.grants, unitId))) return 'permissions_exceed';
  }
  return null;
}

/**
 * Concessão de um papel (3.6.2): papel de rede só por quem gerencia a rede e com permissões
 * contidas nas de rede do operador; papel de unidade só numa unidade gerenciada, sem permissão de
 * aprovação (decisão 17), e com permissões contidas nas efetivas do operador naquela unidade.
 */
export function grantRefusal(
  scope: OperatorScope,
  role: { readonly scope: RoleScope; readonly permissions: readonly string[] },
  unitId: string | null,
): GrantRefusal | null {
  if (role.scope === 'network' || unitId === null) {
    if (!scope.networkManager) return 'network_role';
    return isSubset(role.permissions, permissionsAt(scope.grants, null)) ? null : 'permissions_exceed';
  }
  if (!managesUnit(scope, unitId)) return 'unit_out_of_scope';
  if (!scope.networkManager && hasApproval(role.permissions)) return 'approval_network_only';
  return isSubset(role.permissions, permissionsAt(scope.grants, unitId)) ? null : 'permissions_exceed';
}
