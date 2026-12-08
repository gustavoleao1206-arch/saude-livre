import { Fragment } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useAppointments, date } from "../shared";
import { closedLabel, newSlotUrl } from "./model";
import { EntryCard } from "./entry-card";
type Props = {
  agenda: C.Agenda;
  entries: C.AgendaEntry[];
  week: boolean;
  now: Date;
  onSelect: (e: C.AgendaEntry) => void;
  onDrag: (e: C.AgendaEntry | null) => void;
  onDrop: (slot: C.AppointmentSlot, unitId: string) => void;
};
export function TimeGrid({ agenda, entries, week, now, onSelect, onDrag, onDrop }: Props) {
  const { unitId, can } = useAppointments();
  const consolidated = agenda.units.length > 1;
  const dates = Array.from({ length: week ? 7 : 1 }, (_, i) => C.addDays(agenda.from, i));
  const columns = week
    ? dates.map((d) => ({ key: d, title: date(d), days: agenda.days.filter((x) => x.date === d) }))
    : agenda.units.map((u) => ({ key: u.id, title: u.name, days: agenda.days.filter((d) => d.unitId === u.id) }));
  const times = [...new Set(agenda.days.flatMap((d) => d.slots?.map((s) => s.time) ?? []))].sort();
  const card = (e: C.AgendaEntry) => (
    <EntryCard
      key={e.id}
      entry={e}
      unitCode={consolidated ? agenda.units.find((u) => u.id === e.unitId)?.code : undefined}
      onSelect={onSelect}
      onDrag={
        e.unitId === unitId && can("appointments.manage") && (e.status === "scheduled" || e.status === "confirmed")
          ? onDrag
          : undefined
      }
    />
  );
  return (
    <div
      className="max-w-full overflow-x-auto rounded-lg border"
      role="region"
      aria-label={week ? "Grade da semana" : "Grade do dia"}
      tabIndex={0}
    >
      <table
        className="w-full table-fixed border-collapse text-sm"
        style={{ minWidth: week ? 980 : Math.max(280, columns.length * 220 + 64) }}
      >
        <colgroup>
          <col className="w-16" />
          {columns.map((c) => (
            <col key={c.key} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th className="sticky left-0 z-10 bg-card p-2">Hora</th>
            {columns.map((c) => (
              <th key={c.key} className="border-l bg-card p-3 align-top">
                {c.title}
                {c.days.map((d) => {
                  const unit = agenda.units.find((u) => u.id === d.unitId)!;
                  const today = C.localDateTimeOf(now, unit.timezone).date === d.date;
                  return (
                    <div
                      key={d.unitId}
                      className={`mt-1 text-xs font-normal ${today ? "rounded bg-primary p-1 text-primary-foreground" : ""}`}
                    >
                      {today && "Hoje · "}
                      {consolidated && week ? `${unit.code} · ` : ""}
                      {closedLabel(d)}
                      {d.holiday && (
                        <details className="mt-1">
                          <summary>Lei de origem</summary>
                          {d.holiday.source}
                        </details>
                      )}
                    </div>
                  );
                })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th className="p-2 text-xs font-normal">Fora da grade</th>
            {columns.map((c) => (
              <td key={c.key} className="space-y-2 border-l border-b bg-muted/30 p-2 align-top">
                {entries
                  .filter((e) => !e.slotted && c.days.some((d) => d.date === e.date && d.unitId === e.unitId))
                  .map(card)}
              </td>
            ))}
          </tr>
          {times.map((time, index) => (
            <Fragment key={time}>
              <tr>
                <th scope="row" className="sticky left-0 z-10 border-b bg-card p-2 align-top text-xs font-normal">
                  {time}
                </th>
                {columns.map((c) => (
                  <td key={c.key} className="border-b border-l p-1 align-top">
                    <div className="min-h-20 space-y-1">
                      {c.days.map((d) => {
                        const unit = agenda.units.find((u) => u.id === d.unitId)!;
                        const local = C.localDateTimeOf(now, unit.timezone);
                        const slot = d.slots?.find((s) => s.time === time);
                        const current =
                          d.date === local.date &&
                          local.time >= time &&
                          (index === times.length - 1
                            ? local.time <
                              (slot
                                ? C.localDateTimeOf(
                                    new Date(Date.parse(slot.startsAt) + unit.slotMinutes * 60_000),
                                    unit.timezone,
                                  ).time
                                : time)
                            : local.time < times[index + 1]!);
                        const free =
                          !!slot?.bookable && slot.available > 0 && d.unitId === unitId && can("appointments.manage");
                        return (
                          <div
                            key={d.unitId}
                            className="space-y-1"
                            onDragOver={(e) => {
                              if (free) e.preventDefault();
                            }}
                            onDrop={(e) => {
                              if (free && slot) {
                                e.preventDefault();
                                onDrop(slot, d.unitId);
                              }
                            }}
                            data-slot-start={free ? slot.startsAt : undefined}
                          >
                            {current && (
                              <p className="border-t-2 border-red-600 text-xs font-medium text-red-700 dark:border-red-400 dark:text-red-300">
                                Agora · {local.time}
                              </p>
                            )}
                            {entries
                              .filter((e) => e.slotted && e.unitId === d.unitId && e.date === d.date && e.time === time)
                              .map(card)}
                            {free && !(week && consolidated) && (
                              <Link
                                className="block rounded border border-dashed border-slate-400 px-2 py-3 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                                aria-label={`Livre · ${date(d.date)} às ${time} · ${unit.name}`}
                                href={newSlotUrl(slot.startsAt)}
                              >
                                Livre · {slot.available} {slot.available === 1 ? "vaga" : "vagas"}
                              </Link>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </td>
                ))}
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>
      {times.length === 0 && <p className="p-4">Não há horários abertos neste período.</p>}
      {/* Keep historical entries visible even when a schedule changed after booking. */}
      {entries.some(
        (e) =>
          e.slotted &&
          !agenda.days.some(
            (d) => d.unitId === e.unitId && d.date === e.date && d.slots?.some((s) => s.time === e.time),
          ),
      ) && (
        <section className="space-y-2 p-3">
          <h3>Horários fora da configuração atual</h3>
          {entries
            .filter(
              (e) =>
                e.slotted &&
                !agenda.days.some(
                  (d) => d.unitId === e.unitId && d.date === e.date && d.slots?.some((s) => s.time === e.time),
                ),
            )
            .map(card)}
        </section>
      )}
    </div>
  );
}
