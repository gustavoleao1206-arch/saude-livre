import {
  APPOINTMENT_RESERVATION_DAYS,
  type AppointmentItemReleaseReason,
  type FefoLot,
  addDays,
  fefoPick,
  instantOf,
  localDateTimeOf,
} from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { expiredVialDoses, lotUnderRecall } from '../stock/lot-eligibility.js';
import { postStock } from '../stock/stock-ledger.js';
import { cancelQueuedMessages } from './outbound.js';

/*
 * Reserva de estoque do agendamento (AG3, ADR-0018) e as transições do direito de dose que andam com ela (regra 5).
 * Funções com a transação do chamador: a agenda, o job, o estoque (bloqueio e recolhimento), a venda (M05) e a
 * aplicação (M08) usam as mesmas, sem dependência entre os módulos do Nest.
 *
 * Travas (ADR-0010): só a `stock_post` trava o lote e o saldo (o `sl_app` só lê o saldo). Uma recusa dela abortaria a
 * transação inteira, então a reserva lança num savepoint e tenta o lote seguinte. Quem reserva em mais de um lote o
 * faz na ordem FEFO, que nem sempre é a dos ids: o risco de impasse é aceito (só acontece quando o primeiro lote acaba
 * no meio) e o banco o desfaz.
 */

export type EndReason = 'released' | 'blocked' | 'invalid_date' | 'lot_changed';

/** Lotes da vacina com dose livre na unidade (físico − reservado − bloqueado). */
export async function freeLots(tx: TenantTransactionClient, unitId: string, vaccineId: string): Promise<FefoLot[]> {
  const rows = await tx.$queryRaw<{ lotId: string; lotNumber: string; expiresOn: Date; available: number }[]>`
    SELECT l.id AS "lotId", l.lot_number AS "lotNumber", l.expires_on AS "expiresOn",
           (b.on_hand - b.reserved - b.blocked - vencido.doses)::int AS available
      FROM stock_balances b
      JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
      JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
      ${expiredVialDoses()}
     WHERE b.unit_id = ${unitId}::uuid AND p.vaccine_id = ${vaccineId}::uuid
       AND b.on_hand - b.reserved - b.blocked > vencido.doses
       AND NOT ${lotUnderRecall}`;
  return rows.map((r) => ({ ...r, expiresOn: r.expiresOn.toISOString().slice(0, 10) }));
}

/** Doses livres em lotes que valem na data (disponibilidade). */
export async function validDosesOn(
  tx: TenantTransactionClient,
  unitId: string,
  vaccineId: string,
  date: string,
): Promise<number> {
  return (await freeLots(tx, unitId, vaccineId))
    .filter((l) => l.expiresOn >= date)
    .reduce((s, l) => s + l.available, 0);
}

interface OpenItem {
  readonly id: string;
  readonly vaccineId: string;
  readonly entitlementId: string | null;
}

/**
 * Reserva a dose do item no lote pelo FEFO que vale na data (`fefoPick`). Sem dose livre: `null` (o item fica sem
 * reserva e entra no alerta). O direito, se houver, passa a reservado.
 */
export async function reserveItem(
  tx: TenantTransactionClient,
  input: {
    tenantId: string;
    unitId: string;
    item: OpenItem;
    /** A data do agendamento, no fuso da unidade. */
    date: string;
    recordedBy: string | null;
    excludeLotIds?: readonly string[];
  },
): Promise<{ lotId: string } | null> {
  const excluded = new Set(input.excludeLotIds ?? []);
  for (let tries = 0; tries < 5; tries += 1) {
    const pick = fefoPick(await freeLots(tx, input.unitId, input.item.vaccineId), input.date, [...excluded]);
    if (!pick) return null;
    // A recusa da `stock_post` (outra transação levou a dose entre a leitura e o lançamento) abortaria a transação
    // inteira: o lançamento vai num savepoint e, recusado, a agenda tenta o lote seguinte.
    await tx.$executeRawUnsafe('SAVEPOINT sl_appointment_reserve');
    let movementId: string;
    try {
      movementId = await postStock(tx, {
        unitId: input.unitId,
        lotId: pick.lotId,
        kind: 'reserve',
        reserved: 1,
        // O job reserva sem pessoa (a `stock_post` aceita o autor nulo).
        recordedBy: input.recordedBy as string,
      });
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT sl_appointment_reserve');
    } catch (error) {
      if (!(error instanceof ProblemException)) throw error;
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sl_appointment_reserve');
      excluded.add(pick.lotId);
      continue;
    }
    await tx.appointmentReservation.create({
      data: {
        tenantId: input.tenantId,
        itemId: input.item.id,
        unitId: input.unitId,
        lotId: pick.lotId,
        reserveMovementId: movementId,
      },
    });
    if (input.item.entitlementId) await setEntitlement(tx, input.item.entitlementId, 'reserved');
    return { lotId: pick.lotId };
  }
  return null;
}

/** Encerra a reserva aberta do item devolvendo a dose ao livre (`release`). Devolve o lote, ou `null` sem reserva. */
export async function releaseReservation(
  tx: TenantTransactionClient,
  itemId: string,
  reason: EndReason,
  recordedBy: string | null,
  now: Date,
): Promise<{ lotId: string; unitId: string } | null> {
  const open = await tx.appointmentReservation.findFirst({ where: { itemId, endedAt: null } });
  if (!open) return null;
  const movementId = await postStock(tx, {
    unitId: open.unitId,
    lotId: open.lotId,
    kind: 'release',
    reserved: -1,
    recordedBy: recordedBy as string,
  });
  await tx.appointmentReservation.update({
    where: { id: open.id },
    data: { endedAt: now, endReason: reason, releaseMovementId: movementId },
  });
  return { lotId: open.lotId, unitId: open.unitId };
}

/** Muda a situação do direito de dose (a guarda confere a coerência com o item e a reserva). */
export async function setEntitlement(
  tx: TenantTransactionClient,
  entitlementId: string,
  status: 'pending' | 'scheduled' | 'reserved',
): Promise<void> {
  await tx.doseEntitlement.update({ where: { id: entitlementId }, data: { status } });
}

/**
 * Tira as doses em aberto do agendamento: libera a reserva, marca o item como liberado e devolve o direito a
 * pendente (cancelamento, remarcação, falta, sobra do dia, venda cancelada).
 */
export async function releaseOpenItems(
  tx: TenantTransactionClient,
  appointmentId: string,
  reason: AppointmentItemReleaseReason,
  recordedBy: string | null,
  now: Date,
  onlyItemIds?: readonly string[],
): Promise<number> {
  const items = await tx.appointmentItem.findMany({
    where: { appointmentId, status: 'open', ...(onlyItemIds ? { id: { in: [...onlyItemIds] } } : {}) },
    orderBy: { position: 'asc' },
  });
  for (const item of items) {
    await releaseReservation(tx, item.id, 'released', recordedBy, now);
    await tx.appointmentItem.update({
      where: { id: item.id },
      data: { status: 'released', releasedReason: reason, releasedAt: now },
    });
    if (item.entitlementId) await setEntitlement(tx, item.entitlementId, 'pending');
  }
  return items.length;
}

/** Data local do agendamento de um item (para reservar de novo). */
async function itemContext(tx: TenantTransactionClient, itemId: string) {
  const item = await tx.appointmentItem.findUniqueOrThrow({
    where: { id: itemId },
    select: {
      id: true,
      vaccineId: true,
      entitlementId: true,
      status: true,
      appointment: { select: { unitId: true, startsAt: true, status: true } },
    },
  });
  const unit = await tx.unit.findUniqueOrThrow({
    where: { id: item.appointment.unitId },
    select: { timezone: true },
  });
  return { item, date: localDateTimeOf(item.appointment.startsAt, unit.timezone).date };
}

/**
 * Bloqueio e recolhimento (regra 7): o bloqueio prevalece. Libera até `doses` reservas do lote na unidade (as dos
 * horários mais distantes primeiro, que têm mais tempo para achar outro lote) e devolve os itens liberados, para a
 * agenda tentar outro lote depois do bloqueio (`reReserve`).
 */
export async function releaseForBlock(
  tx: TenantTransactionClient,
  input: { unitId: string; lotId: string; doses: number | 'all'; recordedBy: string; now: Date },
): Promise<string[]> {
  const open = await tx.$queryRaw<{ itemId: string }[]>`
    SELECT r.item_id AS "itemId"
      FROM appointment_reservations r
      JOIN appointment_items i ON i.tenant_id = r.tenant_id AND i.id = r.item_id
      JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
     WHERE r.unit_id = ${input.unitId}::uuid AND r.lot_id = ${input.lotId}::uuid AND r.ended_at IS NULL
     ORDER BY a.starts_at DESC, i.position DESC`;
  const chosen = input.doses === 'all' ? open : open.slice(0, Math.max(0, input.doses));
  for (const { itemId } of chosen) {
    await releaseReservation(tx, itemId, 'blocked', input.recordedBy, input.now);
    const entitlement = (await tx.appointmentItem.findUniqueOrThrow({ where: { id: itemId } })).entitlementId;
    if (entitlement) await setEntitlement(tx, entitlement, 'scheduled');
  }
  return chosen.map((c) => c.itemId);
}

/** Depois do bloqueio, tenta outro lote pelo FEFO para cada item liberado; devolve quantos ficaram sem reserva. */
export async function reReserve(
  tx: TenantTransactionClient,
  input: { tenantId: string; itemIds: readonly string[]; excludeLotIds: readonly string[]; recordedBy: string | null },
): Promise<number> {
  let without = 0;
  for (const itemId of input.itemIds) {
    const { item, date } = await itemContext(tx, itemId);
    if (item.status !== 'open') continue;
    const done = await reserveItem(tx, {
      tenantId: input.tenantId,
      unitId: item.appointment.unitId,
      item,
      date,
      recordedBy: input.recordedBy,
      excludeLotIds: input.excludeLotIds,
    });
    if (!done) without += 1;
  }
  return without;
}

/**
 * Venda na chegada (M05): ao confirmar a venda, cada direito novo da pessoa, desta vacina, entra na dose "a vender" do
 * agendamento em que ela chegou hoje na unidade (pela ordem do horário e da dose). A reserva da vaga já existe e
 * passa a ser do direito (pendente → reservado ou agendado).
 */
export async function attachSoldEntitlements(
  tx: TenantTransactionClient,
  sale: { unitId: string; from?: Date; next?: Date },
  entitlements: readonly {
    id: string;
    vaccineId: string;
    beneficiaryPersonId: string | null;
    /** Dose importada e já validada sob trava pela venda. */
    sourceAppointmentItemId?: string | null;
  }[],
): Promise<number> {
  // Um carrinho de pacotes pode gerar centenas de direitos. Lê e trava em conjunto apenas os itens
  // em aberto para as combinações de paciente e vacina, mesmo se não houver nenhum encaixe.
  const wanted = new Map<string, { patientId: string; vaccineId: string }>();
  const explicit = new Set<string>();
  for (const e of entitlements) {
    if (e.sourceAppointmentItemId) explicit.add(e.sourceAppointmentItemId);
    else if (e.beneficiaryPersonId) {
      wanted.set(`${e.beneficiaryPersonId}:${e.vaccineId}`, {
        patientId: e.beneficiaryPersonId,
        vaccineId: e.vaccineId,
      });
    }
  }
  const candidates = new Map<string, string[]>();
  if (wanted.size) {
    const pairs = [...wanted.values()];
    const matches = await tx.$queryRaw<{ id: string; patientId: string; vaccineId: string }[]>`
      SELECT i.id, a.patient_id AS "patientId", i.vaccine_id AS "vaccineId"
        FROM appointment_items i
        JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
        JOIN unnest(${pairs.map((p) => p.patientId)}::uuid[], ${pairs.map((p) => p.vaccineId)}::uuid[])
          AS w(patient_id, vaccine_id) ON w.patient_id = a.patient_id AND w.vaccine_id = i.vaccine_id
       WHERE a.unit_id = ${sale.unitId}::uuid AND a.status IN ('arrived', 'in_service')
         AND (${sale.from ?? null}::timestamptz IS NULL OR a.starts_at >= ${sale.from ?? null}::timestamptz)
         AND (${sale.next ?? null}::timestamptz IS NULL OR a.starts_at < ${sale.next ?? null}::timestamptz)
         AND i.status = 'open' AND i.entitlement_id IS NULL
       ORDER BY a.starts_at, i.position, a.id, i.id
       FOR UPDATE OF i`;
    for (const row of matches) {
      if (explicit.has(row.id)) continue;
      const key = `${row.patientId}:${row.vaccineId}`;
      const ids = candidates.get(key) ?? [];
      ids.push(row.id);
      candidates.set(key, ids);
    }
  }
  let attached = 0;
  for (const e of entitlements) {
    if (!e.beneficiaryPersonId) continue;
    // O vínculo explícito tem prioridade e foi validado sob trava pelo chamador.
    const itemId = e.sourceAppointmentItemId ?? candidates.get(`${e.beneficiaryPersonId}:${e.vaccineId}`)?.shift();
    if (!itemId) continue;
    await tx.appointmentItem.update({ where: { id: itemId }, data: { entitlementId: e.id } });
    const reserved = await tx.appointmentReservation.count({ where: { itemId, endedAt: null } });
    await setEntitlement(tx, e.id, reserved > 0 ? 'reserved' : 'scheduled');
    attached += 1;
  }
  return attached;
}

/**
 * Cancelamento da venda (regra 8): os direitos agendados ou reservados saem do agendamento (reserva liberada, item
 * liberado, direito pendente) na mesma transação, antes de serem cancelados. O horário que fica sem dose em aberto é
 * cancelado (motivo "venda das doses cancelada").
 */
export async function detachEntitlements(
  tx: TenantTransactionClient,
  entitlementIds: readonly string[],
  by: string,
  now: Date,
): Promise<{ appointmentIds: string[] }> {
  if (entitlementIds.length === 0) return { appointmentIds: [] };
  const items = await tx.appointmentItem.findMany({
    where: { entitlementId: { in: [...entitlementIds] }, status: 'open' },
    select: { id: true, appointmentId: true },
  });
  const touched = [...new Set(items.map((i) => i.appointmentId))];
  for (const appointmentId of touched) {
    await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${appointmentId}::uuid FOR UPDATE`;
    await releaseOpenItems(
      tx,
      appointmentId,
      'sale_cancelled',
      by,
      now,
      items.filter((i) => i.appointmentId === appointmentId).map((i) => i.id),
    );
  }
  const emptied: string[] = [];
  for (const appointmentId of touched) {
    const a = await tx.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
    const open = await tx.appointmentItem.count({ where: { appointmentId, status: 'open' } });
    if (open > 0 || !['scheduled', 'confirmed'].includes(a.status)) continue;
    await tx.appointment.update({
      where: { id: appointmentId },
      data: {
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: by,
        cancelReason: 'sale_cancelled',
        updatedAt: now,
        version: { increment: 1 },
      },
    });
    // (ADR-0068) O lembrete do horário que deixou de existir não sai mais.
    await cancelQueuedMessages(tx, { tenantId: a.tenantId, appointmentId, code: 'sale_cancelled', now });
    emptied.push(appointmentId);
  }
  return { appointmentIds: emptied };
}

/**
 * Aplicação (M08): a reserva do direito, se houver. Aplicar no lote reservado consome a dose reservada; aplicar em
 * outro lote libera a reserva antes do consumo.
 */
export async function reservationOfEntitlement(
  tx: TenantTransactionClient,
  entitlementId: string,
): Promise<{ itemId: string; reservationId: string; lotId: string; unitId: string } | null> {
  const item = await tx.appointmentItem.findFirst({ where: { entitlementId, status: 'open' }, select: { id: true } });
  if (!item) return null;
  const r = await tx.appointmentReservation.findFirst({ where: { itemId: item.id, endedAt: null } });
  return r ? { itemId: item.id, reservationId: r.id, lotId: r.lotId, unitId: r.unitId } : null;
}

/** Marca a reserva como consumida pelo movimento de consumo da aplicação. */
export async function consumeReservation(
  tx: TenantTransactionClient,
  reservationId: string,
  consumeMovementId: string,
  now: Date,
): Promise<void> {
  await tx.appointmentReservation.update({
    where: { id: reservationId },
    data: { endedAt: now, endReason: 'consumed', consumeMovementId },
  });
}

/**
 * Depois da aplicação: o item em aberto do direito vira aplicado e, se o horário ficar sem dose em aberto, ele é
 * atendido (com ou sem chegada: a dose pode ter sido aplicada em outra visita).
 */
export async function closeItemByApplication(
  tx: TenantTransactionClient,
  entitlementId: string,
  applicationId: string,
  now: Date,
): Promise<void> {
  const item = await tx.appointmentItem.findFirst({ where: { entitlementId, status: 'open' } });
  if (!item) return;
  await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${item.appointmentId}::uuid FOR UPDATE`;
  await tx.appointmentItem.update({ where: { id: item.id }, data: { status: 'applied', applicationId } });
  const open = await tx.appointmentItem.count({ where: { appointmentId: item.appointmentId, status: 'open' } });
  const a = await tx.appointment.findUniqueOrThrow({ where: { id: item.appointmentId } });
  if (open === 0 && ['scheduled', 'confirmed', 'arrived', 'in_service'].includes(a.status)) {
    await tx.appointment.update({
      where: { id: a.id },
      data: { status: 'completed', completedAt: now, updatedAt: now, version: { increment: 1 } },
    });
    // (ADR-0068) A dose já foi aplicada: o lembrete do horário não sai mais.
    await cancelQueuedMessages(tx, { tenantId: a.tenantId, appointmentId: a.id, code: 'applied', now });
  }
}

/** Reserva dos itens em aberto de um horário (ao agendar perto da data e na chegada). Devolve quantos ficaram sem. */
export async function reserveOpenItems(
  tx: TenantTransactionClient,
  input: { tenantId: string; appointmentId: string; unitId: string; date: string; recordedBy: string | null },
): Promise<number> {
  const items = await tx.appointmentItem.findMany({
    where: { appointmentId: input.appointmentId, status: 'open', reservations: { none: { endedAt: null } } },
    orderBy: { position: 'asc' },
  });
  let without = 0;
  for (const item of items) {
    const done = await reserveItem(tx, {
      tenantId: input.tenantId,
      unitId: input.unitId,
      item,
      date: input.date,
      recordedBy: input.recordedBy,
    });
    if (!done) without += 1;
  }
  return without;
}

/**
 * As doses em aberto dos horários de hoje a 7 dias (AG3) ainda sem reserva ganham a reserva pelo FEFO no lote que vale
 * na data: pelo job e a cada entrada de estoque (só as vacinas que entraram). Devolve quantas reservou e quantas
 * ficaram sem estoque.
 */
export async function reserveDueItems(
  tx: TenantTransactionClient,
  input: {
    tenantId: string;
    unitId: string;
    timezone: string;
    now: Date;
    recordedBy: string | null;
    vaccineIds?: readonly string[];
  },
): Promise<{ reserved: number; withoutStock: number }> {
  const today = localDateTimeOf(input.now, input.timezone).date;
  const from = instantOf(today, '00:00', input.timezone);
  const to = instantOf(addDays(today, APPOINTMENT_RESERVATION_DAYS + 1), '00:00', input.timezone);
  const vaccines = input.vaccineIds ? [...input.vaccineIds] : null;
  const open = await tx.$queryRaw<{ id: string; vaccineId: string; entitlementId: string | null; startsAt: Date }[]>`
    SELECT i.id, i.vaccine_id AS "vaccineId", i.entitlement_id AS "entitlementId", a.starts_at AS "startsAt"
      FROM appointment_items i
      JOIN appointments a ON a.tenant_id = i.tenant_id AND a.id = i.appointment_id
     WHERE a.unit_id = ${input.unitId}::uuid AND a.status IN ('scheduled', 'confirmed', 'arrived', 'in_service') AND i.status = 'open'
       AND a.starts_at >= ${from} AND a.starts_at < ${to}
       AND (${vaccines}::uuid[] IS NULL OR i.vaccine_id = ANY(${vaccines}::uuid[]))
       AND NOT EXISTS (SELECT 1 FROM appointment_reservations r
                        WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id AND r.ended_at IS NULL)
     ORDER BY a.starts_at, i.position
     FOR UPDATE OF i SKIP LOCKED`;
  let reserved = 0;
  let withoutStock = 0;
  for (const item of open) {
    const done = await reserveItem(tx, {
      tenantId: input.tenantId,
      unitId: input.unitId,
      item,
      date: localDateTimeOf(item.startsAt, input.timezone).date,
      recordedBy: input.recordedBy,
    });
    if (done) reserved += 1;
    else withoutStock += 1;
  }
  return { reserved, withoutStock };
}
