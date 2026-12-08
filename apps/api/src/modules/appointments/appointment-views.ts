import {
  type Appointment,
  type AppointmentCancelReason,
  type AppointmentConfirmationSource,
  type AppointmentContact,
  type AppointmentContactOutcome,
  type AppointmentDetail,
  type AppointmentItemReleaseReason,
  type AppointmentKind,
  type AppointmentMessage,
  type AppointmentOverbookReason,
  type AppointmentStatus,
  type AppointmentWarning,
  type ConsentChannel,
  type OutboundMessageTemplate,
  localDateTimeOf,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { displayNameOf } from '../patients/patient-rules.js';
import { userNames } from '../stock/stock-views.js';
import { type MessageState, messageStateOf, reservationStateOf } from './appointment-rules.js';
import { peopleFacts } from './people.js';

export const APPOINTMENT_INCLUDE = {
  items: {
    orderBy: { position: 'asc' },
    include: { reservations: { where: { endedAt: null } } },
  },
} as const satisfies Prisma.AppointmentInclude;
export type AppointmentRow = Prisma.AppointmentGetPayload<{ include: typeof APPOINTMENT_INCLUDE }>;

export interface ViewContext {
  readonly now: Date;
  /** Fuso de cada unidade. */
  readonly zones: ReadonlyMap<string, { timezone: string; name: string }>;
}

/** Fuso e nome das unidades do tenant (a agenda é no fuso de cada uma). */
export async function unitZones(tx: TenantTransactionClient): Promise<Map<string, { timezone: string; name: string }>> {
  return new Map(
    (await tx.unit.findMany({ select: { id: true, timezone: true, name: true } })).map((u) => [
      u.id,
      { timezone: u.timezone, name: u.name },
    ]),
  );
}

export const todayOf = (timezone: string, now: Date): string => localDateTimeOf(now, timezone).date;

/** Agendamentos no formato do contrato (com as reservas, as pessoas e os nomes dos autores). */
export async function appointmentViews(
  tx: TenantTransactionClient,
  rows: readonly AppointmentRow[],
  ctx: ViewContext,
): Promise<Appointment[]> {
  if (rows.length === 0) return [];
  const today = (unitId: string) => todayOf(ctx.zones.get(unitId)?.timezone ?? 'America/Sao_Paulo', ctx.now);
  const people = await peopleFacts(
    tx,
    rows.map((r) => r.patientId),
    today(rows[0]!.unitId),
  );
  const vaccines = new Map(
    (
      await tx.vaccine.findMany({
        where: { id: { in: [...new Set(rows.flatMap((r) => r.items.map((i) => i.vaccineId)))] } },
        select: { id: true, name: true },
      })
    ).map((v) => [v.id, v.name]),
  );
  const lots = new Map(
    (
      await tx.stockLot.findMany({
        where: {
          id: { in: [...new Set(rows.flatMap((r) => r.items.flatMap((i) => i.reservations.map((x) => x.lotId))))] },
        },
        select: { id: true, lotNumber: true, expiresOn: true },
      })
    ).map((l) => [l.id, l]),
  );
  // M09 (0.19.4): o pacote de cada dose vendida, em duas leituras para a agenda inteira.
  const packageDoses = await tx.doseEntitlement.findMany({
    where: {
      id: { in: rows.flatMap((r) => r.items.flatMap((i) => (i.entitlementId ? [i.entitlementId] : []))) },
      packageItemPosition: { not: null },
    },
    select: { id: true, item: { select: { packageId: true } } },
  });
  const packageNames = new Map(
    (
      await tx.vaccinePackage.findMany({
        where: { id: { in: [...new Set(packageDoses.map((d) => d.item.packageId!))] } },
        select: { id: true, name: true },
      })
    ).map((p) => [p.id, p.name]),
  );
  const packageOf = new Map(
    packageDoses.map((d) => [
      d.id,
      { packageId: d.item.packageId!, packageName: packageNames.get(d.item.packageId!) ?? '' },
    ]),
  );
  const successors = new Map(
    (
      await tx.appointment.findMany({
        where: { rescheduledFromId: { in: rows.filter((r) => r.status === 'rescheduled').map((r) => r.id) } },
        select: { id: true, rescheduledFromId: true },
      })
    ).map((s) => [s.rescheduledFromId!, s.id]),
  );
  const names = await userNames(
    tx,
    rows.flatMap((r) => [
      r.createdBy,
      r.arrivedBy,
      r.noShowBy,
      r.cancelledBy,
      r.authorizedBy,
      r.serviceStartedBy,
      r.leftBy,
    ]),
  );
  const stamp = (at: Date, userId: string | null) => ({
    at: at.toISOString(),
    userId,
    name: userId ? (names.get(userId) ?? 'Usuário') : 'Sistema',
  });
  return rows.map((r) => {
    const zone = ctx.zones.get(r.unitId) ?? { timezone: 'America/Sao_Paulo', name: '' };
    const local = localDateTimeOf(r.startsAt, zone.timezone);
    const person = people.get(r.patientId);
    return {
      id: r.id,
      unitId: r.unitId,
      unitName: zone.name,
      patient: {
        id: r.patientId,
        name: person?.name ?? 'Pessoa',
        age: person?.age ?? null,
        isMinor: person?.isMinor ?? false,
      },
      location: 'unit',
      startsAt: r.startsAt.toISOString(),
      date: local.date,
      time: local.time,
      status: r.status as AppointmentStatus,
      kind: r.kind as AppointmentKind,
      slotted: r.slotted,
      overbookReason: r.overbookReason as AppointmentOverbookReason | null,
      authorizedBy: r.authorizedBy ? { userId: r.authorizedBy, name: names.get(r.authorizedBy) ?? 'Usuário' } : null,
      rescheduledFromId: r.rescheduledFromId,
      rescheduledToId: successors.get(r.id) ?? null,
      items: r.items.map((i) => {
        const reservation = i.reservations[0];
        const lot = reservation ? lots.get(reservation.lotId) : undefined;
        return {
          id: i.id,
          position: i.position,
          vaccine: { id: i.vaccineId, name: vaccines.get(i.vaccineId) ?? 'Vacina' },
          entitlementId: i.entitlementId,
          toSell: i.entitlementId === null,
          status: i.status as 'open' | 'applied' | 'released',
          releasedReason: i.releasedReason as AppointmentItemReleaseReason | null,
          reservationState: i.status === 'open' ? reservationStateOf(!!reservation, local.date, today(r.unitId)) : null,
          reservation: lot
            ? { lotId: lot.id, lotNumber: lot.lotNumber, expiresOn: lot.expiresOn.toISOString().slice(0, 10) }
            : null,
          package: (i.entitlementId ? packageOf.get(i.entitlementId) : undefined) ?? null,
        };
      }),
      confirmation:
        r.confirmedAt && r.confirmedVia
          ? { at: r.confirmedAt.toISOString(), via: r.confirmedVia as AppointmentConfirmationSource }
          : null,
      rescheduleRequestedAt: r.rescheduleRequestedAt?.toISOString() ?? null,
      arrived: r.arrivedAt ? stamp(r.arrivedAt, r.arrivedBy) : null,
      serviceStarted: r.serviceStartedAt ? stamp(r.serviceStartedAt, r.serviceStartedBy) : null,
      left: r.leftAt ? stamp(r.leftAt, r.leftBy) : null,
      completedAt: r.completedAt?.toISOString() ?? null,
      noShow: r.noShowAt ? stamp(r.noShowAt, r.noShowBy) : null,
      // A remarcação aparece em `rescheduledToId`, não como cancelamento.
      cancelled:
        r.cancelledAt && r.status === 'cancelled'
          ? { ...stamp(r.cancelledAt, r.cancelledBy), reason: r.cancelReason as AppointmentCancelReason }
          : null,
      created: stamp(r.createdAt, r.createdBy),
      version: r.version,
    };
  });
}

/** Mensagens de agendamentos com a situação (último evento). */
export async function messageStates(
  tx: TenantTransactionClient,
  appointmentIds: readonly string[],
  now: Date,
): Promise<Map<string, { id: string; template: OutboundMessageTemplate; createdAt: Date; state: MessageState }[]>> {
  const rows = await tx.outboundMessage.findMany({
    where: { appointmentId: { in: [...appointmentIds] } },
    include: { events: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const out = new Map<
    string,
    { id: string; template: OutboundMessageTemplate; createdAt: Date; state: MessageState }[]
  >();
  for (const m of rows) {
    const list = out.get(m.appointmentId) ?? [];
    list.push({
      id: m.id,
      template: m.template as OutboundMessageTemplate,
      createdAt: m.createdAt,
      state: messageStateOf(m.events, m.createdAt, now),
    });
    out.set(m.appointmentId, list);
  }
  return out;
}

export const messageView = (m: {
  id: string;
  template: OutboundMessageTemplate;
  createdAt: Date;
  state: MessageState;
}): AppointmentMessage => ({
  id: m.id,
  template: m.template,
  status: m.state.status,
  simulated: m.state.simulated,
  reply: m.state.reply,
  errorCode: m.state.errorCode,
  attempts: m.state.attempts,
  createdAt: m.createdAt.toISOString(),
  updatedAt: m.state.updatedAt.toISOString(),
});

export async function contactViews(
  tx: TenantTransactionClient,
  rows: readonly {
    id: string;
    appointmentId: string;
    patientId: string;
    contactedPersonId: string;
    channel: string;
    outcome: string;
    createdBy: string;
    createdAt: Date;
  }[],
): Promise<AppointmentContact[]> {
  if (rows.length === 0) return [];
  const persons = new Map(
    (
      await tx.patient.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.contactedPersonId))] } },
        select: { id: true, fullName: true, socialName: true },
      })
    ).map((p) => [p.id, displayNameOf(p)]),
  );
  const names = await userNames(
    tx,
    rows.map((r) => r.createdBy),
  );
  return rows.map((r) => ({
    id: r.id,
    appointmentId: r.appointmentId,
    contacted: {
      personId: r.contactedPersonId,
      name: persons.get(r.contactedPersonId) ?? 'Pessoa',
      relation: r.contactedPersonId === r.patientId ? 'self' : 'guardian',
    },
    channel: r.channel as ConsentChannel,
    outcome: r.outcome as AppointmentContactOutcome,
    created: { at: r.createdAt.toISOString(), userId: r.createdBy, name: names.get(r.createdBy) ?? 'Usuário' },
  }));
}

/** O agendamento com as mensagens e os contatos. */
export async function appointmentDetail(
  tx: TenantTransactionClient,
  id: string,
  ctx: ViewContext,
  warnings: AppointmentWarning[] = [],
): Promise<AppointmentDetail> {
  const row = await tx.appointment.findUniqueOrThrow({ where: { id }, include: APPOINTMENT_INCLUDE });
  const [view] = await appointmentViews(tx, [row], ctx);
  const messages = (await messageStates(tx, [id], ctx.now)).get(id) ?? [];
  const contacts = await tx.appointmentContact.findMany({
    where: { appointmentId: id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  return {
    ...view!,
    messages: messages.map(messageView),
    contacts: await contactViews(tx, contacts),
    warnings,
  };
}
