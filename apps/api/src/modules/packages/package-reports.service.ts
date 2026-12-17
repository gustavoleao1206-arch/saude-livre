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
import { packageDueById } from '../sales/sale-packages.js';
import { packageDemand } from './package-demand.js';
import { packageItemAmounts } from './package-amounts.js';

const OPEN = ['pending', 'scheduled', 'reserved'];
const BATCH_SIZE = 1000;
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
    return this.db.run(
      async (tx) => {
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
        for (let first = 0; first < sold.length; first += BATCH_SIZE) {
          const rows = sold.slice(first, first + BATCH_SIZE);
          const amounts = await packageItemAmounts(
            tx,
            rows.map((r) => r.id),
          );
          for (const r of rows) {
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
        }
        const all = zero();
        for (const r of applied) {
          packageEntry(r.packageId).doses.applied += r.n;
          vaccineEntry(r.vaccineId).applied += r.n;
          all.applied += r.n;
        }
        const toCall = new Set<string>();
        let toCallDoses = 0;
        // Hoje: as doses de pacote a aplicar vendidas na unidade.
        const getOpen = (after: string | undefined) =>
          tx.doseEntitlement.findMany({
            orderBy: { id: 'asc' },
            where: {
              soldUnitId: unit.id,
              ...(after ? { id: { gt: after } } : {}),
              item: { itemKind: 'package', packageId: pkg ?? { not: null } },
              packageItemPosition: { not: null },
              status: { in: OPEN },
              ...(vac ? { vaccineId: vac } : {}),
            },
            select: {
              id: true,
              saleItemId: true,
              vaccineId: true,
              status: true,
              usableUntil: true,
              beneficiaryPersonId: true,
              item: { select: { packageId: true } },
            },
            take: BATCH_SIZE,
          });
        let after: string | undefined;
        for (;;) {
          const open = await getOpen(after);
          if (!open.length) break;
          const timeline = await packageDueById(
            tx,
            open.filter((d) => d.status === 'pending'),
            now,
          );
          for (const d of open) {
            const until = d.usableUntil ? d.usableUntil.toISOString().slice(0, 10) : null;
            const kind: keyof Counts =
              until !== null && today > until ? 'expired' : d.status === 'pending' ? 'pending' : 'scheduled';
            packageEntry(d.item.packageId!).doses[kind] += 1;
            vaccineEntry(d.vaccineId)[kind] += 1;
            all[kind] += 1;
            // A chamar: a aplicar, sem agendamento, com a previsão até o fim do período.
            const due = timeline.get(d.id);
            if (kind === 'pending' && due && Date.parse(due) < end.getTime() && d.beneficiaryPersonId) {
              toCall.add(d.beneficiaryPersonId);
              toCallDoses += 1;
            }
          }
          if (open.length < BATCH_SIZE) break;
          after = open[open.length - 1]!.id;
        }
        const [packages, vaccines] = await Promise.all([
          tx.vaccinePackage.findMany({
            where: { id: { in: [...byPackage.keys()] } },
            select: { id: true, name: true },
          }),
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
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async demand(auth: RequestAuth, q: PackageDemandQuery, selectedUnits?: readonly string[]): Promise<PackageDemand> {
    const scope = [
      ...new Set([
        ...unitsWith(auth.grants, auth.units, 'stock.read'),
        ...unitsWith(auth.grants, auth.units, 'sales.read'),
        ...unitsWith(auth.grants, auth.units, 'reports.read'),
      ]),
    ];
    const requested = new Set(q.unitId ? [q.unitId] : (selectedUnits ?? scope));
    if ([...requested].some((id) => !scope.includes(id))) {
      throw fieldError('unitId', 'Selecione uma unidade em que você consulta o estoque ou as vendas');
    }
    assertPeriod(q.from, q.to);
    const units = auth.units.filter((u) => requested.has(u.id));
    const now = this.clock.now();
    return this.db.run((tx) => packageDemand(tx, units, q, now), { isolationLevel: 'RepeatableRead' });
  }
}
