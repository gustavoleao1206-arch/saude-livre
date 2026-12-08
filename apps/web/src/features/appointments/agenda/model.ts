import * as C from "@sl/contracts";
export const views = { day: "Dia", week: "Semana", month: "Mês", list: "Lista", queue: "Fila" } as const;
export type AgendaView = keyof typeof views;
export type EntryFilter = { status?: C.AppointmentStatus; kind?: C.AppointmentKind };
export function matches(entry: C.AgendaEntry, filter: EntryFilter) {
  return (!filter.status || entry.status === filter.status) && (!filter.kind || entry.kind === filter.kind);
}
export const mondayOf = (day: string) => C.addDays(day, -((C.weekdayOf(day) + 6) % 7));
export function periodOf(day: string, view: AgendaView, listWeek: boolean) {
  const from =
    view === "month"
      ? mondayOf(`${day.slice(0, 7)}-01`)
      : view === "week" || (view === "list" && listWeek)
        ? mondayOf(day)
        : day;
  return {
    from,
    to: C.addDays(from, view === "month" ? 41 : view === "week" || (view === "list" && listWeek) ? 6 : 0),
  };
}
export const dateObject = (day: string) => new Date(`${day}T12:00:00`);
export const dateValue = (day: Date) =>
  `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
export const newSlotUrl = (startsAt: string) => `/agendamentos/novo?startsAt=${encodeURIComponent(startsAt)}`;
export function closedLabel(day: Pick<C.AgendaDay, "closedReason" | "holiday" | "exceptionReason">) {
  if (day.closedReason === "sunday") return "Domingo: unidade fechada";
  if (day.closedReason === "holiday" && day.holiday)
    return `Feriado: ${day.holiday.name} (${C.HOLIDAY_SCOPE_LABELS[day.holiday.scope]})`;
  if (day.closedReason === "exception") return `Fechado: ${day.exceptionReason ?? "fechamento da unidade"}`;
  if (day.closedReason === "closed_weekday") return "Fechado neste dia da semana";
  return day.closedReason ? C.AVAILABILITY_CLOSED_REASON_LABELS[day.closedReason] : "";
}
export function entryKind(entry: C.AgendaEntry) {
  return entry.kind === "fit_in" && !entry.slotted ? "Encaixe extraordinário" : C.APPOINTMENT_KIND_LABELS[entry.kind];
}
export const statusColors: Record<C.AppointmentStatus, string> = {
  scheduled: "border-blue-400 bg-blue-50 text-blue-950",
  confirmed: "border-green-500 bg-green-50 text-green-950",
  arrived: "border-amber-500 bg-amber-50 text-amber-950",
  in_service: "border-purple-400 bg-purple-50 text-purple-950",
  completed: "border-slate-400 bg-slate-100 text-slate-800",
  no_show: "border-red-400 bg-red-50 text-red-950",
  cancelled: "border-slate-400 bg-slate-50 text-slate-700 line-through",
  rescheduled: "border-slate-400 bg-slate-50 text-slate-700",
  left: "border-orange-400 bg-orange-50 text-orange-950",
};

export const statusLabels = { ...C.APPOINTMENT_STATUS_LABELS, ...C.APPOINTMENT_QUEUE_STATUS_LABELS };
