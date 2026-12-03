import type { TenantTransactionClient } from './tenant-transaction.js';

/**
 * (M15a, ADR-0026 e ADR-0034) A rede continua OPERANDO, dentro desta transação? Ativa e fora do encerramento: a rede
 * em encerramento (`closing_started_at`) não recebe dado novo de rotina, fila nem carga, desde o começo do
 * encerramento. As rotinas, as filas e as cargas em segundo plano leem a lista de redes (ou recebem a sessão) no começo
 * e trabalham por minutos: antes de começar o trabalho de uma rede, e antes de cada chamada externa, conferem de novo.
 *
 * `FOR SHARE`: a suspensão e o começo do encerramento (o UPDATE da linha da rede) esperam esta transação terminar, ou
 * esta já enxerga a rede parada. O `sl_app` vê só a própria rede (RLS `tenant_isolation`, com o `app.tenant_id`).
 */
export async function tenantStillActive(tx: TenantTransactionClient, tenantId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: number }[]>`
    SELECT 1 AS ok FROM tenants
    WHERE id = ${tenantId}::uuid AND status = 'active' AND closing_started_at IS NULL FOR SHARE`;
  return rows.length > 0;
}

/** A rede foi suspensa (ou entrou em encerramento) no meio do trabalho: quem chama desfaz a reserva e não grava nada. */
export class TenantInactiveError extends Error {
  override readonly name = 'TenantInactiveError';
  constructor() {
    super('A rede foi suspensa no meio do trabalho.');
  }
}

/** A fase da rede no ciclo de vida (ADR-0034), pelas colunas de `tenants`. */
export type TenantPhase = 'active' | 'suspended' | 'closing' | 'closed' | 'purging' | 'purged';

export interface TenantLifecycleRow {
  readonly status: string;
  readonly closingStartedAt: Date | null;
  readonly closedAt: Date | null;
  readonly purgeStartedAt: Date | null;
  readonly purgedAt: Date | null;
}

export function tenantPhase(row: TenantLifecycleRow): TenantPhase {
  if (row.purgedAt) return 'purged';
  if (row.purgeStartedAt) return 'purging';
  if (row.closedAt) return 'closed';
  if (row.closingStartedAt) return 'closing';
  return row.status === 'active' ? 'active' : 'suspended';
}

/** Congelada: em encerramento, lacrada, em eliminação ou eliminada. Nada grava dado novo da rede. */
export const isFrozen = (phase: TenantPhase): boolean => phase !== 'active' && phase !== 'suspended';
