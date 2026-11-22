import { StrictMode, type ReactNode } from "react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { PatientDetail } from "@/features/patients/detail";
import { VaccinationCard, PrintVaccinationCard } from "@/features/applications/vaccination-card";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createPatientsMock } from "@/mocks/patients/data";
import { patientId, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { applicationsStore as db, resetApplicationsStore } from "@/mocks/applications/store";
import { createApplicationsData } from "@/mocks/applications/data";
import { installBrowserMocks } from "../browser-mocks";
const record = vi.hoisted(() => vi.fn());
vi.mock("@/features/applications/data", () => ({ createApplicationsData: () => ({ record }) }));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetPatientsStore();
  resetApplicationsStore();
  patientMockControls.latencyMs = 0;
  record.mockReset();
  record.mockResolvedValue({
    applications: [],
    externalDoses: [],
    status: C.vaccinationStatus({ birthDate: null, today: "2026-11-21", doses: [] }),
  });
});
const mount = (node: ReactNode, session = getMockSession()) =>
  render(
    <StrictMode>
      <SessionProvider session={session}>{node}</SessionProvider>
    </StrictMode>,
  );
const patient = () => createPatientsMock(getMockSession()).get(patientId(3));
async function application() {
  return createApplicationsData(getMockSession()).apply({
    unitId: getMockSession().activeUnitId!,
    entitlementId: db.entitlements[0]!.id,
    lotId: db.lots[0]!.lotId,
    dose: "D1",
    route: "intramuscular",
    site: "left_deltoid",
    screeningVersion: 1,
    screening: db.screening.questions.map((q) => ({ questionId: q.id, answer: "no" })),
  });
}
it("abre em Cadastro, lê uma vez na primeira abertura e atualiza explicitamente, sem persistência", async () => {
  const p = await patient();
  const user = userEvent.setup();
  const storage = vi.spyOn(Storage.prototype, "setItem");
  const consoleLog = vi.spyOn(console, "log");
  const url = window.location.href;
  mount(<PatientDetail patient={p} reload={vi.fn()} />);
  expect(screen.getByRole("tab", { name: "Cadastro" })).toHaveAttribute("aria-selected", "true");
  expect(record).not.toHaveBeenCalled();
  await user.click(screen.getByRole("tab", { name: "Cartão de vacinas" }));
  await screen.findByRole("heading", { name: "Histórico de aplicações" });
  expect(record).toHaveBeenCalledExactlyOnceWith(p.id);
  await user.click(screen.getByRole("tab", { name: "Cadastro" }));
  expect(screen.queryByRole("heading", { name: "Histórico de aplicações" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Cartão de vacinas" }));
  expect(record).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Atualizar" }));
  await waitFor(() => expect(record).toHaveBeenCalledTimes(2));
  expect(storage).not.toHaveBeenCalled();
  expect(consoleLog).not.toHaveBeenCalled();
  expect(window.location.href).toBe(url);
  storage.mockRestore();
  consoleLog.mockRestore();
});
it("não mostra a aba sem leitura e aceita a permissão de rede", async () => {
  const p = await patient();
  const session = {
    ...getMockSession(),
    permissions: [] as C.PermissionCode[],
    networkPermissions: [] as C.PermissionCode[],
  };
  const view = mount(<PatientDetail patient={p} reload={vi.fn()} />, session);
  expect(screen.queryByRole("tab", { name: "Cartão de vacinas" })).not.toBeInTheDocument();
  expect(record).not.toHaveBeenCalled();
  view.unmount();
  mount(<PatientDetail patient={p} reload={vi.fn()} />, { ...session, networkPermissions: ["applications.read"] });
  await userEvent.setup().click(screen.getByRole("tab", { name: "Cartão de vacinas" }));
  await screen.findByRole("heading", { name: "Histórico de aplicações" });
  expect(record).toHaveBeenCalledTimes(1);
});
it("trocar de unidade fecha a aba e descarta os dados sem nova leitura", async () => {
  const p = await patient();
  const user = userEvent.setup();
  const view = mount(<PatientDetail patient={p} reload={vi.fn()} />);
  await user.click(screen.getByRole("tab", { name: "Cartão de vacinas" }));
  await screen.findByRole("heading", { name: "Histórico de aplicações" });
  const session = { ...getMockSession(), activeUnitId: getMockSession().units[1]!.id };
  view.rerender(
    <StrictMode>
      <SessionProvider session={session}>
        <PatientDetail patient={p} reload={vi.fn()} />
      </SessionProvider>
    </StrictMode>,
  );
  expect(screen.getByRole("tab", { name: "Cadastro" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("heading", { name: "Histórico de aplicações" })).not.toBeInTheDocument();
  expect(record).toHaveBeenCalledTimes(1);
});
it("mostra erro de leitura, permite tentar novamente e navega pelas abas com teclado", async () => {
  record.mockRejectedValueOnce(new Error("Falha sintética"));
  mount(<PatientDetail patient={await patient()} reload={vi.fn()} />);
  const user = userEvent.setup();
  screen.getByRole("tab", { name: "Cadastro" }).focus();
  await user.keyboard("{ArrowRight}");
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: "Imprimir cartão" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Atualizar" }));
  await screen.findByRole("heading", { name: "Histórico de aplicações" });
  expect(record).toHaveBeenCalledTimes(2);
});
it("preenche as cinco linhas no fuso da unidade, mantém CPF mascarado e encontra o pai no vínculo", async () => {
  const p = await patient();
  const a = await application();
  a.applied.at = "2026-11-22T01:00:00Z";
  mount(<VaccinationCard patient={p} items={[a]} timezone="UTC" />);
  const slot = within(screen.getByRole("group", { name: "Hepatite B · 1ª dose" }));
  for (const text of [
    "Lab.",
    "Lote",
    "Dose",
    "Data",
    "Ass.",
    "Fabricante de teste",
    "LOTE-TESTE-1",
    C.APPLICATION_DOSE_LABELS.D1,
    "21/11/2026",
    `${a.applied.name} · COREN 123456/AL`,
  ])
    expect(slot.getAllByText(text)[0]).toBeVisible();
  const cover = within(screen.getByRole("region", { name: "Capa do cartão" }));
  expect(cover.getByText("Bruno Família Exemplo")).toBeVisible();
  expect(cover.getByText(p.cpfHint!)).toBeVisible();
  expect(screen.queryByRole("region", { name: "Outras vacinas" })).not.toBeInTheDocument();
});
it.each([
  { motherUndeclared: true, motherName: "Mãe Exemplo", expected: "Mãe não declarada" },
  { motherUndeclared: false, motherName: "Mãe Exemplo", expected: "Mãe Exemplo" },
  { motherUndeclared: false, motherName: null, expected: "" },
])("capa: mãe com declaração $motherUndeclared e nome $motherName", async ({ expected, ...mother }) => {
  const p = { ...(await patient()), ...mother };
  mount(<VaccinationCard patient={p} items={[]} timezone="America/Maceio" />);
  const cover = within(screen.getByRole("region", { name: "Capa do cartão" }));
  expect(cover.getByText("Nome da mãe").nextElementSibling).toHaveTextContent(new RegExp(`^${expected}$`));
});
it("deixa em branco o pai sem vínculo vigente, informa CPF ausente e exclui estornadas", async () => {
  const p = await patient();
  p.guardians = p.guardians.map((g) => ({ ...g, endedAt: "2026-11-20T12:00:00Z" }));
  p.cpfHint = null;
  const a = await application();
  a.reversed = { ...a.applied, reason: "Registro corrigido" };
  mount(<VaccinationCard patient={p} items={[a]} timezone="America/Maceio" />);
  expect(screen.getByText("Nome do pai").nextElementSibling?.textContent?.trim()).toBe("");
  expect(screen.getByText("Ainda sem CPF")).toBeVisible();
  expect(
    within(screen.getByRole("group", { name: "Hepatite B · 1ª dose" })).getByText("sem registro"),
  ).toBeInTheDocument();
  expect(screen.queryByText("LOTE-TESTE-1")).not.toBeInTheDocument();
});
it("leva a vacina sem linha para Outras vacinas e imprime capa e duas grades com títulos compartilhados", async () => {
  const p = await patient();
  const a = await application();
  a.vaccine.cardGroup = null;
  const view = mount(<PrintVaccinationCard patient={p} items={[a]} timezone="America/Maceio" onClose={vi.fn()} />);
  const root = within(document.querySelector<HTMLElement>(".applications-booklet")!);
  expect(root.getByLabelText("Capa do cartão")).toBeInTheDocument();
  for (const index of [1, 2]) expect(root.getByLabelText(`Grade ${index} do cartão`)).toBeInTheDocument();
  expect(root.getByText("Hexavalente / Pentavalente", { selector: "th" })).toHaveAttribute("colspan", "4");
  const others = within(root.getByLabelText("Outras vacinas"));
  expect(others.getByText(a.vaccine.name)).toBeInTheDocument();
  expect(others.getByText("LOTE-TESTE-1")).toBeInTheDocument();
  expect(root.getByAltText("Saúde Livre")).toHaveAttribute("src", "/brand/saude-livre-marca-branca.png");
  expect(root.getAllByRole("group", { hidden: true })).toHaveLength(C.VACCINATION_CARD_PAGES.flat(2).length);
  view.unmount();
  expect(document.body).not.toHaveClass("applications-printing");
});
