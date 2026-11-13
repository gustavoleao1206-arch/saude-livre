import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { InitialConsents, type InitialConsentFormValues } from "@/features/patients/initial-consents";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createPatientsMock } from "@/mocks/patients/data";
import {
  generatedCpf,
  getPatientStore,
  patientId,
  patientMockControls,
  resetPatientsStore,
} from "@/mocks/patients/store";
import { ConsentBoard, ConsentHistory, PatientConsents, AuthorizeConsent } from "@/features/patients/consents";
import { PatientFormPage } from "@/features/patients/form";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
const calls = vi.hoisted(() => ({
  push: vi.fn(),
  create: vi.fn(),
  record: vi.fn(),
  termsError: false,
  error: undefined as C.ProblemCode | undefined,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: calls.push }) }));
vi.mock("@/features/patients/data", async () => {
  const { createPatientsMock } = await import("@/mocks/patients/data");
  return {
    createPatientsData: (s: C.SessionContext) => {
      const api = createPatientsMock(s);
      return {
        ...api,
        consentTerms: () =>
          calls.termsError ? Promise.reject(new Error("Falha ao carregar termos")) : api.consentTerms(),
        create: (v: C.PatientCreateRequest) => {
          calls.create(v);
          return api.create(v);
        },
        recordConsent: (id: string, v: C.ConsentRecordRequest) => {
          calls.record(v);
          if (calls.error) return Promise.reject(new ProblemError(problemFromCode(calls.error)));
          return api.recordConsent(id, v);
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
  calls.error = undefined;
  calls.termsError = false;
});
const api = () => createPatientsMock(getMockSession());
const mount = (node: ReactNode) => render(<SessionProvider session={getMockSession()}>{node}</SessionProvider>);
async function editor(id = patientId(1), terms?: C.ConsentTerm[]) {
  const patient = await api().get(id);
  const done = vi.fn();
  mount(
    <AuthorizeConsent
      patient={patient}
      purpose="vaccination_reminders"
      terms={terms ?? (await api().consentTerms()).items}
      onDone={done}
    />,
  );
  return { patient, done, user: userEvent.setup() };
}
it.each(C.CONTACT_BLOCK_REASONS)("quadro explica %s sem depender de cor", (reason) => {
  mount(
    <ConsentBoard
      current={[
        {
          purpose: "vaccination_reminders",
          channel: "whatsapp",
          authorized: reason !== "not_authorized",
          canContact: false,
          blockedBy: reason,
          since: "2026-11-12T12:00:00Z",
        },
      ]}
    />,
  );
  expect(screen.getAllByText(C.CONTACT_BLOCK_REASON_LABELS[reason]).length).toBeGreaterThan(0);
  expect(screen.getByText("Pode contatar? Não")).toBeVisible();
  expect(screen.getByText(/Desde 12\/11\/2026/)).toBeVisible();
});
it("salva revogação parcial e total com o conjunto completo e recarrega histórico", async () => {
  await api().recordConsent(patientId(1), {
    purpose: "vaccination_reminders",
    channels: ["whatsapp", "sms"],
    termId: patientId(200),
    givenBy: "self",
    method: "digital",
  });
  mount(<PatientConsents patient={await api().get(patientId(1))} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Retirar canais — lembretes de vacinação" }));
  expect(screen.getByRole("checkbox", { name: "SMS" })).toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(calls.record).toHaveBeenLastCalledWith(expect.objectContaining({ channels: ["whatsapp"] }));
  await user.click(await screen.findByRole("button", { name: "Retirar canais — lembretes de vacinação" }));
  await user.click(screen.getByRole("checkbox", { name: "WhatsApp" }));
  expect(screen.queryByLabelText("Versão do termo *")).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(await screen.findByText("Canais: Nenhum — revogação total")).toBeVisible();
  expect(calls.record).toHaveBeenLastCalledWith(expect.objectContaining({ channels: [], termId: null }));
});
it("menor só oferece os responsáveis legais efetivos", async () => {
  const { user, done } = await editor(patientId(3));
  const legal = screen.getByLabelText("Quem autorizou *");
  expect(legal).toHaveValue("");
  expect(within(legal).getByRole("option", { name: "Ana Família Exemplo" })).toBeInTheDocument();
  await user.selectOptions(legal, patientId(1));
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(calls.record).toHaveBeenCalledWith(
    expect.objectContaining({ givenBy: "guardian", givenByGuardianId: patientId(1) }),
  );
});
it("sem responsável efetivo não oferece autorização e permite retirar todos, mesmo sem termos", async () => {
  getPatientStore().people[0]!.status = "inactive";
  getPatientStore().people[1]!.status = "inactive";
  calls.termsError = true;
  mount(<PatientConsents patient={await api().get(patientId(3))} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Retirar canais — lembretes de vacinação" }));
  expect(screen.queryByRole("button", { name: /^Autorizar/ })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Quem autorizou *")).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "SMS" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retirar todos" }));
  expect(screen.getByLabelText("Quem solicitou *")).toHaveValue(patientId(1));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await screen.findByText("Canais: Nenhum — revogação total");
  expect(calls.record).toHaveBeenLastCalledWith(
    expect.objectContaining({ channels: [], termId: null, givenBy: "guardian", givenByGuardianId: patientId(1) }),
  );
});

it("termo obrigatório com canal; nenhuma versão em rascunho é oferecida", async () => {
  const terms = (await api().consentTerms()).items.map((t) => ({ ...t, status: "draft" as const }));
  const { user } = await editor(patientId(1), terms);
  await user.click(screen.getByRole("checkbox", { name: "WhatsApp" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(await screen.findByText("Escolha a versão do termo apresentada")).toBeVisible();
  expect(screen.getByLabelText("Versão do termo *")).toHaveAttribute("aria-invalid", "true");
  expect(calls.record).not.toHaveBeenCalled();
});
it.each([
  ["consent.guardian_required", "Quem autorizou *"],
  ["consent.term_invalid", "Versão do termo *"],
] as const)("erro %s fica no campo", async (code, label) => {
  const { user } = await editor(patientId(3));
  calls.error = code;
  await user.selectOptions(screen.getByLabelText("Quem autorizou *"), patientId(1));
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.getByLabelText(label)).toHaveAttribute("aria-invalid", "true"));
});
it("erro de pessoa inativa preserva a nova autorização para correção", async () => {
  const { user } = await editor();
  calls.error = "patient.inactive";
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("patient.inactive").message);
  expect(screen.getByRole("checkbox", { name: "SMS" })).toBeChecked();
});

it("histórico destaca unificação e não oferece edição/exclusão", async () => {
  const event = (await api().consents(patientId(1))).history[0]!;
  mount(<ConsentHistory history={[{ ...event, origin: "duplicate_merge" }]} />);
  expect(screen.getByText("Unificação de cadastros duplicados")).toHaveClass("font-semibold");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
it("criança e mãe novas enviam consentimento inicial no mesmo create", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/^Nome civil/), "Criança Consentimento Exemplo");
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "2020-01-01" } });
  await screen.findByText("Responsável legal obrigatório");
  await user.selectOptions(screen.getAllByLabelText(/^Sexo/)[0]!, "female");
  await user.click(screen.getByLabelText("Ainda sem CPF"));
  const mother = within(screen.getByRole("group", { name: "Responsável 1" }));
  await user.type(mother.getByLabelText(/^Nome civil/), "Mãe Consentimento Exemplo");
  fireEvent.change(mother.getByLabelText(/^Data de nascimento/), { target: { value: "1990-01-01" } });
  await user.type(mother.getByLabelText(/^CPF/), generatedCpf(120));
  await user.type(mother.getByLabelText(/^Telefone 1 \*/), "82999998888");
  const consent = within(await screen.findByRole("group", { name: "Lembretes de vacinação" }));
  await user.click(consent.getByLabelText("WhatsApp"));
  expect(consent.getByLabelText("Quem autorizou *")).toHaveValue("0");
  expect(consent.getByLabelText("Forma *")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(consent.getByLabelText("Forma *")).toHaveAttribute("aria-invalid", "true"));
  expect(calls.create).not.toHaveBeenCalled();
  await user.selectOptions(consent.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Cadastrar pessoa" }));
  await waitFor(() => expect(calls.push).toHaveBeenCalled());
  expect(calls.create).toHaveBeenCalledTimes(1);
  expect(calls.create).toHaveBeenCalledWith(
    expect.objectContaining({
      initialConsents: [
        expect.objectContaining({
          purpose: "vaccination_reminders",
          channels: ["whatsapp"],
          givenBy: "guardian",
          givenByGuardianIndex: 0,
        }),
      ],
    }),
  );
  expect(calls.record).not.toHaveBeenCalled();
  const id = calls.push.mock.calls[0]![0].split("/").pop();
  expect(
    (await api().consents(id)).current.find((s) => s.channel === "whatsapp" && s.purpose === "vaccination_reminders")
      ?.canContact,
  ).toBe(true);
});
it("leitor sem patients.write vê apenas quadro e histórico", async () => {
  const patient = await api().get(patientId(1));
  render(
    <SessionProvider session={getMockSession("auditor")}>
      <PatientConsents patient={patient} />
    </SessionProvider>,
  );
  await screen.findByText("Histórico de consentimentos");
  expect(screen.queryByRole("button", { name: /Autorizar|Retirar canais/ })).not.toBeInTheDocument();
});
it("sugere versão publicada mais recente e abre texto com todos os CNPJs", async () => {
  const draft = await api().draftConsentTerm({
    purpose: "vaccination_reminders",
    body: "Texto fictício de uma nova versão para leitura em voz alta.",
  });
  await api().publishConsentTerm(draft.id);
  const { user } = await editor();
  expect(screen.getByLabelText("Versão do termo *")).toHaveValue(draft.id);
  await user.click(screen.getByRole("button", { name: "Ver texto" }));
  const dialog = screen.getByRole("dialog", { name: "Texto do termo" });
  expect(within(dialog).getByText(draft.body)).toBeVisible();
  for (const c of draft.controllers)
    expect(within(dialog).getByText(`${c.corporateName} · ${C.formatCnpj(c.cnpj)}`)).toBeVisible();
});
it("aos 18 retirar SMS preserva mãe e termo sem reativar contato; autorizar exige canais novos explícitos", async () => {
  await api().recordConsent(patientId(3), {
    purpose: "vaccination_reminders",
    channels: ["whatsapp", "sms", "email"],
    termId: patientId(200),
    givenBy: "guardian",
    givenByGuardianId: patientId(1),
    method: "digital",
  });
  getPatientStore().people[2]!.birthDate = "2000-01-01";
  const draft = await api().draftConsentTerm({
    purpose: "vaccination_reminders",
    body: "Nova versão fictícia para comprovar que não troca o termo.",
  });
  await api().publishConsentTerm(draft.id);
  mount(<PatientConsents patient={await api().get(patientId(3))} />);
  const user = userEvent.setup();
  expect(await screen.findByText(/A autorização dada por Ana Família Exemplo perdeu efeito/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Retirar canais — lembretes de vacinação" }));
  expect(screen.getByText(/Autorização registrada por Ana Família Exemplo.*termo versão 1/)).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: "Ligação" })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Versão do termo *")).not.toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  expect(screen.getByLabelText("Forma *")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(calls.record).not.toHaveBeenCalled();
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(calls.record).toHaveBeenLastCalledWith(
    expect.objectContaining({
      channels: ["whatsapp", "email"],
      givenBy: "guardian",
      givenByGuardianId: patientId(1),
      termId: patientId(200),
    }),
  );
  expect((await api().consents(patientId(3))).current.every((s) => !s.canContact)).toBe(true);
  await user.click(await screen.findByRole("button", { name: "Autorizar — lembretes de vacinação" }));
  for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
  expect(screen.getByLabelText("Quem autorizou *")).toHaveValue("self");
  expect(screen.getByLabelText("Forma *")).toHaveValue("");
  await user.click(screen.getByRole("checkbox", { name: "WhatsApp" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "signed_form");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(calls.record).toHaveBeenLastCalledWith(
    expect.objectContaining({
      channels: ["whatsapp"],
      givenBy: "self",
      givenByGuardianId: undefined,
      termId: draft.id,
    }),
  );
});
it("pessoa inativa mostra perda de efeito pelo histórico apesar de blockedBy inactive", async () => {
  getPatientStore().people[2]!.birthDate = "2000-01-01";
  getPatientStore().people[2]!.status = "inactive";
  mount(<PatientConsents patient={await api().get(patientId(3))} />);
  expect(await screen.findByText(/A autorização dada por Ana Família Exemplo perdeu efeito/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Autorizar/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Retirar canais — lembretes de vacinação" })).toBeEnabled();
});
it("revogação parcial não depende dos termos; revogação total permite antigo responsável ou titular", async () => {
  await api().recordConsent(patientId(3), {
    purpose: "vaccination_reminders",
    channels: ["sms", "whatsapp"],
    termId: patientId(200),
    givenBy: "guardian",
    givenByGuardianId: patientId(1),
    method: "digital",
  });
  getPatientStore().links.find((l) => l.patientId === patientId(3) && l.guardianId === patientId(1))!.endedAt =
    new Date().toISOString();
  getPatientStore().people[1]!.status = "inactive";
  calls.termsError = true;
  mount(<PatientConsents patient={await api().get(patientId(3))} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Retirar canais — lembretes de vacinação" }));
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(calls.record).toHaveBeenLastCalledWith(
    expect.objectContaining({ channels: ["whatsapp"], givenByGuardianId: patientId(1), termId: patientId(200) }),
  );
  await user.click(await screen.findByRole("button", { name: "Retirar canais — lembretes de vacinação" }));
  await user.click(screen.getByRole("button", { name: "Retirar todos" }));
  expect(screen.getByLabelText("Quem solicitou *")).toHaveValue(patientId(1));
  await user.selectOptions(screen.getByLabelText("Quem solicitou *"), "self");
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(await screen.findByText("Quem solicitou: O próprio titular")).toBeVisible();
});

function InitialForm({ guardians }: { guardians: C.GuardianInput[] }) {
  const form = useForm<InitialConsentFormValues>({ defaultValues: { guardians } });
  return (
    <FormProvider {...form}>
      <InitialConsents
        minor
        guardianNames={{ [patientId(1)]: "Ana Família Exemplo", [patientId(2)]: "Bruno Família Exemplo" }}
      />
    </FormProvider>
  );
}
it("consentimento inicial com vários legais exige escolha e mostra nomes", async () => {
  mount(
    <InitialForm
      guardians={[
        { guardianId: patientId(1), relationship: "mother", isLegal: true, isFinancial: true },
        { guardianId: patientId(2), relationship: "father", isLegal: true, isFinancial: true },
      ]}
    />,
  );
  const user = userEvent.setup();
  const consent = within(await screen.findByRole("group", { name: "Lembretes de vacinação" }));
  await user.click(consent.getByLabelText("WhatsApp"));
  expect(consent.getByLabelText("Quem autorizou *")).toHaveValue("");
  expect(consent.getByLabelText("Forma *")).toHaveValue("");
  expect(
    within(consent.getByLabelText("Quem autorizou *")).getByRole("option", { name: "Ana Família Exemplo" }),
  ).toBeVisible();
});
it("cadastro guarda o nome exibido do responsável escolhido na busca para o consentimento inicial", async () => {
  mount(<PatientFormPage />);
  const user = userEvent.setup();
  fireEvent.change(screen.getByLabelText(/^Data de nascimento/), { target: { value: "2020-01-01" } });
  await screen.findByText("Responsável legal obrigatório");
  await user.click(screen.getByRole("button", { name: "Escolher pessoa cadastrada" }));
  await user.type(screen.getByLabelText("Buscar pessoa"), "Ana Família Exemplo");
  await user.click(screen.getByRole("button", { name: "Buscar" }));
  await user.click(await screen.findByRole("button", { name: "Ana Família Exemplo" }));
  const consent = within(await screen.findByRole("group", { name: "Lembretes de vacinação" }));
  await user.click(consent.getByLabelText("WhatsApp"));
  const giver = consent.getByLabelText("Quem autorizou *");
  expect(giver).toHaveValue("0");
  expect(within(giver).getByRole("option", { name: "Ana Família Exemplo" })).toBeVisible();
  expect(within(giver).queryByRole("option", { name: "Responsável 1" })).not.toBeInTheDocument();
});

it("autorizar pelo mesmo titular preserva WhatsApp ao acrescentar SMS", async () => {
  mount(<PatientConsents patient={await api().get(patientId(1))} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Autorizar — lembretes de vacinação" }));
  expect(screen.getByRole("checkbox", { name: "WhatsApp" })).toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() =>
    expect(calls.record).toHaveBeenCalledWith(expect.objectContaining({ channels: ["whatsapp", "sms"] })),
  );
});
it("trocar o autor limpa os canais, inclusive ao voltar ao autor original", async () => {
  mount(<PatientConsents patient={await api().get(patientId(3))} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Autorizar — lembretes de vacinação" }));
  expect(screen.getByLabelText("Quem autorizou *")).toHaveValue(patientId(1));
  expect(screen.getByRole("checkbox", { name: "WhatsApp" })).toBeChecked();
  await user.selectOptions(screen.getByLabelText("Quem autorizou *"), patientId(2));
  for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
  expect(screen.getByText("Outra pessoa autorizando: marque os canais que ela autoriza agora")).toBeVisible();
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Quem autorizou *"), patientId(1));
  for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
});
it("autorização bloqueada por giver_no_longer_valid não pré-marca canais", async () => {
  const p = await api().get(patientId(1));
  const consents = await api().consents(p.id);
  mount(
    <AuthorizeConsent
      patient={p}
      purpose="vaccination_reminders"
      terms={(await api().consentTerms()).items}
      previous={consents.history[0]}
      current={consents.current.map((s) => ({ ...s, blockedBy: "giver_no_longer_valid" }))}
      onDone={vi.fn()}
    />,
  );
  for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
});
it("titular sem nascimento recebe orientação e link para editar antes de autorizar", async () => {
  getPatientStore().people[0]!.birthDate = null;
  await editor();
  expect(screen.getByText(/Informe a data de nascimento no cadastro antes/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Editar cadastro" })).toHaveAttribute(
    "href",
    `/pacientes/${patientId(1)}/editar`,
  );
  expect(screen.getByRole("button", { name: "Salvar registro" })).toBeDisabled();
});
it("recusa de nascimento em givenBy é associada ao campo de autor", async () => {
  const { user } = await editor();
  getPatientStore().people[0]!.birthDate = null;
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.getByLabelText("Quem autorizou *")).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getByLabelText("Quem autorizou *")).toHaveAccessibleDescription(/Informe a data de nascimento/);
});
it("termos completos precedem desatualizados e recusa do CNPJ aparece em termId", async () => {
  const terms = (await api().consentTerms()).items;
  const old = {
    ...terms.find((t) => t.purpose === "vaccination_reminders")!,
    id: patientId(980),
    version: 9,
    controllers: [],
    controllersOutdated: true,
  };
  getPatientStore().terms.push(old);
  const { user } = await editor(patientId(1), [...terms, old]);
  expect(screen.getByLabelText("Versão do termo *")).toHaveValue(patientId(200));
  await user.selectOptions(screen.getByLabelText("Versão do termo *"), old.id);
  expect(screen.getByText(/Esta versão não nomeia todos os CNPJs ativos/)).toBeVisible();
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.getByLabelText("Versão do termo *")).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getByLabelText("Versão do termo *")).toHaveAccessibleDescription(
    /Esta versão do termo não nomeia o CNPJ desta unidade/,
  );
});

it.each([0, 2])("Autorizar prioriza versões publicadas pelo CNPJ da unidade ativa %s", async (unitIndex) => {
  const session = getMockSession();
  session.activeUnitId = session.units[unitIndex]!.id;
  const cnpj = session.units[unitIndex]!.legalEntityCnpj;
  const otherCnpj = session.units[unitIndex === 0 ? 2 : 0]!.legalEntityCnpj;
  const db = getPatientStore();
  const base = db.terms.find((t) => t.id === patientId(200))!;
  const covered = {
    ...base,
    id: patientId(980),
    version: 3,
    controllersOutdated: true,
    controllers: [{ cnpj, corporateName: "Controlador da unidade" }],
  };
  const newerCovered = { ...covered, id: patientId(981), version: 4 };
  const uncovered = {
    ...base,
    id: patientId(982),
    version: 8,
    controllersOutdated: true,
    controllers: [{ cnpj: otherCnpj, corporateName: "Outro controlador" }],
  };
  const draft = { ...covered, id: patientId(983), version: 9, status: "draft" as const };
  const otherPurpose = { ...covered, id: patientId(984), purpose: "promotions" as const, version: 10 };
  db.terms = [uncovered, draft, covered, otherPurpose, newerCovered];
  const patient = await api().get(patientId(20));
  render(
    <SessionProvider session={session}>
      <PatientConsents patient={patient} />
    </SessionProvider>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Autorizar — lembretes de vacinação" }));
  const select = screen.getByLabelText("Versão do termo *");
  expect(select).toHaveValue(newerCovered.id);
  expect(
    within(select)
      .getAllByRole("option")
      .map((o) => (o as HTMLOptionElement).value),
  ).toEqual(["", newerCovered.id, covered.id, uncovered.id]);
  expect(within(select).getByRole("option", { name: /não nomeia o CNPJ desta unidade/ })).toHaveValue(uncovered.id);
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.selectOptions(screen.getByLabelText("Forma *"), "digital");
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(calls.record).toHaveBeenCalledWith(expect.objectContaining({ termId: newerCovered.id }));
});

it("Autorizar não sugere termo sem CNPJ da unidade mesmo sem controllersOutdated", async () => {
  const base = (await api().consentTerms()).items.find((t) => t.id === patientId(200))!;
  const { user } = await editor(patientId(20), [{ ...base, controllers: [], controllersOutdated: false }]);
  const select = screen.getByLabelText("Versão do termo *");
  expect(select).toHaveValue("");
  expect(within(select).getByRole("option", { name: /não nomeia o CNPJ desta unidade/ })).toHaveValue(base.id);
  await user.selectOptions(select, base.id);
  expect(screen.getByText(/Esta versão não nomeia o CNPJ desta unidade/)).toBeVisible();
});

it("cadastro inicial não pré-seleciona termo que não nomeia a unidade", async () => {
  getPatientStore().terms.forEach((term) => {
    term.controllers = [];
  });
  mount(<PatientFormPage />);
  const group = within(await screen.findByRole("group", { name: "Lembretes de vacinação" }));
  await userEvent.setup().click(group.getByRole("checkbox", { name: "SMS" }));
  expect(group.getByLabelText("Versão do termo *")).toHaveValue("");
  expect(group.getByRole("option", { name: /não nomeia o CNPJ desta unidade/ })).toBeInTheDocument();
});
