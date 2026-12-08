import { Injectable } from '@nestjs/common';
import {
  addDays,
  centsToMoney,
  instantOf,
  localDateTimeOf,
  PACKAGE_REPORT_MAX_DAYS,
  type PackageDemand,
  type PackageDemandQuery,
  type PackageReport,
  type PackageReportQuery,
} from '@sl/contracts';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { packageDoses } from '../sales/sale-packages.js';
import { packageItemAmounts } from './package-amounts.js';

const OPEN = ['pending', 'scheduled', 'reserved'];
const ACTIVE_APPOINTMENT = ['scheduled', 'confirmed', 'arrived', 'in_service'];
const DAY_MS = 24 * 60 * 60 * 1000;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

interface Counts {
  applied: number;
  pending: number;
  scheduled: number;
  expired: number;
}
const zero = (): Counts => ({ applied: 0, pending: 0, scheduled: 0, expired: 0 });

function assertPeriod(from: string, to: string): void {
  if (to < from) throw fieldError('to', 'O fim do período vem depois do início');
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
  if (span > PACKAGE_REPORT_MAX_DAYS) {
    throw fieldError('from', `Consulte até ${String(PACKAGE_REPORT_MAX_DAYS)} dias por vez`);
  }
}

/**
 * M09, C-27 (pedido de 28/11/2026, seção 5): o resumo dos pacotes da unidade (vendidos, recebido e a receber, doses
 * aplicadas e pendentes, pessoas a chamar) e a demanda para as compras (doses a entregar, agendadas e o estoque por
 * unidade). Só contagens e valores, sem nomes de pessoas.
 */
@Injectable()
export class PackageReportsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
  ) {}

  async summary(auth: RequestAuth, q: PackageReportQuery): Promise<PackageReport> {
    const unit = auth.units.find((u) => u.id === q.unitId);
    if (!unit || !(hasAt(auth.grants, unit.id, 'sales.read') || hasAt(auth.grants, unit.id, 'reports.read'))) {
      throw fieldError('unitId', 'Selecione uma unidade em que você consulta os relatórios');
    }
    assertPeriod(q.from, q.to);
    const start = instantOf(q.from, '00:00', unit.timezone);
    const end = instantOf(addDays(q.to, 1), '00:00', unit.timezone);
    const now = this.clock.now();
    const today = localDateTimeOf(now, unit.timezone).date;
    const pkg = q.packageId ?? null;
    const vac = q.vaccineId ?? null;
    return this.db.run(async (tx) => {
      // Vendidos no período na unidade (com o pacote e, se pedido, que tenham a vacina na composição vendida).
      const sold = await tx.$queryRaw<{ id: string; packageId: string }[]>`
        SELECT i.id, i.package_id AS "packageId"
          FROM sale_items i
          JOIN sales s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id
         WHERE i.item_kind = 'package' AND s.unit_id = ${unit.id}::uuid
           AND s.confirmed_at >= ${start} AND s.confirmed_at < ${end}
           AND (${pkg}::uuid IS NULL OR i.package_id = ${pkg}::uuid)
           AND (${vac}::uuid IS NULL OR EXISTS (
             SELECT 1 FROM vaccine_package_items pi
              WHERE pi.tenant_id = i.tenant_id AND pi.version_id = i.package_version_id AND pi.vaccine_id = ${vac}::uuid))`;
      const amounts = await packageItemAmounts(
        tx,
        sold.map((r) => r.id),
      );
      // Aplicadas no período na unidade, das doses de pacote (sem as estornadas).
      const applied = await tx.$queryRaw<{ packageId: string; vaccineId: string; n: number }[]>`
        SELECT i.package_id AS "packageId", a.vaccine_id AS "vaccineId", count(*)::int AS n
          FROM vaccine_applications a
          JOIN dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
          JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
         WHERE i.item_kind = 'package' AND a.unit_id = ${unit.id}::uuid AND a.reversed_at IS NULL
           AND a.applied_at >= ${start} AND a.applied_at < ${end}
           AND (${pkg}::uuid IS NULL OR i.package_id = ${pkg}::uuid)
           AND (${vac}::uuid IS NULL OR a.vaccine_id = ${vac}::uuid)
         GROUP BY 1, 2`;
      // Hoje: as doses de pacote a aplicar vendidas na unidade.
      const open = await tx.doseEntitlement.findMany({
        where: {
          soldUnitId: unit.id,
          packageItemPosition: { not: null },
          status: { in: OPEN },
          ...(vac ? { vaccineId: vac } : {}),
          ...(pkg ? { item: { packageId: pkg } } : {}),
        },
        select: {
          id: true,
          saleItemId: true,
          vaccineId: true,
          status: true,
          usableUntil: true,
          beneficiaryPersonId: true,
          packageItemPosition: true,
          listPrice: true,
          allocatedAmount: true,
          item: { select: { packageId: true } },
        },
        take: 20000,
      });
      const timeline = await packageDoses(
        tx,
        open.filter((d) => d.status === 'pending'),
        now,
      );

      const byPackage = new Map<
        string,
        { sold: number; total: bigint; received: bigint; toReceive: bigint; doses: Counts }
      >();
      const byVaccine = new Map<string, Counts>();
      const packageEntry = (id: string) => {
        let e = byPackage.get(id);
        if (!e) {
          e = { sold: 0, total: 0n, received: 0n, toReceive: 0n, doses: zero() };
          byPackage.set(id, e);
        }
        return e;
      };
      const vaccineEntry = (id: string) => {
        let e = byVaccine.get(id);
        if (!e) {
          e = zero();
          byVaccine.set(id, e);
        }
        return e;
      };
      const totals = { packages: 0, total: 0n, received: 0n, toReceive: 0n };
      for (const r of sold) {
        const value = amounts.get(r.id)!;
        const e = packageEntry(r.packageId);
        e.sold += 1;
        e.total += value.total;
        e.received += value.paid;
        e.toReceive += value.toReceive;
        totals.packages += 1;
        totals.total += value.total;
        totals.received += value.paid;
        totals.toReceive += value.toReceive;
      }
      const all = zero();
      for (const r of applied) {
        packageEntry(r.packageId).doses.applied += r.n;
        vaccineEntry(r.vaccineId).applied += r.n;
        all.applied += r.n;
      }
      const toCall = new Set<string>();
      let toCallDoses = 0;
      for (const d of open) {
        const until = d.usableUntil ? d.usableUntil.toISOString().slice(0, 10) : null;
        const kind: keyof Counts =
          until !== null && today > until ? 'expired' : d.status === 'pending' ? 'pending' : 'scheduled';
        packageEntry(d.item.packageId!).doses[kind] += 1;
        vaccineEntry(d.vaccineId)[kind] += 1;
        all[kind] += 1;
        // A chamar: a aplicar, sem agendamento, com a previsão até o fim do período.
        const due = timeline.get(d.id)?.dueAt;
        if (kind === 'pending' && due && Date.parse(due) < end.getTime() && d.beneficiaryPersonId) {
          toCall.add(d.beneficiaryPersonId);
          toCallDoses += 1;
        }
      }
      const [packages, vaccines] = await Promise.all([
        tx.vaccinePackage.findMany({ where: { id: { in: [...byPackage.keys()] } }, select: { id: true, name: true } }),
        tx.vaccine.findMany({ where: { id: { in: [...byVaccine.keys()] } }, select: { id: true, name: true } }),
      ]);
      const packageName = new Map(packages.map((p) => [p.id, p.name]));
      const vaccineName = new Map(vaccines.map((v) => [v.id, v.name]));
      return {
        unitId: unit.id,
        from: q.from,
        to: q.to,
        packageId: pkg,
        vaccineId: vac,
        sold: {
          packages: totals.packages,
          total: centsToMoney(totals.total),
          received: centsToMoney(totals.received),
          toReceive: centsToMoney(totals.toReceive),
        },
        doses: all,
        toCall: { people: toCall.size, doses: toCallDoses },
        byPackage: [...byPackage.entries()]
          .map(([id, e]) => ({
            packageId: id,
            packageName: packageName.get(id) ?? '',
            sold: e.sold,
            total: centsToMoney(e.total),
            received: centsToMoney(e.received),
            toReceive: centsToMoney(e.toReceive),
            doses: e.doses,
          }))
          .sort((a, b) => a.packageName.localeCompare(b.packageName, 'pt-BR')),
        byVaccine: [...byVaccine.entries()]
          .map(([id, doses]) => ({ vaccineId: id, vaccineName: vaccineName.get(id) ?? '', doses }))
          .sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, 'pt-BR')),
      };
    });
  }

  async demand(auth: RequestAuth, q: PackageDemandQuery): Promise<PackageDemand> {
    const scope = [
      ...new Set([
        ...unitsWith(auth.grants, auth.units, 'stock.read'),
        ...unitsWith(auth.grants, auth.units, 'sales.read'),
        ...unitsWith(auth.grants, auth.units, 'reports.read'),
      ]),
    ];
    if (q.unitId && !scope.includes(q.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você consulta o estoque ou as vendas');
    }
    assertPeriod(q.from, q.to);
    const unitIds = q.unitId ? [q.unitId] : scope;
    const vac = q.vaccineId ?? null;
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      if (unitIds.length === 0) return { from: q.from, to: q.to, unitIds, items: [] };
      // A entregar: doses vendidas a aplicar (a de pacote vencida não conta: o valor volta pelo cancelamento).
      const deliver = await tx.$queryRaw<{ vaccineId: string; isPackage: boolean; n: number }[]>`
        SELECT e.vaccine_id AS "vaccineId", (e.package_item_position IS NOT NULL) AS "isPackage", count(*)::int AS n
          FROM dose_entitlements e
          JOIN units u ON u.tenant_id = e.tenant_id AND u.id = e.sold_unit_id
         WHERE e.sold_unit_id = ANY (${unitIds}::uuid[]) AND e.status IN ('pending', 'scheduled', 'reserved')
           AND (e.usable_until IS NULL OR e.usable_until >= (${now}::timestamptz AT TIME ZONE u.timezone)::date)
           AND (${vac}::uuid IS NULL OR e.vaccine_id = ${vac}::uuid)
         GROUP BY 1, 2`;
      // Agendadas no período: as doses em aberto de agendamentos ativos, no dia de cada unidade.
      const scheduled = await tx.$queryRaw<{ vaccineId: string; n: number }[]>`
        SELECT i.vaccine_id AS "vaccineId", count(*)::int AS n
          FROM appointment_items i
          JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
          JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
         WHERE a.unit_id = ANY (${unitIds}::uuid[]) AND a.status = ANY (${ACTIVE_APPOINTMENT}::text[])
           AND i.status = 'open'
           AND (a.starts_at AT TIME ZONE u.timezone)::date BETWEEN ${q.from}::date AND ${q.to}::date
           AND (${vac}::uuid IS NULL OR i.vaccine_id = ${vac}::uuid)
         GROUP BY 1`;
      // Estoque de hoje por unidade, nos lotes não vencidos no fuso dela.
      const stock = await tx.$queryRaw<{ vaccineId: string; unitId: string; available: number; reserved: number }[]>`
        SELECT p.vaccine_id AS "vaccineId", b.unit_id AS "unitId",
               sum(b.on_hand - b.reserved - b.blocked)::int AS available, sum(b.reserved)::int AS reserved
          FROM stock_balances b
          JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
          JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
          JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
         WHERE b.unit_id = ANY (${unitIds}::uuid[])
           AND l.expires_on >= (${now}::timestamptz AT TIME ZONE u.timezone)::date
           AND (${vac}::uuid IS NULL OR p.vaccine_id = ${vac}::uuid)
         GROUP BY 1, 2`;
      const ids = [
        ...new Set([
          ...deliver.map((r) => r.vaccineId),
          ...scheduled.map((r) => r.vaccineId),
          ...stock.map((r) => r.vaccineId),
        ]),
      ];
      const [vaccines, units] = await Promise.all([
        tx.vaccine.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
        tx.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true, name: true } }),
      ]);
      const unitName = new Map(units.map((u) => [u.id, u.name]));
      const items = vaccines
        .map((v) => {
          const own = stock.filter((s) => s.vaccineId === v.id);
          const available = own.reduce((n, s) => n + s.available, 0);
          const reserved = own.reduce((n, s) => n + s.reserved, 0);
          const inPeriod = scheduled.find((s) => s.vaccineId === v.id)?.n ?? 0;
          return {
            vaccineId: v.id,
            vaccineName: v.name,
            toDeliver: {
              packages: deliver.find((d) => d.vaccineId === v.id && d.isPackage)?.n ?? 0,
              single: deliver.find((d) => d.vaccineId === v.id && !d.isPackage)?.n ?? 0,
            },
            scheduled: inPeriod,
            stock: own
              .map((s) => ({ unitId: s.unitId, unitName: unitName.get(s.unitId) ?? '', available: s.available }))
              .sort((a, b) => a.unitName.localeCompare(b.unitName, 'pt-BR')),
            // As reservadas já cobrem parte do agendado; falta o que passa do disponível mais o reservado.
            missingForScheduled: Math.max(0, inPeriod - available - reserved),
          };
        })
        .sort((a, b) => a.vaccineName.localeCompare(b.vaccineName, 'pt-BR'));
      return { from: q.from, to: q.to, unitIds, items };
    });
  }
}
