import { Injectable } from '@nestjs/common';
import type {
  VaccinationBlockCode,
  VaccinationQueueFilters,
  VaccinationQueuePage,
  VaccinationQueuePeriod,
  VaccinationQueueStatus,
  VaccinationStatusCounts,
  VaccinationPeriodCounts,
  VaccinationSummary,
} from '@sl/contracts';
import type { AccessibleUnit, RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { BlindIndex } from '../../../core/crypto/pii.js';
import { joinSql, type Sql, sql } from '../../../core/db/sql.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../../core/pagination/cursor.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { todayIn } from '../../patients/patient-rules.js';
import { PatientsService } from '../../patients/patients.service.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { clinicalUnits, idsOf, queueUnits, scopeOf, unitsThat, zoneOf } from './center-access.js';
import {
  type DoseRow,
  doseColumns,
  doseJoins,
  doseSortKey,
  openDoses,
  originSql,
  PAYMENT_STATUS,
  personOf,
  toDose,
} from './open-doses.js';
import { containsText, lookupIsolation, parseSearch, searchFilter } from './person-search.js';
import { returnsRows } from './returns-sql.js';

const STATUS: Record<VaccinationQueueStatus, Sql> = {
  open: sql`true`,
  reserved: sql`d.situation = 'reserved'`,
  scheduled: sql`d.appointment_id IS NOT NULL`,
  unscheduled: sql`d.appointment_id IS NULL`,
};
const PERIOD: Record<Exclude<VaccinationQueuePeriod, 'range'>, Sql> = {
  today: sql`d.day = d.today`,
  previous: sql`d.day < d.today`,
  undated: sql`d.day IS NULL`,
  next: sql`d.day > d.today`,
  all: sql`true`,
};
const PAID = PAYMENT_STATUS.paid(sql`d.payment_status`);

const statusCounts = (period: Sql): Sql => sql`
  count(*) FILTER (WHERE ${period})::int AS open,
  count(*) FILTER (WHERE ${period} AND ${STATUS.reserved})::int AS reserved,
  count(*) FILTER (WHERE ${period} AND ${STATUS.scheduled})::int AS scheduled,
  count(*) FILTER (WHERE ${period} AND ${STATUS.unscheduled})::int AS unscheduled`;
const periodCounts = (status: Sql): Sql => sql`
  count(*) FILTER (WHERE ${status} AND ${PERIOD.today})::int AS today,
  count(*) FILTER (WHERE ${status} AND ${PERIOD.previous})::int AS previous,
  count(*) FILTER (WHERE ${status} AND ${PERIOD.undated})::int AS undated,
  count(*) FILTER (WHERE ${status} AND ${PERIOD.next})::int AS next,
  count(*) FILTER (WHERE ${status})::int AS "all"`;

type CountRow = VaccinationStatusCounts & VaccinationPeriodCounts;
const EMPTY_COUNTS: CountRow = {
  open: 0,
  reserved: 0,
  scheduled: 0,
  unscheduled: 0,
  today: 0,
  previous: 0,
  undated: 0,
  next: 0,
  all: 0,
};
const statusOf = (r: CountRow): VaccinationStatusCounts => ({
  open: r.open,
  reserved: r.reserved,
  scheduled: r.scheduled,
  unscheduled: r.unscheduled,
});
const periodOf = (r: CountRow): VaccinationPeriodCounts => ({
  today: r.today,
  previous: r.previous,
  undated: r.undated,
  next: r.next,
  all: r.all,
});
const addCounts = (a: CountRow, b: CountRow): CountRow =>
  Object.fromEntries((Object.keys(EMPTY_COUNTS) as (keyof CountRow)[]).map((k) => [k, a[k] + b[k]])) as CountRow;

/** Outras unidades: até 20 doses da pessoa procurada. */
const ELSEWHERE_MAX = 20;

/** A fila da Central e os números do começo (ADR-0068): os dois saem da mesma regra (`openDoses`). Só leitura. */
@Injectable()
export class VaccinationQueueService {
  constructor(
    private readonly db: TenantDb,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly blind: BlindIndex,
    private readonly patients: PatientsService,
  ) {}

  async query(auth: RequestAuth, client: ClientInfo, input: VaccinationQueueFilters): Promise<VaccinationQueuePage> {
    const scope = scopeOf(queueUnits(auth), input.unitId);
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    const owner = { tenantId, userId: auth.user.id };
    const after = input.cursor ? this.cursors.decodeName('vaccination_doses', owner, input.cursor) : null;
    const salesUnits = idsOf(unitsThat(auth, 'sales.read'));
    if (input.payment && salesUnits.length === 0) throw new ProblemException('access.forbidden');
    const search = parseSearch(input.search, this.cpfIndexFor(auth, tenantId));

    const outcome = await this.db.run(
      async (tx): Promise<{ ok: VaccinationQueuePage } | { limited: number }> => {
        if (search.byCpf) {
          const refused = await this.patients.guardLookup(tx, auth, client, true);
          if (refused) return refused;
        }
        const person = await this.personFilter(tx, input, search);
        const filters: Sql[] = [sql`true`];
        if (person) filters.push(person);
        if (input.vaccineId) filters.push(sql`d.vaccine_id = ${input.vaccineId}::uuid`);
        if (input.lot) filters.push(containsText(sql`d.reserved_lot`, input.lot));
        if (input.origin === 'package') filters.push(sql`d.item_kind = 'package'`);
        if (input.origin === 'single') filters.push(sql`d.item_kind <> 'package'`);
        if (input.origin === 'private' || input.origin === 'company')
          filters.push(originSql(sql`d.item_kind`, sql`d.customer_kind`, input.origin));
        if (input.payment) {
          filters.push(
            PAYMENT_STATUS[input.payment](sql`d.payment_status`),
            sql`d.sold_unit_id = ANY (${salesUnits}::uuid[])`,
          );
        }
        if (input.focus === 'waiting') filters.push(sql`d.waiting`);
        if (input.focus === 'overdue') filters.push(sql`d.overdue`);
        const status = STATUS[input.status];
        const period =
          input.period === 'range'
            ? sql`d.day BETWEEN ${input.from}::date AND ${input.to}::date`
            : PERIOD[input.period];
        const common = joinSql(filters, ' AND ');
        const doses = openDoses({
          tenantId,
          now,
          where: sql`coalesce(ap.unit_id, e.sold_unit_id) = ANY (${idsOf(scope)}::uuid[])`,
        });
        const position = after
          ? sql`AND (${doseSortKey}, d.id) > (${after.name}::text COLLATE "C", ${after.id}::uuid)`
          : sql``;
        const rows = await tx.$queryRaw<DoseRow[]>`
          WITH ${doses},
          page AS (
            SELECT d.*, ${doseSortKey} AS sort_key FROM doses d
             WHERE ${common} AND ${status} AND ${period} ${position}
             ORDER BY ${doseSortKey}, d.id LIMIT ${input.limit + 1})
          SELECT ${doseColumns}, d.sort_key FROM page d ${doseJoins} ORDER BY d.sort_key, d.id`;
        const page = pageFrom(rows, input.limit, (last) =>
          this.cursors.encodeName('vaccination_doses', owner, { name: last.sort_key, id: last.id }),
        );
        let counts: VaccinationQueuePage['counts'] = null;
        if (!after) {
          const [row = EMPTY_COUNTS] = await tx.$queryRaw<CountRow[]>`
            WITH ${doses} SELECT ${statusCounts(period)}, ${periodCounts(status)} FROM doses d WHERE ${common}`;
          counts = { status: statusOf(row), period: periodOf(row) };
        }
        let elsewhere: VaccinationQueuePage['elsewhere'] = [];
        let elsewhereLimited = false;
        if (!after && person && input.unitId && (search.people || input.personId || input.entitlementId)) {
          // O nome digitado acha gente das outras unidades: conta no mesmo limite e na mesma auditoria da busca de
          // pacientes. No limite, a fila da unidade continua respondendo, e a tela diz que não procurou nas outras.
          const byName = search.people !== null && !search.byCpf;
          elsewhereLimited = byName && (await this.patients.guardLookup(tx, auth, client, false)) !== null;
          if (!elsewhereLimited) elsewhere = await this.elsewhere(tx, tenantId, now, input.unitId, person);
          if (byName && !elsewhereLimited) {
            await this.patients.recordLookup(tx, auth, client, {
              byIdentifier: false,
              results: elsewhere.length,
              truncated: elsewhere.length === ELSEWHERE_MAX,
            });
          }
        }
        if (search.byCpf) {
          await this.patients.recordLookup(tx, auth, client, {
            byIdentifier: true,
            results: page.items.length + elsewhere.length,
            truncated: page.nextCursor !== null,
          });
        }
        return {
          ok: {
            today: todayIn(zoneOf(scope), now),
            items: page.items.map((r) => toDose(r, (unitId) => salesUnits.includes(unitId))),
            nextCursor: page.nextCursor,
            counts,
            elsewhere,
            elsewhereLimited,
          },
        };
      },
      { isolationLevel: lookupIsolation(search) },
    );
    return unwrapLookup(outcome);
  }

  /** O CPF só entra na busca de quem lê o cadastro em alguma unidade. */
  cpfIndexFor(auth: RequestAuth, tenantId: string): ((cpf: string) => Uint8Array<ArrayBuffer>) | null {
    return auth.units.some((u) => hasAt(auth.grants, u.id, 'patients.read'))
      ? (cpf) => this.blind.of('cpf', tenantId, cpf)
      : null;
  }

  private async personFilter(
    tx: TenantTransactionClient,
    input: VaccinationQueueFilters,
    search: ReturnType<typeof parseSearch>,
  ): Promise<Sql | null> {
    const parts: Sql[] = [];
    if (input.entitlementId) parts.push(sql`d.id = ${input.entitlementId}::uuid`);
    if (input.personId) {
      const main = await tx.patient.findUnique({
        where: { id: input.personId },
        select: { id: true, duplicateOfId: true },
      });
      parts.push(main ? sql`d.person_id = ${main.duplicateOfId ?? main.id}::uuid` : sql`false`);
    }
    const byText = searchFilter(search, sql`d.person_id`, sql`d.sale_number`);
    if (byText) parts.push(byText);
    return parts.length ? joinSql(parts, ' AND ') : null;
  }

  /**
   * As doses da pessoa procurada que estão na fila de outra unidade da rede: a venda feita em Ponta Verde e aplicada na
   * Serraria, por exemplo. Diz se vale na unidade escolhida e, se não, por quê. Sem número da venda nem pagamento.
   */
  private async elsewhere(
    tx: TenantTransactionClient,
    tenantId: string,
    now: Date,
    unitId: string,
    person: Sql,
  ): Promise<VaccinationQueuePage['elsewhere']> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        person_id: string;
        person_name: string;
        birth_date: Date | null;
        vaccine_id: string;
        vaccine_name: string;
        unit_id: string;
        unit_name: string;
        blocks: string[];
      }[]
    >`
      WITH ${openDoses({
        tenantId,
        now,
        at: sql`${unitId}::uuid`,
        where: sql`e.beneficiary_person_id IS NOT NULL AND coalesce(ap.unit_id, e.sold_unit_id) <> ${unitId}::uuid`,
      })}
      SELECT d.id, d.person_id, d.person_name, d.birth_date, d.vaccine_id, v.name AS vaccine_name, d.unit_id, d.unit_name,
             d.blocks
        FROM doses d JOIN vaccines v ON v.tenant_id = d.tenant_id AND v.id = d.vaccine_id
       WHERE ${person}
       ORDER BY d.person_sort, d.day NULLS LAST, d.id
       LIMIT ${ELSEWHERE_MAX}`;
    return rows.map((r) => ({
      entitlementId: r.id,
      patient: personOf(r),
      vaccine: { id: r.vaccine_id, name: r.vaccine_name },
      unit: { id: r.unit_id, name: r.unit_name },
      block: (r.blocks[0] as VaccinationBlockCode | undefined) ?? null,
    }));
  }

  // ================================================================ números do começo

  async summary(auth: RequestAuth, unitId: string | null): Promise<VaccinationSummary> {
    const scope = scopeOf(queueUnits(auth), unitId);
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    const clinical = new Set(idsOf(clinicalUnits(auth)));
    const sales = new Set(idsOf(unitsThat(auth, 'sales.read')));
    const inScope = (units: ReadonlySet<string>) => idsOf(scope).filter((id) => units.has(id));
    return this.db.run(
      async (tx) => {
        const rows = await tx.$queryRaw<(CountRow & { unit_id: string; waiting: number; paid: number })[]>`
          WITH ${openDoses({
            tenantId,
            now,
            where: sql`coalesce(ap.unit_id, e.sold_unit_id) = ANY (${idsOf(scope)}::uuid[])`,
          })}
          SELECT d.unit_id, ${statusCounts(sql`true`)}, ${periodCounts(sql`true`)},
                 count(*) FILTER (WHERE d.waiting)::int AS waiting,
                 count(*) FILTER (WHERE ${PAID} AND d.sold_unit_id = ANY (${[...sales]}::uuid[]))::int AS paid
            FROM doses d GROUP BY d.unit_id`;
        const returns = await tx.$queryRaw<{ unit_id: string; overdue: number; review: number }[]>`
          WITH ${returnsRows({ tenantId, now, unitIds: idsOf(scope) })}
          SELECT r.unit_id, count(*) FILTER (WHERE r.overdue)::int AS overdue,
                 count(*) FILTER (WHERE r.review)::int AS review
            FROM returns r GROUP BY r.unit_id`;
        const applied = await this.appliedToday(tx, now, inScope(clinical));
        const reactions = await this.reactions(tx, now, inScope(clinical));
        const byUnit = new Map(rows.map((r) => [r.unit_id, r]));
        const returnsOf = new Map(returns.map((r) => [r.unit_id, r]));
        const total = rows.reduce<CountRow>(addCounts, EMPTY_COUNTS);
        const sum = (of: (id: string) => number) => idsOf(scope).reduce((n, id) => n + of(id), 0);
        return {
          asOf: now.toISOString(),
          today: todayIn(zoneOf(scope), now),
          unit: unitId ? unitRef(scope[0]!) : null,
          indicators: {
            waiting: sum((id) => byUnit.get(id)?.waiting ?? 0),
            appliedToday: inScope(clinical).length ? sum((id) => applied.get(id) ?? 0) : null,
            paidNotApplied: sales.size ? sum((id) => byUnit.get(id)?.paid ?? 0) : null,
            overdue: sum((id) => returnsOf.get(id)?.overdue ?? 0),
          },
          status: statusOf(total),
          period: periodOf(total),
          forecastsToReview: sum((id) => returnsOf.get(id)?.review ?? 0),
          openReactions: reactions?.open ?? null,
          reactionsToFollowUp: reactions?.due ?? null,
          units: scope.map((u) => ({
            unit: unitRef(u),
            status: statusOf(byUnit.get(u.id) ?? EMPTY_COUNTS),
            waiting: byUnit.get(u.id)?.waiting ?? 0,
            overdue: returnsOf.get(u.id)?.overdue ?? 0,
            appliedToday: clinical.has(u.id) ? (applied.get(u.id) ?? 0) : null,
            canApply: hasAt(auth.grants, u.id, 'applications.write'),
          })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** As aplicações que valem, no dia da unidade: a mesma regra do Histórico em "hoje". */
  async appliedToday(tx: TenantTransactionClient, now: Date, unitIds: readonly string[]): Promise<Map<string, number>> {
    const rows = await tx.$queryRaw<{ unit_id: string; n: number }[]>`
      SELECT a.unit_id, count(*)::int AS n FROM vaccine_applications a
        JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
       WHERE a.unit_id = ANY (${[...unitIds]}::uuid[]) AND a.reversed_at IS NULL
         AND a.applied_at >= ${new Date(now.getTime() - 48 * 3_600_000)}
         AND (a.applied_at AT TIME ZONE u.timezone)::date = (${now}::timestamptz AT TIME ZONE u.timezone)::date
       GROUP BY a.unit_id`;
    return new Map(rows.map((r) => [r.unit_id, r.n]));
  }

  private async reactions(
    tx: TenantTransactionClient,
    now: Date,
    unitIds: readonly string[],
  ): Promise<{ open: number; due: number } | null> {
    if (unitIds.length === 0) return null;
    const [row] = await tx.$queryRaw<{ open: number; due: number }[]>`
      SELECT count(*)::int AS open,
             count(*) FILTER (WHERE n.follow_up_on <= (${now}::timestamptz AT TIME ZONE u.timezone)::date)::int AS due
        FROM adverse_events x
        JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id
        JOIN LATERAL (SELECT y.status, y.follow_up_on FROM adverse_event_entries y
                       WHERE y.tenant_id = x.tenant_id AND y.event_id = x.id ORDER BY y.seq DESC LIMIT 1) n ON true
       WHERE x.unit_id = ANY (${[...unitIds]}::uuid[]) AND n.status = 'open'`;
    return row ?? { open: 0, due: 0 };
  }
}

const unitRef = (u: AccessibleUnit) => ({ id: u.id, name: u.name });

/** O limite de buscas atingido vira erro só depois da transação: a auditoria da recusa fica gravada. */
export function unwrapLookup<T>(outcome: { ok: T } | { limited: number }): T {
  if ('limited' in outcome) {
    throw new ProblemException('patient.usage_limit_reached', { retryAfterSeconds: outcome.limited });
  }
  return outcome.ok;
}
