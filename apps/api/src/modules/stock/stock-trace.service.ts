import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  STOCK_LOSS_REASON_LABELS,
  STOCK_LOSS_REASONS,
  STOCK_LOSS_REASONS_WITHOUT_DISPOSAL,
  STOCK_LOSS_SUMMARY_INVENTORY,
  STOCK_LOSS_SUMMARY_INVENTORY_LABEL,
  STOCK_TRACE_MAX_PEOPLE,
  type StockDisposalDestination,
  type StockEvaluationDecision,
  type StockLossReason,
  type StockLossSummary,
  type StockLossSummaryRow,
  type StockLotTrace,
  type StockQuarantineReason,
  type StockRecallReport,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { AccessibleUnit, RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { displayNameOf } from '../patients/patient-rules.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { scopeSql, scopeUnits } from '../reports/report-scope.js';
import { LOT_COST_SQL } from './lot-cost.js';
import { lotLocations } from './lot-locations.js';
import { requireUnit } from './stock-reads.service.js';
import { dateOf, LOT_SELECT, stampOf, todayIn, toLotRef, unitOf, userNames } from './stock-views.js';

const WITHOUT_DISPOSAL = [...STOCK_LOSS_REASONS_WITHOUT_DISPOSAL] as string[];

const lossReasonOf = (reason: string | null): StockLossReason =>
  (STOCK_LOSS_REASONS as readonly string[]).includes(reason ?? '') ? (reason as StockLossReason) : 'other';

const pct = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

interface LossFact {
  unitId: string;
  unitName: string;
  month: string;
  vaccineId: string;
  vaccineName: string;
  supplierKey: string;
  supplierName: string;
  reason: string;
  doses: number;
  cents: bigint;
  noCostDoses: number;
}

/**
 * Central de perdas, rastreabilidade do lote e relatório do recolhimento (ADR-0045 etapa 4, seções 36 e 39). As
 * pessoas vacinadas só aparecem para quem tem a permissão na unidade, com auditoria; ninguém é avisado
 * automaticamente (decisão 2 do proprietário).
 */
@Injectable()
export class StockTraceService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  // ================================================================ central de perdas

  async lossSummary(
    auth: RequestAuth,
    query: { unitId?: string; from: string; to: string },
  ): Promise<StockLossSummary> {
    const units: AccessibleUnit[] = query.unitId
      ? [requireUnit(auth, query.unitId, 'stock.read')]
      : unitsWith(auth.grants, auth.units, 'stock.read').map((id) => unitOf(auth, id)!);
    const financial = units.length > 0 && units.every((u) => hasAt(auth.grants, u.id, 'stock.costs.read'));
    const now = this.clock.now();
    const scope = scopeUnits(units, { from: query.from, to: query.to }, now);
    return this.db.run(async (tx) => {
      const facts =
        units.length === 0
          ? []
          : await tx.$queryRaw<LossFact[]>`
              WITH s AS (${scopeSql(scope)}),
                   c AS (${LOT_COST_SQL}),
                   f AS (
                     SELECT m.unit_id, m.lot_id, m.recorded_at, -m.on_hand_delta AS doses,
                            CASE WHEN m.kind = 'loss'
                                 THEN CASE WHEN m.reason = ANY (${[...STOCK_LOSS_REASONS]}::text[]) THEN m.reason ELSE 'other' END
                                 ELSE ${STOCK_LOSS_SUMMARY_INVENTORY}::text END AS reason
                       FROM stock_movements m
                       JOIN s ON s.unit_id = m.unit_id AND m.recorded_at >= s.start_at AND m.recorded_at < s.end_at
                      WHERE (m.kind = 'loss' AND m.on_hand_delta < 0)
                         OR (m.kind = 'adjust_out' AND m.inventory_id IS NOT NULL))
              SELECT s.unit_id::text AS "unitId", s.unit_name AS "unitName",
                     to_char(f.recorded_at AT TIME ZONE s.tz, 'YYYY-MM') AS month,
                     v.id::text AS "vaccineId", v.name AS "vaccineName",
                     coalesce(sup.id::text, 'none') AS "supplierKey", coalesce(sup.name, 'Não atribuível') AS "supplierName",
                     f.reason,
                     sum(f.doses)::int AS doses,
                     round(sum(f.doses * coalesce(c.per_dose, 0)) * 100)::bigint AS cents,
                     coalesce(sum(f.doses) FILTER (WHERE c.per_dose IS NULL), 0)::int AS "noCostDoses"
                FROM f
                JOIN s ON s.unit_id = f.unit_id
                JOIN stock_lots l ON l.id = f.lot_id
                JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
                JOIN vaccines v ON v.tenant_id = p.tenant_id AND v.id = p.vaccine_id
                LEFT JOIN LATERAL (
                  SELECT su.id, coalesce(su.trade_name, su.corporate_name) AS name
                    FROM stock_receipt_item_lots il
                    JOIN stock_receipt_items ri ON ri.tenant_id = il.tenant_id AND ri.id = il.receipt_item_id
                    JOIN stock_receipts rc ON rc.tenant_id = ri.tenant_id AND rc.id = ri.receipt_id
                    JOIN suppliers su ON su.tenant_id = rc.tenant_id AND su.id = rc.supplier_id
                   WHERE il.tenant_id = l.tenant_id AND il.lot_id = l.id AND rc.reversed_at IS NULL
                   ORDER BY rc.received_at, rc.id
                   LIMIT 1) sup ON true
                LEFT JOIN c ON c.lot_id = f.lot_id
               GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`;
      const unitIds = units.map((u) => u.id);
      const [applied] =
        units.length === 0
          ? [{ n: 0 }]
          : await tx.$queryRaw<{ n: number }[]>`
              WITH s AS (${scopeSql(scope)})
              SELECT count(*)::int AS n FROM vaccine_applications a
                JOIN s ON s.unit_id = a.unit_id AND a.applied_at >= s.start_at AND a.applied_at < s.end_at
               WHERE a.reversed_at IS NULL`;
      const [awaiting] =
        units.length === 0
          ? [{ n: 0 }]
          : await tx.$queryRaw<{ n: number }[]>`
              SELECT coalesce(-sum(m.on_hand_delta), 0)::int AS n FROM stock_movements m
               WHERE m.unit_id = ANY(${unitIds}::uuid[]) AND m.kind = 'loss' AND m.on_hand_delta < 0
                 AND coalesce(m.reason, '') <> ALL (${WITHOUT_DISPOSAL}::text[])
                 AND NOT EXISTS (SELECT 1 FROM stock_disposal_items di
                                  WHERE di.tenant_id = m.tenant_id AND di.movement_id = m.id AND di.active)`;
      const total = facts.reduce((s, f) => s + f.doses, 0);
      const totalCents = facts.reduce((s, f) => s + BigInt(f.cents), 0n);
      const totalNoCost = facts.reduce((s, f) => s + f.noCostDoses, 0);
      const group = (
        keyOf: (f: LossFact) => string,
        labelOf: (f: LossFact) => string,
        order: 'key' | 'doses',
      ): StockLossSummaryRow[] => {
        const map = new Map<string, { label: string; doses: number; cents: bigint; noCost: number }>();
        for (const f of facts) {
          const key = keyOf(f);
          const row = map.get(key) ?? { label: labelOf(f), doses: 0, cents: 0n, noCost: 0 };
          row.doses += f.doses;
          row.cents += BigInt(f.cents);
          row.noCost += f.noCostDoses;
          map.set(key, row);
        }
        const rows = [...map.entries()].map(([key, r]) => ({
          key,
          label: r.label,
          doses: r.doses,
          cost: financial ? centsToMoney(r.cents) : null,
          noCostDoses: r.noCost,
          share: pct(r.doses, total),
        }));
        return order === 'key'
          ? rows.sort((a, b) => a.key.localeCompare(b.key))
          : rows.sort((a, b) => b.doses - a.doses || a.label.localeCompare(b.label));
      };
      const appliedN = applied?.n ?? 0;
      return {
        from: query.from,
        to: query.to,
        unitIds,
        financial,
        totals: {
          doses: total,
          applied: appliedN,
          lossRate: total + appliedN > 0 ? pct(total, total + appliedN) : null,
          cost: financial ? centsToMoney(totalCents) : null,
          noCostDoses: totalNoCost,
          awaitingDisposal: awaiting?.n ?? 0,
        },
        byMonth: group(
          (f) => f.month,
          (f) => `${f.month.slice(5, 7)}/${f.month.slice(0, 4)}`,
          'key',
        ),
        byYear: group(
          (f) => f.month.slice(0, 4),
          (f) => f.month.slice(0, 4),
          'key',
        ),
        byVaccine: group(
          (f) => f.vaccineId,
          (f) => f.vaccineName,
          'doses',
        ),
        byUnit: group(
          (f) => f.unitId,
          (f) => f.unitName,
          'doses',
        ),
        byReason: group(
          (f) => f.reason,
          (f) =>
            f.reason === STOCK_LOSS_SUMMARY_INVENTORY
              ? STOCK_LOSS_SUMMARY_INVENTORY_LABEL
              : STOCK_LOSS_REASON_LABELS[lossReasonOf(f.reason)],
          'doses',
        ),
        bySupplier: group(
          (f) => f.supplierKey,
          (f) => f.supplierName,
          'doses',
        ),
      };
    });
  }

  // ================================================================ rastreabilidade do lote

  async lotTrace(auth: RequestAuth, client: ClientInfo, lotId: string): Promise<StockLotTrace> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read');
    return this.db.run(async (tx) => {
      const lot = await tx.stockLot.findUnique({ where: { id: lotId }, select: LOT_SELECT });
      if (!lot || readable.length === 0) throw new ProblemException('resource.not_found');
      const now = this.clock.now();
      const flows = await tx.$queryRaw<{ unitId: string; kind: string; reason: string | null; doses: number }[]>`
        SELECT m.unit_id AS "unitId", m.kind, CASE WHEN m.kind = 'loss' THEN m.reason END AS reason,
               sum(m.on_hand_delta)::int AS doses
          FROM stock_movements m
         WHERE m.lot_id = ${lotId}::uuid AND m.unit_id = ANY(${readable}::uuid[]) AND m.on_hand_delta <> 0
         GROUP BY 1, 2, 3`;
      const balances = await tx.stockBalance.findMany({
        where: { lotId, unitId: { in: readable } },
        select: { unitId: true, onHand: true, reserved: true, blocked: true },
      });
      const unitIds = [...new Set([...flows.map((f) => f.unitId), ...balances.map((b) => b.unitId)])];
      // A rastreabilidade só vale para o lote que passou por alguma unidade que a pessoa lê.
      if (unitIds.length === 0) throw new ProblemException('resource.not_found');
      const applications = await tx.$queryRaw<{ unitId: string; n: number }[]>`
        SELECT unit_id AS "unitId", count(*)::int AS n FROM vaccine_applications
         WHERE lot_id = ${lotId}::uuid AND reversed_at IS NULL AND unit_id = ANY(${readable}::uuid[])
         GROUP BY 1`;
      const disposedRows = await tx.$queryRaw<
        { disposalId: string; unitId: string; destination: string; disposedOn: Date; doses: number }[]
      >`
        SELECT d.id AS "disposalId", d.unit_id AS "unitId", d.destination, d.disposed_on AS "disposedOn",
               (-sum(m.on_hand_delta))::int AS doses
          FROM stock_disposal_items di
          JOIN stock_disposals d ON d.tenant_id = di.tenant_id AND d.id = di.disposal_id
          JOIN stock_movements m ON m.tenant_id = di.tenant_id AND m.id = di.movement_id
         WHERE di.active AND m.lot_id = ${lotId}::uuid AND d.unit_id = ANY(${readable}::uuid[])
         GROUP BY 1, 2, 3, 4
         ORDER BY d.disposed_on, d.id`;
      const locations = await lotLocations(tx, { unitIds, lotId });
      const equipmentIds = [...new Set(locations.map((l) => l.equipmentId))];
      const equipmentNames = new Map(
        (
          await tx.coldEquipment.findMany({ where: { id: { in: equipmentIds } }, select: { id: true, name: true } })
        ).map((e) => [e.id, e.name]),
      );
      const units = unitIds
        .map((unitId) => {
          const unit = unitOf(auth, unitId);
          const sumOf = (...kinds: string[]) =>
            flows.filter((f) => f.unitId === unitId && kinds.includes(f.kind)).reduce((s, f) => s + f.doses, 0);
          const lostBy = new Map<StockLossReason, number>();
          for (const f of flows.filter((x) => x.unitId === unitId && x.kind === 'loss')) {
            const reason = lossReasonOf(f.reason);
            lostBy.set(reason, (lostBy.get(reason) ?? 0) - f.doses);
          }
          const balance = balances.find((b) => b.unitId === unitId);
          const onHand = balance?.onHand ?? 0;
          const expired = dateOf(lot.expiresOn) < todayIn(unit?.timezone ?? 'America/Sao_Paulo', now);
          const location = locations.find((l) => l.unitId === unitId);
          return {
            unitId,
            unitName: unit?.name ?? '',
            onHand,
            available: expired ? 0 : Math.max(0, onHand - (balance?.reserved ?? 0) - (balance?.blocked ?? 0)),
            reserved: balance?.reserved ?? 0,
            blocked: balance?.blocked ?? 0,
            expired: expired ? onHand : 0,
            received: sumOf('entry', 'opening', 'reversal'),
            transferredIn: sumOf('transfer_in'),
            transferredOut: -sumOf('transfer_out'),
            applied: applications.find((a) => a.unitId === unitId)?.n ?? 0,
            lost: -sumOf('loss'),
            lostByReason: [...lostBy.entries()]
              .filter(([, doses]) => doses > 0)
              .map(([reason, doses]) => ({ reason, doses }))
              .sort((a, b) => b.doses - a.doses),
            disposed: disposedRows.filter((d) => d.unitId === unitId).reduce((s, d) => s + d.doses, 0),
            adjusted: sumOf('adjust_in', 'adjust_out', 'return_to_supplier'),
            equipmentName: location ? (equipmentNames.get(location.equipmentId) ?? null) : null,
          };
        })
        .sort((a, b) => a.unitName.localeCompare(b.unitName));

      const receipts = await tx.$queryRaw<
        {
          receiptId: string;
          unitId: string;
          supplierName: string | null;
          invoiceNumber: number;
          invoiceKey: string;
          receivedAt: Date;
          doses: number;
          bonus: boolean;
        }[]
      >`
        SELECT rc.id AS "receiptId", rc.unit_id AS "unitId", coalesce(su.trade_name, su.corporate_name) AS "supplierName",
               rc.invoice_number AS "invoiceNumber", rc.invoice_key AS "invoiceKey", rc.received_at AS "receivedAt",
               sum(il.doses)::int AS doses, bool_or(ri.is_bonus) AS bonus
          FROM stock_receipt_item_lots il
          JOIN stock_receipt_items ri ON ri.tenant_id = il.tenant_id AND ri.id = il.receipt_item_id
          JOIN stock_receipts rc ON rc.tenant_id = ri.tenant_id AND rc.id = ri.receipt_id
          LEFT JOIN suppliers su ON su.tenant_id = rc.tenant_id AND su.id = rc.supplier_id
         WHERE il.lot_id = ${lotId}::uuid AND rc.reversed_at IS NULL AND rc.unit_id = ANY(${readable}::uuid[])
         GROUP BY 1, 2, 3, 4, 5, 6
         ORDER BY rc.received_at, rc.id`;
      const transfers = await tx.$queryRaw<
        {
          transferId: string;
          fromUnitId: string;
          toUnitId: string;
          doses: number;
          status: string;
          sentAt: Date | null;
          receivedAt: Date | null;
        }[]
      >`
        SELECT t.id AS "transferId", t.from_unit_id AS "fromUnitId", t.to_unit_id AS "toUnitId",
               sum(tl.doses_sent)::int AS doses, t.status, t.dispatched_at AS "sentAt", t.received_at AS "receivedAt"
          FROM stock_transfer_lines tl
          JOIN stock_transfers t ON t.tenant_id = tl.tenant_id AND t.id = tl.transfer_id
         WHERE tl.lot_id = ${lotId}::uuid
           AND (t.from_unit_id = ANY(${readable}::uuid[]) OR t.to_unit_id = ANY(${readable}::uuid[]))
         GROUP BY 1, 2, 3, 5, 6, 7
         ORDER BY t.dispatched_at NULLS LAST, t.id`;
      const blocks = await tx.stockBlock.findMany({
        where: { lotId, unitId: { in: readable } },
        select: {
          id: true,
          unitId: true,
          origin: true,
          quarantineReason: true,
          reason: true,
          dosesInitial: true,
          dosesRemaining: true,
          createdAt: true,
          endedAt: true,
        },
        orderBy: { createdAt: 'asc' },
      });
      const evaluations = await tx.stockBlockEvaluation.findMany({
        where: { blockId: { in: blocks.map((b) => b.id) } },
        select: { blockId: true, decision: true, doses: true, evaluatedAt: true },
        orderBy: { evaluatedAt: 'asc' },
      });
      const recalls = await tx.stockRecall.findMany({
        where: {
          lotNumber: lot.lotNumber,
          OR: [
            { vaccineId: lot.product.vaccine.id },
            ...(lot.product.manufacturer
              ? [{ manufacturer: { equals: lot.product.manufacturer, mode: 'insensitive' as const } }]
              : []),
          ],
        },
        select: { id: true, reason: true, active: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      });

      // As pessoas vacinadas: só nas unidades em que a pessoa lê as aplicações (seção 39).
      const withApplications = applications.filter((a) => a.n > 0).map((a) => a.unitId);
      const peopleUnits = withApplications.filter((id) => hasAt(auth.grants, id, 'applications.read'));
      const peopleRestricted = peopleUnits.length < withApplications.length;
      const rows =
        peopleUnits.length === 0
          ? []
          : await tx.$queryRaw<
              { applicationId: string; patientId: string; appliedAt: Date; unitId: string; appliedBy: string }[]
            >`
              SELECT a.id AS "applicationId", a.patient_person_id AS "patientId", a.applied_at AS "appliedAt",
                     a.unit_id AS "unitId", a.applied_by AS "appliedBy"
                FROM vaccine_applications a
               WHERE a.lot_id = ${lotId}::uuid AND a.reversed_at IS NULL AND a.unit_id = ANY(${peopleUnits}::uuid[])
               ORDER BY a.applied_at DESC, a.id DESC
               LIMIT ${STOCK_TRACE_MAX_PEOPLE + 1}`;
      const peopleTruncated = rows.length > STOCK_TRACE_MAX_PEOPLE;
      const shown = rows.slice(0, STOCK_TRACE_MAX_PEOPLE);
      const patientNames = await this.patientNames(
        tx,
        shown.map((r) => r.patientId),
      );
      const professionals = await userNames(
        tx,
        shown.map((r) => r.appliedBy),
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'stock.lot_traced',
          entityType: 'stock_lot',
          entityId: lot.id,
          entityLabel: lot.lotNumber,
          changes: { lotNumber: lot.lotNumber, units: units.length, people: shown.length, peopleRestricted },
        },
        tx,
      );
      const unitName = (id: string) => unitOf(auth, id)?.name ?? 'Outra unidade';
      return {
        lot: toLotRef(lot),
        vaccineName: lot.product.vaccine.name,
        presentationName: lot.product.tradeName,
        manufacturer: lot.product.manufacturer,
        receipts: receipts.map((r) => ({
          receiptId: r.receiptId,
          unitId: r.unitId,
          unitName: unitName(r.unitId),
          supplierName: r.supplierName,
          invoiceNumber: String(r.invoiceNumber),
          invoiceKey: r.invoiceKey,
          receivedAt: r.receivedAt.toISOString(),
          doses: r.doses,
          bonus: r.bonus,
        })),
        units,
        transfers: transfers.map((t) => ({
          transferId: t.transferId,
          fromUnitName: unitName(t.fromUnitId),
          toUnitName: unitName(t.toUnitId),
          doses: t.doses,
          status: t.status,
          sentAt: t.sentAt?.toISOString() ?? null,
          receivedAt: t.receivedAt?.toISOString() ?? null,
        })),
        blocks: blocks.map((b) => ({
          id: b.id,
          unitName: unitName(b.unitId),
          origin: b.origin,
          quarantineReason: (b.quarantineReason as StockQuarantineReason | null) ?? null,
          reason: b.reason,
          dosesInitial: b.dosesInitial,
          dosesRemaining: b.dosesRemaining,
          createdAt: b.createdAt.toISOString(),
          endedAt: b.endedAt?.toISOString() ?? null,
          evaluations: evaluations
            .filter((e) => e.blockId === b.id)
            .map((e) => ({
              decision: e.decision as StockEvaluationDecision,
              doses: e.doses,
              at: e.evaluatedAt.toISOString(),
            })),
        })),
        recalls: recalls.map((r) => ({
          id: r.id,
          reason: r.reason,
          active: r.active,
          createdAt: r.createdAt.toISOString(),
        })),
        disposals: disposedRows.map((d) => ({
          disposalId: d.disposalId,
          unitName: unitName(d.unitId),
          destination: d.destination as StockDisposalDestination,
          disposedOn: dateOf(d.disposedOn),
          doses: d.doses,
        })),
        applicationsByUnit: applications
          .map((a) => ({ unitId: a.unitId, unitName: unitName(a.unitId), doses: a.n }))
          .sort((a, b) => a.unitName.localeCompare(b.unitName)),
        people: shown.map((r) => ({
          applicationId: r.applicationId,
          patientId: r.patientId,
          patientName: patientNames.get(r.patientId)?.name ?? '',
          appliedAt: r.appliedAt.toISOString(),
          unitName: unitName(r.unitId),
          professionalName: professionals.get(r.appliedBy) ?? null,
        })),
        peopleRestricted,
        peopleTruncated,
      };
    });
  }

  // ================================================================ relatório do recolhimento

  async recallReport(auth: RequestAuth, client: ClientInfo, recallId: string): Promise<StockRecallReport> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read');
    return this.db.run(async (tx) => {
      const recall = await tx.stockRecall.findUnique({
        where: { id: recallId },
        select: {
          id: true,
          vaccineId: true,
          manufacturer: true,
          lotNumber: true,
          reason: true,
          active: true,
          createdAt: true,
          createdBy: true,
          endedAt: true,
          endedBy: true,
          endReason: true,
          vaccine: { select: { name: true } },
        },
      });
      if (!recall || readable.length === 0) throw new ProblemException('resource.not_found');
      // Os lotes do recolhimento: o mesmo critério do registro (número, e a vacina ou o fabricante).
      const lots = await tx.stockLot.findMany({
        where: {
          lotNumber: recall.lotNumber,
          product: {
            OR: [
              ...(recall.vaccineId ? [{ vaccineId: recall.vaccineId }] : []),
              ...(recall.manufacturer
                ? [{ manufacturer: { equals: recall.manufacturer, mode: 'insensitive' as const } }]
                : []),
            ],
          },
        },
        select: { id: true },
      });
      const lotIds = lots.map((l) => l.id);
      const balances = await tx.stockBalance.findMany({
        where: { lotId: { in: lotIds }, unitId: { in: readable } },
        select: { unitId: true, lotId: true, onHand: true },
      });
      const blocks = await tx.stockBlock.findMany({
        where: { recallId, unitId: { in: readable } },
        select: { id: true, unitId: true, lotId: true, dosesRemaining: true, endedAt: true },
      });
      const applied = await tx.$queryRaw<{ unitId: string; lotId: string; n: number }[]>`
        SELECT unit_id AS "unitId", lot_id AS "lotId", count(*)::int AS n FROM vaccine_applications
         WHERE lot_id = ANY(${lotIds}::uuid[]) AND unit_id = ANY(${readable}::uuid[])
           AND reversed_at IS NULL AND applied_at < ${recall.createdAt}
         GROUP BY 1, 2`;
      const affected = await tx.$queryRaw<{ unitId: string; appointments: number; withoutDose: number }[]>`
        SELECT b.unit_id AS "unitId", count(DISTINCT i.appointment_id)::int AS appointments,
               count(DISTINCT i.appointment_id) FILTER (
                 WHERE i.status = 'open' AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service')
                   AND NOT EXISTS (SELECT 1 FROM appointment_reservations ar
                                    WHERE ar.tenant_id = i.tenant_id AND ar.item_id = i.id AND ar.ended_at IS NULL)
               )::int AS "withoutDose"
          FROM stock_block_appointment_items bi
          JOIN stock_blocks b ON b.tenant_id = bi.tenant_id AND b.id = bi.block_id
          JOIN appointment_items i ON i.tenant_id = bi.tenant_id AND i.id = bi.item_id
          JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
         WHERE b.recall_id = ${recallId}::uuid AND b.unit_id = ANY(${readable}::uuid[])
         GROUP BY 1`;
      const unitIds = [
        ...new Set([
          ...blocks.map((b) => b.unitId),
          ...balances.filter((b) => b.onHand > 0).map((b) => b.unitId),
          ...applied.map((a) => a.unitId),
        ]),
      ];
      const units = unitIds
        .map((unitId) => ({
          unitId,
          unitName: unitOf(auth, unitId)?.name ?? '',
          lotIds: [
            ...new Set([
              ...blocks.filter((b) => b.unitId === unitId).map((b) => b.lotId),
              ...balances.filter((b) => b.unitId === unitId && b.onHand > 0).map((b) => b.lotId),
              ...applied.filter((a) => a.unitId === unitId).map((a) => a.lotId),
            ]),
          ],
          onHand: balances.filter((b) => b.unitId === unitId).reduce((s, b) => s + b.onHand, 0),
          blocked: blocks
            .filter((b) => b.unitId === unitId && b.endedAt === null)
            .reduce((s, b) => s + b.dosesRemaining, 0),
          appointmentsAffected: affected.find((a) => a.unitId === unitId)?.appointments ?? 0,
          appointmentsWithoutDose: affected.find((a) => a.unitId === unitId)?.withoutDose ?? 0,
          appliedBefore: applied.filter((a) => a.unitId === unitId).reduce((s, a) => s + a.n, 0),
        }))
        .sort((a, b) => a.unitName.localeCompare(b.unitName));

      // As pessoas a avisar: só nas unidades em que a pessoa lê as aplicações E os pacientes.
      const withApplications = [...new Set(applied.map((a) => a.unitId))];
      const peopleUnits = withApplications.filter(
        (id) => hasAt(auth.grants, id, 'applications.read') && hasAt(auth.grants, id, 'patients.read'),
      );
      const peopleRestricted = peopleUnits.length < withApplications.length;
      const rows =
        peopleUnits.length === 0
          ? []
          : await tx.$queryRaw<{ patientId: string; appliedAt: Date; unitId: string; appliedBy: string }[]>`
              SELECT a.patient_person_id AS "patientId", a.applied_at AS "appliedAt", a.unit_id AS "unitId",
                     a.applied_by AS "appliedBy"
                FROM vaccine_applications a
               WHERE a.lot_id = ANY(${lotIds}::uuid[]) AND a.unit_id = ANY(${peopleUnits}::uuid[])
                 AND a.reversed_at IS NULL AND a.applied_at < ${recall.createdAt}
               ORDER BY a.applied_at DESC, a.id DESC
               LIMIT ${STOCK_TRACE_MAX_PEOPLE + 1}`;
      const peopleTruncated = rows.length > STOCK_TRACE_MAX_PEOPLE;
      const shown = rows.slice(0, STOCK_TRACE_MAX_PEOPLE);
      const patients = await this.patientNames(
        tx,
        shown.map((r) => r.patientId),
      );
      const names = await userNames(tx, [...shown.map((r) => r.appliedBy), recall.createdBy, recall.endedBy]);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'stock.recall_report_viewed',
          entityType: 'stock_recall',
          entityId: recall.id,
          entityLabel: recall.lotNumber,
          changes: { lotNumber: recall.lotNumber, units: units.length, people: shown.length, peopleRestricted },
        },
        tx,
      );
      return {
        recall: {
          id: recall.id,
          lotNumber: recall.lotNumber,
          vaccineName: recall.vaccine?.name ?? null,
          manufacturer: recall.manufacturer,
          reason: recall.reason,
          active: recall.active,
          created: stampOf(names, recall.createdAt, recall.createdBy)!,
          ended: recall.endedAt
            ? { ...stampOf(names, recall.endedAt, recall.endedBy)!, reason: recall.endReason ?? '' }
            : null,
        },
        generatedAt: this.clock.now().toISOString(),
        units,
        people: shown.map((r) => ({
          patientId: r.patientId,
          patientName: patients.get(r.patientId)?.name ?? '',
          phone: patients.get(r.patientId)?.phone ?? null,
          appliedAt: r.appliedAt.toISOString(),
          unitName: unitOf(auth, r.unitId)?.name ?? '',
          professionalName: names.get(r.appliedBy) ?? null,
        })),
        peopleRestricted,
        peopleTruncated,
      };
    });
  }

  private async patientNames(
    tx: TenantTransactionClient,
    ids: readonly string[],
  ): Promise<Map<string, { name: string; phone: string | null }>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.patient.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, fullName: true, socialName: true, phone1: true, phone2: true },
    });
    return new Map(rows.map((p) => [p.id, { name: displayNameOf(p), phone: p.phone1 ?? p.phone2 ?? null }]));
  }
}
