import { expiredDosesByLot } from './lot-eligibility.js';
import {
  demandOf,
  expiryRiskOf,
  ruptureDateOf,
  splitDoses,
  STOCK_PLANNING_RULES,
  unitPriceToTicks,
  type LeadTime,
  type StockTransferReason,
} from '@sl/contracts';
import type { AccessibleUnit } from '../../core/auth/request-auth.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { startOfDayIn } from '../purchases/purchase-rules.js';
import { daysBetween, todayIn } from './stock-views.js';

/*
 * Leituras de planejamento da etapa 3 (ADR-0045): a saída líquida, o comprometido, os lotes usáveis, o que chega e o
 * prazo de entrega real, por unidade × vacina. Só leitura; a mesma regra na sugestão de compra, no mínimo sugerido e na
 * sugestão de transferência (erro 7 corrigido aqui).
 */

const DAY_MS = 86_400_000;
const OPEN_ORDER_STATUSES = ['submitted', 'approved', 'sent', 'partially_received'];

export const planKey = (unitId: string, vaccineId: string): string => `${unitId}:${vaccineId}`;
const round2 = (v: number): number => Math.round(v * 100) / 100;

export interface PlanLot {
  lotId: string;
  productId: string;
  tradeName: string;
  manufacturer: string;
  lotNumber: string;
  expiresOn: string;
  daysToExpiry: number;
  /** Físico menos o bloqueado (inclui o reservado). */
  usableRaw: number;
  /** Reservas vinculadas a uma obrigação da agenda deste horizonte, elegíveis no dia marcado. */
  scheduledReserved: number;
  /** Livre para sair (físico − reservado − bloqueado). */
  free: number;
}

export interface UnitVaccineRaw {
  unitId: string;
  vaccineId: string;
  vaccineName: string;
  d30: number;
  d60: number;
  d90: number;
  d365: number;
  lastYearSamePeriod: number | null;
  historyDays: number;
  scheduled: number;
  pending: number;
  minimum: number;
  ideal: number | null;
  maximum: number | null;
  incoming: number;
  onOrder: number;
  /** Partição de splitDoses. As doses vencidas ficam fora dos lotes elegíveis, mesmo se também bloqueadas. */
  expired: number;
  blocked: number;
  /** Lotes que não venceram, pelo FEFO. */
  lots: PlanLot[];
}

export interface UnitVaccinePlan extends UnitVaccineRaw {
  today: string;
  horizonDays: number;
  dailyAverage: number;
  /** Ritmo para o risco de vencer e a ruptura: a maior entre a média e o comprometido ÷ horizonte. */
  rate: number;
  committed: number;
  demand: number;
  available: number;
  reserved: number;
  scheduledReserved: number;
  coverageDays: number | null;
  atRiskByLot: number[];
  expiringBeforeUse: number;
  usable: number;
  free: number;
  ruptureOn: string | null;
  shortage: number;
  surplus: number;
  history: 'none' | 'short' | 'ok';
}

/** Carrega, para as unidades e o horizonte, tudo o que o planejamento usa (uma consulta por assunto). */
export async function loadPlanning(
  tx: TenantTransactionClient,
  units: readonly AccessibleUnit[],
  now: Date,
  horizonDays: number,
  vaccineId?: string,
  includeEmpty = false,
): Promise<Map<string, UnitVaccineRaw>> {
  const out = new Map<string, UnitVaccineRaw>();
  if (units.length === 0) return out;
  const unitIds = units.map((u) => u.id);
  const vaccineFilter = vaccineId ?? null;
  const since365 = new Date(now.getTime() - 365 * DAY_MS);
  const lyEnd = new Date(since365.getTime() + horizonDays * DAY_MS);
  const until = new Date(now.getTime() + horizonDays * DAY_MS);
  const todayOf = new Map(units.map((u) => [u.id, todayIn(u.timezone, now)]));
  const dayStartOf = new Map(units.map((u) => [u.id, startOfDayIn(u.timezone, todayOf.get(u.id)!)]));

  const vaccines = await tx.vaccine.findMany({
    where: { status: 'active', ...(vaccineFilter ? { id: vaccineFilter } : {}) },
    select: { id: true, name: true },
  });
  const nameOf = new Map(vaccines.map((v) => [v.id, v.name]));
  const vaccineIds = vaccines.map((v) => v.id);
  if (vaccineIds.length === 0) return out;
  const get = (unitId: string, vid: string): UnitVaccineRaw | null => {
    const name = nameOf.get(vid);
    if (!name) return null;
    const key = planKey(unitId, vid);
    let row = out.get(key);
    if (!row) {
      row = {
        unitId,
        vaccineId: vid,
        vaccineName: name,
        d30: 0,
        d60: 0,
        d90: 0,
        d365: 0,
        lastYearSamePeriod: null,
        historyDays: 0,
        scheduled: 0,
        pending: 0,
        minimum: 0,
        ideal: null,
        maximum: null,
        incoming: 0,
        onOrder: 0,
        expired: 0,
        blocked: 0,
        lots: [],
      };
      out.set(key, row);
    }
    return row;
  };

  // Só a comparação de compras precisa exibir também as combinações sem nenhuma movimentação.
  if (includeEmpty) for (const id of unitIds) for (const vid of vaccineIds) get(id, vid);

  // Saída líquida: aplicações menos estornos de aplicação (erro 7).
  const outflows = await tx.$queryRaw<
    { unit_id: string; vaccine_id: string; d30: number; d60: number; d90: number; d365: number; ly: number }[]
  >`
    SELECT m.unit_id::text, p.vaccine_id::text,
           coalesce(sum(-m.on_hand_delta) FILTER (WHERE m.recorded_at >= ${new Date(now.getTime() - 30 * DAY_MS)}), 0)::int AS d30,
           coalesce(sum(-m.on_hand_delta) FILTER (WHERE m.recorded_at >= ${new Date(now.getTime() - 60 * DAY_MS)}), 0)::int AS d60,
           coalesce(sum(-m.on_hand_delta) FILTER (WHERE m.recorded_at >= ${new Date(now.getTime() - 90 * DAY_MS)}), 0)::int AS d90,
           coalesce(sum(-m.on_hand_delta), 0)::int AS d365,
           coalesce(sum(-m.on_hand_delta) FILTER (WHERE m.recorded_at < ${lyEnd}), 0)::int AS ly
      FROM stock_movements m
      JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
      JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
     WHERE m.unit_id = ANY(${unitIds}::uuid[]) AND m.kind IN ('consume', 'application_reversal')
       AND m.recorded_at >= ${since365} AND p.vaccine_id = ANY(${vaccineIds}::uuid[])
     GROUP BY 1, 2`;
  // Desde quando a unidade movimenta a vacina (para o histórico curto e o ano anterior).
  const firsts = await tx.$queryRaw<{ unit_id: string; vaccine_id: string; first_at: Date }[]>`
    SELECT m.unit_id::text, p.vaccine_id::text, min(m.recorded_at) AS first_at
      FROM stock_movements m
      JOIN stock_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
      JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
     WHERE m.unit_id = ANY(${unitIds}::uuid[]) AND p.vaccine_id = ANY(${vaccineIds}::uuid[])
     GROUP BY 1, 2`;
  const firstOf = new Map(firsts.map((f) => [planKey(f.unit_id, f.vaccine_id), f.first_at]));
  for (const o of outflows) {
    const row = get(o.unit_id, o.vaccine_id);
    if (!row) continue;
    row.d30 = Math.max(0, o.d30);
    row.d60 = Math.max(0, o.d60);
    row.d90 = Math.max(0, o.d90);
    row.d365 = Math.max(0, o.d365);
    row.lastYearSamePeriod = Math.max(0, o.ly);
  }

  // Agenda de hoje em diante (no dia da unidade) até o fim do horizonte (erro 7: sem os agendamentos passados).
  // O índice parcial de reservas garante uma única reserva ativa por item. Ela cobre a dose agendada
  // sem criar uma segunda demanda, e nunca fica livre para transferir.
  const scheduledByLot = new Map<string, number>();
  const sched = await tx.$queryRaw<
    { unit_id: string; vaccine_id: string; starts_at: Date; lot_id: string | null; n: number }[]
  >`
    SELECT a.unit_id::text, i.vaccine_id::text, a.starts_at, l.id::text AS lot_id, count(*)::int AS n
      FROM appointment_items i
      JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
      JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
      LEFT JOIN appointment_reservations ar ON ar.tenant_id = i.tenant_id AND ar.item_id = i.id
           AND ar.unit_id = a.unit_id AND ar.ended_at IS NULL
      LEFT JOIN stock_lots l ON l.tenant_id = ar.tenant_id AND l.id = ar.lot_id
           AND l.expires_on >= (a.starts_at AT TIME ZONE u.timezone)::date
     WHERE a.unit_id = ANY(${unitIds}::uuid[]) AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service')
       AND i.status = 'open' AND a.starts_at >= ${new Date(now.getTime() - DAY_MS)} AND a.starts_at < ${until}
       AND i.vaccine_id = ANY(${vaccineIds}::uuid[])
       AND NOT EXISTS (
         SELECT 1 FROM vaccine_applications v
          WHERE v.tenant_id = i.tenant_id AND v.entitlement_id = i.entitlement_id AND v.reversed_at IS NULL)
     GROUP BY 1, 2, 3, 4`;
  for (const s of sched) {
    if (s.starts_at < dayStartOf.get(s.unit_id)!) continue;
    const row = get(s.unit_id, s.vaccine_id);
    if (!row) continue;
    row.scheduled += s.n;
    if (s.lot_id) {
      const key = planKey(s.unit_id, s.lot_id);
      scheduledByLot.set(key, (scheduledByLot.get(key) ?? 0) + s.n);
    }
  }
  // Vendidas sem agendamento e dentro do prazo de uso (erro 7: sem os pacotes vencidos).
  const pend = await tx.$queryRaw<{ unit_id: string; vaccine_id: string; usable_until: Date | null; n: number }[]>`
    SELECT e.sold_unit_id::text AS unit_id, e.vaccine_id::text, e.usable_until, count(*)::int AS n
      FROM dose_entitlements e
     WHERE e.sold_unit_id = ANY(${unitIds}::uuid[]) AND e.status = 'pending' AND e.vaccine_id = ANY(${vaccineIds}::uuid[])
       AND NOT EXISTS (
         SELECT 1 FROM appointment_items i
          WHERE i.tenant_id = e.tenant_id AND i.entitlement_id = e.id AND i.status = 'open')
       AND NOT EXISTS (
         SELECT 1 FROM vaccine_applications v
          WHERE v.tenant_id = e.tenant_id AND v.entitlement_id = e.id AND v.reversed_at IS NULL)
     GROUP BY 1, 2, 3`;
  for (const p of pend) {
    if (p.usable_until && p.usable_until.toISOString().slice(0, 10) < todayOf.get(p.unit_id)!) continue;
    const row = get(p.unit_id, p.vaccine_id);
    if (row) row.pending += p.n;
  }
  const mins = await tx.stockMinimum.findMany({
    where: { unitId: { in: unitIds }, vaccineId: { in: vaccineIds } },
    select: { unitId: true, vaccineId: true, minDoses: true, idealDoses: true, maxDoses: true },
  });
  for (const m of mins) {
    const row = get(m.unitId, m.vaccineId);
    if (!row) continue;
    row.minimum = m.minDoses;
    row.ideal = m.idealDoses;
    row.maximum = m.maxDoses;
  }
  const incoming = await tx.$queryRaw<{ unit_id: string; vaccine_id: string; n: number }[]>`
    SELECT t.to_unit_id::text AS unit_id, p.vaccine_id::text, sum(tl.doses_sent - coalesce(tl.doses_received, 0))::int AS n
      FROM stock_transfer_lines tl
      JOIN stock_transfers t ON t.tenant_id = tl.tenant_id AND t.id = tl.transfer_id
      JOIN stock_lots l ON l.tenant_id = tl.tenant_id AND l.id = tl.lot_id
      JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
     WHERE t.to_unit_id = ANY(${unitIds}::uuid[]) AND t.status = 'in_transit'
     GROUP BY 1, 2`;
  for (const i of incoming) {
    const row = get(i.unit_id, i.vaccine_id);
    if (row) row.incoming += i.n;
  }
  const orders = await tx.$queryRaw<{ unit_id: string; vaccine_id: string; n: number }[]>`
    WITH received AS (
      SELECT ri.order_item_id, sum(ri.doses)::int AS n
        FROM stock_receipt_items ri
        JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
       WHERE ri.order_item_id IS NOT NULL AND r.reversed_at IS NULL
       GROUP BY 1)
    SELECT o.unit_id::text, p.vaccine_id::text, sum(greatest(oi.doses - coalesce(rc.n, 0), 0))::int AS n
      FROM purchase_order_items oi
      JOIN purchase_orders o ON o.tenant_id = oi.tenant_id AND o.id = oi.order_id
      JOIN vaccine_products p ON p.tenant_id = oi.tenant_id AND p.id = oi.product_id
      LEFT JOIN received rc ON rc.order_item_id = oi.id
     WHERE o.unit_id = ANY(${unitIds}::uuid[]) AND o.status = ANY(${OPEN_ORDER_STATUSES}::text[])
     GROUP BY 1, 2`;
  for (const o of orders) {
    const row = get(o.unit_id, o.vaccine_id);
    if (row) row.onOrder += o.n;
  }
  // Lotes que não venceram (no dia da unidade), pelo FEFO.
  const balances = await tx.stockBalance.findMany({
    where: { unitId: { in: unitIds }, onHand: { gt: 0 }, lot: { product: { vaccineId: { in: vaccineIds } } } },
    select: {
      unitId: true,
      onHand: true,
      reserved: true,
      blocked: true,
      lot: {
        select: {
          id: true,
          lotNumber: true,
          expiresOn: true,
          product: { select: { id: true, vaccineId: true, tradeName: true, manufacturer: true } },
        },
      },
    },
    orderBy: [{ lot: { expiresOn: 'asc' } }, { lotId: 'asc' }],
  });
  const expiredOf = await expiredDosesByLot(tx, unitIds, now);
  for (const b of balances) {
    const today = todayOf.get(b.unitId)!;
    const expiresOn = b.lot.expiresOn.toISOString().slice(0, 10);
    const daysToExpiry = daysBetween(today, expiresOn);
    const row = get(b.unitId, b.lot.product.vaccineId);
    if (!row) continue;
    const balance = splitDoses({ ...b, expired: daysToExpiry < 0, expiredVialDoses: expiredOf(b.unitId, b.lot.id) });
    row.expired += balance.expired;
    row.blocked += balance.quarantine;
    if (daysToExpiry < 0) continue;
    row.lots.push({
      lotId: b.lot.id,
      productId: b.lot.product.id,
      tradeName: b.lot.product.tradeName,
      manufacturer: b.lot.product.manufacturer,
      lotNumber: b.lot.lotNumber,
      expiresOn,
      daysToExpiry,
      usableRaw: balance.available + balance.reserved,
      scheduledReserved: Math.min(balance.reserved, scheduledByLot.get(planKey(b.unitId, b.lot.id)) ?? 0),
      free: balance.available,
    });
  }
  for (const [key, row] of out) {
    const first = firstOf.get(key);
    row.lastYearSamePeriod = first && first <= since365 ? (row.lastYearSamePeriod ?? 0) : null;
    row.historyDays = first
      ? Math.min(
          STOCK_PLANNING_RULES.historyWindowDays,
          Math.max(1, Math.ceil((now.getTime() - first.getTime()) / DAY_MS)),
        )
      : 0;
  }
  return out;
}

/** As contas de uma linha unidade × vacina no horizonte (a mesma regra na compra e na transferência). */
export function planOf(raw: UnitVaccineRaw, today: string, horizonDays: number): UnitVaccinePlan {
  const dailyAverage = raw.historyDays > 0 ? round2(raw.d90 / raw.historyDays) : 0;
  const committed = raw.scheduled + raw.pending;
  const rate = Math.max(dailyAverage, committed / horizonDays);
  const demand = demandOf(dailyAverage, horizonDays, committed);
  const available = raw.lots.reduce((s, l) => s + l.usableRaw, 0);
  const free = raw.lots.reduce((s, l) => s + l.free, 0);
  const reserved = available - free;
  const scheduledReserved = raw.lots.reduce((s, l) => s + l.scheduledReserved, 0);
  // Apenas as reservas com uso identificado no horizonte cobrem a agenda. As demais ficam protegidas.
  // Uma reserva válida para a data agendada não pode ser descartada pelo arredondamento do ritmo diário.
  const atRiskByLot =
    rate > 0
      ? expiryRiskOf(
          raw.lots.map((l) => ({ doses: l.free + l.scheduledReserved, daysToExpiry: l.daysToExpiry })),
          rate,
        ).map((risk, i) => Math.min(risk, raw.lots[i]!.free))
      : raw.lots.map((l) => (l.daysToExpiry < horizonDays ? l.free : 0));
  const expiringBeforeUse = atRiskByLot.reduce((s, n) => s + n, 0);
  const usable = free + scheduledReserved - expiringBeforeUse;
  const shortage = Math.max(0, demand + raw.minimum - usable - raw.incoming - raw.onOrder);
  // A origem preserva a demanda e o mínimo com as doses que tem, sem depender de entregas futuras.
  // O que pode vencer só entra no remanejamento pelo próprio lote, nunca como crédito para outro lote.
  const surplus = Math.min(free, Math.max(0, free + scheduledReserved - demand - raw.minimum));
  const history: UnitVaccinePlan['history'] =
    raw.d90 === 0 ? 'none' : raw.historyDays < STOCK_PLANNING_RULES.historyWindowDays ? 'short' : 'ok';
  return {
    ...raw,
    today,
    horizonDays,
    dailyAverage,
    rate,
    committed,
    demand,
    available,
    reserved,
    scheduledReserved,
    coverageDays: rate > 0 ? Math.floor(usable / rate) : null,
    atRiskByLot,
    expiringBeforeUse,
    usable,
    free,
    ruptureOn: ruptureDateOf(today, usable, rate),
    shortage,
    surplus,
    history,
  };
}

// ---------------------------------------------------------------- prazo de entrega e validade na chegada

export interface LeadTimeSample {
  orderId: string;
  supplierId: string;
  vaccineId: string;
  days: number;
}

/** Dias entre a aprovação e o primeiro recebimento não estornado, nos pedidos aprovados no último ano nas unidades autorizadas. */
export async function leadTimeSamples(
  tx: TenantTransactionClient,
  now: Date,
  unitIds: readonly string[],
): Promise<LeadTimeSample[]> {
  const since = new Date(now.getTime() - STOCK_PLANNING_RULES.leadTimeWindowDays * DAY_MS);
  const rows = await tx.$queryRaw<{ order_id: string; supplier_id: string; vaccine_id: string; days: number }[]>`
    WITH first_receipt AS (
      SELECT oi.order_id, min(r.received_at) AS at
        FROM stock_receipt_items ri
        JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
        JOIN purchase_order_items oi ON oi.tenant_id = ri.tenant_id AND oi.id = ri.order_item_id
       WHERE r.reversed_at IS NULL AND r.unit_id = ANY(${unitIds}::uuid[])
       GROUP BY 1)
    SELECT DISTINCT o.id::text AS order_id, o.supplier_id::text, p.vaccine_id::text,
           (extract(epoch FROM (f.at - o.approved_at)) / 86400)::float8 AS days
      FROM purchase_orders o
      JOIN first_receipt f ON f.order_id = o.id
      JOIN purchase_order_items oi ON oi.tenant_id = o.tenant_id AND oi.order_id = o.id
      JOIN vaccine_products p ON p.tenant_id = oi.tenant_id AND p.id = oi.product_id
     WHERE o.unit_id = ANY(${unitIds}::uuid[]) AND o.approved_at IS NOT NULL AND o.approved_at >= ${since} AND f.at >= o.approved_at`;
  return rows.map((r) => ({ orderId: r.order_id, supplierId: r.supplier_id, vaccineId: r.vaccine_id, days: r.days }));
}

const stats = (values: readonly number[]): { mean: number; stdDev: number } => {
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance = values.length > 1 ? values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1) : 0;
  return { mean, stdDev: Math.sqrt(variance) };
};

/** O prazo do fornecedor na vacina; sem amostra, o do fornecedor; sem fornecedor ou amostra, o da vacina. */
export function leadTimeOf(
  samples: readonly LeadTimeSample[],
  supplierId: string | null,
  vaccineId: string,
): (LeadTime & { stdDev: number }) | null {
  const pick = (list: readonly LeadTimeSample[], basis: LeadTime['basis']) => {
    const byOrder = new Map(list.map((s) => [s.orderId, s.days]));
    if (byOrder.size === 0) return null;
    const { mean, stdDev } = stats([...byOrder.values()]);
    return { days: Math.round(mean * 10) / 10, samples: byOrder.size, basis, stdDev: Math.round(stdDev * 10) / 10 };
  };
  if (supplierId) {
    const sv = pick(
      samples.filter((s) => s.supplierId === supplierId && s.vaccineId === vaccineId),
      'supplier_vaccine',
    );
    if (sv) return sv;
    const s = pick(
      samples.filter((x) => x.supplierId === supplierId),
      'supplier',
    );
    if (s) return s;
  }
  return pick(
    samples.filter((s) => s.vaccineId === vaccineId),
    'vaccine',
  );
}

/** Validade média na chegada (dias, ponderada pelas doses), por fornecedor × vacina, nos recebimentos do período. */
export async function shelfLifeOnArrival(
  tx: TenantTransactionClient,
  since: Date,
  unitIds: readonly string[],
): Promise<{ supplierId: string; vaccineId: string; doses: number; daysTotal: number }[]> {
  const rows = await tx.$queryRaw<{ supplier_id: string; vaccine_id: string; doses: number; days_total: number }[]>`
    SELECT r.supplier_id::text, p.vaccine_id::text, sum(ril.doses)::int AS doses,
           sum(ril.doses * (l.expires_on - (r.received_at AT TIME ZONE u.timezone)::date))::float8 AS days_total
      FROM stock_receipt_item_lots ril
      JOIN stock_receipt_items ri ON ri.tenant_id = ril.tenant_id AND ri.id = ril.receipt_item_id
      JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
      JOIN units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
      JOIN stock_lots l ON l.tenant_id = ril.tenant_id AND l.id = ril.lot_id
      JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
     WHERE r.reversed_at IS NULL AND r.received_at >= ${since}
       AND r.unit_id = ANY(${unitIds}::uuid[])
     GROUP BY 1, 2`;
  return rows.map((r) => ({
    supplierId: r.supplier_id,
    vaccineId: r.vaccine_id,
    doses: r.doses,
    daysTotal: r.days_total,
  }));
}

/** Fornecedor e custo por dose do último recebimento (sem bonificação) de cada vacina nas unidades autorizadas. */
export async function lastReceipts(
  tx: TenantTransactionClient,
  vaccineIds: readonly string[],
  unitIds: readonly string[],
): Promise<Map<string, { supplierId: string; supplierName: string; ticks: bigint }>> {
  const out = new Map<string, { supplierId: string; supplierName: string; ticks: bigint }>();
  if (vaccineIds.length === 0 || unitIds.length === 0) return out;
  const rows = await tx.$queryRaw<{ vaccine_id: string; supplier_id: string; name: string; cost: string }[]>`
    SELECT DISTINCT ON (p.vaccine_id) p.vaccine_id::text, r.supplier_id::text,
           coalesce(s.trade_name, s.corporate_name) AS name, ri.unit_cost_per_dose::text AS cost
      FROM stock_receipt_items ri
      JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
      JOIN suppliers s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id
      JOIN vaccine_products p ON p.tenant_id = ri.tenant_id AND p.id = ri.product_id
     WHERE p.vaccine_id = ANY(${[...new Set(vaccineIds)]}::uuid[]) AND r.reversed_at IS NULL AND NOT ri.is_bonus
       AND r.unit_id = ANY(${unitIds}::uuid[])
     ORDER BY p.vaccine_id, r.received_at DESC, ri.id DESC`;
  for (const r of rows) {
    out.set(r.vaccine_id, {
      supplierId: r.supplier_id,
      supplierName: r.name,
      ticks: unitPriceToTicks(r.cost),
    });
  }
  return out;
}

// ---------------------------------------------------------------- sugestão de transferência

export interface TransferPlanLot {
  lotId: string;
  productId: string;
  tradeName: string;
  lotNumber: string;
  expiresOn: string;
  daysToExpiry: number;
  doses: number;
  atRiskAtOrigin: number;
}

export interface TransferPlanItem {
  vaccineId: string;
  vaccineName: string;
  from: UnitVaccinePlan;
  to: UnitVaccinePlan;
  /** Sobra da origem antes desta sugestão. */
  originSurplus: number;
  doses: number;
  lots: TransferPlanLot[];
  reasons: StockTransferReason[];
  crossEntity: boolean;
}

/**
 * Casa a falta de cada unidade com a sobra das outras (ADR-0045, etapa 3, decisão 3): por vacina, os destinos em ordem
 * de ruptura (e de falta), as origens em ordem de doses que venceriam (e de sobra); os lotes da origem pelo FEFO, com
 * mais de 2 dias de validade e só as doses que o destino usa antes de vencer. Nada é gravado.
 */
export function transferPlan(
  plans: readonly UnitVaccinePlan[],
  entityOf: ReadonlyMap<string, string>,
  crossEntityEnabled: boolean,
): { items: TransferPlanItem[]; skippedCrossEntity: number } {
  const items: TransferPlanItem[] = [];
  let skippedCrossEntity = 0;
  const byVaccine = new Map<string, UnitVaccinePlan[]>();
  for (const p of plans) byVaccine.set(p.vaccineId, [...(byVaccine.get(p.vaccineId) ?? []), p]);
  for (const list of byVaccine.values()) {
    const needs = list
      .filter((p) => p.shortage > 0)
      .sort(
        (a, b) =>
          (a.ruptureOn ?? '9999-12-31').localeCompare(b.ruptureOn ?? '9999-12-31') ||
          b.shortage - a.shortage ||
          a.unitId.localeCompare(b.unitId),
      );
    const sources = list
      .filter((p) => p.surplus > 0)
      .sort(
        (a, b) =>
          b.expiringBeforeUse - a.expiringBeforeUse || b.surplus - a.surplus || a.unitId.localeCompare(b.unitId),
      );
    if (needs.length === 0 || sources.length === 0) continue;
    const sourceLeft = new Map(sources.map((s) => [s.unitId, s.surplus]));
    const usableLeft = new Map(sources.map((s) => [s.unitId, Math.max(0, s.usable - s.demand - s.minimum)]));
    const lotLeft = new Map<string, { free: number; risk: number }>();
    for (const s of sources)
      s.lots.forEach((l, i) => {
        lotLeft.set(`${s.unitId}:${l.lotId}`, { free: l.free, risk: s.atRiskByLot[i] ?? 0 });
      });
    for (const need of needs) {
      let remaining = need.shortage;
      // O que este destino já recebeu nesta conta (para não mandar mais do que ele usa antes de vencer).
      let receivedByDest = 0;
      for (const src of sources) {
        if (remaining <= 0) break;
        if (src.unitId === need.unitId) continue;
        const left = sourceLeft.get(src.unitId) ?? 0;
        if (left <= 0) continue;
        const crossEntity = entityOf.get(src.unitId) !== entityOf.get(need.unitId);
        if (crossEntity && !crossEntityEnabled) {
          skippedCrossEntity += 1;
          continue;
        }
        const taken: TransferPlanLot[] = [];
        let total = 0;
        let remainingUsable = usableLeft.get(src.unitId) ?? 0;
        src.lots.forEach((lot) => {
          if (remaining - total <= 0 || left - total <= 0) return;
          const days = Math.min(lot.daysToExpiry, daysBetween(need.today, lot.expiresOn));
          if (days < STOCK_PLANNING_RULES.transferMinDaysToExpiry) return;
          const balance = lotLeft.get(`${src.unitId}:${lot.lotId}`)!;
          const free = Math.min(balance.free, balance.risk + remainingUsable);
          if (free <= 0) return;
          const destCapacity =
            need.rate > 0
              ? Math.floor(need.rate * (days + 1)) - need.usable - receivedByDest - total
              : days >= need.horizonDays
                ? Number.POSITIVE_INFINITY
                : 0;
          const n = Math.min(remaining - total, left - total, free, Math.max(0, destCapacity));
          if (n <= 0) return;
          const atRiskAtOrigin = Math.min(n, balance.risk);
          balance.free -= n;
          balance.risk -= atRiskAtOrigin;
          remainingUsable -= n - atRiskAtOrigin;
          total += n;
          taken.push({
            lotId: lot.lotId,
            productId: lot.productId,
            tradeName: lot.tradeName,
            lotNumber: lot.lotNumber,
            expiresOn: lot.expiresOn,
            daysToExpiry: days,
            doses: n,
            atRiskAtOrigin,
          });
        });
        if (total <= 0) continue;
        sourceLeft.set(src.unitId, left - total);
        usableLeft.set(src.unitId, remainingUsable);
        remaining -= total;
        receivedByDest += total;
        const reasons: StockTransferReason[] = [];
        if (
          need.usable < need.demand ||
          (need.ruptureOn !== null && daysBetween(need.today, need.ruptureOn) < need.horizonDays)
        ) {
          reasons.push('rupture');
        }
        if (need.usable < need.demand + need.minimum && !reasons.includes('rupture')) reasons.push('below_minimum');
        if (taken.some((l) => l.atRiskAtOrigin > 0)) reasons.push('expiry_risk');
        if (reasons.length === 0) reasons.push('below_minimum');
        items.push({
          vaccineId: need.vaccineId,
          vaccineName: need.vaccineName,
          from: src,
          to: need,
          originSurplus: left,
          doses: total,
          lots: taken,
          reasons,
          crossEntity,
        });
      }
    }
  }
  items.sort(
    (a, b) =>
      (a.to.ruptureOn ?? '9999-12-31').localeCompare(b.to.ruptureOn ?? '9999-12-31') ||
      a.vaccineName.localeCompare(b.vaccineName, 'pt-BR') ||
      a.to.unitId.localeCompare(b.to.unitId),
  );
  return { items, skippedCrossEntity };
}
