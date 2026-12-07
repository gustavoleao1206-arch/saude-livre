import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { adminStore, resetAdminStore } from "@/mocks/admin/store";
import { SettingsPage } from "@/features/admin/settings";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
const calls = vi.hoisted(() => ({ update: vi.fn(), fail: false }));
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
it("mostra segurança e limites de uso sem termos de consentimento", async () => {
  mount();
  expect(await screen.findByRole("switch", { name: "Exigir MFA de todos os usuários" })).toBeVisible();
  expect(screen.getByText("Segurança e limites de uso para toda a rede.")).toBeVisible();
  expect(screen.queryByText(/Termos de consentimento/i)).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Termos de consentimento" })).not.toBeInTheDocument();
});
