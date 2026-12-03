"use client";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { useLoad } from "@/features/purchases/shared";
import { createAppointmentCalendarData, dayCount, monthGrid } from "../calendar-data";
import { CalendarLoadStatus } from "./load-status";

export const calendarDate = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`));
export function validCalendarDate(value: string | null): value is string {
  return (
    !!value &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number(value.slice(0, 4)) >= 1900 &&
    Number(value.slice(0, 4)) <= 9998 &&
    Number.isFinite(Date.parse(`${value}T12:00:00Z`)) &&
    new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value
  );
}
export function agendaWeekHref(day: string) {
  return `/agendamentos?visao=semana&data=${day}`;
}

export function MonthView({ initialDate }: { initialDate?: string }) {
  const session = useSession();
  const unit = session.units.find((u) => u.id === session.activeUnitId)!;
  const today = C.localDateTimeOf(new Date(), unit.timezone).date;
  const [month, setMonth] = useState(() => (initialDate ?? today).slice(0, 7));
  const api = useMemo(() => createAppointmentCalendarData(session), [session]);
  const grid = useMemo(() => monthGrid(month), [month]);
  const { from, to } = grid;
  const state = useLoad(useCallback(() => api.month({ unitId: unit.id, from, to }), [api, unit.id, from, to]));
  const days = grid.weeks.flat();
  const links = useRef<(HTMLAnchorElement | null)[]>([]);
  const title = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T12:00:00Z`),
  );
  function move(offset: number) {
    const next = new Date(`${month}-01T12:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + offset);
    setMonth(next.toISOString().slice(0, 7));
  }
  function navigate(event: KeyboardEvent<HTMLAnchorElement>, index: number) {
    const target = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      ArrowUp: index - 7,
      ArrowDown: index + 7,
      Home: index - (index % 7),
      End: index + 6 - (index % 7),
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    links.current[Math.max(0, Math.min(days.length - 1, target))]?.focus();
  }
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold capitalize" aria-live="polite">
          {title}
        </h3>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => move(-1)}>
            Mês anterior
          </Button>
          <Button variant="outline" onClick={() => setMonth(today.slice(0, 7))}>
            Hoje
          </Button>
          <Button variant="outline" onClick={() => move(1)}>
            Próximo mês
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">Horários ativos por dia. Selecione um dia para abrir a semana.</p>
      <CalendarLoadStatus {...state} />
      {state.data && !state.loading && !state.error && (
        <>
          {!state.data.days.some((d) => d.date.startsWith(month) && d.active > 0) && (
            <p role="status">Nenhum agendamento</p>
          )}
          <div className="hidden grid-cols-7 gap-2 text-center text-xs font-medium sm:grid" aria-hidden="true">
            {["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map((day) => (
              <span key={day}>{day}</span>
            ))}
          </div>
          <ol aria-label={`Calendário de ${title}`} className="grid grid-cols-1 gap-2 sm:grid-cols-7">
            {days.map((day, i) => {
              const total = dayCount(state.data, day).active;
              const label = `${calendarDate(day)}${day === today ? " · Hoje" : ""} · ${total} ${total === 1 ? "horário ativo" : "horários ativos"}`;
              return (
                <li key={day} className="min-w-0">
                  <Link
                    ref={(node) => {
                      links.current[i] = node;
                    }}
                    href={agendaWeekHref(day)}
                    aria-label={label}
                    aria-current={day === today ? "date" : undefined}
                    onKeyDown={(event) => navigate(event, i)}
                    className={`flex min-h-14 flex-wrap items-center justify-between gap-1 rounded-lg border p-3 text-sm hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:min-h-24 sm:flex-col sm:items-start ${day.startsWith(month) ? "bg-background" : "bg-muted text-muted-foreground"} ${day === today ? "border-primary ring-1 ring-primary" : ""}`}
                  >
                    <span>
                      <span className="sm:hidden">
                        {C.WEEKDAY_LABELS[C.weekdayOf(day)]} · {calendarDate(day)}
                      </span>
                      <span className="hidden font-semibold sm:inline">{Number(day.slice(-2))}</span>
                      {day === today && <span className="ml-1 text-xs font-semibold">Hoje</span>}
                    </span>
                    <span className="text-xs">
                      {total} {total === 1 ? "horário ativo" : "horários ativos"}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}
