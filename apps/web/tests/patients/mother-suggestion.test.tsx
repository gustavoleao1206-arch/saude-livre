import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { PatientDetailPage } from "@/features/patients/detail";
import { createPatientsMock } from "@/mocks/patients/data";
import {
  emptyPerson,
  generatedCpf,
  getPatientStore,
  patientMockControls,
  resetPatientsStore,
} from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";
import { SessionProvider } from "@/lib/session/session-provider";
import { installBrowserMocks } from "../browser-mocks";
const calls = vi.hoisted(() => ({ link: vi.fn(), search: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/features/patients/data", async () => {
  const { createPatientsMock } = await import("@/mocks/patients/data");
  return {
    createPatientsData: (session: C.SessionContext) => {
      const api = createPatientsMock(session);
      return {
        ...api,
        linkGuardian: (id: string, input: C.GuardianLinkRequest) => {
          calls.link(id, input);
          return api.linkGuardian(id, input);
        },
        search: (query: C.PatientSearchRequest) => {
          calls.search(query);
          return api.search(query);
        },
      };
    },
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  getPatientStore().people = [];
  getPatientStore().links = [];
});
const year = new Date().getUTCFullYear();
function seed(outcome: C.MotherMatchOutcome = "linkable") {
  const mothers =
    outcome === "mother_not_found"
      ? []
      : Array.from({ length: outcome === "ambiguous" ? 2 : 1 }, (_, index) =>
          emptyPerson({
            fullName: "Mãe Sintética Exemplo",
            birthDate: outcome === "mother_missing_birth_date" ? undefined : `${year - 35}-01-01`,
            sex: outcome === "not_eligible" ? "male" : "female",
            cpf: generatedCpf(700 + index),
          }),
        );
  const minor = emptyPerson({
    fullName: "Menor Sintético Exemplo",
    birthDate: `${year - 5}-01-01`,
    motherName: "Mãe Sintética Exemplo",
    cpfPending: true,
  });
  getPatientStore().people.push(...mothers, minor);
  return { minor, mothers };
}
async function mount(id: string, session = getMockSession()) {
  render(
    <SessionProvider session={session}>
      <PatientDetailPage id={id} />
    </SessionProvider>,
  );
  await screen.findByRole("heading", { name: "Responsáveis" });
  return userEvent.setup();
}
it("mostra nome, idade e CPF mascarado; confirma antes de ligar e remove a sugestão após recarregar", async () => {
  const { minor, mothers } = seed();
  const mother = mothers[0]!;
  const user = await mount(minor.id);
  const notice = screen.getByRole("complementary", { name: "Menor sem responsável legal" });
  const patient = await createPatientsMock(getMockSession()).get(mother.id);
  expect(notice).toHaveTextContent(`A mãe do cadastro, ${mother.fullName}, está cadastrada.`);
  expect(notice).toHaveTextContent(`${patient.age} anos`);
  expect(notice).toHaveTextContent(patient.cpfHint!);
  expect(notice).not.toHaveTextContent(mother.cpf!);
  expect(within(notice).getByRole("link", { name: "Abrir o cadastro da mãe" })).toHaveAttribute(
    "href",
    `/pacientes/${mother.id}`,
  );
  const trigger = within(notice).getByRole("button", { name: "Ligar como mãe e responsável legal" });
  await user.click(trigger);
  expect(calls.link).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
  await user.click(screen.getByRole("button", { name: "Voltar" }));
  await waitFor(() => expect(trigger).toHaveFocus());
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Ligar" }));
  await waitFor(() =>
    expect(screen.queryByRole("complementary", { name: "Menor sem responsável legal" })).not.toBeInTheDocument(),
  );
  expect(calls.link).toHaveBeenCalledWith(minor.id, {
    guardianId: mother.id,
    relationship: "mother",
    isLegal: true,
    isFinancial: true,
  });
  expect(getPatientStore().links).toHaveLength(1);
  expect(await screen.findByText("Mãe · Legal efetivo · Financeiro")).toBeVisible();
});
it("sem data de nascimento oferece completar o cadastro da mãe", async () => {
  const { minor, mothers } = seed("mother_missing_birth_date");
  await mount(minor.id);
  const notice = screen.getByRole("complementary", { name: "Menor sem responsável legal" });
  expect(notice).toHaveTextContent(
    "O cadastro de Mãe Sintética Exemplo não tem a data de nascimento. Complete o cadastro dela para ligá-la como responsável legal.",
  );
  expect(within(notice).getByRole("link")).toHaveAttribute("href", `/pacientes/${mothers[0]!.id}`);
  expect(within(notice).queryByRole("button")).not.toBeInTheDocument();
});
it("Cadastrar a mãe abre pessoa nova com nome, parentesco e vínculos preenchidos", async () => {
  const { minor } = seed("mother_not_found");
  const user = await mount(minor.id);
  expect(screen.getByText("A mãe, Mãe Sintética Exemplo, ainda não está cadastrada.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cadastrar a mãe" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("button", { name: "Cadastrar responsável aqui" })).toHaveAttribute("aria-pressed", "true");
  expect(dialog.getByLabelText(/Nome civil/)).toHaveValue("Mãe Sintética Exemplo");
  expect(dialog.getByLabelText("Parentesco")).toHaveValue("mother");
  expect(dialog.getByLabelText("Responsável legal")).toBeChecked();
  expect(dialog.getByLabelText("Responsável financeiro")).toBeChecked();
  expect(dialog.getByLabelText("Telefone")).toHaveValue("");
  expect(dialog.getByLabelText("WhatsApp")).toHaveValue("");
  expect(dialog.getByLabelText("E-mail")).toBeVisible();
  expect(calls.link).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByLabelText(/Data de nascimento/), { target: { value: `${year - 35}-01-01` } });
  await user.type(dialog.getByLabelText(/^CPF/), generatedCpf(710));
  await user.click(dialog.getByRole("button", { name: "Vincular responsável" }));
  await waitFor(() => expect(calls.link).toHaveBeenCalled());
  expect(calls.link.mock.lastCall![1].newGuardian.phones).toEqual([]);
  expect(calls.link.mock.lastCall![1].newGuardian.fullName).toBe("Mãe Sintética Exemplo");
  await user.type(dialog.getByLabelText("WhatsApp"), "82999998888");
  await user.click(dialog.getByRole("button", { name: "Vincular responsável" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(calls.link.mock.lastCall![1].newGuardian.phones).toEqual([{ number: "+5582999998888", whatsapp: true }]);
});
it("homônimas: abre busca preenchida e só vincula o cadastro escolhido ao salvar", async () => {
  const { minor, mothers } = seed("ambiguous");
  const user = await mount(minor.id);
  expect(
    screen.getByText(
      "Há mais de um cadastro com o nome da mãe, Mãe Sintética Exemplo. Escolha a mãe certa com a pessoa.",
    ),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Escolher a mãe" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("Escolher pessoa cadastrada")).toBeVisible();
  expect(dialog.getByLabelText("Nome da mãe")).toHaveValue("Mãe Sintética Exemplo");
  expect(dialog.getByLabelText("Parentesco")).toHaveValue("mother");
  expect(dialog.getByLabelText("Responsável legal")).toBeChecked();
  await user.click(dialog.getByRole("button", { name: "Buscar mãe" }));
  await user.click((await dialog.findAllByRole("button", { name: "Mãe Sintética Exemplo" }))[1]!);
  expect(calls.search).toHaveBeenCalledWith({ query: "Mãe Sintética Exemplo" });
  expect(calls.link).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Vincular responsável" }));
  await waitFor(() => expect(getPatientStore().links).toHaveLength(1));
  expect(mothers.map((mother) => mother.id)).toContain(getPatientStore().links[0]!.guardianId);
  await waitFor(() => expect(screen.queryByRole("complementary")).not.toBeInTheDocument());
});
it("cadastro inelegível oferece o formulário de vincular de sempre", async () => {
  const { minor } = seed("not_eligible");
  const user = await mount(minor.id);
  const notice = screen.getByRole("complementary", { name: "Menor sem responsável legal" });
  expect(notice).toHaveTextContent(
    "O cadastro com o nome da mãe não pode ser responsável (inativo, menor de idade, outro sexo, diferença de idade ou já vinculado). Vincule o responsável certo.",
  );
  await user.click(within(notice).getByRole("button", { name: "Vincular responsável" }));
  expect(within(screen.getByRole("dialog")).getByLabelText(/Nome civil/)).toHaveValue("");
});
it("sem patients.write, não mostra sugestão", async () => {
  const { minor } = seed();
  const session = getMockSession();
  session.permissions = session.permissions.filter((permission) => permission !== "patients.write");
  await mount(minor.id, session);
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});
it("adulto não recebe sugestão", async () => {
  const { mothers } = seed();
  await mount(mothers[0]!.id);
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});
it("menor já com responsável não recebe sugestão", async () => {
  const { minor, mothers } = seed();
  await createPatientsMock(getMockSession()).linkGuardian(minor.id, {
    guardianId: mothers[0]!.id,
    relationship: "mother",
    isLegal: true,
    isFinancial: true,
  });
  await mount(minor.id);
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});
