import * as C from "@sl/contracts";
import { applicationsStore } from "@/mocks/applications/store";
import { getCommerceStore } from "@/mocks/commerce/store";
import { admin } from "../commerce/fixtures";

const actor = { userId: "81000000-0000-4000-8000-000000000990", name: "Enfermagem Sintética" };
const dose = (entitlementId: string) =>
  getCommerceStore(admin()).entitlements.find((d) => d.id === entitlementId) ??
  (() => {
    throw new Error("Falta a dose fictícia");
  })();

/** Registra a aplicação de uma dose vendida, sem passar pela tela da sala de vacina. */
export function applyDose(entitlementId: string, at: string) {
  const entitlement = dose(entitlementId);
  entitlement.status = "applied";
  entitlement.applicationUnitId = entitlement.soldUnitId;
  const lot = applicationsStore.lots[0]!;
  const application = C.VaccineApplicationSchema.parse({
    id: crypto.randomUUID(),
    patient: { personId: entitlement.beneficiary!.personId, name: entitlement.beneficiary!.name },
    guardian: null,
    unit: { id: entitlement.soldUnitId, name: "Unidade de teste" },
    vaccine: { id: entitlement.vaccineId, name: entitlement.vaccineName, cardGroup: null },
    product: { id: lot.productId, tradeName: lot.tradeName, manufacturer: lot.manufacturer },
    lot: { id: lot.lotId, number: lot.lotNumber, expiresOn: lot.expiresOn },
    dose: "D1",
    route: "intramuscular",
    site: "left_deltoid",
    applied: { ...actor, at },
    vaccinatorRegistry: { council: "COREN", number: "123456", uf: "AL" },
    entitlementId,
    saleNumber: entitlement.saleNumber,
    screeningVersion: 1,
    alerts: [],
    reversed: null,
    productDiscarded: false,
    officialRecord: null,
    origin: entitlement.package
      ? { kind: "package", packageName: entitlement.package.packageName }
      : { kind: "single", packageName: null },
  });
  applicationsStore.applications.unshift(application);
  return application;
}
export function reverseDose(entitlementId: string, at: string) {
  const application = applicationsStore.applications.find((a) => a.entitlementId === entitlementId && !a.reversed)!;
  application.reversed = { ...actor, at, reason: "Estorno sintético" };
  Object.assign(dose(entitlementId), { status: "pending", applicationUnitId: null });
}
