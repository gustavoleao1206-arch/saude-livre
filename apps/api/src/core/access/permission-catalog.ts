import { PERMISSION_CATALOG } from '@sl/contracts';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { SYSTEM_ROLES, systemRolePermissions } from './system-roles.js';

export interface PermissionSeedResult {
  inserted: string[];
  updated: string[];
  unchanged: number;
  /** Códigos no banco que saíram do catálogo (não são apagados: podem estar em uso). */
  stale: string[];
  /**
   * Permissões existentes cujo `sensitive` ou `networkOnly` mudou: os papéis que as usam
   * precisam de revisão (uma permissão que passa a ser só de rede não pode ficar em papel de
   * unidade — o gatilho do banco só barra novas atribuições).
   */
  flagsChanged: string[];
  /**
   * (M02 3.6) Códigos inseridos nesta execução concedidos aos papéis do sistema dos tenants que
   * já existiam: quantos papéis receberam algo, por tenant.
   */
  granted: { tenantId: string; roles: number }[];
}

type OwnerTransaction = Prisma.TransactionClient;

/**
 * Concede códigos RECÉM-INTRODUZIDOS aos papéis do sistema de cada tenant existente (M02 3.6).
 * - Só nesta primeira vez: um código já introduzido nunca é concedido de novo (respeita o que o
 *   administrador retirou depois). Papéis personalizados não mudam.
 * - A regra de cada papel (`SYSTEM_ROLES`) decide quem recebe, como na criação do tenant.
 * - Pula o papel em que o administrador retirou a leitura do módulo: sem `patients.read`, o papel
 *   não ganha `patients.write`. Um código `.read` novo não depende de nada.
 * - Grava `role.updated` na auditoria, com o sistema como autor (`changes.source`).
 * Roda na transação do seed (papel de migração), tenant a tenant com `app.tenant_id`: as tabelas de
 * papéis têm RLS forçado sem política para o dono.
 */
async function grantIntroducedCodes(
  tx: OwnerTransaction,
  codes: readonly string[],
): Promise<PermissionSeedResult['granted']> {
  if (codes.length === 0) return [];
  const introduced = new Set(codes);
  const tenants = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM tenants ORDER BY id`;
  const granted: PermissionSeedResult['granted'] = [];
  for (const { id: tenantId } of tenants) {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    const roles = await tx.role.findMany({
      where: { tenantId, isSystem: true },
      select: { id: true, name: true, systemKey: true, permissions: { select: { permissionCode: true } } },
      orderBy: { id: 'asc' },
    });
    let changedRoles = 0;
    for (const role of roles) {
      const definition = SYSTEM_ROLES.find((d) => d.key === role.systemKey);
      if (!definition) continue;
      const current = new Set(role.permissions.map((p) => p.permissionCode));
      const wanted = systemRolePermissions(definition).filter((code) => introduced.has(code) && !current.has(code));
      const toAdd = wanted.filter((code) => {
        if (code.endsWith('.read')) return true;
        const read = `${code.split('.')[0]}.read`;
        return current.has(read) || wanted.includes(read);
      });
      if (toAdd.length === 0) continue;
      await tx.rolePermission.createMany({
        data: toAdd.map((permissionCode) => ({ tenantId, roleId: role.id, permissionCode })),
      });
      await tx.auditEvent.create({
        data: {
          tenantId,
          action: 'role.updated',
          outcome: 'success',
          entityType: 'role',
          entityId: role.id,
          entityLabel: role.name,
          changes: { permissionsAdded: toAdd, source: 'permission_rollout' },
        },
      });
      changedRoles += 1;
    }
    if (changedRoles > 0) granted.push({ tenantId, roles: changedRoles });
  }
  await tx.$executeRaw`SELECT set_config('app.tenant_id', '', true)`;
  return granted;
}

/**
 * Semente idempotente do catálogo GLOBAL de permissões a partir de `PERMISSION_CATALOG`
 * (@sl/contracts, fonte única). Roda com o papel de migração (sl_owner): o papel da aplicação
 * só tem SELECT em `permissions`. Insere o que falta e corrige divergências; nunca apaga. Os
 * códigos inseridos são concedidos uma vez aos papéis do sistema dos tenants existentes, na mesma
 * transação (`grantIntroducedCodes`).
 */
export async function seedPermissionCatalog(owner: PrismaClient): Promise<PermissionSeedResult> {
  return owner.$transaction(async (tx) => {
    // Serializa execuções concorrentes (ex.: setup e CI em paralelo no mesmo banco).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sl:seed-permissions'))`;
    const existing = new Map((await tx.permission.findMany()).map((p) => [p.code, p]));
    const result: PermissionSeedResult = {
      inserted: [],
      updated: [],
      unchanged: 0,
      stale: [],
      flagsChanged: [],
      granted: [],
    };
    const now = new Date();

    for (const entry of PERMISSION_CATALOG) {
      const data = {
        module: entry.module,
        description: entry.description,
        sensitive: entry.sensitive,
        networkOnly: entry.networkOnly,
      };
      const current = existing.get(entry.code);
      if (!current) {
        await tx.permission.create({ data: { code: entry.code, ...data, introducedAt: now } });
        result.inserted.push(entry.code);
        continue;
      }
      const differs =
        current.module !== data.module ||
        current.description !== data.description ||
        current.sensitive !== data.sensitive ||
        current.networkOnly !== data.networkOnly;
      if (!differs) {
        result.unchanged += 1;
        continue;
      }
      if (current.sensitive !== data.sensitive || current.networkOnly !== data.networkOnly) {
        result.flagsChanged.push(entry.code);
      }
      await tx.permission.update({ where: { code: entry.code }, data });
      result.updated.push(entry.code);
    }

    result.granted = await grantIntroducedCodes(tx, result.inserted);

    const catalogCodes = new Set<string>(PERMISSION_CATALOG.map((p) => p.code));
    result.stale = [...existing.keys()].filter((code) => !catalogCodes.has(code)).sort();
    return result;
  });
}
