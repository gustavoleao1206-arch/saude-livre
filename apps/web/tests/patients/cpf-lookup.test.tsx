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

const spies = vi.hoisted(() => ({ lookup: vi.fn(), push: vi.fn(), duplicateCheck: vi.fn(), create: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: spies.push }) }));
vi.mock("@/features/patients/data", async () => {
  const { createPatientsMock } = await import("@/mocks/patients/data");
  return {
    createPatientsData: (session: C.SessionContext) => {
      const api = createPatientsMock(session);
      return {
        ...api,
        cpfLookup: (input: C.PatientCpfLookupRequest) => spies.lookup(input) ?? api.cpfLookup(input),
        create: (input: C.PatientCreateRequest) => {
          spies.create(input);
          return api.create(input);
        },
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
function fillQuery(cpf = generatedCpf(100), birthDate = "") {
  fireEvent.change(within(section()).getByLabelText(/^CPF/), { target: { value: cpf } });
  fireEvent.change(within(section()).getByLabelText(/^Data de nascimento/), { target: { value: birthDate } });
}
const answer: C.PatientCpfLookupResult = {
  matched: true,
  fullName: "Ana Teste Simulado",
  socialName: null,
  birthDate: "1988-11-20",
  situation: null,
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

const success = "Nome e data de nascimento preenchidos pela consulta. Confira com o documento da pessoa.";
const missingDate = "Nome preenchido pela consulta. A data de nascimento não veio: preencha à mão.";
const kept = "Você manteve o que digitou. Confira com o documento da pessoa.";
const status = () => within(section()).getByRole("status");
const birthField = () => screen.getAllByLabelText(/^Data de nascimento/)[0]!;

it("exibe a ajuda e habilita só com CPF válido, sem consultar ao digitar ou sair dos campos", async () => {
  mount();
  expect(
    within(section()).getByText(
      "Digite o CPF e clique em Buscar dados do CPF. O nome e a data de nascimento vêm preenchidos, e você confere.",
    ),
  ).toBeVisible();
  const user = userEvent.setup();
  expect(button()).toBeDisabled();
  await user.type(screen.getByLabelText(/^CPF/), generatedCpf(100));
  await user.tab();
  expect(button()).toBeEnabled();
  expect(birthField()).toHaveValue("");
  fillQuery("11111111111");
  expect(button()).toBeDisabled();
  const cpf = generatedCpf(100);
  fillQuery(cpf.slice(0, -1) + ((Number(cpf.at(-1)) + 1) % 10));
  expect(button()).toBeDisabled();
  fillQuery(cpf.slice(0, -1));
  expect(button()).toBeDisabled();
  fillQuery(cpf);
  await user.click(screen.getByLabelText(/^Nome civil/));
  expect(button()).toBeEnabled();
  expect(spies.lookup).not.toHaveBeenCalled();
  expect(spies.duplicateCheck).not.toHaveBeenCalled();
});

it.each(["", "1988-11-20"])(
  "envia exatamente o CPF, com nascimento '%s', e preenche pela API fictícia",
  async (birthDate) => {
    mount();
    fillQuery("52998224725", birthDate);
    await userEvent.click(button());
    await waitFor(() => expect(status()).toHaveTextContent(success));
    expect(spies.lookup).toHaveBeenCalledExactlyOnceWith({ cpf: "52998224725" });
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Heitor Exemplo Souza");
    expect(birthField()).toHaveValue("1988-11-20");
    expect(screen.getByLabelText(/^Nome social/)).toHaveValue("");
    expect(status()).toHaveTextContent("Consulta simulada (ambiente de testes, dados fictícios).");
    expect(status()).not.toHaveTextContent("Situação do CPF");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(spies.duplicateCheck).not.toHaveBeenCalled();
  },
);

it.each(["", "1992-02-02"])("preserva a data '%s' quando ela não vem na resposta", async (birthDate) => {
  spies.lookup.mockResolvedValue({ ...answer, birthDate: null });
  mount();
  fillQuery(undefined, birthDate);
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(missingDate));
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(answer.fullName);
  expect(birthField()).toHaveValue(birthDate);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it.each(["Manter o que digitei", "Usar os dados da consulta"])(
  "confirma os nomes diferentes e respeita %s pelo teclado",
  async (choice) => {
    spies.lookup.mockResolvedValue({ ...answer, socialName: "Ana Exemplo" });
    mount();
    fillQuery();
    fireEvent.change(screen.getByLabelText(/^Nome civil/), { target: { value: "Pessoa Digitada" } });
    fireEvent.change(screen.getByLabelText(/^Nome social/), { target: { value: "Nome Escolhido" } });
    const user = userEvent.setup();
    await user.click(button());
    const dialog = await screen.findByRole("dialog", { name: "Usar os dados da consulta?" });
    expect(dialog).toHaveAccessibleDescription(
      "O que você digitou é diferente do que a consulta encontrou. Escolha o que fica no cadastro.",
    );
    expect(within(dialog).getByText("Nome civil digitado: Pessoa Digitada")).toBeVisible();
    expect(within(dialog).getByText(`Nome civil da consulta: ${answer.fullName}`)).toBeVisible();
    expect(within(dialog).getByText("Nome social digitado: Nome Escolhido")).toBeVisible();
    expect(within(dialog).getByText("Nome social da consulta: Ana Exemplo")).toBeVisible();
    expect(within(dialog).queryByText(/Data de nascimento/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Digitada");
    expect(birthField()).toHaveValue(answer.birthDate);
    expect(within(dialog).getByRole("button", { name: "Manter o que digitei" })).toHaveFocus();
    const replace = choice === "Usar os dados da consulta";
    if (replace) await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(replace ? answer.fullName : "Pessoa Digitada");
    expect(screen.getByLabelText(/^Nome social/)).toHaveValue(replace ? "Ana Exemplo" : "Nome Escolhido");
    expect(status()).toHaveTextContent(replace ? success : kept);
    await waitFor(() => expect(button()).toHaveFocus());
  },
);

it.each(["Manter o que digitei", "Usar os dados da consulta"])(
  "mostra datas em pt-BR e respeita %s",
  async (choice) => {
    spies.lookup.mockResolvedValue(answer);
    mount();
    fillQuery(undefined, "1992-02-02");
    await userEvent.click(button());
    const dialog = await screen.findByRole("dialog", { name: "Usar os dados da consulta?" });
    expect(within(dialog).getByText("Data de nascimento digitada: 02/02/1992")).toBeVisible();
    expect(within(dialog).getByText("Data de nascimento da consulta: 20/11/1988")).toBeVisible();
    expect(within(dialog).queryByText(/Nome civil/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(answer.fullName);
    expect(birthField()).toHaveValue("1992-02-02");
    expect(spies.lookup).toHaveBeenCalledExactlyOnceWith({ cpf: generatedCpf(100) });
    await userEvent.click(within(dialog).getByRole("button", { name: choice }));
    expect(birthField()).toHaveValue(choice === "Usar os dados da consulta" ? answer.birthDate : "1992-02-02");
    expect(status()).toHaveTextContent(choice === "Usar os dados da consulta" ? success : kept);
    await waitFor(() => expect(button()).toHaveFocus());
  },
);

it("troca todos os campos em conflito na mesma confirmação", async () => {
  spies.lookup.mockResolvedValue({ ...answer, socialName: "Ana Exemplo" });
  mount();
  fillQuery(undefined, "1992-02-02");
  fireEvent.change(screen.getByLabelText(/^Nome civil/), { target: { value: "Pessoa Digitada" } });
  fireEvent.change(screen.getByLabelText(/^Nome social/), { target: { value: "Nome Escolhido" } });
  await userEvent.click(button());
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "Usar os dados da consulta" }));
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(answer.fullName);
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue("Ana Exemplo");
  expect(birthField()).toHaveValue(answer.birthDate);
  expect(status()).toHaveTextContent(success);
});

it.each(["Escape", "Fechar"])("fechar com %s preserva o conflito e os campos já preenchidos", async (close) => {
  spies.lookup.mockResolvedValue({ ...answer, socialName: "Ana Exemplo" });
  mount();
  fillQuery();
  fireEvent.change(screen.getByLabelText(/^Nome social/), { target: { value: "Nome Escolhido" } });
  await userEvent.click(button());
  const dialog = await screen.findByRole("dialog");
  if (close === "Escape") await userEvent.keyboard("{Escape}");
  else await userEvent.click(within(dialog).getByRole("button", { name: "Fechar" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue("Nome Escolhido");
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(answer.fullName);
  expect(birthField()).toHaveValue(answer.birthDate);
  expect(status()).toHaveTextContent(kept);
  await waitFor(() => expect(button()).toHaveFocus());
});

it("compara sem espaços nas pontas e preenche a data sem diálogo para nomes iguais", async () => {
  spies.lookup.mockResolvedValue({ ...answer, fullName: ` ${answer.fullName} `, socialName: " Ana Exemplo " });
  mount();
  fillQuery();
  fireEvent.change(screen.getByLabelText(/^Nome civil/), { target: { value: `  ${answer.fullName}  ` } });
  fireEvent.change(screen.getByLabelText(/^Nome social/), { target: { value: "Ana Exemplo  " } });
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(success));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(answer.fullName);
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue("Ana Exemplo");
  expect(birthField()).toHaveValue(answer.birthDate);
});

it("não apaga campos que vêm nulos, inclusive o nome social da Assertiva", async () => {
  spies.lookup.mockResolvedValue({ ...answer, fullName: null, source: "assertiva" });
  mount();
  fillQuery();
  fireEvent.change(screen.getByLabelText(/^Nome civil/), { target: { value: "Pessoa Digitada" } });
  fireEvent.change(screen.getByLabelText(/^Nome social/), { target: { value: "Nome Escolhido" } });
  await userEvent.click(button());
  await waitFor(() => expect(birthField()).toHaveValue(answer.birthDate));
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Digitada");
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue("Nome Escolhido");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(status()).not.toHaveTextContent("Consulta simulada");
});

it("mantém o aviso de situação para outro fornecedor", async () => {
  spies.lookup.mockResolvedValue({ ...answer, situation: "suspended", source: "serpro" });
  mount();
  fillQuery();
  await userEvent.click(button());
  await waitFor(() =>
    expect(status()).toHaveTextContent("Situação do CPF na Receita: Suspensa. Confira os documentos da pessoa."),
  );
});

it("não altera campos quando o CPF não é encontrado pela API fictícia", async () => {
  mount();
  fillQuery("00000000191", "1992-02-02");
  fireEvent.change(screen.getByLabelText(/^Nome civil/), { target: { value: "Pessoa Digitada" } });
  fireEvent.change(screen.getByLabelText(/^Nome social/), { target: { value: "Nome Escolhido" } });
  await userEvent.click(button());
  await waitFor(() =>
    expect(status()).toHaveTextContent("CPF não encontrado na consulta. Confira o número ou preencha à mão."),
  );
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Digitada");
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue("Nome Escolhido");
  expect(birthField()).toHaveValue("1992-02-02");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("mostra o erro da API fictícia fora do ar e permite continuar à mão", async () => {
  mount();
  fillQuery("99900000188");
  await userEvent.click(button());
  const alert = await within(section()).findByRole("alert");
  expect(alert).toHaveTextContent("A consulta de CPF está indisponível agora. Preencha os dados à mão.");
  expect(alert).toHaveTextContent("Você pode continuar preenchendo o cadastro à mão.");
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("");
  expect(birthField()).toHaveValue("");
});

it.each(["patient.cpf_lookup_unavailable", "patient.usage_limit_reached"] as const)(
  "mostra o detail de %s no topo e permite salvar à mão com a checagem de duplicidade",
  async (code) => {
    const detail = "Consulta indisponível para este teste. Preencha o cadastro à mão.";
    spies.lookup.mockRejectedValue(new ProblemError(problemFromCode(code, { detail })));
    mount();
    fillQuery(undefined, "1992-02-02");
    const user = userEvent.setup();
    await user.click(button());
    const alert = await within(section()).findByRole("alert");
    expect(alert).toHaveTextContent(detail);
    expect(alert).toHaveTextContent("Você pode continuar preenchendo o cadastro à mão.");
    expect(
      alert.compareDocumentPosition(screen.getByLabelText(/^CPF/)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.type(screen.getByLabelText(/^Nome civil/), "Pessoa Digitada");
    await user.selectOptions(screen.getByLabelText(/^Sexo/), "not_informed");
    await user.type(screen.getByLabelText("Telefone"), "82999998888");
    await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    await waitFor(() => expect(spies.push).toHaveBeenCalled());
    expect(spies.duplicateCheck).toHaveBeenCalledOnce();
    expect(spies.create).toHaveBeenCalledOnce();
  },
);

it("mudar a data mantém o resultado, mas mudar o CPF o apaga, sem nova consulta", async () => {
  mount();
  fillQuery();
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(success));
  fireEvent.change(birthField(), { target: { value: "1992-02-03" } });
  expect(status()).toHaveTextContent(success);
  expect(status()).toHaveTextContent("Consulta simulada");
  fireEvent.change(screen.getByLabelText(/^CPF/), { target: { value: generatedCpf(101) } });
  expect(status()).toBeEmptyDOMElement();
  expect(spies.lookup).toHaveBeenCalledOnce();
});

it("mudar o CPF com o diálogo aberto o fecha sem trocar campos em conflito", async () => {
  spies.lookup.mockResolvedValue(answer);
  mount();
  fillQuery(undefined, "1992-02-02");
  fireEvent.change(screen.getByLabelText(/^Nome civil/), { target: { value: "Pessoa Digitada" } });
  await userEvent.click(button());
  await screen.findByRole("dialog");
  fireEvent.change(screen.getByLabelText(/^CPF/), { target: { value: generatedCpf(101) } });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Pessoa Digitada");
  expect(birthField()).toHaveValue("1992-02-02");
  expect(status()).toBeEmptyDOMElement();
});

it("mostra carregamento, impede clique repetido e descarta resposta após mudar e restaurar o CPF", async () => {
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
  fillQuery(generatedCpf(101));
  fillQuery();
  await act(async () => resolve(answer));
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("");
  expect(birthField()).toHaveValue("");
  expect(status()).toBeEmptyDOMElement();
  expect(spies.lookup).toHaveBeenCalledOnce();
  expect(button()).toBeEnabled();
});

it("editar a data durante a consulta não descarta a resposta e protege a edição", async () => {
  let resolve!: (value: C.PatientCpfLookupResult) => void;
  spies.lookup.mockReturnValue(
    new Promise<C.PatientCpfLookupResult>((done) => {
      resolve = done;
    }),
  );
  mount();
  fillQuery();
  await userEvent.click(button());
  await userEvent.click(birthField());
  fireEvent.change(birthField(), { target: { value: "1992-02-02" } });
  await act(async () => resolve(answer));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Data de nascimento digitada: 02/02/1992")).toBeVisible();
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(answer.fullName);
  expect(birthField()).toHaveValue("1992-02-02");
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(button()).toHaveFocus());
});

it("oculta CPF e botão para menor ainda sem CPF e para estrangeiro, mantendo a data", async () => {
  mount();
  fillQuery(generatedCpf(100), "2020-02-02");
  await userEvent.click(within(section()).getByLabelText("Ainda sem CPF"));
  expect(within(section()).queryByLabelText(/^CPF/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Buscar dados do CPF" })).not.toBeInTheDocument();
  expect(birthField()).toBeVisible();
  expect(birthField()).toHaveAttribute("aria-required", "true");
  await userEvent.click(within(section()).getByLabelText("Ainda sem CPF"));
  expect(button()).toBeDisabled();
  fillQuery(undefined, "1992-02-02");
  await userEvent.click(screen.getAllByLabelText("Estrangeiro sem CPF")[0]!);
  expect(screen.queryByRole("button", { name: "Buscar dados do CPF" })).not.toBeInTheDocument();
  expect(within(section()).queryByLabelText(/^CPF/)).not.toBeInTheDocument();
  expect(birthField()).toBeVisible();
  expect(screen.getByLabelText(/^Número do documento/)).toBeVisible();
  expect(spies.lookup).not.toHaveBeenCalled();
});

it.each(["Ainda sem CPF", "Estrangeiro sem CPF"])("descarta a resposta em andamento ao marcar %s", async (label) => {
  let resolve!: (value: C.PatientCpfLookupResult) => void;
  spies.lookup.mockReturnValue(
    new Promise<C.PatientCpfLookupResult>((done) => {
      resolve = done;
    }),
  );
  mount();
  const birthDate = label === "Ainda sem CPF" ? "2020-02-02" : "1992-02-02";
  fillQuery(undefined, birthDate);
  await userEvent.click(button());
  await userEvent.click(screen.getAllByLabelText(label)[0]!);
  await act(async () => resolve(answer));
  expect(screen.queryByRole("button", { name: "Buscar dados do CPF" })).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(status()).toBeEmptyDOMElement();
  expect(screen.getAllByLabelText(/^Nome civil/)[0]).toHaveValue("");
  expect(birthField()).toHaveValue(birthDate);
});

it("não salva paciente sem data quando a consulta não a trouxe", async () => {
  spies.lookup.mockResolvedValue({ ...answer, birthDate: null });
  mount();
  fillQuery();
  const user = userEvent.setup();
  await user.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(missingDate));
  await user.selectOptions(screen.getByLabelText(/^Sexo/), "not_informed");
  await user.type(screen.getByLabelText("Telefone"), "82999998888");
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(birthField()).toHaveAttribute("aria-invalid", "true"));
  expect(birthField()).toHaveAccessibleDescription(/Informe a data de nascimento/);
  expect(spies.create).not.toHaveBeenCalled();
  expect(spies.duplicateCheck).not.toHaveBeenCalled();
  expect(spies.push).not.toHaveBeenCalled();
});
