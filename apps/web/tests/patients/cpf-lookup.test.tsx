import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FormProvider, useForm } from "react-hook-form";
import * as C from "@sl/contracts";
import { PatientForm } from "@/features/patients/form";
import { CpfLookupSection } from "@/features/patients/cpf-lookup";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { createPatientsMock } from "@/mocks/patients/data";
import { generatedCpf, patientId, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

const spies = vi.hoisted(() => ({
  lookup: vi.fn(),
  push: vi.fn(),
  duplicateCheck: vi.fn(),
  create: vi.fn(),
  cep: vi.fn(),
}));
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

vi.mock("@/features/addresses/data", async () => {
  const { createAddressesMock } = await import("@/mocks/addresses/data");
  return {
    createAddressesData: (session: C.SessionContext) => {
      const api = createAddressesMock(session);
      return {
        lookupCep: (cep: string) => {
          spies.cep(cep);
          return api.lookupCep(cep);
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
  motherName: null,
  sex: null,
  email: null,
  phones: [],
  address: null,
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

const success = "Preenchidos pela consulta: nome e data de nascimento. Confira com o documento da pessoa.";
const fullSuccess =
  "Preenchidos pela consulta: nome, data de nascimento, sexo, nome da mãe, telefone, WhatsApp, e-mail e endereço. Confira com a pessoa, principalmente o telefone, o e-mail e o endereço, que podem estar desatualizados.";
const missingDate =
  "Preenchidos pela consulta: nome. Confira com o documento da pessoa. A data de nascimento não veio: preencha à mão.";
const kept = "Você manteve o que digitou. Confira com o documento da pessoa.";
const status = () => within(section()).getByRole("status");
const birthField = () => screen.getAllByLabelText(/^Data de nascimento/)[0]!;

it("exibe a ajuda e habilita só com CPF válido, sem consultar ao digitar ou sair dos campos", async () => {
  mount();
  expect(
    within(section()).getByText(
      "Digite o CPF e clique em Buscar dados do CPF. O nome, a data de nascimento, o sexo, o nome da mãe, os telefones, o e-mail e o endereço vêm preenchidos, e você confere.",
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
    await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
    expect(spies.lookup).toHaveBeenCalledExactlyOnceWith({ cpf: "52998224725" });
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Heitor Exemplo Souza");
    expect(birthField()).toHaveValue("1988-11-20");
    expect(screen.getByLabelText(/^Sexo/)).toHaveDisplayValue("Masculino");
    expect(screen.getByLabelText("E-mail")).toHaveValue("pessoa.4725@exemplo.test");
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
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(`  ${answer.fullName}  `);
  expect(screen.getByLabelText(/^Nome social/)).toHaveValue("Ana Exemplo  ");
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
  await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
  fireEvent.change(birthField(), { target: { value: "1992-02-03" } });
  expect(status()).toHaveTextContent(fullSuccess);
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

const lookupAddress: C.Address = {
  postalCode: "57000000",
  street: "Rua Fictícia do Teste",
  number: "30",
  complement: null,
  district: "Bairro Simulado",
  city: "Maceió",
  uf: "AL",
};
const completeAnswer: C.PatientCpfLookupResult = {
  ...answer,
  fullName: "Heitor Exemplo Souza",
  sex: "male",
  email: "pessoa.4725@exemplo.test",
  motherName: "Lúcia Teste Simulado",
  phones: [
    { number: "+558233334725", whatsapp: false },
    { number: "+5582999994725", whatsapp: true },
  ],
  address: lookupAddress,
};
const addressLabels = ["CEP", "Logradouro", "Número", "Complemento", "Bairro", "Cidade", "UF"];
const addressValues = ["57000-000", "Rua Fictícia do Teste", "30", "", "Bairro Simulado", "Maceió", "AL"];
function expectAddress(values = addressValues) {
  addressLabels.forEach((label, index) => expect(screen.getByLabelText(label)).toHaveValue(values[index]));
}
function change(label: string, value: string) {
  fireEvent.change(screen.getAllByLabelText(label)[0]!, { target: { value } });
}
async function choose(choice: string) {
  const dialog = await screen.findByRole("dialog", { name: "Usar os dados da consulta?" });
  await userEvent.click(within(dialog).getByRole("button", { name: choice }));
  await waitFor(() => expect(button()).toHaveFocus());
}

it("preenche mãe, contatos e os sete campos de endereço sem disparar a consulta do CEP", async () => {
  mount();
  fillQuery("52998224725");
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
  expect(screen.getByLabelText("Nome da mãe")).toHaveValue("Lúcia Teste Simulado");
  expect(screen.getByLabelText("Telefone")).toHaveValue("(82) 3333-4725");
  expect(screen.getByLabelText("WhatsApp")).toHaveValue("(82) 99999-4725");
  expectAddress();
  await userEvent.click(screen.getByLabelText("CEP"));
  await userEvent.tab();
  expect(spies.cep).not.toHaveBeenCalled();
});

it.each([false, true])("CPF 001 preserva os novos campos, já digitados: %s", async (entered) => {
  mount();
  // CPF sintético válido com o prefixo reservado à ausência de dados adicionais.
  fillQuery("00123456797");
  if (entered) {
    change("E-mail", "digitado@exemplo.test");
    change("Nome da mãe", "Mãe Digitada");
    change("Telefone", "8233330000");
    change("WhatsApp", "82999990000");
    change("Logradouro", "Rua Digitada");
    change("Número", "12");
    change("Complemento", "Casa");
    change("Bairro", "Centro");
    change("Cidade", "Maceió");
    change("UF", "AL");
  }
  await userEvent.click(button());
  await waitFor(() =>
    expect(status()).toHaveTextContent(
      "Preenchidos pela consulta: nome, data de nascimento e sexo. Confira com o documento da pessoa.",
    ),
  );
  expect(screen.getByLabelText("Nome da mãe")).toHaveValue(entered ? "Mãe Digitada" : "");
  expect(screen.getByLabelText("Telefone")).toHaveValue(entered ? "(82) 3333-0000" : "");
  expect(screen.getByLabelText("WhatsApp")).toHaveValue(entered ? "(82) 99999-0000" : "");
  expectAddress(entered ? ["", "Rua Digitada", "12", "Casa", "Centro", "Maceió", "AL"] : Array(7).fill(""));
  expect(screen.getByLabelText(/^Sexo/)).toHaveDisplayValue("Feminino");
  expect(screen.getByLabelText("E-mail")).toHaveValue(entered ? "digitado@exemplo.test" : "");
  expect(status()).not.toHaveTextContent(/telefone|e-mail|endereço/);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("preserva caixa, acentos e espaços dos nomes equivalentes", async () => {
  spies.lookup.mockResolvedValue({ ...completeAnswer, socialName: "JOSE EXEMPLO", motherName: "LUCIA TESTE SIMULADO" });
  mount();
  fillQuery();
  change("Nome civil *", "heitor exemplo souza");
  change("Nome social", " José   Exemplo ");
  change("Nome da mãe", "Lúcia Teste Simulado");
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("heitor exemplo souza");
  expect(screen.getByLabelText("Nome social")).toHaveValue(" José   Exemplo ");
  expect(screen.getByLabelText("Nome da mãe")).toHaveValue("Lúcia Teste Simulado");
});

it.each(["Manter o que digitei", "Usar os dados da consulta"])("nome da mãe diferente: %s", async (choice) => {
  spies.lookup.mockResolvedValue(completeAnswer);
  mount();
  fillQuery();
  change("Nome da mãe", "Outra Mãe");
  await userEvent.click(button());
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Nome da mãe digitado: Outra Mãe")).toBeVisible();
  expect(within(dialog).getByText("Nome da mãe da consulta: Lúcia Teste Simulado")).toBeVisible();
  await choose(choice);
  expect(screen.getByLabelText("Nome da mãe")).toHaveValue(
    choice === "Manter o que digitei" ? "Outra Mãe" : completeAnswer.motherName,
  );
  expect(status()).toHaveTextContent(choice === "Manter o que digitei" ? kept : fullSuccess);
});

it.each(["Manter o que digitei", "Usar os dados da consulta"])("mãe não declarada: %s", async (choice) => {
  spies.lookup.mockResolvedValue(completeAnswer);
  mount();
  fillQuery();
  await userEvent.click(screen.getByLabelText("Mãe não declarada"));
  await userEvent.click(button());
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Nome da mãe digitado: não declarada")).toBeVisible();
  expect(within(dialog).getByText("Nome da mãe da consulta: Lúcia Teste Simulado")).toBeVisible();
  await choose(choice);
  if (choice === "Manter o que digitei") {
    expect(screen.getByLabelText("Mãe não declarada")).toBeChecked();
    expect(screen.queryByLabelText("Nome da mãe")).not.toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Mãe não declarada"));
    expect(screen.getByLabelText("Nome da mãe")).toHaveValue("");
  } else {
    expect(screen.getByLabelText("Mãe não declarada")).not.toBeChecked();
    expect(screen.getByLabelText("Nome da mãe")).toHaveValue(completeAnswer.motherName);
  }
});

it.each(["Manter o que digitei", "Usar os dados da consulta"])(
  "preenche telefone vazio e confirma só WhatsApp: %s",
  async (choice) => {
    spies.lookup.mockResolvedValue(completeAnswer);
    mount();
    fillQuery("52998224725");
    change("WhatsApp", "82999990000");
    expect(screen.getByLabelText("Telefone")).toHaveValue("");
    await userEvent.click(button());
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByLabelText("Telefone")).toHaveValue("(82) 3333-4725");
    expect(within(dialog).queryByText(/^Telefone/)).not.toBeInTheDocument();
    expect(within(dialog).getByText("WhatsApp digitado: (82) 99999-0000")).toBeVisible();
    expect(within(dialog).getByText("WhatsApp da consulta: (82) 99999-4725")).toBeVisible();
    await choose(choice);
    const whatsapp = choice === "Manter o que digitei" ? "+5582999990000" : "+5582999994725";
    expect(screen.getByLabelText("WhatsApp")).toHaveValue(C.formatPhone(whatsapp));
    await userEvent.selectOptions(screen.getByLabelText(/^Sexo/), "not_informed");
    await userEvent.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    await waitFor(() => expect(spies.create).toHaveBeenCalled());
    expect(spies.create).toHaveBeenCalledWith(
      expect.objectContaining({
        phones: [
          { number: "+558233334725", whatsapp: false },
          { number: whatsapp, whatsapp: true },
        ],
      }),
    );
  },
);

it("compara telefones por dígitos, mantendo a grafia digitada", async () => {
  spies.lookup.mockResolvedValue(completeAnswer);
  mount();
  fillQuery();
  change("Telefone", "+558233334725");
  change("WhatsApp", "82999994725");
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Telefone")).toHaveValue("+558233334725");
  expect(screen.getByLabelText("WhatsApp")).toHaveValue("(82) 99999-4725");
});

it("completa endereço com número igual sem diálogo", async () => {
  mount();
  fillQuery("52998224725");
  change("Número", "30");
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expectAddress();
});

it("completa vazios e preserva a grafia equivalente do endereço", async () => {
  spies.lookup.mockResolvedValue({
    ...completeAnswer,
    address: { ...lookupAddress, street: "RUA FICTICIA DO TESTE", city: "MACEIO" },
  });
  mount();
  fillQuery();
  change("Logradouro", " Rua  Fictícia do Teste ");
  change("Cidade", "Maceió");
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
  expectAddress(["57000-000", " Rua  Fictícia do Teste ", "30", "", "Bairro Simulado", "Maceió", "AL"]);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it.each(["Manter o que digitei", "Usar os dados da consulta"])(
  "endereço é um conflito único e indivisível: %s",
  async (choice) => {
    spies.lookup.mockResolvedValue(completeAnswer);
    mount();
    fillQuery();
    // Incompleto evita uma busca por evento da pessoa; já é diferente do CEP encontrado.
    change("CEP", "12345");
    change("Logradouro", "Rua Digitada");
    change("Número", "99");
    change("Complemento", "Casa");
    await userEvent.click(button());
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText(/^Endereço digitado:/)).toHaveLength(1);
    expect(within(dialog).getByText("Endereço digitado: Rua Digitada, 99, Casa, CEP 12345")).toBeVisible();
    expect(
      within(dialog).getByText(
        "Endereço da consulta: Rua Fictícia do Teste, 30 – Bairro Simulado, Maceió/AL, CEP 57000-000",
      ),
    ).toBeVisible();
    expectAddress(["12345", "Rua Digitada", "99", "Casa", "", "", ""]);
    await choose(choice);
    expectAddress(
      choice === "Manter o que digitei" ? ["12345", "Rua Digitada", "99", "Casa", "", "", ""] : addressValues,
    );
    expect(spies.cep).not.toHaveBeenCalled();
  },
);

it.each(["consulta", "digitada", "mantida"])("não preenche contatos quando a data de menor é %s", async (origin) => {
  spies.lookup.mockResolvedValue({
    ...completeAnswer,
    birthDate: origin === "mantida" ? answer.birthDate : "2020-02-02",
  });
  mount();
  fillQuery(undefined, origin === "consulta" ? "" : "2020-02-02");
  await userEvent.click(button());
  if (origin === "mantida") await choose("Manter o que digitei");
  else
    await waitFor(() =>
      expect(status()).toHaveTextContent(
        "Preenchidos pela consulta: nome, data de nascimento, sexo, nome da mãe e endereço.",
      ),
    );
  expect(status()).toHaveTextContent("Os telefones e o e-mail do menor ficam com os responsáveis.");
  expect(screen.getAllByLabelText("Telefone")[0]).toHaveValue("");
  expect(screen.getAllByLabelText("WhatsApp")[0]).toHaveValue("");
  expect(screen.getAllByLabelText("E-mail")[0]).toHaveValue("");
  expect(screen.getAllByLabelText(/^Sexo/)[0]).toHaveDisplayValue("Masculino");
});

it.each(["Manter o que digitei", "Usar os dados da consulta"])(
  "decide contatos depois de escolher entre nascimento adulto e menor: %s",
  async (choice) => {
    spies.lookup.mockResolvedValue({ ...completeAnswer, birthDate: "2020-02-02" });
    mount();
    fillQuery(undefined, "1988-11-20");
    await userEvent.click(button());
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/^(Telefone|WhatsApp|E-mail)/)).not.toBeInTheDocument();
    expect(screen.getAllByLabelText("Telefone")[0]).toHaveValue("");
    await choose(choice);
    const keptAdult = choice === "Manter o que digitei";
    expect(screen.getAllByLabelText("E-mail")[0]).toHaveValue(keptAdult ? completeAnswer.email : "");
    expect(screen.getAllByLabelText(/^Sexo/)[0]).toHaveDisplayValue("Masculino");
    expect(screen.getAllByLabelText("Telefone")[0]).toHaveValue(keptAdult ? "(82) 3333-4725" : "");
    expect(screen.getAllByLabelText("WhatsApp")[0]).toHaveValue(keptAdult ? "(82) 99999-4725" : "");
  },
);

it("preenche contatos ao escolher a data adulta da consulta", async () => {
  spies.lookup.mockResolvedValue(completeAnswer);
  mount();
  fillQuery(undefined, "2020-02-02");
  await userEvent.click(button());
  await screen.findByRole("dialog");
  expect(screen.getAllByLabelText("Telefone")[0]).toHaveValue("");
  await choose("Usar os dados da consulta");
  expect(screen.getAllByLabelText("Telefone")[0]).toHaveValue("(82) 3333-4725");
  expect(screen.getAllByLabelText("WhatsApp")[0]).toHaveValue("(82) 99999-4725");
  expect(status()).toHaveTextContent(fullSuccess);
  expect(status()).not.toHaveTextContent("Os telefones e o e-mail do menor");
});

it("deduplica o mesmo telefone em E.164 e WhatsApp formatado ao completar contatos", async () => {
  spies.lookup.mockResolvedValue({
    ...completeAnswer,
    phones: [{ number: "+5582999994725", whatsapp: true }],
  });
  mount();
  fillQuery("52998224725");
  change("Telefone", "+5582999994725");
  await userEvent.click(button());
  await waitFor(() => expect(screen.getByLabelText("WhatsApp")).toHaveValue("(82) 99999-4725"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText(/^Sexo/), "not_informed");
  await userEvent.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(spies.create).toHaveBeenCalled());
  expect(spies.create).toHaveBeenCalledWith(
    expect.objectContaining({
      phones: [{ number: "+5582999994725", whatsapp: true }],
    }),
  );
});

it("ordena todos os conflitos no mesmo diálogo e troca o bloco de uma vez", async () => {
  spies.lookup.mockResolvedValue({ ...completeAnswer, socialName: "Nome Social Encontrado" });
  mount();
  fillQuery(undefined, "1990-01-01");
  change("Sexo *", "female");
  change("E-mail", "digitado@exemplo.test");
  change("Nome civil *", "Nome Civil Digitado");
  change("Nome social", "Nome Social Digitado");
  change("Nome da mãe", "Mãe Digitada");
  change("Telefone", "8233330000");
  change("WhatsApp", "82999990000");
  change("Logradouro", "Rua Digitada");
  await userEvent.click(button());
  const dialog = await screen.findByRole("dialog");
  expect(
    [...dialog.querySelectorAll("p")]
      .filter((p) => /digitad[oa]:/.test(p.textContent ?? ""))
      .map((p) => p.textContent?.split(":")[0]),
  ).toEqual([
    "Nome civil digitado",
    "Nome social digitado",
    "Data de nascimento digitada",
    "Sexo digitado",
    "Nome da mãe digitado",
    "Telefone digitado",
    "WhatsApp digitado",
    "E-mail digitado",
    "Endereço digitado",
  ]);
  await choose("Usar os dados da consulta");
  expect(screen.getByLabelText(/^Nome civil/)).toHaveValue(completeAnswer.fullName);
  expect(screen.getByLabelText("Nome social")).toHaveValue("Nome Social Encontrado");
  expect(birthField()).toHaveValue(completeAnswer.birthDate);
  expect(screen.getByLabelText("Nome da mãe")).toHaveValue(completeAnswer.motherName);
  expect(screen.getByLabelText("Telefone")).toHaveValue("(82) 3333-4725");
  expect(screen.getByLabelText("WhatsApp")).toHaveValue("(82) 99999-4725");
  expectAddress();
});

it("o cadastro embutido da agenda preenche sexo, mãe, contatos e endereço pelo mesmo formulário", async () => {
  const onCreated = vi.fn();
  render(
    <SessionProvider session={getMockSession()}>
      <PatientForm
        embedded={{ initialName: "Heitor Exemplo Souza", onCreated, onCancel: vi.fn(), onUseExisting: vi.fn() }}
      />
    </SessionProvider>,
  );
  expect(screen.getByRole("heading", { name: "Comece pelo CPF", level: 3 })).toBeVisible();
  fillQuery("52998224725");
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
  expect(screen.getByLabelText("Nome da mãe")).toHaveValue("Lúcia Teste Simulado");
  expect(screen.getByLabelText("Telefone")).toHaveValue("(82) 3333-4725");
  expect(screen.getByLabelText("WhatsApp")).toHaveValue("(82) 99999-4725");
  expect(screen.getByLabelText(/^Sexo/)).toHaveDisplayValue("Masculino");
  expect(screen.getByLabelText("E-mail")).toHaveValue(completeAnswer.email);
  expectAddress();
  expect(spies.cep).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(onCreated).toHaveBeenCalled());
  expect(onCreated).toHaveBeenCalledWith(
    expect.objectContaining({
      sex: completeAnswer.sex,
      email: completeAnswer.email,
      motherName: completeAnswer.motherName,
      phones: completeAnswer.phones,
      address: lookupAddress,
    }),
  );
  expect(spies.push).not.toHaveBeenCalled();
});

it("preserva contatos digitados de menor e não os inclui no diálogo nem na lista de preenchidos", async () => {
  spies.lookup.mockResolvedValue({ ...completeAnswer, birthDate: null });
  mount();
  fillQuery(undefined, "2020-02-02");
  change("E-mail", "digitado@exemplo.test");
  change("Telefone", "8233330000");
  change("WhatsApp", "82999990000");
  await userEvent.click(button());
  await waitFor(() =>
    expect(status()).toHaveTextContent("Preenchidos pela consulta: nome, sexo, nome da mãe e endereço."),
  );
  expect(status()).toHaveTextContent("A data de nascimento não veio: preencha à mão.");
  expect(status()).toHaveTextContent("Os telefones e o e-mail do menor ficam com os responsáveis.");
  expect(screen.getAllByLabelText("Telefone")[0]).toHaveValue("(82) 3333-0000");
  expect(screen.getAllByLabelText("WhatsApp")[0]).toHaveValue("(82) 99999-0000");
  expect(screen.getAllByLabelText("E-mail")[0]).toHaveValue("digitado@exemplo.test");
  expect(screen.getAllByLabelText(/^Sexo/)[0]).toHaveDisplayValue("Masculino");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("uma resposta atrasada não preenche mãe, contatos ou endereço depois de mudar o CPF", async () => {
  let resolve!: (value: C.PatientCpfLookupResult) => void;
  spies.lookup.mockReturnValue(
    new Promise<C.PatientCpfLookupResult>((done) => {
      resolve = done;
    }),
  );
  mount();
  fillQuery();
  await userEvent.click(button());
  fillQuery(generatedCpf(101));
  await act(async () => resolve(completeAnswer));
  expect(screen.getByLabelText("Nome da mãe")).toHaveValue("");
  expect(screen.getByLabelText("Telefone")).toHaveValue("");
  expect(screen.getByLabelText("WhatsApp")).toHaveValue("");
  expectAddress(Array(7).fill(""));
  expect(screen.getByLabelText(/^Sexo/)).toHaveValue("");
  expect(screen.getByLabelText("E-mail")).toHaveValue("");
  expect(status()).toBeEmptyDOMElement();
});

it.each(["female", "not_informed"] as const)("confirma o sexo %s e respeita as duas escolhas", async (sex) => {
  mount();
  fillQuery("52998224725");
  await userEvent.selectOptions(screen.getByLabelText(/^Sexo/), sex);
  await userEvent.click(button());
  const dialog = await screen.findByRole("dialog", { name: "Usar os dados da consulta?" });
  expect(dialog).toHaveAccessibleDescription(
    "O que você digitou é diferente do que a consulta encontrou. Escolha o que fica no cadastro.",
  );
  expect(within(dialog).getByText(`Sexo digitado: ${C.PATIENT_SEX_LABELS[sex]}`)).toBeVisible();
  expect(within(dialog).getByText("Sexo da consulta: Masculino")).toBeVisible();
  await choose("Manter o que digitei");
  expect(screen.getByLabelText(/^Sexo/)).toHaveValue(sex);
  expect(status()).toHaveTextContent(kept);
  await userEvent.click(button());
  await choose("Usar os dados da consulta");
  expect(screen.getByLabelText(/^Sexo/)).toHaveDisplayValue("Masculino");
  expect(status()).toHaveTextContent(fullSuccess);
});

it.each([
  ["52998224725", "male", "pessoa.4725@exemplo.test"],
  ["11144477735", "female", "pessoa.7735@exemplo.test"],
])("mantém sexo igual sem diálogo para %s", async (cpf, sex, email) => {
  mount();
  fillQuery(cpf);
  await userEvent.selectOptions(screen.getByLabelText(/^Sexo/), sex);
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Sexo/)).toHaveValue(sex);
  expect(screen.getByLabelText("E-mail")).toHaveValue(email);
});

it("preserva o e-mail equivalente com maiúsculas e espaços no estado do formulário", async () => {
  const entered = "  Pessoa.4725@Exemplo.TEST ";
  const saved = vi.fn();
  // input[type=email] remove espaços no DOM; este formulário observa o valor bruto do RHF.
  function EmailForm() {
    const form = useForm<C.PatientCreateRequest>({ defaultValues: { cpf: "52998224725", email: entered } });
    return (
      <FormProvider {...form}>
        <CpfLookupSection minor={false} birthRequired />
        <button type="button" onClick={() => saved(form.getValues("email"))}>
          Conferir e-mail
        </button>
      </FormProvider>
    );
  }
  render(
    <SessionProvider session={getMockSession()}>
      <EmailForm />
    </SessionProvider>,
  );
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(fullSuccess));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Conferir e-mail" }));
  expect(saved).toHaveBeenCalledExactlyOnceWith(entered);
});

it.each(["Manter o que digitei", "Usar os dados da consulta"])("confirma e-mail diferente: %s", async (choice) => {
  const entered = `${"pessoa".repeat(10)}@${"dominio".repeat(8)}.exemplo.test`;
  mount();
  fillQuery("52998224725");
  change("E-mail", entered);
  await userEvent.click(button());
  const dialog = await screen.findByRole("dialog", { name: "Usar os dados da consulta?" });
  expect(within(dialog).getByText(`E-mail digitado: ${entered}`)).toBeVisible();
  expect(within(dialog).getByText("E-mail da consulta: pessoa.4725@exemplo.test")).toBeVisible();
  await choose(choice);
  expect(screen.getByLabelText("E-mail")).toHaveValue(
    choice === "Manter o que digitei" ? entered : completeAnswer.email,
  );
  expect(status()).toHaveTextContent(choice === "Manter o que digitei" ? kept : fullSuccess);
});

it("preserva sexo e e-mail digitados quando a resposta traz null", async () => {
  spies.lookup.mockResolvedValue(answer);
  mount();
  fillQuery();
  change("Sexo *", "not_informed");
  change("E-mail", "digitado@exemplo.test");
  await userEvent.click(button());
  await waitFor(() => expect(status()).toHaveTextContent(success));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^Sexo/)).toHaveValue("not_informed");
  expect(screen.getByLabelText("E-mail")).toHaveValue("digitado@exemplo.test");
});

it.each(["Manter o que digitei", "Usar os dados da consulta"])(
  "preserva o e-mail digitado ao adiar contatos para uma data de menor: %s",
  async (choice) => {
    spies.lookup.mockResolvedValue({ ...completeAnswer, birthDate: "2020-02-02" });
    mount();
    fillQuery(undefined, "1988-11-20");
    change("E-mail", "digitado@exemplo.test");
    await userEvent.click(button());
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/^E-mail/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("E-mail")).toHaveValue("digitado@exemplo.test");
    await choose(choice);
    expect(screen.getAllByLabelText("E-mail")[0]).toHaveValue("digitado@exemplo.test");
  },
);

it("avisa sobre contatos do menor mesmo quando só vem e-mail", async () => {
  spies.lookup.mockResolvedValue({ ...answer, sex: "female", birthDate: "2020-02-02", email: "pessoa@exemplo.test" });
  mount();
  fillQuery();
  await userEvent.click(button());
  await waitFor(() =>
    expect(status()).toHaveTextContent(
      "Preenchidos pela consulta: nome, data de nascimento e sexo. Confira com o documento da pessoa. Os telefones e o e-mail do menor ficam com os responsáveis.",
    ),
  );
  expect(screen.getAllByLabelText(/^Sexo/)[0]).toHaveDisplayValue("Feminino");
  expect(screen.getAllByLabelText("E-mail")[0]).toHaveValue("");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
