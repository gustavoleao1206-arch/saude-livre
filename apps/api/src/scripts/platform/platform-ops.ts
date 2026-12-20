import { normalizeHostname } from '@sl/contracts';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { grantCodesIntroducedSince } from '../../core/access/permission-catalog.js';
import { seedAccounting, seedFinanceSystemCategories } from '../../core/access/system-roles.js';
import { runInTenantTransaction } from '../../core/tenancy/tenant-transaction.js';
import type { BootstrapPlan } from '../bootstrap/bootstrap-plan.js';
import { PlatformRefusedError } from './platform-errors.js';
import { type BootstrapResult, runBootstrap } from '../bootstrap/run-bootstrap.js';

// M15a e M15c (decisões M15-1 e M15-3): as operações da plataforma, chamadas pelos comandos no servidor com o papel de
// migração. Nenhuma lê dado de negócio das redes: só a tabela de redes, contagens e a auditoria da plataforma. A única
// exceção é a exportação (`tenant-export/run-export.ts`, ADR-0027), só com o pedido aberto pela própria rede.

export { PlatformRefusedError } from './platform-errors.js';

export type PlatformAction =
  | 'tenant.created'
  | 'tenant.suspended'
  | 'tenant.reactivated'
  | 'tenant.exported'
  | 'tenants.listed'
  | 'tenant.domain_added'
  | 'tenant.domain_removed'
  | 'tenant.limits_updated'
  | 'tenant.closing_started'
  | 'tenant.closed'
  | 'tenant.purge_checked'
  | 'tenant.purge_started'
  | 'tenant.purged';

export async function recordPlatformEvent(
  owner: PrismaClient,
  operator: string,
  action: PlatformAction,
  tenantId: string | null,
  details: Record<string, unknown>,
): Promise<void> {
  await owner.platformEvent.create({ data: { operator, action, tenantId, details: details as never } });
}

export function requireOperator(operator: string): string {
  const value = operator.trim();
  if (value.length < 2 || value.length > 120) {
    throw new PlatformRefusedError('Informe quem está operando (--operator, de 2 a 120 caracteres).');
  }
  return value;
}

export interface TenantRow {
  id: string;
  name: string;
  status: string;
  suspended_at: Date | null;
  closing_started_at: Date | null;
  pre_closing_suspended_at: Date | null;
  sealing_started_at: Date | null;
  closed_at: Date | null;
  closing_export_id: string | null;
  purge_started_at: Date | null;
  purged_at: Date | null;
}

/** A rede pelo identificador curto (`slug`); o dono enxerga as redes pela política `owner_bootstrap_check`. */
export async function tenantBySlug(owner: PrismaClient, slug: string): Promise<TenantRow> {
  const [row] = await owner.$queryRaw<TenantRow[]>`
    SELECT id, name, status, suspended_at, closing_started_at, pre_closing_suspended_at, sealing_started_at, closed_at,
           closing_export_id, purge_started_at, purged_at
    FROM tenants WHERE slug = ${slug}`;
  if (!row) throw new PlatformRefusedError(`Nenhuma rede com o identificador "${slug}". Nada foi gravado.`);
  return row;
}

const day = (at: Date): string => at.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

/**
 * A rede que ainda opera (ADR-0034):
 * - a eliminada, e a que está sendo eliminada, só aparecem na lista e na auditoria da plataforma;
 * - a encerrada (lacrada) só aceita a reativação, que desfaz o lacre (`allowClosed`), e a eliminação;
 * - a que está em encerramento só aceita a exportação final, o lacre e a reativação, que cancela o encerramento
 *   (`allowClosing`): nada grava dado novo nela.
 */
export async function liveTenantBySlug(
  owner: PrismaClient,
  slug: string,
  options: { allowClosed?: boolean; allowClosing?: boolean } = {},
): Promise<TenantRow> {
  const row = await tenantBySlug(owner, slug);
  if (row.purged_at) {
    throw new PlatformRefusedError(
      `A rede "${slug}" foi encerrada e teve os dados eliminados em ${day(row.purged_at)}. Nada foi gravado.`,
    );
  }
  if (row.purge_started_at) {
    throw new PlatformRefusedError(
      `A eliminação da rede "${slug}" começou em ${day(row.purge_started_at)} e não tem volta: termine com ` +
        `tenant-purge --slug ${slug} --confirm ${slug}. Nada foi gravado.`,
    );
  }
  if (row.closed_at && !options.allowClosed) {
    throw new PlatformRefusedError(
      `A rede "${slug}" foi encerrada em ${day(row.closed_at)} (lacre do ADR-0034): só a reativação, que desfaz o ` +
        'lacre, ou a eliminação. Nada foi gravado.',
    );
  }
  if (row.closing_started_at && !row.closed_at && !options.allowClosing) {
    throw new PlatformRefusedError(
      `A rede "${slug}" está em encerramento desde ${day(row.closing_started_at)} (ADR-0034): só a exportação ` +
        'final, o lacre (tenant-close) e a reativação, que cancela o encerramento. Nada foi gravado.',
    );
  }
  return row;
}

export interface CreateTenantOptions {
  readonly operator: string;
  /** Rede de fora do grupo (M15-1): só com as referências do contrato SaaS e dos documentos da LGPD. */
  readonly external?: boolean;
  readonly saasContractRef?: string | null;
  readonly lgpdDocsRef?: string | null;
}

/** Cria uma rede ao lado das que já existem (o `admin:bootstrap` só cria a primeira). */
export async function createTenant(
  owner: PrismaClient,
  plan: BootstrapPlan,
  options: CreateTenantOptions,
  now: Date = new Date(),
): Promise<BootstrapResult> {
  const operator = requireOperator(options.operator);
  const contract = options.saasContractRef?.trim() ?? '';
  const docs = options.lgpdDocsRef?.trim() ?? '';
  if (options.external && (!contract || !docs)) {
    throw new PlatformRefusedError(
      'Rede de fora do grupo só entra com o contrato SaaS e os documentos da LGPD (decisão M15-1): informe ' +
        '--saas-contract e --lgpd-docs. Nada foi gravado.',
    );
  }
  const result = await runBootstrap(owner, plan, now, {
    allowExistingTenants: true,
    external: options.external ? { saasContractRef: contract, lgpdDocsRef: docs } : null,
  });
  await recordPlatformEvent(owner, operator, 'tenant.created', result.tenant.id, {
    slug: result.tenant.slug,
    external: !!options.external,
    saasContractRef: options.external ? contract : null,
    lgpdDocsRef: options.external ? docs : null,
    legalEntities: result.legalEntities.length,
    units: result.units.length,
  });
  return result;
}

/**
 * Suspende a rede: o login é recusado e as sessões abertas caem; as rotinas param (`job_tenant_ids`). A rede em
 * encerramento não é suspensa por aqui: o lacre suspende, e a reativação cancela o encerramento.
 */
export async function suspendTenant(
  owner: PrismaClient,
  input: { slug: string; reason: string; operator: string },
  now: Date = new Date(),
): Promise<{ tenantId: string; sessionsRevoked: number }> {
  const operator = requireOperator(input.operator);
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500)
    throw new PlatformRefusedError('Informe o motivo (de 3 a 500 caracteres).');
  const tenant = await liveTenantBySlug(owner, input.slug);
  if (tenant.status !== 'active') throw new PlatformRefusedError(`A rede "${input.slug}" já está suspensa.`);
  const revoked = await runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => {
    await tx.tenant.update({
      where: { id: tenant.id },
      data: { status: 'inactive', suspendedAt: now, suspendReason: reason },
    });
    // Filtro explícito pela rede (a política do dono lê as sessões de todas as redes para o login).
    const sessions = await tx.session.updateMany({
      where: { tenantId: tenant.id, revokedAt: null },
      data: { revokedAt: now, revokeReason: 'tenant_suspended' },
    });
    return sessions.count;
  });
  await recordPlatformEvent(owner, operator, 'tenant.suspended', tenant.id, {
    slug: input.slug,
    reason,
    sessionsRevoked: revoked,
  });
  return { tenantId: tenant.id, sessionsRevoked: revoked };
}

/**
 * Reativa a rede (ADR-0034):
 * - a suspensa volta a operar;
 * - a que está em encerramento tem o encerramento cancelado: volta ao que era antes (a que estava suspensa volta
 *   suspensa; uma segunda reativação a põe para operar);
 * - a encerrada (lacrada) volta, e o lacre se desfaz. Para encerrar de novo: começar o encerramento, uma exportação
 *   final nova, a entrega e o lacre; o prazo da eliminação conta da nova confirmação.
 *
 * Na rede que estava parada no encerramento, concede os códigos de permissão introduzidos nesse tempo (o seed a pulou),
 * com a trava do seed e com folga de 10 minutos antes do começo; o que o webhook guardou volta às tabelas da agenda
 * pela fila de mensagens, antes de qualquer envio. A rede em eliminação ou eliminada não volta (o banco também recusa).
 * O UPDATE é condicionado ao estado lido, e o registro vai na mesma transação: uma operação simultânea faz nada mudar.
 */
export async function reactivateTenant(
  owner: PrismaClient,
  input: { slug: string; operator: string },
): Promise<{
  tenantId: string;
  unsealed: boolean;
  canceledClosing: boolean;
  restoredSuspension: boolean;
  rolesGranted: number;
}> {
  const operator = requireOperator(input.operator);
  const tenant = await liveTenantBySlug(owner, input.slug, { allowClosed: true, allowClosing: true });
  const closing = tenant.closing_started_at;
  if (tenant.status === 'active' && !closing) throw new PlatformRefusedError(`A rede "${input.slug}" já está ativa.`);
  const unsealed = tenant.closed_at !== null;
  // Cancelar o encerramento (ou desfazer o lacre) de uma rede que estava suspensa a devolve suspensa, com a data e o
  // motivo de antes (C8 da quarta revisão e E2 da quinta: o lacre guarda a suspensão anterior).
  const restoreSuspension = closing !== null && tenant.pre_closing_suspended_at !== null;
  const canceledClosing = closing !== null && !unsealed;
  const rolesGranted = await runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => {
    // A trava do seed: um código introduzido agora entra aqui ou no seed, nunca em nenhum dos dois.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sl:seed-permissions'))`;
    const updated = restoreSuspension
      ? await tx.$executeRaw`
          UPDATE tenants SET status = 'inactive', suspended_at = pre_closing_suspended_at,
            suspend_reason = pre_closing_suspend_reason, pre_closing_suspended_at = NULL,
            pre_closing_suspend_reason = NULL, closing_started_at = NULL, sealing_started_at = NULL, closed_at = NULL,
            closing_export_id = NULL, purge_eligible_at = NULL, updated_at = now()
          WHERE id = ${tenant.id}::uuid AND date_trunc('milliseconds', closing_started_at) = ${closing}
            AND (closed_at IS NULL) = ${!unsealed} AND purge_started_at IS NULL`
      : await tx.$executeRaw`
          UPDATE tenants SET status = 'active', suspended_at = NULL, suspend_reason = NULL, closing_started_at = NULL,
            sealing_started_at = NULL, closed_at = NULL, closing_export_id = NULL, purge_eligible_at = NULL,
            pre_closing_suspended_at = NULL, pre_closing_suspend_reason = NULL, updated_at = now()
          WHERE id = ${tenant.id}::uuid AND status = ${tenant.status}
            AND date_trunc('milliseconds', closing_started_at) IS NOT DISTINCT FROM ${closing}::timestamptz
            AND (closed_at IS NULL) = ${!unsealed} AND purge_started_at IS NULL`;
    if (updated !== 1) throw new PlatformRefusedError(`A rede "${input.slug}" mudou ao mesmo tempo. Nada foi gravado.`);
    // A rede suspensa também recebe os códigos (o seed só pula a rede em encerramento ou lacrada).
    const granted = closing
      ? await grantCodesIntroducedSince(tx, tenant.id, new Date(closing.getTime() - 10 * 60_000))
      : 0;
    // As categorias e as contas contábeis que o sistema ganhou enquanto a rede estava parada (ADR-0058).
    await seedFinanceSystemCategories(tx, tenant.id);
    await seedAccounting(tx, tenant.id);
    await tx.platformEvent.create({
      data: {
        operator,
        action: 'tenant.reactivated',
        tenantId: tenant.id,
        details: {
          slug: input.slug,
          unsealed,
          canceledClosing,
          restoredSuspension: restoreSuspension,
          rolesGranted: granted,
        },
      },
    });
    return granted;
  });
  return { tenantId: tenant.id, unsealed, canceledClosing, restoredSuspension: restoreSuspension, rolesGranted };
}

export interface TenantSummary {
  slug: string;
  name: string;
  status: string;
  external: boolean;
  suspendedAt: Date | null;
  units: number;
  activeUsers: number;
  people: number;
  /** Pedido de exportação esperando a geração (ADR-0027): o código para `tenant-export --request`. */
  exportRequestId: string | null;
  /** Endereços da rede (M15d, ADR-0029). */
  domains: string[];
  /** Limites (M15e, ADR-0031); nulo = sem limite. */
  maxUnits: number | null;
  maxActiveUsers: number | null;
  /** Encerramento: começado, lacrando, lacrado, eliminação começada e terminada (ADR-0034). */
  closingStartedAt: Date | null;
  sealingStartedAt: Date | null;
  closedAt: Date | null;
  purgeStartedAt: Date | null;
  purgedAt: Date | null;
  /** (D11 da quinta revisão) O guardado do WhatsApp que falhou na reativação: as oposições e os que pararam. */
  heldFailing: { optOuts: number; stopped: number };
}

/** As redes com o uso em números (unidades, usuários ativos, pessoas cadastradas), sem nenhum dado de negócio. */
export async function listTenants(owner: PrismaClient, operator: string): Promise<TenantSummary[]> {
  const who = requireOperator(operator);
  const tenants = await owner.$queryRaw<
    {
      id: string;
      slug: string;
      name: string;
      status: string;
      external: boolean;
      suspended_at: Date | null;
      max_units: number | null;
      max_active_users: number | null;
      closing_started_at: Date | null;
      sealing_started_at: Date | null;
      closed_at: Date | null;
      purge_started_at: Date | null;
      purged_at: Date | null;
    }[]
  >`SELECT id, slug, name, status, external, suspended_at, max_units, max_active_users, closing_started_at,
           sealing_started_at, closed_at, purge_started_at, purged_at
    FROM tenants ORDER BY slug`;
  const out: TenantSummary[] = [];
  for (const t of tenants) {
    const counts = await runInTenantTransaction(owner, { tenantId: t.id }, async (tx) => ({
      // Filtro explícito pela rede: o papel dono tem políticas próprias (consulta do login) que alcançam todas.
      units: await tx.unit.count({ where: { tenantId: t.id, status: 'active' } }),
      activeUsers: await tx.user.count({ where: { tenantId: t.id, status: 'active' } }),
      people: await tx.patient.count({ where: { tenantId: t.id } }),
      exportRequestId:
        (
          await tx.tenantExport.findFirst({
            where: { tenantId: t.id, status: 'requested' },
            select: { id: true },
          })
        )?.id ?? null,
      domains: (await tx.tenantDomain.findMany({ where: { tenantId: t.id }, orderBy: { hostname: 'asc' } })).map(
        (d) => d.hostname,
      ),
      heldFailing: {
        // A oposição que falhou continua sendo tentada e segura a fila de mensagens da rede reativada.
        optOuts: await tx.heldMessageEvent.count({
          where: { tenantId: t.id, reply: 'opt_out', attempts: { gt: 0 } },
        }),
        stopped: await tx.heldMessageEvent.count({
          where: { tenantId: t.id, attempts: { gte: 5 }, OR: [{ reply: null }, { reply: { not: 'opt_out' } }] },
        }),
      },
    }));
    out.push({
      slug: t.slug,
      name: t.name,
      status: t.status,
      external: t.external,
      suspendedAt: t.suspended_at,
      maxUnits: t.max_units,
      maxActiveUsers: t.max_active_users,
      closingStartedAt: t.closing_started_at,
      sealingStartedAt: t.sealing_started_at,
      closedAt: t.closed_at,
      purgeStartedAt: t.purge_started_at,
      purgedAt: t.purged_at,
      ...counts,
    });
  }
  await recordPlatformEvent(owner, who, 'tenants.listed', null, { tenants: out.length });
  return out;
}

/**
 * Endereços da rede (M15d, ADR-0029): o domínio apontado para o servidor mostra a marca dela no login. Um domínio é de
 * uma rede só; o nome segue a regra do `normalizeHostname` (sem porta, sem IP, sem curinga).
 */
export async function setTenantDomain(
  owner: PrismaClient,
  input: { slug: string; hostname: string; operator: string; remove?: boolean },
): Promise<{ tenantId: string; hostname: string }> {
  const operator = requireOperator(input.operator);
  const hostname = normalizeHostname(input.hostname);
  if (!hostname) throw new PlatformRefusedError(`Endereço inválido: "${input.hostname}". Nada foi gravado.`);
  const tenant = await liveTenantBySlug(owner, input.slug);
  const [taken] = await owner.$queryRaw<{ tenant_id: string }[]>`
    SELECT tenant_id FROM tenant_domains WHERE hostname = ${hostname}`;
  if (input.remove) {
    if (taken?.tenant_id !== tenant.id) {
      throw new PlatformRefusedError(`A rede "${input.slug}" não tem o endereço ${hostname}. Nada foi gravado.`);
    }
    await runInTenantTransaction(owner, { tenantId: tenant.id }, (tx) =>
      tx.tenantDomain.delete({ where: { hostname } }),
    );
    await recordPlatformEvent(owner, operator, 'tenant.domain_removed', tenant.id, { slug: input.slug, hostname });
    return { tenantId: tenant.id, hostname };
  }
  if (taken) {
    throw new PlatformRefusedError(
      taken.tenant_id === tenant.id
        ? `A rede "${input.slug}" já tem o endereço ${hostname}.`
        : `O endereço ${hostname} já é de outra rede. Nada foi gravado.`,
    );
  }
  await runInTenantTransaction(owner, { tenantId: tenant.id }, (tx) =>
    tx.tenantDomain.create({ data: { tenantId: tenant.id, hostname } }),
  );
  await recordPlatformEvent(owner, operator, 'tenant.domain_added', tenant.id, { slug: input.slug, hostname });
  return { tenantId: tenant.id, hostname };
}

const LIMIT_RANGES = { units: [1, 10_000], users: [1, 100_000] } as const;

/**
 * Limites operacionais da rede (M15e, ADR-0031): `null` tira o limite; ausente mantém o atual. Um limite abaixo do uso
 * de hoje é aceito (não tira o acesso de ninguém, só barra o próximo) e volta marcado em `overUnits` e `overUsers`.
 */
export async function setTenantLimits(
  owner: PrismaClient,
  input: { slug: string; operator: string; units?: number | null; users?: number | null },
): Promise<{
  tenantId: string;
  maxUnits: number | null;
  maxActiveUsers: number | null;
  activeUnits: number;
  activeUsers: number;
  overUnits: boolean;
  overUsers: boolean;
}> {
  const operator = requireOperator(input.operator);
  if (input.units === undefined && input.users === undefined) {
    throw new PlatformRefusedError('Informe --units e/ou --users (um número ou none). Nada foi gravado.');
  }
  for (const [key, value] of [
    ['units', input.units],
    ['users', input.users],
  ] as const) {
    const [min, max] = LIMIT_RANGES[key];
    if (value !== undefined && value !== null && (!Number.isInteger(value) || value < min || value > max)) {
      throw new PlatformRefusedError(`--${key}: de ${min} a ${max}, ou none. Nada foi gravado.`);
    }
  }
  const tenant = await liveTenantBySlug(owner, input.slug);
  const result = await runInTenantTransaction(owner, { tenantId: tenant.id }, async (tx) => {
    const [before] = await tx.$queryRaw<{ max_units: number | null; max_active_users: number | null }[]>`
      SELECT max_units, max_active_users FROM tenants WHERE id = ${tenant.id}::uuid FOR NO KEY UPDATE`;
    const maxUnits = input.units === undefined ? (before?.max_units ?? null) : input.units;
    const maxActiveUsers = input.users === undefined ? (before?.max_active_users ?? null) : input.users;
    await tx.tenant.update({ where: { id: tenant.id }, data: { maxUnits, maxActiveUsers } });
    // Filtro explícito pela rede: o papel dono tem políticas próprias (consulta do login) que alcançam todas.
    const activeUnits = await tx.unit.count({ where: { tenantId: tenant.id, status: 'active' } });
    const activeUsers = await tx.user.count({ where: { tenantId: tenant.id, status: 'active' } });
    return {
      before: { units: before?.max_units ?? null, users: before?.max_active_users ?? null },
      maxUnits,
      maxActiveUsers,
      activeUnits,
      activeUsers,
    };
  });
  await recordPlatformEvent(owner, operator, 'tenant.limits_updated', tenant.id, {
    slug: input.slug,
    before: result.before,
    after: { units: result.maxUnits, users: result.maxActiveUsers },
  });
  return {
    tenantId: tenant.id,
    maxUnits: result.maxUnits,
    maxActiveUsers: result.maxActiveUsers,
    activeUnits: result.activeUnits,
    activeUsers: result.activeUsers,
    overUnits: result.maxUnits !== null && result.activeUnits > result.maxUnits,
    overUsers: result.maxActiveUsers !== null && result.activeUsers > result.maxActiveUsers,
  };
}
