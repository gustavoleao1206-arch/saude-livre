import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useAppointments, useMutation, SupplyError, date } from "../shared";
import { EntryCard } from "./entry-card";
import { AttendActions } from "./attend-actions";
export function QueueView({
  queue: q,
  reload,
  onSelect,
}: {
  queue: C.AppointmentQueue;
  reload: () => void;
  onSelect: (e: C.AgendaEntry) => void;
}) {
  const { api, can, unitId } = useAppointments();
  const action = useMutation(reload);
  return (
    <section className="space-y-5" aria-label="Fila de hoje">
      <h2 className="font-semibold">Fila de hoje · {date(q.date)}</h2>
      <p className="text-sm text-muted-foreground">Espera e previsão são estimativas. Não há prioridade automática.</p>
      <dl className="grid grid-cols-2 gap-3 rounded-lg bg-muted p-4 sm:grid-cols-5">
        {[
          ["Aguardando", q.summary.waiting],
          ["Em atendimento", q.summary.inService],
          ["Espera média", q.summary.avgWaitMinutes === null ? "—" : `${q.summary.avgWaitMinutes} min`],
          ["Espera máxima", q.summary.maxWaitMinutes === null ? "—" : `${q.summary.maxWaitMinutes} min`],
          ["Atraso da agenda", `${q.summary.delayMinutes} min`],
        ].map(([l, v]) => (
          <div key={l}>
            <dt className="text-xs">{l}</dt>
            <dd className="text-lg font-semibold">{v}</dd>
          </div>
        ))}
      </dl>
      <SupplyError error={action.error} reload={reload} />
      {(
        [
          ["Aguardando atendimento", q.waiting],
          ["Em atendimento", q.inService],
          ["Ainda não chegaram", q.expected],
          ["Concluídos e saídas", q.done],
        ] as const
      ).map(([label, entries]) => (
        <section key={label} className="space-y-3">
          <h3 className="font-semibold">
            {label} · {entries.length}
          </h3>
          {entries.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma pessoa nesta etapa.</p>}
          <ol className="space-y-3">
            {entries.map((e) => (
              <li key={e.id} className="space-y-3 rounded-lg border p-3">
                {e.position !== null && (
                  <p className="font-semibold">
                    {e.position}º na fila · Espera: {e.waitMinutes} min
                  </p>
                )}
                <EntryCard entry={e} onSelect={onSelect} />
                {e.estimatedStartAt && (
                  <p>Previsão: {C.localDateTimeOf(new Date(e.estimatedStartAt), q.timezone).time} (estimativa)</p>
                )}
                {e.lateMinutes !== null && <p>Atraso: {e.lateMinutes} min</p>}
                {e.serviceMinutes !== null && (
                  <p>
                    {e.professional?.name ?? "Profissional"} · Duração: {e.serviceMinutes} min
                  </p>
                )}
                <AttendActions entry={e} reload={reload} />
                {q.unitId === unitId &&
                  can("appointments.manage") &&
                  (e.status === "scheduled" || e.status === "confirmed") && (
                    <Button
                      variant="outline"
                      disabled={action.busy}
                      aria-label={`Registrar chegada · ${e.patient.name} · ${e.time}`}
                      onClick={() => void action.run(() => api.checkIn(e.id, { version: e.version }), reload)}
                    >
                      Registrar chegada
                    </Button>
                  )}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </section>
  );
}
