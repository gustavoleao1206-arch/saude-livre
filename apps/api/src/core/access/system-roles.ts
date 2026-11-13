import { PERMISSION_CATALOG, type RoleScope, SENSITIVE_PERMISSION_CODES } from '@sl/contracts';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';

export type SystemRoleKey =
  'network_admin' | 'unit_manager' | 'finance' | 'reception' | 'cashier' | 'vaccinator' | 'auditor';

/** Entrada do catálogo (formato de PERMISSION_CATALOG; aceita códigos futuros nos testes). */
export interface CatalogEntry {
  readonly code: string;
  readonly module: string;
  readonly sensitive: boolean;
  readonly networkOnly: boolean;
}

export interface SystemRoleDefinition {
  readonly key: SystemRoleKey;
  readonly name: string;
  readonly description: string;
  readonly scope: RoleScope;
  /** Seleciona as permissões padrão a partir do catálogo (novos códigos entram por regra). */
  readonly select: (entry: CatalogEntry) => boolean;
}

const isRead = (e: CatalogEntry) => e.code.endsWith('.read');
const isDashboard = (e: CatalogEntry) => e.code === 'dashboard.view';
const inModules =
  (...modules: string[]) =>
  (e: CatalogEntry) =>
    modules.includes(e.module);
/** Papéis com MFA opcional (seção 2.3) nunca recebem permissão sensível. */
const nonSensitive = (pick: (e: CatalogEntry) => boolean) => (e: CatalogEntry) => !e.sensitive && pick(e);

/**
 * Os 7 papéis predefinidos do M01 (seção 2.3, aprovados pelo proprietário em 06/11/2026).
 * MFA obrigatório = o papel tem permissão sensível (administrador, gerente, financeiro e
 * auditor); recepção, caixa e aplicador não têm nenhuma.
 *
 * Financeiro: a seção 2.3 diz "rede ou unidade", mas o escopo de um papel é único (contrato
 * `RoleScope`); o papel do sistema nasce de REDE (financeiro central da rede). Para o
 * financeiro de uma unidade, crie um papel personalizado de unidade com as mesmas permissões.
 */
export const SYSTEM_ROLES: readonly SystemRoleDefinition[] = [
  {
    key: 'network_admin',
    name: 'Administrador da rede',
    description: 'Administra a rede inteira: CNPJs, unidades, usuários, papéis, auditoria e configurações.',
    scope: 'network',
    select: () => true,
  },
  {
    key: 'unit_manager',
    name: 'Gerente de unidade',
    description: 'Leitura geral da unidade, pacientes e gestão dos usuários da própria unidade.',
    scope: 'unit',
    // Pacientes inteiro (M02, decisão 5): além de corrigir cadastros, a regra de contenção do M01
    // (3.6) exige que o Gerente tenha as permissões da Recepção para criar e gerir recepcionistas.
    select: (e) => isDashboard(e) || isRead(e) || inModules('patients')(e) || e.code === 'admin.users.manage',
  },
  {
    key: 'finance',
    name: 'Financeiro',
    description: 'Financeiro e relatórios da rede.',
    scope: 'network',
    select: (e) => isDashboard(e) || e.module === 'finance' || e.code === 'reports.read',
  },
  {
    key: 'reception',
    name: 'Recepção',
    description: 'Atendimento: pacientes, agendamentos e vendas da unidade.',
    scope: 'unit',
    select: nonSensitive((e) => isDashboard(e) || inModules('patients', 'appointments', 'sales')(e)),
  },
  {
    key: 'cashier',
    name: 'Caixa',
    description: 'Vendas e caixa da unidade.',
    scope: 'unit',
    select: nonSensitive((e) => isDashboard(e) || inModules('sales')(e)),
  },
  {
    key: 'vaccinator',
    name: 'Aplicador (enfermagem)',
    description: 'Agendamentos, aplicações e consulta ao estoque da unidade.',
    scope: 'unit',
    select: nonSensitive(
      (e) => isDashboard(e) || inModules('appointments', 'applications')(e) || e.code === 'stock.read',
    ),
  },
  {
    key: 'auditor',
    name: 'Auditor',
    description: 'Somente leitura da rede, inclusive a auditoria.',
    scope: 'network',
    select: (e) => isDashboard(e) || isRead(e),
  },
];

/**
 * Permissões padrão de um papel do sistema. Papel de unidade nunca recebe permissão
 * `networkOnly` (mesma regra do contrato e do gatilho `role_permissions_scope_guard`).
 */
export function systemRolePermissions(
  definition: SystemRoleDefinition,
  catalog: readonly CatalogEntry[] = PERMISSION_CATALOG,
): string[] {
  return catalog
    .filter((entry) => definition.scope === 'network' || !entry.networkOnly)
    .filter((entry) => definition.select(entry))
    .map((entry) => entry.code)
    .sort();
}

const SENSITIVE = new Set<string>(SENSITIVE_PERMISSION_CODES);

/** `Role.requiresMfa`: verdadeiro se o papel tiver qualquer permissão sensível. */
export const requiresMfa = (codes: readonly string[]): boolean => codes.some((code) => SENSITIVE.has(code));

export interface SystemRoleSyncOptions {
  /**
   * Papéis do sistema que já existem têm as permissões restauradas para o padrão. Desligado
   * por padrão: o administrador pode ajustar as permissões dos papéis do sistema (contrato
   * `UpdateRoleRequest`) e a sincronização rotineira não deve desfazer esse ajuste.
   */
  resetPermissions?: boolean;
}

export interface SystemRoleSyncResult {
  created: SystemRoleKey[];
  updated: SystemRoleKey[];
  unchanged: SystemRoleKey[];
}

export class SystemRoleSyncError extends Error {
  override readonly name = 'SystemRoleSyncError';
}

/**
 * Cria (e, opcionalmente, restaura) os 7 papéis do sistema de um tenant. Idempotente.
 * Deve rodar DENTRO de uma transação de tenant (`runInTenantTransaction`/`TenantDb`) do
 * mesmo `tenantId`; o catálogo de permissões precisa estar semeado (`db:seed`).
 */
export async function syncSystemRoles(
  tx: TenantTransactionClient,
  tenantId: string,
  options: SystemRoleSyncOptions = {},
): Promise<SystemRoleSyncResult> {
  const known = new Set((await tx.permission.findMany({ select: { code: true } })).map((p) => p.code));
  const missing = PERMISSION_CATALOG.map((p) => p.code).filter((code) => !known.has(code));
  if (missing.length > 0) {
    throw new SystemRoleSyncError(
      `Catálogo de permissões desatualizado no banco (faltam ${missing.join(', ')}). ` +
        'Rode: pnpm --filter @sl/api db:seed',
    );
  }

  const existing = await tx.role.findMany({
    where: { tenantId, isSystem: true },
    include: { permissions: { select: { permissionCode: true } } },
  });
  const byKey = new Map(existing.map((role) => [role.systemKey, role]));
  const result: SystemRoleSyncResult = { created: [], updated: [], unchanged: [] };

  for (const definition of SYSTEM_ROLES) {
    const permissions = systemRolePermissions(definition);
    const role = byKey.get(definition.key);

    if (!role) {
      const created = await tx.role.create({
        data: {
          tenantId,
          name: definition.name,
          description: definition.description,
          scope: definition.scope,
          isSystem: true,
          systemKey: definition.key,
        },
        select: { id: true },
      });
      await tx.rolePermission.createMany({
        data: permissions.map((permissionCode) => ({ tenantId, roleId: created.id, permissionCode })),
      });
      result.created.push(definition.key);
      continue;
    }

    if (role.scope !== definition.scope) {
      throw new SystemRoleSyncError(
        `Papel do sistema "${definition.key}" gravado com escopo ${role.scope}, esperado ${definition.scope}; ` +
          'o escopo não muda depois de criado — corrija por migração de dados.',
      );
    }

    let changed = false;
    if (role.name !== definition.name || role.description !== definition.description) {
      await tx.role.update({
        where: { id: role.id },
        data: { name: definition.name, description: definition.description },
      });
      changed = true;
    }

    if (options.resetPermissions) {
      const current = new Set(role.permissions.map((p) => p.permissionCode));
      const wanted = new Set<string>(permissions);
      const toRemove = [...current].filter((code) => !wanted.has(code));
      const toAdd = permissions.filter((code) => !current.has(code));
      if (toRemove.length > 0) {
        await tx.rolePermission.deleteMany({
          where: { tenantId, roleId: role.id, permissionCode: { in: toRemove } },
        });
      }
      if (toAdd.length > 0) {
        await tx.rolePermission.createMany({
          data: toAdd.map((permissionCode) => ({ tenantId, roleId: role.id, permissionCode })),
        });
      }
      changed ||= toRemove.length > 0 || toAdd.length > 0;
    }

    (changed ? result.updated : result.unchanged).push(definition.key);
  }

  return result;
}
