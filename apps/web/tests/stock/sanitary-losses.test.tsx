import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import * as facade from "@/features/stock/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { StockLossesPage } from "@/features/stock/sanitary/losses";
import { recentPeriod } from "@/features/stock/sanitary/common";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("recharts", async (original) => {
  const actual = await original<typeof import("recharts")>();
  const { cloneElement } = await import("react");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      cloneElement(children, { width: 640, height: 256 } as object),
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/estoque/perdas");
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-11T15:00:00Z";
});
function mount(session = admin(), api = createStockMock(session)) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return render(
    <SessionProvider session={session}>
      <StockLossesPage />
    </SessionProvider>,
  );
}
it("navega para perdas e descartes, resume a fachada e mostra os seis recortes", async () => {
  const api = createStockMock(admin());
  const expected = await api.lossSummary({ unitId, ...recentPeriod("America/Maceio") });
  const spy = vi.spyOn(api, "lossSummary");
  mount(admin(), api);
  await screen.findByRole("heading", { name: "Resumo das perdas" });
  expect(
    within(screen.getByRole("navigation", { name: "Estoque" })).getByRole("link", { name: "Perdas" }),
  ).toHaveAttribute("href", "/estoque/perdas");
  expect(screen.getByRole("link", { name: "Descartes" })).toHaveAttribute("href", "/estoque/descartes");
  expect(screen.getByRole("heading", { name: "Doses perdidas" }).parentElement).toHaveTextContent(
    String(expected.totals.doses),
  );
  expect(screen.getByRole("heading", { name: "Aguardando descarte" }).closest("a")).toHaveAttribute(
    "href",
    "/estoque/descartes",
  );
  for (const [label, key] of [
    ["Mês", "byMonth"],
    ["Ano", "byYear"],
    ["Vacina", "byVaccine"],
    ["Unidade", "byUnit"],
    ["Motivo", "byReason"],
    ["Fornecedor", "bySupplier"],
  ] as const) {
    await userEvent.click(screen.getByRole("tab", { name: label }));
    const panel = screen.getByRole("tabpanel");
    for (const row of expected[key]) expect(within(panel).getByRole("cell", { name: row.label })).toBeVisible();
    expect(within(panel).getByRole("columnheader", { name: "Custo" })).toBeVisible();
  }
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Unidade" }), "");
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ unitId: undefined })));
  fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-01-01" } });
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ from: "2026-01-01" })));
  const calls = spy.mock.calls.length;
  fireEvent.change(screen.getByLabelText("Até"), { target: { value: "2025-12-01" } });
  expect(await screen.findByRole("alert")).toHaveTextContent("Informe datas válidas");
  expect(spy).toHaveBeenCalledTimes(calls);
});
it("não exibe custo sem permissão e mostra o vazio sem inventar valores", async () => {
  const session = admin();
  session.permissions = session.permissions.filter((p) => p !== "stock.costs.read");
  const api = createStockMock(session);
  const view = mount(session, api);
  await screen.findByRole("heading", { name: "Resumo das perdas" });
  expect(screen.queryByRole("heading", { name: "Custo das perdas" })).not.toBeInTheDocument();
  expect(screen.queryByRole("columnheader", { name: "Custo" })).not.toBeInTheDocument();
  expect(view.container.textContent).not.toContain("R$");
  fireEvent.change(screen.getByLabelText("De"), { target: { value: "2020-01-01" } });
  fireEvent.change(screen.getByLabelText("Até"), { target: { value: "2020-01-31" } });
  expect(await screen.findByText("Sem perdas neste recorte")).toBeVisible();
});
it("respeita financial da resposta consolidada mesmo para administrador e exibe divergência e fornecedor ausente", async () => {
  const api = createStockMock(admin());
  const data = await api.lossSummary({ unitId, ...recentPeriod("America/Maceio") });
  const row: C.StockLossSummaryRow = {
    key: "inventory_divergence",
    label: C.STOCK_LOSS_SUMMARY_INVENTORY_LABEL,
    doses: 3,
    cost: null,
    noCostDoses: 3,
    share: 100,
  };
  vi.spyOn(api, "lossSummary").mockResolvedValue({
    ...data,
    financial: false,
    byReason: [row],
    bySupplier: [{ ...row, key: "none", label: "Não atribuível" }],
  });
  mount(admin(), api);
  await screen.findByRole("heading", { name: "Resumo das perdas" });
  await userEvent.click(screen.getByRole("tab", { name: "Motivo" }));
  expect(screen.getByRole("cell", { name: C.STOCK_LOSS_SUMMARY_INVENTORY_LABEL })).toBeVisible();
  await userEvent.click(screen.getByRole("tab", { name: "Fornecedor" }));
  expect(screen.getByRole("cell", { name: "Não atribuível" })).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Custo" })).not.toBeInTheDocument();
});
it("oferece nova tentativa e não consulta sem stock.read", async () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "lossSummary").mockRejectedValueOnce(new Error("indisponível"));
  const view = mount(admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  await screen.findByRole("heading", { name: "Resumo das perdas" });
  view.unmount();
  spy.mockClear();
  const session = admin();
  session.permissions = [];
  mount(session, api);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(spy).not.toHaveBeenCalled();
});
it("calcula 90 dias inclusivos no fuso, inclusive na virada do dia", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T01:00:00Z"));
  expect(recentPeriod("America/Maceio")).toEqual({ from: "2026-09-12", to: "2026-12-10" });
  vi.useRealTimers();
});

it("preserva unidade e período do gráfico e filtra os registros do mês pelo teclado", async () => {
  const api = createStockMock(admin());
  window.history.replaceState(null, "", `/estoque/perdas?unitId=${unitId}&from=2026-01-01&to=2026-12-11`);
  const query = vi.spyOn(api, "lossSummary");
  mount(admin(), api);
  const table = await screen.findByRole("table", { name: "Perdas por mês" });
  expect(query).toHaveBeenCalledWith({ unitId, from: "2026-01-01", to: "2026-12-11" });
  const button = within(table).getByRole("button", { name: "12/2026" });
  button.focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(query).toHaveBeenLastCalledWith({ unitId, from: "2026-12-01", to: "2026-12-11" }));
  expect(await screen.findByRole("link", { name: "Ver registros de perda" })).toHaveAttribute(
    "href",
    `/estoque/historico?unitId=${unitId}&from=2026-12-01&to=2026-12-11&kind=loss`,
  );
});
