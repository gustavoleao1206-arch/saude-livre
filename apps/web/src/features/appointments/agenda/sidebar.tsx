import * as C from "@sl/contracts";
import { statusLabels } from "./model";
import { date, selectClass } from "../shared";
import { closedLabel, mondayOf, statusColors, type EntryFilter } from "./model";
export function AgendaSidebar({
  day,
  today,
  days,
  filter,
  onFilter,
  onDay,
}: {
  day: string;
  today: string;
  days: C.AgendaDay[];
  filter: EntryFilter;
  onFilter: (f: EntryFilter) => void;
  onDay: (d: string) => void;
}) {
  const from = mondayOf(`${day.slice(0, 7)}-01`);
  const selected = days.filter((d) => d.date === day);
  return (
    <div className="min-w-0 space-y-5">
      <section aria-label="Minicalendário">
        <h2 className="mb-2 font-semibold">
          {new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(new Date(`${day}T12:00:00`))}
        </h2>
        <div className="grid grid-cols-7 gap-1 text-center text-xs">
          {["S", "T", "Q", "Q", "S", "S", "D"].map((d, i) => (
            <span key={i} aria-hidden="true">
              {d}
            </span>
          ))}
          {Array.from({ length: 42 }, (_, i) => C.addDays(from, i)).map((d) => {
            const row = days.find((x) => x.date === d && x.closedReason);
            const label = row ? closedLabel(row) : "";
            return (
              <button
                type="button"
                key={d}
                title={label || date(d)}
                aria-label={`${date(d)}${label ? ` · ${label}` : ""}`}
                aria-pressed={d === day}
                aria-current={d === today ? "date" : undefined}
                className={`min-h-10 rounded text-xs focus-visible:outline-2 focus-visible:outline-ring ${d === day ? "bg-primary text-primary-foreground" : d === today ? "ring-2 ring-primary" : "hover:bg-muted"} ${row ? "underline decoration-dotted" : ""} ${d.slice(0, 7) !== day.slice(0, 7) ? "text-muted-foreground" : ""}`}
                onClick={() => onDay(d)}
              >
                {Number(d.slice(8))}
              </button>
            );
          })}
        </div>
      </section>
      <label className="block space-y-1">
        Situação
        <select
          className={selectClass}
          value={filter.status ?? ""}
          onChange={(e) =>
            onFilter({ ...filter, status: (e.target.value || undefined) as C.AppointmentStatus | undefined })
          }
        >
          <option value="">Todas as situações</option>
          {Object.entries(statusLabels).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <label className="block space-y-1">
        Tipo
        <select
          className={selectClass}
          value={filter.kind ?? ""}
          onChange={(e) =>
            onFilter({ ...filter, kind: (e.target.value || undefined) as C.AppointmentKind | undefined })
          }
        >
          <option value="">Todos os tipos</option>
          {Object.entries(C.APPOINTMENT_KIND_LABELS).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <section aria-label="Legenda das situações" className="space-y-2">
        <h2 className="font-semibold">Legenda</h2>
        {Object.entries(statusLabels).map(([v, l]) => (
          <p key={v} className={`rounded border-l-4 px-2 py-1 text-xs ${statusColors[v as C.AppointmentStatus]}`}>
            {l}
          </p>
        ))}
      </section>
      {selected
        .filter((d) => d.holiday)
        .map((d) => (
          <p key={d.unitId} className="text-sm">
            {closedLabel(d)}
            <br />
            {d.holiday?.source}
          </p>
        ))}
    </div>
  );
}
