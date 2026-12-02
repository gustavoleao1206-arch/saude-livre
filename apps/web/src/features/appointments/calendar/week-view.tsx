"use client";
import { useCallback, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useAppointments, useLoad, linkClass } from "../shared";
import { calendarDate } from "./month-view";
import { CalendarLoadStatus } from "./load-status";

export function WeekView({ initialDate }: { initialDate?: string }) {
  const { api, unit, unitId } = useAppointments();
  const today = C.localDateTimeOf(new Date(), unit.timezone).date;
  const [day, setDay] = useState(initialDate ?? today);
  const from = C.addDays(day, -(C.weekdayOf(day) % 7));
  const to = C.addDays(from, 6);
  const state = useLoad(useCallback(() => api.list({ unitId, from, to }), [api, unitId, from, to]));
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold" aria-live="polite">
          {calendarDate(from)} a {calendarDate(to)}
        </h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setDay(C.addDays(day, -7))}>
            Semana anterior
          </Button>
          <Button variant="outline" onClick={() => setDay(today)}>
            Hoje
          </Button>
          <Button variant="outline" onClick={() => setDay(C.addDays(day, 7))}>
            Próxima semana
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">Horários da unidade ({unit.timezone}).</p>
      <CalendarLoadStatus {...state} />
      {state.data && !state.loading && !state.error && (
        <div className="grid min-w-0 gap-3 xl:grid-cols-7">
          {Array.from({ length: 7 }, (_, i) => C.addDays(from, i)).map((date) => {
            const appointments = state
              .data!.items.filter((a) => a.date === date)
              .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
            return (
              <section key={date} aria-label={calendarDate(date)} className="surface min-w-0 space-y-3 p-3">
                <h3 className="text-sm font-semibold">
                  {C.WEEKDAY_LABELS[C.weekdayOf(date)]}
                  <span className="block">
                    {calendarDate(date)}
                    {date === today ? " · Hoje" : ""}
                  </span>
                </h3>
                {appointments.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nenhum agendamento</p>
                ) : (
                  <ul className="space-y-3">
                    {appointments.map((a) => (
                      <li key={a.id} className="space-y-1">
                        <Link
                          href={`/agendamentos/${a.id}`}
                          aria-label={`${a.time} · ${a.patient.name}`}
                          className={`${linkClass} w-full flex-col items-start break-words`}
                        >
                          <span>{a.time}</span>
                          <span>{a.patient.name}</span>
                        </Link>
                        <p className="text-xs text-muted-foreground">{C.APPOINTMENT_STATUS_LABELS[a.status]}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
