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
 * 0. ids na forma canônica (minúsculas) e sem repetição → `validation_failed` em `memberships`
 *    (o contrato recusa o repetido, mas `ABC…` e `abc…` só se igualam depois de normalizados);
 * 1. papel e unidade existem no tenant e o escopo é coerente (papel de rede sem unidade, papel
 *    de unidade com unidade) → `validation_failed` em `memberships.N.roleId|unitId`;
 * 2. a unidade de um vínculo NOVO está ativa → `access.unit_not_allowed` em
 *    `memberships.N.unitId`. Vínculo que já existe (`options.existing`, chaves de
 *    `membershipKey`) pode ser mantido em unidade desativada: a desativação preserva os vínculos
 *    e o `GET → editar → PUT` da tela os devolve (manter não concede acesso novo; quem gerencia
 *    só unidades nem chega aqui com alvo em unidade inativa, regra 3.6.4);
 * 3. o operador pode conceder o papel naquela unidade (3.6.2) → `access.cannot_grant_permission`
 *    em `memberships.N.roleId`.
 * Os papéis ficam sob lock compartilhado até o fim da transação (não são excluídos no meio).
 */
export async function resolveMemberships(
  tx: TenantTransactionClient,
  scope: OperatorScope,
  requested: readonly MembershipInput[],
  options: { existing?: ReadonlySet<string> } = {},
): Promise<ResolvedMembership[]> {
  const inputs = requested.map((m) => ({ roleId: m.roleId.toLowerCase(), unitId: m.unitId?.toLowerCase() ?? null }));
  if (new Set(inputs.map(membershipKey)).size !== inputs.length) {
    throw new ProblemException('validation_failed', { errors: [{ path: 'memberships', message: 'Vínculo repetido' }] });
  }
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
    const kept = options.existing?.has(membershipKey({ roleId: role.id, unitId: unit?.id ?? null })) ?? false;
    if (unit && unit.status !== 'active' && !kept) {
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
                    : refusal === 'approval_network_only'
                      ? 'Só o Administrador da rede concede papéis com poder de aprovação'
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
      unitId: unit?.id ?? null,
      unitName: unit?.name ?? null,
      permissions,
    };
  });
}
