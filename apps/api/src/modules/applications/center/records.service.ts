import { Injectable } from '@nestjs/common';
import type {
  ApplicationDose,
  VaccinationDocument,
  VaccinationDocumentRequest,
  VaccinationHistoryFilters,
  VaccinationHistoryPage,
  VaccinationRecordChange,
  VaccinationRecordDetail,
  VaccinationRecordStatus,
  VaccineApplication,
} from '@sl/contracts';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { PiiCipher } from '../../../core/crypto/pii.js';
import { joinSql, type Sql, sql } from '../../../core/db/sql.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../../core/pagination/cursor.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { isoDateOf, todayIn } from '../../patients/patient-rules.js';
import { PatientsService } from '../../patients/patients.service.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { personAliases } from '../../sales/sales.service.js';
import { ApplicationsService } from '../applications.service.js';
import { clinicalUnits, idsOf, readsText, scopeOf, unitsThat, zoneOf } from './center-access.js';
import { openDoses, originSql, PAYMENT_STATUS, personOf } from './open-doses.js';
import {
  containsText,
  lookupIsolation,
  mainPatientId,
  parseSearch,
  type PersonSearch,
  searchFilter,
} from './person-search.js';
import { VaccinationQueueService, unwrapLookup } from './queue.service.js';
import { type ReactionSqlRow, reactionRows, toReaction } from './reactions-sql.js';
import { officialStatusOf, RECORD_STATUS } from './record-status.js';

interface HistoryRow {
  id: string;
  person_id: string;
  person_name: string;
  birth_date: Date | null;
  vaccine_name: string;
  product_name: string;
  manufacturer: string;
  lot_number: string;
  dose: string;
  applied_at: Date;
  vaccinator_name: string;
  unit_id: string;
  unit_name: string;
  package_name: string | null;
  item_kind: string;
  status: VaccinationRecordStatus;
  rectifies_id: string | null;
  reactions: number;
  sort_key: string;
}

/** Um registro e os que ele corrigiu ou que o corrigiram, do primeiro ao que vale. */
interface ChainRow {
  id: string;
  lot_number: string;
  product_name: string;
  dose: string;
  route: string;
  site: string;
  applied_at: Date;
  reversed_at: Date | null;
  reversed_by: string | null;
  reverser_name: string | null;
  reversal_reason: Uint8Array | null;
}

type HistoryCriteria = Pick<
  VaccinationHistoryFilters,
  'personId' | 'vaccineId' | 'lot' | 'professionalId' | 'origin' | 'payment' | 'from' | 'to' | 'status'
>;

const HISTORY_FROM = sql`
  FROM vaccine_applications a
  JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
  JOIN stock_lots l ON l.tenant_id = a.tenant_id AND l.id = a.lot_id
  JOIN dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
  JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
  JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id`;

/** O histórico das doses aplicadas, um registro por inteiro e o comprovante (ADR-0068). Nada aqui mexe no estoque. */
@Injectable()
export class VaccinationRecordsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly pii: PiiCipher,
    private readonly patients: PatientsService,
    private readonly queue: VaccinationQueueService,
    private readonly applications: ApplicationsService,
  ) {}

  /** Os filtros do Histórico. A sala conta as doses de hoje com eles: o número e a lista que ele abre não divergem. */
  private async filters(
    tx: TenantTransactionClient,
    unitIds: readonly string[],
    search: PersonSearch,
    input: HistoryCriteria,
    salesUnits: readonly string[],
  ): Promise<Sql[]> {
    const filters: Sql[] = [sql`a.unit_id = ANY (${[...unitIds]}::uuid[])`];
    const byText = searchFilter(search, sql`a.patient_person_id`, sql`s.number`);
    if (byText) filters.push(byText);
    if (input.personId) {
      filters.push(sql`a.patient_person_id = ANY (${await personAliases(tx, input.personId)}::uuid[])`);
    }
    if (input.vaccineId) filters.push(sql`a.vaccine_id = ${input.vaccineId}::uuid`);
    if (input.lot) filters.push(containsText(sql`l.lot_number`, input.lot));
    if (input.professionalId) filters.push(sql`a.applied_by = ${input.professionalId}::uuid`);
    if (input.origin) filters.push(originSql(sql`i.item_kind`, sql`s.customer_kind`, input.origin));
    if (input.payment) {
      filters.push(PAYMENT_STATUS[input.payment](sql`s.payment_status`));
      filters.push(sql`e.sold_unit_id = ANY (${[...salesUnits]}::uuid[])`);
    }
    // O dia é o da unidade; o limite bruto, com folga de fuso, evita ler o histórico inteiro.
    if (input.from) {
      filters.push(sql`a.applied_at >= ${new Date(Date.parse(`${input.from}T00:00:00Z`) - 48 * 3_600_000)}`);
      filters.push(sql`(a.applied_at AT TIME ZONE u.timezone)::date >= ${input.from}::date`);
    }
    if (input.to) {
      filters.push(sql`a.applied_at < ${new Date(Date.parse(`${input.to}T00:00:00Z`) + 72 * 3_600_000)}`);
      filters.push(sql`(a.applied_at AT TIME ZONE u.timezone)::date <= ${input.to}::date`);
    }
    if (input.status) filters.push(sql`${RECORD_STATUS} = ${input.status}`);
    return filters;
  }

  /**
   * As doses que valem, por unidade, com a mesma regra do Histórico. `today`: só as de hoje, no dia de cada unidade; sem ele,
   * vale o período pedido.
   */
  async countByUnit(
    tx: TenantTransactionClient,
    unitIds: readonly string[],
    input: Partial<HistoryCriteria>,
    options: { today?: Date; search?: PersonSearch; salesUnits?: readonly string[] } = {},
  ): Promise<Map<string, number>> {
    if (unitIds.length === 0) return new Map();
    const where = await this.validApplications(tx, unitIds, input, options);
    const rows = await tx.$queryRaw<{ unit_id: string; n: number }[]>`
      SELECT a.unit_id, count(*)::int AS n ${HISTORY_FROM} WHERE ${where} GROUP BY a.unit_id`;
    return new Map(rows.map((r) => [r.unit_id, r.n]));
  }

  /** Quem aplicou, quantas doses que valem e em quantas pessoas diferentes. */
  async byProfessional(
    tx: TenantTransactionClient,
    unitIds: readonly string[],
    input: Partial<HistoryCriteria>,
  ): Promise<{ id: string; name: string; applied: number; people: number }[]> {
    if (unitIds.length === 0) return [];
    const where = await this.validApplications(tx, unitIds, input, {});
    return tx.$queryRaw`
      SELECT w.id, w.name, count(*)::int AS applied,
             count(DISTINCT ${mainPatientId(sql`p0.id`, sql`p0.duplicate_of_id`)})::int AS people
        ${HISTORY_FROM}
        JOIN users w ON w.tenant_id = a.tenant_id AND w.id = a.applied_by
        JOIN patients p0 ON p0.tenant_id = a.tenant_id AND p0.id = a.patient_person_id
       WHERE ${where} GROUP BY w.id, w.name ORDER BY applied DESC, lower(w.name), w.id`;
  }

  private async validApplications(
    tx: TenantTransactionClient,
    unitIds: readonly string[],
    input: Partial<HistoryCriteria>,
    options: { today?: Date; search?: PersonSearch; salesUnits?: readonly string[] },
  ): Promise<Sql> {
    const { today } = options;
    const criteria: HistoryCriteria = {
      personId: null,
      vaccineId: null,
      lot: '',
      professionalId: null,
      origin: null,
      payment: null,
      ...input,
      status: 'valid',
      from: today ? null : (input.from ?? null),
      to: today ? null : (input.to ?? null),
    };
    const filters = await this.filters(
      tx,
      unitIds,
      options.search ?? parseSearch('', null),
      criteria,
      options.salesUnits ?? [],
    );
    if (today) {
      filters.push(sql`a.applied_at >= ${new Date(today.getTime() - 48 * 3_600_000)}`);
      filters.push(
        sql`(a.applied_at AT TIME ZONE u.timezone)::date = (${today}::timestamptz AT TIME ZONE u.timezone)::date`,
      );
    }
    return joinSql(filters, ' AND ');
  }

  async query(
    auth: RequestAuth,
    client: ClientInfo,
    input: VaccinationHistoryFilters,
  ): Promise<VaccinationHistoryPage> {
    const scope = scopeOf(clinicalUnits(auth), input.unitId);
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    const owner = { tenantId, userId: auth.user.id };
    const after = input.cursor ? this.cursors.decodeName('vaccination_applications', owner, input.cursor) : null;
    const search = parseSearch(input.search, this.queue.cpfIndexFor(auth, tenantId));
    const salesUnits = idsOf(unitsThat(auth, 'sales.read'));
    if (input.payment && salesUnits.length === 0) throw new ProblemException('access.forbidden');
    const outcome = await this.db.run(
      async (tx): Promise<{ ok: VaccinationHistoryPage } | { limited: number }> => {
        if (search.byCpf) {
          const refused = await this.patients.guardLookup(tx, auth, client, true);
          if (refused) return refused;
        }
        const filters = await this.filters(tx, idsOf(scope), search, input, salesUnits);
        const byText = searchFilter(search, sql`a.patient_person_id`, sql`s.number`);
        const where = joinSql(filters, ' AND ');
        const key = sql`(to_char(a.applied_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')) COLLATE "C"`;
        const position = after ? sql`AND (${key}, a.id) < (${after.name}::text COLLATE "C", ${after.id}::uuid)` : sql``;
        const rows = await tx.$queryRaw<HistoryRow[]>`
          SELECT a.id, p.id AS person_id, coalesce(p.social_name, p.full_name) AS person_name, p.birth_date,
                 v.name AS vaccine_name, r.trade_name AS product_name, r.manufacturer, l.lot_number, a.dose, a.applied_at,
                 w.name AS vaccinator_name, a.unit_id, u.name AS unit_name, vp.name AS package_name, i.item_kind,
                 ${RECORD_STATUS} AS status, a.rectifies_id, ${reactionsOf(sql`a`)} AS reactions, ${key} AS sort_key
            ${HISTORY_FROM}
            LEFT JOIN vaccine_packages vp ON vp.tenant_id = i.tenant_id AND vp.id = i.package_id
            JOIN patients p0 ON p0.tenant_id = a.tenant_id AND p0.id = a.patient_person_id
            JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = ${mainPatientId(sql`p0.id`, sql`p0.duplicate_of_id`)}
            JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
            JOIN vaccine_products r ON r.tenant_id = a.tenant_id AND r.id = a.product_id
            JOIN users w ON w.tenant_id = a.tenant_id AND w.id = a.applied_by
           WHERE ${where} ${position}
           ORDER BY ${key} DESC, a.id DESC LIMIT ${input.limit + 1}`;
        const page = pageFrom(rows, input.limit, (last) =>
          this.cursors.encodeName('vaccination_applications', owner, { name: last.sort_key, id: last.id }),
        );
        let total: number | null = null;
        if (!after) {
          const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n ${HISTORY_FROM} WHERE ${where}`;
          total = row?.n ?? 0;
          await this.audit.record(
            {
              ...actorOf(auth, client),
              ...(input.unitId ? { unitId: scope[0]!.id, unitName: scope[0]!.name } : {}),
              action: 'vaccination_center.history_viewed',
              entityType: 'vaccine_application',
              entityLabel: null,
              changes: {
                results: total,
                byPerson: byText !== null || input.personId !== null,
                byLot: input.lot !== '',
              },
            },
            tx,
          );
        }
        if (search.byCpf) {
          await this.patients.recordLookup(tx, auth, client, {
            byIdentifier: true,
            results: total ?? page.items.length,
            truncated: page.nextCursor !== null,
          });
        }
        const official = await officialStatusOf(
          tx,
          page.items.map((r) => r.id),
        );
        return {
          ok: {
            today: todayIn(zoneOf(scope), now),
            items: page.items.map((r) => ({
              applicationId: r.id,
              patient: personOf(r),
              vaccineName: r.vaccine_name,
              productName: r.product_name,
              manufacturer: r.manufacturer,
              lotNumber: r.lot_number,
              dose: r.dose as ApplicationDose,
              appliedAt: r.applied_at.toISOString(),
              vaccinatorName: r.vaccinator_name,
              unit: { id: r.unit_id, name: r.unit_name },
              origin: { kind: r.item_kind === 'package' ? 'package' : 'single', packageName: r.package_name },
              status: r.status,
              correction: r.rectifies_id !== null,
              official: official.get(r.id) ?? null,
              reactions: r.reactions,
            })),
            nextCursor: page.nextCursor,
            total,
          },
        };
      },
      { isolationLevel: lookupIsolation(search) },
    );
    return unwrapLookup(outcome);
  }

  async detail(auth: RequestAuth, client: ClientInfo, id: string): Promise<VaccinationRecordDetail> {
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    return this.db.run(
      async (tx) => {
        const row = await this.visible(tx, auth, id);
        const application = await this.applications.view(tx, tenantId, id);
        const canReadText = readsText(auth, row.unitId);
        const owner = { tenantId, patientId: row.patientPersonId };
        const open = (sealed: Uint8Array | null) =>
          canReadText && sealed ? this.pii.openNote(owner, 'application_note', sealed) : null;
        const chain = await this.chain(tx, id);
        const own = chain.findIndex((c) => c.id === id);
        const last = chain.at(-1)!;
        const status: VaccinationRecordStatus =
          own < chain.length - 1 ? 'corrected' : row.reversedAt ? 'reversed' : 'valid';
        const reactions = await tx.$queryRaw<ReactionSqlRow[]>`
          ${reactionRows(now)} SELECT r.* FROM reactions r WHERE r.application_id = ${last.id}::uuid
           ORDER BY r.sort_key DESC, r.id DESC LIMIT 50`;
        const view: VaccinationRecordDetail = {
          application,
          patient: await this.person(tx, row.patientPersonId),
          status,
          recordedAt: row.createdAt.toISOString(),
          backdated: row.backdateReason !== null,
          canReadText,
          backdateReason: open(row.backdateReason),
          notes: open(row.notes),
          guidance: open(row.guidance),
          corrections: chain.slice(0, -1).map((before, i) => {
            const after = chain[i + 1]!;
            return {
              fromId: before.id,
              toId: after.id,
              by: {
                at: (before.reversed_at ?? now).toISOString(),
                userId: before.reversed_by,
                name: before.reverser_name ?? '',
              },
              reason: open(before.reversal_reason),
              changes: changesBetween(before, after),
            };
          }),
          currentId: status === 'corrected' ? last.id : null,
          reactions: reactions.map(toReaction),
          permissions: permissionsOf(auth, row, status),
        };
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: row.unitId,
            unitName: application.unit.name,
            action: 'vaccination_center.record_viewed',
            entityType: 'vaccine_application',
            entityId: id,
            entityLabel: application.vaccine.name,
            changes: {},
          },
          tx,
        );
        return view;
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** Os dados do comprovante ou da etiqueta. Emitir de novo é só ler: fica na auditoria e não registra nada mais. */
  async document(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    kind: VaccinationDocumentRequest['kind'],
  ): Promise<VaccinationDocument> {
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    return this.db.run(
      async (tx) => {
        const row = await this.visible(tx, auth, id);
        // O documento é do que vale hoje: o registro estornado ou substituído não gera comprovante.
        if (row.reversedAt) throw new ProblemException('application.already_reversed');
        const application = await this.applications.view(tx, tenantId, id);
        const unit = await tx.unit.findUniqueOrThrow({
          where: { id: row.unitId },
          include: { legalEntity: { select: { corporateName: true, cnpj: true } } },
        });
        const street = [unit.street, unit.number].filter(Boolean).join(', ');
        const address = street
          ? [street, unit.complement, unit.district, `${unit.city}/${unit.uf}`].filter(Boolean).join(' · ')
          : null;
        const guidance =
          row.guidance && readsText(auth, row.unitId)
            ? this.pii.openNote({ tenantId, patientId: row.patientPersonId }, 'application_note', row.guidance)
            : null;
        const document: VaccinationDocument = {
          application,
          patient: await this.person(tx, row.patientPersonId),
          unit: {
            name: unit.name,
            legalName: unit.legalEntity.corporateName,
            cnpj: unit.legalEntity.cnpj,
            address,
          },
          guidance,
          nextDue: await this.nextDue(tx, tenantId, now, row.patientPersonId, application),
          issuedAt: now.toISOString(),
          issuedBy: auth.user.name,
        };
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: row.unitId,
            unitName: unit.name,
            action: 'application.document_printed',
            entityType: 'vaccine_application',
            entityId: id,
            entityLabel: application.vaccine.name,
            changes: { kind },
          },
          tx,
        );
        return document;
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** O próximo retorno da mesma vacina: o horário marcado ou a data validada, da dose contratada ou só prevista. */
  private async nextDue(
    tx: TenantTransactionClient,
    tenantId: string,
    now: Date,
    personId: string,
    application: VaccineApplication,
  ): Promise<VaccinationDocument['nextDue']> {
    const aliases = await personAliases(tx, personId);
    const [row] = await tx.$queryRaw<{ on: Date }[]>`
      WITH ${openDoses({
        tenantId,
        now,
        where: sql`e.beneficiary_person_id = ANY (${aliases}::uuid[]) AND e.vaccine_id = ${application.vaccine.id}::uuid`,
      })}
      SELECT x."on" FROM (
        SELECT d.day AS "on" FROM doses d WHERE d.day_basis IN ('appointment', 'forecast', 'interval') AND d.day >= d.today
        UNION ALL
        SELECT f.due_on FROM dose_forecasts f
         WHERE f.patient_person_id = ANY (${aliases}::uuid[]) AND f.vaccine_id = ${application.vaccine.id}::uuid
           AND f.ended_at IS NULL AND f.status = 'confirmed') x
       ORDER BY x."on" LIMIT 1`;
    return row ? { on: isoDateOf(row.on)!, vaccineName: application.vaccine.name } : null;
  }

  private async visible(tx: TenantTransactionClient, auth: RequestAuth, id: string) {
    const row = await tx.vaccineApplication.findUnique({
      where: { id },
      select: {
        id: true,
        unitId: true,
        patientPersonId: true,
        appliedBy: true,
        createdAt: true,
        reversedAt: true,
        backdateReason: true,
        notes: true,
        guidance: true,
      },
    });
    if (!row || !clinicalUnits(auth).some((u) => u.id === row.unitId)) throw new ProblemException('resource.not_found');
    return row;
  }

  private async person(tx: TenantTransactionClient, id: string) {
    const [p] = await tx.$queryRaw<{ person_id: string; person_name: string; birth_date: Date | null }[]>`
      SELECT p.id AS person_id, coalesce(p.social_name, p.full_name) AS person_name, p.birth_date
        FROM patients o JOIN patients p ON p.tenant_id = o.tenant_id AND p.id = ${mainPatientId(sql`o.id`, sql`o.duplicate_of_id`)}
       WHERE o.id = ${id}::uuid`;
    if (!p) throw new ProblemException('resource.not_found');
    return personOf(p);
  }

  /** Do primeiro registro ao que vale: cada correção aponta o anterior. */
  private async chain(tx: TenantTransactionClient, id: string): Promise<ChainRow[]> {
    return tx.$queryRaw<ChainRow[]>`
      WITH RECURSIVE back AS (
        SELECT a.tenant_id, a.id, a.rectifies_id, 0 AS step FROM vaccine_applications a WHERE a.id = ${id}::uuid
        UNION ALL
        SELECT o.tenant_id, o.id, o.rectifies_id, b.step - 1 FROM back b
          JOIN vaccine_applications o ON o.tenant_id = b.tenant_id AND o.id = b.rectifies_id
      ), forth AS (
        SELECT b.tenant_id, b.id, b.step FROM back b WHERE b.step = 0
        UNION ALL
        SELECT n.tenant_id, n.id, f.step + 1 FROM forth f
          JOIN vaccine_applications n ON n.tenant_id = f.tenant_id AND n.rectifies_id = f.id
      ), chain AS (SELECT tenant_id, id, step FROM back UNION SELECT tenant_id, id, step FROM forth)
      SELECT a.id, l.lot_number, r.trade_name AS product_name, a.dose, a.route, a.site, a.applied_at, a.reversed_at,
             a.reversed_by, w.name AS reverser_name, a.reversal_reason
        FROM chain c
        JOIN vaccine_applications a ON a.tenant_id = c.tenant_id AND a.id = c.id
        JOIN stock_lots l ON l.tenant_id = a.tenant_id AND l.id = a.lot_id
        JOIN vaccine_products r ON r.tenant_id = a.tenant_id AND r.id = a.product_id
        LEFT JOIN users w ON w.tenant_id = a.tenant_id AND w.id = a.reversed_by
       ORDER BY c.step`;
  }
}

/** As reações do registro e as dos que ele corrigiu: a correção não apaga a reação já anotada. */
const reactionsOf = (a: Sql): Sql => sql`(
  WITH RECURSIVE origin AS (
    SELECT ${a}.id, ${a}.rectifies_id
    UNION ALL
    SELECT o.id, o.rectifies_id FROM origin g JOIN vaccine_applications o ON o.tenant_id = ${a}.tenant_id AND o.id = g.rectifies_id
  )
  SELECT count(*)::int FROM adverse_events x WHERE x.tenant_id = ${a}.tenant_id AND x.application_id IN (SELECT id FROM origin))`;

const changesBetween = (before: ChainRow, after: ChainRow): VaccinationRecordChange[] => {
  const pairs: [VaccinationRecordChange['field'], string, string][] = [
    ['lot', before.lot_number, after.lot_number],
    ['product', before.product_name, after.product_name],
    ['dose', before.dose, after.dose],
    ['route', before.route, after.route],
    ['site', before.site, after.site],
    ['appliedAt', before.applied_at.toISOString(), after.applied_at.toISOString()],
  ];
  return pairs.filter(([, a, b]) => a !== b).map(([field, a, b]) => ({ field, before: a, after: b }));
};

/** Corrigir e estornar são de outra pessoa, nunca de quem aplicou. */
const permissionsOf = (
  auth: RequestAuth,
  row: { unitId: string; appliedBy: string },
  status: VaccinationRecordStatus,
): VaccinationRecordDetail['permissions'] => {
  const valid = status === 'valid';
  const writes = hasAt(auth.grants, row.unitId, 'applications.write');
  const reverses = hasAt(auth.grants, row.unitId, 'applications.reverse') && row.appliedBy !== auth.user.id;
  return { correct: valid && reverses, reverse: valid && reverses, react: valid && writes, forecast: valid && writes };
};
