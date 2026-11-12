import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GlobalSearch } from "./global-search";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getPatientStore, patientId, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { installBrowserMocks } from "../../../tests/browser-mocks";
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  router.push.mockClear();
});
it("espera digitação, pesquisa pessoa por nome social e Enter abre apenas o id", async () => {
  render(
    <SessionProvider session={getMockSession()}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}k{/Control}");
  await user.type(screen.getByRole("combobox"), "Alex");
  expect(await screen.findByRole("option", { name: /Alex Exemplo/ })).toBeVisible();
  expect(screen.queryByText("Gabi Exemplo")).not.toBeInTheDocument();
  await user.keyboard("{ArrowDown}{Enter}");
  await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/pacientes/${patientId(7)}`));
});
it("não pesquisa termo inválido nem expõe pessoas sem permissão", async () => {
  render(
    <SessionProvider session={getMockSession("aplicador")}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pesquisa global" }));
  await user.type(screen.getByRole("combobox"), "Ana");
  expect(screen.queryByText("Pessoas")).not.toBeInTheDocument();
  expect(getPatientStore().usage).toEqual({});
});
it("limpa resultados ao fechar e não busca menos de três letras", async () => {
  render(
    <SessionProvider session={getMockSession()}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pesquisa global" }));
  await user.type(screen.getByRole("combobox"), "An");
  expect(screen.queryByText("Pessoas")).not.toBeInTheDocument();
  expect(getPatientStore().usage).toEqual({});
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Pesquisa global" }));
  expect(screen.getByRole("combobox")).toHaveValue("");
});
