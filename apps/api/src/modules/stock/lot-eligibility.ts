import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { sql } from '../../core/tenancy/sql.js';

// As consultas de agenda e aplicação usam l (stock_lots) e p (vaccine_products).
// Mesma abrangência do recolhimento de activeRecallOf, inclusive por fabricante.
export const lotUnderRecall = sql`EXISTS (
    SELECT 1 FROM stock_recalls r
     WHERE r.tenant_id = l.tenant_id AND r.active AND r.lot_number = l.lot_number
       AND (r.vaccine_id = p.vaccine_id OR lower(r.manufacturer) = lower(p.manufacturer)))`;

// Uma sobra vencida não é uma dose apta. Só a perda conferida ou o inventário
// pode fechar esse frasco. Descontamos a sobra na seleção, sem alterar o físico.
export const expiredVialDoses = (now?: Date) => sql`LEFT JOIN LATERAL (
    SELECT coalesce(sum(o.doses_per_vial - o.doses_used), 0)::int AS doses
      FROM stock_open_vials o
     WHERE o.tenant_id = b.tenant_id AND o.unit_id = b.unit_id AND o.lot_id = b.lot_id
       AND o.status = 'open' AND o.expires_at <= ${now ?? sql`now()`}) vencido ON true`;

/** Uma leitura por conjunto de unidades. Não lança perda e não altera o livro-razão. */
export async function expiredDosesByLot(tx: TenantTransactionClient, unitIds: readonly string[], now: Date) {
  const rows = await tx.stockOpenVial.groupBy({
    by: ['unitId', 'lotId'],
    where: { unitId: { in: [...unitIds] }, status: 'open', expiresAt: { lte: now } },
    _sum: { dosesPerVial: true, dosesUsed: true },
  });
  const doses = new Map(
    rows.map((r) => [r.unitId + ':' + r.lotId, (r._sum.dosesPerVial ?? 0) - (r._sum.dosesUsed ?? 0)]),
  );
  return (unitId: string, lotId: string) => doses.get(unitId + ':' + lotId) ?? 0;
}
