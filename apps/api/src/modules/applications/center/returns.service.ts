import { Injectable } from '@nestjs/common';
import {
  type ApplicationDose,
  type ScheduleRules,
  type ScheduleRulesDecisionRequestSchema,
  VACCINATION_SCHEDULE_VERSION,
  type VaccinationDayBasis,
  type VaccinationForecast,
  type VaccinationForecastCancelRequestSchema,
  type VaccinationForecastCreateRequestSchema,
  type VaccinationForecastSuggestion,
  type VaccinationForecastSuggestionRequestSchema,
  type VaccinationReturn,
  type VaccinationReturnsFilters,
  type VaccinationReturnsPage,
  vaccinationStatus,
  type VaccineCardGroup,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../../core/db/db-errors.js';
import { PiiCipher } from '../../../core/crypto/pii.js';
import { joinSql, type Sql, sql } from '../../../core/db/sql.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../../core/pagination/cursor.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { patientScheduleDoses } from '../../appointments/next-doses.js';
import { dateColumn, isoDateOf, todayIn } from '../../patients/patient-rules.js';
import { PatientsService } from '../../patients/patients.service.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { personAliases } from '../../sales/sales.service.js';
import { requireUnit } from '../../stock/stock-reads.service.js';
import { fieldError, idsOf, queueUnits, readsText, scopeOf, zoneOf } from './center-access.js';
import { registryOf, requireRegistry } from './clinical-registry.js';
import { forecastById, liveForecastId, readForecasts } from './forecasts-sql.js';
import { appointmentOf, forecastOf, openDoses, personOf } from './open-doses.js';
import { lookupIsolation, parseSearch, searchFilter } from './person-search.js';
import { unwrapLookup, VaccinationQueueService } from './queue.service.js';
import { RETURN_VIEWS, returnsRows } from './returns-sql.js';

export type ForecastCreateInput = z.output<typeof VaccinationForecastCreateRequestSchema>;
export type ForecastCancelInput = z.output<typeof VaccinationForecastCancelRequestSchema>;
export type ForecastSuggestionInput = z.output<typeof VaccinationForecastSuggestionRequestSchema>;
export type ScheduleRulesDecisionInput = z.output<typeof ScheduleRulesDecisionRequestSchema>;

/** A data digitada errada (2126) não vira retorno. */
const MAX_YEARS_AHEAD = 10;
const br = (iso: string) => iso.split('-').reverse().join('/');

interface ReturnRow {
  key: string;
  id: string;
  entitlement_id: string | null;
  person_id: string;
  person_name: string;
  birth_date: Date | null;
  vaccine_id: string;
  vaccine_name: string;
  unit_id: string;
  unit_name: string;
  dose_index: number | null;
  dose_count: number | null;
  dose: string | null;
  day: Date | null;
  day_basis: string | null;
  overdue: boolean;
  appointment_id: string | null;
  starts_at: Date | null;
  appointment_status: string | null;
  forecast_id: string | null;
  forecast_status: string | null;
  forecast_due_on: Date | null;
  forecast_basis: string | null;
  sort_key: string;
}

/** O pedido de data para uma dose, já conferido: a pessoa do cadastro principal, a vacina e a dose contratada, se houver. */
interface ForecastTarget {
  unit: { id: string; name: string; timezone: string };
  personId: string;
  storedPersonId: string;
  aliases: string[];
  vaccine: { id: string; name: string; cardGroup: string | null };
  entitlementId: string | null;
}

/**
 * Aprazamentos (ADR-0068): a lista dos retornos e a data de cada um. O sistema calcula, e um profissional valida. Sem o
 * intervalo do pacote ou as regras aprovadas, a data fica para revisão. Marcar o horário continua na Agenda.
 */
@Injectable()
export class ReturnsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly pii: PiiCipher,
    private readonly patients: PatientsService,
    private readonly queue: VaccinationQueueService,
  ) {}

  async query(
    auth: RequestAuth,
    client: ClientInfo,
    input: VaccinationReturnsFilters,
  ): Promise<VaccinationReturnsPage> {
    const scope = scopeOf(queueUnits(auth), input.unitId);
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    const owner = { tenantId, userId: auth.user.id };
    const after = input.cursor ? this.cursors.decodeName('vaccination_returns', owner, input.cursor) : null;
    const search = parseSearch(input.search, this.queue.cpfIndexFor(auth, tenantId));
    const outcome = await this.db.run(
      async (tx): Promise<{ ok: VaccinationReturnsPage } | { limited: number }> => {
        if (search.byCpf) {
          const refused = await this.patients.guardLookup(tx, auth, client, true);
          if (refused) return refused;
        }
        const filters: Sql[] = [sql`true`];
        const byText = searchFilter(search, sql`r.person_id`, sql`r.sale_number`);
        if (byText) filters.push(byText);
        if (input.vaccineId) filters.push(sql`r.vaccine_id = ${input.vaccineId}::uuid`);
        if (input.from) filters.push(sql`r.day >= ${input.from}::date`);
        if (input.to) filters.push(sql`r.day <= ${input.to}::date`);
        const common = joinSql(filters, ' AND ');
        const returns = returnsRows({ tenantId, now, unitIds: idsOf(scope) });
        const key = sql`(coalesce(to_char(r.day, 'YYYY-MM-DD'), '9999-99-99') || '|' || r.person_sort) COLLATE "C"`;
        const position = after ? sql`AND (${key}, r.id) > (${after.name}::text COLLATE "C", ${after.id}::uuid)` : sql``;
        const rows = await tx.$queryRaw<ReturnRow[]>`
          WITH ${returns},
          page AS (
            SELECT r.*, ${key} AS sort_key FROM returns r
             WHERE ${common} AND ${RETURN_VIEWS[input.view]} ${position}
             ORDER BY ${key}, r.id LIMIT ${input.limit + 1})
          SELECT r.*, v.name AS vaccine_name,
                 (SELECT count(*)::int FROM dose_entitlements o
                   WHERE o.tenant_id = r.tenant_id AND o.sale_item_id = r.sale_item_id
                     AND o.package_item_position IS NOT DISTINCT FROM r.position) AS dose_count
            FROM page r JOIN vaccines v ON v.tenant_id = r.tenant_id AND v.id = r.vaccine_id
           ORDER BY r.sort_key, r.id`;
        const page = pageFrom(rows, input.limit, (last) =>
          this.cursors.encodeName('vaccination_returns', owner, { name: last.sort_key, id: last.id }),
        );
        let counts: VaccinationReturnsPage['counts'] = null;
        if (!after) {
          const [row] = await tx.$queryRaw<NonNullable<VaccinationReturnsPage['counts']>[]>`
            WITH ${returns}
            SELECT count(*) FILTER (WHERE r.overdue)::int AS overdue, count(*) FILTER (WHERE r.next)::int AS next,
                   count(*) FILTER (WHERE r.review)::int AS review,
                   count(*) FILTER (WHERE r.scheduled)::int AS scheduled, count(*)::int AS "all"
              FROM returns r WHERE ${common}`;
          counts = row ?? { overdue: 0, next: 0, review: 0, scheduled: 0, all: 0 };
        }
        if (search.byCpf) {
          await this.patients.recordLookup(tx, auth, client, {
            byIdentifier: true,
            results: counts?.all ?? page.items.length,
            truncated: page.nextCursor !== null,
          });
        }
        return {
          ok: {
            today: todayIn(zoneOf(scope), now),
            items: page.items.map((r): VaccinationReturn => ({
              key: r.key,
              entitlementId: r.entitlement_id,
              patient: personOf(r),
              vaccine: { id: r.vaccine_id, name: r.vaccine_name },
              unit: { id: r.unit_id, name: r.unit_name },
              number: r.dose_index,
              count: r.dose_index === null ? null : Math.max(r.dose_count ?? 1, r.dose_index),
              dose: r.dose as ApplicationDose | null,
              day: isoDateOf(r.day),
              dayBasis: r.day_basis as VaccinationDayBasis | null,
              overdue: r.overdue,
              appointment: appointmentOf(r),
              forecast: forecastOf(r),
            })),
            nextCursor: page.nextCursor,
            counts,
          },
        };
      },
      { isolationLevel: lookupIsolation(search) },
    );
    return unwrapLookup(outcome);
  }

  // ================================================================ a data do retorno

  /** As datas que o sistema sabe calcular, com o porquê. Nada é gravado, e nenhuma vale sem a validação de alguém. */
  async suggestion(auth: RequestAuth, input: ForecastSuggestionInput): Promise<VaccinationForecastSuggestion> {
    return this.db.run(async (tx) => {
      const target = await this.target(tx, auth, input);
      const computed = await this.compute(tx, auth.session.tenantId, target);
      const live = await liveForecastId(tx, {
        aliases: target.aliases,
        vaccineId: target.vaccine.id,
        entitlementId: target.entitlementId,
      });
      return {
        ...computed,
        current: live
          ? ((
              await readForecasts(tx, this.pii, auth.session.tenantId, forecastById(live), (unitId) =>
                readsText(auth, unitId),
              )
            )[0] ?? null)
          : null,
        canConfirm: (await registryOf(tx, auth.session.tenantId, auth.user.id)) !== null,
      };
    });
  }

  async create(auth: RequestAuth, client: ClientInfo, input: ForecastCreateInput): Promise<VaccinationForecast> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const target = await this.target(tx, auth, input);
      const today = todayIn(target.unit.timezone, this.clock.now());
      if (input.dueOn && input.dueOn < today) {
        throw fieldError('dueOn', 'A data do retorno não pode ser em um dia que já passou');
      }
      if (input.dueOn && Number(input.dueOn.slice(0, 4)) > Number(today.slice(0, 4)) + MAX_YEARS_AHEAD) {
        throw fieldError('dueOn', 'Confira o ano da data');
      }
      if (input.basis !== 'manual') {
        const { options } = await this.compute(tx, tenantId, target);
        const option = options.find((o) => o.basis === input.basis);
        // Mudou a data calculada: quem define é o profissional, e a origem da data diz isso.
        if (!option || option.dueOn !== input.dueOn) {
          throw fieldError('basis', 'A data não é a calculada. Escolha "Definida pelo profissional".');
        }
        if (input.confirm && !option.canConfirm) throw new ProblemException('forecast.rules_not_approved');
      }
      const registry = input.confirm ? await requireRegistry(tx, tenantId, auth.user.id) : null;
      // Duas pessoas ao mesmo tempo na mesma dose: a segunda espera e recebe o aviso de que a data mudou.
      const lock = `sl:forecast:${tenantId}:${target.personId}:${target.vaccine.id}`;
      // A aplicação também encerra a previsão, e trava a dose contratada: quem chega depois vê a dose já aplicada.
      if (target.entitlementId) {
        const [open] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM dose_entitlements
           WHERE id = ${target.entitlementId}::uuid AND status IN ('pending', 'scheduled', 'reserved') FOR SHARE`;
        if (!open) throw new ProblemException('application.entitlement_unavailable');
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lock}))`;
      const live = await liveForecastId(tx, {
        aliases: target.aliases,
        vaccineId: target.vaccine.id,
        entitlementId: target.entitlementId,
      });
      if (live !== input.replacesId) throw new ProblemException('forecast.changed');
      const now = this.clock.now();
      if (live) {
        // Trocar encerra a anterior: exige na unidade dela o mesmo que cancelar.
        const previous = await tx.doseForecast.findUniqueOrThrow({ where: { id: live }, select: { unitId: true } });
        if (!hasAt(auth.grants, previous.unitId, 'applications.write')) {
          throw new ProblemException('forecast.other_unit');
        }
        const ended = await tx.doseForecast.updateMany({
          where: { id: live, endedAt: null },
          data: { status: 'superseded', endedAt: now, endedBy: auth.user.id },
        });
        if (ended.count === 0) throw new ProblemException('forecast.changed');
      }
      const created = await tx.doseForecast
        .create({
          data: {
            tenantId,
            unitId: target.unit.id,
            patientPersonId: target.storedPersonId,
            vaccineId: target.vaccine.id,
            entitlementId: target.entitlementId,
            dose: input.dose,
            dueOn: input.dueOn ? dateColumn(input.dueOn) : null,
            basis: input.basis,
            ruleVersion: input.basis === 'schedule' ? VACCINATION_SCHEDULE_VERSION : null,
            status: registry ? 'confirmed' : 'review',
            note: input.note
              ? this.pii.sealNote({ tenantId, patientId: target.storedPersonId }, 'dose_forecast_note', input.note)
              : null,
            createdBy: auth.user.id,
            ...(registry
              ? {
                  confirmedAt: now,
                  confirmedBy: auth.user.id,
                  confirmerCouncil: registry.council,
                  confirmerNumber: registry.number,
                  confirmerUf: registry.uf,
                }
              : {}),
          },
          select: { id: true },
        })
        .catch((error: unknown) => {
          // O estorno de uma dose pode ter devolvido a previsão no mesmo instante.
          throw isUniqueViolation(error) ? new ProblemException('forecast.changed') : error;
        });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: target.unit.id,
          unitName: target.unit.name,
          action: 'dose_forecast.created',
          entityType: 'dose_forecast',
          entityId: created.id,
          entityLabel: target.vaccine.name,
          changes: {
            basis: input.basis,
            dueOn: input.dueOn,
            confirmed: registry !== null,
            ruleVersion: input.basis === 'schedule' ? VACCINATION_SCHEDULE_VERSION : null,
            replacesId: live,
          },
        },
        tx,
      );
      return (await readForecasts(tx, this.pii, tenantId, forecastById(created.id), () => true))[0]!;
    });
  }

  async cancel(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: ForecastCancelInput,
  ): Promise<VaccinationForecast> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const [row] = await tx.$queryRaw<
        { unit_id: string; unit_name: string; vaccine_name: string; person_id: string; ended_at: Date | null }[]
      >`
        SELECT f.unit_id, u.name AS unit_name, v.name AS vaccine_name, f.patient_person_id AS person_id, f.ended_at
          FROM dose_forecasts f
          JOIN units u ON u.tenant_id = f.tenant_id AND u.id = f.unit_id
          JOIN vaccines v ON v.tenant_id = f.tenant_id AND v.id = f.vaccine_id
         WHERE f.id = ${id}::uuid FOR UPDATE OF f`;
      if (!row || !hasAt(auth.grants, row.unit_id, 'applications.write')) {
        throw new ProblemException('resource.not_found');
      }
      if (row.ended_at) throw new ProblemException('forecast.changed');
      await tx.doseForecast.update({
        where: { id },
        data: {
          status: 'cancelled',
          endedAt: this.clock.now(),
          endedBy: auth.user.id,
          endNote: this.pii.sealNote({ tenantId, patientId: row.person_id }, 'dose_forecast_note', input.reason),
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unit_id,
          unitName: row.unit_name,
          action: 'dose_forecast.cancelled',
          entityType: 'dose_forecast',
          entityId: id,
          entityLabel: row.vaccine_name,
          changes: {},
        },
        tx,
      );
      return (await readForecasts(tx, this.pii, tenantId, forecastById(id), () => true))[0]!;
    });
  }

  /** A previsão gravada, para repetir a resposta de um pedido já atendido. */
  async forecast(auth: RequestAuth, id: string): Promise<VaccinationForecast> {
    return this.db.run(async (tx) => {
      const [row] = await readForecasts(tx, this.pii, auth.session.tenantId, forecastById(id), (unitId) =>
        readsText(auth, unitId),
      );
      if (!row || !hasAt(auth.grants, row.unit.id, 'applications.write')) {
        throw new ProblemException('resource.not_found');
      }
      return row;
    });
  }

  private async target(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    input: { unitId: string; personId: string; vaccineId: string; entitlementId: string | null },
  ): Promise<ForecastTarget> {
    const unit = requireUnit(auth, input.unitId, 'applications.write', 'registrar retornos');
    const person = await tx.patient.findUnique({
      where: { id: input.personId },
      select: { id: true, duplicateOfId: true },
    });
    if (!person) throw new ProblemException('resource.not_found');
    const personId = person.duplicateOfId ?? person.id;
    const aliases = await personAliases(tx, personId);
    const vaccine = await tx.vaccine.findUnique({
      where: { id: input.vaccineId },
      select: { id: true, name: true, cardGroup: true },
    });
    if (!vaccine) throw fieldError('vaccineId', 'Selecione uma vacina do catálogo');
    let storedPersonId = personId;
    if (input.entitlementId) {
      const entitlement = await tx.doseEntitlement.findUnique({
        where: { id: input.entitlementId },
        select: { beneficiaryPersonId: true, vaccineId: true, status: true },
      });
      if (
        !entitlement?.beneficiaryPersonId ||
        !aliases.includes(entitlement.beneficiaryPersonId) ||
        entitlement.vaccineId !== vaccine.id ||
        !['pending', 'scheduled', 'reserved'].includes(entitlement.status)
      ) {
        throw new ProblemException('application.entitlement_unavailable');
      }
      storedPersonId = entitlement.beneficiaryPersonId;
    }
    return { unit, personId, storedPersonId, aliases, vaccine, entitlementId: input.entitlementId };
  }

  /** O intervalo do pacote, contado da dose anterior aplicada, e o calendário, na versão em uso das regras. */
  private async compute(
    tx: TenantTransactionClient,
    tenantId: string,
    target: ForecastTarget,
  ): Promise<Pick<VaccinationForecastSuggestion, 'options' | 'reviewReasons'>> {
    const now = this.clock.now();
    const today = todayIn(target.unit.timezone, now);
    const options: VaccinationForecastSuggestion['options'] = [];
    const reviewReasons: VaccinationForecastSuggestion['reviewReasons'] = [];
    const notPast = (on: string) => (on < today ? today : on);

    if (target.entitlementId) {
      const [dose] = await tx.$queryRaw<
        {
          item_kind: string;
          dose_index: number;
          interval_days: number | null;
          previous_on: Date | null;
          due_on: Date | null;
        }[]
      >`
        WITH ${openDoses({ tenantId, now, where: sql`e.id = ${target.entitlementId}::uuid` })}
        SELECT d.item_kind, d.dose_index, d.interval_days, (d.prev_applied_at AT TIME ZONE d.timezone)::date AS previous_on,
               (d.prev_applied_at AT TIME ZONE d.timezone)::date + d.interval_days AS due_on
          FROM doses d`;
      const due = isoDateOf(dose?.due_on ?? null);
      if (dose && due) {
        options.push({
          basis: 'package',
          dueOn: notPast(due),
          dose: null,
          explanation: `${dose.interval_days} dias depois da dose anterior, de ${br(isoDateOf(dose.previous_on)!)}, conforme o pacote.${
            due < today ? ` A data era ${br(due)}: já pode ser feita.` : ''
          }`,
          ruleVersion: null,
          canConfirm: true,
        });
      } else if (dose?.item_kind === 'package' && dose.dose_index > 1 && dose.interval_days === null) {
        reviewReasons.push('no_interval');
      }
    }

    const patient = await tx.patient.findUniqueOrThrow({
      where: { id: target.personId },
      select: { birthDate: true },
    });
    const birthDate = isoDateOf(patient.birthDate);
    if (!birthDate) return { options, reviewReasons: [...reviewReasons, 'no_birth_date'] };
    const doses = (await Promise.all(target.aliases.map((id) => patientScheduleDoses(tx, id)))).flat();
    const item = target.vaccine.cardGroup
      ? vaccinationStatus({ birthDate, today, doses }).items.find(
          (i) => i.group === (target.vaccine.cardGroup as VaccineCardGroup),
        )
      : undefined;
    if (!item) return { options, reviewReasons: [...reviewReasons, 'no_rule'] };
    const approved = (await this.decision(tx))?.decision === 'approved';
    if (!approved) reviewReasons.push('rules_not_approved');
    options.push({
      basis: 'schedule',
      dueOn: notPast(item.dueFrom),
      dose: item.dose,
      explanation: `${
        item.dueFrom <= today
          ? `Pode ser feita desde ${br(item.dueFrom)}`
          : `Pode ser feita a partir de ${br(item.dueFrom)}`
      }, pelo calendário.${item.note ? ` ${item.note}` : ''}`,
      ruleVersion: VACCINATION_SCHEDULE_VERSION,
      canConfirm: approved,
    });
    return { options, reviewReasons };
  }

  // ================================================================ regras do calendário

  async rules(auth: RequestAuth): Promise<ScheduleRules> {
    return this.db.run((tx) => this.rulesView(tx, auth));
  }

  async decide(auth: RequestAuth, client: ClientInfo, input: ScheduleRulesDecisionInput): Promise<ScheduleRules> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      // Quem aprova lê uma versão. Se ela mudou no meio, o OK não passa para a nova.
      if (input.version !== VACCINATION_SCHEDULE_VERSION) {
        throw fieldError('version', 'As regras em uso mudaram. Leia a versão atual antes de decidir.');
      }
      const registry = await requireRegistry(tx, tenantId, auth.user.id);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:schedule-rules:${tenantId}`}))`;
      const last = await this.decision(tx);
      if ((last?.decision ?? 'revoked') !== input.decision) {
        const row = await tx.vaccinationScheduleApproval.create({
          data: {
            tenantId,
            version: input.version,
            decision: input.decision,
            note: input.note,
            decidedBy: auth.user.id,
            council: registry.council,
            number: registry.number,
            uf: registry.uf,
          },
          select: { id: true },
        });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'vaccination_schedule.decided',
            entityType: 'vaccination_schedule',
            entityId: row.id,
            entityLabel: input.version,
            changes: { version: input.version, decision: input.decision },
          },
          tx,
        );
      }
      return this.rulesView(tx, auth);
    });
  }

  private decision(tx: TenantTransactionClient) {
    return tx.vaccinationScheduleApproval.findFirst({
      where: { version: VACCINATION_SCHEDULE_VERSION },
      orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
    });
  }

  private async rulesView(tx: TenantTransactionClient, auth: RequestAuth): Promise<ScheduleRules> {
    const last = await this.decision(tx);
    const user = last ? await tx.user.findUnique({ where: { id: last.decidedBy }, select: { name: true } }) : null;
    const publishes = auth.units.some((u) => hasAt(auth.grants, u.id, 'stock.clinical.publish'));
    return {
      version: VACCINATION_SCHEDULE_VERSION,
      approved: last?.decision === 'approved',
      decision: last
        ? {
            at: last.decidedAt.toISOString(),
            userId: last.decidedBy,
            name: user?.name ?? '',
            kind: last.decision as 'approved' | 'revoked',
            note: last.note,
            registry: { council: last.council as 'COREN' | 'CRM' | 'CRF', number: last.number, uf: last.uf },
          }
        : null,
      canDecide: publishes && (await registryOf(tx, auth.session.tenantId, auth.user.id)) !== null,
    };
  }
}
