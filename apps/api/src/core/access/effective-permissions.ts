import { isNetworkOnlyPermission, PERMISSION_CODES, type PermissionCode } from '@sl/contracts';
import type { AccessGrant, AccessibleUnit } from '../auth/request-auth.js';
import { requiresMfa } from './system-roles.js';

const CATALOG = new Set<string>(PERMISSION_CODES);

/**
 * Permissões efetivas numa unidade (M01 3.6.1):
 * (vínculos daquela unidade SEM as permissões `networkOnly`) ∪ (vínculos de rede).
 * Uma permissão só de rede num vínculo de unidade é ignorada (o banco já recusa a gravação;
 * esta regra é a segunda barreira). Só entram códigos do catálogo atual, em ordem.
 */
export function effectivePermissions(grants: readonly AccessGrant[], unitId: string | null): PermissionCode[] {
  const result = new Set<string>();
  for (const grant of grants) {
    if (grant.unitId === null) {
      for (const code of grant.permissions) result.add(code);
    } else if (unitId !== null && grant.unitId === unitId) {
      for (const code of grant.permissions) if (!isNetworkOnlyPermission(code)) result.add(code);
    }
  }
  return [...result].filter((code): code is PermissionCode => CATALOG.has(code)).sort();
}

/** Permissões vindas de vínculo de rede (as únicas que valem para `{ scope: 'network' }`). */
export function networkPermissions(grants: readonly AccessGrant[]): PermissionCode[] {
  return effectivePermissions(
    grants.filter((g) => g.unitId === null),
    null,
  );
}

/**
 * O usuário precisa de MFA: a rede exige de todos ("MFA para todos", M02 decisão 8) ou algum papel
 * dele (em qualquer unidade ou na rede) tem permissão sensível.
 */
export function userRequiresMfa(grants: readonly AccessGrant[], mfaRequiredForAll = false): boolean {
  return mfaRequiredForAll || grants.some((grant) => requiresMfa(grant.permissions));
}

/** Papéis que valem na unidade (de rede + da unidade), para o rótulo do shell. */
export function roleLabel(grants: readonly AccessGrant[], unitId: string | null): string {
  const names = [
    ...new Set(grants.filter((g) => g.unitId === null || g.unitId === unitId).map((g) => g.roleName)),
  ].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  return names.join(', ');
}

/** A unidade é acessível (ativa e com vínculo na unidade ou de rede). */
export function canAccessUnit(units: readonly AccessibleUnit[], unitId: string): boolean {
  return units.some((u) => u.id === unitId);
}
