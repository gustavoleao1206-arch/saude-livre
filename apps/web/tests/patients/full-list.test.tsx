import { StrictMode, useSyncExternalStore } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { PatientsPage } from "@/features/patients/search";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { createPatientsMock } from "@/mocks/patients/data";
import { getPatientStore, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { installBrowserMocks } from "../browser-mocks";

const routing = vi.hoisted(() => ({
  query: "",
  listeners: new Set<() => void>(),
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  list: vi.fn<(query: C.PatientListQuery) => Promise<C.PatientPage>>(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => routing,
  useSearchParams: () => {
    const query = useSyncExternalStore(
      (listener) => {
        routing.listeners.add(listener);
        return () => routing.listeners.delete(listener);
      },
      () => routing.query,
    );
    return new URLSearchParams(query);
  },
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
vi.mock("@/features/patients/data", async () => {
  const { createPatientsMock } = await import("@/mocks/patients/data");
  return {
    createPatientsData: (session: C.SessionContext) => {
      const api = createPatientsMock(session);
      return { ...api, list: (query: C.PatientListQuery) => routing.list(query) };
    },
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  routing.query = "";
  routing.list.mockReset().mockImplementation(createPatientsMock(getMockSession()).list);
  routing.replace.mockReset().mockImplementation((href: string) => {
    routing.query = href.split("?")[1] ?? "";
    routing.listeners.forEach((listener) => listener());
  });
});
function mount(profile: MockProfile = "admin") {
  const session = getMockSession(profile);
  const tree = (
    <SessionProvider session={session}>
      <PatientsPage />
    </SessionProvider>
  );
  return { ...render(<StrictMode>{tree}</StrictMode>), tree };
}
async function settled() {
  await waitFor(() => expect(screen.queryByText("Carregando pacientes…")).not.toBeInTheDocument());
}
function navigate(query: string) {
  act(() => {
    routing.query = query;
    routing.listeners.forEach((listener) => listener());
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

it("abre Todos os pacientes por padrão, preserva Novo cadastro e reutiliza a lista ao alternar abas", async () => {
  const user = userEvent.setup();
  const mounted = mount();
  expect(screen.getByRole("tab", { name: "Todos os pacientes" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("link", { name: "Novo cadastro" })).toHaveAttribute("href", "/pacientes/novo");
  await settled();
  mounted.rerender(<StrictMode>{mounted.tree}</StrictMode>);
  expect(routing.list).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("tab", { name: "Buscar" }));
  expect(await screen.findByRole("heading", { name: "Últimos cadastros abertos" })).toBeVisible();
  expect(screen.getByLabelText("Buscar pessoa")).toBeVisible();
  await user.type(screen.getByLabelText("Buscar pessoa"), "Nome Sintético");
  expect(routing.query).not.toContain("Sint");
  expect(new URLSearchParams(routing.query).get("aba")).toBe("buscar");
  await user.click(screen.getByRole("tab", { name: "Todos os pacientes" }));
  await settled();
  expect(routing.list).toHaveBeenCalledTimes(1);
});

it("recepção continua só com busca e recentes, sem abas nem pedido de lista", async () => {
  mount("recepcao");
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Buscar pessoa")).toBeVisible();
  expect(await screen.findByRole("heading", { name: "Últimos cadastros abertos" })).toBeVisible();
  expect(routing.list).not.toHaveBeenCalled();
});

it.each([
  [2364, "2.364 pacientes"],
  [1, "1 paciente"],
])("formata o total %s", async (total, label) => {
  routing.list.mockResolvedValue({ items: [], total: Number(total), page: 1, pageSize: 50 });
  mount();
  expect(await screen.findByRole("heading", { name: String(label) })).toBeVisible();
});

it("mantém a ordem da API e pagina com rótulos, foco e rolagem", async () => {
  const api = createPatientsMock(getMockSession());
  const first = await api.list({ page: 1, pageSize: 25 });
  const second = await api.list({ page: 2, pageSize: 25 });
  // A ordem deliberadamente invertida comprova que o frontend não reordena a resposta.
  first.items.reverse();
  routing.list.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(first);
  routing.query = "tamanho=25";
  mount();
  await settled();
  const links = within(screen.getByRole("table")).getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual(first.items.map((item) => item.displayName));
  expect(links[0]).toHaveAttribute("href", `/pacientes/${first.items[0]!.id}`);
  expect(screen.getByText("Página 1 de 2")).toBeVisible();
  expect(screen.getByRole("button", { name: "Página anterior" })).toBeDisabled();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Próxima página" }));
  await settled();
  expect(screen.getByText("Página 2 de 2")).toBeVisible();
  expect(screen.getByRole("heading", { name: /pacientes com estes filtros/ })).toHaveFocus();
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "instant" });
  expect(screen.getByRole("button", { name: "Próxima página" })).toBeDisabled();
  expect(routing.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 25 }));
  await user.click(screen.getByRole("button", { name: "Página anterior" }));
  await settled();
  expect(screen.getByText("Página 1 de 2")).toBeVisible();
  expect(routing.list).toHaveBeenCalledTimes(3);
});

it.each([
  ["Unidade do cadastro", "registeredUnitId", () => getMockSession().units[0]!.id],
  ["Situação", "status", () => "inactive"],
  ["Situação", "status", () => "all"],
  ["Por página", "pageSize", () => "25"],
  ["Por página", "pageSize", () => "100"],
  ["Inicial", "initial", () => "A"],
])("%s envia um único pedido e volta à página 1 (%s)", async (label, field, value) => {
  routing.query = "pagina=3";
  mount();
  await settled();
  const user = userEvent.setup();
  if (label === "Inicial")
    await user.click(within(screen.getByRole("group", { name: "Inicial" })).getByRole("button", { name: value() }));
  else await user.selectOptions(screen.getByLabelText(label), value());
  await settled();
  expect(routing.list).toHaveBeenCalledTimes(2);
  expect(routing.list).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: 1, [field]: field === "pageSize" ? Number(value()) : value() }),
  );
  expect(new URLSearchParams(routing.query).get("pagina")).toBe("1");
  expect(screen.getByRole("heading", { name: /com estes filtros/ })).toBeVisible();
});

it("restaura filtros válidos e mantém apenas chaves autorizadas na URL", async () => {
  const unit = getMockSession().units[0]!.id;
  routing.query = `aba=buscar&pagina=2&tamanho=100&unidade=${unit}&inicial=A&situacao=all&nome=PessoaSintetica&cpf=teste`;
  mount();
  expect(screen.getByRole("tab", { name: "Buscar" })).toHaveAttribute("aria-selected", "true");
  expect(routing.list).not.toHaveBeenCalled();
  // A lista escondida não pede nada, então não deixa um "Carregando" nem aria-busy na página.
  expect(screen.queryByText("Carregando pacientes…")).not.toBeInTheDocument();
  expect(document.querySelector('section[aria-label="Lista completa de pacientes"] [aria-busy="true"]')).toBeNull();
  await userEvent.setup().click(screen.getByRole("tab", { name: "Todos os pacientes" }));
  await settled();
  expect(routing.list).toHaveBeenLastCalledWith({
    page: 2,
    pageSize: 100,
    registeredUnitId: unit,
    initial: "A",
    status: "all",
  });
  expect([...new URLSearchParams(routing.query).keys()].sort()).toEqual([
    "aba",
    "inicial",
    "pagina",
    "situacao",
    "tamanho",
    "unidade",
  ]);
  expect(
    routing.replace.mock.calls.every(
      ([url, options]) => !url.includes("PessoaSintetica") && !url.includes("cpf") && options.scroll === false,
    ),
  ).toBe(true);
  expect(screen.getByLabelText("Unidade do cadastro")).toHaveValue(unit);
  expect(screen.getByLabelText("Situação")).toHaveValue("all");
  expect(screen.getByLabelText("Por página")).toHaveValue("100");
  expect(screen.getByRole("button", { name: "A" })).toHaveAttribute("aria-pressed", "true");
});

it.each([
  "pagina=0",
  "pagina=100001",
  "pagina=abc",
  "pagina=1.5",
  "tamanho=30",
  "inicial=Á",
  "situacao=outro",
  "aba=desconhecida",
  "unidade=00000000-0000-4000-8000-000000000000",
  "unidade=NomeSintetico",
])("normaliza valor inválido: %s", async (invalid) => {
  routing.query = invalid;
  mount();
  await settled();
  expect(routing.list).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      page: 1,
      pageSize: 50,
      status: "active",
      initial: undefined,
      registeredUnitId: undefined,
    }),
  );
  expect(routing.query).toBe("aba=todos&pagina=1&tamanho=50&situacao=active");
});

it("vazio filtrado oferece Limpar filtros e restaura todos os padrões em um pedido", async () => {
  routing.query = "pagina=2&tamanho=100&inicial=Z&situacao=inactive";
  mount();
  expect(await screen.findByText("Nenhum paciente com estes filtros")).toBeVisible();
  await userEvent.setup().click(screen.getByRole("button", { name: "Limpar filtros" }));
  await settled();
  expect(routing.list).toHaveBeenCalledTimes(2);
  expect(routing.list).toHaveBeenLastCalledWith(
    expect.objectContaining({
      page: 1,
      pageSize: 50,
      status: "active",
      initial: undefined,
      registeredUnitId: undefined,
    }),
  );
  expect(screen.queryByText("com estes filtros")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Todas" })).toHaveAttribute("aria-pressed", "true");
});

it("vazio sem filtros anuncia nenhum paciente cadastrado e uma página", async () => {
  getPatientStore().people.length = 0;
  mount();
  expect(await screen.findByText("Nenhum paciente cadastrado")).toBeVisible();
  expect(screen.getByText("Página 1 de 1")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Limpar filtros" })).not.toBeInTheDocument();
});

it("429 mostra a espera e só repete a consulta após Tentar novamente", async () => {
  patientMockControls.limits.searchesPerHour = 0;
  mount();
  expect(await screen.findByRole("alert")).toHaveTextContent(/Liberação em/);
  expect(routing.list).toHaveBeenCalledTimes(1);
  patientMockControls.limits.searchesPerHour = 300;
  await userEvent.setup().click(screen.getByRole("button", { name: "Tentar novamente" }));
  await settled();
  expect(screen.getByRole("table")).toBeVisible();
  expect(routing.list).toHaveBeenCalledTimes(2);
});

it("403 usa PatientError e mantém a ação de tentar novamente", async () => {
  routing.list.mockRejectedValue(new ProblemError(problemFromCode("access.forbidden")));
  mount();
  expect(await screen.findByText("Você não tem acesso a esta área")).toBeVisible();
  expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeVisible();
});

it("mantém total durante carregamento e descarta sucesso e erro de pedidos antigos", async () => {
  const initial = await createPatientsMock(getMockSession()).list({});
  const old = deferred<C.PatientPage>();
  const latest = deferred<C.PatientPage>();
  routing.list.mockResolvedValueOnce(initial).mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
  mount();
  await settled();
  navigate("inicial=A");
  expect(screen.getByText("Carregando pacientes…").parentElement).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("heading", { name: new RegExp(`${initial.total} pacientes`) })).toBeVisible();
  navigate("inicial=B");
  await act(async () => latest.resolve({ ...initial, total: 1, items: initial.items.slice(0, 1) }));
  expect(screen.getByRole("heading", { name: "1 paciente com estes filtros" })).toBeVisible();
  await act(async () => old.reject(new Error("Resposta antiga")));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  const older = deferred<C.PatientPage>();
  routing.list.mockReturnValueOnce(older.promise).mockResolvedValueOnce({ ...initial, total: 2 });
  navigate("inicial=C");
  navigate("inicial=D");
  await settled();
  await act(async () => older.resolve({ ...initial, total: 999 }));
  expect(screen.getByRole("heading", { name: "2 pacientes com estes filtros" })).toBeVisible();
});

it("omite a unidade da tabela, mantém o filtro, os selos e as abas por teclado", async () => {
  const data = await createPatientsMock(getMockSession()).list({});
  data.items = [
    {
      ...data.items[0]!,
      birthDate: "2019-03-12",
      age: 7,
      isMinor: true,
      cpfHint: null,
      status: "inactive",
      hasPendingIssues: true,
      registeredUnitName: "Unidade Sintética do Cadastro",
    },
  ];
  routing.list.mockResolvedValue(data);
  mount();
  await settled();
  const table = within(screen.getByRole("table"));
  expect(table.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
    "Nome",
    "Nascimento",
    "CPF",
    "Situação",
    "Pendências",
  ]);
  expect(table.getAllByRole("cell")).toHaveLength(5);
  expect(table.queryByText("Unidade do cadastro")).not.toBeInTheDocument();
  expect(table.queryByText("Unidade Sintética do Cadastro")).not.toBeInTheDocument();
  expect(screen.getByText("12/03/2019 · 7 anos")).toBeVisible();
  for (const label of ["Menor", "Sem CPF", "Inativo"]) expect(screen.getByText(label)).toBeVisible();
  expect(within(screen.getByRole("table")).getByText("Pendências", { selector: '[data-slot="badge"]' })).toBeVisible();
  for (const label of ["Unidade do cadastro", "Situação", "Por página"])
    expect(screen.getByRole("combobox", { name: label })).toBeVisible();
  expect(within(screen.getByRole("group", { name: "Inicial" })).getAllByRole("button")).toHaveLength(27);
  act(() => screen.getByRole("tab", { name: "Todos os pacientes" }).focus());
  await userEvent.setup().keyboard("{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Buscar" })).toHaveFocus();
  expect(screen.getByRole("tab", { name: "Buscar" })).toHaveAttribute("aria-selected", "true");
});

it("validação da unidade associa a mensagem ao filtro e permite corrigir", async () => {
  const unit = getMockSession().units[0]!.id;
  routing.query = `unidade=${unit}`;
  routing.list.mockRejectedValueOnce(
    new ProblemError(
      problemFromCode("validation_failed", {
        errors: [{ path: "registeredUnitId", message: "Unidade não encontrada" }],
      }),
    ),
  );
  mount();
  await settled();
  const select = screen.getByRole("combobox", { name: /Unidade do cadastro/ });
  expect(select).toHaveAttribute("aria-invalid", "true");
  expect(select).toHaveAccessibleDescription("Unidade não encontrada");
  await userEvent.setup().selectOptions(select, "");
  await settled();
  expect(select).toHaveAttribute("aria-invalid", "false");
  expect(screen.getByRole("table")).toBeVisible();
});

it("restaura a mesma página ao voltar de um cadastro", async () => {
  routing.query = "pagina=2&tamanho=25&situacao=all";
  const mounted = mount();
  await settled();
  const names = within(screen.getByRole("table"))
    .getAllByRole("link")
    .map((link) => link.textContent);
  const saved = routing.query;
  mounted.unmount();
  mount();
  await settled();
  expect(routing.query).toBe(saved);
  expect(screen.getByText("Página 2 de 2")).toBeVisible();
  expect(
    within(screen.getByRole("table"))
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(names);
  expect(routing.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 25, status: "all" }));
});

it("patients.list permite a lista mesmo sem patients.read", async () => {
  const session = getMockSession();
  session.permissions = ["patients.list"];
  render(
    <SessionProvider session={session}>
      <PatientsPage />
    </SessionProvider>,
  );
  await settled();
  expect(screen.getByRole("table")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Novo cadastro" })).not.toBeInTheDocument();
});

it("nascimento ausente usa travessão e CPF mantém somente a dica recebida", async () => {
  const data = await createPatientsMock(getMockSession()).list({});
  data.items = [{ ...data.items[0]!, birthDate: null, age: null, isMinor: false, cpfHint: "•••.•••.•••-34" }];
  routing.list.mockResolvedValue(data);
  mount();
  await settled();
  const row = within(screen.getByRole("table")).getAllByRole("row")[1]!;
  const cells = within(row).getAllByRole("cell");
  expect(cells[1]).toHaveTextContent("—");
  expect(cells[2]).toHaveTextContent("•••.•••.•••-34");
  expect(within(row).queryByText("Menor")).not.toBeInTheDocument();
});
