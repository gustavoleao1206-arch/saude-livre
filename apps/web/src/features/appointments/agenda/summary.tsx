import * as C from "@sl/contracts";
import { type EntryFilter } from "./model";
const metrics: { key: keyof C.AgendaSummary; label: string; filter?: EntryFilter; suffix?: string }[] = [
  { key: "scheduled", label: "Agendados", filter: { kind: "scheduled" } },
  { key: "confirmed", label: "Confirmados", filter: { status: "confirmed" } },
  { key: "awaitingConfirmation", label: "Aguardando confirmação", filter: { status: "scheduled" } },
  { key: "waiting", label: "Aguardando atendimento", filter: { status: "arrived" } },
  { key: "inService", label: "Em atendimento", filter: { status: "in_service" } },
  { key: "completed", label: "Concluídos", filter: { status: "completed" } },
  { key: "noShow", label: "Faltas", filter: { status: "no_show" } },
  { key: "cancelled", label: "Cancelados", filter: { status: "cancelled" } },
  { key: "fitIns", label: "Encaixes", filter: { kind: "fit_in" } },
  { key: "walkIns", label: "Demanda espontânea", filter: { kind: "walk_in" } },
  { key: "available", label: "Vagas livres" },
  { key: "occupancyRate", label: "Ocupação", suffix: "%" },
  { key: "avgWaitMinutes", label: "Espera média", suffix: " min" },
];
export function DaySummary({
  summary,
  filter,
  onFilter,
}: {
  summary: C.AgendaSummary;
  filter: EntryFilter;
  onFilter: (f: EntryFilter) => void;
}) {
  return (
    <section aria-label="Indicadores do dia" className="flex max-w-full gap-2 overflow-x-auto pb-2">
      {metrics.map((m) => {
        const active = !!m.filter && JSON.stringify(filter) === JSON.stringify(m.filter);
        const value = summary[m.key];
        const content = (
          <>
            <span className="block text-xs">{m.label}</span>
            <span className="block text-xl font-semibold">
              {value === null ? "—" : `${new Intl.NumberFormat("pt-BR").format(value)}${m.suffix ?? ""}`}
            </span>
          </>
        );
        return m.filter ? (
          <button
            type="button"
            key={m.key}
            aria-pressed={active}
            className={`min-w-36 shrink-0 rounded-lg border p-3 text-left focus-visible:outline-2 focus-visible:outline-ring ${active ? "border-primary bg-secondary" : "bg-card"}`}
            onClick={() => onFilter(active ? {} : m.filter!)}
          >
            {content}
          </button>
        ) : (
          <div key={m.key} className="min-w-32 shrink-0 rounded-lg border bg-card p-3">
            {content}
          </div>
        );
      })}
    </section>
  );
}
