import { Injectable } from '@nestjs/common';
import {
  PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS,
  type PurchaseSuggestionList,
  type PurchaseSuggestionQueryParsed,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { dateColumn, todayIn } from '../stock/stock-views.js';

interface Row {
  vaccineId: string;
  vaccineName: string;
  used: number;
  free: number;
  scheduled: number;
  pending: number;
  minimum: number;
  orders: number;
  incoming: number;
}

/**
 * Sugestão de compra (M14b, decisão M14-2), sem IA: por vacina, a necessidade da cobertura pelo consumo médio de 90 dias,
 * mais o agendado, o vendido sem agendamento e o mínimo, menos o disponível, os pedidos em aberto e as transferências
 * a chegar. Só leitura: o rascunho do pedido é criado pela tela, com a rota de pedidos de sempre.
 */
@Injectable()
export class PurchaseSuggestionsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth, query: PurchaseSuggestionQueryParsed): Promise<PurchaseSuggestionList> {
    const unit = auth.units.find((u) => u.id === query.unitId);
    if (!unit || !hasAt(auth.grants, unit.id, 'purchases.write')) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você faz pedidos de compra' }],
      });
    }
    const now = this.clock.now();
    const today = dateColumn(todayIn(unit.timezone, now));
    const until = new Date(now.getTime() + query.coverageDays * 86_400_000);
    const since = new Date(now.getTime() - PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS * 86_400_000);
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<Row[]>`
        WITH used AS (
          SELECT p.vaccine_id, sum(-m.on_hand_delta)::int AS n
            FROM stock_movements m
            JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
            JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
           WHERE m.unit_id = ${unit.id}::uuid AND m.kind = 'consume' AND m.recorded_at >= ${since}
           GROUP BY 1),
        stock AS (
          SELECT p.vaccine_id, sum(b.on_hand - b.blocked)::int AS n
            FROM stock_balances b
            JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
            JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
           WHERE b.unit_id = ${unit.id}::uuid AND l.expires_on >= ${today}
           GROUP BY 1),
        sched AS (
          SELECT i.vaccine_id, count(*)::int AS n
            FROM appointment_items i
            JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
           WHERE a.unit_id = ${unit.id}::uuid AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service') AND i.status = 'open'
             AND a.starts_at < ${until}
           GROUP BY 1),
        pend AS (
          SELECT e.vaccine_id, count(*)::int AS n
            FROM dose_entitlements e
           WHERE e.sold_unit_id = ${unit.id}::uuid AND e.status = 'pending'
           GROUP BY 1),
        mins AS (SELECT vaccine_id, min_doses AS n FROM stock_minimums WHERE unit_id = ${unit.id}::uuid),
        received AS (
          SELECT ri.order_item_id, sum(ri.doses)::int AS n
            FROM stock_receipt_items ri
            JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
           WHERE ri.order_item_id IS NOT NULL AND r.reversed_at IS NULL
           GROUP BY 1),
        orders AS (
          SELECT p.vaccine_id, sum(greatest(oi.doses - coalesce(rc.n, 0), 0))::int AS n
            FROM purchase_order_items oi
            JOIN purchase_orders o ON o.tenant_id = oi.tenant_id AND o.id = oi.order_id
            JOIN vaccine_products p ON p.tenant_id = oi.tenant_id AND p.id = oi.product_id
            LEFT JOIN received rc ON rc.order_item_id = oi.id
           WHERE o.unit_id = ${unit.id}::uuid AND o.status IN ('submitted', 'approved', 'sent', 'partially_received')
           GROUP BY 1),
        incoming AS (
          SELECT p.vaccine_id, sum(tl.doses_sent)::int AS n
            FROM stock_transfer_lines tl
            JOIN stock_transfers t ON t.tenant_id = tl.tenant_id AND t.id = tl.transfer_id
            JOIN stock_lots l ON l.tenant_id = tl.tenant_id AND l.id = tl.lot_id
            JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
           WHERE t.to_unit_id = ${unit.id}::uuid AND t.status = 'in_transit'
           GROUP BY 1)
        SELECT v.id AS "vaccineId", v.name AS "vaccineName",
               coalesce(used.n, 0) AS used, coalesce(stock.n, 0) AS free, coalesce(sched.n, 0) AS scheduled,
               coalesce(pend.n, 0) AS pending, coalesce(mins.n, 0) AS minimum, coalesce(orders.n, 0) AS orders,
               coalesce(incoming.n, 0) AS incoming
          FROM vaccines v
          LEFT JOIN used ON used.vaccine_id = v.id
          LEFT JOIN stock ON stock.vaccine_id = v.id
          LEFT JOIN sched ON sched.vaccine_id = v.id
          LEFT JOIN pend ON pend.vaccine_id = v.id
          LEFT JOIN mins ON mins.vaccine_id = v.id
          LEFT JOIN orders ON orders.vaccine_id = v.id
          LEFT JOIN incoming ON incoming.vaccine_id = v.id
         WHERE v.status = 'active'
           AND (used.n > 0 OR stock.n > 0 OR sched.n > 0 OR pend.n > 0 OR mins.n > 0 OR orders.n > 0 OR incoming.n > 0)
         ORDER BY v.name, v.id`;
      const products = await tx.vaccineProduct.findMany({
        where: { vaccineId: { in: rows.map((r) => r.vaccineId) }, status: 'active' },
        select: {
          id: true,
          vaccineId: true,
          tradeName: true,
          manufacturer: true,
          dosesPerVial: true,
          vialsPerPack: true,
        },
        orderBy: [{ tradeName: 'asc' }, { id: 'asc' }],
      });
      const items = rows.map((r) => {
        const coverageNeed = Math.ceil((r.used / PURCHASE_SUGGESTION_USAGE_WINDOW_DAYS) * query.coverageDays);
        const suggestedDoses = Math.max(
          0,
          coverageNeed + r.scheduled + r.pending + r.minimum - r.free - r.orders - r.incoming,
        );
        return {
          vaccineId: r.vaccineId,
          vaccineName: r.vaccineName,
          usedLast90Days: r.used,
          coverageNeed,
          scheduled: r.scheduled,
          pendingDoses: r.pending,
          minimum: r.minimum,
          available: Math.max(0, r.free),
          openOrders: r.orders,
          incomingTransfers: r.incoming,
          suggestedDoses,
          products: products
            .filter((p) => p.vaccineId === r.vaccineId)
            .map((p) => {
              const dosesPerPack = p.dosesPerVial * p.vialsPerPack;
              return {
                id: p.id,
                tradeName: p.tradeName,
                manufacturer: p.manufacturer,
                dosesPerPack,
                suggestedPacks: Math.ceil(suggestedDoses / dosesPerPack),
              };
            }),
        };
      });
      items.sort((a, b) => b.suggestedDoses - a.suggestedDoses || a.vaccineName.localeCompare(b.vaccineName));
      return { coverageDays: query.coverageDays, items };
    });
  }
}
