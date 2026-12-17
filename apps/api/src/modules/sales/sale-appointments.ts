import type { SaleItemRequest } from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { sql } from '../../core/tenancy/sql.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { lotUnderRecall } from '../stock/lot-eligibility.js';
import type { SaleDay } from './sale-availability.js';
import { dosesUsableAt } from './sale-packages.js';
import type { SaleRow } from './sale-views.js';

const invalidItem = (index: number, field: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path: `items.${String(index)}.${field}`, message }] });

/**
 * O rascunho não reserva nem altera a agenda. Ao confirmar, trava o atendimento e a dose ainda sem
 * venda. A chave do item continua válida na aprovação posterior e não é trocada por outra vaga.
 */
export async function validateAppointmentSources(
  tx: TenantTransactionClient,
  day: SaleDay,
  items: readonly Pick<SaleItemRequest, 'sourceAppointmentItemId' | 'beneficiaryPersonId' | 'itemId' | 'intent'>[],
  lock: boolean,
): Promise<void> {
  const ids = items.flatMap((item) => (item.sourceAppointmentItemId ? [item.sourceAppointmentItemId] : []));
  if (!ids.length) return;
  const rows = await tx.$queryRaw<
    { id: string; patientId: string; vaccineId: string; arrived: boolean; ready: boolean }[]
  >`
    SELECT i.id, a.patient_id AS "patientId", i.vaccine_id AS "vaccineId",
           (a.status IN ('arrived','in_service') AND a.starts_at < ${day.next}) AS arrived,
           NOT EXISTS (
             SELECT 1 FROM appointment_reservations r
               JOIN stock_lots l ON l.tenant_id = r.tenant_id AND l.id = r.lot_id
               JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
              WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id AND r.ended_at IS NULL
                AND (r.unit_id <> a.unit_id OR p.vaccine_id <> i.vaccine_id
                     OR l.expires_on < (a.starts_at AT TIME ZONE u.timezone)::date OR ${lotUnderRecall})
           ) AS ready
      FROM appointment_items i
      JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
      JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
     WHERE i.id = ANY (${ids}::uuid[]) AND a.unit_id = ${day.unitId}::uuid
       AND i.status = 'open' AND i.entitlement_id IS NULL AND a.starts_at >= ${day.from}
       AND a.status IN ('arrived','in_service','scheduled','confirmed')
     ORDER BY a.id, i.id
     ${lock ? sql`FOR UPDATE OF a, i` : sql``}`;
  const open = new Map(rows.map((row) => [row.id, row]));
  for (const [index, item] of items.entries()) {
    if (!item.sourceAppointmentItemId) continue;
    const record = open.get(item.sourceAppointmentItemId);
    if (!record || record.patientId !== item.beneficiaryPersonId || record.vaccineId !== item.itemId) {
      throw invalidItem(
        index,
        'sourceAppointmentItemId',
        'Confira a dose na agenda. Ela mudou, já foi vendida ou está repetida.',
      );
    }
    if (item.intent === 'immediate' && !record.arrived) {
      throw invalidItem(index, 'intent', 'Registre a chegada de hoje na agenda antes de aplicar agora.');
    }
    if (lock && !record.ready) {
      throw invalidItem(
        index,
        'sourceAppointmentItemId',
        'A reserva não vale mais para esta dose. Confira a agenda e o estoque.',
      );
    }
    open.delete(item.sourceAppointmentItemId);
  }
}

/**
 * Revalida direitos utilizáveis na unidade. O mesmo paciente pode ter reforços futuros distintos.
 * Só há bloqueio de revenda do pacote em aberto, da dose imediata ou de uma dose da agenda que
 * possa usar um direito pendente. A sincronização por pessoa cobre confirmações em unidades irmãs.
 */
export async function checkExistingRights(
  tx: TenantTransactionClient,
  day: SaleDay,
  sale: SaleRow,
  newDoses: readonly { beneficiaryPersonId?: string | null; vaccineId: string; packageItemPosition?: number | null }[],
) {
  const people = [
    ...new Set(sale.items.flatMap((item) => (item.beneficiaryPersonId ? [item.beneficiaryPersonId] : []))),
  ];
  if (!people.length) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sl:sale-patient:' || ${sale.tenantId}::text || ':' || p.id::text))
    FROM unnest(${people}::uuid[]) AS p(id) ORDER BY p.id`;
  const aliases = await tx.patient.findMany({
    where: { duplicateOfId: { in: people } },
    select: { id: true, duplicateOfId: true },
  });
  const ids = [...people, ...aliases.map((row) => row.id)];
  const reference = new Map(aliases.map((row) => [row.id, row.duplicateOfId!]));
  const elsewhere = await dosesUsableAt(tx, day.unitId, ids);
  const open = await tx.doseEntitlement.findMany({
    where: {
      beneficiaryPersonId: { in: ids },
      status: { in: ['pending', 'scheduled', 'reserved'] },
      sale: { status: 'confirmed' },
      AND: [
        { OR: [{ usableUntil: null }, { usableUntil: { gte: new Date(day.today) } }] },
        { OR: [{ soldUnitId: day.unitId }, { id: { in: elsewhere } }] },
      ],
    },
    select: { beneficiaryPersonId: true, vaccineId: true, status: true, item: { select: { packageId: true } } },
  });
  const inCart = new Set<string>();
  for (const [index, item] of sale.items.entries()) {
    const personId = item.beneficiaryPersonId;
    if (!personId) continue;
    const immediate = item.intent === 'immediate';
    const linked = !!item.sourceAppointmentItemId;
    const packageId = item.packageId;
    if (!packageId && !linked && !immediate) continue;
    const key = `${personId}:${packageId ?? item.vaccineId}`;
    const sameCart =
      inCart.has(key) ||
      (!packageId &&
        newDoses.some(
          (dose) =>
            typeof dose.packageItemPosition === 'number' &&
            dose.beneficiaryPersonId === personId &&
            dose.vaccineId === item.vaccineId,
        ));
    if (packageId || immediate) inCart.add(key);
    const exists = open.some((dose) => {
      const original = dose.beneficiaryPersonId!;
      if ((reference.get(original) ?? original) !== personId) return false;
      if (packageId) return dose.item.packageId === packageId;
      return dose.vaccineId === item.vaccineId && (immediate || dose.status === 'pending');
    });
    if (sameCart || exists) {
      throw invalidItem(
        index,
        'itemId',
        sameCart
          ? 'O carrinho já contempla esta dose ou pacote para o paciente. Confira os itens antes de cobrar.'
          : 'O paciente já tem um direito desta vacina ou pacote. Confira a venda original antes de cobrar.',
      );
    }
  }
}
