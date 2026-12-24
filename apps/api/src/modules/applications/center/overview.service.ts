import { Injectable } from '@nestjs/common';
import type {
  VaccinationOfficialState,
  VaccinationOrigin,
  VaccinationOverview,
  VaccinationOverviewFilters,
  VaccinationOverviewNumbers,
  VaccinationRevenueFilters,
  VaccinationRevenuePage,
} from '@sl/contracts';
import type { AccessibleUnit, RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { joinSql, type Sql, sql } from '../../../core/db/sql.js';
import { CursorCodec, pageFrom } from '../../../core/pagination/cursor.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { OfficialRecordsService } from '../../official-records/official-records.service.js';
import { isoDateOf, todayIn } from '../../patients/patient-rules.js';
import { clinicalUnits, idsOf, scopeOf, unitsThat, zoneOf } from './center-access.js';
import { openDoses, originKindOf, PAYMENT_STATUS } from './open-doses.js';
import { parseSearch } from './person-search.js';
import { VaccinationRecordsService } from './records.service.js';
import { returnsRows } from './returns-sql.js';
import { attendances, inRoomNow, startedBetween } from './room-sql.js';
import { attendanceFilter } from './room.service.js';

const CODE = 'dashboard.management.read';
const NO_SEARCH = parseSearch('', null);
type Decimal = { toString(): string };
interface WaitRow {
  unit_id: string;
  professional_id: string;
  measured: number;
  wait_minutes: number;
  without_arrival: number;
  finished: number;
  service_minutes: number;
}

/**
 * A Visão geral da gestão (ADR-0074): os números de cada unidade e o consolidado, pelas mesmas regras das listas que eles abrem.
 * O faturamento é a receita já reconhecida na aplicação (ADR-0055), na unidade que vendeu: nenhuma venda conta em duas unidades.
 */
@Injectable()
export class VaccinationOverviewService {
  constructor(
    private readonly db: TenantDb,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly records: VaccinationRecordsService,
    private readonly official: OfficialRecordsService,
  ) {}

  async overview(auth: RequestAuth, input: VaccinationOverviewFilters): Promise<VaccinationOverview> {
    const scope = scopeOf(unitsThat(auth, CODE), input.unitId);
    const units = idsOf(scope);
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    const clinical = idsOf(clinicalUnits(auth)).filter((id) => units.includes(id));
    const sales = idsOf(unitsThat(auth, 'sales.read')).filter((id) => units.includes(id));
    const { from, to, vaccineId, professionalId } = input;
    const official = new Map<string, VaccinationOfficialState>();
    for (const u of unitsThat(auth, 'applications.read').filter((x) => units.includes(x.id))) {
      const s = await this.official.summary(auth, u.id);
      official.set(u.id, {
        enabled: s.provider !== 'disabled',
        pending: s.pending + s.processing,
        errors: s.error,
        review: s.review ?? 0,
        late: s.late ?? 0,
      });
    }
    return this.db.run(
      async (tx) => {
        const rooms = await this.rooms(tx, now, units, vaccineId);
        const waits = await this.waits(tx, units, input);
        const today = await this.records.countByUnit(tx, clinical, { vaccineId, professionalId }, { today: now });
        const applied = await this.records.countByUnit(tx, clinical, { vaccineId, professionalId, from, to });
        const people = await this.records.byProfessional(tx, clinical, { vaccineId, professionalId, from, to });
        const open = await tx.$queryRaw<{ unit_id: string; open: number; paid: number }[]>`
          WITH ${openDoses({
            tenantId,
            now,
            where: sql`coalesce(ap.unit_id, e.sold_unit_id) = ANY (${units}::uuid[])
              ${vaccineId ? sql`AND e.vaccine_id = ${vaccineId}::uuid` : sql``}`,
          })}
          SELECT d.unit_id, count(*)::int AS open,
                 count(*) FILTER (WHERE ${PAYMENT_STATUS.paid(sql`d.payment_status`)}
                                    AND d.sold_unit_id = ANY (${idsOf(unitsThat(auth, 'sales.read'))}::uuid[]))::int AS paid
            FROM doses d GROUP BY d.unit_id`;
        const overdue = await tx.$queryRaw<{ unit_id: string; n: number }[]>`
          WITH ${returnsRows({ tenantId, now, unitIds: units })}
          SELECT r.unit_id, count(*)::int AS n FROM returns r
           WHERE r.overdue ${vaccineId ? sql`AND r.vaccine_id = ${vaccineId}::uuid` : sql``} GROUP BY r.unit_id`;
        const revenue = await tx.$queryRaw<{ unit_id: string; amount: Decimal; doses: number }[]>`
          SELECT r.unit_id, sum(r.amount) AS amount, sum(r.doses)::int AS doses ${REVENUE_FROM}
           WHERE ${revenueFilter(units, input)} GROUP BY r.unit_id`;
        const openBy = new Map(open.map((r) => [r.unit_id, r]));
        const overdueBy = new Map(overdue.map((r) => [r.unit_id, r.n]));
        const revenueBy = new Map(revenue.map((r) => [r.unit_id, r]));
        const numbers = (ids: readonly string[]): VaccinationOverviewNumbers => {
          const sum = (of: (id: string) => number) => ids.reduce((total, id) => total + of(id), 0);
          const seen = (allowed: readonly string[], of: (id: string) => number): number | null =>
            // Um total de parte das unidades passaria por total de todas: sem acesso a uma delas, ele não aparece.
            ids.every((id) => allowed.includes(id)) ? sum(of) : null;
          return {
            waiting: sum((id) => rooms.get(id)?.waiting ?? 0),
            inService: sum((id) => rooms.get(id)?.in_service ?? 0),
            appliedToday: seen(clinical, (id) => today.get(id) ?? 0),
            paidNotApplied: seen(sales, (id) => openBy.get(id)?.paid ?? 0),
            overdue: sum((id) => overdueBy.get(id) ?? 0),
            open: sum((id) => openBy.get(id)?.open ?? 0),
            applied: seen(clinical, (id) => applied.get(id) ?? 0),
            wait: waitOf(waits.filter((w) => ids.includes(w.unit_id))),
            revenue: {
              amount: (sum((id) => Math.round(Number(revenueBy.get(id)?.amount ?? 0) * 100)) / 100).toFixed(2),
              doses: sum((id) => revenueBy.get(id)?.doses ?? 0),
            },
          };
        };
        return {
          asOf: now.toISOString(),
          today: todayIn(zoneOf(scope), now),
          from,
          to,
          total: numbers(units),
          units: scope.map((u) => ({
            ...numbers([u.id]),
            unit: unitRef(u),
            official: official.get(u.id) ?? null,
          })),
          professionals: clinical.length
            ? people.map((p) => {
                const mine = waits.filter((w) => w.professional_id === p.id && clinical.includes(w.unit_id));
                const finished = mine.reduce((n, w) => n + w.finished, 0);
                const minutes = mine.reduce((n, w) => n + w.service_minutes, 0);
                return {
                  professional: { id: p.id, name: p.name },
                  applied: p.applied,
                  people: p.people,
                  averageServiceMinutes: finished ? Math.round(minutes / finished) : null,
                };
              })
            : null,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private async rooms(tx: TenantTransactionClient, now: Date, units: readonly string[], vaccineId: string | null) {
    const rows = await tx.$queryRaw<{ unit_id: string; waiting: number; in_service: number }[]>`
      WITH ${attendances(inRoomNow(now, units))}
      SELECT r.unit_id, count(*) FILTER (WHERE r.stage = 'waiting')::int AS waiting,
             count(*) FILTER (WHERE r.stage = 'in_service')::int AS in_service
        FROM room r WHERE ${only({ vaccineId, professionalId: null })} GROUP BY r.unit_id`;
    return new Map(rows.map((r) => [r.unit_id, r]));
  }

  /** Os atendimentos iniciados no período: a mesma lista de "Atendimentos iniciados" da sala. */
  private waits(tx: TenantTransactionClient, units: readonly string[], input: VaccinationOverviewFilters) {
    const minutes = (from: Sql, to: Sql) => sql`greatest(0, floor(extract(epoch FROM ${to} - ${from}) / 60))`;
    return tx.$queryRaw<WaitRow[]>`
      WITH ${attendances(startedBetween(units, input.from, input.to))}
      SELECT r.unit_id, r.professional_id, count(r.arrived_at)::int AS measured,
             coalesce(sum(${minutes(sql`r.arrived_at`, sql`r.started_at`)}), 0)::int AS wait_minutes,
             (count(*) - count(r.arrived_at))::int AS without_arrival, count(*) FILTER (WHERE ${ENDED_THAT_DAY})::int AS finished,
             coalesce(sum(${minutes(sql`r.started_at`, sql`r.completed_at`)}) FILTER (WHERE ${ENDED_THAT_DAY}), 0)::int
               AS service_minutes
        FROM room r WHERE ${only(input)} GROUP BY r.unit_id, r.professional_id`;
  }

  /** Os lançamentos que formam o faturamento, do mais recente para trás. */
  async revenue(auth: RequestAuth, input: VaccinationRevenueFilters): Promise<VaccinationRevenuePage> {
    const units = idsOf(scopeOf(unitsThat(auth, CODE), input.unitId));
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = input.cursor ? this.cursors.decodeName('vaccination_revenue', owner, input.cursor) : null;
    const clinical = new Set(idsOf(clinicalUnits(auth)));
    return this.db.run(
      async (tx) => {
        const key = sql`(to_char(r.recognized_on, 'YYYY-MM-DD')) COLLATE "C"`;
        const rows = await tx.$queryRaw<
          {
            id: string;
            kind: 'dose_applied' | 'dose_reversed' | 'adjustment';
            recognized_on: Date;
            amount: Decimal;
            sale_number: number | null;
            vaccine_name: string;
            item_kind: string;
            customer_kind: string;
            package_name: string | null;
            unit_id: string;
            unit_name: string;
            applied_unit_id: string;
            applied_unit_name: string;
            application_id: string;
            sort_key: string;
          }[]
        >`
          SELECT r.id, r.kind, r.recognized_on, r.amount, s.number AS sale_number, v.name AS vaccine_name, i.item_kind,
                 s.customer_kind, vp.name AS package_name, r.unit_id, su.name AS unit_name, a.unit_id AS applied_unit_id,
                 au.name AS applied_unit_name, r.application_id, ${key} AS sort_key
            ${REVENUE_FROM}
            JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
            JOIN units su ON su.tenant_id = r.tenant_id AND su.id = r.unit_id
            JOIN units au ON au.tenant_id = a.tenant_id AND au.id = a.unit_id
            LEFT JOIN vaccine_packages vp ON vp.tenant_id = i.tenant_id AND vp.id = i.package_id
           WHERE ${revenueFilter(units, input)}
             ${after ? sql`AND (${key}, r.id) < (${after.name}::text COLLATE "C", ${after.id}::uuid)` : sql``}
           ORDER BY ${key} DESC, r.id DESC LIMIT ${input.limit + 1}`;
        const page = pageFrom(rows, input.limit, (last) =>
          this.cursors.encodeName('vaccination_revenue', owner, { name: last.sort_key, id: last.id }),
        );
        let total: VaccinationRevenuePage['total'] = null;
        if (!after) {
          const [sum] = await tx.$queryRaw<{ amount: Decimal; entries: number }[]>`
            SELECT coalesce(sum(r.amount), 0) AS amount, count(*)::int AS entries ${REVENUE_FROM}
             WHERE ${revenueFilter(units, input)}`;
          total = { amount: Number(sum?.amount ?? 0).toFixed(2), entries: sum?.entries ?? 0 };
        }
        return {
          items: page.items.map((r) => ({
            id: r.id,
            kind: r.kind,
            on: isoDateOf(r.recognized_on)!,
            amount: Number(r.amount).toFixed(2),
            saleNumber: r.sale_number ?? 0,
            vaccineName: r.vaccine_name,
            origin: originKindOf(r) satisfies VaccinationOrigin,
            packageName: r.package_name,
            soldUnit: { id: r.unit_id, name: r.unit_name },
            appliedUnit: { id: r.applied_unit_id, name: r.applied_unit_name },
            applicationId: clinical.has(r.applied_unit_id) ? r.application_id : null,
          })),
          nextCursor: page.nextCursor,
          total,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}

/** Encerrado por alguém, no dia em que começou: a rotina da noite fecha o esquecido, e a hora dela não mede atendimento. */
const ENDED_THAT_DAY = sql`r.completed_at IS NOT NULL
  AND (r.completed_at AT TIME ZONE r.timezone)::date = (r.started_at AT TIME ZONE r.timezone)::date`;

/** A receita reconhecida com uma aplicação: fora os serviços e o que entrou no caixa antes dela. */
const REVENUE_FROM = sql`
  FROM sale_revenue_entries r
  JOIN vaccine_applications a ON a.tenant_id = r.tenant_id AND a.id = r.application_id
  JOIN sales s ON s.tenant_id = r.tenant_id AND s.id = r.sale_id
  JOIN sale_items i ON i.tenant_id = r.tenant_id AND i.id = r.sale_item_id`;

function revenueFilter(
  units: readonly string[],
  input: { from: string; to: string; vaccineId: string | null; professionalId: string | null },
): Sql {
  const parts: Sql[] = [
    sql`r.unit_id = ANY (${[...units]}::uuid[])`,
    sql`r.recognized_on BETWEEN ${input.from}::date AND ${input.to}::date`,
  ];
  if (input.vaccineId) parts.push(sql`a.vaccine_id = ${input.vaccineId}::uuid`);
  if (input.professionalId) parts.push(sql`a.applied_by = ${input.professionalId}::uuid`);
  return joinSql(parts, ' AND ');
}

const only = (input: { vaccineId: string | null; professionalId: string | null }): Sql =>
  attendanceFilter(
    { vaccineId: input.vaccineId, professionalId: input.professionalId, lot: '', origin: null, payment: null },
    NO_SEARCH,
    [],
  );

function waitOf(rows: readonly WaitRow[]): VaccinationOverviewNumbers['wait'] {
  const measured = rows.reduce((n, r) => n + r.measured, 0);
  const minutes = rows.reduce((n, r) => n + r.wait_minutes, 0);
  return {
    averageMinutes: measured ? Math.round(minutes / measured) : null,
    measured,
    withoutArrival: rows.reduce((n, r) => n + r.without_arrival, 0),
  };
}

const unitRef = (u: AccessibleUnit) => ({ id: u.id, name: u.name });
