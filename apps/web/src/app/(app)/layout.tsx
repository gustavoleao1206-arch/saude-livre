import { cookies } from "next/headers";
import { AppShell } from "@/components/shell/app-shell";
import { catalogUnits } from "@/features/catalog/workspace/units";
import { CompaniesUnitsProvider } from "@/features/companies/redesign/rollout";
import { companiesRedesignUnits } from "@/features/companies/redesign/units";
import { PackageProvider } from "@/features/packages/rollout";
import { PatientListProvider } from "@/features/patients/directory/rollout";
import { patientListUnits } from "@/features/patients/directory/units";
import { PatientRedesignProvider } from "@/features/patients/redesign/rollout";
import { patientRedesignUnits } from "@/features/patients/redesign/units";
import { DeskProvider } from "@/features/sales/rollout";
import { pdvUnits } from "@/features/sales/pdv/units";
import { BoletoUnitsProvider } from "@/features/finance/boletos/rollout";
import { boletoLinkingUnits } from "@/features/finance/boletos/units";
import { financeRedesignUnits } from "@/features/finance/workspace/units";
import { vaccinationCenterUnits, vaccinationRoomUnits } from "@/features/applications/center/units";
import { RoomUnitsProvider } from "@/features/applications/room/rollout";
import { MatrixProvider } from "@/features/official-records/matrix/rollout";
import { officialRecordMatrixUnits } from "@/features/official-records/matrix/units";
import { OfficialRecordsProvider } from "@/features/official-records/rollout";
import { officialRecordUnits } from "@/features/official-records/units";
import { getSessionContext } from "@/lib/session/server";
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Contexto da sessão para o shell (GET /me). NÃO protege as páginas: numa navegação no cliente
  // este layout não roda de novo — cada página chama `await requireSession()` (lib/session/server.ts).
  const session = await getSessionContext();
  const packaging = (process.env.PACKAGE_WORKSPACE_UNITS ?? "").split(",").map((v) => v.trim());
  const packageUnits = session.units
    .filter((u) => packaging.includes("*") || packaging.includes(u.id))
    .map((u) => u.id);
  const defaultOpen = (await cookies()).get("sidebar_state")?.value !== "false";
  const configured = (process.env.SALES_DESK_UNITS ?? "").split(",").map((v) => v.trim());
  // Os atalhos da agenda e do paciente seguem a mesma ativação da frente de caixa.
  const enabled = session.units.filter((u) => configured.includes("*") || configured.includes(u.id)).map((u) => u.id);
  return (
    <AppShell
      session={session}
      defaultOpen={defaultOpen}
      catalogUnits={catalogUnits(session)}
      pdvUnits={pdvUnits(session)}
      financeUnits={financeRedesignUnits(session)}
      centerUnits={vaccinationCenterUnits(session)}
    >
      <DeskProvider units={enabled}>
        <PackageProvider units={packageUnits}>
          <PatientRedesignProvider units={patientRedesignUnits(session)}>
            <OfficialRecordsProvider units={officialRecordUnits(session)}>
              <MatrixProvider units={officialRecordMatrixUnits(session)}>
                <CompaniesUnitsProvider units={companiesRedesignUnits(session)}>
                  <BoletoUnitsProvider units={boletoLinkingUnits(session)}>
                    <PatientListProvider units={patientListUnits(session)}>
                      <RoomUnitsProvider units={vaccinationRoomUnits(session)}>{children}</RoomUnitsProvider>
                    </PatientListProvider>
                  </BoletoUnitsProvider>
                </CompaniesUnitsProvider>
              </MatrixProvider>
            </OfficialRecordsProvider>
          </PatientRedesignProvider>
        </PackageProvider>
      </DeskProvider>
    </AppShell>
  );
}
