"use client";
import Link from "next/link";
import * as C from "@sl/contracts";
import { AppointmentPackageCoverage } from "./package-coverage";
import { useAppointments, Tag, date, linkClass, confirmationLabels } from "./shared";
export { AgendaPage } from "./agenda/page";
export function AppointmentDoses({ items }: { items: C.AppointmentItem[] }) {
  return (
    <ul className="space-y-2">
      {items.map((i) => (
        <li key={i.id} className="flex flex-wrap items-center gap-2 text-sm">
          <span>{i.vaccine.name}</span>
          <AppointmentPackageCoverage item={i} />
          {i.toSell && <Tag>A vender</Tag>}
          <span>{{ open: "Em aberto", applied: "Aplicada", released: "Liberada" }[i.status]}</span>
          {i.releasedReason && (
            <span>
              (
              {
                {
                  cancelled: "Cancelamento",
                  rescheduled: "Remarcação",
                  no_show: "Falta",
                  not_applied: "Não aplicada",
                  sale_cancelled: "Venda cancelada",
                }[i.releasedReason]
              }
              )
            </span>
          )}
          {i.reservationState && <Tag>{C.APPOINTMENT_RESERVATION_STATE_LABELS[i.reservationState]}</Tag>}
          {i.reservation && (
            <span>
              Dose reservada no lote {i.reservation.lotNumber} · Validade {date(i.reservation.expiresOn)}
            </span>
          )}
          {i.reservationState === "waiting" && <span>A reserva é feita a 7 dias da data</span>}
        </li>
      ))}
    </ul>
  );
}
export function AppointmentSummary({ appointment: a }: { appointment: C.Appointment }) {
  const { can } = useAppointments();
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={`/agendamentos/${a.id}`}
          className="rounded font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          {a.time} · {a.patient.name}
        </Link>
        <span className="text-sm">
          {a.patient.age !== null ? `${a.patient.age} anos` : "Idade não informada"}
          {a.patient.isMinor ? " · menor" : ""}
        </span>
        <Tag>{C.APPOINTMENT_STATUS_LABELS[a.status]}</Tag>
        {a.overbookReason && <Tag>Encaixe · {C.APPOINTMENT_OVERBOOK_REASON_LABELS[a.overbookReason]}</Tag>}
      </div>
      <AppointmentDoses items={a.items} />
      {a.confirmation && <p className="text-sm">Confirmado por {confirmationLabels[a.confirmation.via]}</p>}
      {a.status === "arrived" &&
        can("applications.write") &&
        a.items
          .filter((i) => i.status === "open" && i.entitlementId)
          .map((i) => (
            <Link
              key={i.id}
              className={linkClass}
              href={`/aplicacoes?entitlementId=${encodeURIComponent(i.entitlementId!)}`}
            >
              Aplicar · {i.vaccine.name}
            </Link>
          ))}
    </div>
  );
}
