import * as C from "@sl/contracts";
import { date } from "./shared";

export function VaccinationStatus({ status }: { status: C.VaccinationStatus }) {
  return (
    <section aria-label="Situação vacinal" className="surface min-w-0 space-y-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">Situação vacinal</h2>
      {status.unavailable === "no_birth_date" ? (
        <p>Cadastre a data de nascimento para ver a situação vacinal.</p>
      ) : status.items.length === 0 ? (
        <p>Nenhuma dose sugerida pelo calendário agora.</p>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          {C.VACCINATION_STATUS_KINDS.map((kind) => (
            <section key={kind} aria-label={C.VACCINATION_STATUS_KIND_LABELS[kind]} className="min-w-0 space-y-3">
              <h3 className="font-semibold">{C.VACCINATION_STATUS_KIND_LABELS[kind]}</h3>
              <ul className="space-y-3">
                {status.items
                  .filter((item) => item.status === kind)
                  .map((item) => (
                    <li key={`${item.group}:${item.dose}`} className="break-words rounded-lg border p-3">
                      <p className="font-medium">
                        {C.VACCINE_CARD_GROUP_LABELS[item.group]} · {C.APPLICATION_DOSE_LABELS[item.dose]}
                      </p>
                      <p className="text-sm">
                        {kind === "due" ? "desde" : "a partir de"} {date(item.dueFrom)}
                      </p>
                      {item.note && <p className="mt-2 text-sm text-muted-foreground">{item.note}</p>}
                    </li>
                  ))}
              </ul>
              {!status.items.some((item) => item.status === kind) && <p>Nenhuma dose nesta lista.</p>}
            </section>
          ))}
        </div>
      )}
      <p className="text-sm">{C.VACCINATION_STATUS_DISCLAIMER}</p>
      <p className="text-xs text-muted-foreground">{C.VACCINATION_SCHEDULE_VERSION}</p>
    </section>
  );
}
