import type { TenantTransactionClient } from './tenant-transaction.js';

/**
 * (M15a, ADR-0026) A rede continua ativa, dentro desta transação? As rotinas, as filas e as cargas em segundo plano
 * leem a lista de redes (ou recebem a sessão) no começo e trabalham por minutos: antes de começar o trabalho de uma
 * rede, elas conferem de novo, e a rede suspensa no meio não recebe trabalho novo.
 *
 * `FOR SHARE`: a suspensão (o UPDATE da linha da rede) espera esta transação terminar, ou esta já enxerga a rede
 * suspensa. O `sl_app` vê só a própria rede (RLS `tenant_isolation`, com o `app.tenant_id` da transação).
 */
export async function tenantStillActive(tx: TenantTransactionClient, tenantId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: number }[]>`
    SELECT 1 AS ok FROM tenants WHERE id = ${tenantId}::uuid AND status = 'active' FOR SHARE`;
  return rows.length > 0;
}

/** A rede foi suspensa no meio do trabalho: quem chama desfaz a reserva e não grava resultado nenhum. */
export class TenantInactiveError extends Error {
  override readonly name = 'TenantInactiveError';
  constructor() {
    super('A rede foi suspensa no meio do trabalho.');
  }
}
