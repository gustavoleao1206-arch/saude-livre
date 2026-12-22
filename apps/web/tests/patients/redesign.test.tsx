// ADR-0065: a ficha nova. O que não pode falhar: nada é marcado ou desmarcado sozinho, o vínculo e o paciente vão no
// mesmo envio, o clique duplo não cria outro cadastro e a volta só leva a lugares conhecidos.
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { PatientFormEntry } from "@/features/patients/redesign/entry";
import { keyboardInset } from "@/features/patients/redesign/keyboard-inset";
import { contactHint, fromSearch, legalCheck, linkIssues } from "@/features/patients/redesign/link-rules";
import { focusField, recordHref, returnTarget } from "@/features/patients/redesign/return";
import { PatientRedesignProvider } from "@/features/patients/redesign/rollout";
import { patientRedesignUnits } from "@/features/patients/redesign/units";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { createPatientsMock } from "@/mocks/patients/data";
import {
  generatedCpf,
  getPatientStore,
  patientId,
  patientMockControls,
  resetPatientsStore,
} from "@/mocks/patients/store";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";

const calls = vi.hoisted(() => ({
  push: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateGuardian: vi.fn(),
  endGuardian: vi.fn(),
  failCreate: undefined as unknown,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: calls.push, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes/novo",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/patients/data", () => ({
  createPatientsData: (session: C.SessionContext) => {
    const api = createPatientsMock(session);
    return {
      ...api,
      create: async (input: C.PatientCreateRequest, key?: string) => {
        calls.create(input, key);
        if (calls.failCreate) {
          const error = calls.failCreate;
          calls.failCreate = undefined;
          throw error;
        }
        return api.create(input);
      },
      update: async (id: string, input: C.PatientUpdateRequest) => {
        calls.update(id, input);
        return api.update(id, input);
      },
      updateGuardian: async (id: string, link: string, input: C.GuardianLinkUpdateRequest) => {
        calls.updateGuardian(id, link, input);
        return api.updateGuardian(id, link, input);
      },
      endGuardian: async (id: string, link: string, input: C.GuardianLinkEndRequest) => {
        calls.endGuardian(id, link, input);
        return api.endGuardian(id, link, input);
      },
    };
  },
}));
vi.mock("@/features/addresses/data", async () => {
  const { createAddressesMock } = await import("@/mocks/addresses/data");
  return { createAddressesData: createAddressesMock };
});

const CHILD_BIRTH = `${new Date().getUTCFullYear() - 5}-01-15`;
const session = (profile: MockProfile = "admin") => getMockSession(profile);
const mount = (node: ReactNode, { profile = "admin" as MockProfile, on = true } = {}) =>
  render(
    <SessionProvider session={session(profile)}>
      <PatientRedesignProvider units={on ? session(profile).units.map((u) => u.id) : []}>
        {node}
      </PatientRedesignProvider>
    </SessionProvider>,
  );
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const panel = () => screen.getByRole("dialog", { name: /Vincular responsável|Editar vínculo/ });
const guardians = () => screen.getByRole("region", { name: "Responsáveis" });
async function child(user: ReturnType<typeof userEvent.setup>, name = "Criança Sintética Nova") {
  await user.type(screen.getByLabelText(/^Nome civil/), name);
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: CHILD_BIRTH } });
  await user.selectOptions(screen.getByLabelText(/^Sexo/), "female");
  await user.type(screen.getByLabelText(/^CPF/), generatedCpf(410));
}
async function choose(user: ReturnType<typeof userEvent.setup>, query: string, name: RegExp) {
  await user.click(button("Vincular responsável"));
  await user.type(within(panel()).getByLabelText("Buscar pessoa cadastrada"), query);
  await user.click(within(panel()).getByRole("button", { name: "Buscar" }));
  await user.click(await within(panel()).findByRole("button", { name }));
}

beforeAll(installBrowserMocks);
beforeEach(() => {
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  calls.failCreate = undefined;
  for (const fn of [calls.push, calls.create, calls.update, calls.updateGuardian, calls.endGuardian]) fn.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("ativação", () => {
  it("só liga nas unidades configuradas, e só entrega ids da própria sessão", () => {
    const [first] = session().units;
    vi.stubEnv("PATIENTS_REDESIGN_UNITS", "");
    expect(patientRedesignUnits(session())).toEqual([]);
    vi.stubEnv("PATIENTS_REDESIGN_UNITS", ` ${first!.id} , 99999999-9999-4999-8999-999999999999`);
    expect(patientRedesignUnits(session())).toEqual([first!.id]);
    vi.stubEnv("PATIENTS_REDESIGN_UNITS", "*");
    expect(patientRedesignUnits(session())).toEqual(session().units.map((u) => u.id));
  });
  it("desligada, a mesma rota abre a tela anterior; ligada, a nova", () => {
    const before = mount(<PatientFormEntry />, { on: false });
    expect(screen.queryByRole("complementary", { name: "Resumo do cadastro" })).not.toBeInTheDocument();
    before.unmount();
    mount(<PatientFormEntry />);
    expect(screen.getByRole("complementary", { name: "Resumo do cadastro" })).toBeInTheDocument();
  });
  it("sem permissão de cadastro, a ficha não abre", () => {
    mount(<PatientFormEntry />, { profile: "auditor" });
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  });
});

describe("volta à origem", () => {
  const sale = "90000000-0000-4000-8000-000000000001";
  const item = "90000000-0000-4000-8000-000000000002";
  it("só aceita os lugares da lista, com ids válidos", () => {
    expect(returnTarget({ voltar: "termo", venda: sale, item })?.href).toBe(`/vendas/${sale}/pacote/${item}`);
    expect(returnTarget({ voltar: "orcamento", venda: sale })).toMatchObject({
      href: `/vendas/${sale}/editar`,
      save: "Salvar e voltar ao orçamento",
    });
    expect(returnTarget({ voltar: "venda", venda: sale })?.save).toBe("Salvar e voltar à venda");
    expect(returnTarget({ voltar: "venda", venda: "../../sair" })?.href).toBe("/vendas");
    for (const voltar of ["https://exemplo.test", "//exemplo.test", "constructor", ["termo"], undefined])
      expect(returnTarget({ voltar })).toBeUndefined();
    expect(focusField({ abrir: "cpf" })).toBe("cpf");
    expect(focusField({ abrir: "senha" })).toBeUndefined();
    expect(recordHref(patientId(1), { place: "termo", sale, item }, "contato")).toBe(
      `/pacientes/${patientId(1)}/editar?voltar=termo&venda=${sale}&item=${item}&abrir=contato`,
    );
  });
  it("mostra o botão da origem e volta para ela depois de salvar", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry id={patientId(1)} params={{ voltar: "termo", venda: sale, item, abrir: "contato" }} />);
    const phone = await screen.findByLabelText("WhatsApp");
    await user.clear(phone);
    await user.type(phone, "82988887777");
    await user.click(button("Salvar e voltar ao termo"));
    await waitFor(() => expect(calls.push).toHaveBeenCalledWith(`/vendas/${sale}/pacote/${item}`));
    expect(calls.update).toHaveBeenCalledOnce();
    expect(screen.getByRole("link", { name: "Cancelar" })).toHaveAttribute("href", `/vendas/${sale}/pacote/${item}`);
  });
});

describe("regra do vínculo", () => {
  it("diz o que falta e o que impede, sem presumir", () => {
    expect(legalCheck("", "minor").state).toBe("missing");
    expect(legalCheck("mother", "unknown")).toMatchObject({
      state: "missing",
      message: expect.stringContaining("data de nascimento"),
    });
    expect(legalCheck("mother", "minor").state).toBe("ok");
    expect(legalCheck("mother", "adult").state).toBe("conflict");
    expect(legalCheck("curator", "adult").state).toBe("ok");
    expect(legalCheck("curator", "minor").state).toBe("conflict");
    expect(legalCheck("other", "unknown").state).toBe("conflict");
    expect(linkIssues({ relationship: "", isLegal: false, isFinancial: false }, "minor", true)).toHaveLength(2);
    expect(linkIssues({ relationship: "grandparent", isLegal: false, isFinancial: true }, "minor", false)).toEqual([]);
    expect(linkIssues({ relationship: "mother", isLegal: true, isFinancial: false }, "minor", false)).toEqual([
      "Falta a data de nascimento de quem vai representar.",
    ]);
  });
  it("aproveita o que foi digitado na busca e mascara o contato", () => {
    expect(fromSearch("Maria  Sintética", "1990-01-01")).toEqual({
      fullName: "Maria Sintética",
      birthDate: "1990-01-01",
    });
    expect(fromSearch(generatedCpf(77), "").cpf).toBe(C.formatCpf(generatedCpf(77)));
    expect(fromSearch("82988887777", "").phones).toEqual([{ number: "82988887777", whatsapp: false }]);
    const hint = contactHint({ phones: [{ number: "82988887777", whatsapp: true }], email: null })!;
    expect(hint).toMatch(/^WhatsApp /);
    expect(hint).not.toContain("88887777");
  });
});

describe("cadastro novo", () => {
  it("vincula uma pessoa nos dois papéis por clique e grava tudo num envio só", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry />);
    await child(user);
    await choose(user, "Ana Fam", /Ana Família Exemplo/);
    const dialog = panel();
    // Nada vem marcado: o papel é uma escolha expressa.
    expect(within(dialog).getByLabelText(/^Parentesco/)).toHaveValue("");
    expect(within(dialog).getByRole("checkbox", { name: /Responsável legal/ })).not.toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Responsável financeiro/ })).not.toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Vincular e voltar" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Escolha o parentesco.");
    await user.selectOptions(within(dialog).getByLabelText(/^Parentesco/), "mother");
    await user.click(within(dialog).getByRole("button", { name: "A mesma pessoa exerce os dois papéis" }));
    await user.click(within(dialog).getByRole("button", { name: "Vincular e voltar" }));
    expect(within(guardians()).getAllByRole("listitem")).toHaveLength(1);
    expect(guardians()).toHaveTextContent("Vínculo pendente de salvar");
    expect(guardians()).toHaveTextContent("Responsável legal e Responsável financeiro");
    expect(calls.create).not.toHaveBeenCalled();
    await user.dblClick(button("Salvar cadastro"));
    await waitFor(() => expect(calls.push).toHaveBeenCalled());
    expect(calls.create).toHaveBeenCalledOnce();
    expect(calls.create.mock.calls[0]![0]).toMatchObject({
      fullName: "Criança Sintética Nova",
      phones: [],
      guardians: [{ guardianId: patientId(1), relationship: "mother", isLegal: true, isFinancial: true }],
    });
  });
  it("cadastra o responsável no painel, com o que foi digitado na busca", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry />);
    await child(user);
    await user.click(button("Vincular responsável"));
    await user.type(within(panel()).getByLabelText("Buscar pessoa cadastrada"), "Tutora Sintética Nova");
    await user.click(within(panel()).getByRole("button", { name: "Buscar" }));
    await within(panel()).findByText(/Não está na lista/);
    await user.click(within(panel()).getByRole("button", { name: "Cadastrar aqui" }));
    const dialog = panel();
    expect(within(dialog).getByLabelText(/^Nome civil/)).toHaveValue("Tutora Sintética Nova");
    await user.selectOptions(within(dialog).getByLabelText(/^Parentesco/), "tutor");
    await user.click(within(dialog).getByRole("checkbox", { name: /Responsável legal/ }));
    await user.click(within(dialog).getByRole("button", { name: "Vincular e voltar" }));
    // As faltas aparecem junto de cada campo do painel.
    expect(await within(dialog).findByText("Informe a data de nascimento do responsável legal")).toBeVisible();
    fireEvent.change(within(dialog).getByLabelText(/^Data de nascimento/), { target: { value: "1985-05-05" } });
    await user.type(within(dialog).getByLabelText(/^CPF/), generatedCpf(411));
    await user.type(within(dialog).getByLabelText("Telefone"), "82977776666");
    await user.click(within(dialog).getByRole("button", { name: "Usar este telefone no WhatsApp" }));
    await user.click(within(dialog).getByRole("button", { name: "Vincular e voltar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // A ficha do paciente continua como estava, e nada foi gravado ainda.
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Criança Sintética Nova");
    expect(calls.create).not.toHaveBeenCalled();
    expect(screen.getByText(/usamos o contato de quem representa/)).toBeVisible();
    await user.click(button("Salvar cadastro"));
    await waitFor(() => expect(calls.create).toHaveBeenCalledOnce());
    expect(calls.create.mock.calls[0]![0].guardians).toEqual([
      expect.objectContaining({
        relationship: "tutor",
        isLegal: true,
        isFinancial: false,
        newGuardian: expect.objectContaining({ fullName: "Tutora Sintética Nova" }),
      }),
    ]);
  });
  it("explica o conflito e nunca desmarca sozinho", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry />);
    await child(user);
    await choose(user, "Eva Av", /Eva Avó Exemplo/);
    const dialog = panel();
    const legal = within(dialog).getByRole("checkbox", { name: /Responsável legal/ });
    await user.click(legal);
    await user.selectOptions(within(dialog).getByLabelText(/^Parentesco/), "grandparent");
    expect(legal).toBeChecked();
    expect(legal).toBeEnabled();
    expect(within(dialog).getByText(/não representa legalmente só pelo parentesco/)).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Vincular e voltar" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("não representa legalmente");
  });
  it("um vínculo pendente é reavaliado quando o nascimento do paciente muda", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry />);
    await child(user);
    await choose(user, "Ana Fam", /Ana Família Exemplo/);
    await user.selectOptions(within(panel()).getByLabelText(/^Parentesco/), "mother");
    await user.click(within(panel()).getByRole("checkbox", { name: /Responsável legal/ }));
    await user.click(within(panel()).getByRole("button", { name: "Vincular e voltar" }));
    fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "1990-01-01" } });
    expect(within(guardians()).getByText(/representa legalmente só quem é menor de idade/)).toBeVisible();
    expect(guardians()).toHaveTextContent("Responsável legal");
    await user.type(screen.getByLabelText("Telefone"), "82999990000");
    await user.click(button("Salvar cadastro"));
    expect(await within(guardians()).findByRole("alert")).toHaveTextContent("Confira o vínculo de Ana Família Exemplo");
    expect(calls.create).not.toHaveBeenCalled();
  });
  it("menor sem representante não é enviado, e a pendência abre o painel", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry />);
    await child(user);
    await user.click(button("Salvar cadastro"));
    expect(await within(guardians()).findByRole("alert")).toHaveTextContent("Menor de idade precisa de um responsável");
    expect(calls.create).not.toHaveBeenCalled();
    await user.click(button("Vincular responsável legal (obrigatório)"));
    expect(panel()).toBeVisible();
  });
  it("não vincula cadastro inativo nem repete quem já está vinculado", async () => {
    const user = userEvent.setup();
    const store = getPatientStore();
    store.people[1]!.status = "inactive";
    mount(<PatientFormEntry id={patientId(3)} />);
    await screen.findByText("Ana Família Exemplo", { selector: "p.font-medium" });
    await user.click(button("Vincular responsável"));
    await user.type(within(panel()).getByLabelText("Buscar pessoa cadastrada"), "Família Exemplo");
    await user.click(within(panel()).getByRole("checkbox", { name: /Incluir inativos/ }));
    await user.click(within(panel()).getByRole("button", { name: "Buscar" }));
    expect(await within(panel()).findByText("Já tem vínculo com este paciente.")).toBeVisible();
    expect(within(panel()).getByText(/Cadastro inativo/)).toBeVisible();
    expect(within(panel()).getByRole("button", { name: /Ana Família Exemplo/ })).toBeDisabled();
    expect(within(panel()).getByRole("button", { name: /Bruno Família Exemplo/ })).toBeDisabled();
  });
  it("a mesma ficha reenviada depois de uma falha leva a mesma chave", async () => {
    const user = userEvent.setup();
    calls.failCreate = new ProblemError(problemFromCode("internal_error"));
    mount(<PatientFormEntry />);
    await user.type(screen.getByLabelText(/^Nome civil/), "Adulto Sintético Novo");
    fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "1990-02-02" } });
    await user.selectOptions(screen.getByLabelText(/^Sexo/), "male");
    await user.type(screen.getByLabelText(/^CPF/), generatedCpf(412));
    await user.type(screen.getByLabelText("Telefone"), "82999990001");
    await user.click(button("Salvar cadastro"));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    await screen.findByRole("alert");
    expect(screen.getByLabelText(/^Nome civil/)).toHaveValue("Adulto Sintético Novo");
    await user.click(button("Salvar cadastro"));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(2));
    expect(calls.create.mock.calls[1]![1]).toBe(calls.create.mock.calls[0]![1]);
    expect(calls.create.mock.calls[0]![1]).toBeTruthy();
  });
});

describe("edição", () => {
  it("carrega os vínculos, uma linha por pessoa, sem marcar a ficha como alterada", async () => {
    mount(<PatientFormEntry id={patientId(3)} />);
    await screen.findByRole("heading", { name: "Editar paciente" });
    expect(within(guardians()).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("Tudo salvo")).toBeVisible();
    // Contato e CPF nunca inteiros na tela.
    expect(document.body.textContent).not.toContain("82990000000");
    expect(document.body.textContent).not.toContain(generatedCpf(3));
  });
  it("muda só o papel escolhido, sem mexer no que está digitado", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry id={patientId(3)} />);
    const social = await screen.findByLabelText(/^Nome social/);
    await user.type(social, "Clarinha");
    await user.click(button("Editar vínculo de Bruno Família Exemplo"));
    const dialog = panel();
    expect(within(dialog).getByRole("checkbox", { name: /Responsável legal/ })).toBeChecked();
    await user.click(within(dialog).getByRole("checkbox", { name: /Responsável financeiro/ }));
    await user.click(within(dialog).getByRole("button", { name: "Salvar vínculo" }));
    await waitFor(() => expect(calls.updateGuardian).toHaveBeenCalledOnce());
    expect(calls.updateGuardian.mock.calls[0]![2]).toEqual({ isFinancial: false });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(social).toHaveValue("Clarinha");
    expect(calls.update).not.toHaveBeenCalled();
  });
  it("avisa quem mais usa o contato antes de mudar", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry id={patientId(3)} />);
    await user.click(await screen.findByRole("button", { name: "Editar vínculo de Ana Família Exemplo" }));
    await user.click(await within(panel()).findByRole("button", { name: "Corrigir contato" }));
    expect(within(panel()).getByText(/A mudança também vale para Davi Família Exemplo/)).toBeVisible();
    const whatsapp = within(panel()).getByLabelText("WhatsApp");
    await user.clear(whatsapp);
    await user.type(whatsapp, "82966665555");
    await user.click(within(panel()).getByRole("button", { name: "Salvar contato" }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledOnce());
    expect(calls.update.mock.calls[0]).toEqual([
      patientId(1),
      expect.objectContaining({
        version: expect.any(Number),
        phones: expect.arrayContaining([{ number: "(82) 96666-5555", whatsapp: true }]),
      }),
    ]);
  });
  it("desvincular encerra só a relação, com o motivo", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry id={patientId(3)} />);
    await user.click(await screen.findByRole("button", { name: "Desvincular Eva Avó Exemplo" }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    expect(dialog).toHaveTextContent("O cadastro da pessoa, os vínculos com outros pacientes e os documentos");
    await user.type(within(dialog).getByRole("textbox"), "Mudou o contato financeiro");
    const confirm = within(dialog)
      .getAllByRole("button")
      .find((b) => /desvincular|encerrar|confirmar/i.test(b.textContent ?? ""))!;
    await user.click(confirm);
    await waitFor(() => expect(calls.endGuardian).toHaveBeenCalledOnce());
    await waitFor(() => expect(within(guardians()).getAllByRole("listitem")).toHaveLength(2));
    expect(getPatientStore().people.find((p) => p.id === patientId(5))!.status).toBe("active");
  });
  it("envia só o que mudou, com o vínculo novo no mesmo pedido", async () => {
    const user = userEvent.setup();
    mount(<PatientFormEntry id={patientId(4)} />);
    await screen.findByRole("heading", { name: "Editar paciente" });
    await choose(user, "Eva Av", /Eva Avó Exemplo/);
    await user.selectOptions(within(panel()).getByLabelText(/^Parentesco/), "grandparent");
    await user.click(within(panel()).getByRole("checkbox", { name: /Responsável financeiro/ }));
    await user.click(within(panel()).getByRole("button", { name: "Vincular e voltar" }));
    expect(screen.getByText("Alterações ainda não salvas")).toBeVisible();
    await user.click(button("Salvar alterações"));
    await waitFor(() => expect(calls.update).toHaveBeenCalledOnce());
    const sent = calls.update.mock.calls[0]![1];
    expect(Object.keys(sent).sort()).toEqual(["acknowledgedDuplicateIds", "guardians", "version"]);
    expect(sent.guardians).toEqual([
      { guardianId: patientId(5), relationship: "grandparent", isLegal: false, isFinancial: true },
    ]);
  });
});

it("as ações acompanham o teclado do celular", () => {
  const set = (viewport: Partial<VisualViewport> | undefined) =>
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
  set(undefined);
  expect(keyboardInset()).toBe(0);
  set({ height: 508, offsetTop: 0, scale: 1 });
  expect(keyboardInset()).toBe(336);
  set({ height: 780, offsetTop: 0, scale: 1 });
  expect(keyboardInset()).toBe(0);
  set({ height: 422, offsetTop: 0, scale: 2 });
  expect(keyboardInset()).toBe(0);
  set(undefined);
});
