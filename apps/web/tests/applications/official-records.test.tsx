import { createRequire } from "node:module";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { OfficialRecordsPage } from "@/features/applications/official-records";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { applicationsStore as db, resetApplicationsStore, applicationId } from "@/mocks/applications/store";
import { createApplicationsData } from "@/mocks/applications/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { visibleNavigation } from "@/config/navigation";
import { installBrowserMocks } from "../browser-mocks";
const calls = vi.hoisted(() => ({ list: vi.fn(), summary: vi.fn(), retry: vi.fn() }));
vi.mock("@/features/applications/data", async () => {
  const mock = await import("@/mocks/applications/data");
  return {
    createApplicationsData: (session: C.SessionContext) => {
      const api = mock.createApplicationsData(session);
      return {
        ...api,
        officialRecords: (q: Parameters<typeof api.officialRecords>[0]) => calls.list(q) ?? api.officialRecords(q),
        officialRecordSummary: () => calls.summary() ?? api.officialRecordSummary(),
        retryOfficialRecords: (ids: string[]) => calls.retry(ids) ?? api.retryOfficialRecords(ids),
      };
    },
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(async () => {
  resetApplicationsStore();
  vi.resetAllMocks();
  const api = createApplicationsData(getMockSession());
  await api.apply({
    unitId: getMockSession().activeUnitId!,
    entitlementId: db.entitlements[0]!.id,
    lotId: db.lots[0]!.lotId,
    dose: "D1",
    route: "intramuscular",
    site: "left_deltoid",
    screeningVersion: 1,
    screening: db.screening.questions.map((q) => ({ questionId: q.id, answer: "no" })),
  });
  const a = db.applications[0]!;
  a.applied.at = "2026-11-19T02:30:00Z";
  a.officialRecord!.status = "error";
  a.officialRecord!.error = { code: "RNDS-FALTA", message: "Falta o CNS do vacinador." };
});
const mount = (session = getMockSession()) =>
  render(
    <SessionProvider session={session}>
      <OfficialRecordsPage />
    </SessionProvider>,
  );
const ready = () => screen.findByRole("table");
const rowChecks = () => within(screen.getByRole("table")).getAllByRole("checkbox");
it("mostra contagens, fuso local, pessoa, erro e rótulo simulado sem confirmação oficial", async () => {
  const original = db.applications[0]!;
  db.applications.push({
    ...original,
    id: applicationId(999),
    officialRecord: {
      ...original.officialRecord!,
      status: "confirmed",
      environment: "simulated",
      externalId: "SIM-TESTE",
      error: null,
    },
  });
  mount();
  await ready();
  expect(screen.getByRole("button", { name: "1 Com erro" })).toBeVisible();
  expect(screen.getByRole("button", { name: /1 Atrasados/ })).toHaveClass("text-warning");
  const table = within(screen.getByRole("table"));
  expect(table.getAllByText("18/11/2026, 23:30")).toHaveLength(2);
  expect(table.getByText(C.officialRecordLabel({ status: "confirmed", environment: "simulated" }))).toBeVisible();
  expect(table.queryByText("Envio confirmado")).not.toBeInTheDocument();
  expect(table.getAllByRole("link")[0]).toHaveAttribute("href", `/pacientes/${original.patient.personId}`);
  expect(table.getByText(/RNDS-FALTA/)).toHaveTextContent("Falta o CNS do vacinador.");
});
it("não permite reprocessar um envio sem confirmação do destino", async () => {
  db.applications[0]!.officialRecord!.error = { code: "RNDS-CONFERIR", message: "Consulte o registro de origem." };
  mount();
  await ready();
  const table = within(screen.getByRole("table"));
  expect(table.getByText("A conferir")).toBeVisible();
  expect(table.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Reprocessar/ })).not.toBeInTheDocument();
});
it("filtra por situação, tipo, atraso e período local sem URL", async () => {
  const user = userEvent.setup();
  mount();
  await ready();
  await user.click(screen.getByRole("button", { name: /1 Atrasados/ }));
  await waitFor(() => expect(calls.list).toHaveBeenLastCalledWith(expect.objectContaining({ late: "true" })));
  await user.click(screen.getByRole("button", { name: "1 Com erro" }));
  await waitFor(() =>
    expect(calls.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "error", late: undefined })),
  );
  fireEvent.change(screen.getByLabelText("Data da aplicação de"), { target: { value: "2026-11-18" } });
  fireEvent.change(screen.getByLabelText("Data da aplicação até"), { target: { value: "2026-11-18" } });
  await ready();
  expect(screen.queryByText("Nenhum envio neste filtro.")).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Tipo"), "cancel");
  await screen.findByText("Nenhum envio neste filtro.");
  fireEvent.change(screen.getByLabelText("Data da aplicação até"), { target: { value: "2026-11-17" } });
  expect(screen.getByRole("alert")).toHaveTextContent("A data final");
  expect(window.location.search).toBe("");
});
it("aberta pelo aviso do sino, já vem só com os atrasados; o perto do prazo mostra a lista toda (ADR-0072)", async () => {
  window.history.replaceState(null, "", "/aplicacoes/envios?prazo=atrasadas");
  const view = mount();
  await ready();
  expect(calls.list).toHaveBeenLastCalledWith(expect.objectContaining({ late: "true" }));
  expect(screen.getByRole("checkbox", { name: "Só atrasados" })).toBeChecked();
  view.unmount();
  window.history.replaceState(null, "", "/aplicacoes/envios?prazo=perto");
  calls.list.mockClear();
  mount();
  await ready();
  expect(calls.list.mock.calls.every(([q]) => !(q as { late?: string }).late)).toBe(true);
  window.history.replaceState(null, "", "/");
});
it("pagina por cursor, confirma uma vez e atualiza a fila e contagens", async () => {
  const first = db.applications[0]!;
  for (let i = 0; i < 31; i++)
    db.applications.push({ ...first, id: applicationId(200 + i), officialRecord: { ...first.officialRecord! } });
  const user = userEvent.setup();
  mount();
  await ready();
  expect(rowChecks()).toHaveLength(30);
  await user.click(screen.getByRole("button", { name: "Carregar mais" }));
  await waitFor(() => expect(rowChecks()).toHaveLength(32));
  expect(calls.list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: expect.any(String), limit: 30 }));
  await user.click(screen.getByLabelText("Selecionar todos com erro na página"));
  await user.click(screen.getByRole("button", { name: "Reprocessar selecionados (32)" }));
  expect(calls.retry).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(calls.retry).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Reprocessar selecionados (32)" }));
  await user.click(screen.getByRole("button", { name: "Confirmar reprocessamento" }));
  await screen.findByText("32 voltaram para a fila. 0 sem mudança.");
  expect(calls.retry).toHaveBeenCalledTimes(1);
  await screen.findByRole("button", { name: "32 Aguardando" });
});
it("limita a seleção em 100, mesmo carregando mais páginas", async () => {
  const first = db.applications[0]!;
  for (let i = 0; i < 100; i++)
    db.applications.push({ ...first, id: applicationId(200 + i), officialRecord: { ...first.officialRecord! } });
  const user = userEvent.setup();
  mount();
  await ready();
  for (const length of [60, 90, 101]) {
    await user.click(screen.getByRole("button", { name: "Carregar mais" }));
    await waitFor(() => expect(rowChecks()).toHaveLength(length));
  }
  await user.click(screen.getByLabelText("Selecionar todos com erro na página"));
  expect(rowChecks().filter((c) => c.getAttribute("aria-checked") === "true")).toHaveLength(100);
  expect(rowChecks().filter((c) => c.hasAttribute("disabled"))).toHaveLength(1);
});
it("oferece nova tentativa em falha de carga e preserva seleção em falha do lote", async () => {
  calls.list.mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  const user = userEvent.setup();
  mount();
  await user.click(await screen.findByRole("button", { name: /Tentar/ }));
  await ready();
  await user.click(rowChecks()[0]!);
  await user.click(screen.getByRole("button", { name: /Reprocessar selecionados/ }));
  calls.retry.mockRejectedValueOnce(new ProblemError(problemFromCode("access.forbidden")));
  await user.click(screen.getByRole("button", { name: "Confirmar reprocessamento" }));
  await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("alert")).toBeVisible());
  expect(screen.getByRole("button", { name: "Confirmar reprocessamento" })).toBeEnabled();
});
it("não busca sem leitura e não oferece seleção sem escrita", async () => {
  const session = getMockSession();
  session.permissions = [];
  session.networkPermissions = [];
  const view = mount(session);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(calls.list).not.toHaveBeenCalled();
  expect(calls.summary).not.toHaveBeenCalled();
  expect(
    visibleNavigation([])
      .flatMap((g) => g.items)
      .some((i) => i.href === "/aplicacoes/envios"),
  ).toBe(false);
  expect(
    visibleNavigation(["applications.read"])
      .flatMap((g) => g.items)
      .some((i) => i.href === "/aplicacoes/envios"),
  ).toBe(true);
  expect(
    visibleNavigation(["applications.write"])
      .flatMap((g) => g.items)
      .some((i) => i.href === "/aplicacoes/envios"),
  ).toBe(false);
  view.unmount();
  session.permissions = ["applications.read"];
  mount(session);
  await ready();
  expect(screen.queryByRole("button", { name: /Reprocessar/ })).not.toBeInTheDocument();
  expect(within(screen.getByRole("table")).queryByRole("checkbox")).not.toBeInTheDocument();
});
it("mock lista e reprocessa cancelamentos separadamente, e conta sem mudança", async () => {
  const original = db.applications[0]!;
  original.officialRecord!.cancellation = { ...original.officialRecord!, status: "error" };
  const api = createApplicationsData(getMockSession());
  const page = await api.officialRecords({ kind: "cancel" });
  expect(page.items).toHaveLength(1);
  expect(await api.retryOfficialRecords([page.items[0]!.outboxId])).toEqual({ retried: 1, skipped: 0 });
  expect(original.officialRecord!.status).toBe("error");
  expect(await api.retryOfficialRecords([page.items[0]!.outboxId])).toEqual({ retried: 0, skipped: 1 });
});
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (el: Element, options: object) => Promise<{ violations: unknown[] }>;
};
it("painel e confirmação passam no axe estrutural WCAG 2.2 AA", async () => {
  const user = userEvent.setup();
  const { container } = mount();
  await ready();
  const options = {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] },
    rules: { "color-contrast": { enabled: false } },
  };
  expect((await axe.run(container, options)).violations).toEqual([]);
  await user.click(rowChecks()[0]!);
  await user.click(screen.getByRole("button", { name: /Reprocessar selecionados/ }));
  expect((await axe.run(screen.getByRole("dialog"), options)).violations).toEqual([]);
});

it("mostra esqueleto e ignora a resposta de um filtro anterior", async () => {
  let resolve!: (page: C.OfficialRecordPage) => void;
  const original = await createApplicationsData(getMockSession()).officialRecords();
  calls.list.mockReturnValueOnce(
    new Promise<C.OfficialRecordPage>((done) => {
      resolve = done;
    }),
  );
  const user = userEvent.setup();
  mount();
  expect(screen.getAllByText("Carregando envios…").length).toBeGreaterThan(0);
  await user.selectOptions(screen.getByLabelText("Tipo"), "cancel");
  await screen.findByText("Nenhum envio neste filtro.");
  resolve(original);
  await waitFor(() => expect(screen.queryByRole("table")).not.toBeInTheDocument());
});
it("limpa seleção ao filtrar e mostra o resultado sem mudança", async () => {
  const user = userEvent.setup();
  mount();
  await ready();
  await user.click(rowChecks()[0]!);
  await user.selectOptions(screen.getByLabelText("Situação"), "error");
  await ready();
  expect(screen.getByRole("button", { name: "Reprocessar selecionados (0)" })).toBeDisabled();
  await user.click(rowChecks()[0]!);
  await user.click(screen.getByRole("button", { name: "Reprocessar selecionados (1)" }));
  db.applications[0]!.officialRecord!.status = "processing";
  await user.click(screen.getByRole("button", { name: "Confirmar reprocessamento" }));
  await screen.findByText("0 voltaram para a fila. 1 sem mudança.");
  await screen.findByText("Nenhum envio neste filtro.");
});
it("avisa acesso negado pela API e permite repetir a carga das contagens", async () => {
  calls.summary.mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  const user = userEvent.setup();
  const view = mount();
  await user.click(await screen.findByRole("button", { name: /Tentar/ }));
  await screen.findByRole("button", { name: "1 Com erro" });
  view.unmount();
  calls.list.mockRejectedValueOnce(new ProblemError(problemFromCode("access.forbidden")));
  mount();
  await screen.findByText("Você não tem acesso a esta área");
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});
it("preserva a página carregada quando a próxima falha e permite tentar de novo", async () => {
  const first = db.applications[0]!;
  for (let i = 0; i < 30; i++)
    db.applications.push({ ...first, id: applicationId(200 + i), officialRecord: { ...first.officialRecord! } });
  const user = userEvent.setup();
  mount();
  await ready();
  calls.list.mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  await user.click(screen.getByRole("button", { name: "Carregar mais" }));
  await screen.findByRole("button", { name: /Tentar/ });
  expect(rowChecks()).toHaveLength(30);
  await user.click(screen.getByRole("button", { name: /Tentar/ }));
  await waitFor(() => expect(rowChecks()).toHaveLength(31));
});
