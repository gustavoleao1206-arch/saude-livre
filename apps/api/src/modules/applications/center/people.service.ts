import { Injectable } from '@nestjs/common';
import {
  APPLICATION_DOSE_LABELS,
  type ApplicationDose,
  type VaccinationPeople,
  type VaccinationPeopleRequestSchema,
  type VaccinationPersonView,
  type VaccinationTimelineEvent,
  type VaccinationTimelineKind,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { PiiCipher } from '../../../core/crypto/pii.js';
import { sql } from '../../../core/db/sql.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { PatientsService } from '../../patients/patients.service.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { personAliases } from '../../sales/sales.service.js';
import { clinicalUnits, idsOf, queueUnits, readsText, scopeOf } from './center-access.js';
import { readForecasts } from './forecasts-sql.js';
import { type DoseRow, doseColumns, doseJoins, doseSortKey, openDoses, personOf, toDose } from './open-doses.js';
import { mainPatientId, parseSearch, searchFilter } from './person-search.js';
import { unwrapLookup, VaccinationQueueService } from './queue.service.js';

export type PeopleInput = z.output<typeof VaccinationPeopleRequestSchema>;

const PEOPLE_MAX = 20;
const TIMELINE_MAX = 300;

/** A carteira da pessoa na Central: achar a pessoa e ver o que o cartão não mostra (ADR-0068). Só leitura, auditada. */
@Injectable()
export class VaccinationPeopleService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly pii: PiiCipher,
    private readonly patients: PatientsService,
    private readonly queue: VaccinationQueueService,
  ) {}

  /** Conta no mesmo limite da busca de pacientes. Quem não lê o cadastro acha só quem tem dose ou aplicação nas unidades dele. */
  async query(auth: RequestAuth, client: ClientInfo, input: PeopleInput): Promise<VaccinationPeople> {
    const scope = scopeOf(clinicalUnits(auth), input.unitId);
    const search = parseSearch(input.search, this.queue.cpfIndexFor(auth, auth.session.tenantId));
    const outcome = await this.db.run(async (tx): Promise<{ ok: VaccinationPeople } | { limited: number }> => {
      const refused = await this.patients.guardLookup(tx, auth, client, search.byCpf);
      if (refused) return refused;
      const everyone = this.readsPatients(auth);
      const rows = await tx.$queryRaw<{ person_id: string; person_name: string; birth_date: Date | null }[]>`
        SELECT p.id AS person_id, coalesce(p.social_name, p.full_name) AS person_name, p.birth_date
          FROM patients p
         WHERE p.duplicate_of_id IS NULL AND ${searchFilter(search, sql`p.id`, null) ?? sql`false`}
           AND (${everyone} OR ${this.seenIn(idsOf(scope))})
         ORDER BY p.search_name, p.id LIMIT ${PEOPLE_MAX + 1}`;
      const items = rows.slice(0, PEOPLE_MAX).map(personOf);
      const more = rows.length > PEOPLE_MAX;
      await this.patients.recordLookup(tx, auth, client, {
        byIdentifier: search.byCpf,
        results: items.length,
        truncated: more,
      });
      return { ok: { items, more } };
    });
    return unwrapLookup(outcome);
  }

  async view(auth: RequestAuth, client: ClientInfo, id: string): Promise<VaccinationPersonView> {
    const clinical = clinicalUnits(auth);
    if (clinical.length === 0) throw new ProblemException('access.forbidden');
    const tenantId = auth.session.tenantId;
    const now = this.clock.now();
    return this.db.run(
      async (tx) => {
        const [person] = await tx.$queryRaw<{ person_id: string; person_name: string; birth_date: Date | null }[]>`
          SELECT p.id AS person_id, coalesce(p.social_name, p.full_name) AS person_name, p.birth_date
            FROM patients o JOIN patients p ON p.tenant_id = o.tenant_id AND p.id = ${mainPatientId(sql`o.id`, sql`o.duplicate_of_id`)}
           WHERE o.id = ${id}::uuid AND (${this.readsPatients(auth)} OR ${this.seenIn(idsOf(clinical))})`;
        if (!person) throw new ProblemException('resource.not_found');
        const aliases = await personAliases(tx, person.person_id);
        const units = idsOf(queueUnits(auth));
        const contracted = await tx.$queryRaw<DoseRow[]>`
          WITH ${openDoses({
            tenantId,
            now,
            where: sql`e.beneficiary_person_id = ANY (${aliases}::uuid[])
              AND coalesce(ap.unit_id, e.sold_unit_id) = ANY (${units}::uuid[])`,
          })}
          SELECT ${doseColumns}, ${doseSortKey} AS sort_key FROM doses d ${doseJoins} ORDER BY sort_key, d.id LIMIT 200`;
        const view: VaccinationPersonView = {
          patient: personOf(person),
          contracted: contracted.map((r) => toDose(r, (unitId) => hasAt(auth.grants, unitId, 'sales.read'))),
          forecasts: await readForecasts(
            tx,
            this.pii,
            tenantId,
            sql`f.patient_person_id = ANY (${aliases}::uuid[]) AND f.unit_id = ANY (${idsOf(clinical)}::uuid[])`,
            (unitId) => readsText(auth, unitId),
          ),
          timeline: await this.timeline(tx, aliases, idsOf(clinical)),
        };
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'vaccination_center.person_viewed',
            entityType: 'patient',
            entityId: person.person_id,
            entityLabel: null,
            changes: {},
          },
          tx,
        );
        return view;
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private readsPatients(auth: RequestAuth): boolean {
    return auth.units.some((u) => hasAt(auth.grants, u.id, 'patients.read'));
  }

  /** `p` é o cadastro principal: a dose ou a aplicação pode estar no repetido. */
  private seenIn(unitIds: readonly string[]) {
    const units = [...unitIds];
    return sql`EXISTS (
      SELECT 1 FROM patients x
       WHERE x.tenant_id = p.tenant_id AND (x.id = p.id OR x.duplicate_of_id = p.id)
         AND (EXISTS (SELECT 1 FROM vaccine_applications a
                       WHERE a.tenant_id = x.tenant_id AND a.patient_person_id = x.id AND a.unit_id = ANY (${units}::uuid[]))
           OR EXISTS (SELECT 1 FROM dose_entitlements e
                       WHERE e.tenant_id = x.tenant_id AND e.beneficiary_person_id = x.id
                         AND e.sold_unit_id = ANY (${units}::uuid[]))
           OR EXISTS (SELECT 1 FROM appointments g
                       WHERE g.tenant_id = x.tenant_id AND g.patient_id = x.id AND g.unit_id = ANY (${units}::uuid[]))))`;
  }

  /**
   * O que aconteceu com a pessoa, do mais recente ao mais antigo. As doses aplicadas e as de outro local valem na rede
   * inteira, como na carteira; horários, previsões e reações, só nas unidades de quem consulta. Sem textos clínicos.
   */
  private async timeline(
    tx: TenantTransactionClient,
    aliases: readonly string[],
    unitIds: readonly string[],
  ): Promise<VaccinationTimelineEvent[]> {
    const people = [...aliases];
    const units = [...unitIds];
    const rows = await tx.$queryRaw<
      {
        kind: VaccinationTimelineKind;
        ref: string;
        at: Date;
        day_only: boolean;
        title: string;
        dose: string | null;
        detail: string | null;
        unit_name: string | null;
        application_id: string | null;
        reaction_id: string | null;
      }[]
    >`
      SELECT * FROM (
        SELECT 'applied' AS kind, a.id AS ref, a.applied_at AS at, false AS day_only, v.name AS title, a.dose,
               'Lote ' || l.lot_number AS detail, u.name AS unit_name, a.id AS application_id, NULL::uuid AS reaction_id
          FROM vaccine_applications a
          JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
          JOIN stock_lots l ON l.tenant_id = a.tenant_id AND l.id = a.lot_id
          JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
         WHERE a.patient_person_id = ANY (${people}::uuid[])
           AND NOT EXISTS (SELECT 1 FROM vaccine_applications n WHERE n.tenant_id = a.tenant_id AND n.rectifies_id = a.id)
        UNION ALL
        SELECT CASE WHEN n.id IS NULL THEN 'reversed' ELSE 'corrected' END, a.id, a.reversed_at, false, v.name, a.dose,
               'Lote ' || l.lot_number || CASE WHEN n.lot_id <> a.lot_id THEN ' → ' || nl.lot_number ELSE '' END, u.name,
               coalesce(n.id, a.id), NULL
          FROM vaccine_applications a
          JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
          JOIN stock_lots l ON l.tenant_id = a.tenant_id AND l.id = a.lot_id
          JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
          LEFT JOIN vaccine_applications n ON n.tenant_id = a.tenant_id AND n.rectifies_id = a.id
          LEFT JOIN stock_lots nl ON nl.tenant_id = n.tenant_id AND nl.id = n.lot_id
         WHERE a.patient_person_id = ANY (${people}::uuid[]) AND a.reversed_at IS NOT NULL
        UNION ALL
        SELECT 'external', x.id, x.applied_on::timestamp AT TIME ZONE 'UTC' + interval '12 hours', true, x.vaccine_name, x.dose,
               x.place_name, NULL, NULL, NULL
          FROM external_doses x WHERE x.patient_person_id = ANY (${people}::uuid[]) AND x.voided_at IS NULL
        UNION ALL
        SELECT 'reaction', x.id, n.onset_at, false, v.name, a.dose, NULL, u.name, x.application_id, x.id
          FROM adverse_events x
          JOIN vaccine_applications a ON a.tenant_id = x.tenant_id AND a.id = x.application_id
          JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
          JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id
          JOIN LATERAL (SELECT y.onset_at FROM adverse_event_entries y
                         WHERE y.tenant_id = x.tenant_id AND y.event_id = x.id ORDER BY y.seq DESC LIMIT 1) n ON true
         WHERE x.patient_person_id = ANY (${people}::uuid[]) AND x.unit_id = ANY (${units}::uuid[])
        UNION ALL
        SELECT e.kind, f.id, e.at, false, v.name, f.dose,
               coalesce('Para ' || to_char(f.due_on, 'DD/MM/YYYY'), 'Sem data, para revisão'), u.name, NULL, NULL
          FROM dose_forecasts f
          JOIN vaccines v ON v.tenant_id = f.tenant_id AND v.id = f.vaccine_id
          JOIN units u ON u.tenant_id = f.tenant_id AND u.id = f.unit_id
          CROSS JOIN LATERAL (VALUES ('forecast', f.created_at),
                                     ('forecast_ended', CASE WHEN f.status = 'cancelled' THEN f.ended_at END)) e (kind, at)
         WHERE f.patient_person_id = ANY (${people}::uuid[]) AND f.unit_id = ANY (${units}::uuid[]) AND e.at IS NOT NULL
        UNION ALL
        SELECT e.kind, g.id, e.at, false, i.vaccines, NULL,
               'Para ' || to_char(g.starts_at AT TIME ZONE u.timezone, 'DD/MM/YYYY "às" HH24:MI'), u.name, NULL, NULL
          FROM appointments g
          JOIN units u ON u.tenant_id = g.tenant_id AND u.id = g.unit_id
          JOIN LATERAL (SELECT string_agg(DISTINCT v.name, ', ' ORDER BY v.name) AS vaccines
                          FROM appointment_items it JOIN vaccines v ON v.tenant_id = it.tenant_id AND v.id = it.vaccine_id
                         WHERE it.tenant_id = g.tenant_id AND it.appointment_id = g.id) i ON i.vaccines IS NOT NULL
          CROSS JOIN LATERAL (VALUES
            (CASE WHEN g.rescheduled_from_id IS NULL THEN 'scheduled' ELSE 'rescheduled' END, g.created_at),
            ('no_show', CASE WHEN g.status = 'no_show' THEN g.no_show_at END),
            ('appointment_cancelled', CASE WHEN g.status = 'cancelled' THEN g.cancelled_at END)) e (kind, at)
         WHERE g.patient_id = ANY (${people}::uuid[]) AND g.unit_id = ANY (${units}::uuid[]) AND e.at IS NOT NULL
      ) t ORDER BY t.at DESC, t.kind, t.ref DESC LIMIT ${TIMELINE_MAX}`;
    return rows.map((r) => ({
      key: `${r.kind}:${r.ref}`,
      kind: r.kind,
      at: r.at.toISOString(),
      dayOnly: r.day_only,
      title: r.dose ? `${r.title} · ${APPLICATION_DOSE_LABELS[r.dose as ApplicationDose]}` : r.title,
      detail: r.detail,
      unitName: r.unit_name,
      applicationId: r.application_id,
      reactionId: r.reaction_id,
    }));
  }
}
