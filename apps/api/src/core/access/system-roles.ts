import {
  DEFAULT_PURCHASE_APPROVAL_LIMITS,
  DEFAULT_SALE_DISCOUNT_LIMITS,
  FINANCE_SYSTEM_CATEGORIES,
  normalizeCatalogName,
  PERMISSION_CATALOG,
  type RoleScope,
  SENSITIVE_PERMISSION_CODES,
} from '@sl/contracts';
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
/** M03/M04 2.3: o Financeiro lê estoque, compras e fornecedores, aprova pedidos e gere fornecedores. */
const FINANCE_SUPPLY_CODES = new Set([
  'stock.read',
  'purchases.read',
  'purchases.approve',
  'suppliers.read',
  'suppliers.manage',
  // ADR-0045 (0.50.0): custos, preços e margens do estoque.
  'stock.costs.read',
]);
/** M03/M04 2.3: o Aplicador recebe, registra perdas, bloqueia, conta e registra temperatura. */
const VACCINATOR_STOCK_CODES = new Set([
  'stock.read',
  'stock.receive',
  'stock.loss',
  'stock.block',
  'stock.count',
  'stock.temperature.record',
  // M10a (ADR-0024): envia e recebe as transferências da unidade.
  'stock.transfer',
]);
/**
 * ADR-0036 (0.38.0): a lista completa de pacientes nasce só com o Administrador da rede. O Gerente e a Recepção recebem
 * o módulo `patients` inteiro pela regra, então ela sai deles aqui; o administrador a dá a outros papéis.
 */
const ADMIN_ONLY_CODES = new Set(['patients.list']);
const notAdminOnly = (e: CatalogEntry) => !ADMIN_ONLY_CODES.has(e.code);
/**
 * ADR-0052: as leituras que o Gerente tem na unidade dele, uma a uma, além dos módulos inteiros da regra. Antes, a regra
 * dava a ele todo código `.read` novo; assim, um módulo novo (o Contábil, só da rede) não chega ao Gerente sem decisão.
 */
const MANAGER_READS = new Set([
  'dashboard.management.read',
  'packages.read',
  'suppliers.read',
  'companies.read',
  'finance.read',
  'fiscal.read',
  'reports.read',
]);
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
    description:
      'Leitura geral da unidade, pacientes, estoque e compras da unidade e gestão dos usuários da própria unidade.',
    scope: 'unit',
    // Pacientes inteiro (M02, decisão 5): além de corrigir cadastros, a regra de contenção do M01
    // (3.6) exige que o Gerente tenha as permissões da Recepção e do Aplicador para criar e geri-los.
    // Estoque e compras inteiros da unidade (M03/M04 2.3): os códigos só de rede (catálogo,
    // recolhimento, fornecedores) ficam de fora pelo escopo.
    // Vendas inteiro da unidade (M05 2.3): contém a Recepção e o Caixa, e aprova descontos,
    // correções e cancelamentos e confere os caixas. A tabela de preços é só de rede (escopo).
    select: (e) =>
      notAdminOnly(e) &&
      (isDashboard(e) ||
        MANAGER_READS.has(e.code) ||
        // M08 (ADR-0013): aplicações inteiras da unidade, para conter o Aplicador (contenção do M01) e
        // aprovar o estorno de aplicação feito por outra pessoa. A configuração é só de rede (escopo).
        inModules('patients', 'stock', 'purchases', 'sales', 'applications')(e) ||
        // M13 (ADR-0015): reenviar e cancelar as notas da unidade (a configuração é só de rede, pelo escopo).
        e.code === 'fiscal.write' ||
        // M11 modo A (ADR-0017, C11): a lista de contatos do CRM, junto com a Recepção.
        e.module === 'crm' ||
        // M07a (ADR-0018, AG6): agenda inteira da unidade, inclusive a grade (`appointments.settings`).
        e.module === 'appointments' ||
        // M12 (ADR-0021, RL3): exporta os relatórios das próprias unidades (sensível, MFA; o papel já exige).
        e.code === 'reports.export' ||
        e.code === 'admin.users.manage'),
  },
  {
    key: 'finance',
    name: 'Financeiro',
    description: 'Financeiro e relatórios da rede; aprova compras, gere fornecedores e as empresas clientes.',
    scope: 'network',
    // M03/M04 2.3: lê estoque, compras e fornecedores, aprova pedidos (dentro da alçada) e gere
    // fornecedores. Não cria pedidos (quem pede não aprova).
    // M05 2.3 (decisão 8): gere as empresas clientes e os contratos (módulo `companies`), sem ler vendas.
    select: (e) =>
      isDashboard(e) ||
      e.module === 'finance' ||
      e.module === 'companies' ||
      // M13 (ADR-0015): notas fiscais e a configuração de cada CNPJ.
      e.module === 'fiscal' ||
      // ADR-0056: o Contábil da rede (DRE, plano de contas e fechamento).
      e.module === 'accounting' ||
      e.code === 'reports.read' ||
      // C-24 (0.29.0, decisão 39): o painel gerencial da rede e de cada unidade.
      e.code === 'dashboard.management.read' ||
      // M12 (ADR-0021, RL3): exporta os relatórios da rede.
      e.code === 'reports.export' ||
      FINANCE_SUPPLY_CODES.has(e.code),
  },
  {
    key: 'reception',
    name: 'Recepção',
    description: 'Atendimento: pacientes, agendamentos, vendas e a lista de contatos do CRM da unidade.',
    scope: 'unit',
    // M11 modo A (ADR-0017, C11): a Recepção trabalha a lista de contatos do CRM.
    // M07a (AG6): agenda, remarca, cancela e registra chegada, falta e contato; a grade é do Gerente.
    // M07c (ADR-0044): faz o encaixe no horário livre e a demanda espontânea e conduz a fila
    // (`appointments.attend`); o encaixe extraordinário, fora da grade, quem autoriza é o Gerente.
    select: nonSensitive(
      (e) =>
        isDashboard(e) ||
        // M09 (ADR-0016): consulta os pacotes para vender; gerir o catálogo é sensível e de rede.
        (inModules('patients', 'appointments', 'sales', 'crm', 'packages')(e) &&
          e.code !== 'appointments.settings' &&
          e.code !== 'appointments.fit_in_extra' &&
          notAdminOnly(e)),
    ),
  },
  {
    key: 'cashier',
    name: 'Caixa',
    description: 'Vendas e caixa da unidade.',
    scope: 'unit',
    // M05 (decisão 14): consulta pacientes para escolher o pagador e o beneficiário.
    // M09 (ADR-0016): consulta os pacotes para vender.
    select: nonSensitive((e) => isDashboard(e) || inModules('sales', 'packages')(e) || e.code === 'patients.read'),
  },
  {
    key: 'vaccinator',
    name: 'Aplicador (enfermagem)',
    description:
      'Agendamentos, aplicações e o dia a dia do estoque da unidade (recebimento, perdas, contagem e temperatura).',
    scope: 'unit',
    // M07a (AG6): o Aplicador vê a lista do dia (`appointments.read`), sem agendar nem mexer na grade.
    // M07c (ADR-0044): chama, inicia e conclui o atendimento da fila (`appointments.attend`).
    select: nonSensitive(
      (e) =>
        isDashboard(e) ||
        e.code === 'appointments.read' ||
        e.code === 'appointments.attend' ||
        inModules('applications')(e) ||
        VACCINATOR_STOCK_CODES.has(e.code),
    ),
  },
  {
    key: 'auditor',
    name: 'Auditor',
    description: 'Somente leitura da rede, inclusive a auditoria.',
    scope: 'network',
    // C-24 (decisão 39): o painel gerencial fica com o Administrador, o Financeiro e o Gerente.
    select: (e) => isDashboard(e) || (isRead(e) && e.code !== 'dashboard.management.read'),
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

/**
 * Exigência de MFA por papel sensível: ligada por padrão. `MFA_SENSITIVE_ROLES=off` a desliga
 * (homologação na VPS compartilhada, só com dados fictícios: decisão do proprietário em 28/11/2026).
 * O "MFA para todos" da rede (`Tenant.mfaRequiredForAll`) continua valendo. Qualquer outro valor
 * mantém a exigência. Lida a cada chamada, para os testes poderem alternar.
 */
export const mfaBySensitiveRoleEnabled = (): boolean =>
  (process.env.MFA_SENSITIVE_ROLES ?? '').trim().toLowerCase() !== 'off';

/** `Role.requiresMfa`: verdadeiro se o papel tiver qualquer permissão sensível (e a exigência estiver ligada). */
export const requiresMfa = (codes: readonly string[]): boolean =>
  mfaBySensitiveRoleEnabled() && codes.some((code) => SENSITIVE.has(code));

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
      // Alçada padrão de aprovação de compras (decisão 4 do M03).
      if (definition.key in DEFAULT_PURCHASE_APPROVAL_LIMITS) {
        await tx.purchaseApprovalLimit.create({
          data: { tenantId, roleId: created.id, maxTotal: DEFAULT_PURCHASE_APPROVAL_LIMITS[definition.key] ?? null },
        });
      }
      // Alçada padrão de desconto (decisão 2 da Etapa 4).
      const discount = DEFAULT_SALE_DISCOUNT_LIMITS[definition.key];
      if (discount !== undefined) {
        await tx.saleDiscountLimit.create({ data: { tenantId, roleId: created.id, maxPercent: discount } });
      }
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

  await seedFinanceSystemCategories(tx, tenantId);
  await seedAccounting(tx, tenantId);
  return result;
}

/**
 * (ADR-0056) O plano de contas padrão e o início do Contábil da rede. Idempotente: só acrescenta o que falta. A rede em
 * encerramento não ganha linha nova.
 */
export async function seedAccounting(
  tx: Pick<TenantTransactionClient, '$executeRaw'>,
  tenantId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT accounting_seed(t.id) FROM job_tenant_ids() AS t(id) WHERE t.id = ${tenantId}::uuid`;
}

/**
 * Categorias financeiras do sistema (M06 2.1.18): uma de cada em todo tenant, usadas pelos
 * lançamentos automáticos. Idempotente (chave do sistema única). Roda numa transação com
 * `app.tenant_id` do tenant.
 */
export async function seedFinanceSystemCategories(
  tx: Pick<TenantTransactionClient, '$executeRaw'>,
  tenantId: string,
): Promise<void> {
  for (const category of FINANCE_SYSTEM_CATEGORIES) {
    await tx.$executeRaw`
      INSERT INTO finance_categories (tenant_id, direction, name, name_key, system_key)
      VALUES (${tenantId}::uuid, ${category.direction}, ${category.name}, ${normalizeCatalogName(category.name)},
              ${category.key})
      -- 0.16.0: também sem erro se a rede já criou uma categoria com o mesmo nome (a dela serve à receita extra).
      ON CONFLICT DO NOTHING`;
  }
}
