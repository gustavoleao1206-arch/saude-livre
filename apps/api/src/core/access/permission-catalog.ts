import { DEFAULT_PURCHASE_APPROVAL_LIMITS, DEFAULT_SALE_DISCOUNT_LIMITS, PERMISSION_CATALOG } from '@sl/contracts';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { seedFinanceSystemCategories, SYSTEM_ROLES, systemRolePermissions } from './system-roles.js';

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
 * Códigos que JÁ existiam e que a regra de um papel do sistema passou a selecionar numa versão. O
 * seed concede uma vez, junto com os códigos da mesma versão: só na execução que introduz o código
 * `introducedWith`, e só ao papel indicado (um papel que o administrador ajustou em outra coisa não
 * ganha nada além disso).
 * - M03/M04 (2.3): o Financeiro passa a ler estoque, compras e fornecedores, para aprovar pedidos e
 *   gerir fornecedores.
 * - M05 (decisão 14 da Etapa 4): o Caixa passa a consultar pacientes, para escolher o pagador e o
 *   beneficiário.
 * - M11 modo A (0.12.0, decisão C11): a Recepção passa a ver a lista de contatos do CRM (`crm.read`, que já
 *   existia), junto com o registro do contato.
 * - M07a (0.13.0, AG6): o Gerente passa a selecionar o módulo `appointments` inteiro. Os dois códigos são NOVOS
 *   (`appointments.manage` e `appointments.settings`), então chegam a ele nas redes existentes pela própria regra, na
 *   execução que os introduz; o `appointments.read` ele já tinha. Esta lista não precisa de entrada: ela serve a
 *   códigos que já existiam (e, mesmo com entrada, a regra do papel é que decide o que ele recebe).
 * - M09 Pacotes (0.14.0, ADR-0016): a Recepção e o Caixa passam a consultar os pacotes (`packages.read`, que já
 *   existia), junto com a gestão do catálogo (`packages.manage`, nova, que vai só ao Administrador).
 */
export const ROLE_RULE_ROLLOUTS: readonly { introducedWith: string; role: string; codes: readonly string[] }[] = [
  { introducedWith: 'purchases.approve', role: 'finance', codes: ['stock.read', 'purchases.read', 'suppliers.read'] },
  { introducedWith: 'sales.write', role: 'cashier', codes: ['patients.read'] },
  { introducedWith: 'crm.contact', role: 'reception', codes: ['crm.read'] },
  { introducedWith: 'packages.manage', role: 'reception', codes: ['packages.read'] },
  { introducedWith: 'packages.manage', role: 'cashier', codes: ['packages.read'] },
];

/** Alçadas padrão de desconto (decisão 2 da Etapa 4) para os papéis do sistema que ainda não têm. */
export async function seedDefaultDiscountLimits(
  tx: OwnerTransaction,
  tenantId: string,
  roles: readonly { id: string; systemKey: string | null }[],
): Promise<void> {
  for (const role of roles) {
    const maxPercent = role.systemKey ? DEFAULT_SALE_DISCOUNT_LIMITS[role.systemKey] : undefined;
    if (maxPercent === undefined) continue;
    await tx.$executeRaw`
      INSERT INTO sale_discount_limits (tenant_id, role_id, max_percent)
      VALUES (${tenantId}::uuid, ${role.id}::uuid, ${maxPercent}::numeric)
      ON CONFLICT DO NOTHING`;
  }
}

/** Alçadas padrão (decisão 4 do M03) para os papéis do sistema que ainda não têm alçada. */
export async function seedDefaultApprovalLimits(
  tx: OwnerTransaction,
  tenantId: string,
  roles: readonly { id: string; systemKey: string | null }[],
): Promise<void> {
  for (const role of roles) {
    if (!role.systemKey || !(role.systemKey in DEFAULT_PURCHASE_APPROVAL_LIMITS)) continue;
    const maxTotal = DEFAULT_PURCHASE_APPROVAL_LIMITS[role.systemKey] ?? null;
    await tx.$executeRaw`
      INSERT INTO purchase_approval_limits (tenant_id, role_id, max_total)
      VALUES (${tenantId}::uuid, ${role.id}::uuid, ${maxTotal}::numeric)
      ON CONFLICT DO NOTHING`;
  }
}

/**
 * Concede códigos RECÉM-INTRODUZIDOS aos papéis do sistema de cada tenant existente (M02 3.6).
 * - Só nesta primeira vez: um código já introduzido nunca é concedido de novo (respeita o que o
 *   administrador retirou depois). Papéis personalizados não mudam.
 * - A regra de cada papel (`SYSTEM_ROLES`) decide quem recebe, como na criação do tenant.
 * - Pula o papel em que o administrador retirou a leitura do módulo: sem `patients.read`, o papel
 *   não ganha `patients.write`. Um código `.read` novo não depende de nada. No módulo sem leitura
 *   própria (`admin`), vale ter algum código do módulo.
 * - Leituras que já existiam entram junto quando a regra do papel mudou (`ROLE_RULE_ROLLOUTS`).
 * - Com `purchases.approve` (M03), semeia as alçadas padrão dos papéis do sistema (decisão 4).
 * - Com `sales.write` (Etapa 4a), semeia as alçadas de desconto (decisão 2) e as categorias
 *   financeiras do sistema.
 * - Grava `role.updated` na auditoria, com o sistema como autor (`changes.source`).
 * - (ADR-0034) Pula a rede em encerramento, lacrada, em eliminação ou eliminada: nada grava dado novo nela (o lacre
 *   recusaria, e a eliminação apagaria linhas que não estão no arquivo). A reativação concede o que foi introduzido
 *   enquanto ela estava parada (`grantCodesIntroducedSince`). Uma migração com carga por rede segue a mesma regra.
 * Roda na transação do seed (papel de migração), tenant a tenant com `app.tenant_id`: as tabelas de
 * papéis têm RLS forçado sem política para o dono.
 */
const CATALOG_CODES: ReadonlySet<string> = new Set(PERMISSION_CATALOG.map((p) => p.code));

async function grantIntroducedCodes(
  tx: OwnerTransaction,
  codes: readonly string[],
  only?: string,
): Promise<PermissionSeedResult['granted']> {
  if (codes.length === 0) return [];
  const introduced = new Set(codes);
  const extrasByRole = new Map<string, Set<string>>();
  for (const rollout of ROLE_RULE_ROLLOUTS) {
    if (!introduced.has(rollout.introducedWith)) continue;
    const set = extrasByRole.get(rollout.role) ?? new Set<string>();
    for (const code of rollout.codes) set.add(code);
    extrasByRole.set(rollout.role, set);
  }
  const tenants =
    only === undefined
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM tenants
          WHERE closing_started_at IS NULL AND purge_started_at IS NULL AND purged_at IS NULL ORDER BY id`
      : [{ id: only }];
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
      const extras = extrasByRole.get(definition.key) ?? new Set<string>();
      const wanted = systemRolePermissions(definition).filter(
        (code) => (introduced.has(code) || extras.has(code)) && !current.has(code),
      );
      const toAdd = wanted.filter((code) => {
        if (code.endsWith('.read')) return true;
        const module = code.split('.')[0]!;
        const read = `${module}.read`;
        if (CATALOG_CODES.has(read)) return current.has(read) || wanted.includes(read);
        // Módulo sem leitura própria (o `admin`: `admin.users.manage`, `admin.data.export`…): o papel tem acesso ao
        // módulo quando já tem algum código dele. Antes, o `admin.read` (que não existe) barrava todo código novo de
        // administração nas redes existentes (ADR-0033).
        return [...current].some((c) => c.startsWith(`${module}.`));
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
    if (introduced.has('purchases.approve')) await seedDefaultApprovalLimits(tx, tenantId, roles);
    // Etapa 4a: alçadas de desconto e categorias financeiras do sistema nos tenants existentes.
    if (introduced.has('sales.write')) {
      await seedDefaultDiscountLimits(tx, tenantId, roles);
      await seedFinanceSystemCategories(tx, tenantId);
    }
  }
  await tx.$executeRaw`SELECT set_config('app.tenant_id', '', true)`;
  return granted;
}

/**
 * (ADR-0034) Na reativação da rede que estava em encerramento ou lacrada: concede os códigos introduzidos pelo seed
 * enquanto ela estava parada (o seed a pulou), com as mesmas regras. Roda na transação da reativação (papel dono).
 */
export async function grantCodesIntroducedSince(tx: OwnerTransaction, tenantId: string, since: Date): Promise<number> {
  const codes = await tx.$queryRaw<{ code: string }[]>`
    SELECT code FROM permissions WHERE introduced_at >= ${since} ORDER BY code`;
  const granted = await grantIntroducedCodes(
    tx,
    codes.map((c) => c.code),
    tenantId,
  );
  await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
  return granted.reduce((sum, g) => sum + g.roles, 0);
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
