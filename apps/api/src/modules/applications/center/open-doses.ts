import type {
  SalePaymentStatus,
  VaccinationBlockCode,
  VaccinationDayBasis,
  VaccinationDose,
  VaccinationForecastBasis,
  VaccinationOrigin,
  VaccinationPaymentFilter,
  VaccinationPerson,
  VaccinationUndatedReason,
} from '@sl/contracts';
import { patientCode } from '@sl/contracts';
import { type Sql, sql } from '../../../core/db/sql.js';
import { isoDateOf } from '../../patients/patient-rules.js';
import { mainPatientId } from './person-search.js';

/*
 * A dose contratada em aberto, uma linha por direito (ADR-0068). A fila, os indicadores, os retornos, a ficha da pessoa e o
 * painel de atendimento leem daqui: a mesma regra em todos os números.
 *
 * Unidade da fila: a do horário marcado ou, sem ele, a que vendeu.
 * Data da dose, pela ordem: horário marcado, retorno validado, falta ainda sem novo horário, intervalo do pacote (depois
 * de aplicada a dose anterior) e o dia da compra "para aplicar na hora".
 */

/** As CTEs `doses` e as que ela usa. `where` filtra `e` (o direito) e `ap` (o horário); `at` é onde a dose seria aplicada. */
export function openDoses(input: { tenantId: string; now: Date; where: Sql; at?: Sql }): Sql {
  const at = input.at ?? sql`b.unit_id`;
  return sql`
  base AS (
    SELECT e.tenant_id, e.id, e.sale_item_id, e.vaccine_id, e.beneficiary_person_id AS raw_person_id, e.dose_index,
           e.intent, e.package_item_position AS position, e.usable_until, e.sold_unit_id,
           coalesce(ap.unit_id, e.sold_unit_id) AS unit_id, s.number AS sale_number, s.payment_status,
           coalesce(s.confirmed_at, e.created_at) AS sold_at, s.legal_entity_id AS sale_entity_id, s.customer_kind, i.item_kind,
           i.package_id, i.package_version_id, ap.id AS appointment_id, ap.item_id, ap.starts_at,
           ap.status AS appointment_status, ap.arrived_at
      FROM dose_entitlements e
      JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
      JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
      LEFT JOIN LATERAL (
        SELECT a.id, a.unit_id, a.starts_at, a.status, a.arrived_at, it.id AS item_id
          FROM appointment_items it
          JOIN appointments a ON a.tenant_id = it.tenant_id AND a.id = it.appointment_id
         WHERE it.tenant_id = e.tenant_id AND it.entitlement_id = e.id AND it.status = 'open'
           AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service')
         LIMIT 1) ap ON true
     WHERE e.status IN ('pending', 'scheduled', 'reserved')
       AND NOT EXISTS (SELECT 1 FROM vaccine_applications x
                        WHERE x.tenant_id = e.tenant_id AND x.entitlement_id = e.id AND x.reversed_at IS NULL)
       AND ${input.where}
  ),
  facts AS (
    SELECT b.*, u.name AS unit_name, u.timezone, (${input.now}::timestamptz AT TIME ZONE u.timezone)::date AS today,
           (${input.now}::timestamptz AT TIME ZONE tu.timezone)::date AS today_at,
           p.id AS person_id, coalesce(p.social_name, p.full_name) AS person_name, p.birth_date,
           coalesce(p.search_name, '') AS person_sort, rl.lot_number AS reserved_lot, f.id AS forecast_id,
           f.status AS forecast_status, f.due_on AS forecast_due_on, f.basis AS forecast_basis, prev.status AS prev_status,
           prev.applied_at AS prev_applied_at, pi.interval_days,
           (b.sold_unit_id = tu.id) AS at_seller, (tu.legal_entity_id = b.sale_entity_id
             OR (SELECT intercompany_enabled(${input.tenantId}::uuid))) AS same_company,
           (b.item_kind <> 'package' OR tu.id = ANY (pv.unit_ids)) IS TRUE AS package_here,
           CASE WHEN last.status = 'no_show' THEN (last.starts_at AT TIME ZONE u.timezone)::date END AS no_show_on
      FROM base b
      JOIN units u ON u.tenant_id = b.tenant_id AND u.id = b.unit_id
      JOIN units tu ON tu.tenant_id = b.tenant_id AND tu.id = ${at}
      LEFT JOIN patients p0 ON p0.tenant_id = b.tenant_id AND p0.id = b.raw_person_id
      LEFT JOIN patients p ON p.tenant_id = b.tenant_id AND p.id = ${mainPatientId(sql`p0.id`, sql`p0.duplicate_of_id`)}
      LEFT JOIN vaccine_package_versions pv ON pv.tenant_id = b.tenant_id AND pv.id = b.package_version_id
      LEFT JOIN vaccine_package_items pi
        ON pi.tenant_id = b.tenant_id AND pi.version_id = b.package_version_id AND pi.position = b.position
      -- A previsão da dose contratada ou a que já existia para a pessoa e a vacina: esta vale para a primeira dose em aberto.
      LEFT JOIN LATERAL (
        SELECT x.id, x.status, x.due_on, x.basis FROM dose_forecasts x
         WHERE x.tenant_id = b.tenant_id AND x.ended_at IS NULL AND x.patient_person_id = b.raw_person_id
           AND x.vaccine_id = b.vaccine_id AND (x.entitlement_id = b.id OR (x.entitlement_id IS NULL AND b.id = (
             SELECT o.id FROM dose_entitlements o
              WHERE o.tenant_id = b.tenant_id AND o.beneficiary_person_id = b.raw_person_id
                AND o.vaccine_id = b.vaccine_id AND o.status IN ('pending', 'scheduled', 'reserved')
              ORDER BY o.created_at, o.dose_index, o.id LIMIT 1)))
         ORDER BY x.entitlement_id NULLS LAST
         LIMIT 1) f ON true
      LEFT JOIN LATERAL (
        SELECT l.lot_number FROM appointment_reservations r
          JOIN stock_lots l ON l.tenant_id = r.tenant_id AND l.id = r.lot_id
         WHERE r.tenant_id = b.tenant_id AND r.item_id = b.item_id AND r.ended_at IS NULL
         LIMIT 1) rl ON true
      LEFT JOIN LATERAL (
        SELECT a.status, a.starts_at FROM appointment_items it
          JOIN appointments a ON a.tenant_id = it.tenant_id AND a.id = it.appointment_id
         WHERE b.appointment_id IS NULL AND it.tenant_id = b.tenant_id AND it.entitlement_id = b.id
         ORDER BY a.starts_at DESC, a.id DESC
         LIMIT 1) last ON true
      LEFT JOIN LATERAL (
        SELECT d.status, x.applied_at FROM dose_entitlements d
          LEFT JOIN vaccine_applications x
            ON x.tenant_id = d.tenant_id AND x.entitlement_id = d.id AND x.reversed_at IS NULL
         WHERE d.tenant_id = b.tenant_id AND d.sale_item_id = b.sale_item_id
           AND d.package_item_position IS NOT DISTINCT FROM b.position AND d.dose_index = b.dose_index - 1
           AND d.beneficiary_person_id = b.raw_person_id
         LIMIT 1) prev ON true
  ),
  dated AS (
    SELECT f.*,
           CASE WHEN f.appointment_id IS NOT NULL THEN 'appointment'
                WHEN f.forecast_status = 'confirmed' THEN 'forecast'
                WHEN f.no_show_on IS NOT NULL THEN 'no_show'
                WHEN f.prev_applied_at IS NOT NULL AND f.interval_days IS NOT NULL THEN 'interval'
                WHEN f.intent = 'immediate' THEN 'sale' END AS day_basis
      FROM facts f
  ),
  days AS (
    SELECT d.*,
           CASE d.day_basis
             WHEN 'appointment' THEN (d.starts_at AT TIME ZONE d.timezone)::date
             WHEN 'forecast' THEN d.forecast_due_on
             WHEN 'no_show' THEN d.no_show_on
             WHEN 'interval' THEN (d.prev_applied_at AT TIME ZONE d.timezone)::date + d.interval_days
             WHEN 'sale' THEN (d.sold_at AT TIME ZONE d.timezone)::date END AS day
      FROM dated d
  ),
  doses AS (
    SELECT d.*,
           CASE WHEN d.appointment_id IS NULL THEN 'unscheduled'
                WHEN d.reserved_lot IS NULL THEN 'scheduled' ELSE 'reserved' END AS situation,
           coalesce(d.appointment_status IN ('arrived', 'in_service'), false)
             OR (d.day_basis = 'sale' AND d.day = d.today) IS TRUE AS waiting,
           (d.appointment_id IS NULL AND d.day_basis IN ('forecast', 'no_show', 'interval') AND d.day < d.today) IS TRUE
             AS overdue,
           CASE WHEN d.day IS NOT NULL THEN NULL
                WHEN d.forecast_status = 'review' THEN 'review'
                WHEN d.prev_status IN ('pending', 'scheduled', 'reserved') THEN 'after_previous'
                WHEN d.prev_applied_at IS NOT NULL THEN 'review'
                ELSE 'ready' END AS undated_reason,
           array_remove(ARRAY[
             CASE WHEN d.raw_person_id IS NULL THEN 'no_person' END,
             CASE WHEN NOT d.at_seller AND NOT d.same_company THEN 'other_company' END,
             CASE WHEN NOT d.at_seller AND NOT d.package_here THEN 'package_unit' END,
             CASE WHEN d.usable_until < d.today_at THEN 'past_deadline' END,
             CASE WHEN d.item_kind = 'package' AND d.payment_status NOT IN ('paid', 'partially_refunded')
                  THEN 'package_unpaid' END], NULL) AS blocks
      FROM days d
  )`;
}

/** Quem chegou primeiro, depois a data e a hora, sem data no fim, e o nome. Textual, para o cursor guardar a posição. */
export const doseSortKey: Sql = sql`(
  CASE WHEN d.waiting
       THEN '0|' || to_char(coalesce(d.arrived_at, d.sold_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
       ELSE '1|' || coalesce(to_char(d.day, 'YYYY-MM-DD'), '9999-99-99') || '|' ||
            coalesce(to_char(d.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), '~') END
  || '|' || d.person_sort) COLLATE "C"`;

export interface DoseRow {
  id: string;
  person_id: string | null;
  person_name: string | null;
  birth_date: Date | null;
  vaccine_id: string;
  vaccine_name: string;
  dose_index: number;
  dose_count: number;
  item_kind: string;
  customer_kind: string;
  package_name: string | null;
  package_total: number | null;
  package_applied: number | null;
  package_open: number | null;
  package_cancelled: number | null;
  unit_id: string;
  unit_name: string;
  sold_unit_id: string;
  sold_unit_name: string;
  sale_number: number | null;
  situation: 'unscheduled' | 'scheduled' | 'reserved';
  appointment_id: string | null;
  starts_at: Date | null;
  appointment_status: string | null;
  reserved_lot: string | null;
  day: Date | null;
  day_basis: string | null;
  undated_reason: string | null;
  waiting: boolean;
  overdue: boolean;
  forecast_id: string | null;
  forecast_status: 'review' | 'confirmed' | null;
  forecast_due_on: Date | null;
  forecast_basis: string | null;
  usable_until: Date | null;
  blocks: string[];
  payment_status: string;
  sort_key: string;
}

/** As colunas de uma página de doses, com os nomes e o saldo do pacote (só para as linhas que vão para a tela). */
export const doseColumns: Sql = sql`
  d.id, d.person_id, d.person_name, d.birth_date, d.vaccine_id, v.name AS vaccine_name, d.dose_index,
  siblings.dose_count, d.item_kind, d.customer_kind, vp.name AS package_name, balance.total AS package_total,
  balance.applied AS package_applied, balance.open AS package_open, balance.cancelled AS package_cancelled, d.unit_id,
  d.unit_name, d.sold_unit_id, su.name AS sold_unit_name, d.sale_number, d.situation, d.appointment_id, d.starts_at,
  d.appointment_status, d.reserved_lot, d.day, d.day_basis, d.undated_reason, d.waiting, d.overdue, d.forecast_id,
  d.forecast_status, d.forecast_due_on, d.forecast_basis, d.usable_until, d.blocks, d.payment_status`;

export const doseJoins: Sql = sql`
  JOIN vaccines v ON v.tenant_id = d.tenant_id AND v.id = d.vaccine_id
  JOIN units su ON su.tenant_id = d.tenant_id AND su.id = d.sold_unit_id
  LEFT JOIN vaccine_packages vp ON vp.tenant_id = d.tenant_id AND vp.id = d.package_id
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS dose_count FROM dose_entitlements o
     WHERE o.tenant_id = d.tenant_id AND o.sale_item_id = d.sale_item_id
       AND o.package_item_position IS NOT DISTINCT FROM d.position) siblings
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS total, count(*) FILTER (WHERE o.status = 'applied')::int AS applied,
           count(*) FILTER (WHERE o.status IN ('pending', 'scheduled', 'reserved'))::int AS open,
           count(*) FILTER (WHERE o.status NOT IN ('applied', 'pending', 'scheduled', 'reserved'))::int AS cancelled
      FROM dose_entitlements o
     WHERE d.item_kind = 'package' AND o.tenant_id = d.tenant_id AND o.sale_item_id = d.sale_item_id) balance ON true`;

/** "Paga" inclui a venda quitada que teve devolução de outra dose. */
export const PAYMENT_STATUS: Record<VaccinationPaymentFilter, (column: Sql) => Sql> = {
  paid: (c) => sql`${c} IN ('paid', 'partially_refunded')`,
  partial: (c) => sql`${c} = 'partial'`,
  unpaid: (c) => sql`${c} = 'unpaid'`,
};

/** (ADR-0074) Pacote, venda para empresa ou compra da pessoa: a mesma regra do relatório de doses aplicadas. */
export const originKindOf = (r: { item_kind: string; customer_kind: string }): VaccinationOrigin =>
  r.item_kind === 'package' ? 'package' : r.customer_kind === 'company' ? 'company' : 'private';
export const originSql = (itemKind: Sql, customerKind: Sql, origin: VaccinationOrigin): Sql =>
  origin === 'package'
    ? sql`${itemKind} = 'package'`
    : sql`${itemKind} <> 'package' AND ${customerKind} ${origin === 'company' ? sql`=` : sql`<>`} 'company'`;

export const personOf = (r: {
  person_id: string;
  person_name: string;
  birth_date: Date | null;
}): VaccinationPerson => ({
  personId: r.person_id,
  name: r.person_name,
  birthDate: isoDateOf(r.birth_date),
  code: patientCode(r.person_id),
});

/** `showsPayment`: quem consulta lê as vendas da unidade que vendeu. */
export function toDose(r: DoseRow, showsPayment: (unitId: string) => boolean): VaccinationDose {
  return {
    entitlementId: r.id,
    patient: r.person_id
      ? personOf({ person_id: r.person_id, person_name: r.person_name ?? '', birth_date: r.birth_date })
      : null,
    vaccine: { id: r.vaccine_id, name: r.vaccine_name },
    number: r.dose_index,
    count: Math.max(r.dose_count, r.dose_index),
    origin: { kind: r.item_kind === 'package' ? 'package' : 'single', packageName: r.package_name },
    originKind: originKindOf(r),
    packageBalance:
      r.item_kind === 'package'
        ? {
            total: r.package_total ?? 0,
            applied: r.package_applied ?? 0,
            open: r.package_open ?? 0,
            cancelled: r.package_cancelled ?? 0,
          }
        : null,
    unit: { id: r.unit_id, name: r.unit_name },
    soldUnit: { id: r.sold_unit_id, name: r.sold_unit_name },
    saleNumber: r.sale_number ?? 0,
    situation: r.situation,
    appointment: appointmentOf(r),
    reservedLot: r.reserved_lot,
    day: isoDateOf(r.day),
    dayBasis: r.day_basis as VaccinationDayBasis | null,
    undatedReason: r.undated_reason as VaccinationUndatedReason | null,
    waiting: r.waiting,
    overdue: r.overdue,
    forecast: forecastOf(r),
    usableUntil: isoDateOf(r.usable_until),
    block: (r.blocks[0] as VaccinationBlockCode | undefined) ?? null,
    payment: showsPayment(r.sold_unit_id) ? (r.payment_status as SalePaymentStatus) : null,
  };
}

export const appointmentOf = (r: {
  appointment_id: string | null;
  starts_at: Date | null;
  appointment_status: string | null;
}): VaccinationDose['appointment'] =>
  r.appointment_id && r.starts_at
    ? {
        id: r.appointment_id,
        startsAt: r.starts_at.toISOString(),
        status: r.appointment_status as 'scheduled' | 'confirmed' | 'arrived' | 'in_service',
      }
    : null;

export const forecastOf = (r: {
  forecast_id: string | null;
  forecast_status: string | null;
  forecast_due_on: Date | null;
  forecast_basis: string | null;
}): VaccinationDose['forecast'] =>
  r.forecast_id
    ? {
        id: r.forecast_id,
        status: r.forecast_status as 'review' | 'confirmed',
        dueOn: isoDateOf(r.forecast_due_on),
        basis: r.forecast_basis as VaccinationForecastBasis,
      }
    : null;
