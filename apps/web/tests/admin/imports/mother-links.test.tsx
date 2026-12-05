import { act, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { MotherLinksCard } from "@/features/admin/imports/mother-links-card";
import { createPatientsMock } from "@/mocks/patients/data";
import { emptyPerson, getPatientStore, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../../browser-mocks";
const calls = vi.hoisted(() => ({ apply: vi.fn(), preview: vi.fn() }));
vi.mock("@/features/patients/data", async () => {
  const { createPatientsMock } = await import("@/mocks/patients/data");
  return {
    createPatientsData: (session: C.SessionContext) => {
      const api = createPatientsMock(session);
      return {
        ...api,
        motherLinksPreview: () => calls.preview() ?? api.motherLinksPreview(),
        applyMotherLinks: (input: C.MotherLinkApplyRequest, key: string) =>
          calls.apply(input, key) ?? api.applyMotherLinks(input, key),
      };
    },
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.resetAllMocks();
  resetPatientsStore();
  patientMockControls.latencyMs = 0;
  getPatientStore().people = [];
  getPatientStore().links = [];
});
const year = new Date().getUTCFullYear();
function child(motherName?: string) {
  const person = emptyPerson({
    fullName: "Menor Sintético",
    birthDate: `${year - 4}-01-01`,
    motherName,
    cpfPending: true,
  });
  getPatientStore().people.push(person);
  return person;
}
function mother(name = "Mãe Sintética", overrides: Partial<C.NewPersonInput> = {}) {
  const person = emptyPerson({ fullName: name, birthDate: `${year - 33}-01-01`, sex: "female", ...overrides });
  getPatientStore().people.push(person);
  return person;
}
const mount = () => render(<MotherLinksCard session={getMockSession()} />);
async function preview() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Conferir" }));
  await screen.findByText(/Conferido às/);
  return user;
}
it("Conferir mostra todas as contagens, sem nomes, e só consulta ao clicar", async () => {
  mother();
  child("Mãe Sintética");
  child("Ausente Sintética");
  child();
  mother("Homônima Sintética");
  mother("Homônima Sintética");
  child("Homônima Sintética");
  mother("Sem Data Sintética", { birthDate: undefined });
  child("Sem Data Sintética");
  mother("Inapta Sintética", { sex: "male" });
  child("Inapta Sintética");
  mount();
  expect(calls.preview).not.toHaveBeenCalled();
  await preview();
  const labels = [
    "Menores sem responsável legal",
    "Mãe cadastrada encontrada",
    "Mãe ainda não cadastrada",
    "Mais de um cadastro com o nome da mãe",
    "Cadastro da mãe sem data de nascimento",
    "Cadastro com o nome da mãe que não pode ser responsável",
    "Sem o nome da mãe",
  ];
  labels.forEach((label, index) =>
    expect(screen.getByText(`${label}:`).parentElement).toHaveTextContent(`${label}:${index === 0 ? 6 : 1}`),
  );
  for (const person of getPatientStore().people) expect(document.body).not.toHaveTextContent(person.fullName);
});
it("confirma antes de ligar, atualiza a prévia e anuncia o sucesso", async () => {
  mother();
  const minor = child("Mãe Sintética");
  mount();
  const user = await preview();
  const trigger = screen.getByRole("button", { name: "Ligar 1 mães" });
  await user.click(trigger);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  expect(calls.apply).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Voltar" }));
  await waitFor(() => expect(trigger).toHaveFocus());
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Ligar" }));
  expect(await screen.findByText("1 mães ligadas.")).toHaveAttribute("role", "status");
  expect(screen.getByRole("button", { name: "Ligar 0 mães" })).toBeDisabled();
  expect(screen.getByText("Nenhuma mãe a ligar agora.")).toBeVisible();
  expect(getPatientStore().links.find((link) => link.patientId === minor.id)).toMatchObject({
    relationship: "mother",
    isLegal: true,
    isFinancial: true,
  });
});
it("número mudado recusa tudo e recarrega a prévia", async () => {
  mother();
  child("Mãe Sintética");
  mount();
  const user = await preview();
  await user.click(screen.getByRole("button", { name: "Ligar 1 mães" }));
  child("Mãe Sintética");
  await user.click(screen.getByRole("button", { name: "Ligar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("patient.mother_links_changed").message);
  expect(await screen.findByRole("button", { name: "Ligar 2 mães" })).toBeEnabled();
  expect(getPatientStore().links).toHaveLength(0);
  expect(calls.preview).toHaveBeenCalledTimes(2);
});
it("com zero a ligar, desabilita a ação", async () => {
  mount();
  await preview();
  expect(screen.getByRole("button", { name: "Ligar 0 mães" })).toBeDisabled();
  expect(screen.getByText("Nenhuma mãe a ligar agora.")).toBeVisible();
});
it("erro de rede seguido de Tentar de novo reutiliza a mesma chave e número", async () => {
  mother();
  child("Mãe Sintética");
  calls.apply.mockRejectedValueOnce(new TypeError("Network error"));
  mount();
  const user = await preview();
  await user.click(screen.getByRole("button", { name: "Ligar 1 mães" }));
  await user.click(screen.getByRole("button", { name: "Ligar" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("internal_error").message);
  await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
  await screen.findByText("1 mães ligadas.");
  expect(calls.apply).toHaveBeenCalledTimes(2);
  expect(calls.apply.mock.calls[0]).toEqual(calls.apply.mock.calls[1]);
  expect(calls.apply.mock.calls[0]).toEqual([{ expectedLinkable: 1 }, expect.any(String)]);
});
it("bloqueia clique duplo e anuncia andamento; lote seguinte recebe chave nova", async () => {
  mother();
  child("Mãe Sintética");
  const snapshot = await createPatientsMock(getMockSession()).motherLinksPreview();
  let resolve!: (value: C.MotherLinkResult) => void;
  calls.apply.mockReturnValueOnce(
    new Promise<C.MotherLinkResult>((r) => {
      resolve = r;
    }),
  );
  mount();
  const user = await preview();
  await user.click(screen.getByRole("button", { name: "Ligar 1 mães" }));
  const button = screen.getByRole("button", { name: "Ligar" });
  await user.dblClick(button);
  expect(calls.apply).toHaveBeenCalledTimes(1);
  expect(button).toBeDisabled();
  expect(screen.getByText("Ligando as mães…")).toHaveAttribute("role", "status");
  await act(async () => resolve({ linked: 1000, skipped: 2, preview: snapshot }));
  expect(screen.getByRole("status")).toHaveTextContent("1.000 mães ligadas. 2 puladas porque o cadastro mudou.");
  await user.click(screen.getByRole("button", { name: "Ligar 1 mães" }));
  await user.click(screen.getByRole("button", { name: "Ligar" }));
  await screen.findByText("1 mães ligadas.");
  expect(calls.apply.mock.calls[0]![1]).not.toBe(calls.apply.mock.calls[1]![1]);
});
it("falha na conferência permite tentar de novo", async () => {
  calls.preview.mockRejectedValueOnce(new Error());
  mount();
  await userEvent.click(screen.getByRole("button", { name: "Conferir" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  await screen.findByText("Nenhuma mãe a ligar agora.");
});
