"use client";
import { OfficialRecordsSettings } from "../settings";
import { BackToMatrix, useMatrixView } from "./rollout";
import { MatrixSettings } from "./settings";

/** (ADR-0075) A mesma rota: a configuração só da matriz, ou a de sempre nas outras unidades. */
export function OfficialRecordsSettingsEntry() {
  if (useMatrixView().enabled) return <MatrixSettings />;
  return (
    <>
      <BackToMatrix />
      <OfficialRecordsSettings />
    </>
  );
}
