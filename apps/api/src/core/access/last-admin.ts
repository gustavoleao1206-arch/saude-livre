import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';

/**
 * Permissões que, juntas e em vínculo de REDE, definem o administrador da rede na regra 2.4.3
 * (lock-out): quem as tem reorganiza todo o resto pelo painel. Mesmo critério do comando local
 * de recuperação (`admin:recover`).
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
