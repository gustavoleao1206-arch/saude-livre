import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { SexBackfillCard } from "@/features/admin/imports/sex-backfill-card";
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
        sexBackfillPreview: () => calls.preview() ?? api.sexBackfillPreview(),
        applySexBackfill: (input: C.SexBackfillApplyRequest, key: string) =>
          calls.apply(input, key) ?? api.applySexBackfill(input, key),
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
/** Paciente sem sexo: o mock do web deduz pelo primeiro nome, como a API (ADR-0052). */
function semSexo(fullName: string) {
  const person = emptyPerson({ fullName, birthDate: `${year - 30}-01-01`, sex: undefined, isPatient: true });
  getPatientStore().people.push(person);
  return person;
}
const mount = () => render(<SexBackfillCard session={getMockSession()} />);
async function preview() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Conferir" }));
  await screen.findByText(/Conferido às/);
  return user;
}

it("Conferir mostra as contagens, sem nomes, e só consulta ao clicar", async () => {
  semSexo("Ana Sintética Teste");
  semSexo("Bruno Sintético Teste");
  semSexo("Xpto Sintético Teste");
  mount();
  expect(calls.preview).not.toHaveBeenCalled();
  await preview();
  const esperado: [string, number][] = [
    ["Pacientes sem o sexo informado", 3],
    ["O primeiro nome resolve", 2],
    ["Feminino", 1],
    ["Masculino", 1],
    ["Nome usado nos dois sexos ou fora da lista", 1],
  ];
  for (const [label, count] of esperado) {
    expect(screen.getByText(`${label}:`).parentElement).toHaveTextContent(`${label}:${count}`);
  }
  for (const person of getPatientStore().people) expect(document.body).not.toHaveTextContent(person.fullName);
});

it("confirma antes de preencher, diz que é dedução, atualiza a prévia e anuncia o sucesso", async () => {
  const ana = semSexo("Ana Sintética Teste");
  mount();
  const user = await preview();
  const trigger = screen.getByRole("button", { name: "Preencher 1 cadastro" });
  await user.click(trigger);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  expect(dialog).toHaveTextContent("deduzido do primeiro nome, não informado pelo paciente");
  expect(calls.apply).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Voltar" }));
  await waitFor(() => expect(trigger).toHaveFocus());
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Preencher" }));
  expect(await screen.findByText("1 cadastro preenchido.")).toHaveAttribute("role", "status");
  expect(screen.getByRole("button", { name: "Preencher 0 cadastros" })).toBeDisabled();
  expect(screen.getByText("Nada a preencher agora.")).toBeVisible();
  expect(getPatientStore().people.find((p) => p.id === ana.id)?.sex).toBe("female");
});

it("número mudado recusa tudo e recarrega a prévia", async () => {
  semSexo("Ana Sintética Teste");
  mount();
  const user = await preview();
  await user.click(screen.getByRole("button", { name: "Preencher 1 cadastro" }));
  semSexo("Bruno Sintético Teste");
  await user.click(screen.getByRole("button", { name: "Preencher" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("patient.sex_backfill_changed").message);
  expect(await screen.findByRole("button", { name: "Preencher 2 cadastros" })).toBeEnabled();
  expect(getPatientStore().people.every((p) => !p.sex)).toBe(true);
  expect(calls.preview).toHaveBeenCalledTimes(2);
});

it("com zero a preencher, desabilita a ação", async () => {
  semSexo("Xpto Sintético Teste");
  mount();
  await preview();
  expect(screen.getByRole("button", { name: "Preencher 0 cadastros" })).toBeDisabled();
  expect(screen.getByText("Nada a preencher agora.")).toBeVisible();
});

it("erro de rede seguido de Tentar de novo reutiliza a mesma chave e número", async () => {
  semSexo("Ana Sintética Teste");
  calls.apply.mockRejectedValueOnce(new TypeError("Network error"));
  mount();
  const user = await preview();
  await user.click(screen.getByRole("button", { name: "Preencher 1 cadastro" }));
  await user.click(screen.getByRole("button", { name: "Preencher" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("internal_error").message);
  await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
  await screen.findByText("1 cadastro preenchido.");
  expect(calls.apply).toHaveBeenCalledTimes(2);
  expect(calls.apply.mock.calls[0]).toEqual(calls.apply.mock.calls[1]);
  expect(calls.apply.mock.calls[0]).toEqual([{ expectedFillable: 1 }, expect.any(String)]);
});

it("bloqueia clique duplo e anuncia andamento; lote seguinte recebe chave nova", async () => {
  semSexo("Ana Sintética Teste");
  const snapshot = await createPatientsMock(getMockSession()).sexBackfillPreview();
  let resolve!: (value: C.SexBackfillResult) => void;
  calls.apply.mockReturnValueOnce(
    new Promise<C.SexBackfillResult>((r) => {
      resolve = r;
    }),
  );
  mount();
  const user = await preview();
  await user.click(screen.getByRole("button", { name: "Preencher 1 cadastro" }));
  const button = screen.getByRole("button", { name: "Preencher" });
  await user.dblClick(button);
  expect(calls.apply).toHaveBeenCalledTimes(1);
  expect(button).toBeDisabled();
  expect(screen.getByText("Preenchendo os cadastros…")).toHaveAttribute("role", "status");
  await act(async () => resolve({ filled: 1000, skipped: 2, preview: snapshot }));
  expect(screen.getByRole("status")).toHaveTextContent(
    "1.000 cadastros preenchidos. 2 pulados porque o cadastro mudou.",
  );
  await user.click(screen.getByRole("button", { name: "Preencher 1 cadastro" }));
  await user.click(screen.getByRole("button", { name: "Preencher" }));
  await screen.findByText("1 cadastro preenchido.");
  expect(calls.apply.mock.calls[0]![1]).not.toBe(calls.apply.mock.calls[1]![1]);
});

it("falha na conferência permite tentar de novo", async () => {
  calls.preview.mockRejectedValueOnce(new Error());
  mount();
  await userEvent.click(screen.getByRole("button", { name: "Conferir" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  await screen.findByText("Nada a preencher agora.");
});
