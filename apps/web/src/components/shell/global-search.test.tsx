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
it("espera Enter, pesquisa pessoa por nome social e navega apenas pelo id", async () => {
  render(
    <SessionProvider session={getMockSession()}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}k{/Control}");
  await user.type(screen.getByRole("combobox"), "Alex");
  expect(router.search).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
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

it("digitar Configurações filtra navegação sem chamar search; item explícito busca pessoas", async () => {
  render(
    <SessionProvider session={getMockSession()}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pesquisa global" }));
  await user.type(screen.getByRole("combobox"), "Configurações");
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
  expect(screen.getByRole("option", { name: "Configurações" })).toBeVisible();
  expect(router.search).not.toHaveBeenCalled();
  await user.click(screen.getByRole("option", { name: /Buscar pessoas por/ }));
  await waitFor(() => expect(router.search).toHaveBeenCalledExactlyOnceWith({ query: "Configurações" }));
});
it("palavras de uma letra mostram o aviso do contrato sem buscar", async () => {
  const { PATIENT_QUERY_HINT } = await import("@sl/contracts");
  render(
    <SessionProvider session={getMockSession()}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pesquisa global" }));
  await user.type(screen.getByRole("combobox"), "a a a{Enter}");
  expect(screen.getByText(PATIENT_QUERY_HINT)).toBeVisible();
  expect(router.search).not.toHaveBeenCalled();
});

it("Enter em página selecionada navega sem consumir busca de pessoas", async () => {
  render(
    <SessionProvider session={getMockSession()}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pesquisa global" }));
  await user.type(screen.getByRole("combobox"), "Configurações");
  await user.hover(screen.getByRole("option", { name: "Configurações" }));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(router.push).toHaveBeenCalledWith("/configuracoes"));
  expect(router.search).not.toHaveBeenCalled();
});
it("resultado global mostra idade de bebê em meses e Menor", async () => {
  const today = new Date();
  getPatientStore().people[2]!.birthDate = new Date(Date.UTC(today.getFullYear(), today.getMonth() - 8, 1))
    .toISOString()
    .slice(0, 10);
  const name = getPatientStore().people[2]!.socialName || getPatientStore().people[2]!.fullName;
  render(
    <SessionProvider session={getMockSession()}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Pesquisa global" }));
  await user.type(screen.getByRole("combobox"), name);
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("option", { name: /8 meses.*Menor/ })).toBeVisible();
});
it("“convênio” leva a Empresas e contratos, sem pesquisar pessoas", async () => {
  render(
    <SessionProvider session={getMockSession("admin")}>
      <GlobalSearch />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}k{/Control}");
  await user.type(screen.getByRole("combobox"), "convênio");
  expect(await screen.findByRole("option", { name: "Empresas e contratos" })).toBeVisible();
  expect(router.search).not.toHaveBeenCalled();
});
