import type { VaccinationReturnView } from '@sl/contracts';
import { type Sql, sql } from '../../../core/db/sql.js';
import { openDoses } from './open-doses.js';
import { mainPatientId } from './person-search.js';

/**
 * Os retornos (ADR-0068): as doses contratadas que têm data ou esperam uma, e as previsões de doses que a pessoa ainda não
 * contratou. Quem compra a dose prevista passa a aparecer uma vez só, pela dose contratada. As quatro situações podem se
 * sobrepor (uma data atrasada pode estar também para revisão), então os números não se somam.
 */
export function returnsRows(input: { tenantId: string; now: Date; unitIds: readonly string[] }): Sql {
  const units = [...input.unitIds];
  return sql`
  ${openDoses({
    tenantId: input.tenantId,
    now: input.now,
    where: sql`e.beneficiary_person_id IS NOT NULL AND coalesce(ap.unit_id, e.sold_unit_id) = ANY (${units}::uuid[])`,
  })},
  every_return AS (
    SELECT 'dose:' || d.id AS key, d.tenant_id, d.id, d.id AS entitlement_id, d.sale_item_id, d.position, d.sale_number,
           d.person_id, d.person_name, d.birth_date, d.person_sort, d.vaccine_id, d.unit_id, d.unit_name, d.dose_index,
           NULL::text AS dose, d.day, d.day_basis, d.overdue, d.appointment_id, d.starts_at, d.appointment_status,
           d.forecast_id, d.forecast_status, d.forecast_due_on, d.forecast_basis,
           (d.appointment_id IS NOT NULL) AS scheduled,
           (d.appointment_id IS NULL AND (d.undated_reason = 'review' OR d.forecast_status = 'review')) IS TRUE AS review,
           (d.appointment_id IS NULL AND d.day_basis <> 'sale' AND d.day >= d.today) IS TRUE AS next
      FROM doses d
    UNION ALL
    SELECT 'forecast:' || f.id, f.tenant_id, f.id, NULL, NULL, NULL, NULL, p.id, coalesce(p.social_name, p.full_name),
           p.birth_date, coalesce(p.search_name, ''), f.vaccine_id, f.unit_id, u.name, NULL, f.dose,
           CASE WHEN f.status = 'confirmed' THEN f.due_on END, CASE WHEN f.status = 'confirmed' THEN 'forecast' END,
           (f.status = 'confirmed' AND f.due_on < x.today), NULL, NULL, NULL, f.id, f.status, f.due_on, f.basis, false,
           (f.status = 'review'), (f.status = 'confirmed' AND f.due_on >= x.today)
      FROM dose_forecasts f
      JOIN units u ON u.tenant_id = f.tenant_id AND u.id = f.unit_id
      CROSS JOIN LATERAL (SELECT (${input.now}::timestamptz AT TIME ZONE u.timezone)::date AS today) x
      JOIN patients p0 ON p0.tenant_id = f.tenant_id AND p0.id = f.patient_person_id
      JOIN patients p ON p.tenant_id = f.tenant_id AND p.id = ${mainPatientId(sql`p0.id`, sql`p0.duplicate_of_id`)}
     WHERE f.ended_at IS NULL AND f.entitlement_id IS NULL AND f.unit_id = ANY (${units}::uuid[])
       AND NOT EXISTS (SELECT 1 FROM dose_entitlements o
                        WHERE o.tenant_id = f.tenant_id AND o.beneficiary_person_id = f.patient_person_id
                          AND o.vaccine_id = f.vaccine_id AND o.status IN ('pending', 'scheduled', 'reserved'))
  ),
  returns AS (SELECT * FROM every_return r WHERE r.overdue OR r.next OR r.review OR r.scheduled)`;
}

export const RETURN_VIEWS: Record<VaccinationReturnView, Sql> = {
  overdue: sql`r.overdue`,
  next: sql`r.next`,
  review: sql`r.review`,
  scheduled: sql`r.scheduled`,
  all: sql`true`,
};
