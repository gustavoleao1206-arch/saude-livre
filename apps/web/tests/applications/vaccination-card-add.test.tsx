import { StrictMode, type ReactNode } from "react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { PatientApplications } from "@/features/applications/history";
import { PrintVaccinationCard } from "@/features/applications/vaccination-card";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createPatientsMock } from "@/mocks/patients/data";
import { patientId, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { resetApplicationsStore } from "@/mocks/applications/store";
import { createApplicationsData } from "@/mocks/applications/data";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";

const calls = vi.hoisted(() => ({ record: vi.fn(), create: vi.fn() }));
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
        return api.recordExternalDose(id, input);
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
});
const patient = () => createPatientsMock(getMockSession()).get(patientId(1));
const mount = (node: ReactNode, session = getMockSession()) =>
  render(
    <StrictMode>
      <SessionProvider session={session}>{node}</SessionProvider>
    </StrictMode>,
  );
async function openSlot(name = "Hepatite B · 2ª dose", p?: C.Patient) {
  mount(<PatientApplications patient={p ?? (await patient())} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Infantil" }));
  await user.click((await screen.findAllByRole("button", { name: `Adicionar dose: ${name}` }))[0]!);
  await screen.findByRole("dialog", { name: "Adicionar dose ao cartão" });
  await waitFor(() => expect(screen.getByLabelText("Vacina", { exact: true })).toBeEnabled());
  return user;
}

it("oferece Adicionar com nome acessível em cada espaço vazio das duas páginas, mas não nos ocupados", async () => {
  const p = await patient();
  await createApplicationsData(getMockSession()).recordExternalDose(p.id, {
    vaccineId: supplyId(2),
    dose: "D1",
    appliedOn: "2026-11-20",
    place: "public_network",
    source: "vaccination_card",
  });
  mount(<PatientApplications patient={p} />);
  await screen.findByRole("heading", { name: "Histórico de aplicações" });
  await userEvent.setup().click(screen.getByRole("button", { name: "Infantil" }));
  for (const [index, page] of C.VACCINATION_CARD_PAGES.entries()) {
    const groups = within(screen.getByRole("region", { name: `Grade ${index + 1} do cartão` })).getAllByRole("group");
    const keys = page.flat();
    expect(groups).toHaveLength(keys.length);
    groups.forEach((group, i) => {
      const slot = C.vaccinationCardSlot(keys[i]!);
      if (slot.key === "hepatitis_b:1") {
        expect(within(group).queryByRole("button")).not.toBeInTheDocument();
        expect(within(group).getByText("20/11/2026")).toBeVisible();
      } else {
        const name = `Adicionar dose: ${C.VACCINE_CARD_GROUP_LABELS[slot.group]}${slot.label ? ` · ${slot.label}` : ""}`;
        expect(within(group).getByRole("button", { name })).toHaveTextContent(/^Adicionar$/);
      }
    });
  }
});

it("sem applications.write na unidade não mostra Adicionar, mesmo com escrita na rede", async () => {
  mount(<PatientApplications patient={await patient()} />, {
    ...getMockSession(),
    permissions: ["applications.read"],
    networkPermissions: ["applications.read", "applications.write"],
  });
  await screen.findByRole("heading", { name: "Histórico de aplicações" });
  expect(screen.queryByRole("button", { name: /^Adicionar dose:/ })).not.toBeInTheDocument();
});

it("preenche a vacina e a dose, foca a data e salva digitando só a data; recarrega o espaço ocupado", async () => {
  const p = await patient();
  const storage = vi.spyOn(Storage.prototype, "setItem");
  const log = vi.spyOn(console, "log");
  const url = window.location.href;
  const user = await openSlot(undefined, p);
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription("Hepatite B · 2ª dose");
  expect(screen.getByLabelText("Vacina", { exact: true })).toHaveValue(supplyId(2));
  expect(screen.getByLabelText("Dose", { exact: true })).toHaveDisplayValue("2ª dose");
  expect(screen.getByLabelText("Data da aplicação")).toHaveValue("");
  expect(screen.getByLabelText("Data da aplicação")).toHaveFocus();
  await user.type(screen.getByLabelText("Data da aplicação"), "2026-11-20");
  await user.click(screen.getByRole("button", { name: "Registrar dose" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const slot = within(await screen.findByRole("group", { name: "Hepatite B · 2ª dose" }));
  expect(slot.getByText("20/11/2026")).toBeVisible();
  expect(slot.getByText("Outro local", { exact: true })).toBeVisible();
  expect(slot.queryByRole("button")).not.toBeInTheDocument();
  expect(calls.create).toHaveBeenCalledExactlyOnceWith(
    p.id,
    expect.objectContaining({
      vaccineId: supplyId(2),
      dose: "D2",
      appliedOn: "2026-11-20",
      place: "public_network",
      source: "vaccination_card",
    }),
  );
  expect(calls.record).toHaveBeenCalledTimes(2);
  expect(storage).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(window.location.href).toBe(url);
  storage.mockRestore();
  log.mockRestore();
});

it("com várias vacinas mostra somente as ativas da linha, permite escolher, trocar e buscar", async () => {
  const catalog = getSuppliesStore(getMockSession());
  const influenza = catalog.vaccines[0]!;
  catalog.vaccines.push(
    { ...influenza, id: supplyId(701), name: "Influenza outra marca sintética" },
    { ...influenza, id: supplyId(702), name: "Influenza inativa sintética", status: "inactive" },
  );
  const user = await openSlot(C.VACCINE_CARD_GROUP_LABELS.influenza);
  const select = screen.getByLabelText("Vacina", { exact: true });
  expect(select).toHaveValue("");
  expect(
    within(select)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual([
    "Selecione a vacina",
    "Vacina fora do catálogo",
    "Influenza outra marca sintética",
    "Influenza sintética",
  ]);
  expect(screen.getByLabelText("Dose", { exact: true })).toHaveValue("DA");
  await user.selectOptions(select, supplyId(701));
  await user.selectOptions(select, supplyId(1));
  expect(select).toHaveValue(supplyId(1));
  await user.type(screen.getByLabelText("Buscar vacina no catálogo"), "inexistente");
  expect(within(select).queryByRole("option", { name: "Influenza outra marca sintética" })).not.toBeInTheDocument();
  expect(within(select).getByRole("option", { name: "Influenza sintética" })).toBeInTheDocument();
  await user.clear(screen.getByLabelText("Buscar vacina no catálogo"));
  expect(within(select).getByRole("option", { name: "Influenza outra marca sintética" })).toBeInTheDocument();
});

it("sem vacina ativa da linha preenche fora do catálogo, nome e linha; salva só com a data", async () => {
  const p = await patient();
  const user = await openSlot("Hexavalente / Pentavalente · 2ª dose", p);
  expect(screen.getByLabelText("Vacina", { exact: true })).toHaveDisplayValue("Vacina fora do catálogo");
  expect(screen.getByLabelText("Nome da vacina")).toHaveValue(C.VACCINE_CARD_GROUP_LABELS.hexa_penta);
  expect(screen.getByLabelText("Linha no cartão")).toHaveValue("hexa_penta");
  expect(screen.queryByRole("option", { name: "Hexavalente sintética" })).not.toBeInTheDocument();
  await user.type(screen.getByLabelText("Data da aplicação"), "2026-11-20");
  await user.click(screen.getByRole("button", { name: "Registrar dose" }));
  await waitFor(() => expect(calls.record).toHaveBeenCalledTimes(2));
  expect(calls.create).toHaveBeenCalledWith(
    p.id,
    expect.objectContaining({
      vaccineId: null,
      vaccineName: C.VACCINE_CARD_GROUP_LABELS.hexa_penta,
      cardGroup: "hexa_penta",
      dose: "D2",
    }),
  );
});

it.each(["1990-02-15", null])("Ao nascer usa o nascimento %s quando disponível", async (birthDate) => {
  await openSlot("Hepatite B · Ao nascer", { ...(await patient()), birthDate });
  expect(screen.getByLabelText("Data da aplicação")).toHaveValue(birthDate ?? "");
  expect(screen.getByLabelText("Data da aplicação")).toHaveFocus();
  expect(screen.getByLabelText("Dose", { exact: true })).toHaveValue("D1");
});

it("permite editar os padrões e reabrir pelo botão geral sem herdar o espaço", async () => {
  const user = await openSlot();
  await user.selectOptions(screen.getByLabelText("Vacina", { exact: true }), "outside");
  expect(screen.getByLabelText("Nome da vacina")).toHaveValue("Hepatite B");
  await user.selectOptions(screen.getByLabelText("Dose", { exact: true }), "D3");
  await user.selectOptions(screen.getByLabelText("Onde foi aplicada"), "other");
  await user.selectOptions(screen.getByLabelText("De onde veio a informação"), "sus_record");
  expect(screen.getByLabelText("Dose", { exact: true })).toHaveValue("D3");
  expect(screen.getByLabelText("Onde foi aplicada")).toHaveValue("other");
  expect(screen.getByLabelText("De onde veio a informação")).toHaveValue("sus_record");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Adicionar dose: Hepatite B · 2ª dose" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Registrar dose de outro local" }));
  expect(screen.getByRole("dialog", { name: "Registrar dose de outro local" })).toBeVisible();
  expect(screen.getByLabelText("Vacina", { exact: true })).toHaveValue("");
  expect(screen.queryByLabelText("Nome da vacina")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Dose", { exact: true })).toHaveValue("D1");
  expect(screen.getByLabelText("Data da aplicação")).toHaveValue("");
});

it("a impressão não contém Adicionar e mantém as cinco linhas de cada espaço vazio", async () => {
  mount(<PrintVaccinationCard patient={await patient()} items={[]} timezone="America/Maceio" onClose={vi.fn()} />);
  const root = within(document.querySelector<HTMLElement>(".applications-booklet")!);
  expect(root.queryByText("Adicionar")).not.toBeInTheDocument();
  expect(root.queryByRole("button", { hidden: true })).not.toBeInTheDocument();
  for (const slot of root.getAllByRole("group", { hidden: true })) {
    expect(
      within(slot)
        .getAllByRole("term", { hidden: true })
        .map((term) => term.textContent),
    ).toEqual(["Lab.", "Lote", "Dose", "Data", "Ass."]);
  }
});
