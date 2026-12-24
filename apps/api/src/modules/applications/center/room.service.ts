import { Injectable } from '@nestjs/common';
import {
  attendanceCode,
  type AttendanceTransferReason,
  AttendanceTransferRequestSchema,
  isMinorOn,
  type SalePaymentStatus,
  type VaccinationAlert,
  type VaccinationAttendance,
  type VaccinationAttendanceDetail,
  type VaccinationAttendanceDose,
  type VaccinationBlockCode,
  type VaccinationDoseOutcome,
  type VaccinationProfessionals,
  type VaccinationRoomCounts,
  type VaccinationRoomFilters,
  type VaccinationRoomPage,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { joinSql, type Sql, sql } from '../../../core/db/sql.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../../core/pagination/cursor.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { groupsOf } from '../../appointments/next-doses.js';
import { isoDateOf, todayIn } from '../../patients/patient-rules.js';
import { PatientsService } from '../../patients/patients.service.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { personAliases } from '../../sales/sales.service.js';
import { requireUnit } from '../../stock/stock-reads.service.js';
import { ApplicationsService } from '../applications.service.js';
import { lockAttendance } from './attendance-lock.js';
import { clinicalUnits, idsOf, queueUnits, scopeOf, unitsThat, zoneOf } from './center-access.js';
import { DoseContextService } from './dose-context.service.js';
import {
  type DoseRow,
  doseColumns,
  doseJoins,
  doseSortKey,
  openDoses,
  originKindOf,
  originSql,
  PAYMENT_STATUS,
  personOf,
  toDose,
} from './open-doses.js';
import { containsText, lookupIsolation, parseSearch, type PersonSearch, searchFilter } from './person-search.js';
import { unwrapLookup, VaccinationQueueService } from './queue.service.js';
import { VaccinationRecordsService } from './records.service.js';
import {
  attendanceDoses,
  attendances,
  inRoomNow,
  purchaseOrder,
  ROOM_ORDER,
  roomColumns,
  type RoomDoseRow,
  roomJoins,
  type RoomRow,
  someDose,
  startedBetween,
} from './room-sql.js';

export type AttendanceTransferInput = z.output<typeof AttendanceTransferRequestSchema>;

type StageCounts = Omit<VaccinationRoomCounts, 'purchase' | 'applied'>;
const HOUR_MS = 3_600_000;
const minutesBetween = (from: Date | null, to: Date): number | null =>
  from ? Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000)) : null;

/** A compra de hoje para aplicar na hora que não está em nenhum atendimento, mesmo que a pessoa já esteja na sala por outro. */
const PURCHASE = sql`d.waiting AND d.appointment_id IS NULL AND d.person_id IS NOT NULL`;

/**
 * A sala de vacinação por atendimento (ADR-0074). Ler não reserva, não inicia e não aplica. O atendimento é o horário da agenda:
 * chegada, início, conclusão e saída continuam em `appointments`, e a aplicação em `POST /applications`.
 */
@Injectable()
export class VaccinationRoomService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly patients: PatientsService,
    private readonly applications: ApplicationsService,
    private readonly queue: VaccinationQueueService,
    private readonly records: VaccinationRecordsService,
    private readonly doses: DoseContextService,
  ) {}

  // ================================================================ a fila por atendimento

  async query(auth: RequestAuth, client: ClientInfo, input: VaccinationRoomFilters): Promise<VaccinationRoomPage> {
    const scope = scopeOf(queueUnits(auth), input.unitId);
    const units = idsOf(scope);
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    const owner = { tenantId, userId: auth.user.id };
    const after = input.cursor ? this.cursors.decodeName('vaccination_attendances', owner, input.cursor) : null;
    const salesUnits = idsOf(unitsThat(auth, 'sales.read'));
    if (input.payment && salesUnits.length === 0) throw new ProblemException('access.forbidden');
    const search = parseSearch(input.search, this.queue.cpfIndexFor(auth, tenantId));
    const narrowed = Boolean(
      input.search || input.vaccineId || input.lot || input.origin || input.payment || input.professionalId,
    );
    const outcome = await this.db.run(
      async (tx): Promise<{ ok: VaccinationRoomPage } | { limited: number }> => {
        if (search.byCpf) {
          const refused = await this.patients.guardLookup(tx, auth, client, true);
          if (refused) return refused;
        }
        const filter = attendanceFilter(input, search, salesUnits);
        const purchases = purchaseGroups(tenantId, now, units, input, search, salesUnits);
        const page =
          input.stage === 'purchase'
            ? await this.purchasePage(tx, auth, now, input, purchases, after, owner, salesUnits)
            : await this.attendancePage(tx, auth, now, units, input, filter, after, owner, salesUnits);
        let counts: VaccinationRoomCounts | null = null;
        let matches: VaccinationRoomCounts | null = null;
        let next: VaccinationRoomPage['next'] = null;
        let total: number | null = null;
        if (!after) {
          const clinical = idsOf(clinicalUnits(auth)).filter((id) => units.includes(id));
          ({ counts, matches } = await this.counts(
            tx,
            now,
            units,
            clinical,
            input,
            search,
            filter,
            purchases,
            salesUnits,
          ));
          const active = input.unitId ?? auth.session.activeUnitId;
          if (active && units.includes(active)) next = await this.next(tx, now, active, filter);
          total =
            input.stage === 'started'
              ? await this.startedTotal(tx, units, input, filter)
              : (matches ?? counts)[input.stage];
          if (!narrowed) matches = null;
        }
        if (search.byCpf) {
          await this.patients.recordLookup(tx, auth, client, {
            byIdentifier: true,
            results: total ?? page.items.length,
            truncated: page.nextCursor !== null,
          });
        }
        return {
          ok: { asOf: now.toISOString(), today: todayIn(zoneOf(scope), now), ...page, total, counts, matches, next },
        };
      },
      { isolationLevel: lookupIsolation(search) },
    );
    return unwrapLookup(outcome);
  }

  private async attendancePage(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    now: Date,
    units: readonly string[],
    input: VaccinationRoomFilters,
    filter: Sql,
    after: { name: string; id: string } | null,
    owner: { tenantId: string; userId: string },
    salesUnits: readonly string[],
  ): Promise<Pick<VaccinationRoomPage, 'items' | 'nextCursor'>> {
    const stage = input.stage as Exclude<VaccinationRoomFilters['stage'], 'purchase'>;
    const key = ROOM_ORDER[stage];
    const started = stage === 'started';
    // Os iniciados no período vêm do mais recente para trás; a sala, na ordem de atender.
    const position = !after
      ? sql``
      : started
        ? sql`AND (${key}, r.id) < (${after.name}::text COLLATE "C", ${after.id}::uuid)`
        : sql`AND (${key}, r.id) > (${after.name}::text COLLATE "C", ${after.id}::uuid)`;
    const direction = started ? sql`DESC` : sql`ASC`;
    const rows = await tx.$queryRaw<RoomRow[]>`
      WITH ${attendances(started ? startedBetween(units, input.from!, input.to!) : inRoomNow(now, units))}
      SELECT ${roomColumns}, ${key} AS sort_key FROM room r ${roomJoins}
       WHERE ${started ? sql`true` : sql`r.stage = ${stage}`} AND ${filter} ${position}
       ORDER BY ${key} ${direction}, r.id ${direction} LIMIT ${input.limit + 1}`;
    const page = pageFrom(rows, input.limit, (last) =>
      this.cursors.encodeName('vaccination_attendances', owner, { name: last.sort_key, id: last.id }),
    );
    return {
      items: await this.withDoses(tx, auth, now, page.items, salesUnits),
      nextCursor: page.nextCursor,
    };
  }

  private async purchasePage(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    now: Date,
    input: VaccinationRoomFilters,
    purchases: Sql,
    after: { name: string; id: string } | null,
    owner: { tenantId: string; userId: string },
    salesUnits: readonly string[],
  ): Promise<Pick<VaccinationRoomPage, 'items' | 'nextCursor'>> {
    const key = purchaseOrder(sql`g.sold_at`, sql`g.unit_id`);
    const position = after
      ? sql`AND (${key}, g.person_id) > (${after.name}::text COLLATE "C", ${after.id}::uuid)`
      : sql``;
    const groups = await tx.$queryRaw<{ person_id: string; unit_id: string; ids: string[]; sort_key: string }[]>`
      WITH ${purchases}
      SELECT g.person_id, g.unit_id, g.ids, ${key} AS sort_key FROM purchases g
       WHERE g.matches ${position} ORDER BY ${key}, g.person_id LIMIT ${input.limit + 1}`;
    const page = pageFrom(groups, input.limit, (last) =>
      this.cursors.encodeName('vaccination_attendances', owner, { name: last.sort_key, id: last.person_id }),
    );
    const ids = page.items.flatMap((g) => g.ids);
    const rows = ids.length ? await this.openRows(tx, auth.session.tenantId, now, ids) : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const present = await this.presentToday(
      tx,
      now,
      page.items.map((g) => g.person_id),
      [...new Set(page.items.map((g) => g.unit_id))],
    );
    const items = page.items.flatMap((g): VaccinationAttendance[] => {
      const doses = g.ids.flatMap((id) => byId.get(id) ?? []);
      const first = doses[0];
      // Aplicada ou cancelada entre uma leitura e a outra: já não é compra em aberto.
      if (!first) return [];
      const visit = present.get(`${g.person_id}:${g.unit_id}`);
      return [
        {
          key: `${g.person_id}:${g.unit_id}`,
          appointmentId: visit?.id ?? null,
          code: visit ? attendanceCode(visit.id) : null,
          version: null,
          stage: 'purchase',
          status: (visit?.status ?? null) as VaccinationAttendance['status'],
          kind: null,
          patient: personOf({
            person_id: g.person_id,
            person_name: first.person_name ?? '',
            birth_date: first.birth_date,
          }),
          unit: { id: first.unit_id, name: first.unit_name },
          startsAt: null,
          arrivedAt: null,
          startedAt: null,
          finishedAt: null,
          waitMinutes: null,
          serviceMinutes: null,
          professional: null,
          mine: false,
          doses: doses.map((r) => openDose(r, salesUnits)),
        },
      ];
    });
    return { items, nextCursor: page.nextCursor };
  }

  /** O atendimento que cada pessoa já tem hoje nestas unidades; com mais de um, o que está mais adiantado. */
  private async presentToday(
    tx: TenantTransactionClient,
    now: Date,
    personIds: readonly string[],
    units: readonly string[],
  ): Promise<Map<string, { id: string; status: string }>> {
    if (personIds.length === 0) return new Map();
    const rows = await tx.$queryRaw<{ id: string; status: string; person_id: string; unit_id: string }[]>`
      WITH ${attendances(inRoomNow(now, units))}
      SELECT DISTINCT ON (r.person_id, r.unit_id) r.id, r.status, r.person_id, r.unit_id FROM room r
       WHERE r.person_id = ANY (${[...personIds]}::uuid[])
       ORDER BY r.person_id, r.unit_id, array_position(ARRAY['in_service', 'waiting', 'expected'], r.stage), r.starts_at, r.id`;
    return new Map(rows.map((r) => [`${r.person_id}:${r.unit_id}`, r]));
  }

  /** As compras de hoje da pessoa, nesta unidade, que não estão em nenhum atendimento. */
  private async loosePurchases(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    now: Date,
    attendance: VaccinationAttendance,
    salesUnits: readonly string[],
  ): Promise<VaccinationAttendanceDose[]> {
    const aliases = await personAliases(tx, attendance.patient.personId);
    const tenantId = auth.session.tenantId;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      WITH ${openDoses({
        tenantId,
        now,
        where: sql`e.beneficiary_person_id = ANY (${aliases}::uuid[]) AND ${soldForNow([attendance.unit.id], now)}`,
      })}
      SELECT d.id FROM doses d WHERE ${PURCHASE}`;
    if (rows.length === 0) return [];
    const open = await this.openRows(
      tx,
      tenantId,
      now,
      rows.map((r) => r.id),
    );
    return open.map((r) => openDose(r, salesUnits));
  }

  private openRows(tx: TenantTransactionClient, tenantId: string, now: Date, ids: readonly string[]) {
    return tx.$queryRaw<DoseRow[]>`
      WITH ${openDoses({ tenantId, now, where: sql`e.id = ANY (${[...ids]}::uuid[])` })}
      SELECT ${doseColumns}, ${doseSortKey} AS sort_key FROM doses d ${doseJoins} ORDER BY v.name, d.dose_index, d.id`;
  }

  /** As linhas da sala com as doses de cada uma: o que já foi aplicado, o que falta e o que impede. */
  private async withDoses(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    now: Date,
    rows: readonly RoomRow[],
    salesUnits: readonly string[],
  ): Promise<VaccinationAttendance[]> {
    if (rows.length === 0) return [];
    const doses = await tx.$queryRaw<RoomDoseRow[]>`${attendanceDoses(rows.map((r) => r.id))}`;
    const openIds = doses.flatMap((d) => (d.status === 'open' && d.entitlement_id ? [d.entitlement_id] : []));
    const open = openIds.length ? await this.openRows(tx, auth.session.tenantId, now, openIds) : [];
    const openById = new Map(open.map((r) => [r.id, r]));
    const byAttendance = new Map<string, RoomDoseRow[]>();
    for (const d of doses) byAttendance.set(d.appointment_id, [...(byAttendance.get(d.appointment_id) ?? []), d]);
    return rows.map((r) => {
      const ended = r.finished_at ?? now;
      return {
        key: r.id,
        appointmentId: r.id,
        code: attendanceCode(r.id),
        version: r.version,
        stage: r.stage,
        status: r.status as VaccinationAttendance['status'],
        kind: r.kind,
        patient: personOf(r),
        unit: { id: r.unit_id, name: r.unit_name },
        startsAt: r.slotted ? r.starts_at.toISOString() : null,
        arrivedAt: r.arrived_at?.toISOString() ?? null,
        startedAt: r.started_at?.toISOString() ?? null,
        finishedAt: r.finished_at?.toISOString() ?? null,
        waitMinutes: minutesBetween(r.arrived_at, r.started_at ?? ended),
        serviceMinutes: closedLater(r) ? null : minutesBetween(r.started_at, ended),
        professional: r.professional_id ? { id: r.professional_id, name: r.professional_name ?? '' } : null,
        mine: r.professional_id === auth.user.id,
        doses: (byAttendance.get(r.id) ?? []).map((d): VaccinationAttendanceDose => {
          const pending = d.status === 'open' && d.entitlement_id ? openById.get(d.entitlement_id) : undefined;
          const sold = d.entitlement_id !== null;
          return {
            entitlementId: d.entitlement_id,
            vaccine: { id: d.vaccine_id, name: d.vaccine_name },
            number: d.dose_index,
            count: d.dose_index === null ? null : Math.max(d.dose_count ?? 0, d.dose_index),
            origin: sold ? originKindOf({ item_kind: d.item_kind!, customer_kind: d.customer_kind! }) : null,
            packageName: d.package_name,
            saleNumber: d.sale_number,
            status: d.status,
            applicationId: d.application_id,
            reservedLot: pending?.reserved_lot ?? null,
            block: (pending?.blocks[0] as VaccinationBlockCode | undefined) ?? null,
            payment:
              d.sold_unit_id && salesUnits.includes(d.sold_unit_id) ? (d.payment_status as SalePaymentStatus) : null,
          };
        }),
      };
    });
  }

  private async counts(
    tx: TenantTransactionClient,
    now: Date,
    units: readonly string[],
    clinical: readonly string[],
    input: VaccinationRoomFilters,
    search: PersonSearch,
    filter: Sql,
    purchases: Sql,
    salesUnits: readonly string[],
  ): Promise<{ counts: VaccinationRoomCounts; matches: VaccinationRoomCounts }> {
    const [row] = await tx.$queryRaw<{ all: StageCounts; matching: StageCounts }[]>`
      WITH ${attendances(inRoomNow(now, units))}, marked AS (SELECT r.stage, (${filter}) IS TRUE AS ok FROM room r)
      SELECT ${stageCounts(sql`true`)} AS "all", ${stageCounts(sql`m.ok`)} AS matching FROM marked m`;
    const [bought] = await tx.$queryRaw<{ all: number; matching: number }[]>`
      WITH ${purchases}
      SELECT count(*)::int AS "all", count(*) FILTER (WHERE g.matches)::int AS matching FROM purchases g`;
    const applied = async (criteria: Partial<VaccinationRoomFilters>, s?: PersonSearch): Promise<number | null> => {
      if (clinical.length === 0) return null;
      const { vaccineId = null, lot = '', professionalId = null, origin = null, payment = null } = criteria;
      const byUnit = await this.records.countByUnit(
        tx,
        clinical,
        { vaccineId, lot, professionalId, origin, payment },
        { today: now, salesUnits, ...(s ? { search: s } : {}) },
      );
      return [...byUnit.values()].reduce((sum, n) => sum + n, 0);
    };
    return {
      counts: { ...row!.all, purchase: bought?.all ?? 0, applied: await applied({}) },
      matches: { ...row!.matching, purchase: bought?.matching ?? 0, applied: await applied(input, search) },
    };
  }

  private async startedTotal(
    tx: TenantTransactionClient,
    units: readonly string[],
    input: VaccinationRoomFilters,
    filter: Sql,
  ): Promise<number> {
    const [row] = await tx.$queryRaw<{ n: number }[]>`
      WITH ${attendances(startedBetween(units, input.from!, input.to!))}
      SELECT count(*)::int AS n FROM room r WHERE ${filter}`;
    return row?.n ?? 0;
  }

  /** O próximo é sempre o da ordem da fila; a tela avisa quando ele está fora da busca de agora. */
  private async next(
    tx: TenantTransactionClient,
    now: Date,
    unitId: string,
    filter: Sql,
  ): Promise<VaccinationRoomPage['next']> {
    const [r] = await tx.$queryRaw<(RoomRow & { in_results: boolean })[]>`
      WITH ${attendances(inRoomNow(now, [unitId]))}
      SELECT ${roomColumns}, (${filter}) IS TRUE AS in_results FROM room r ${roomJoins}
       WHERE r.stage = 'waiting' ORDER BY ${ROOM_ORDER.waiting}, r.id LIMIT 1`;
    return r
      ? {
          appointmentId: r.id,
          unit: { id: r.unit_id, name: r.unit_name },
          patient: personOf(r),
          inResults: r.in_results,
        }
      : null;
  }

  // ================================================================ um atendimento

  async detail(auth: RequestAuth, client: ClientInfo, id: string): Promise<VaccinationAttendanceDetail> {
    return this.db.run((tx) => this.read(tx, auth, client, id, true), { isolationLevel: 'RepeatableRead' });
  }

  /** A resposta de uma operação já feita, relida com o acesso de agora: não conta como nova abertura da ficha. */
  async reread(auth: RequestAuth, client: ClientInfo, id: string): Promise<VaccinationAttendanceDetail> {
    return this.db.run((tx) => this.read(tx, auth, client, id, false), { isolationLevel: 'RepeatableRead' });
  }

  private async read(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    audited: boolean,
  ): Promise<VaccinationAttendanceDetail> {
    const now = this.clock.now();
    const allowed = queueUnits(auth);
    const [row] = await tx.$queryRaw<RoomRow[]>`
      WITH ${attendances(sql`a.id = ${id}::uuid AND a.unit_id = ANY (${idsOf(allowed)}::uuid[])`)}
      SELECT ${roomColumns}, '' AS sort_key FROM room r ${roomJoins}`;
    if (!row) throw new ProblemException('resource.not_found');
    const unit = allowed.find((u) => u.id === row.unit_id)!;
    const can = (code: string) => hasAt(auth.grants, unit.id, code);
    const clinical = can('applications.read') || can('applications.write');
    const salesUnits = idsOf(unitsThat(auth, 'sales.read'));
    const [attendance] = await this.withDoses(tx, auth, now, [row], salesUnits);
    const today = todayIn(unit.timezone, now);
    const birth = isoDateOf(row.birth_date);
    const isMinor = birth !== null && isMinorOn(birth, today);
    const transfers = await tx.appointmentServiceTransfer.findMany({
      where: { appointmentId: id },
      orderBy: { seq: 'asc' },
    });
    const people = await tx.user.findMany({
      where: {
        id: {
          in: [row.arrived_by, row.started_by, ...transfers.flatMap((t) => [t.fromUserId, t.toUserId])].filter(
            (u) => u !== null,
          ),
        },
      },
      select: { id: true, name: true },
    });
    const nameOf = new Map(people.map((p) => [p.id, p.name]));
    const person = (userId: string) => ({ id: userId, name: nameOf.get(userId) ?? '' });
    const stamp = (at: Date | null, userId: string | null) =>
      at ? { at: at.toISOString(), userId, name: (userId && nameOf.get(userId)) || '' } : null;
    const attends = can('appointments.attend');
    const dayOfVisit = todayIn(unit.timezone, row.starts_at);
    const view: VaccinationAttendanceDetail = {
      asOf: now.toISOString(),
      attendance: attendance!,
      patient: {
        ...personOf(row),
        isMinor,
        guardians: isMinor && clinical ? await this.applications.activeGuardians(tx, row.person_id) : [],
      },
      alerts: clinical ? await this.alerts(tx, row.person_id, attendance!, today) : null,
      sales: await this.sales(tx, auth, attendance!),
      // Só no dia da visita: um atendimento antigo não mostra a compra de hoje.
      purchases: dayOfVisit === today ? await this.loosePurchases(tx, auth, now, attendance!, salesUnits) : [],
      arrived: stamp(row.arrived_at, row.arrived_by),
      started: stamp(row.started_at, row.started_by),
      transfers: transfers.map((t) => ({
        at: t.createdAt.toISOString(),
        from: person(t.fromUserId),
        to: person(t.toUserId),
        reason: t.reason as AttendanceTransferReason,
      })),
      permissions: {
        checkIn: row.stage === 'expected' && dayOfVisit === today && can('appointments.manage'),
        // Na Central, inicia quem vai aplicar. A recepção continua chamando e iniciando pela fila da agenda (ADR-0044).
        start: row.stage === 'waiting' && attends && can('applications.write'),
        transfer: row.stage === 'in_service' && !attendance!.mine && attends && can('applications.write'),
        apply: row.stage === 'in_service' && attendance!.mine && can('applications.write'),
        complete: row.stage === 'in_service' && attends,
        leave: row.stage === 'waiting' && attends,
      },
    };
    if (audited) {
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'vaccination_center.attendance_viewed',
          entityType: 'appointment',
          entityId: id,
          changes: { stage: row.stage, doses: attendance!.doses.length },
        },
        tx,
      );
    }
    return view;
  }

  /** Os avisos registrados, para todas as vacinas do atendimento: cada um aparece uma vez. */
  private async alerts(
    tx: TenantTransactionClient,
    personId: string,
    attendance: VaccinationAttendance,
    today: string,
  ): Promise<VaccinationAlert[]> {
    const aliases = await personAliases(tx, personId);
    const vaccines = await tx.vaccine.findMany({
      where: { id: { in: [...new Set(attendance.doses.map((d) => d.vaccine.id))] } },
      select: { id: true, cardGroup: true, alsoCovers: true },
    });
    const found = new Map<string, VaccinationAlert>();
    for (const v of vaccines) {
      const history = await this.doses.history(tx, aliases, v.id, new Set<string>(groupsOf(v)));
      for (const a of await this.doses.alerts(tx, aliases, v.id, today, history)) {
        found.set(`${a.kind}|${a.on}|${a.vaccineName}`, a);
      }
    }
    return [...found.values()];
  }

  /** As contratações das doses deste atendimento: uma por pacote e uma por venda avulsa. */
  private async sales(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    attendance: VaccinationAttendance,
  ): Promise<VaccinationAttendanceDetail['sales']> {
    const ids = attendance.doses.flatMap((d) => (d.entitlementId ? [d.entitlementId] : []));
    if (ids.length === 0) return [];
    const rows = await tx.$queryRaw<
      { entitlement_id: string; unit_id: string; unit_name: string; package_name: string | null }[]
    >`
      SELECT DISTINCT ON (e.sale_id, CASE WHEN i.item_kind = 'package' THEN i.id END)
             e.id AS entitlement_id, u.id AS unit_id, u.name AS unit_name, vp.name AS package_name
        FROM dose_entitlements e
        JOIN units u ON u.tenant_id = e.tenant_id AND u.id = e.sold_unit_id
        JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
        LEFT JOIN vaccine_packages vp ON vp.tenant_id = i.tenant_id AND vp.id = i.package_id
       WHERE e.id = ANY (${ids}::uuid[])
       ORDER BY e.sale_id, CASE WHEN i.item_kind = 'package' THEN i.id END, e.id`;
    const out: VaccinationAttendanceDetail['sales'] = [];
    for (const r of rows) {
      const sale = await this.doses.sale(tx, r.entitlement_id, hasAt(auth.grants, r.unit_id, 'sales.read'));
      out.push({
        ...sale,
        unit: { id: r.unit_id, name: r.unit_name },
        packageName: r.package_name,
        term: r.package_name === null ? 'not_required' : await this.doses.term(tx, r.entitlement_id),
      });
    }
    return out.sort((a, b) => a.number - b.number);
  }

  // ================================================================ assumir

  /**
   * Assume o atendimento que está com outra pessoa: trava a linha, confere a versão e grava quem saiu, quem entrou, quando e por
   * quê. Quem já está com ele não grava nada. Não aplica, não reserva e não muda as horas da chegada e do início.
   */
  async transfer(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: AttendanceTransferInput,
  ): Promise<VaccinationAttendanceDetail> {
    const now = this.clock.now();
    return this.db.run(async (tx) => {
      const a = await lockAttendance(tx, id);
      const unit = queueUnits(auth).find((u) => u.id === a?.unitId);
      if (!a || !unit) throw new ProblemException('resource.not_found');
      if (!hasAt(auth.grants, unit.id, 'appointments.attend') || !hasAt(auth.grants, unit.id, 'applications.write')) {
        throw new ProblemException('access.forbidden');
      }
      if (a.status !== 'in_service') throw new ProblemException('attendance.not_in_service');
      if (a.professionalId !== auth.user.id) {
        if (a.version !== input.version) {
          throw new ProblemException('resource.version_conflict', {
            errors: [{ path: 'version', message: 'Este atendimento mudou enquanto você olhava. Confira de novo.' }],
          });
        }
        await tx.appointmentServiceTransfer.create({
          data: {
            tenantId: auth.session.tenantId,
            appointmentId: id,
            seq: a.transfers + 1,
            fromUserId: a.professionalId!,
            toUserId: auth.user.id,
            reason: input.reason,
            createdAt: now,
          },
        });
        // A versão nova invalida o painel aberto de quem estava com ele.
        await tx.appointment.update({ where: { id }, data: { updatedAt: now, version: { increment: 1 } } });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: unit.id,
            unitName: unit.name,
            action: 'appointment.service_transferred',
            entityType: 'appointment',
            entityId: id,
            changes: { fromUserId: a.professionalId, toUserId: auth.user.id, reason: input.reason },
          },
          tx,
        );
      }
      return this.read(tx, auth, client, id, false);
    });
  }

  // ================================================================ o que houve com a gravação

  /** Depois de uma gravação sem resposta: a dose foi registrada? Não grava nada nem orienta aplicar de novo. */
  async outcome(auth: RequestAuth, entitlementId: string, unitId: string): Promise<VaccinationDoseOutcome> {
    requireUnit(auth, unitId, 'applications.write', 'aplicar vacinas');
    const visible = new Set(idsOf(clinicalUnits(auth)));
    return this.db.run(async (tx) => {
      const [row] = await tx.$queryRaw<
        {
          status: string;
          sold_unit_id: string;
          application_id: string | null;
          unit_id: string | null;
          applied_at: Date | null;
          created_at: Date | null;
          applied_by: string | null;
          vaccinator: string | null;
          lot_number: string | null;
        }[]
      >`
        SELECT e.status, e.sold_unit_id, a.id AS application_id, a.unit_id, a.applied_at, a.created_at, a.applied_by,
               w.name AS vaccinator, l.lot_number
          FROM dose_entitlements e
          LEFT JOIN vaccine_applications a
            ON a.tenant_id = e.tenant_id AND a.entitlement_id = e.id AND a.reversed_at IS NULL
          LEFT JOIN users w ON w.tenant_id = a.tenant_id AND w.id = a.applied_by
          LEFT JOIN stock_lots l ON l.tenant_id = a.tenant_id AND l.id = a.lot_id
         WHERE e.id = ${entitlementId}::uuid`;
      if (!row) throw new ProblemException('resource.not_found');
      if (!row.application_id) {
        const open = ['pending', 'scheduled', 'reserved'].includes(row.status);
        return { entitlementId, state: open ? 'open' : 'closed', application: null };
      }
      return {
        entitlementId,
        state: 'applied',
        application: visible.has(row.unit_id!)
          ? {
              id: row.application_id,
              appliedAt: row.applied_at!.toISOString(),
              recordedAt: row.created_at!.toISOString(),
              vaccinatorName: row.vaccinator ?? '',
              lotNumber: row.lot_number ?? '',
              mine: row.applied_by === auth.user.id,
            }
          : null,
      };
    });
  }

  // ================================================================ opções dos filtros

  async professionals(auth: RequestAuth): Promise<VaccinationProfessionals> {
    const applied = idsOf(clinicalUnits(auth));
    const attended = idsOf(queueUnits(auth));
    if (attended.length === 0) throw new ProblemException('access.forbidden');
    return this.db.run(async (tx) => ({
      items: await tx.$queryRaw<{ id: string; name: string }[]>`
        SELECT w.id, w.name FROM users w
         WHERE w.id IN (
           SELECT a.applied_by FROM vaccine_applications a WHERE a.unit_id = ANY (${applied}::uuid[])
           UNION SELECT p.service_started_by FROM appointments p
                  WHERE p.unit_id = ANY (${attended}::uuid[]) AND p.service_started_by IS NOT NULL
           UNION SELECT t.to_user_id FROM appointment_service_transfers t
                   JOIN appointments p ON p.tenant_id = t.tenant_id AND p.id = t.appointment_id
                  WHERE p.unit_id = ANY (${attended}::uuid[]))
         ORDER BY lower(w.name), w.id`,
    }));
  }
}

/** Encerrado em outro dia: foi a rotina da noite que fechou o atendimento esquecido. */
const closedLater = (r: RoomRow): boolean =>
  r.started_at !== null &&
  r.finished_at !== null &&
  todayIn(r.timezone, r.started_at) !== todayIn(r.timezone, r.finished_at);

/** Uma dose em aberto, como ela aparece no atendimento e na compra. */
function openDose(r: DoseRow, salesUnits: readonly string[]): VaccinationAttendanceDose {
  const dose = toDose(r, (unitId) => salesUnits.includes(unitId));
  return {
    entitlementId: dose.entitlementId,
    vaccine: dose.vaccine,
    number: dose.number,
    count: dose.count,
    origin: originKindOf(r),
    packageName: r.package_name,
    saleNumber: dose.saleNumber,
    status: 'open',
    applicationId: null,
    reservedLot: dose.reservedLot,
    block: dose.block,
    payment: dose.payment,
  };
}

const stageCounts = (ok: Sql): Sql => sql`json_build_object(
  'waiting', count(*) FILTER (WHERE m.stage = 'waiting' AND ${ok}),
  'in_service', count(*) FILTER (WHERE m.stage = 'in_service' AND ${ok}),
  'expected', count(*) FILTER (WHERE m.stage = 'expected' AND ${ok}))`;

/** A busca vale para a pessoa ou o número da venda; os outros filtros, todos para a mesma dose do atendimento `r`. */
export function attendanceFilter(
  input: Pick<VaccinationRoomFilters, 'vaccineId' | 'lot' | 'origin' | 'payment' | 'professionalId'>,
  search: PersonSearch,
  salesUnits: readonly string[],
): Sql {
  const parts: Sql[] = [sql`true`];
  if (search.impossible) parts.push(sql`false`);
  const person = searchFilter({ ...search, saleNumber: null }, sql`r.person_id`, null);
  const sale = search.saleNumber === null ? null : someDose(sql`s.number = ${search.saleNumber}`);
  if (person && sale) parts.push(sql`(${person} OR ${sale})`);
  else if (person ?? sale) parts.push((person ?? sale)!);
  const dose: Sql[] = [];
  if (input.vaccineId) dose.push(sql`it.vaccine_id = ${input.vaccineId}::uuid`);
  if (input.lot) dose.push(containsText(sql`lt.lot_number`, input.lot));
  if (input.origin) dose.push(originSql(sql`i.item_kind`, sql`s.customer_kind`, input.origin));
  if (input.payment) {
    dose.push(PAYMENT_STATUS[input.payment](sql`s.payment_status`));
    dose.push(sql`e.sold_unit_id = ANY (${[...salesUnits]}::uuid[])`);
  }
  if (dose.length) parts.push(someDose(joinSql(dose, ' AND ')));
  // Quem espera ou ainda vai chegar não está com ninguém: o profissional só separa quem já começou.
  if (input.professionalId) {
    parts.push(sql`(r.stage IN ('waiting', 'expected') OR r.professional_id = ${input.professionalId}::uuid)`);
  }
  return joinSql(parts, ' AND ');
}

/** A venda recente para aplicar na hora, sem horário: o dia certo, no fuso da unidade, é conferido em `PURCHASE`. */
const soldForNow = (units: readonly string[], now: Date): Sql => sql`
  e.sold_unit_id = ANY (${[...units]}::uuid[]) AND ap.id IS NULL AND e.intent = 'immediate'
  AND coalesce(s.confirmed_at, e.created_at) >= ${new Date(now.getTime() - 48 * HOUR_MS)}`;

/** As compras de hoje fora da fila, uma linha por pessoa e unidade. `matches`: alguma dose passa na busca e nos filtros. */
function purchaseGroups(
  tenantId: string,
  now: Date,
  units: readonly string[],
  input: VaccinationRoomFilters,
  search: PersonSearch,
  salesUnits: readonly string[],
): Sql {
  const parts: Sql[] = [sql`true`];
  const person = searchFilter(search, sql`d.person_id`, sql`d.sale_number`);
  if (person) parts.push(person);
  if (input.vaccineId) parts.push(sql`d.vaccine_id = ${input.vaccineId}::uuid`);
  if (input.lot) parts.push(containsText(sql`d.reserved_lot`, input.lot));
  if (input.origin) parts.push(originSql(sql`d.item_kind`, sql`d.customer_kind`, input.origin));
  if (input.payment) {
    parts.push(PAYMENT_STATUS[input.payment](sql`d.payment_status`));
    parts.push(sql`d.sold_unit_id = ANY (${[...salesUnits]}::uuid[])`);
  }
  return sql`
    ${openDoses({
      tenantId,
      now,
      where: soldForNow(units, now),
    })},
    purchases AS (
      SELECT d.person_id, d.unit_id, min(d.sold_at) AS sold_at, array_agg(d.id ORDER BY d.sold_at, d.id) AS ids,
             bool_or((${joinSql(parts, ' AND ')}) IS TRUE) AS matches
        FROM doses d WHERE ${PURCHASE} GROUP BY d.person_id, d.unit_id)`;
}
