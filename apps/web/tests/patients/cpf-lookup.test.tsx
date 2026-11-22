import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { PatientForm } from "@/features/patients/form";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { createPatientsMock } from "@/mocks/patients/data";
import { generatedCpf, patientId, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

const spies = vi.hoisted(() => ({ lookup: vi.fn(), push: vi.fn(), duplicateCheck: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: spies.push }) }));
vi.mock("@/features/patients/data", async () => {
  const { createPatientsMock } = await import("@/mocks/patients/data");
  return {
    createPatientsData: (session: C.SessionContext) => {
      const api = createPatientsMock(session);
      return {
        ...api,
        cpfLookup: (input: C.PatientCpfLookupRequest) => spies.lookup(input) ?? api.cpfLookup(input),
        duplicateCheck: (input: C.PatientDuplicateCheckRequest) => {
          spies.duplicateCheck(input);
          return api.duplicateCheck(input);
        },
      };
    },
  };
});

beforeAll(installBrowserMocks);
beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  vi.clearAllMocks();
  spies.lookup.mockReset();
});
const mount = (patient?: C.Patient) =>
  render(
    <SessionProvider session={getMockSession()}>
      <PatientForm patient={patient} />
    </SessionProvider>,
  );
const section = () => screen.getByRole("region", { name: "Comece pelo CPF" });
const button = () => screen.getByRole("button", { name: "Buscar dados do CPF" });
function fillQuery(cpf = generatedCpf(100), birthDate = "1992-02-02") {
  fireEvent.change(within(section()).getByLabelText(/^CPF/), { target: { value: cpf } });
  fireEvent.change(within(section()).getByLabelText(/^Data de nascimento/), { target: { value: birthDate } });
}
const answer: C.PatientCpfLookupResult = {
  matched: true,
  fullName: "Ana Teste Simulado",
  socialName: "Ana Exemplo",
  situation: "regular",
  source: "simulated",
};

it("começa com CPF e nascimento só na criação e preserva a ordem na edição", async () => {
  const view = mount();
  const fields = view.container.querySelectorAll("input, select");
  expect(fields[0]).toHaveAttribute("name", "cpf");
  expect(fields[1]).toHaveAttribute("name", "birthDate");
  expect(screen.getAllByLabelText(/^Data de nascimento/)).toHaveLength(1);
  expect(view.container.querySelector("section")).toBe(section());
  view.unmount();
  const patient = await createPatientsMock(getMockSession()).get(patientId(1));
  const edit = mount(patient);
  expect(screen.queryByRole("region", { name: "Comece pelo CPF" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Buscar dados do CPF" })).not.toBeInTheDocument();
  const names = [...edit.container.querySelectorAll("input")].map((field) => field.name);
  expect(names.slice(0, 3)).toEqual(["fullName", "socialName", "birthDate"]);
  expect(names.indexOf("cpf")).toBeGreaterThan(names.indexOf("motherName"));
  expect(spies.lookup).not.toHaveBeenCalled();
});

it("valida os dígitos e a data pelo contrato, sem consultar ao digitar ou sair dos campos", async () => {
  mount();
  const user = userEvent.setup();
  expect(button()).toBeDisabled();
  await user.type(screen.getByLabelText(/^CPF/), generatedCpf(100));
  await user.tab();
  expect(button()).toBeDisabled();
  fillQuery("11111111111");
  expect(button()).toBeDisabled();
  const cpf = generatedCpf(100);
  fillQuery(cpf.slice(0, -1) + ((Number(cpf.at(-1)) + 1) % 10));
  expect(button()).toBeDisabled();
  fillQuery();
  await user.click(screen.getByLabelText(/^Nome civil/));
  expect(button()).toBeEnabled();
  expect(spies.lookup).not.toHaveBeenCalled();
  expect(spies.duplicateCheck).not.toHaveBeenCalled();
  await user.click(button());
  await screen.findByText("Situação do CPF na Receita: Regular.");
  expect(spies.lookup).toHaveBeenCalledExactlyOnceWith({ cpf, birthDate: "1992-02-02" });
  expect(screen.getByLabelText(/^Nome civil/)).not.toHaveValue("");
});

it("preenche nomes civil e social e anuncia a simulação", async () => {
  spies.lookup.mockResolvedValue(answer);
  mount();
  fillQuery();
  await userEvent.click(button());
  await waitFor(() => expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(answer.fullName));
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue(answer.socialName);
  expect(screen.getByText("Consulta simulada (ambiente de testes, dados fictícios).")).toBeVisible();
  expect(spies.duplicateCheck).not.toHaveBeenCalled();
});

it.each(["Manter o meu", "Substituir"])("pede confirmação antes de substituir e respeita %s", async (choice) => {
  spies.lookup.mockResolvedValue(answer);
  mount();
  fillQuery();
  fireEvent.change(screen.getByLabelText(/^Nome civil/), { target: { value: "Pessoa Digitada" } });
  fireEvent.change(screen.getByLabelText(/^Nome social/), { target: { value: "Nome Escolhido" } });
  const user = userEvent.setup();
  await user.click(button());
  const dialog = await screen.findByRole("dialog", { name: "Substituir o nome digitado pelo nome da consulta?" });
  expect(within(dialog).getByText(`Nome civil da consulta: ${answer.fullName}`)).toBeVisible();
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Digitada");
  expect(within(dialog).getByRole("button", { name: "Manter o meu" })).toHaveFocus();
  if (choice === "Substituir") await user.tab();
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(
    choice === "Substituir" ? answer.fullName : "Pessoa Digitada",
  );
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue(
    choice === "Substituir" ? answer.socialName : "Nome Escolhido",
  );
  expect(button()).toHaveFocus();
});

it("protege também um nome social digitado quando o nome civil está vazio", async () => {
  spies.lookup.mockResolvedValue(answer);
  mount();
  fillQuery();
  fireEvent.change(screen.getByLabelText(/^Nome social/), { target: { value: "Nome Escolhido" } });
  await userEvent.click(button());
  await screen.findByRole("dialog");
  await userEvent.keyboard("{Escape}");
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue("Nome Escolhido");
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("");
});

it("não apaga o nome social quando a consulta não o retorna", async () => {
  spies.lookup.mockResolvedValue({ ...answer, socialName: null });
  mount();
  fillQuery();
  fireEvent.change(screen.getByLabelText(/^Nome social/), { target: { value: "Nome Escolhido" } });
  await userEvent.click(button());
  await waitFor(() => expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(answer.fullName));
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue("Nome Escolhido");
});

it("exibe o aviso de CPF suspenso", async () => {
  mount();
  fillQuery("00000000191"); // Dígitos sintéticos calculados localmente.
  await userEvent.click(button());
  expect(
    await screen.findByText("Situação do CPF na Receita: Suspensa. Confira os documentos da pessoa."),
  ).toBeVisible();
  expect(screen.getByLabelText(/^Nome civil/)).not.toHaveValue("");
});

it("não altera os nomes quando CPF e nascimento não conferem", async () => {
  mount();
  fillQuery(generatedCpf(100), "1992-01-01");
  fireEvent.change(screen.getByLabelText(/^Nome civil/), { target: { value: "Pessoa Digitada" } });
  await userEvent.click(button());
  expect(
    await screen.findByText("O CPF e a data de nascimento não conferem. Confira os dois ou preencha à mão."),
  ).toBeVisible();
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Digitada");
});

it.each(["patient.cpf_lookup_unavailable", "patient.usage_limit_reached"] as const)(
  "mostra o detail de %s no topo e permite salvar à mão com a checagem de duplicidade",
  async (code) => {
    const detail = "Consulta indisponível para este teste. Preencha o cadastro à mão.";
    spies.lookup.mockRejectedValue(new ProblemError(problemFromCode(code, { detail })));
    mount();
    fillQuery();
    const user = userEvent.setup();
    await user.click(button());
    const alert = await within(section()).findByRole("alert");
    expect(alert).toHaveTextContent(detail);
    expect(
      alert.compareDocumentPosition(screen.getByLabelText(/^CPF/)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.type(screen.getByLabelText(/^Nome civil/), "Pessoa Digitada");
    await user.selectOptions(screen.getByLabelText(/^Sexo/), "not_informed");
    await user.click(screen.getByRole("button", { name: "Adicionar telefone" }));
    await user.type(screen.getByLabelText(/^Telefone 1 \*/), "82999998888");
    await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    await waitFor(() => expect(spies.push).toHaveBeenCalled());
    expect(spies.duplicateCheck).toHaveBeenCalledOnce();
  },
);

it.each(["cpf", "birthDate"])("limpa o resultado quando %s muda, sem nova consulta", async (name) => {
  mount();
  fillQuery();
  await userEvent.click(button());
  await screen.findByText("Situação do CPF na Receita: Regular.");
  const field = name === "cpf" ? screen.getByLabelText(/^CPF/) : screen.getByLabelText(/^Data de nascimento/);
  fireEvent.change(field, { target: { value: name === "cpf" ? generatedCpf(101) : "1992-02-03" } });
  expect(screen.queryByText(/Situação do CPF na Receita/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Consulta simulada/)).not.toBeInTheDocument();
  expect(spies.lookup).toHaveBeenCalledOnce();
});

it("mostra carregamento, impede clique repetido e descarta resposta atrasada após mudar e restaurar a data", async () => {
  let resolve!: (value: C.PatientCpfLookupResult) => void;
  spies.lookup.mockReturnValue(
    new Promise<C.PatientCpfLookupResult>((done) => {
      resolve = done;
    }),
  );
  mount();
  fillQuery();
  await userEvent.click(button());
  const loading = screen.getByRole("button", { name: "Buscando dados do CPF…" });
  expect(loading).toBeDisabled();
  expect(loading).toHaveAttribute("aria-busy", "true");
  await userEvent.click(loading);
  fillQuery(generatedCpf(100), "1992-02-03");
  fillQuery();
  await act(async () => resolve(answer));
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("");
  expect(screen.queryByText(/Consulta simulada/)).not.toBeInTheDocument();
  expect(spies.lookup).toHaveBeenCalledOnce();
  expect(button()).toBeEnabled();
});

it("oculta a consulta para menor ainda sem CPF e para estrangeiro sem CPF", async () => {
  mount();
  fillQuery(generatedCpf(100), "2020-02-02");
  await userEvent.click(within(section()).getByLabelText("Ainda sem CPF"));
  expect(within(section()).queryByLabelText(/^CPF/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Buscar dados do CPF" })).not.toBeInTheDocument();
  await userEvent.click(within(section()).getByLabelText("Ainda sem CPF"));
  expect(button()).toBeDisabled();
  fillQuery();
  await userEvent.click(screen.getAllByLabelText("Estrangeiro sem CPF")[0]!);
  expect(screen.queryByRole("button", { name: "Buscar dados do CPF" })).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Número do documento/)).toBeVisible();
  expect(spies.lookup).not.toHaveBeenCalled();
});
