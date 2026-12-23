"use client";
import { OfficialRecordsPage } from "@/features/applications/official-records";
import { BackToMatrix, useMatrixView } from "./matrix/rollout";
import { MatrixWorkspace } from "./matrix/workspace";
import { useOfficialRecordsView } from "./rollout";
import { OfficialRecordsWorkspace } from "./workspace";

/**
 * A mesma rota abre a tela da matriz (ADR-0075), a de sempre (ADR-0066) ou a anterior, conforme a unidade ativa. Os envios
 * são os mesmos.
 */
export function OfficialRecordsEntry() {
  const matrix = useMatrixView();
  const view = useOfficialRecordsView();
  if (matrix.enabled) return <MatrixWorkspace />;
  if (view.enabled)
    return (
      <>
        <BackToMatrix />
        <OfficialRecordsWorkspace />
      </>
    );
  return (
    <>
      <BackToMatrix />
      {view.available && (
        <p className="text-sm">
          <button type="button" onClick={view.toggle} className="min-h-6 font-medium text-link underline">
            Voltar para a tela nova
          </button>
        </p>
      )}
      <OfficialRecordsPage />
    </>
  );
}
