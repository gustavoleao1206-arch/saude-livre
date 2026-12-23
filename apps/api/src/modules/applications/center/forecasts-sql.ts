import type {
  ApplicationDose,
  ProfessionalCouncilSchema,
  VaccinationForecast,
  VaccinationForecastBasis,
  VaccinationForecastStatus,
} from '@sl/contracts';
import type { z } from 'zod';
import type { PiiCipher } from '../../../core/crypto/pii.js';
import { type Sql, sql } from '../../../core/db/sql.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { isoDateOf } from '../../patients/patient-rules.js';

interface ForecastRow {
  id: string;
  unit_id: string;
  unit_name: string;
  patient_person_id: string;
  vaccine_id: string;
  vaccine_name: string;
  entitlement_id: string | null;
  dose: string | null;
  due_on: Date | null;
  basis: string;
  rule_version: string | null;
  status: string;
  note: Uint8Array | null;
  created_at: Date;
  created_by: string;
  creator_name: string;
  confirmed_at: Date | null;
  confirmed_by: string | null;
  confirmer_name: string | null;
  confirmer_council: string | null;
  confirmer_number: string | null;
  confirmer_uf: string | null;
  ended_at: Date | null;
  ended_by: string | null;
  ender_name: string | null;
  end_note: Uint8Array | null;
}

/** As previsões, da mais recente à mais antiga. Os textos só abrem nas unidades em que a pessoa aplica ou corrige. */
export async function readForecasts(
  tx: TenantTransactionClient,
  pii: PiiCipher,
  tenantId: string,
  where: Sql,
  canRead: (unitId: string) => boolean,
): Promise<VaccinationForecast[]> {
  const rows = await tx.$queryRaw<ForecastRow[]>`
    SELECT f.*, u.name AS unit_name, v.name AS vaccine_name, c.name AS creator_name, k.name AS confirmer_name,
           z.name AS ender_name
      FROM dose_forecasts f
      JOIN units u ON u.tenant_id = f.tenant_id AND u.id = f.unit_id
      JOIN vaccines v ON v.tenant_id = f.tenant_id AND v.id = f.vaccine_id
      JOIN users c ON c.tenant_id = f.tenant_id AND c.id = f.created_by
      LEFT JOIN users k ON k.tenant_id = f.tenant_id AND k.id = f.confirmed_by
      LEFT JOIN users z ON z.tenant_id = f.tenant_id AND z.id = f.ended_by
     WHERE ${where}
     ORDER BY (f.ended_at IS NULL) DESC, f.created_at DESC, f.id DESC
     LIMIT 100`;
  return rows.map((r) => {
    const open = (sealed: Uint8Array | null) =>
      sealed && canRead(r.unit_id)
        ? pii.openNote({ tenantId, patientId: r.patient_person_id }, 'dose_forecast_note', sealed)
        : null;
    return {
      id: r.id,
      unit: { id: r.unit_id, name: r.unit_name },
      vaccine: { id: r.vaccine_id, name: r.vaccine_name },
      entitlementId: r.entitlement_id,
      dose: r.dose as ApplicationDose | null,
      dueOn: isoDateOf(r.due_on),
      basis: r.basis as VaccinationForecastBasis,
      ruleVersion: r.rule_version,
      status: r.status as VaccinationForecastStatus,
      note: open(r.note),
      created: { at: r.created_at.toISOString(), userId: r.created_by, name: r.creator_name },
      confirmed:
        r.confirmed_at && r.confirmer_council && r.confirmer_number && r.confirmer_uf
          ? {
              at: r.confirmed_at.toISOString(),
              userId: r.confirmed_by,
              name: r.confirmer_name ?? '',
              council: r.confirmer_council as z.infer<typeof ProfessionalCouncilSchema>,
              number: r.confirmer_number,
              uf: r.confirmer_uf,
            }
          : null,
      ended: r.ended_at
        ? { at: r.ended_at.toISOString(), userId: r.ended_by, name: r.ender_name ?? '', note: open(r.end_note) }
        : null,
    };
  });
}

/**
 * A previsão que vale para uma dose: a da dose contratada ou, na primeira dose em aberto da vacina, a que já existia para a
 * pessoa. É a mesma regra da fila (`openDoses`).
 */
export async function liveForecastId(
  tx: TenantTransactionClient,
  input: { aliases: readonly string[]; vaccineId: string; entitlementId: string | null },
): Promise<string | null> {
  const people = [...input.aliases];
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT f.id FROM dose_forecasts f
     WHERE f.ended_at IS NULL AND f.vaccine_id = ${input.vaccineId}::uuid
       AND f.patient_person_id = ANY (${people}::uuid[])
       AND (f.entitlement_id IS NOT DISTINCT FROM ${input.entitlementId}::uuid
         OR (f.entitlement_id IS NULL AND ${input.entitlementId}::uuid = (
           SELECT o.id FROM dose_entitlements o
            WHERE o.tenant_id = f.tenant_id AND o.beneficiary_person_id = f.patient_person_id
              AND o.vaccine_id = f.vaccine_id AND o.status IN ('pending', 'scheduled', 'reserved')
            ORDER BY o.created_at, o.dose_index, o.id LIMIT 1)))
     ORDER BY f.entitlement_id NULLS LAST, f.created_at DESC LIMIT 1`;
  return row?.id ?? null;
}

/**
 * O estorno desfaz o cumprimento: a previsão que a aplicação encerrou volta como outra, para revisão, com a mesma data. Ela
 * pode ter sido encerrada pelo registro original de uma correção. Se a dose já tem outra previsão, fica a que existe.
 *
 * `released`: quais previsões desta aplicação voltam. No estorno, as que ela ainda cumpre; na correção da dose do esquema, só
 * a que dizia a dose errada (a da dose contratada e a que não disse qual continuam cumpridas).
 */
export async function reopenForecasts(
  tx: TenantTransactionClient,
  input: { applicationId: string; userId: string; released?: 'fulfilled' | 'wrong_dose' },
): Promise<number> {
  const open = sql`(f.entitlement_id IS NOT NULL OR f.dose IS NULL)`;
  const same = sql`f.dose = (SELECT a.dose FROM vaccine_applications a WHERE a.id = ${input.applicationId}::uuid)`;
  return tx.$executeRaw`
    WITH RECURSIVE records AS (
      SELECT a.id, a.rectifies_id FROM vaccine_applications a WHERE a.id = ${input.applicationId}::uuid
      UNION ALL
      SELECT o.id, o.rectifies_id FROM vaccine_applications o JOIN records r ON o.id = r.rectifies_id)
    INSERT INTO dose_forecasts (tenant_id, unit_id, patient_person_id, vaccine_id, entitlement_id, dose, due_on, basis,
                                rule_version, status, note, created_by)
    SELECT f.tenant_id, f.unit_id, f.patient_person_id, f.vaccine_id, f.entitlement_id, f.dose, f.due_on, f.basis,
           f.rule_version, 'review', f.note, ${input.userId}::uuid
      FROM dose_forecasts f JOIN records r ON r.id = f.application_id
     WHERE f.status = 'done' AND ${input.released === 'wrong_dose' ? sql`NOT ${open} AND ${same}` : sql`(${open} OR ${same})`}
       AND NOT EXISTS (
         SELECT 1 FROM dose_forecasts x
          WHERE x.ended_at IS NULL AND x.patient_person_id = f.patient_person_id AND x.vaccine_id = f.vaccine_id
            AND x.entitlement_id IS NOT DISTINCT FROM f.entitlement_id)
    ON CONFLICT DO NOTHING`;
}

/**
 * A correção mudou a dose do esquema: a previsão da dose certa fica cumprida, e a que o registro errado tinha cumprido volta
 * para revisão. A certa sai primeiro, porque a pessoa só tem uma previsão valendo por vacina sem dose contratada.
 */
export async function settleForecasts(
  tx: TenantTransactionClient,
  input: { fromId: string; toId: string; userId: string; now: Date },
): Promise<{ closedForecasts: number; reopenedForecasts: number }> {
  const closedForecasts = await tx.$executeRaw`
    UPDATE dose_forecasts f
       SET status = 'done', application_id = a.id, ended_at = ${input.now}, ended_by = ${input.userId}::uuid
      FROM vaccine_applications a
     WHERE a.id = ${input.toId}::uuid AND f.tenant_id = a.tenant_id AND f.ended_at IS NULL AND f.entitlement_id IS NULL
       AND f.patient_person_id = a.patient_person_id AND f.vaccine_id = a.vaccine_id AND f.dose = a.dose`;
  const reopenedForecasts = await reopenForecasts(tx, {
    applicationId: input.fromId,
    userId: input.userId,
    released: 'wrong_dose',
  });
  return { closedForecasts, reopenedForecasts };
}

export const forecastById = (id: string): Sql => sql`f.id = ${id}::uuid`;
