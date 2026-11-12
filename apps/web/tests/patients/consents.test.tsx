import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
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
import { ConsentBoard, ConsentHistory, PatientConsents, RecordConsent } from "@/features/patients/consents";
import { PatientFormPage } from "@/features/patients/form";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
const calls = vi.hoisted(() => ({
  push: vi.fn(),
  create: vi.fn(),
  record: vi.fn(),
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
});
const api = () => createPatientsMock(getMockSession());
const mount = (node: ReactNode) => render(<SessionProvider session={getMockSession()}>{node}</SessionProvider>);
async function editor(id = patientId(1), terms?: C.ConsentTerm[]) {
  const patient = await api().get(id),
    current = (await api().consents(id)).current;
  const done = vi.fn();
  mount(
    <RecordConsent
      patient={patient}
      purpose="vaccination_reminders"
      current={current}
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
  await user.click(await screen.findByRole("button", { name: "Alterar lembretes de vacinação" }));
  expect(screen.getByRole("checkbox", { name: "SMS" })).toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(calls.record).toHaveBeenLastCalledWith(expect.objectContaining({ channels: ["whatsapp"] }));
  await user.click(await screen.findByRole("button", { name: "Alterar lembretes de vacinação" }));
  await user.click(screen.getByRole("checkbox", { name: "WhatsApp" }));
  expect(screen.queryByLabelText("Versão do termo *")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(await screen.findByText("Canais: Nenhum — revogação total")).toBeVisible();
  expect(calls.record).toHaveBeenLastCalledWith(expect.objectContaining({ channels: [], termId: null }));
});
it("menor só oferece os responsáveis legais efetivos", async () => {
  const { user, done } = await editor(patientId(3));
  expect(screen.getByLabelText("Quem autorizou")).toBeDisabled();
  const legal = screen.getByLabelText("Responsável legal");
  expect(within(legal).getByRole("option", { name: "Ana Família Exemplo" })).toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
  expect(calls.record).toHaveBeenCalledWith(
    expect.objectContaining({ givenBy: "guardian", givenByGuardianId: patientId(1) }),
  );
});
it("sem responsável efetivo bloqueia novos canais e permite revogar", async () => {
  getPatientStore().people[0]!.status = "inactive";
  getPatientStore().people[1]!.status = "inactive";
  const { user, done } = await editor(patientId(3));
  expect(screen.getByRole("checkbox", { name: "SMS" })).toBeDisabled();
  expect(screen.getByText(/A revogação continua permitida/)).toBeVisible();
  await user.click(screen.getByRole("checkbox", { name: "WhatsApp" }));
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(done).toHaveBeenCalled());
});
it("termo obrigatório com canal; nenhuma versão em rascunho é oferecida", async () => {
  const terms = (await api().consentTerms()).items.map((t) => ({ ...t, status: "draft" as const }));
  const { user } = await editor(patientId(1), terms);
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(await screen.findByText("Escolha a versão do termo apresentada")).toBeVisible();
  expect(screen.getByLabelText("Versão do termo *")).toHaveAttribute("aria-invalid", "true");
  expect(calls.record).not.toHaveBeenCalled();
});
it.each([
  ["consent.guardian_required", "Responsável legal"],
  ["consent.term_invalid", "Versão do termo *"],
] as const)("erro %s fica no campo", async (code, label) => {
  const { user } = await editor(patientId(3));
  calls.error = code;
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(screen.getByLabelText(label)).toHaveAttribute("aria-invalid", "true"));
});
it("erro de pessoa inativa preserva o formulário e a revogação", async () => {
  const { user } = await editor();
  calls.error = "patient.inactive";
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("patient.inactive").message);
  calls.error = undefined;
  await user.click(screen.getByRole("checkbox", { name: "SMS" }));
  await user.click(screen.getByRole("checkbox", { name: "WhatsApp" }));
  await user.click(screen.getByRole("button", { name: "Salvar registro" }));
  await waitFor(() => expect(calls.record).toHaveBeenLastCalledWith(expect.objectContaining({ channels: [] })));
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
  expect(screen.queryByRole("button", { name: /Alterar/ })).not.toBeInTheDocument();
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
