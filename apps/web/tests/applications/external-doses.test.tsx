import { selectRecordAction } from "../components/record-action-test-utils";
import { StrictMode, type ReactNode } from "react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { PatientApplications } from "@/features/applications/history";
import { VaccinationStatus } from "@/features/applications/vaccination-status";
import { PrintVaccinationCard } from "@/features/applications/vaccination-card";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createPatientsMock } from "@/mocks/patients/data";
import { patientId, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { applicationsStore as db, resetApplicationsStore } from "@/mocks/applications/store";
import { createApplicationsData } from "@/mocks/applications/data";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
const calls = vi.hoisted(() => ({ record: vi.fn(), create: vi.fn(), void: vi.fn(), error: undefined as unknown }));
vi.mock("@/features/applications/data", () => ({
  createApplicationsData: (session: C.SessionContext) => {
    const api = createApplicationsData(session);
    return {
      ...api,
      record: (id: string) => {
        calls.record(id);
        return api.record(id);
      },
      recordExternalDose: (id: string, input: C.ExternalDoseCreateRequest) => {
        calls.create(id, input);
        if (calls.error) return Promise.reject(calls.error);
        return api.recordExternalDose(id, input);
      },
      voidExternalDose: (id: string, input: C.ExternalDoseVoidRequest) => {
        calls.void(id, input);
        return api.voidExternalDose(id, input);
      },
    };
  },
}));
vi.mock("@/features/catalog/data", async () => ({
  createCatalogData: (await import("@/mocks/supplies/catalog")).createCatalogMock,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetPatientsStore();
  resetApplicationsStore();
  resetSuppliesStore();
  patientMockControls.latencyMs = 0;
  suppliesMockControls.latencyMs = 0;
  calls.record.mockClear();
  calls.create.mockClear();
  calls.void.mockClear();
  calls.error = undefined;
});
const patient = () => createPatientsMock(getMockSession()).get(patientId(1));
const mount = (node: ReactNode, session = getMockSession()) =>
  render(
    <StrictMode>
      <SessionProvider session={session}>{node}</SessionProvider>
    </StrictMode>,
  );
const input: C.ExternalDoseCreateRequest = {
  vaccineName: "BCG sintética",
  cardGroup: "bcg",
  dose: "DU",
  appliedOn: "2026-11-20",
  place: "public_network",
  source: "sus_record",
};

it("registra fora do catálogo na linha escolhida, recarrega, anula com motivo e recarrega novamente", async () => {
  const p = await patient();
  const user = userEvent.setup();
  const storage = vi.spyOn(Storage.prototype, "setItem");
  const log = vi.spyOn(console, "log");
  const url = window.location.href;
  mount(<PatientApplications patient={p} />);
  await screen.findByText("Nenhuma dose de outro local registrada");
  await user.click(screen.getByRole("button", { name: "Infantil" }));
  expect(calls.record).toHaveBeenCalledExactlyOnceWith(p.id);
  await user.click(screen.getByRole("button", { name: "Registrar dose de outro local" }));
  await user.selectOptions(screen.getByLabelText("Vacina", { exact: true }), "outside");
  await user.type(screen.getByLabelText("Nome da vacina"), "BCG sintética");
  await user.selectOptions(screen.getByLabelText("Linha no cartão", { exact: true }), "bcg");
  await user.selectOptions(screen.getByLabelText("Dose", { exact: true }), "DU");
  await user.type(screen.getByLabelText("Data da aplicação"), "2026-11-20");
  await user.selectOptions(screen.getByLabelText("De onde veio a informação"), "sus_record");
  await user.click(screen.getByRole("button", { name: "Registrar dose" }));
  await waitFor(() => expect(calls.record).toHaveBeenCalledTimes(2));
  const slot = within(await screen.findByRole("group", { name: /^BCG/ }));
  expect(slot.getByText("Outro local", { exact: true })).toBeVisible();
  expect(slot.getByText("20/11/2026")).toBeVisible();
  expect(slot.getByText("Outro local · Rede pública (SUS)")).toBeVisible();
  expect(calls.create).toHaveBeenCalledWith(p.id, expect.objectContaining(input));
  await selectRecordAction("Excluir", /^Ações: BCG sintética/);
  expect(screen.getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
  expect(calls.void).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText("Motivo"), "Registro duplicado sintético");
  await user.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  expect(await screen.findByText("Dose anulada")).toBeVisible();
  expect(calls.record).toHaveBeenCalledTimes(3);
  expect(within(screen.getByRole("group", { name: /^BCG/ })).queryByText("Outro local")).not.toBeInTheDocument();
  expect(screen.getByText(/Motivo: Registro duplicado/)).toBeVisible();
  expect(screen.getByRole("heading", { name: "BCG sintética · Dose única" }).parentElement).toHaveClass("line-through");
  expect(storage).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(window.location.href).toBe(url);
  storage.mockRestore();
  log.mockRestore();
});

it("busca vacina no catálogo e associa o detail da API ao campo de data", async () => {
  mount(<PatientApplications patient={await patient()} />);
  const user = userEvent.setup();
  await screen.findByText("Nenhuma dose de outro local registrada");
  await user.click(screen.getByRole("button", { name: "Registrar dose de outro local" }));
  await user.type(screen.getByLabelText("Buscar vacina no catálogo"), "Influenza");
  await screen.findByRole("option", { name: "Influenza sintética" });
  expect(screen.queryByRole("option", { name: "Hepatite B sintética" })).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Vacina", { exact: true }), supplyId(1));
  await user.type(screen.getByLabelText("Data da aplicação"), "1900-01-01");
  await user.click(screen.getByRole("button", { name: "Registrar dose" }));
  await waitFor(() => expect(screen.getByLabelText("Data da aplicação")).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getByLabelText("Data da aplicação")).toHaveAccessibleDescription(
    "A data não pode ser futura nem anterior ao nascimento.",
  );
  expect(calls.record).toHaveBeenCalledTimes(1);
  calls.error = new ProblemError(
    problemFromCode("validation_failed", {
      detail: "Confira a data no cartão original.",
      errors: [{ path: "appliedOn", message: "Confira a data no cartão original." }],
    }),
  );
  await user.clear(screen.getByLabelText("Data da aplicação"));
  await user.type(screen.getByLabelText("Data da aplicação"), "2026-11-20");
  await user.click(screen.getByRole("button", { name: "Registrar dose" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Data da aplicação")).toHaveAccessibleDescription(
      "Confira a data no cartão original.",
    ),
  );
});

it("sem applications.write na unidade não oferece registrar nem anular, mesmo com permissão de rede", async () => {
  const p = await patient();
  await createApplicationsData(getMockSession()).recordExternalDose(p.id, input);
  mount(<PatientApplications patient={p} />, {
    ...getMockSession(),
    permissions: ["applications.read"],
    networkPermissions: ["applications.read", "applications.write"],
  });
  await screen.findByRole("heading", { name: "Doses de outro local" });
  expect(screen.queryByRole("button", { name: /Registrar dose|Anular/ })).not.toBeInTheDocument();
});

it("mostra as listas e notas recebidas, aviso e versão, vazio e falta de nascimento", () => {
  const status: C.VaccinationStatus = {
    version: C.VACCINATION_SCHEDULE_VERSION,
    evaluatedOn: "2026-11-21",
    unavailable: null,
    items: [
      { group: "bcg", dose: "DU", status: "due", dueFrom: "2026-11-20", note: "Nota recebida da API" },
      { group: "hepatitis_b", dose: "D2", status: "upcoming", dueFrom: "2026-12-20", note: null },
    ],
  };
  const view = render(<VaccinationStatus status={status} />);
  expect(within(screen.getByRole("region", { name: "Pode tomar agora" })).getByText("desde 20/11/2026")).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Próximas doses" })).getByText("a partir de 20/12/2026"),
  ).toBeVisible();
  expect(screen.getByText("Nota recebida da API")).toBeVisible();
  expect(screen.getByText(C.VACCINATION_STATUS_DISCLAIMER)).toBeVisible();
  expect(screen.getByText(C.VACCINATION_SCHEDULE_VERSION)).toBeVisible();
  view.rerender(<VaccinationStatus status={{ ...status, items: [] }} />);
  expect(screen.getByText("Nenhuma dose sugerida pelo calendário agora.")).toBeVisible();
  view.rerender(<VaccinationStatus status={{ ...status, items: [], unavailable: "no_birth_date" }} />);
  expect(screen.getByText("Cadastre a data de nascimento para ver a situação vacinal.")).toBeVisible();
});

it("imprime selo e data original em Outras vacinas e exclui a situação e doses anuladas", async () => {
  const p = await patient();
  const api = createApplicationsData(getMockSession());
  const dose = await api.recordExternalDose(p.id, {
    ...input,
    cardGroup: null,
    manufacturer: "Fabricante sintético",
    lotNumber: "SUS-TESTE",
    placeName: "UBS Exemplo",
  });
  const annulled = await api.recordExternalDose(p.id, { ...input, vaccineName: "Anulada sintética" });
  await api.voidExternalDose(annulled.id, { reason: "Duplicidade sintética" });
  const record = await api.record(p.id);
  mount(
    <PrintVaccinationCard
      patient={p}
      items={[]}
      externalDoses={record.externalDoses}
      timezone="Pacific/Kiritimati"
      onClose={vi.fn()}
    />,
  );
  const root = within(document.querySelector<HTMLElement>(".applications-booklet")!);
  const others = within(root.getByRole("region", { name: "Outras vacinas", hidden: true }));
  for (const label of [
    dose.vaccine.name,
    "Outro local",
    "20/11/2026",
    "Fabricante sintético",
    "SUS-TESTE",
    "Outro local · UBS Exemplo",
  ])
    expect(others.getByText(label, { exact: true })).toBeInTheDocument();
  expect(root.queryByText("Anulada sintética")).not.toBeInTheDocument();
  expect(root.queryByText("Situação vacinal")).not.toBeInTheDocument();
  expect(root.queryByText(C.VACCINATION_STATUS_DISCLAIMER)).not.toBeInTheDocument();
});

it("mock rejeita datas inválidas e vacina ausente, aplica coberturas do catálogo e não anula duas vezes", async () => {
  const p = await patient();
  const api = createApplicationsData(getMockSession());
  for (const appliedOn of ["1900-01-01", "2099-01-01"])
    await expect(api.recordExternalDose(p.id, { ...input, appliedOn })).rejects.toMatchObject({
      problem: { errors: [{ path: "appliedOn", message: expect.any(String) }] },
    });
  await expect(api.recordExternalDose(p.id, { ...input, vaccineName: null })).rejects.toMatchObject({
    problem: { errors: [{ path: "vaccineName", message: expect.any(String) }] },
  });
  const dose = await api.recordExternalDose(p.id, { ...input, vaccineId: supplyId(5) });
  expect(dose.alsoCovers).toEqual(["varicella"]);
  const record = await api.record(p.id);
  expect(record.status).toEqual(
    C.vaccinationStatus({
      birthDate: p.birthDate,
      today: db.now.slice(0, 10),
      doses: [{ groups: ["mmr", "varicella"], dose: "DU", on: "2026-11-20" }],
    }),
  );
  await api.voidExternalDose(dose.id, { reason: "Correção sintética" });
  await expect(api.voidExternalDose(dose.id, { reason: "Correção repetida" })).rejects.toMatchObject({
    code: "external_dose.already_voided",
  });
  expect((await api.record(p.id)).status).toEqual(
    C.vaccinationStatus({ birthDate: p.birthDate, today: db.now.slice(0, 10), doses: [] }),
  );
});
