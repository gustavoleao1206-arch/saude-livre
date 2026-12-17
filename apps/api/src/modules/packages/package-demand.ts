import { type PackageDemand, type PackageDemandQuery } from '@sl/contracts';
import type { AccessibleUnit } from '../../core/auth/request-auth.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { scopeSql, scopeUnits } from '../reports/report-scope.js';
import { lotUnderRecall } from '../stock/lot-eligibility.js';
import {
  combineCoverage,
  coverAgenda,
  type AgendaDemand,
  type AvailableLot,
  type TimedSupply,
} from './package-coverage.js';

type AtUnit = { unitId: string; vaccineId: string };
type Delivery = AtUnit & { packages: number; single: number; withoutDate: number };
type Balance = AtUnit & Omit<AvailableLot, 'vials'>;
type Agenda = AtUnit & AgendaDemand;
type Order = AtUnit & TimedSupply;
type Group = {
  unitId: string;
  unitName: string;
  lots: AvailableLot[];
  orders: TimedSupply[];
  agenda: AgendaDemand[];
  withoutDate: number;
};
type Vaccine = {
  groups: Map<string, Group>;
  toDeliver: { packages: number; single: number };
};

/**
 * Lê as obrigações da unidade da venda e a cobertura no local do atendimento. O direito vendido
 * participa da demanda datada apenas pelo item da agenda. Os índices parciais da agenda protegem
 * a unicidade do item aberto por direito e da reserva em vigor por item.
 */
export async function packageDemand(
  tx: TenantTransactionClient,
  units: AccessibleUnit[],
  { from, to, vaccineId }: PackageDemandQuery,
  now: Date,
): Promise<PackageDemand> {
  const unitIds = units.map((u) => u.id);
  if (units.length === 0) return { from, to, unitIds, items: [] };
  const vac = vaccineId ?? null;
  const scope = scopeSql(scopeUnits(units, { from, to }, now));

  // Não somar esta contagem à agenda. Inclui as entregas marcadas em outra filial autorizada.
  const delivery = await tx.$queryRaw<Delivery[]>`
    WITH s AS (${scope})
    SELECT e.sold_unit_id AS "unitId", e.vaccine_id AS "vaccineId",
      count(*) FILTER (WHERE e.package_item_position IS NOT NULL)::int AS packages,
      count(*) FILTER (WHERE e.package_item_position IS NULL)::int AS single,
      count(*) FILTER (WHERE NOT EXISTS (
        SELECT 1 FROM appointment_items i
        JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
        WHERE i.tenant_id = e.tenant_id AND i.entitlement_id = e.id AND i.status = 'open'
          AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service')
      ))::int AS "withoutDate"
    FROM dose_entitlements e
    JOIN s ON s.unit_id = e.sold_unit_id
    WHERE e.status IN ('pending', 'scheduled', 'reserved')
      AND (e.usable_until IS NULL OR e.usable_until >= s.today)
      AND (${vac}::uuid IS NULL OR e.vaccine_id = ${vac}::uuid)
      AND NOT EXISTS (
        SELECT 1 FROM vaccine_applications v
        WHERE v.tenant_id = e.tenant_id AND v.entitlement_id = e.id AND v.reversed_at IS NULL
      )
    GROUP BY 1, 2`;

  // O período pode começar no futuro. Os atendimentos entre hoje e o início têm preferência
  // sobre as mesmas doses livres e as mesmas entregas. Eles não entram nos totais da consulta.
  const agenda = await tx.$queryRaw<Agenda[]>`
    WITH s AS (${scope})
    SELECT a.unit_id AS "unitId", i.vaccine_id AS "vaccineId",
      (a.starts_at AT TIME ZONE s.tz)::date::text AS date, a.starts_at AS "at",
      ar.lot_id AS "reservedLot", count(*)::int AS doses
    FROM appointments a
    JOIN s ON s.unit_id = a.unit_id
    JOIN appointment_items i ON i.tenant_id = a.tenant_id AND i.appointment_id = a.id
    LEFT JOIN dose_entitlements e ON e.tenant_id = i.tenant_id AND e.id = i.entitlement_id
    LEFT JOIN units sold ON sold.tenant_id = e.tenant_id AND sold.id = e.sold_unit_id
    LEFT JOIN appointment_reservations ar ON ar.tenant_id = i.tenant_id AND ar.item_id = i.id
      AND ar.unit_id = a.unit_id AND ar.ended_at IS NULL
    WHERE a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service') AND i.status = 'open'
      AND a.starts_at >= LEAST(s.start_at, (s.today::timestamp AT TIME ZONE s.tz)) AND a.starts_at < s.end_at
      AND (${vac}::uuid IS NULL OR i.vaccine_id = ${vac}::uuid)
      AND (i.entitlement_id IS NULL OR (
        e.status IN ('pending', 'scheduled', 'reserved') AND e.vaccine_id = i.vaccine_id
        AND (e.usable_until IS NULL OR e.usable_until >= (GREATEST(a.starts_at, ${now}::timestamptz) AT TIME ZONE sold.timezone)::date)
        AND NOT EXISTS (SELECT 1 FROM vaccine_applications v
              WHERE v.tenant_id = e.tenant_id AND v.entitlement_id = e.id AND v.reversed_at IS NULL)
      ))
    GROUP BY 1, 2, 3, 4, 5`;

  const balances = await tx.$queryRaw<Balance[]>`
    WITH s AS (${scope})
    SELECT b.unit_id AS "unitId", p.vaccine_id AS "vaccineId", b.lot_id AS id,
      ((l.expires_on + 1)::timestamp AT TIME ZONE s.tz) AS "until",
      GREATEST(0, b.on_hand - b.reserved - b.blocked)::int AS free,
      LEAST(b.reserved, GREATEST(0, b.on_hand - b.blocked))::int AS reserved
    FROM stock_balances b
    JOIN s ON s.unit_id = b.unit_id
    JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
    JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
    WHERE l.expires_on >= s.today AND NOT ${lotUnderRecall}
      AND (${vac}::uuid IS NULL OR p.vaccine_id = ${vac}::uuid)`;

  const vials = await tx.stockOpenVial.findMany({
    where: { unitId: { in: unitIds }, status: 'open' },
    select: { lotId: true, unitId: true, dosesPerVial: true, dosesUsed: true, expiresAt: true },
  });

  // Só pedidos enviados, ainda em aberto e com previsão em dia. Recebimentos parciais
  // já entraram no saldo. Não projetar entradas em trânsito sem data prevista.
  const orders = await tx.$queryRaw<Order[]>`
    WITH s AS (${scope}), received AS (
      SELECT ri.order_item_id, sum(ri.doses)::int AS doses
      FROM stock_receipt_items ri
      JOIN stock_receipts r ON r.tenant_id = ri.tenant_id AND r.id = ri.receipt_id
      JOIN s ON s.unit_id = r.unit_id
      WHERE ri.order_item_id IS NOT NULL AND r.reversed_at IS NULL
      GROUP BY ri.order_item_id
    )
    SELECT o.unit_id AS "unitId", p.vaccine_id AS "vaccineId", o.expected_on::text AS date,
      sum(GREATEST(0, oi.doses - coalesce(rc.doses, 0)))::int AS doses
    FROM purchase_orders o
    JOIN s ON s.unit_id = o.unit_id
    JOIN purchase_order_items oi ON oi.tenant_id = o.tenant_id AND oi.order_id = o.id
    JOIN vaccine_products p ON p.tenant_id = oi.tenant_id AND p.id = oi.product_id
    LEFT JOIN received rc ON rc.order_item_id = oi.id
    WHERE o.status IN ('sent', 'partially_received') AND o.sent_at IS NOT NULL
      AND o.expected_on BETWEEN s.today AND ${to}::date
      AND (${vac}::uuid IS NULL OR p.vaccine_id = ${vac}::uuid)
    GROUP BY 1, 2, 3`;

  const out = new Map<string, Vaccine>();
  const unitName = new Map(units.map((u) => [u.id, u.name]));
  const group = ({ unitId, vaccineId: id }: AtUnit) => {
    const item = out.get(id) ?? { groups: new Map<string, Group>(), toDeliver: { packages: 0, single: 0 } };
    const g: Group = item.groups.get(unitId) ?? {
      unitId,
      unitName: unitName.get(unitId)!,
      lots: [],
      orders: [],
      agenda: [],
      withoutDate: 0,
    };
    item.groups.set(unitId, g);
    out.set(id, item);
    return g;
  };
  for (const row of delivery) {
    group(row).withoutDate = row.withoutDate;
    const { toDeliver } = out.get(row.vaccineId)!;
    toDeliver.packages += row.packages;
    toDeliver.single += row.single;
  }
  for (const row of agenda) if (row.date >= from) group(row).agenda.push(row);
  // Atendimentos anteriores consomem a cobertura dos posteriores. Não criam uma linha vazia.
  for (const row of agenda) {
    if (row.date < from) out.get(row.vaccineId)?.groups.get(row.unitId)?.agenda.push(row);
  }
  const lots = new Map<string, AvailableLot>();
  for (const b of balances) {
    const lot: AvailableLot = { ...b, vials: [] };
    lots.set(`${b.unitId}:${b.id}`, lot);
    group(b).lots.push(lot);
  }
  for (const vial of vials) {
    lots
      .get(`${vial.unitId}:${vial.lotId}`)
      ?.vials.push({ until: vial.expiresAt, doses: vial.dosesPerVial - vial.dosesUsed });
  }
  for (const row of orders) out.get(row.vaccineId)?.groups.get(row.unitId)?.orders.push(row);

  const vaccines = await tx.vaccine.findMany({
    where: { id: { in: [...out.keys()] } },
    select: { id: true, name: true },
  });
  const items = vaccines
    .map((vaccine) => {
      const { groups, toDeliver } = out.get(vaccine.id)!;
      const locations = [...groups.values()]
        .sort((a, b) => a.unitName.localeCompare(b.unitName, 'pt-BR'))
        .map((g) => ({ ...coverAgenda({ ...g, now, from, to }), hasBalance: g.lots.length > 0 }));
      const coverage = combineCoverage(locations.map((l) => l.coverage));
      const stock = locations
        .filter((l) => l.hasBalance)
        .map(({ coverage: g, available }) => ({
          unitId: g.unitId,
          unitName: g.unitName,
          available,
        }));
      return {
        vaccineId: vaccine.id,
        vaccineName: vaccine.name,
        toDeliver,
        scheduled: coverage.scheduled,
        stock,
        missingForScheduled: coverage.missing,
        coverage,
      };
    })
    .sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, 'pt-BR'));
  return { from, to, unitIds, items };
}
