import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';

/**
 * Permissões que, juntas e em vínculo de REDE, definem o administrador da rede na regra 2.4.3
 * (lock-out): quem as tem gerencia usuários e papéis — mas só inclui num papel, concede ou altera
 * o que ele mesmo tem na rede (3.6.2 e contenção dos papéis); por isso as mudanças de papel também
 * preservam as permissões dos administradores (`networkAdminPermissions`) e o `admin:recover`
 * devolve ao papel `network_admin` todo o padrão dele.
 */
export const NETWORK_ADMIN_PERMISSIONS = ['admin.users.manage', 'admin.roles.manage'] as const;

/**
 * Serializa, por tenant, as operações que podem reduzir o conjunto de administradores da rede
 * (desativar, trocar vínculos, redefinir MFA, alterar permissões de papel). Sem a trava, dois
 * administradores desativando um ao outro ao mesmo tempo passariam os dois pela checagem.
 * Vale até o fim da transação.
 */
export async function lockNetworkAdmins(tx: TenantTransactionClient, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sl:network-admins'), hashtext(${tenantId}))`;
}

/** Usuários ATIVOS com `admin.users.manage` e `admin.roles.manage` vindos de vínculo de rede. */
export async function activeNetworkAdmins(tx: TenantTransactionClient): Promise<string[]> {
  const rows = await tx.user.findMany({
    where: {
      status: 'active',
      AND: NETWORK_ADMIN_PERMISSIONS.map((permissionCode) => ({
        memberships: { some: { unitId: null, role: { permissions: { some: { permissionCode } } } } },
      })),
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/**
 * Permissões que os administradores indicados têm em vínculo de rede (união). Só elas podem ser
 * incluídas em papéis e concedidas pelo painel (3.6.2 e contenção dos papéis): uma permissão que
 * sai de todos os administradores ativos não volta sem SQL (revisão da M01-final, rodada 2).
 */
export async function networkAdminPermissions(
  tx: TenantTransactionClient,
  adminIds: readonly string[],
): Promise<Set<string>> {
  if (adminIds.length === 0) return new Set();
  const rows = await tx.rolePermission.findMany({
    where: { role: { memberships: { some: { unitId: null, userId: { in: [...adminIds] } } } } },
    select: { permissionCode: true },
    distinct: ['permissionCode'],
  });
  return new Set(rows.map((r) => r.permissionCode));
}
