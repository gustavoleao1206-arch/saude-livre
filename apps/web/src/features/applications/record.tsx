"use client";
import { useSession } from "@/lib/session/session-provider";
import * as C from "@sl/contracts";
import { ApplicationOrigin, OfficialRecord } from "./official-record";
import { date, dateTime } from "./shared";
export function ApplicationRecord({
  application: a,
  timezone,
  onReload,
}: {
  application: C.VaccineApplication;
  timezone: string;
  onReload?: () => void;
}) {
  const session = useSession();
  const unitTimezone = session.units.find((unit) => unit.id === a.unit.id)?.timezone ?? timezone;
  return (
    <div className="space-y-2 break-words text-sm">
      <div className={a.reversed ? "space-y-2 line-through" : "space-y-2"}>
        <p className="font-semibold">
          {a.patient.name} · {a.vaccine.name}
        </p>
        <p>
          {C.APPLICATION_DOSE_LABELS[a.dose]} · {C.VACCINE_ROUTE_LABELS[a.route]} · {C.APPLICATION_SITE_LABELS[a.site]}
        </p>
        <p>
          Lote {a.lot.number} · Validade {date(a.lot.expiresOn)}
        </p>
        <p>
          {a.product.tradeName} · {a.product.manufacturer}
        </p>
        <p>
          {dateTime(a.applied.at, unitTimezone)} · {a.unit.name}
        </p>
        <p>
          Vacinador: {a.applied.name} · {a.vaccinatorRegistry.council} {a.vaccinatorRegistry.number}/
          {a.vaccinatorRegistry.uf}
        </p>
        {a.guardian && <p>Responsável presente: {a.guardian.name}</p>}
      </div>
      <p>
        <ApplicationOrigin origin={a.origin} />
      </p>
      {a.productDiscarded && <p className="inline-block rounded border px-2 py-1 font-semibold">Produto descartado</p>}
      <OfficialRecord key={`${a.id}:${a.officialRecord?.updatedAt}`} application={a} onReload={onReload} />
      {a.reversed && (
        <div className="rounded-lg border p-3">
          <p className="font-semibold">Aplicação estornada</p>
          <p>
            {a.reversed.name} · {dateTime(a.reversed.at, unitTimezone)}
          </p>
          <p className="whitespace-pre-wrap">Motivo: {a.reversed.reason}</p>
        </div>
      )}
    </div>
  );
}
