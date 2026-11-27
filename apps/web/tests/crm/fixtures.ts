import * as C from "@sl/contracts";
import { commerceMockControls } from "@/mocks/commerce/store";
import { getPatientStore, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { createCrmMock, resetCrmStore } from "@/mocks/crm/data";
import { getMockSession } from "@/mocks/session";
export const reception = () => getMockSession("recepcao");
export function reset() {
  resetCrmStore();
  resetPatientsStore();
  commerceMockControls.latencyMs = 0;
  commerceMockControls.now = "2026-11-27T13:00:00Z";
  patientMockControls.latencyMs = 0;
}
export function unpublish() {
  getPatientStore().terms = getPatientStore().terms.filter((term) => term.purpose !== "vaccine_history_offers");
}
export async function firstContact(list: C.CrmList = "purchased", outcome: C.CrmContactOutcome = "no_answer") {
  const session = reception();
  const api = createCrmMock(session);
  const item = (await api.contactList({ unitId: session.activeUnitId!, list })).items[0]!;
  const input: C.CrmContactCreateRequest = {
    unitId: session.activeUnitId!,
    personId: item.person.id,
    list,
    channel: item.channels[0]!,
    groups: item.lines.map((line) => line.group),
    outcome,
  };
  return { api, item, input, session };
}
