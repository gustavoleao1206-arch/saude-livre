"use client";
import { OfficialRecordsPage } from "@/features/applications/official-records";
import { useOfficialRecordsView } from "./rollout";
import { OfficialRecordsWorkspace } from "./workspace";

/** (ADR-0066) A mesma rota abre a tela nova ou a anterior, conforme a unidade ativa. Os envios são os mesmos. */
export function OfficialRecordsEntry() {
  const view = useOfficialRecordsView();
  if (view.enabled) return <OfficialRecordsWorkspace />;
  return (
    <>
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
