import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/**
 * (0.57.0, ADR-0045) Leituras do cadastro pendente que a central de alertas, as rotinas e a conferência do razão
 * compartilham. Só leem (o RLS limita à rede da transação).
 */

/**
 * Trava o cadastro pendente até o fim da transação. O sl_app não tem UPDATE na tabela (as doses só mudam pelo razão,
 * pelo gatilho do dono), então não cabe `FOR UPDATE`: quem lança no razão do pendente (completar, inventário) toma esta
 * trava antes de ler as doses restantes. A CHECK das doses restantes segue como última barreira.
 */
export async function lockPendingItem(tx: TenantTransactionClient, tenantId: string, itemId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:stock-pending:${tenantId}:${itemId}`}))`;
}

/** As doses com cadastro pendente por unidade × vacina (só os registros abertos). */
export async function pendingDosesByVaccine(
  tx: TenantTransactionClient,
  unitIds: readonly string[],
): Promise<{ unitId: string; vaccineId: string; vaccineName: string; doses: number; items: number }[]> {
  if (unitIds.length === 0) return [];
  return tx.$queryRaw<{ unitId: string; vaccineId: string; vaccineName: string; doses: number; items: number }[]>`
    SELECT i.unit_id::text AS "unitId", i.vaccine_id::text AS "vaccineId", v.name AS "vaccineName",
           sum(i.doses_remaining)::int AS doses, count(*)::int AS items
      FROM stock_pending_items i
      JOIN vaccines v ON v.tenant_id = i.tenant_id AND v.id = i.vaccine_id
     WHERE i.unit_id = ANY(${[...unitIds]}::uuid[]) AND i.doses_remaining > 0
     GROUP BY i.unit_id, i.vaccine_id, v.name
     ORDER BY v.name, i.unit_id`;
}

/**
 * Registros pendentes cujas doses restantes não batem com a soma do razão do pendente (a mesma conferência do
 * `stock_ledger_divergences()` para os lotes). Sem `unitIds`, a rede inteira.
 */
export async function pendingLedgerDivergences(
  tx: TenantTransactionClient,
  unitIds?: readonly string[],
): Promise<{ unitId: string; itemId: string }[]> {
  const rows = await tx.$queryRaw<{ unitId: string; itemId: string }[]>`
    SELECT i.unit_id::text AS "unitId", i.id::text AS "itemId"
      FROM stock_pending_items i
      LEFT JOIN (SELECT tenant_id, pending_item_id, sum(doses_delta) AS doses
                   FROM stock_pending_movements GROUP BY tenant_id, pending_item_id) m
        ON m.tenant_id = i.tenant_id AND m.pending_item_id = i.id
     WHERE i.doses_remaining <> coalesce(m.doses, 0)
     ORDER BY i.unit_id, i.id`;
  if (!unitIds) return rows;
  const wanted = new Set(unitIds);
  return rows.filter((r) => wanted.has(r.unitId));
}
