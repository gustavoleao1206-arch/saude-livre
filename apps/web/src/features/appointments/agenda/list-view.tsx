import * as C from "@sl/contracts";
import { statusLabels } from "./model";
import { Button } from "@/components/ui/button";
import { date } from "../shared";
import { EntryCard } from "./entry-card";
import { entryKind, statusColors } from "./model";
export function AgendaList({
  entries,
  units,
  onSelect,
}: {
  entries: C.AgendaEntry[];
  units: C.AgendaUnit[];
  onSelect: (e: C.AgendaEntry) => void;
}) {
  if (!entries.length)
    return <p className="p-6 text-muted-foreground">Nenhum atendimento neste período para os filtros escolhidos.</p>;
  return (
    <>
      <div className="space-y-3 md:hidden">
        {entries.map((e) => (
          <EntryCard key={e.id} entry={e} unitCode={units.find((u) => u.id === e.unitId)?.code} onSelect={onSelect} />
        ))}
      </div>
      <div className="hidden max-w-full overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted">
            <tr>
              {["Hora", "Pessoa", "Idade", "Vacinas", "Tipo", "Situação", "Unidade", "Ações"].map((h) => (
                <th key={h} className="p-3">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} className="border-b">
                <td className="p-3">
                  {date(e.date)}
                  <br />
                  {e.time}
                </td>
                <td className="p-3 font-medium">{e.patient.name}</td>
                <td className="p-3">
                  {e.patient.age ?? "—"}
                  {e.patient.isMinor ? " · menor" : ""}
                </td>
                <td className="p-3">{e.vaccines.join(", ")}</td>
                <td className="p-3">{entryKind(e)}</td>
                <td className="p-3">
                  <span className={`rounded px-2 py-1 ${statusColors[e.status]}`}>{statusLabels[e.status]}</span>
                </td>
                <td className="p-3">{units.find((u) => u.id === e.unitId)?.code}</td>
                <td className="p-3">
                  <Button
                    variant="outline"
                    aria-label={`Abrir ações · ${e.patient.name} · ${e.time}`}
                    onClick={() => onSelect(e)}
                  >
                    Abrir ações
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
