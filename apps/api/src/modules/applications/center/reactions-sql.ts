import type { ReactionNotification, ReactionRow, ReactionSeverity, ReactionStatus } from '@sl/contracts';
import { type Sql, sql } from '../../../core/db/sql.js';
import { isoDateOf } from '../../patients/patient-rules.js';
import { personOf } from './open-doses.js';
import { mainPatientId } from './person-search.js';

export interface ReactionSqlRow {
  id: string;
  application_id: string;
  person_id: string;
  person_name: string;
  birth_date: Date | null;
  vaccine_name: string;
  lot_number: string;
  applied_at: Date;
  unit_id: string;
  unit_name: string;
  onset_at: Date;
  severity: string;
  status: string;
  follow_up_on: Date | null;
  follow_up_late: boolean;
  notification: string;
  created_at: Date;
  seq: number;
  sort_key: string;
}

/**
 * Cada reação com a situação da última anotação. Corrigido o registro da dose, a reação mostra a vacina e o lote do que
 * vale hoje, sem mudar a reação.
 */
export const reactionRows = (now: Date): Sql => sql`
  WITH RECURSIVE current_record AS (
    SELECT x.id AS event_id, x.tenant_id, x.application_id AS id, 1 AS step FROM adverse_events x
    UNION ALL
    SELECT c.event_id, c.tenant_id, n.id, c.step + 1 FROM current_record c
      JOIN vaccine_applications n ON n.tenant_id = c.tenant_id AND n.rectifies_id = c.id
  ),
  latest AS (SELECT DISTINCT ON (c.event_id) c.event_id, c.id FROM current_record c ORDER BY c.event_id, c.step DESC),
  reactions AS (
    SELECT x.id, x.tenant_id, l.id AS application_id, p.id AS person_id, coalesce(p.social_name, p.full_name) AS person_name,
           p.birth_date, v.name AS vaccine_name, t.lot_number, a.applied_at, x.unit_id, u.name AS unit_name,
           n.onset_at, n.severity, n.status, n.follow_up_on,
           (n.status = 'open' AND n.follow_up_on <= (${now}::timestamptz AT TIME ZONE u.timezone)::date) IS TRUE
             AS follow_up_late,
           n.notification, x.created_at, n.seq, u.timezone,
           (to_char(n.onset_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')) COLLATE "C" AS sort_key
      FROM adverse_events x
      JOIN latest l ON l.event_id = x.id
      JOIN vaccine_applications a ON a.tenant_id = x.tenant_id AND a.id = l.id
      JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
      JOIN stock_lots t ON t.tenant_id = a.tenant_id AND t.id = a.lot_id
      JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id
      JOIN patients p0 ON p0.tenant_id = x.tenant_id AND p0.id = x.patient_person_id
      JOIN patients p ON p.tenant_id = x.tenant_id AND p.id = ${mainPatientId(sql`p0.id`, sql`p0.duplicate_of_id`)}
      JOIN LATERAL (SELECT y.* FROM adverse_event_entries y
                     WHERE y.tenant_id = x.tenant_id AND y.event_id = x.id ORDER BY y.seq DESC LIMIT 1) n ON true
  )`;

export const toReaction = (r: ReactionSqlRow): ReactionRow => ({
  id: r.id,
  applicationId: r.application_id,
  patient: personOf(r),
  vaccineName: r.vaccine_name,
  lotNumber: r.lot_number,
  appliedAt: r.applied_at.toISOString(),
  unit: { id: r.unit_id, name: r.unit_name },
  onsetAt: r.onset_at.toISOString(),
  severity: r.severity as ReactionSeverity,
  status: r.status as ReactionStatus,
  followUpOn: isoDateOf(r.follow_up_on),
  followUpLate: r.follow_up_late,
  notification: r.notification as ReactionNotification,
  createdAt: r.created_at.toISOString(),
});
