import { selectRecordAction } from "../components/record-action-test-utils";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { createPatientsMock } from "@/mocks/patients/data";
import {
  emptyPerson,
  generatedCpf,
  getPatientStore,
  patientId,
  patientMockControls,
  resetPatientsStore,
} from "@/mocks/patients/store";
import { PatientForm, PatientFormPage } from "@/features/patients/form";
import { PatientSearch, PatientsPage } from "@/features/patients/search";
import { ageLabel, PersonList, unitToday } from "@/features/patients/shared";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { PatientDetailPage } from "@/features/patients/detail";
import { addressesMockControls } from "@/mocks/addresses/data";
import { installBrowserMocks } from "../browser-mocks";
const routing = vi.hoisted(() => ({
  push: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
  skipPreflight: false,
  reactivateForbidden: false,
  duplicateCheck: vi.fn(),
  inactivate: vi.fn(),
  endGuardian: vi.fn(),
}));
// Os cenários existentes exercitam a busca, agora disponível na aba Buscar.
vi.mock("next/navigation", () => ({
  useRouter: () => routing,
  useSearchParams: () => new URLSearchParams("aba=buscar"),
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
vi.mock("@/features/patients/data", async () => {
  const { createPatientsMock } = await import("@/mocks/patients/data");
  return {
    createPatientsData: (session: C.SessionContext) => {
      const data = createPatientsMock(session);
      const create = data.create;
      data.create = (input) => {
        routing.create(input);
        return create(input);
      };
      const update = data.update;
      data.update = (id, input) => {
        routing.update(id, input);
        return update(id, input);
      };
      const reactivate = data.reactivate;
      data.reactivate = (id, input) =>
        routing.reactivateForbidden
          ? Promise.reject(new ProblemError(problemFromCode("access.forbidden")))
          : reactivate(id, input);
      const duplicateCheck = data.duplicateCheck;
      data.duplicateCheck = (input) => {
        routing.duplicateCheck(input);
        return duplicateCheck(input);
      };
      const endGuardian = data.endGuardian;
      data.endGuardian = (id, linkId, input) => {
        routing.endGuardian(id, linkId, input);
        return endGuardian(id, linkId, input);
      };
      const inactivate = data.inactivate;
      data.inactivate = (id, input) => {
        routing.inactivate(id, input);
        return inactivate(id, input);
      };
      if (routing.skipPreflight) data.duplicateCheck = async () => ({ exact: null, possible: [] });
      return data;
    },
  };
});
const cepRequests = vi.hoisted(() => vi.fn());
vi.mock("@/features/addresses/data", async () => {
  const { createAddressesMock } = await import("@/mocks/addresses/data");
  return {
    createAddressesData: (session: C.SessionContext) => {
      const api = createAddressesMock(session);
      return {
        lookupCep: (cep: string) => {
          cepRequests(cep);
          return api.lookupCep(cep);
        },
      };
    },
  };
});
afterEach(() => {
  addressesMockControls.delayMs = 0;
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  cepRequests.mockClear();
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  routing.push.mockClear();
  routing.create.mockClear();
  routing.update.mockClear();
  routing.duplicateCheck.mockClear();
  routing.inactivate.mockClear();
  routing.skipPreflight = false;
  routing.reactivateForbidden = false;
});
const mount = (node: ReactNode, profile: MockProfile = "admin") =>
  render(<SessionProvider session={getMockSession(profile)}>{node}</SessionProvider>);
const api = () => createPatientsMock(getMockSession());
async function fillAdult(user: ReturnType<typeof userEvent.setup>, cpf = generatedCpf(100)) {
  await user.type(screen.getByLabelText(/^Nome civil/), "Pessoa Sintética Nova");
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "1992-02-02" } });
  await user.selectOptions(screen.getByLabelText(/^Sexo/), "not_informed");
  await user.type(screen.getByLabelText(/^CPF/), cpf);
  await user.type(screen.getByLabelText("Telefone"), "82999998888");
}
it("bloqueia cada página e nenhuma busca para aplicador", () => {
  const rendered = mount(<PatientsPage />, "aplicador");
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(screen.queryByLabelText("Buscar pessoa")).not.toBeInTheDocument();
  rendered.unmount();
  mount(<PatientFormPage />, "auditor");
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
});
it("mostra recentes, valida termo curto, busca com máscara e alerta truncated", async () => {
  await api().get(patientId(1));
  mount(<PatientsPage />);
  const user = userEvent.setup();
  expect(await screen.findByRole("link", { name: "Ana Família Exemplo" })).toBeVisible();
  await user.type(screen.getByLabelText("Buscar pessoa"), "An");
  await user.click(screen.getByRole("button", { name: "Buscar" }));
  expect(screen.getByRole("alert")).toHaveTextContent(C.PATIENT_QUERY_HINT);
  for (let i = 0; i < 55; i++)
    getPatientStore().people.push(emptyPerson({ fullName: "Ana Sintética", cpf: generatedCpf(i + 200) }));
  await user.clear(screen.getByLabelText("Buscar pessoa"));
  await user.type(screen.getByLabelText("Buscar pessoa"), "Ana");
  await user.click(screen.getByRole("button", { name: "Buscar" }));
  expect(await screen.findByText("Mostrando os 50 mais parecidos; refine a busca")).toBeVisible();
  expect(screen.queryByText(generatedCpf(1))).not.toBeInTheDocument();
});
it("avisa o horário de liberação no limite de busca", async () => {
  patientMockControls.limits.searchesPerHour = 0;
  mount(<PatientsPage />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Buscar pessoa"), "Ana");
  await user.click(screen.getByRole("button", { name: "Buscar" }));
  expect(await screen.findByText(/Liberação em/)).toBeVisible();
});
it.each([false, true])("busca sem unidade do cadastro (escolha de responsável: %s)", async (selecting) => {
  const patient = await api().get(patientId(1));
  expect(patient.registeredUnitName).toBeTruthy();
  const onSelect = vi.fn();
  mount(<PatientSearch recent={false} onSelect={selecting ? onSelect : undefined} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Buscar pessoa"), patient.displayName);
  await user.click(screen.getByRole("button", { name: "Buscar" }));
  const result = await screen.findByRole(selecting ? "button" : "link", { name: patient.displayName });
  expect(result).toBeVisible();
  expect(screen.queryByText(patient.registeredUnitName!)).not.toBeInTheDocument();
  if (selecting) {
    await user.click(result);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: patient.id }));
  } else {
    expect(result).toHaveAttribute("href", `/pacientes/${patient.id}`);
  }
});
it("não mostra aviso de unidade ausente na lista de pessoas", async () => {
  const patient = await api().get(patientId(1));
  mount(<PersonList items={[{ ...patient, registeredUnitName: null }]} />);
  expect(screen.getByRole("link", { name: patient.displayName })).toBeVisible();
  expect(screen.queryByText("Unidade não informada")).not.toBeInTheDocument();
});
it("cabeçalho do cadastro exibe somente a idade, sem unidade nem separador", async () => {
  const patient = await api().get(patientId(1));
  expect(patient.registeredUnitName).toBeTruthy();
  mount(<PatientDetailPage id={patient.id} />);
  const heading = await screen.findByRole("heading", { name: patient.displayName });
  expect(heading.nextElementSibling).toHaveTextContent(
    new RegExp(`^${ageLabel(patient, unitToday(getMockSession()))}$`),
  );
  expect(screen.queryByText(patient.registeredUnitName!)).not.toBeInTheDocument();
});
it("responsável e ainda sem CPF aparecem sozinhos só para menor; avó não pode ser legal", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  expect(screen.queryByLabelText("Ainda sem CPF")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "2020-01-01" } });
  expect(await screen.findByText("Responsável legal obrigatório")).toBeVisible();
  expect(screen.getAllByLabelText("Ainda sem CPF")[0]).toBeVisible();
  await user.selectOptions(screen.getByLabelText("Parentesco"), "grandparent");
  expect(screen.getByLabelText("Responsável legal")).toBeDisabled();
  expect(screen.getByLabelText("Responsável legal")).not.toBeChecked();
  expect(screen.getByText(/Este parentesco não pode ser legal/)).toBeVisible();
});
it("cria criança com mãe na mesma submissão", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^Nome civil/), "Criança Teste Nova");
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "2020-01-01" } });
  await screen.findByText("Responsável legal obrigatório");
  await user.selectOptions(screen.getAllByLabelText(/^Sexo/)[0]!, "female");
  await user.click(screen.getByLabelText("Ainda sem CPF"));
  const guardian = within(screen.getByRole("group", { name: "Responsável 1" }));
  await user.type(guardian.getByLabelText(/^Nome civil/), "Mãe Teste Nova");
  fireEvent.change(guardian.getByLabelText(/^Data de nascimento/), { target: { value: "1990-01-01" } });
  await user.type(guardian.getByLabelText(/^CPF/), generatedCpf(100));
  await user.type(guardian.getByLabelText("Telefone"), "82999998888");
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalledWith(expect.stringMatching(/^\/pacientes\/[\da-f-]+$/)));
  expect(getPatientStore().people).toHaveLength(42);
  expect(routing.duplicateCheck).toHaveBeenCalledTimes(2);
  for (const [input] of routing.duplicateCheck.mock.calls)
    expect(Object.keys(input).sort()).toEqual(
      ["fullName", "socialName", "birthDate", "motherName", "cpf", "cns", "foreignDocument", "excludeId"].sort(),
    );
});
it("erro aninhado de duplicidade retorna ao campo e oferece cadastro existente", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^Nome civil/), "Criança Teste Nova");
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "2020-01-01" } });
  await screen.findByText("Responsável legal obrigatório");
  await user.selectOptions(screen.getAllByLabelText(/^Sexo/)[0]!, "female");
  await user.click(screen.getByLabelText("Ainda sem CPF"));
  const guardian = within(screen.getByRole("group", { name: "Responsável 1" }));
  await user.type(guardian.getByLabelText(/^Nome civil/), "Mãe Teste Nova");
  fireEvent.change(guardian.getByLabelText(/^Data de nascimento/), { target: { value: "1990-01-01" } });
  await user.type(guardian.getByLabelText(/^CPF/), "123");
  await user.type(guardian.getByLabelText("Telefone"), "82999998888");
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  expect(await guardian.findByText("CPF inválido")).toBeVisible();
  expect(guardian.getByLabelText(/^CPF/)).toHaveAttribute("aria-invalid", "true");
  await user.clear(guardian.getByLabelText(/^CPF/));
  await user.type(guardian.getByLabelText(/^CPF/), generatedCpf(1));
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  const dialog = await screen.findByRole("dialog", { name: "Identificador já cadastrado" });
  expect(within(dialog).getByRole("link", { name: "Abrir" })).toHaveAttribute("href", `/pacientes/${patientId(1)}`);
});
it("dialog de provável duplicidade omite a unidade, confirma ids e salva", async () => {
  const patient = await api().get(patientId(1));
  expect(patient.registeredUnitName).toBeTruthy();
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await fillAdult(user);
  await user.clear(screen.getByLabelText(/^Nome civil/));
  await user.type(screen.getByLabelText(/^Nome civil/), "Ana Família Exemplo");
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "1980-03-12" } });
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  const dialog = await screen.findByRole("dialog", { name: "Provável duplicidade" });
  expect(dialog).toBeVisible();
  expect(within(dialog).getByText(patient.displayName)).toBeVisible();
  expect(within(dialog).getByRole("link", { name: "Abrir" })).toHaveAttribute("href", `/pacientes/${patient.id}`);
  expect(within(dialog).queryByRole("button", { name: /Agendar para esta pessoa/ })).not.toBeInTheDocument();
  expect(within(dialog).queryByText(patient.registeredUnitName!)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "É outra pessoa, cadastrar mesmo assim" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
});
it("edição mantém identificadores mascarados fora dos campos e informa conflito de versão", async () => {
  const p = await api().get(patientId(1));
  mount(<PatientForm patient={p} />);
  const user = userEvent.setup();
  expect(screen.getByLabelText("Novo CPF")).toHaveValue("");
  expect(screen.getByLabelText("Novo CNS")).toHaveValue("");
  await api().update(p.id, { version: 1, notes: "Outra pessoa alterou" });
  await user.type(screen.getByLabelText("Observações administrativas"), "Atualização de teste");
  await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Este cadastro foi alterado por outra pessoa")).toBeVisible();
  expect(screen.getByRole("button", { name: "Recarregar" })).toBeVisible();
  expect(screen.queryByText("Confira os campos destacados.")).not.toBeInTheDocument();
});
it("edita somente notas e preserva CPF, CNS e versão", async () => {
  const p = await api().get(patientId(1));
  mount(<PatientForm patient={p} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Observações administrativas"), "Contato atualizado");
  await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
  expect(getPatientStore().people[0]).toMatchObject({ cpf: generatedCpf(1), version: 2, notes: "Contato atualizado" });
});
it("revela só com permissão, oculta e não grava identificadores em storage", async () => {
  const local = vi.spyOn(Storage.prototype, "setItem");
  mount(<PatientDetailPage id={patientId(1)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Mostrar completo" }));
  expect(await screen.findByText(C.formatCpf(generatedCpf(1)))).toBeVisible();
  expect(local.mock.calls.some((call) => String(call).includes(generatedCpf(1)))).toBe(false);
  await user.click(screen.getByRole("button", { name: "Ocultar" }));
  expect(screen.queryByText(C.formatCpf(generatedCpf(1)))).not.toBeInTheDocument();
  local.mockRestore();
});
it("auditor vê o detalhe sem revelar nem editar", async () => {
  mount(<PatientDetailPage id={patientId(1)} />, "auditor");
  await screen.findByRole("heading", { name: "Ana Família Exemplo" });
  expect(screen.queryByRole("button", { name: "Mostrar completo" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Alterar" })).toHaveAccessibleDescription(
    "Sem permissão para alterar cadastros.",
  );
  expect(screen.getByRole("button", { name: "Excluir" })).toHaveAccessibleDescription(
    "Sem permissão para inativar cadastros.",
  );
});
it("inativa e reativa no detalhe", async () => {
  mount(<PatientDetailPage id={patientId(20)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Excluir" }));
  await user.click(screen.getByRole("button", { name: "Confirmar inativação" }));
  await user.click(await screen.findByRole("button", { name: "Reativar" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
  expect(await screen.findByRole("button", { name: "Excluir" })).toBeVisible();
});
it("recusa encerrar o último responsável legal e mantém o vínculo", async () => {
  mount(<PatientDetailPage id={patientId(4)} />);
  const user = userEvent.setup();
  await selectRecordAction("Excluir", /^Ações: Vínculo de/);
  await user.type(screen.getByLabelText("Motivo"), "Encerrar teste");
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar exclusão" }));
  expect(await screen.findByText(C.problemCodeInfo("patient.last_legal_guardian").message)).toBeVisible();
  expect(getPatientStore().links.find((l) => l.id === patientId(102))?.endedAt).toBeNull();
  expect(routing.endGuardian).toHaveBeenCalledWith(patientId(4), patientId(102), { reason: "Encerrar teste" });
});
it("marca como duplicado escolhendo o cadastro correto pela busca", async () => {
  mount(<PatientDetailPage id={patientId(20)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Excluir" }));
  await user.selectOptions(screen.getByLabelText("Motivo", { exact: true }), "duplicate");
  expect(
    screen.getByText("Escolha o cadastro correto. Os identificadores ausentes e os vínculos serão unificados."),
  ).toBeVisible();
  await user.type(screen.getByLabelText("Buscar pessoa"), "Ana Família");
  await user.click(screen.getByRole("button", { name: "Buscar" }));
  await user.click(await screen.findByRole("button", { name: "Ana Família Exemplo" }));
  await user.click(screen.getByRole("button", { name: "Confirmar inativação" }));
  expect(await screen.findByRole("link", { name: "Abrir cadastro correto" })).toHaveAttribute(
    "href",
    `/pacientes/${patientId(1)}`,
  );
});

it("erro de CPF retornado pela API aponta campo e link ao cadastro existente", async () => {
  routing.skipPreflight = true;
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await fillAdult(user, generatedCpf(1));
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(screen.getByLabelText(/^CPF/)).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getAllByRole("link", { name: "Abrir o cadastro existente" })[0]).toHaveAttribute(
    "href",
    `/pacientes/${patientId(1)}`,
  );
  expect(routing.push).not.toHaveBeenCalled();
});
it("provável duplicidade surgida no create reabre diálogo e permite confirmar", async () => {
  routing.skipPreflight = true;
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await fillAdult(user);
  await user.clear(screen.getByLabelText(/^Nome civil/));
  await user.type(screen.getByLabelText(/^Nome civil/), "Ana Família Exemplo");
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "1980-03-12" } });
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  expect(await screen.findByRole("dialog", { name: "Provável duplicidade" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "É outra pessoa, cadastrar mesmo assim" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
});
it("recarregar conflito relê a versão sem reinicializar a massa do mock", async () => {
  mount(<PatientFormPage id={patientId(1)} />);
  const user = userEvent.setup();
  await screen.findByLabelText("Observações administrativas");
  await api().update(patientId(1), { version: 1, notes: "Alteração concorrente preservada" });
  await user.type(screen.getByLabelText("Observações administrativas"), "Tentativa antiga");
  await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
  await user.click(await screen.findByRole("button", { name: "Recarregar" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Observações administrativas")).toHaveValue("Alteração concorrente preservada"),
  );
  expect(getPatientStore().people[0]?.version).toBe(2);
});

it("edição troca CPF por documento completo sem reenviar a máscara", async () => {
  const p = await api().get(patientId(20));
  mount(<PatientForm patient={p} />);
  const user = userEvent.setup();
  await user.click(screen.getByLabelText("Estrangeiro sem CPF"));
  await user.type(screen.getByLabelText(/^País emissor/), "PT");
  await user.type(screen.getByLabelText(/^Número do documento/), "NOVODEMO999");
  await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
  expect(getPatientStore().people[19]).toMatchObject({
    cpf: null,
    foreignDocument: { type: "passport", country: "PT", number: "NOVODEMO999" },
  });
});

it("Enter nos filtros da busca no diálogo nunca confirma a inativação", async () => {
  mount(<PatientDetailPage id={patientId(20)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Excluir" }));
  await user.selectOptions(screen.getByLabelText("Motivo", { exact: true }), "duplicate");
  expect(
    screen.getByText("Escolha o cadastro correto. Os identificadores ausentes e os vínculos serão unificados."),
  ).toBeVisible();
  await user.type(screen.getByLabelText("Buscar pessoa", { selector: "input" }), "Ana Família");
  await user.click(screen.getByRole("button", { name: "Buscar" }));
  await user.click(await screen.findByRole("button", { name: "Ana Família Exemplo" }));
  const birth = screen.getByLabelText("Nascimento (opcional)");
  fireEvent.change(birth, { target: { value: "1980-03-12" } });
  await user.click(birth);
  await user.keyboard("{Enter}");
  expect(await screen.findByText("1 cadastros encontrados")).toBeVisible();
  expect(routing.inactivate).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Documento estrangeiro" }));
  for (const label of ["País emissor (duas letras)", "Número do documento"]) {
    await user.click(screen.getByLabelText(label));
    await user.keyboard("{Enter}");
    expect(screen.getByLabelText(label)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(label)).toHaveAccessibleDescription();
  }
  expect(routing.inactivate).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeVisible();
});
it("mudança de idade desmarca o parentesco legal e preserva a explicação", async () => {
  mount(<PatientFormPage />);
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "2020-01-01" } });
  await screen.findByText("Responsável legal obrigatório");
  expect(screen.getByLabelText("Responsável legal")).toBeChecked();
  fireEvent.change(screen.getAllByLabelText(/^Data de nascimento/)[0]!, { target: { value: "1990-01-01" } });
  await waitFor(() => expect(screen.getByLabelText("Responsável legal")).not.toBeChecked());
  expect(screen.getByLabelText("Responsável legal")).toBeDisabled();
  expect(screen.getByText(/Este parentesco não pode ser legal/)).toBeVisible();
});
it("menor sem legal permite editar notas e só exige responsável ao mudar nascimento", async () => {
  await api().inactivate(patientId(1), { version: 1, reason: "deceased", deceasedOn: "2026-01-01" });
  const p = await api().get(patientId(4));
  const mounted = mount(<PatientForm patient={p} />);
  const user = userEvent.setup();
  expect(screen.queryByText("Responsável legal obrigatório")).not.toBeInTheDocument();
  expect(screen.getByText(/Você pode salvar as outras alterações/)).toBeVisible();
  await user.type(screen.getByLabelText("Observações administrativas"), "Contato administrativo atualizado");
  await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
  expect((await api().get(p.id)).notes).toBe("Contato administrativo atualizado");
  mounted.unmount();
  mount(<PatientForm patient={await api().get(p.id)} />);
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "2020-01-01" } });
  expect(await screen.findByText("Responsável legal obrigatório")).toBeVisible();
  fireEvent.change(screen.getAllByLabelText(/^Data de nascimento/)[0]!, { target: { value: p.birthDate } });
  await waitFor(() => expect(screen.queryByText("Responsável legal obrigatório")).not.toBeInTheDocument());
  expect(screen.queryByRole("group", { name: "Responsável 1" })).not.toBeInTheDocument();
});
it("duplicateCheck do cadastro recebe somente campos de identificação", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await fillAdult(user);
  await user.type(screen.getByLabelText("Observações administrativas"), "Nota que não pertence à busca");
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
  expect(routing.duplicateCheck).toHaveBeenCalledTimes(1);
  expect(Object.keys(routing.duplicateCheck.mock.calls[0]![0]).sort()).toEqual(
    ["fullName", "socialName", "birthDate", "motherName", "cpf", "cns", "foreignDocument", "excludeId"].sort(),
  );
});
it("responsável novo no detalhe desativa autocomplete e minimiza duplicateCheck", async () => {
  mount(<PatientDetailPage id={patientId(20)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Vincular responsável" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByLabelText(/^Nome civil/).closest("form")).toHaveAttribute("autocomplete", "off");
  await user.type(dialog.getByLabelText(/^Nome civil/), "Responsável Sintético Novo");
  fireEvent.change(dialog.getByLabelText(/^Data de nascimento/), { target: { value: "1990-01-01" } });
  await user.type(dialog.getByLabelText(/^CPF/), generatedCpf(100));
  await user.type(dialog.getByLabelText("Telefone"), "82999998888");
  await user.click(dialog.getByRole("button", { name: "Vincular responsável" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(Object.keys(routing.duplicateCheck.mock.calls[0]![0]).sort()).toEqual(
    ["fullName", "socialName", "birthDate", "motherName", "cpf", "cns", "foreignDocument", "excludeId"].sort(),
  );
});
it("reativação de óbito mostra a restrição da administração da rede", async () => {
  routing.reactivateForbidden = true;
  mount(<PatientDetailPage id={patientId(12)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Reativar" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
  expect(await screen.findByText("Só a administração da rede reverte um óbito")).toBeVisible();
  expect(screen.queryByText("Você não tem acesso a esta área")).not.toBeInTheDocument();
});

it("busca anuncia resultado vazio em status", async () => {
  mount(<PatientsPage />);
  const user = userEvent.setup();
  await waitFor(() => expect(screen.getByRole("button", { name: "Buscar" })).toBeEnabled());
  await user.type(screen.getByLabelText("Buscar pessoa"), "Nome Inexistente Sintético");
  await user.click(screen.getByRole("button", { name: "Buscar" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Nenhum cadastro encontrado"));
});

it("adulto recebe Outro financeiro nos dois formulários; curador exige escolha explícita", async () => {
  const mounted = mount(<PatientFormPage />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Adicionar responsável" }));
  expect(screen.getByLabelText("Parentesco")).toHaveValue("other");
  expect(screen.getByLabelText("Responsável legal")).not.toBeChecked();
  expect(screen.getByLabelText("Responsável financeiro")).toBeChecked();
  await user.selectOptions(screen.getByLabelText("Parentesco"), "curator");
  expect(screen.getByText("Curador é responsável legal: só para adulto sob curatela")).toBeVisible();
  mounted.unmount();
  mount(<PatientDetailPage id={patientId(20)} />);
  await user.click(await screen.findByRole("button", { name: "Vincular responsável" }));
  expect(screen.getByLabelText("Parentesco")).toHaveValue("other");
  expect(screen.getByLabelText("Responsável legal")).not.toBeChecked();
  expect(screen.getByLabelText("Responsável financeiro")).toBeChecked();
});
it.each(["exact", "possible", "server"])(
  "reutiliza responsável (%s) e preserva formulário da criança",
  async (kind) => {
    routing.skipPreflight = kind === "server";
    if (kind === "server") patientMockControls.limits.viewsPerDay = 0;
    mount(<PatientFormPage />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^Nome civil/), "Criança Reutilização Exemplo");
    fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "2020-01-01" } });
    await screen.findByText("Responsável legal obrigatório");
    await user.selectOptions(screen.getAllByLabelText(/^Sexo/)[0]!, "female");
    await user.click(screen.getByLabelText("Ainda sem CPF"));
    await user.type(screen.getByLabelText("Observações administrativas"), "Preservar esta nota");
    const guardian = within(screen.getByRole("group", { name: "Responsável 1" }));
    await user.type(guardian.getByLabelText(/^Nome civil/), "Ana Família Exemplo");
    fireEvent.change(guardian.getByLabelText(/^Data de nascimento/), { target: { value: "1980-03-12" } });
    await user.type(guardian.getByLabelText(/^CPF/), generatedCpf(kind === "possible" ? 100 : 1));
    await user.type(guardian.getByLabelText("Telefone"), "82999998888");
    await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    await user.click(await screen.findByRole("button", { name: "Usar este cadastro como responsável" }));
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Criança Reutilização Exemplo");
    expect(screen.getByLabelText("Observações administrativas")).toHaveValue("Preservar esta nota");
    await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
    await waitFor(() => expect(routing.push).toHaveBeenCalled());
    const child = getPatientStore().people.find((p) => p.fullName === "Criança Reutilização Exemplo")!;
    expect(getPatientStore().links.find((l) => l.patientId === child.id)?.guardianId).toBe(patientId(1));
    expect(getPatientStore().people).toHaveLength(41);
  },
);
it("responsável novo também paciente exige nascimento e sexo", async () => {
  mount(<PatientDetailPage id={patientId(20)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Vincular responsável" }));
  const dialog = within(screen.getByRole("dialog"));
  await user.type(dialog.getByLabelText(/^Nome civil/), "Responsável Paciente Exemplo");
  await user.type(dialog.getByLabelText(/^CPF/), generatedCpf(100));
  await user.type(dialog.getByLabelText("Telefone"), "82999998888");
  await user.click(dialog.getByLabelText("Também é paciente"));
  await user.click(dialog.getByRole("button", { name: "Vincular responsável" }));
  await waitFor(() => expect(dialog.getByLabelText(/^Data de nascimento/)).toHaveAttribute("aria-invalid", "true"));
  fireEvent.change(dialog.getByLabelText(/^Data de nascimento/), { target: { value: "1990-01-01" } });
  await user.click(dialog.getByRole("button", { name: "Vincular responsável" }));
  await waitFor(() => expect(dialog.getByLabelText(/^Sexo/)).toHaveAttribute("aria-invalid", "true"));
  await user.selectOptions(dialog.getByLabelText(/^Sexo/), "female");
  await user.click(dialog.getByRole("button", { name: "Vincular responsável" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(getPatientStore().people.find((p) => p.fullName === "Responsável Paciente Exemplo")?.isPatient).toBe(true);
});
it("link de auditoria depende da permissão e contém apenas tipo e UUID", async () => {
  const mounted = mount(<PatientDetailPage id={patientId(1)} />);
  expect(await screen.findByRole("link", { name: "Quem abriu este cadastro" })).toHaveAttribute(
    "href",
    `/auditoria?entityType=patient&entityId=${patientId(1)}`,
  );
  expect(screen.queryByRole("button", { name: "Reativar" })).not.toBeInTheDocument();
  mounted.unmount();
  mount(<PatientDetailPage id={patientId(1)} />, "recepcao");
  await screen.findByRole("heading", { name: "Ana Família Exemplo" });
  expect(screen.queryByRole("link", { name: "Quem abriu este cadastro" })).not.toBeInTheDocument();
});
it("duplicado só oferece reativação com patients.write de rede e avisa que não receberá mensagens", async () => {
  const p = await api().get(patientId(20));
  await api().inactivate(p.id, { version: p.version, reason: "duplicate", duplicateOfId: patientId(1) });
  const mounted = mount(<PatientDetailPage id={p.id} />, "recepcao");
  await screen.findByRole("link", { name: "Abrir cadastro correto" });
  expect(screen.queryByRole("button", { name: "Reativar" })).not.toBeInTheDocument();
  mounted.unmount();
  mount(<PatientDetailPage id={p.id} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Reativar" }));
  expect(screen.getByText("Este cadastro não vai receber mensagens; elas seguem pelo cadastro correto.")).toBeVisible();
});
it("edição mostra pendências no topo e recusa apagar nascimento com legal ativo no campo", async () => {
  const p = await api().get(patientId(4));
  mount(<PatientForm patient={{ ...p, isPatient: false, cpfPending: false }} />);
  expect(screen.getByRole("region", { name: "Pendências" })).toHaveTextContent("Pendências do cadastro");
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "" } });
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
  await waitFor(() => expect(screen.getByLabelText(/^Data de nascimento/)).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getByLabelText(/^Data de nascimento/)).toHaveAccessibleDescription(
    /Não é possível apagar a data de nascimento/,
  );
});
it("PATCH vazio não é enviado e mostra mensagem de nenhuma alteração", async () => {
  mount(<PatientForm patient={await api().get(patientId(1))} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Nenhuma alteração para salvar.")).toBeVisible();
  expect(getPatientStore().people[0]!.version).toBe(1);
});

it("recusa de reativação de duplicado mostra mensagem específica", async () => {
  await api().inactivate(patientId(20), { version: 1, reason: "duplicate", duplicateOfId: patientId(1) });
  const session = getMockSession("recepcao");
  session.networkPermissions = ["patients.write"];
  routing.reactivateForbidden = true;
  render(
    <SessionProvider session={session}>
      <PatientDetailPage id={patientId(20)} />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Reativar" }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
  expect(await screen.findByText("Só a administração da rede reativa um cadastro duplicado")).toBeVisible();
});
it("lista e cabeçalho mostram idade do bebê e selo Menor", async () => {
  const today = new Date();
  const birth = new Date(Date.UTC(today.getFullYear(), today.getMonth() - 8, 1)).toISOString().slice(0, 10);
  getPatientStore().people[2]!.birthDate = birth;
  await api().get(patientId(3));
  const mounted = mount(<PatientsPage />);
  expect(await screen.findByText(/8 meses/)).toBeVisible();
  expect(screen.getByText("Menor", { exact: true })).toBeVisible();
  mounted.unmount();
  mount(<PatientDetailPage id={patientId(3)} />);
  expect(await screen.findByText(/8 meses/)).toBeVisible();
  expect(screen.getByText("Menor", { exact: true })).toBeVisible();
});

it.each(["deceased", "duplicate", "titular_request", "other"] as const)(
  "Reativar em %s usa patients.write da origem exigida",
  async (reason) => {
    const patient = await api().inactivate(patientId(20), {
      version: 1,
      reason,
      ...(reason === "deceased" ? { deceasedOn: "2026-01-01" } : {}),
      ...(reason === "duplicate" ? { duplicateOfId: patientId(1) } : {}),
      ...(reason === "other" ? { note: "Motivo fictício de teste" } : {}),
    });
    const restricted = reason === "deceased" || reason === "duplicate";
    const unitWriter = getMockSession();
    unitWriter.networkPermissions = ["admin.audit.read"];
    const customNetworkWriter = getMockSession("recepcao");
    customNetworkWriter.permissions = ["patients.read", "patients.write"];
    customNetworkWriter.networkPermissions = ["patients.write"];
    const reader = getMockSession("auditor");
    for (const [session, visible] of [
      [unitWriter, !restricted],
      [customNetworkWriter, true],
      [reader, false],
    ] as const) {
      const mounted = render(
        <SessionProvider session={session}>
          <PatientDetailPage id={patient.id} />
        </SessionProvider>,
      );
      await screen.findByRole("heading", { name: patient.displayName });
      if (visible) expect(screen.getByRole("button", { name: "Reativar" })).toBeVisible();
      else expect(screen.queryByRole("button", { name: "Reativar" })).not.toBeInTheDocument();
      mounted.unmount();
    }
  },
);

it("o CEP preenche o endereço do cadastro novo e salva pela rota habitual", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await fillAdult(user);
  await user.type(screen.getByLabelText("CEP", { exact: true }), "57035-123");
  await screen.findByText("Endereço do CEP preenchido. Confira e informe o número.");
  expect(screen.getByLabelText("Número", { exact: true })).toHaveFocus();
  await user.type(screen.getByLabelText("Número", { exact: true }), "42");
  await user.type(screen.getByLabelText("Complemento", { exact: true }), "Sala 2");
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
  expect(getPatientStore().people.find((p) => p.fullName === "Pessoa Sintética Nova")?.address).toEqual({
    postalCode: "57035123",
    street: "Rua Simulada 123",
    district: "Bairro Simulado",
    city: "Maceió",
    uf: "AL",
    number: "42",
    complement: "Sala 2",
  });
  expect(cepRequests).toHaveBeenCalledExactlyOnceWith("57035123");
});

it("abrir edição com CEP mantém logradouro salvo e não consulta", async () => {
  const patient = await api().get(patientId(1));
  mount(
    <PatientForm
      patient={{
        ...patient,
        address: {
          postalCode: "57035123",
          street: "Rua do cadastro salvo",
          district: "Centro",
          city: "Recife",
          uf: "PE",
          number: "42",
          complement: null,
        },
      }}
    />,
  );
  expect(screen.getByLabelText("Logradouro", { exact: true })).toHaveValue("Rua do cadastro salvo");
  expect(screen.queryByText("Buscando o endereço…")).not.toBeInTheDocument();
  const user = userEvent.setup();
  await user.click(screen.getByLabelText("CEP", { exact: true }));
  await user.tab();
  expect(cepRequests).not.toHaveBeenCalled();
});

it("permite salvar endereço manual após falha da consulta", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await fillAdult(user);
  await user.type(screen.getByLabelText("CEP", { exact: true }), "99000-123");
  await screen.findByText(C.problemCodeInfo("address.cep_lookup_unavailable").message);
  await user.type(screen.getByLabelText("Logradouro", { exact: true }), "Rua manual");
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
  expect(getPatientStore().people.find((p) => p.fullName === "Pessoa Sintética Nova")?.address?.street).toBe(
    "Rua manual",
  );
});

it("cadastro simplificado mostra Endereço e E-mail e envia pedido sem consentimentos iniciais", async () => {
  mount(<PatientFormPage />);
  expect(screen.getByRole("heading", { name: "Endereço" })).toBeVisible();
  expect(screen.getByLabelText("E-mail", { exact: true })).toBeVisible();
  expect(screen.queryByText(/Consentimentos|Endereço \(opcional\)|E-mail \(opcional\)/)).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: /tem WhatsApp/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Adicionar telefone|Remover telefone/ })).not.toBeInTheDocument();
  expect(screen.getByRole("group", { name: "Contatos" })).toHaveAccessibleDescription(
    "Informe ao menos o telefone ou o WhatsApp.",
  );
  const user = userEvent.setup();
  await fillAdult(user);
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
  expect(routing.create.mock.lastCall![0]).not.toHaveProperty("initialConsents");
  expect(routing.create.mock.lastCall![0].phones).toEqual([{ number: "+5582999998888", whatsapp: false }]);
});

it("maior sem Telefone ou WhatsApp recebe a mensagem existente da API no resumo", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await fillAdult(user);
  await user.clear(screen.getByLabelText("Telefone"));
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(screen.getAllByText("Informe ao menos um telefone com DDD").length).toBeGreaterThan(0));
  expect(
    screen.getAllByRole("alert").some((alert) => alert.textContent?.includes("Informe ao menos um telefone com DDD")),
  ).toBe(true);
  expect(routing.create.mock.lastCall![0].phones).toEqual([]);
  expect(routing.push).not.toHaveBeenCalled();
});

it("salvar edição sem mexer nos dois WhatsApps não envia phones no PATCH", async () => {
  const phones = [
    { number: "+558233334444", whatsapp: true },
    { number: "+5582999998888", whatsapp: true },
  ];
  getPatientStore().people[0]!.phones = phones;
  mount(<PatientForm patient={await api().get(patientId(1))} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
  expect(await screen.findByText("Nenhuma alteração para salvar.")).toBeVisible();
  expect(routing.update).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText("Observações administrativas"), "Nota sintética");
  await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
  expect(routing.update.mock.lastCall![1]).not.toHaveProperty("phones");
  expect(getPatientStore().people[0]!.phones).toEqual(phones);
});

it("ficha do paciente mostra cadastro sem seção ou ações de consentimentos", async () => {
  mount(<PatientDetailPage id={patientId(1)} />);
  expect(await screen.findByRole("tab", { name: "Cadastro" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByText("Cadastro ativo")).toBeVisible();
  expect(screen.queryByText(/Consentimentos/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/Autorizar —/)).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: /Consentimentos/i })).not.toBeInTheDocument();
});

it("T-0080 · página mantém papel, títulos, link Cancelar e navegação após criar", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  expect(screen.getByLabelText("Papel da pessoa")).toHaveValue("patient");
  expect(screen.getByRole("link", { name: "Cancelar" })).toHaveAttribute("href", "/pacientes");
  for (const name of ["Comece pelo CPF", "Dados pessoais", "Endereço"]) {
    expect(screen.getByRole("heading", { name, level: 2 })).toBeVisible();
  }
  await fillAdult(user);
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalledTimes(1));
  const created = getPatientStore().people.find((person) => person.fullName === "Pessoa Sintética Nova")!;
  expect(routing.push).toHaveBeenCalledWith(`/pacientes/${created.id}`);
});
