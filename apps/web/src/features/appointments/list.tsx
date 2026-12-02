"use client";
import { useCallback, useState } from "react";
import { useSearchParams } from "next/navigation";
import { MonthView, validCalendarDate } from "./calendar/month-view";
import { WeekView } from "./calendar/week-view";
import { AppointmentPackageCoverage } from "./package-coverage";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { AppointmentActions } from "./actions";
import {
  AppointmentPage,
  useAppointments,
  useLoad,
  Loading,
  NoSchedule,
  Tag,
  date,
  linkClass,
  confirmationLabels,
} from "./shared";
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
export function AgendaPage() {
  return (
    <AppointmentPage title="Agenda">
      <Agenda />
    </AppointmentPage>
  );
}
function Agenda() {
  const { api, unitId, can } = useAppointments();
  const query = useSearchParams();
  const view = query.get("visao") === "mes" ? "mes" : query.get("visao") === "semana" ? "semana" : "lista";
  const requestedDate = query.get("data");
  const selectedDate = validCalendarDate(requestedDate) ? requestedDate : undefined;
  const followUp = useLoad(useCallback(() => api.followUp({ unitId }), [api, unitId]));
  return (
    <>
      <nav aria-label="Atalhos da agenda" className="flex flex-wrap gap-2">
        {can("appointments.manage") && (
          <Link className={linkClass} href="/agendamentos/novo">
            Novo agendamento
          </Link>
        )}
        <Link className={linkClass} href="/agendamentos/pendencias">
          Pendências{followUp.data ? ` (${followUp.data.items.length})` : ""}
        </Link>
        {can("appointments.settings") && (
          <Link className={linkClass} href="/agendamentos/grade">
            Grade da unidade
          </Link>
        )}
        {can("admin.users.manage") && (
          <Link className={linkClass} href="/agendamentos/calendarios-assinados">
            Calendários assinados
          </Link>
        )}
      </nav>
      <nav aria-label="Visão" className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">Visão</span>
        {(
          [
            ["lista", "Lista"],
            ["semana", "Semana"],
            ["mes", "Mês"],
          ] as const
        ).map(([value, label]) => (
          <Link
            key={value}
            aria-current={view === value ? "page" : undefined}
            className={`${linkClass} ${view === value ? "bg-primary text-primary-foreground hover:bg-primary/90" : ""}`}
            href={
              value === "lista"
                ? "/agendamentos"
                : `/agendamentos?visao=${value}${selectedDate ? `&data=${selectedDate}` : ""}`
            }
          >
            {label}
          </Link>
        ))}
      </nav>
      {view === "mes" ? (
        <MonthView key={selectedDate} initialDate={selectedDate} />
      ) : view === "semana" ? (
        <WeekView key={selectedDate} initialDate={selectedDate} />
      ) : (
        <AgendaList onUpdate={followUp.reload} />
      )}
      <Loading loading={false} error={followUp.error} reload={followUp.reload} />
    </>
  );
}
function AgendaList({ onUpdate }: { onUpdate: () => void }) {
  const { api, unitId } = useAppointments();
  const schedule = useLoad(useCallback(() => api.schedule(unitId), [api, unitId]));
  return (
    <>
      <Loading loading={schedule.loading} error={schedule.error} reload={schedule.reload} />
      {schedule.data &&
        (schedule.data.configured ? <AgendaPeriod schedule={schedule.data} onUpdate={onUpdate} /> : <NoSchedule />)}
    </>
  );
}
function AgendaPeriod({ schedule, onUpdate }: { schedule: C.UnitSchedule; onUpdate: () => void }) {
  const { api, unitId } = useAppointments();
  const [day, setDay] = useState(() => C.localDateTimeOf(new Date(), schedule.timezone).date);
  const from = day;
  const to = day;
  const list = useLoad(useCallback(() => api.list({ unitId, from, to }), [api, unitId, from, to]));
  const days = [day];
  return (
    <>
      <div className="surface flex flex-wrap items-center gap-2 p-3">
        <Button variant="outline" onClick={() => setDay(C.addDays(day, -1))}>
          Anterior
        </Button>
        <Button variant="outline" onClick={() => setDay(C.localDateTimeOf(new Date(), schedule.timezone).date)}>
          Hoje
        </Button>
        <Button variant="outline" onClick={() => setDay(C.addDays(day, 1))}>
          Próximo
        </Button>
        <span className="text-sm">
          {date(from)}
          {from !== to ? ` a ${date(to)}` : ""}
        </span>
        <Button
          variant="ghost"
          onClick={() => {
            list.reload();
            onUpdate();
          }}
        >
          Atualizar agenda
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">Horários da unidade ({list.data?.timezone ?? schedule.timezone}).</p>
      <Loading loading={list.loading} error={list.error} reload={list.reload} />
      {list.data &&
        !list.loading &&
        days.map((d) => (
          <section key={d} className="space-y-3" aria-label={date(d)}>
            <h2 className="font-semibold">
              {C.WEEKDAY_LABELS[C.weekdayOf(d)]} · {date(d)}
            </h2>
            {!list.data!.items.some((a) => a.date === d) && (
              <p className="surface p-4 text-sm text-muted-foreground">Nenhum agendamento neste dia.</p>
            )}
            <ul className="space-y-3">
              {list
                .data!.items.filter((a) => a.date === d)
                .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
                .map((a) => (
                  <li
                    key={a.id}
                    className={`surface min-w-0 space-y-4 p-4 ${a.status === "arrived" ? "border-l-4 border-l-primary bg-secondary/40" : ""}`}
                  >
                    <AppointmentSummary appointment={a} />
                    <AppointmentActions
                      appointment={a}
                      timezone={list.data!.timezone}
                      reload={() => {
                        list.reload();
                        onUpdate();
                      }}
                    />
                  </li>
                ))}
            </ul>
          </section>
        ))}
    </>
  );
}
