import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { adminStore, resetAdminStore } from "@/mocks/admin/store";
import { getPatientStore, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { SettingsPage } from "@/features/admin/settings";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
const calls = vi.hoisted(() => ({ update: vi.fn(), fail: false }));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
vi.mock("@/features/admin/data", async () => {
  const { createAdminData } = await import("@/mocks/admin/data");
  return {
    createAdminData: (s: C.SessionContext) => {
      const api = createAdminData(s, { latencyMs: 0 });
      return {
        ...api,
        updateSecuritySettings: (v: C.UpdateSecuritySettingsRequest) => {
          calls.update(v);
          if (calls.fail)
            return Promise.reject(
              new ProblemError(
                problemFromCode("validation_failed", {
                  errors: [{ path: "identifierRevealsPerHour", message: "Limite recusado pela API" }],
                }),
              ),
            );
          return api.updateSecuritySettings(v);
        },
      };
    },
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetAdminStore();
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  vi.clearAllMocks();
  calls.fail = false;
});
const mount = () =>
  render(
    <SessionProvider session={getMockSession()}>
      <SettingsPage />
    </SessionProvider>,
  );
it("MFA exige confirmação, cancelar mantém desligado e salvar persiste", async () => {
  mount();
  const user = userEvent.setup();
  const toggle = await screen.findByRole("switch", { name: "Exigir MFA de todos os usuários" });
  await user.click(toggle);
  expect(screen.getByRole("dialog", { name: "Exigir MFA de todos?" })).toBeVisible();
  expect(screen.getByRole("dialog")).toHaveTextContent("inclusive o próprio administrador");
  await user.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(toggle).not.toBeChecked();
  await user.click(toggle);
  await user.click(screen.getByRole("button", { name: "Confirmar exigência de MFA" }));
  expect(toggle).toBeChecked();
  expect(calls.update).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Alterações salvas.");
  expect(adminStore.settings.mfaRequiredForAll).toBe(true);
});
it("valida limite por hora <= por dia e as faixas antes de enviar", async () => {
  mount();
  const user = userEvent.setup();
  const hour = await screen.findByLabelText("Mostrar documentos completos por hora");
  fireEvent.change(hour, { target: { value: "101" } });
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText("O limite por hora não pode passar do limite por dia")).toBeVisible();
  expect(hour).toHaveAttribute("aria-invalid", "true");
  expect(calls.update).not.toHaveBeenCalled();
  fireEvent.change(hour, { target: { value: "40" } });
  fireEvent.change(screen.getByLabelText("Buscas de pacientes por hora"), { target: { value: "9" } });
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  expect(calls.update).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Buscas de pacientes por hora"), { target: { value: "200" } });
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Alterações salvas.");
  expect(adminStore.settings.identifierRevealsPerHour).toBe(40);
});
it("mapeia erros da API ao campo de limite", async () => {
  mount();
  calls.fail = true;
  const user = userEvent.setup();
  await screen.findByLabelText("Mostrar documentos completos por hora");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText("Limite recusado pela API")).toBeVisible();
  expect(screen.getByLabelText("Mostrar documentos completos por hora")).toHaveAttribute("aria-invalid", "true");
});
it("rascunho, prévia dos CNPJs, confirmação e publicação imutável", async () => {
  mount();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Nova versão" }));
  await user.type(
    screen.getByLabelText("Texto do termo *"),
    "Texto fictício revisado para autorizar lembretes por canal.",
  );
  await user.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  const draft = await screen.findByRole("article", { name: "Lembretes de vacinação, versão 2" });
  expect(within(draft).getByText("Versão 2 · Rascunho")).toBeVisible();
  await user.click(within(draft).getByRole("button", { name: "Publicar" }));
  const dialog = screen.getByRole("dialog", { name: "Publicar termo?" });
  expect(within(dialog).getByText(/Publicar não pode ser desfeito/)).toBeVisible();
  expect(within(dialog).getByText(/11.222.333\/0001-81/)).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Confirmar publicação" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await screen.findByText("Versão 2 · Publicado")).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(getPatientStore().terms.filter((t) => t.purpose === "vaccination_reminders")).toHaveLength(2);
});
it("destaca controllersOutdated por versão publicada", async () => {
  getPatientStore().terms[0]!.controllers = [];
  mount();
  expect(await screen.findByText("Há CNPJ ativo que não está nesta versão. Publique uma nova versão")).toBeVisible();
});
it("desligar MFA exige confirmação, cancelar preserva proteção e salvar confirma desligamento", async () => {
  adminStore.settings.mfaRequiredForAll = true;
  mount();
  const user = userEvent.setup();
  const toggle = await screen.findByRole("switch", { name: "Exigir MFA de todos os usuários" });
  await user.click(toggle);
  expect(screen.getByRole("dialog", { name: "Desligar MFA para todos?" })).toHaveTextContent(
    "Desligar reduz a proteção dos dados de pacientes",
  );
  expect(toggle).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(toggle).toBeChecked();
  await user.click(toggle);
  await user.click(screen.getByRole("button", { name: "Confirmar desligamento de MFA" }));
  expect(toggle).not.toBeChecked();
  expect(calls.update).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Alterações salvas.");
  expect(adminStore.settings.mfaRequiredForAll).toBe(false);
});
it("publicação sem controladores fica bloqueada com explicação", async () => {
  mount();
  const user = userEvent.setup();
  await screen.findByRole("article", { name: "Lembretes de vacinação, versão 1" });
  // A administração sincroniza a massa no primeiro render; altere a prévia antes da nova consulta.
  getPatientStore().controllers = [];
  await user.click(screen.getByRole("button", { name: "Nova versão" }));
  await user.type(screen.getByLabelText("Texto do termo *"), "Termo fictício sem nenhum CNPJ controlador ativo.");
  await user.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  const draft = await screen.findByRole("article", { name: "Lembretes de vacinação, versão 2" });
  await user.click(within(draft).getByRole("button", { name: "Publicar" }));
  expect(screen.getByRole("button", { name: "Confirmar publicação" })).toBeDisabled();
  expect(screen.getByText(/Não é possível publicar sem CNPJ controlador ativo/)).toBeVisible();
});
it("contador do termo está associado ao campo e regiões de status existem antes das mensagens", async () => {
  mount();
  const user = userEvent.setup();
  await screen.findByRole("switch", { name: "Exigir MFA de todos os usuários" });
  const statuses = screen.getAllByRole("status");
  expect(statuses.filter((s) => !s.textContent)).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Nova versão" }));
  const field = screen.getByLabelText("Texto do termo *");
  const counter = screen.getByText("0/20.000 caracteres");
  expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(counter.id);
  await user.type(field, "Texto fictício para verificar o contador acessível.");
  expect(counter).toHaveTextContent("/20.000 caracteres");
});
