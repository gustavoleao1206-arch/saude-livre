import { type LimitUsage, TENANT_LIMIT_NEAR_RATIO, type TenantLimits } from '@sl/contracts';
import { ProblemException } from '../errors/problem.exception.js';
import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';

/**
 * Limites operacionais por rede (M15e, ADR-0031): unidades ativas e usuários ativos, gravados pela equipe da
 * plataforma (`platform tenant-limits`), sem cobrança. Nulo = sem limite.
 *
 * Criar ou reativar além do limite é recusado. A conferência trava a linha da rede (`FOR NO KEY UPDATE`): duas
 * criações simultâneas não passam juntas do limite. Desativar, desligar ou baixar o limite nunca tira o acesso de
 * ninguém: o limite só barra o próximo.
 */

const usage = (active: number, max: number | null): LimitUsage => ({
  active,
  max,
  remaining: max === null ? null : Math.max(0, max - active),
  near: max !== null && active >= Math.ceil(max * TENANT_LIMIT_NEAR_RATIO),
});

async function limitsRow(tx: TenantTransactionClient, tenantId: string, lock: boolean) {
  const rows = lock
    ? await tx.$queryRaw<{ max_units: number | null; max_active_users: number | null }[]>`
        SELECT max_units, max_active_users FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`
    : await tx.$queryRaw<{ max_units: number | null; max_active_users: number | null }[]>`
        SELECT max_units, max_active_users FROM tenants WHERE id = ${tenantId}::uuid`;
  return rows[0] ?? { max_units: null, max_active_users: null };
}

/** O uso e os limites da rede (o aviso `near` a partir de 80% do limite). */
export async function tenantLimits(tx: TenantTransactionClient, tenantId: string): Promise<TenantLimits> {
  const row = await limitsRow(tx, tenantId, false);
  // Em sequência: a transação usa uma conexão só.
  const units = await tx.unit.count({ where: { tenantId, status: 'active' } });
  const users = await tx.user.count({ where: { tenantId, status: 'active' } });
  return { units: usage(units, row.max_units), activeUsers: usage(users, row.max_active_users) };
}

/** Antes de criar ou reativar uma unidade (na mesma transação, que fica com a linha da rede travada). */
export async function assertUnitCapacity(tx: TenantTransactionClient, tenantId: string): Promise<void> {
  const row = await limitsRow(tx, tenantId, true);
  if (row.max_units === null) return;
  const active = await tx.unit.count({ where: { tenantId, status: 'active' } });
  if (active >= row.max_units) {
    throw new ProblemException('tenant.unit_limit_reached', {
      detail: `A rede tem ${active} de ${row.max_units} unidades ativas.`,
    });
  }
}

/** Antes de criar ou reativar um usuário (na mesma transação, que fica com a linha da rede travada). */
export async function assertUserCapacity(tx: TenantTransactionClient, tenantId: string): Promise<void> {
  const row = await limitsRow(tx, tenantId, true);
  if (row.max_active_users === null) return;
  const active = await tx.user.count({ where: { tenantId, status: 'active' } });
  if (active >= row.max_active_users) {
    throw new ProblemException('tenant.user_limit_reached', {
      detail: `A rede tem ${active} de ${row.max_active_users} usuários ativos.`,
    });
  }
}
