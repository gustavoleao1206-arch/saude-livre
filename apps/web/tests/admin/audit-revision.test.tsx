import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { AuditPage, auditInitialFilters } from "@/features/admin/audit";
import { describeChanges, labelOf } from "@/features/admin/audit-changes";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { adminStore, resetAdminStore } from "@/mocks/admin/store";
import { createAdminData } from "@/mocks/admin/data";
import { patientId, resetPatientsStore } from "@/mocks/patients/store";
import { installBrowserMocks } from "../browser-mocks";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
const calls = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@/features/admin/data", async () => {
  const { createAdminData } = await import("@/mocks/admin/data");
  return {
    createAdminData: (...args: Parameters<typeof createAdminData>) => {
      const api = createAdminData(...args);
      return {
        ...api,
        listAuditEvents: (input: C.AuditEventListQuery) => {
          calls.list(input);
          return api.listAuditEvents(input);
        },
      };
    },
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetAdminStore();
  resetPatientsStore();
  calls.list.mockClear();
  adminStore.events.unshift({
    ...adminStore.events[0]!,
    id: patientId(999),
    action: "patient.usage_limit_reached",
    entityType: "patient",
    entityId: patientId(1),
    entityLabel: null,
    outcome: "denied",
    changes: { bucket: "patient_search", limit: 300, windowHours: 1 },
    occurredAt: new Date().toISOString(),
  });
});
it("URL aceita somente entityType/entityId válidos e descarta todos os demais filtros", () => {
  const input = {
    entityType: "patient",
    entityId: patientId(1),
    action: "patient.viewed",
    actorUserId: patientId(2),
    from: "2020-01-01",
  };
  expect(auditInitialFilters(input)).toEqual({ entityType: "patient", entityId: patientId(1) });
  expect(auditInitialFilters({ entityType: "arbitrary", entityId: "não-uuid" })).toEqual({});
});
it("carrega Registro inicial, valida UUID antes de enviar e destaca limite com selo e texto", async () => {
  render(
    <SessionProvider session={getMockSession()}>
      <AuditPage initialFilters={{ entityType: "patient", entityId: patientId(1) }} />
    </SessionProvider>,
  );
  expect(screen.getByLabelText("Registro")).toHaveValue(patientId(1));
  expect(screen.getByLabelText("Tipo de entidade")).toHaveValue("patient");
  // A tabela pode renderizar duas vezes (filtros iniciais): o elemento é buscado de novo a cada tentativa.
  await waitFor(() => {
    expect(screen.getByText("Limite atingido")).toBeVisible();
    expect(screen.getByText("Ação recusada por limite de uso de pacientes.")).toBeVisible();
    expect(within(screen.getByRole("table")).getByText("Ana Família Exemplo")).toBeVisible();
  });
  expect(calls.list).toHaveBeenCalledWith(expect.objectContaining({ entityType: "patient", entityId: patientId(1) }));
  calls.list.mockClear();
  const user = userEvent.setup();
  await user.clear(screen.getByLabelText("Registro"));
  await user.type(screen.getByLabelText("Registro"), "inválido");
  await user.click(screen.getByRole("button", { name: "Aplicar filtros" }));
  await waitFor(() => expect(screen.getByLabelText("Registro")).toHaveAttribute("aria-invalid", "true"));
  expect(calls.list).not.toHaveBeenCalled();
});
it("mock mostra nome somente com entityId e patients.read", async () => {
  const session = getMockSession();
  const general = await createAdminData(session).listAuditEvents({ action: "patient.usage_limit_reached" });
  expect(general.items.find((e) => e.id === patientId(999))?.entityLabel).toBe("Paciente");
  const focused = await createAdminData(session).listAuditEvents({ entityId: patientId(1) });
  expect(focused.items[0]?.entityLabel).toBe("Ana Família Exemplo");
  session.permissions = session.permissions.filter((p) => p !== "patients.read");
  expect((await createAdminData(session).listAuditEvents({ entityId: patientId(1) })).items[0]?.entityLabel).toBe(
    "Paciente",
  );
});
it("campos do M02 e catálogos são apresentados em português", () => {
  for (const key of [
    "kind",
    "results",
    "truncated",
    "includeInactive",
    "dateFilter",
    "fields",
    "identifiers",
    "guardians",
    "consents",
    "acknowledgedDuplicates",
    "candidates",
    "reasons",
    "reason",
    "duplicateOfId",
    "moved",
    "dependents",
    "previousReason",
    "patientId",
    "guardianId",
    "relationship",
    "isLegal",
    "isFinancial",
    "newGuardian",
    "purpose",
    "channels",
    "givenBy",
    "method",
    "origin",
    "termVersion",
    "bucket",
    "limit",
    "windowHours",
    "version",
    "controllers",
  ])
    expect(labelOf(key)).not.toBe(key);
  expect(
    describeChanges({
      kind: "duplicate_check",
      fields: ["fullName", "birthDate", "address.postalCode"],
      relationship: "mother",
      reason: "duplicate",
      purpose: "promotions",
      channels: ["sms"],
      method: "digital",
      bucket: "patient_view",
      moved: { guardians: 2 },
    }),
  ).toEqual([
    { label: "Tipo de busca", value: "Conferência de duplicidade" },
    { label: "Campos alterados", value: "Nome civil, Data de nascimento, Endereço › CEP" },
    { label: "Parentesco", value: C.GUARDIAN_RELATIONSHIP_LABELS.mother },
    { label: "Motivo", value: C.INACTIVATION_REASON_LABELS.duplicate },
    { label: "Finalidade", value: C.CONSENT_PURPOSE_LABELS.promotions },
    { label: "Canais", value: "SMS" },
    { label: "Método", value: C.CONSENT_METHOD_LABELS.digital },
    { label: "Limite de uso", value: "Cadastros abertos" },
    { label: "Dados transferidos › Responsáveis", value: "2" },
  ]);
});
