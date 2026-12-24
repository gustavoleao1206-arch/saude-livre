import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { type Sql, sql } from '../../../core/db/sql.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { mainPatientId } from './person-search.js';

/** (ADR-0074) A última vez que alguém assumiu o atendimento `a`. Sem linha, ele continua com quem iniciou. */
export const lastTransfer = (appointment: Sql): Sql => sql`(
  SELECT t.seq, t.to_user_id FROM appointment_service_transfers t
   WHERE t.tenant_id = ${appointment}.tenant_id AND t.appointment_id = ${appointment}.id
   ORDER BY t.seq DESC LIMIT 1)`;

export interface AttendanceLock {
  id: string;
  unitId: string;
  /** O cadastro que vale: o principal, quando o do agendamento foi unido a outro. */
  personId: string;
  status: string;
  version: number;
  startedAt: Date | null;
  /** Quem está com o atendimento agora. */
  professionalId: string | null;
  transfers: number;
}

/** O atendimento travado até o fim da transação: início, transferência, aplicação e conclusão não se cruzam. */
export async function lockAttendance(tx: TenantTransactionClient, id: string): Promise<AttendanceLock | null> {
  // Primeiro a trava, depois a leitura: quem esperou vê a transferência que acabou de ser gravada.
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM appointments WHERE id = ${id}::uuid FOR UPDATE`;
  if (locked.length === 0) return null;
  const [row] = await tx.$queryRaw<AttendanceLock[]>`
    SELECT a.id, a.unit_id AS "unitId", ${mainPatientId(sql`p.id`, sql`p.duplicate_of_id`)} AS "personId", a.status, a.version,
           a.service_started_at AS "startedAt", coalesce(l.to_user_id, a.service_started_by) AS "professionalId",
           coalesce(l.seq, 0)::int AS transfers
      FROM appointments a
      JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_id
      LEFT JOIN LATERAL ${lastTransfer(sql`a`)} l ON true
     WHERE a.id = ${id}::uuid`;
  return row ?? null;
}

/**
 * A dose registrada por um atendimento (ADR-0074): ele está em andamento, nesta unidade, é desta pessoa e está com quem registra.
 * A dose que está em outro atendimento de agora da mesma pessoa é registrada lá, por quem está com ele. `a` vem travado: duas
 * sessões não gravam pelo mesmo atendimento ao mesmo tempo, e quem perdeu o atendimento não grava por ele.
 */
export async function requireOwnAttendance(
  tx: TenantTransactionClient,
  auth: RequestAuth,
  a: AttendanceLock | null,
  input: { entitlementId: string; unitId: string; personId: string },
): Promise<void> {
  const person = await tx.patient.findUniqueOrThrow({
    where: { id: input.personId },
    select: { id: true, duplicateOfId: true },
  });
  if (!a || a.unitId !== input.unitId || a.personId !== (person.duplicateOfId ?? person.id)) {
    throw new ProblemException('attendance.mismatch');
  }
  if (a.status !== 'in_service') throw new ProblemException('attendance.not_in_service');
  if (a.professionalId !== auth.user.id) throw new ProblemException('attendance.taken');
  const elsewhere = await tx.appointmentItem.count({
    where: {
      entitlementId: input.entitlementId,
      status: 'open',
      appointmentId: { not: a.id },
      appointment: { status: { in: ['arrived', 'in_service'] } },
    },
  });
  if (elsewhere > 0) {
    throw new ProblemException('attendance.mismatch', {
      detail: 'Esta dose está em outro atendimento desta pessoa. Abra aquele atendimento para registrar.',
    });
  }
}
