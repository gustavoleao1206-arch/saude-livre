"use client";
import { useCallback } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useApplications, useLoad, LoadState, dateTime } from "./shared";
import { ApplicationOrigin } from "./official-record";
import { PackageTable } from "@/features/packages/statement";
export function LotPatients({ lotId }: { lotId: string }) {
  const { api, session, timezone } = useApplications();
  const state = useLoad(useCallback(() => api.byLot(lotId), [api, lotId]));
  return (
    <div className="space-y-4">
      <p>Esta consulta fica na auditoria.</p>
      <LoadState loading={state.loading} error={state.error} retry={state.refresh} />
      {state.data && (
        <>
          <p>Lote {state.data.lot.number}</p>
          {!state.data.items.length && <p>Nenhuma aplicação deste lote nas unidades autorizadas.</p>}
          <PackageTable
            caption="Pessoas vacinadas com este lote"
            labels={["Pessoa", "Unidade", "Vacina", "Dose", "Data", "Origem", "Situação"]}
            rows={state.data.items.map((a) => ({
              key: a.applicationId,
              cells: [
                <Link className="underline" href={`/pacientes/${a.patient.personId}`} key="person">
                  {a.patient.name}
                </Link>,
                a.unit.name,
                a.vaccineName,
                C.APPLICATION_DOSE_LABELS[a.dose],
                dateTime(a.appliedAt, session.units.find((u) => u.id === a.unit.id)?.timezone ?? timezone),
                <ApplicationOrigin origin={a.origin} key="origin" />,
                a.reversed ? "Estornada" : "Aplicada",
              ],
            }))}
          />
        </>
      )}
    </div>
  );
}
