import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
export const applicationId = (n: number) => `81000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const session = getMockSession("admin");
/** Massa exclusivamente sintética, isolada em memória para testes do M08. */
export function createApplicationsStore() {
  const screening = C.ScreeningQuestionnaireSchema.parse({
    version: 1,
    questions: [
      {
        id: applicationId(1),
        text: "Há impedimento identificado na triagem?",
        riskAnswer: "yes",
        blocking: true,
        position: 1,
      },
      {
        id: applicationId(2),
        text: "Há condição que exige avaliação do profissional?",
        riskAnswer: "yes",
        blocking: false,
        position: 2,
      },
    ],
  });
  const lots = [1, 2].map((n) =>
    C.ApplicationLotOptionSchema.parse({
      lotId: applicationId(10 + n),
      lotNumber: `LOTE-TESTE-${n}`,
      expiresOn: `2028-0${n}-20`,
      productId: applicationId(20),
      tradeName: "Apresentação sintética",
      manufacturer: "Fabricante de teste",
      availableDoses: 5,
    }),
  );
  const entitlements = [1, 2, 3, 4].map((n) =>
    C.DoseEntitlementSchema.parse({
      id: applicationId(30 + n),
      saleId: applicationId(40 + n),
      saleNumber: 100 + n,
      saleItemId: applicationId(50 + n),
      soldUnitId: session.activeUnitId,
      vaccineId: applicationId(60),
      vaccineName: "Vacina de demonstração",
      beneficiary: {
        personId: applicationId(70 + n),
        name: ["Ana Exemplo", "Bia Menor Exemplo", "Clara Reserva Exemplo", "Dora Agenda Exemplo"][n - 1],
      },
      doseIndex: 1,
      intent: "immediate",
      status: n === 3 ? "reserved" : n === 4 ? "scheduled" : "pending",
      applicationUnitId: null,
      createdAt: "2026-11-21T12:00:00Z",
      cancelledAt: null,
    }),
  );
  return {
    screening,
    vaccines: [
      {
        id: applicationId(60),
        name: "Vacina de demonstração",
        route: "intramuscular" as const,
        cardGroup: "hepatitis_b" as C.VaccineCardGroup | null,
        alsoCovers: [] as C.VaccineCardGroup[],
      },
    ],
    lots,
    entitlements,
    reservations: { [applicationId(33)]: lots[1]!.lotId } as Record<string, string>,
    patients: entitlements.map((e, i) => ({
      personId: e.beneficiary!.personId,
      name: e.beneficiary!.name,
      isMinor: i === 1,
      birthDate: (i === 1 ? "2018-04-10" : "1990-03-12") as string | null,
      guardians: i === 1 ? [{ personId: applicationId(80), name: "Responsável Exemplo", active: true }] : [],
    })),
    applications: [] as C.VaccineApplication[],
    externalDoses: [] as C.ExternalDose[],
    recordReads: [] as string[],
    registries: {
      [session.user.id]: C.ProfessionalRegistryDetailSchema.parse({
        council: "COREN",
        number: "123456",
        uf: "AL",
        cnsHint: null,
      }),
    } as Record<string, C.ProfessionalRegistryDetail | null>,
    historyReads: [] as string[],
    lotReads: [] as string[],
    now: "2026-11-21T14:30:00Z",
    blockedLots: [] as string[],
  };
}
export type ApplicationsStore = ReturnType<typeof createApplicationsStore>;
export const applicationsStore = createApplicationsStore();
export function resetApplicationsStore() {
  Object.assign(applicationsStore, createApplicationsStore());
}
