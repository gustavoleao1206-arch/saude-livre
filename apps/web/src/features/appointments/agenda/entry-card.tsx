import * as C from "@sl/contracts";
import { statusLabels } from "./model";
import { entryKind, statusColors } from "./model";
export function EntryCard({
  entry: e,
  unitCode,
  onSelect,
  onDrag,
}: {
  entry: C.AgendaEntry;
  unitCode?: string;
  onSelect: (e: C.AgendaEntry) => void;
  onDrag?: (e: C.AgendaEntry | null) => void;
}) {
  return (
    <button
      type="button"
      className={`w-full min-w-0 space-y-1 rounded-md border-l-4 p-2 text-left text-xs break-words focus-visible:outline-2 focus-visible:outline-ring ${statusColors[e.status]}`}
      aria-label={`${e.patient.name} · ${e.time} · ${statusLabels[e.status]}`}
      onClick={() => onSelect(e)}
      draggable={!!onDrag}
      onDragStart={(event) => {
        event.dataTransfer.setData("text/plain", e.id);
        event.dataTransfer.effectAllowed = "move";
        onDrag?.(e);
      }}
      onDragEnd={() => onDrag?.(null)}
    >
      <span className="block font-semibold">
        {e.time} · {e.patient.name}
        {unitCode ? ` · ${unitCode}` : ""}
      </span>
      <span className="block">
        {e.patient.age === null ? "Idade não informada" : `${e.patient.age} anos`}
        {e.patient.isMinor ? " · menor" : ""}
      </span>
      <span className="block">{e.vaccines.join(", ")}</span>
      <span className="block">{entryKind(e)}</span>
      <span className="block font-medium">{statusLabels[e.status]}</span>
    </button>
  );
}
