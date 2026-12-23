// ADR-0073: a lista nova de Pacientes. O caminho no navegador está em e2e/pacientes-lista.spec.ts; aqui ficam as pausas da
// digitação, a memória da volta, a chave por unidade e o que cada linha diz.
import { StrictMode, useSyncExternalStore } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { forgetList, listHref, recallList, rememberList, rememberPlace } from "@/features/patients/directory/memory";
import { PatientsEntry } from "@/features/patients/directory/page";
import { PatientListProvider, usePatientsHref } from "@/features/patients/directory/rollout";
import { patientListUnits } from "@/features/patients/directory/units";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { createPatientsMock } from "@/mocks/patients/data";
import { generatedCpf, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

const calls = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  push: vi.fn(),
  directory: vi.fn<(input: C.PatientDirectoryRequest) => Promise<C.PatientDirectoryPage>>(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: calls.push, replace: vi.fn(), refresh: vi.fn() }),
  // Como no Next: o `replaceState` do navegador chega ao `useSearchParams`.
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (listener) => {
          calls.listeners.add(listener);
          return () => calls.listeners.delete(listener);
        },
        () => window.location.search,
      ),
    ),
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
vi.mock("@/features/patients/data", async () => {
  const { createPatientsMock } = await import("@/mocks/patients/data");
  return {
    createPatientsData: (session: C.SessionContext) => ({
      ...createPatientsMock(session),
      directory: (input: C.PatientDirectoryRequest) => calls.directory(input),
    }),
  };
});

const replaceState = window.history.replaceState.bind(window.history);
beforeAll(() => {
  installBrowserMocks();
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  window.history.replaceState = (...args) => {
    replaceState(...args);
    calls.listeners.forEach((listener) => listener());
  };
});
beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  forgetList();
  replaceState(null, "", "/pacientes");
  calls.push.mockReset();
  calls.directory.mockReset().mockImplementation(createPatientsMock(getMockSession()).directory);
});
afterEach(() => vi.useRealTimers());

const go = (address: string) => act(() => window.history.replaceState(null, "", address));
function mount(profile: MockProfile = "admin", units?: readonly string[]) {
  const session = getMockSession(profile);
  return render(
    <StrictMode>
      <SessionProvider session={session}>
        <PatientListProvider units={units ?? session.units.map((u) => u.id)}>
          <PatientsEntry />
        </PatientListProvider>
      </SessionProvider>
    </StrictMode>,
  );
}
const field = () => screen.getByRole("textbox", { name: "Buscar paciente" });
const total = () => within(screen.getByRole("heading", { level: 1 }).parentElement!).getByRole("status");
const asked = () => calls.directory.mock.calls.map(([input]) => input.query);
const item = (rest: Partial<C.PatientDirectoryItem> = {}): C.PatientDirectoryItem => ({
  id: crypto.randomUUID(),
  displayName: "Pessoa Exemplo",
  birthDate: "1990-05-10",
  age: 36,
  isMinor: false,
  isPatient: true,
  cpfHint: null,
  registeredUnitName: "Ponta Verde",
  status: "active",
  hasPendingIssues: false,
  pendingIssues: [],
  pendingIssuesChecked: true,
  guardianMatch: null,
  ...rest,
});
const page = (items: C.PatientDirectoryItem[], rest: Partial<C.PatientDirectoryPage> = {}) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 50,
  truncated: false,
  ...rest,
});

describe("a chave por unidade", () => {
  it("lê os ids, aceita `*` e, sem valor, não liga nenhuma", () => {
    const session = getMockSession("admin");
    const first = session.units[0]!.id;
    vi.stubEnv("PATIENTS_LIST_REDESIGN_UNITS", "");
    expect(patientListUnits(session)).toEqual([]);
    vi.stubEnv("PATIENTS_LIST_REDESIGN_UNITS", ` ${first} , 99999999-9999-4999-8999-999999999999`);
    expect(patientListUnits(session)).toEqual([first]);
    vi.stubEnv("PATIENTS_LIST_REDESIGN_UNITS", "*");
    expect(patientListUnits(session)).toEqual(session.units.map((u) => u.id));
    vi.unstubAllEnvs();
  });

  it("desligada na unidade ativa, fica a tela anterior, sem pedir a lista nova", async () => {
    mount("admin", []);
    expect(screen.getByRole("tab", { name: "Todos os pacientes" })).toBeVisible();
    expect(calls.directory).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("Carregando pacientes…")).not.toBeInTheDocument());
  });
});

describe("a digitação", () => {
  async function ready() {
    mount();
    await waitFor(() => expect(total()).toHaveTextContent(/\d+ pacientes/));
    calls.directory.mockClear();
    vi.useFakeTimers();
  }
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const type = (value: string) => fireEvent.change(field(), { target: { value } });

  it("espera 300 ms de pausa, busca uma vez e volta à lista na hora quando o campo é limpo", async () => {
    await ready();
    type("cla");
    await wait(200);
    type("clara");
    await wait(299);
    expect(asked()).toEqual([]);
    await wait(1);
    expect(asked()).toEqual(["clara"]);
    fireEvent.click(screen.getByRole("button", { name: "Limpar busca" }));
    await wait(0);
    expect(asked()).toEqual(["clara", undefined]);
  });

  it("Enter busca na hora, e a pausa não repete o pedido", async () => {
    await ready();
    type("clara");
    fireEvent.keyDown(field(), { key: "Enter" });
    await wait(1000);
    expect(asked()).toEqual(["clara"]);
  });

  it("um número que pode estar pela metade espera mais; o CPF completo, não", async () => {
    await ready();
    const cpf = generatedCpf(1);
    type("8233334444");
    await wait(1100);
    expect(asked()).toEqual([]);
    await wait(100);
    expect(asked()).toEqual(["8233334444"]);
    type(cpf);
    await wait(300);
    expect(asked()).toEqual(["8233334444", cpf]);
  });

  it("mudar um filtro antes da pausa leva o termo junto, num pedido só", async () => {
    await ready();
    type("clara");
    fireEvent.change(screen.getAllByLabelText("Situação")[0]!, { target: { value: "all" } });
    await wait(1000);
    expect(calls.directory.mock.calls).toEqual([[expect.objectContaining({ query: "clara", status: "all", page: 1 })]]);
  });
});

describe("o que a tela diz", () => {
  it("diferencia sem pendências, não informado, uma e várias; e diz por quem a pessoa veio", async () => {
    const issue = (code: C.PatientPendingIssueCode) => ({ code, label: C.PATIENT_PENDING_ISSUE_LABELS[code] });
    calls.directory.mockResolvedValue(
      page([
        item({ displayName: "Um Exemplo" }),
        item({ displayName: "Dois Exemplo", status: "inactive", isMinor: true, pendingIssuesChecked: false }),
        item({ displayName: "Três Exemplo", hasPendingIssues: true, pendingIssues: [issue("phone_missing")] }),
        item({
          displayName: "Quatro Exemplo",
          hasPendingIssues: true,
          pendingIssues: [issue("cpf_missing"), issue("sex_missing")],
          guardianMatch: { source: "mother_on_record", displayName: "Mãe Exemplo" },
        }),
        item({
          displayName: "Cinco Exemplo",
          birthDate: null,
          age: null,
          isPatient: false,
          guardianMatch: { source: "guardian", displayName: "Tutor Exemplo", relationship: "tutor", isLegal: true },
        }),
      ]),
    );
    mount();
    const row = async (name: string) => (await screen.findByRole("link", { name })).closest("tr")!;
    expect(await row("Um Exemplo")).toHaveTextContent("Sem pendências");
    expect(await row("Dois Exemplo")).toHaveTextContent("Não informado");
    expect(await row("Três Exemplo")).toHaveTextContent("Sem telefone");
    expect(await row("Quatro Exemplo")).toHaveTextContent("Mãe escrita na ficha: Mãe Exemplo");
    expect(await row("Cinco Exemplo")).toHaveTextContent(
      `Encontrado pelo responsável: Tutor Exemplo (${C.GUARDIAN_RELATIONSHIP_LABELS.tutor.toLowerCase()})`,
    );
    expect(await row("Cinco Exemplo")).toHaveTextContent("Responsável / pagador");
    await userEvent.click(within(await row("Quatro Exemplo")).getByRole("button", { name: /^2 pendências/ }));
    const details = screen.getByRole("dialog", { name: "Pendências do cadastro" });
    expect(
      within(details)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([C.PATIENT_PENDING_ISSUE_LABELS.cpf_missing, C.PATIENT_PENDING_ISSUE_LABELS.sex_missing]);
  });

  it("o limite de buscas aparece como limite, com a hora de liberação, e o termo fica no campo", async () => {
    mount();
    await waitFor(() => expect(total()).toHaveTextContent(/pacientes/));
    calls.directory.mockRejectedValue(
      new ProblemError({ ...problemFromCode("patient.usage_limit_reached"), retryAfterSeconds: 600 }),
    );
    await userEvent.type(field(), "clara{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Liberação em/);
    expect(field()).toHaveValue("clara");
    expect(screen.queryByText(/Nenhum paciente/)).not.toBeInTheDocument();
    expect(total()).toBeEmptyDOMElement();
  });

  it("não diz que não há ninguém antes da resposta, nem quando só a página ficou vazia", async () => {
    calls.directory.mockResolvedValue(page([]));
    mount();
    expect(await screen.findByText("Nenhum paciente cadastrado")).toBeVisible();
    let answer!: (page: C.PatientDirectoryPage) => void;
    calls.directory.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await userEvent.type(field(), "clara{Enter}");
    expect(screen.queryByText(/Nenhum paciente/)).not.toBeInTheDocument();
    expect(total()).toHaveTextContent("Buscando…");
    await act(async () => answer(page([], { total: 60, page: 3, pageSize: 25 })));
    expect(screen.getByText("Esta página ficou vazia")).toBeVisible();
    expect(screen.queryByText(/Nenhum paciente/)).not.toBeInTheDocument();
    calls.directory.mockResolvedValue(page([item({ displayName: "Clara Exemplo" })]));
    await userEvent.click(screen.getByRole("button", { name: "Ir para a primeira página" }));
    expect(calls.directory).toHaveBeenLastCalledWith(expect.objectContaining({ query: "clara", page: 1 }));
  });

  it("a recepção vê os últimos abertos, filtra ali mesmo e é avisada quando a busca passa de 50", async () => {
    const session = getMockSession("recepcao");
    const api = createPatientsMock(session);
    const family = (await api.search({ query: "Família" })).items;
    for (const person of family.slice(0, 3)) await api.get(person.id);
    calls.directory.mockResolvedValue(page([item()], { truncated: true }));
    mount("recepcao");
    expect(await screen.findByRole("heading", { name: "Últimos cadastros abertos" })).toBeVisible();
    expect(screen.getAllByRole("link", { name: /Família/ })).toHaveLength(3);
    expect(calls.directory).not.toHaveBeenCalled();
    const initial = family[0]!.displayName[0]!;
    await userEvent.click(screen.getByRole("button", { name: "Inicial · Todas" }));
    await userEvent.click(screen.getByRole("button", { name: initial }));
    for (const link of screen.getAllByRole("link", { name: /Família/ })) expect(link.textContent).toMatch(`${initial}`);
    expect(calls.directory).not.toHaveBeenCalled();
    await userEvent.type(field(), "pessoa{Enter}");
    expect(await screen.findByText(/Mostrando os 50 primeiros/)).toBeVisible();
    expect(total()).toHaveTextContent(/^Mais de /);
    expect(screen.queryByRole("navigation", { name: "Paginação da tabela" })).not.toBeInTheDocument();
  });
});

describe("a volta da ficha", () => {
  const admin = getMockSession("admin");
  const address = "aba=todos&pagina=2&tamanho=25&situacao=active";

  it("a memória vale para o mesmo usuário, a mesma unidade e o mesmo endereço, e some ao sair", () => {
    rememberList(admin, { params: address, search: "exemplo", page: page([item()]) });
    rememberPlace("p1");
    expect(recallList(admin, address)).toMatchObject({ search: "exemplo", place: { id: "p1" } });
    expect(recallList(admin, "")).toBeUndefined();
    const other = admin.units.find((u) => u.id !== admin.activeUnitId)!.id;
    for (const session of [
      { ...admin, user: { ...admin.user, id: crypto.randomUUID() } },
      { ...admin, activeUnitId: other },
      { ...admin, permissions: admin.permissions.slice(1) },
    ]) {
      expect(recallList(session, address)).toBeUndefined();
      expect(listHref(session)).toBe("/pacientes");
    }
    expect(listHref(admin)).toBe(`/pacientes?${address}`);
    // Outra busca, outro ponto da lista.
    rememberList(admin, { params: address, search: "outra" });
    expect(recallList(admin, address)?.place).toBeUndefined();
    // Sair da área logada desmonta o provedor.
    const { unmount } = render(
      <SessionProvider session={admin}>
        <PatientListProvider units={[]}>{null}</PatientListProvider>
      </SessionProvider>,
    );
    rememberList(admin, { params: address, search: "exemplo" });
    unmount();
    expect(recallList(admin, address)).toBeUndefined();
  });

  it("mostra na hora a página de antes, confere em segundo plano e, se falhar, avisa sem apagar", async () => {
    const people = [item({ displayName: "Alfa Exemplo" }), item({ displayName: "Beta Exemplo" })];
    const before = page(people, { total: 27, page: 2, pageSize: 25 });
    replaceState(null, "", `/pacientes?${address}`);
    rememberList(admin, { params: address, search: "exemplo", page: before });
    rememberPlace(people[1]!.id);
    calls.directory.mockRejectedValue(new ProblemError(problemFromCode("internal_error")));
    mount();
    expect(field()).toHaveValue("exemplo");
    expect(screen.getByRole("link", { name: "Beta Exemplo" })).toHaveFocus();
    expect(total()).toHaveTextContent("27 pacientes encontrados");
    expect(await screen.findByText(/Não foi possível atualizar a lista/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Alfa Exemplo" })).toBeVisible();
    calls.directory.mockResolvedValue({ ...before, total: 26, items: [people[1]!] });
    await userEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Alfa Exemplo" })).not.toBeInTheDocument());
    expect(calls.directory).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "exemplo", page: 2, pageSize: 25 }),
    );
  });

  it("da busca avançada volta à busca de agora, sem mostrar a lista guardada de outra", async () => {
    replaceState(null, "", `/pacientes?${address}`);
    rememberList(admin, { params: address, search: "exemplo", page: page([item({ displayName: "Alfa Exemplo" })]) });
    calls.directory.mockResolvedValue(page([item({ displayName: "Clara Exemplo" })]));
    mount();
    await userEvent.clear(field());
    await userEvent.type(field(), "clara{Enter}");
    await screen.findByRole("link", { name: "Clara Exemplo" });
    calls.directory.mockReturnValue(new Promise(() => {}));
    go("/pacientes?aba=buscar&pagina=1&tamanho=25&situacao=active");
    expect(await screen.findByRole("heading", { level: 1, name: "Busca avançada" })).toBeVisible();
    go("/pacientes?aba=todos&pagina=1&tamanho=25&situacao=active");
    expect(field()).toHaveValue("clara");
    expect(screen.queryByRole("link", { name: "Alfa Exemplo" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Clara Exemplo" })).toBeVisible();
  });

  it("o item do menu recomeça a lista, sem o termo nem a página", async () => {
    replaceState(null, "", `/pacientes?${address}`);
    mount();
    await userEvent.type(field(), "clara{Enter}");
    await waitFor(() => expect(asked()).toContain("clara"));
    go("/pacientes");
    await waitFor(() => expect(field()).toHaveValue(""));
    expect(window.location.search).toBe("?aba=todos&pagina=1&tamanho=50&situacao=active");
    await waitFor(() =>
      expect(calls.directory).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, pageSize: 50 })),
    );
    expect(calls.directory.mock.lastCall![0]).not.toHaveProperty("query");
  });

  it("o caminho Pacientes da ficha só muda com a lista nova ligada", () => {
    rememberList(admin, { params: address, search: "exemplo" });
    const Probe = () => <a href={usePatientsHref()}>volta</a>;
    const probe = (units: string[]) =>
      render(
        <SessionProvider session={admin}>
          <PatientListProvider units={units}>
            <Probe />
          </PatientListProvider>
        </SessionProvider>,
      );
    probe([admin.activeUnitId]);
    expect(screen.getByText("volta")).toHaveAttribute("href", `/pacientes?${address}`);
    cleanup();
    rememberList(admin, { params: address, search: "exemplo" });
    probe([]);
    expect(screen.getByText("volta")).toHaveAttribute("href", "/pacientes");
  });
});
