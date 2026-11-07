import type { MembershipInput, RoleScope } from '@sl/contracts';
import { AccessDeniedProblem } from '../../core/access/access-denial.js';
import { grantRefusal, type OperatorScope } from '../../core/access/admin-scope.js';
import { ProblemException, type ProblemFieldError } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/** Vínculo pedido, já conferido contra o banco e contra a regra de concessão (3.6.2). */
export interface ResolvedMembership {
  readonly roleId: string;
  readonly roleName: string;
  readonly roleScope: RoleScope;
  readonly unitId: string | null;
  readonly unitName: string | null;
  readonly permissions: readonly string[];
}

export const membershipKey = (m: { roleId: string; unitId: string | null }): string => `${m.roleId}:${m.unitId ?? '*'}`;

/**
 * Confere os vínculos pedidos (`POST /users`, `PUT /users/:id/memberships`):
 * 1. papel e unidade existem no tenant e o escopo é coerente (papel de rede sem unidade, papel
 *    de unidade com unidade) → `validation_failed` em `memberships.N.roleId|unitId`;
 * 2. a unidade está ativa → `access.unit_not_allowed` em `memberships.N.unitId`;
 * 3. o operador pode conceder o papel naquela unidade (3.6.2) → `access.cannot_grant_permission`
 *    em `memberships.N.roleId`.
 * Os papéis ficam sob lock compartilhado até o fim da transação (não são excluídos no meio).
 */
export async function resolveMemberships(
  tx: TenantTransactionClient,
  scope: OperatorScope,
  inputs: readonly MembershipInput[],
): Promise<ResolvedMembership[]> {
  const roleIds = [...new Set(inputs.map((m) => m.roleId))];
  const unitIds = [...new Set(inputs.map((m) => m.unitId).filter((id): id is string => id !== null))];
  await tx.$queryRaw`SELECT id FROM roles WHERE id = ANY(${roleIds}::uuid[]) FOR SHARE`;
  const roles = new Map(
    (
      await tx.role.findMany({
        where: { id: { in: roleIds } },
        select: { id: true, name: true, scope: true, permissions: { select: { permissionCode: true } } },
      })
    ).map((r) => [r.id, r]),
  );
  const units = new Map(
    (await tx.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true, name: true, status: true } })).map(
      (u) => [u.id, u],
    ),
  );

  const issues: ProblemFieldError[] = [];
  inputs.forEach((input, index) => {
    const role = roles.get(input.roleId);
    if (!role) {
      issues.push({ path: `memberships.${index}.roleId`, message: 'Papel não encontrado' });
      return;
    }
    if (role.scope === 'network' && input.unitId !== null) {
      issues.push({
        path: `memberships.${index}.unitId`,
        message: 'Papel de rede vale para todas as unidades: não informe a unidade',
      });
    } else if (role.scope === 'unit' && input.unitId === null) {
      issues.push({ path: `memberships.${index}.unitId`, message: 'Selecione a unidade' });
    } else if (input.unitId !== null && !units.has(input.unitId)) {
      issues.push({ path: `memberships.${index}.unitId`, message: 'Unidade não encontrada' });
    }
  });
  if (issues.length > 0) throw new ProblemException('validation_failed', { errors: issues });

  return inputs.map((input, index) => {
    const role = roles.get(input.roleId)!;
    const unit = input.unitId === null ? null : units.get(input.unitId)!;
    const permissions = role.permissions.map((p) => p.permissionCode);
    if (unit && unit.status !== 'active') {
      throw new AccessDeniedProblem(
        'access.unit_not_allowed',
        { details: { rule: 'unit_inactive', roleId: role.id, unitId: unit.id } },
        { errors: [{ path: `memberships.${index}.unitId`, message: 'A unidade está desativada' }] },
      );
    }
    const refusal = grantRefusal(scope, { scope: role.scope as RoleScope, permissions }, input.unitId);
    if (refusal) {
      throw new AccessDeniedProblem(
        'access.cannot_grant_permission',
        { details: { rule: refusal, roleId: role.id, unitId: input.unitId } },
        {
          errors: [
            {
              path: `memberships.${index}.roleId`,
              message:
                refusal === 'network_role'
                  ? 'Só quem gerencia usuários da rede inteira concede papéis de rede'
                  : refusal === 'unit_out_of_scope'
                    ? 'Você não gerencia usuários nesta unidade'
                    : 'Este papel tem permissões que você não tem nesta unidade',
            },
          ],
        },
      );
    }
    return {
      roleId: role.id,
      roleName: role.name,
      roleScope: role.scope as RoleScope,
      unitId: input.unitId,
      unitName: unit?.name ?? null,
      permissions,
    };
  });
}
