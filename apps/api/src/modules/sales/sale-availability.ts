import {
  addDays,
  instantOf,
  localDateTimeOf,
  type SaleContext,
  splitDoses,
  STOCK_EVALUATED_BLOCK_ORIGINS,
} from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { expiredVialDoses, lotUnderRecall } from '../stock/lot-eligibility.js';
import type { SaleRow } from './sale-views.js';

type VaccineStock = SaleContext['vaccines'][number];
export type SaleDay = ReturnType<typeof saleDay>;

export function saleDay(unitId: string, timezone: string, now: Date) {
  const today = localDateTimeOf(now, timezone).date;
  return {
    unitId,
    today,
    now,
    from: instantOf(today, '00:00', timezone),
    next: instantOf(addDays(today, 1), '00:00', timezone),
  };
}

interface LotBalance {
  productId: string;
  vaccineId: string;
  onHand: number;
  reserved: number;
  blocked: number;
  sanitary: number;
  expired: boolean;
  expiredVialDoses: number;
  recalled: boolean;
  ownReserved: number;
}

/** Mesma partição da Central. Recolhimento ativo impede até um lote ainda sem bloqueio lançado. */
export function saleLotSplit(balance: LotBalance) {
  const split = splitDoses(balance);
  if (balance.recalled) {
    return {
      reserved: 0,
      available: 0,
      expired: split.expired,
      blocked: 0,
      quarantine: 0,
      recalled: balance.onHand - split.expired,
      ownReserved: 0,
    };
  }
  const quarantine = Math.min(split.quarantine, balance.sanitary);
  // A reserva só conta se o lote puder atender na sala, inclusive após vencimento de um frasco aberto.
  const usable = Math.max(0, balance.onHand - balance.blocked - balance.expiredVialDoses);
  return {
    reserved: split.reserved,
    available: split.available,
    expired: split.expired,
    quarantine,
    blocked: split.quarantine - quarantine,
    recalled: 0,
    ownReserved: Math.min(split.reserved, balance.ownReserved, usable),
  };
}

/**
 * Doses dos lotes da unidade e reservas já abatidas. Na leitura, conta apenas as da chegada da pessoa,
 * ainda sem direito. Na confirmação, apenas as atribuídas aos novos direitos imediatos desta transação.
 * Lote, custo, paciente e reserva de outra pessoa não saem da projeção.
 */
async function balances(
  tx: TenantTransactionClient,
  day: SaleDay,
  vaccineIds: string[] | null,
  personId: string | null,
  saleItemIds: string[] | null,
) {
  const { unitId, from, next, now, today } = day;
  return tx.$queryRaw<LotBalance[]>`
    SELECT p.vaccine_id AS "vaccineId", p.id AS "productId", b.on_hand AS "onHand", b.reserved, b.blocked,
           l.expires_on < ${today}::date AS expired, vencido.doses AS "expiredVialDoses", ${lotUnderRecall} AS recalled,
           (SELECT coalesce(sum(sb.doses_remaining), 0)::int
              FROM stock_blocks sb
             WHERE sb.tenant_id = b.tenant_id AND sb.unit_id = b.unit_id AND sb.lot_id = b.lot_id
               AND sb.ended_at IS NULL AND sb.origin = ANY (${[...STOCK_EVALUATED_BLOCK_ORIGINS]}::text[])) AS sanitary,
           (SELECT count(*)::int
              FROM appointment_reservations r
              JOIN appointment_items i ON i.tenant_id = r.tenant_id AND i.id = r.item_id
              JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
              LEFT JOIN dose_entitlements e ON e.tenant_id = i.tenant_id AND e.id = i.entitlement_id
             WHERE r.tenant_id = b.tenant_id AND r.unit_id = b.unit_id AND r.lot_id = b.lot_id AND r.ended_at IS NULL
               AND i.status = 'open' AND i.vaccine_id = p.vaccine_id AND a.unit_id = b.unit_id
               AND a.status IN ('arrived','in_service') AND a.starts_at >= ${from} AND a.starts_at < ${next}
               AND ((a.patient_id = ${personId}::uuid AND i.entitlement_id IS NULL)
                    OR (e.sale_item_id = ANY (${saleItemIds}::uuid[]) AND e.intent = 'immediate'))) AS "ownReserved"
      FROM stock_balances b
      JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
      JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
      ${expiredVialDoses(now)}
     WHERE b.unit_id = ${unitId}::uuid AND b.on_hand > 0
       AND (${vaccineIds}::uuid[] IS NULL OR p.vaccine_id = ANY (${vaccineIds}::uuid[]))`;
}

/**
 * A intenção vale no dia da confirmação (ou da inclusão pela troca). Reserva efetiva, remarcação
 * para outro dia, aplicação e cancelamento tiram a dose da previsão. Não altera o razão.
 */
async function promises(
  tx: TenantTransactionClient,
  { unitId, from, next }: SaleDay,
  vaccineIds: string[] | null,
  excluding: string[] | null,
) {
  const rows = await tx.$queryRaw<{ vaccineId: string; doses: number }[]>`
    SELECT e.vaccine_id AS "vaccineId", count(*)::int AS doses
      FROM dose_entitlements e
      JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
      JOIN sale_items si ON si.tenant_id = e.tenant_id AND si.id = e.sale_item_id
     WHERE e.sold_unit_id = ${unitId}::uuid AND e.intent = 'immediate' AND s.status = 'confirmed'
       AND ((s.confirmed_at >= ${from} AND s.confirmed_at < ${next})
            OR (si.created_at > s.confirmed_at AND si.created_at >= ${from} AND si.created_at < ${next}))
       AND (${vaccineIds}::uuid[] IS NULL OR e.vaccine_id = ANY (${vaccineIds}::uuid[]))
       AND (${excluding}::uuid[] IS NULL OR e.sale_item_id <> ALL (${excluding}::uuid[]))
       AND NOT EXISTS (SELECT 1 FROM vaccine_applications v
                        WHERE v.tenant_id = e.tenant_id AND v.entitlement_id = e.id AND v.reversed_at IS NULL)
       AND (e.status = 'pending' OR (e.status = 'scheduled' AND EXISTS (
             SELECT 1 FROM appointment_items i JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
              WHERE i.tenant_id = e.tenant_id AND i.entitlement_id = e.id AND i.status = 'open'
                AND a.unit_id = e.sold_unit_id AND a.starts_at >= ${from} AND a.starts_at < ${next})))
     GROUP BY e.vaccine_id`;
  return new Map(rows.map((row) => [row.vaccineId, row.doses]));
}

/** Saldo para uma nova oferta sem beneficiário. Não expõe produtos, reservas ou saldos de outras unidades. */
export async function saleFreeDoses(tx: TenantTransactionClient, day: SaleDay) {
  const lots = await balances(tx, day, null, null, null);
  const committed = await promises(tx, day, null, null);
  const free = new Map<string, number>();
  for (const lot of lots) {
    free.set(lot.vaccineId, (free.get(lot.vaccineId) ?? 0) + saleLotSplit(lot).available);
  }
  for (const [id, doses] of committed) free.set(id, Math.max(0, (free.get(id) ?? 0) - doses));
  return free;
}

/** Leituras por conjunto, sem consulta individual por vacina ou apresentação. */
export async function saleStock(
  tx: TenantTransactionClient,
  day: SaleDay,
  personId: string | null,
): Promise<VaccineStock[]> {
  const { unitId } = day;
  const lots = await balances(tx, day, null, personId, null);
  const open = await promises(tx, day, null, null);
  const catalog = await tx.vaccine.findMany({
    where: { status: 'active' },
    select: {
      id: true,
      name: true,
      products: {
        select: { id: true, tradeName: true, manufacturer: true, status: true, gtin: true },
        orderBy: { tradeName: 'asc' },
      },
    },
    orderBy: { nameKey: 'asc' },
  });
  const pending = await tx.stockPendingItem.groupBy({
    by: ['vaccineId'],
    where: { unitId, dosesRemaining: { gt: 0 } },
    _sum: { dosesRemaining: true },
  });
  const transit = await tx.$queryRaw<{ vaccineId: string; doses: number }[]>`
      SELECT p.vaccine_id AS "vaccineId", sum(tl.doses_sent - coalesce(tl.doses_received, 0))::int AS doses
        FROM stock_transfers t
        JOIN stock_transfer_lines tl ON tl.tenant_id = t.tenant_id AND tl.transfer_id = t.id
        JOIN stock_lots l ON l.tenant_id = tl.tenant_id AND l.id = tl.lot_id
        JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
       WHERE t.to_unit_id = ${unitId}::uuid AND t.status = 'in_transit'
       GROUP BY p.vaccine_id`;
  const waiting = new Map(pending.map((r) => [r.vaccineId, r._sum.dosesRemaining ?? 0]));
  const inbound = new Map(transit.map((r) => [r.vaccineId, r.doses]));
  const stock = new Map<string, VaccineStock>();
  const byProduct = new Map<string, number>();
  for (const vaccine of catalog) {
    const incomplete = waiting.get(vaccine.id) ?? 0;
    stock.set(vaccine.id, {
      vaccineId: vaccine.id,
      vaccineName: vaccine.name,
      physical: incomplete,
      pending: incomplete,
      inTransit: inbound.get(vaccine.id) ?? 0,
      promised: open.get(vaccine.id) ?? 0,
      ownReserved: 0,
      available: 0,
      reserved: 0,
      expired: 0,
      blocked: 0,
      quarantine: 0,
      recalled: 0,
      products: [],
    });
  }
  for (const lot of lots) {
    const summary = stock.get(lot.vaccineId);
    if (!summary) continue;
    const split = saleLotSplit(lot);
    summary.physical += lot.onHand;
    for (const key of [
      'available',
      'reserved',
      'expired',
      'blocked',
      'quarantine',
      'recalled',
      'ownReserved',
    ] as const) {
      summary[key] += split[key];
    }
    byProduct.set(lot.productId, (byProduct.get(lot.productId) ?? 0) + split.available);
  }
  for (const vaccine of catalog) {
    stock.get(vaccine.id)!.products = vaccine.products
      .filter((p) => p.status === 'active' || byProduct.has(p.id))
      .map((p) => ({
        id: p.id,
        name: `${p.tradeName} · ${p.manufacturer}`,
        gtin: p.gtin,
        available: byProduct.get(p.id) ?? 0,
      }));
  }
  return [...stock.values()];
}

/** Já sob a trava de numeração por unidade, depois do vínculo da agenda e antes da fatura. */
export async function checkImmediateStock(
  tx: TenantTransactionClient,
  day: SaleDay,
  items: SaleRow['items'],
  path = 'items',
): Promise<void> {
  const immediate = items.filter((item) => item.intent === 'immediate' && item.vaccineId);
  if (!immediate.length) return;
  const vaccineIds = [...new Set(immediate.map((item) => item.vaccineId!))];
  const ids = immediate.map((item) => item.id);
  const lots = await balances(tx, day, vaccineIds, null, ids);
  const committed = await promises(tx, day, vaccineIds, ids);
  const reservations = await tx.doseEntitlement.groupBy({
    by: ['vaccineId'],
    where: { saleItemId: { in: ids }, status: 'reserved' },
    _count: { id: true },
  });
  for (const vaccineId of vaccineIds) {
    const requested = immediate
      .filter((item) => item.vaccineId === vaccineId)
      .reduce((sum, item) => sum + item.quantity, 0);
    const reserved = reservations.find((r) => r.vaccineId === vaccineId)?._count.id ?? 0;
    let available = 0;
    let own = 0;
    for (const lot of lots) {
      if (lot.vaccineId !== vaccineId) continue;
      const split = saleLotSplit(lot);
      available += split.available;
      own += split.ownReserved;
    }
    if (own < reserved || requested > own + Math.max(0, available - (committed.get(vaccineId) ?? 0))) {
      const index = items.findIndex((i) => i.vaccineId === vaccineId && i.intent === 'immediate');
      const message =
        own < reserved
          ? 'A reserva do agendamento perdeu a validade. Confira o lote com a equipe de estoque.'
          : 'Sem doses liberadas suficientes para aplicar agora nesta unidade. Atualize o saldo ou escolha Agendar.';
      throw new ProblemException('validation_failed', {
        errors: [{ path: `${path}.${String(index)}.intent`, message }],
      });
    }
  }
}
