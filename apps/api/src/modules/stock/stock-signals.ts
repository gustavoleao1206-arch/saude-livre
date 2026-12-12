import { RECEIVABLE_PURCHASE_ORDER_STATUSES, STOCK_PLANNING_RULES, STOCK_EXPIRY_ALERT_DAYS } from '@sl/contracts';
import type { AccessibleUnit } from '../../core/auth/request-auth.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { loadPlanning, planOf, type UnitVaccinePlan } from './stock-planning.js';
import { daysBetween, todayIn } from './stock-views.js';

/*
 * Leituras da inteligência gerencial (ADR-0045, etapa 5), compartilhadas pelos alertas (calculados na hora, para a
 * pessoa) e pelas rotinas (para a rede toda, sem pessoa). Só leitura: nenhuma movimenta estoque, compra ou muda preço.
 * As contas do planejamento são as da etapa 3 (`planOf`), com o horizonte padrão da sugestão de transferência.
 */

const DAY_MS = 86_400_000;

/** Horizonte das contas de ruptura e cobertura nos alertas e nas rotinas (o padrão do planejamento). */
export const SIGNAL_HORIZON_DAYS = STOCK_PLANNING_RULES.defaultHorizonDays;

/** O planejamento de cada unidade × vacina, com o dia da unidade. */
export async function loadPlans(
  tx: TenantTransactionClient,
  units: readonly AccessibleUnit[],
  now: Date,
  horizonDays: number = SIGNAL_HORIZON_DAYS,
): Promise<UnitVaccinePlan[]> {
  if (units.length === 0) return [];
  const raw = await loadPlanning(tx, units, now, horizonDays);
  const tzOf = new Map(units.map((u) => [u.id, u.timezone]));
  return [...raw.values()].map((r) => planOf(r, todayIn(tzOf.get(r.unitId)!, now), horizonDays));
}

export interface StockLevel {
  /** A vacina é usada na unidade (tem mínimo, saída nos 90 dias ou doses comprometidas). */
  inUse: boolean;
  /** Nenhuma dose utilizável (físico − bloqueado nos lotes que não venceram). */
  outOfStock: boolean;
  /** Doses livres abaixo do mínimo (a regra de sempre do alerta). */
  belowMinimum: boolean;
  aboveMaximum: boolean;
  /** Doses de pacotes vendidos que o estoque utilizável, o que chega e o que foi pedido não cobrem. */
  coverageGap: number;
  /** Dias até a ruptura prevista (vazio sem ritmo de saída). */
  ruptureInDays: number | null;
}

export function stockLevelOf(p: UnitVaccinePlan): StockLevel {
  const inUse = p.minimum > 0 || p.d90 > 0 || p.committed > 0;
  const outOfStock = inUse && p.available === 0;
  const covered = p.usable + p.incoming + p.onOrder;
  return {
    inUse,
    outOfStock,
    belowMinimum: p.minimum > 0 && p.free < p.minimum,
    aboveMaximum: p.maximum !== null && p.available > p.maximum,
    coverageGap: p.pending > 0 ? Math.min(p.pending, Math.max(0, p.committed - covered)) : 0,
    ruptureInDays: outOfStock || p.ruptureOn === null ? null : Math.max(0, daysBetween(p.today, p.ruptureOn)),
  };
}

export interface NoMovementRow {
  unitId: string;
  vaccineId: string;
  vaccineName: string;
  onHand: number;
  /** Dias desde a última saída (ou desde o primeiro movimento, se nunca saiu). */
  idleDays: number;
}

/** Vacinas com saldo e sem saída (movimento que tira do físico) há pelo menos `minDays` dias. */
export async function noMovementRows(
  tx: TenantTransactionClient,
  unitIds: readonly string[],
  now: Date,
  minDays: number,
): Promise<NoMovementRow[]> {
  if (unitIds.length === 0) return [];
  const rows = await tx.$queryRaw<
    { unit_id: string; vaccine_id: string; name: string; on_hand: number; reference: Date | null }[]
  >`
    WITH bal AS (
      SELECT b.tenant_id, b.unit_id, p.vaccine_id, sum(b.on_hand)::int AS on_hand
        FROM stock_balances b
        JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
        JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
       WHERE b.unit_id = ANY(${[...unitIds]}::uuid[]) AND b.on_hand > 0
       GROUP BY 1, 2, 3),
    mov AS (
      SELECT m.unit_id, p.vaccine_id,
             max(m.recorded_at) FILTER (WHERE m.on_hand_delta < 0) AS last_out, min(m.recorded_at) AS first_at
        FROM stock_movements m
        JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
        JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
       WHERE m.unit_id = ANY(${[...unitIds]}::uuid[])
       GROUP BY 1, 2)
    SELECT bal.unit_id::text, bal.vaccine_id::text, v.name, bal.on_hand,
           coalesce(mov.last_out, mov.first_at) AS reference
      FROM bal
      JOIN vaccines v ON v.tenant_id = bal.tenant_id AND v.id = bal.vaccine_id
      LEFT JOIN mov ON mov.unit_id = bal.unit_id AND mov.vaccine_id = bal.vaccine_id
     ORDER BY v.name, bal.unit_id`;
  return rows
    .filter((r) => r.reference !== null)
    .map((r) => ({
      unitId: r.unit_id,
      vaccineId: r.vaccine_id,
      vaccineName: r.name,
      onHand: r.on_hand,
      idleDays: Math.floor((now.getTime() - r.reference!.getTime()) / DAY_MS),
    }))
    .filter((r) => r.idleDays >= minDays);
}

export interface ReservationDivergence {
  unitId: string;
  lotId: string;
  lotNumber: string;
  reserved: number;
  openReservations: number;
}

/** Saldos em que o reservado não é a soma das reservas abertas da agenda (M07a). Deve ser vazio. */
export async function reservationDivergences(
  tx: TenantTransactionClient,
  unitIds: readonly string[],
): Promise<ReservationDivergence[]> {
  if (unitIds.length === 0) return [];
  const rows = await tx.$queryRaw<
    { unit_id: string; lot_id: string; lot_number: string; reserved: number; open_reservations: number }[]
  >`
    SELECT d.unit_id::text, d.lot_id::text, l.lot_number, d.reserved, d.open_reservations::int AS open_reservations
      FROM appointment_reservation_divergences() d
      JOIN stock_lots l ON l.id = d.lot_id
     WHERE d.unit_id = ANY(${[...unitIds]}::uuid[])
     ORDER BY l.lot_number`;
  return rows.map((r) => ({
    unitId: r.unit_id,
    lotId: r.lot_id,
    lotNumber: r.lot_number,
    reserved: r.reserved,
    openReservations: r.open_reservations,
  }));
}

export interface OverduePurchase {
  unitId: string;
  orderId: string;
  number: number;
  expectedOn: string;
  partial: boolean;
  lateDays: number;
}

/** Pedidos aprovados, enviados ou recebidos em parte com a entrega prevista vencida (mais a tolerância). */
export async function overduePurchases(
  tx: TenantTransactionClient,
  units: readonly AccessibleUnit[],
  now: Date,
  toleranceDays: number,
): Promise<OverduePurchase[]> {
  if (units.length === 0) return [];
  const orders = await tx.purchaseOrder.findMany({
    where: {
      unitId: { in: units.map((u) => u.id) },
      status: { in: [...RECEIVABLE_PURCHASE_ORDER_STATUSES] },
      expectedOn: { not: null },
    },
    select: { id: true, unitId: true, number: true, status: true, expectedOn: true },
    orderBy: [{ expectedOn: 'asc' }, { number: 'asc' }],
  });
  const tzOf = new Map(units.map((u) => [u.id, u.timezone]));
  const out: OverduePurchase[] = [];
  for (const o of orders) {
    const expectedOn = o.expectedOn!.toISOString().slice(0, 10);
    const lateDays = daysBetween(expectedOn, todayIn(tzOf.get(o.unitId)!, now));
    if (lateDays <= toleranceDays) continue;
    out.push({
      unitId: o.unitId,
      orderId: o.id,
      number: o.number,
      expectedOn,
      partial: o.status === 'partially_received',
      lateDays,
    });
  }
  return out;
}

export interface CostIncrease {
  unitId: string;
  receiptId: string;
  invoiceNumber: string;
  receivedOn: string;
  vaccineId: string;
  vaccineName: string;
  increasePct: number;
}

/**
 * Itens de NF (sem bonificação, não estornadas) dos últimos 30 dias com o custo por dose acima da compra anterior da
 * mesma vacina na rede em mais de `minPct`%. Só para quem vê custos (quem chama filtra).
 */
export async function costIncreases(
  tx: TenantTransactionClient,
  unitIds: readonly string[],
  now: Date,
  minPct: number,
): Promise<CostIncrease[]> {
  if (unitIds.length === 0) return [];
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const rows = await tx.$queryRaw<
    {
      unit_id: string;
      receipt_id: string;
      invoice_number: string;
      received_at: Date;
      vaccine_id: string;
      name: string;
      pct: string;
    }[]
  >`
    SELECT r.unit_id::text, r.id::text AS receipt_id, r.invoice_number::text, r.received_at, p.vaccine_id::text,
           v.name, round((ri.unit_cost_per_dose / prev.cost - 1) * 100, 1)::text AS pct
      FROM stock_receipt_items ri
      JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
      JOIN vaccine_products p ON p.tenant_id = ri.tenant_id AND p.id = ri.product_id
      JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id
      CROSS JOIN LATERAL (
        SELECT ri2.unit_cost_per_dose AS cost
          FROM stock_receipt_items ri2
          JOIN stock_receipts r2 ON r2.tenant_id = ri2.tenant_id AND r2.id = ri2.receipt_id
          JOIN vaccine_products p2 ON p2.tenant_id = ri2.tenant_id AND p2.id = ri2.product_id
         WHERE p2.vaccine_id = p.vaccine_id AND r2.reversed_at IS NULL AND NOT ri2.is_bonus
           AND (r2.received_at, ri2.id) < (r.received_at, ri.id)
         ORDER BY r2.received_at DESC, ri2.id DESC
         LIMIT 1) prev
     WHERE r.unit_id = ANY(${[...unitIds]}::uuid[]) AND r.reversed_at IS NULL AND NOT ri.is_bonus
       AND r.received_at >= ${since} AND prev.cost > 0
       AND ri.unit_cost_per_dose > prev.cost * (1 + ${minPct}::numeric / 100)
     ORDER BY r.received_at DESC, ri.id`;
  return rows.map((r) => ({
    unitId: r.unit_id,
    receiptId: r.receipt_id,
    invoiceNumber: r.invoice_number,
    receivedOn: r.received_at.toISOString().slice(0, 10),
    vaccineId: r.vaccine_id,
    vaccineName: r.name,
    increasePct: Number(r.pct),
  }));
}

export interface ExpiryCounts {
  expiring30Lots: number;
  expiring30Doses: number;
  expiring60Doses: number;
  expiring90Doses: number;
  expiredWithBalanceLots: number;
  awaitingDisposalDoses: number;
}

/** Vencimentos por unidade (no dia da unidade): lotes e doses com saldo até 30/60/90 dias e vencidos com saldo. */
export async function expiryCounts(
  tx: TenantTransactionClient,
  units: readonly AccessibleUnit[],
  now: Date,
): Promise<Map<string, ExpiryCounts>> {
  const out = new Map<string, ExpiryCounts>();
  if (units.length === 0) return out;
  const max = Math.max(...STOCK_EXPIRY_ALERT_DAYS);
  const rows = await tx.$queryRaw<{ unit_id: string; expires_on: Date; on_hand: number }[]>`
    SELECT b.unit_id::text, l.expires_on, b.on_hand
      FROM stock_balances b
      JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
     WHERE b.unit_id = ANY(${units.map((u) => u.id)}::uuid[]) AND b.on_hand > 0
       AND l.expires_on <= (${now}::timestamptz + make_interval(days => ${max + 1}))::date`;
  const tzOf = new Map(units.map((u) => [u.id, u.timezone]));
  for (const u of units) {
    out.set(u.id, {
      expiring30Lots: 0,
      expiring30Doses: 0,
      expiring60Doses: 0,
      expiring90Doses: 0,
      expiredWithBalanceLots: 0,
      awaitingDisposalDoses: 0,
    });
  }
  for (const r of rows) {
    const c = out.get(r.unit_id)!;
    const days = daysBetween(todayIn(tzOf.get(r.unit_id)!, now), r.expires_on.toISOString().slice(0, 10));
    if (days < 0) {
      c.expiredWithBalanceLots += 1;
      c.awaitingDisposalDoses += r.on_hand;
      continue;
    }
    if (days <= 30) {
      c.expiring30Lots += 1;
      c.expiring30Doses += r.on_hand;
    }
    if (days <= 60) c.expiring60Doses += r.on_hand;
    if (days <= 90) c.expiring90Doses += r.on_hand;
  }
  return out;
}
