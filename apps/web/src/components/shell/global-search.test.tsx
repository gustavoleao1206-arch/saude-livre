import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GlobalSearch } from "./global-search";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import {
  generatedCpf,
  getPatientStore,
  patientId,
  patientMockControls,
  resetPatientsStore,
} from "@/mocks/patients/store";
import { installBrowserMocks } from "../../../tests/browser-mocks";
const router = vi.hoisted(() => ({ push: vi.fn(), search: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
vi.mock("@/features/patients/data", async () => {
  const { createPatientsMock } = await import("@/mocks/patients/data");
  return {
    createPatientsData: (...args: Parameters<typeof createPatientsMock>) => {
      const data = createPatientsMock(...args);
      const search = data.search;
      data.search = (input) => {
        router.search(input);
        return search(input);
      };
      return data;
    },
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  router.push.mockClear();
  router.search.mockClear();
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
  expect(router.search).not.toHaveBeenCalled();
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
  expect(router.search).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Pesquisa global" }));
  expect(screen.getByRole("combobox")).toHaveValue("");
});

it("números parciais e CPF completo aguardam Enter sem consumir buscas automáticas", async () => {
  render(
    <SessionProvider session={getMockSession()}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pesquisa global" }));
  const input = screen.getByRole("combobox", { name: "Pesquisar páginas, ações ou pessoas" });
  await user.type(input, "8299");
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
  expect(getPatientStore().usage).toEqual({});
  expect(router.search).not.toHaveBeenCalled();
  await user.clear(input);
  await user.type(input, generatedCpf(1));
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
  expect(getPatientStore().usage).toEqual({});
  expect(router.search).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("option", { name: /Ana Família Exemplo/ })).toBeVisible();
  expect(getPatientStore().usage[getMockSession().user.id]?.searches).toHaveLength(1);
  expect(router.search).toHaveBeenCalledExactlyOnceWith({ query: generatedCpf(1) });
  expect(router.push).not.toHaveBeenCalled();
  await user.keyboard("{ArrowDown}{Enter}");
  await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/pacientes/${patientId(1)}`));
});
