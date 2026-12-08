import * as C from "@sl/contracts";
import { date } from "../shared";
import { closedLabel } from "./model";
export function MonthGrid({
  agenda,
  today,
  onDay,
  filteredEntries,
}: {
  agenda: C.Agenda;
  today: string;
  onDay: (d: string) => void;
  filteredEntries?: C.AgendaEntry[];
}) {
  return (
    <div
      className="max-w-full overflow-x-auto rounded-lg border"
      role="region"
      aria-label="Calendário do mês"
      tabIndex={0}
    >
      <div className="grid min-w-[560px] grid-cols-7">
        {["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"].map((d) => (
          <div key={d} className="bg-muted p-2 text-center text-sm">
            {d}
          </div>
        ))}
        {Array.from({ length: 42 }, (_, i) => C.addDays(agenda.from, i)).map((day) => (
          <button
            type="button"
            key={day}
            onClick={() => onDay(day)}
            aria-label={`Abrir dia ${date(day)}`}
            aria-current={day === today ? "date" : undefined}
            className={`min-h-32 min-w-0 border-t border-r p-2 text-left text-xs break-words hover:bg-muted focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring ${day === today ? "bg-secondary" : "bg-card"}`}
          >
            <span
              className={`mb-2 inline-block rounded-full px-2 py-1 text-sm font-semibold ${day === today ? "bg-primary text-primary-foreground" : ""}`}
            >
              {Number(day.slice(8))}
            </span>
            {filteredEntries && (
              <span className="mb-2 block rounded bg-secondary p-1 font-medium">
                {filteredEntries.filter((e) => e.date === day).length} neste filtro
              </span>
            )}
            {agenda.days
              .filter((d) => d.date === day)
              .map((d) => (
                <span key={d.unitId} className="mb-2 block">
                  {agenda.units.length > 1 && <strong>{agenda.units.find((u) => u.id === d.unitId)?.code} · </strong>}
                  {d.closedReason ? (
                    closedLabel(d)
                  ) : (
                    <>
                      {d.occupied}/{d.capacity} ocupadas
                      <br />
                      {d.available} vagas livres
                    </>
                  )}
                </span>
              ))}
          </button>
        ))}
      </div>
    </div>
  );
}
