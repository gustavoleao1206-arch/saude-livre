import { NETWORK_ADMIN_PERMISSIONS } from '../../core/access/last-admin.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/**
 * Implantação (ADR-0045, adendo de 15/12/2026; decisão do proprietário: "ESTAMOS EM IMPLANTACAO NAO PRECISA DE
 * APROVACAO NESTE MOMENTO"). Quem pediu decide o próprio pedido só nestes dois tipos, que formam o saldo inicial:
 * - o saldo inicial (`opening`);
 * - o pedido de completar o cadastro pendente dele (`pending_completion`).
 *
 * E só quando as duas condições valem:
 * - quem pediu é o administrador da rede (vínculo de rede com `admin.users.manage` e `admin.roles.manage`);
 * - nenhum outro usuário ativo pode aprovar o estoque da unidade (`stock.adjust` num vínculo de rede ou da unidade).
 *
 * A exceção acaba sozinha quando a rede cadastra outra pessoa que aprova o estoque da unidade (o gerente, por exemplo).
 * Perda, ajuste, devolução, estorno e correção de validade continuam sempre com o controle duplo. A auditoria marca a
 * decisão com `selfApproval: 'implantacao'`.
 */
export const ONBOARDING_SELF_DECISION_KINDS: readonly string[] = ['opening', 'pending_completion'];

/** Administrador da rede pela regra 2.4.3: as duas permissões de administração em vínculo de rede. */
export function isNetworkAdmin(auth: RequestAuth): boolean {
  return NETWORK_ADMIN_PERMISSIONS.every((code) =>
    auth.grants.some((g) => g.unitId === null && g.permissions.includes(code)),
  );
}

/**
 * Das unidades indicadas, aquelas em que só o próprio usuário pode aprovar o estoque. Vazio se ele não é o
 * administrador da rede ou se outro usuário ativo aprova o estoque de toda a rede.
 */
export async function soleApproverUnits(
  tx: TenantTransactionClient,
  auth: RequestAuth,
  unitIds: readonly string[],
): Promise<string[]> {
  if (unitIds.length === 0 || !isNetworkAdmin(auth)) return [];
  const others = await tx.membership.findMany({
    where: {
      userId: { not: auth.user.id },
      user: { status: 'active' },
      role: { permissions: { some: { permissionCode: 'stock.adjust' } } },
      OR: [{ unitId: null }, { unitId: { in: [...unitIds] } }],
    },
    select: { unitId: true },
  });
  if (others.some((m) => m.unitId === null)) return [];
  const taken = new Set(others.map((m) => m.unitId));
  return unitIds.filter((id) => !taken.has(id));
}

/** Se quem pediu pode decidir este pedido (a exceção da implantação). */
export async function mayDecideOwnRequest(
  tx: TenantTransactionClient,
  auth: RequestAuth,
  req: { kind: string; unitId: string; requestedBy: string },
): Promise<boolean> {
  if (req.requestedBy !== auth.user.id || !ONBOARDING_SELF_DECISION_KINDS.includes(req.kind)) return false;
  return (await soleApproverUnits(tx, auth, [req.unitId])).length === 1;
}

/**
 * Zerar o saldo inicial (adendo de 20/12/2026; decisão do proprietário: "o estoque é ficticio e nao precisa de aprovacao"). O
 * administrador da rede aprova o inventário que ele mesmo contou só quando a contagem zera o cadastro pendente e a unidade não
 * teve nenhum movimento de lote além do saldo inicial. O banco confere de novo (`stock_inventories_guard`).
 */
export async function mayZeroOnboarding(
  tx: TenantTransactionClient,
  auth: RequestAuth,
  inventory: { id: string; unitId: string; scope: string },
): Promise<boolean> {
  if (!isNetworkAdmin(auth)) return false;
  const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT stock_inventory_zeroes_onboarding(${auth.session.tenantId}::uuid, ${inventory.id}::uuid, ${inventory.unitId}::uuid,
                                             ${inventory.scope}::text) AS ok`;
  return row?.ok ?? false;
}
