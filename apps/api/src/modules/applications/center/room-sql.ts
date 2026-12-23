import type { VaccinationRoomStage } from '@sl/contracts';
import { type Sql, sql } from '../../../core/db/sql.js';
import { lastTransfer } from './attendance-lock.js';
import { mainPatientId } from './person-search.js';

/*
 * O atendimento, uma linha por horário da agenda (ADR-0074). A fila, os indicadores da sala, a espera média da Visão geral e a
 * lista que a justifica leem daqui: a mesma regra em todos os números.
 */

/** Os esquecidos de um dia anterior continuam na fila até alguém fechar; a rotina do fim do dia já os encerra. */
const OPEN_DAYS = 60;
const HOUR_MS = 3_600_000;

/** A CTE `room`, com as linhas de `a` (o horário) e `u` (a unidade) que passam em `where`. */
export function attendances(where: Sql): Sql {
  return sql`
  room AS (
    SELECT a.tenant_id, a.id, a.unit_id, u.name AS unit_name, u.timezone, a.version, a.status, a.kind, a.slotted, a.starts_at,
           a.arrived_at, a.arrived_by, a.service_started_at AS started_at, a.service_started_by AS started_by,
           coalesce(a.completed_at, a.left_at, a.no_show_at, a.cancelled_at) AS finished_at, a.completed_at,
           coalesce(l.to_user_id, a.service_started_by) AS professional_id, p.id AS person_id,
           coalesce(p.social_name, p.full_name) AS person_name, p.birth_date,
           CASE WHEN a.status = 'arrived' THEN 'waiting' WHEN a.status = 'in_service' THEN 'in_service'
                WHEN a.status IN ('scheduled', 'confirmed') THEN 'expected' ELSE 'done' END AS stage
      FROM appointments a
      JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
      JOIN patients p0 ON p0.tenant_id = a.tenant_id AND p0.id = a.patient_id
      JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = ${mainPatientId(sql`p0.id`, sql`p0.duplicate_of_id`)}
      LEFT JOIN LATERAL ${lastTransfer(sql`a`)} l ON true
     WHERE ${where}
  )`;
}

/** Quem está na sala agora ou é esperado hoje, no dia de cada unidade. */
export const inRoomNow = (now: Date, unitIds: readonly string[]): Sql => sql`
  a.unit_id = ANY (${[...unitIds]}::uuid[])
  AND a.starts_at >= ${new Date(now.getTime() - OPEN_DAYS * 24 * HOUR_MS)}
  AND (a.status IN ('arrived', 'in_service')
       OR (a.status IN ('scheduled', 'confirmed') AND a.starts_at < ${new Date(now.getTime() + 36 * HOUR_MS)}
           AND (a.starts_at AT TIME ZONE u.timezone)::date = (${now}::timestamptz AT TIME ZONE u.timezone)::date))`;

/** Os atendimentos iniciados no período, no dia de cada unidade. */
export const startedBetween = (unitIds: readonly string[], from: string, to: string): Sql => sql`
  a.unit_id = ANY (${[...unitIds]}::uuid[]) AND a.service_started_at IS NOT NULL
  AND a.starts_at >= ${new Date(Date.parse(`${from}T00:00:00Z`) - 72 * HOUR_MS)}
  AND a.starts_at < ${new Date(Date.parse(`${to}T00:00:00Z`) + 96 * HOUR_MS)}
  AND (a.service_started_at AT TIME ZONE u.timezone)::date BETWEEN ${from}::date AND ${to}::date`;

const stamp = (at: Sql): Sql => sql`to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')`;

/**
 * A ordem de cada etapa, em texto, para o cursor guardar a posição. A fila segue a da agenda (`queueKeyOf`): quem tem horário
 * entra pelo maior entre o horário e a chegada; quem veio sem horário, pela chegada. No empate, quem chegou primeiro.
 */
export const ROOM_ORDER: Record<Exclude<VaccinationRoomStage, 'purchase'>, Sql> = {
  waiting: sql`(${stamp(sql`CASE WHEN r.slotted THEN greatest(r.starts_at, r.arrived_at) ELSE r.arrived_at END`)}
    || '|' || ${stamp(sql`r.arrived_at`)}) COLLATE "C"`,
  in_service: sql`(${stamp(sql`r.started_at`)}) COLLATE "C"`,
  expected: sql`(${stamp(sql`r.starts_at`)}) COLLATE "C"`,
  started: sql`(${stamp(sql`r.started_at`)}) COLLATE "C"`,
};
export const purchaseOrder = (soldAt: Sql, unitId: Sql): Sql =>
  sql`(${stamp(soldAt)} || '|' || ${unitId}::text) COLLATE "C"`;

/** Uma dose do atendimento `r` que passa em todas as condições (`it`, `e`, `s`, `i` e `lt`, o lote reservado ou consumido). */
export const someDose = (conditions: Sql): Sql => sql`EXISTS (
  SELECT 1 FROM appointment_items it
    LEFT JOIN dose_entitlements e ON e.tenant_id = it.tenant_id AND e.id = it.entitlement_id
    LEFT JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
    LEFT JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
    LEFT JOIN LATERAL (
      SELECT l.lot_number FROM appointment_reservations v
        JOIN stock_lots l ON l.tenant_id = v.tenant_id AND l.id = v.lot_id
       WHERE v.tenant_id = it.tenant_id AND v.item_id = it.id AND (v.ended_at IS NULL OR v.end_reason = 'consumed')
       ORDER BY v.created_at DESC LIMIT 1) lt ON true
   WHERE it.tenant_id = r.tenant_id AND it.appointment_id = r.id AND (it.status <> 'released' OR r.stage = 'done')
     AND ${conditions})`;

export interface RoomRow {
  id: string;
  unit_id: string;
  unit_name: string;
  timezone: string;
  version: number;
  status: string;
  kind: 'scheduled' | 'fit_in' | 'walk_in';
  slotted: boolean;
  starts_at: Date;
  arrived_at: Date | null;
  arrived_by: string | null;
  started_at: Date | null;
  started_by: string | null;
  finished_at: Date | null;
  professional_id: string | null;
  professional_name: string | null;
  person_id: string;
  person_name: string;
  birth_date: Date | null;
  stage: 'waiting' | 'in_service' | 'expected' | 'done';
  sort_key: string;
}

/** As colunas de uma linha da sala, com o nome de quem está com o atendimento. Pede `roomJoins`. */
export const roomColumns: Sql = sql`
  r.id, r.unit_id, r.unit_name, r.timezone, r.version, r.status, r.kind, r.slotted, r.starts_at, r.arrived_at, r.arrived_by,
  r.started_at, r.started_by, r.finished_at, r.professional_id, w.name AS professional_name, r.person_id, r.person_name,
  r.birth_date, r.stage`;
export const roomJoins: Sql = sql`LEFT JOIN users w ON w.tenant_id = r.tenant_id AND w.id = r.professional_id`;

export interface RoomDoseRow {
  appointment_id: string;
  entitlement_id: string | null;
  vaccine_id: string;
  vaccine_name: string;
  dose_index: number | null;
  dose_count: number | null;
  item_kind: string | null;
  customer_kind: string | null;
  package_name: string | null;
  sale_number: number | null;
  sold_unit_id: string | null;
  payment_status: string | null;
  status: 'open' | 'applied' | 'released' | 'reversed';
  application_id: string | null;
}

/**
 * As doses de alguns atendimentos, na ordem em que foram marcadas. A corrigida continua aplicada, com o registro que vale; a
 * estornada aparece como estornada, mesmo que a dose do cliente já tenha voltado à fila.
 */
export const attendanceDoses = (appointmentIds: readonly string[]): Sql => sql`
  SELECT it.appointment_id, it.entitlement_id, it.vaccine_id, v.name AS vaccine_name, e.dose_index, n.dose_count, i.item_kind,
         s.customer_kind, vp.name AS package_name, s.number AS sale_number, e.sold_unit_id, s.payment_status,
         CASE WHEN it.status <> 'applied' THEN it.status
              WHEN c.reversed_at IS NULL THEN 'applied' ELSE 'reversed' END AS status, c.id AS application_id
    FROM appointment_items it
    JOIN vaccines v ON v.tenant_id = it.tenant_id AND v.id = it.vaccine_id
    LEFT JOIN dose_entitlements e ON e.tenant_id = it.tenant_id AND e.id = it.entitlement_id
    LEFT JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
    LEFT JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
    LEFT JOIN vaccine_packages vp ON vp.tenant_id = i.tenant_id AND vp.id = i.package_id
    -- A correção é um registro novo, que aponta o que ela corrigiu: vale o último da série que começou neste atendimento.
    LEFT JOIN LATERAL (
      WITH RECURSIVE chain AS (
        SELECT x.id, x.reversed_at FROM vaccine_applications x WHERE x.tenant_id = it.tenant_id AND x.id = it.application_id
        UNION ALL
        SELECT y.id, y.reversed_at FROM vaccine_applications y JOIN chain k ON y.rectifies_id = k.id
         WHERE y.tenant_id = it.tenant_id)
      SELECT k.id, k.reversed_at FROM chain k
       WHERE NOT EXISTS (SELECT 1 FROM vaccine_applications z WHERE z.tenant_id = it.tenant_id AND z.rectifies_id = k.id)
       LIMIT 1) c ON true
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS dose_count FROM dose_entitlements o
       WHERE e.id IS NOT NULL AND o.tenant_id = e.tenant_id AND o.sale_item_id = e.sale_item_id
         AND o.package_item_position IS NOT DISTINCT FROM e.package_item_position) n ON true
   WHERE it.appointment_id = ANY (${[...appointmentIds]}::uuid[])
   ORDER BY it.appointment_id, it.position`;
