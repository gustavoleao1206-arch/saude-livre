"use client";
import { useState } from "react";
import type * as C from "@sl/contracts";
import { DosePanel } from "../center/dose-panel";
import { RecordDrawer } from "../center/record-drawer";
import { useCenter } from "../center/shared";
import { useCenterUrl, validId } from "../center/url";
import { AttendancePanel } from "./attendance-panel";
import { useRecovery } from "./recovery";

/**
 * O que está aberto ao lado da lista, pelo endereço: o atendimento (com a dose em conferência), a dose sem atendimento (os
 * atalhos `?entitlementId=` de sempre) e o registro de uma aplicação.
 */
export function RoomPanels({
  rows,
  onChanged,
}: {
  /** A lista de atendimentos à vista: quando a linha muda, o painel busca o atendimento de novo. */
  rows: readonly C.VaccinationAttendance[];
  onChanged: () => void;
}) {
  const { can } = useCenter();
  const { params, update } = useCenterUrl();
  const recovery = useRecovery();
  const [revision, setRevision] = useState(0);
  const attendance = validId(params.get("atendimento"));
  const dose = validId(params.get("entitlementId"));
  const record = validId(params.get("registro"));
  return (
    <>
      {attendance && (
        <AttendancePanel
          key={attendance}
          id={attendance}
          row={rows.find((r) => r.appointmentId === attendance)}
          revision={revision}
          onChanged={onChanged}
        />
      )}
      {!attendance && dose && can("applications.write") && (
        <DosePanel
          key={dose}
          entitlementId={dose}
          onChanged={onChanged}
          onClose={() => update({ entitlementId: null })}
          onNext={(id) => update({ entitlementId: id })}
          visit={{
            appointmentId: null,
            back: "Fechar",
            recovery,
            // A dose já está num atendimento desta unidade: a conferência segue lá, com a pessoa e as outras doses.
            onAttendance: (id) => update({ atendimento: id }),
          }}
        />
      )}
      {record && can("applications.read") && (
        <RecordDrawer
          key={record}
          applicationId={record}
          onClose={() => update({ registro: null })}
          onChanged={() => {
            setRevision((r) => r + 1);
            onChanged();
          }}
        />
      )}
    </>
  );
}
