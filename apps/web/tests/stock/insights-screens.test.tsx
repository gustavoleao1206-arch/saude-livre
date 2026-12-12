import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { createStockMock } from "@/mocks/supplies/stock";
import * as facade from "@/features/stock/data";
import { StockInsightsPage } from "@/features/stock/insights/dashboard";
import { DataChart } from "@/features/stock/insights/chart";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";
const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock("recharts", async (original) => {
  const actual = await original<typeof import("recharts")>();
  const { cloneElement } = await import("react");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      cloneElement(children, { width: 560, height: 280 } as object),
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  push.mockClear();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  window.history.replaceState(null, "", "/estoque/graficos?meses=6");
});
function mount(session = admin(), api = createStockMock(session)) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return render(
    <SessionProvider session={session}>
      <StockInsightsPage />
    </SessionProvider>,
  );
}
it("cada gráfico tem imagem descrita e tabela equivalente, cabeçalhos e rolagem focável", async () => {
  const api = createStockMock(admin());
  const center = await api.center({ unitId, periodDays: "90" });
  const ranking = center.rows
    .slice(0, 2)
    .map((r) => ({ vaccineId: r.vaccineId, vaccineName: r.vaccineName, doses: 10 }));
  vi.spyOn(api, "center").mockResolvedValue({
    ...center,
    kpis: { ...center.kpis, management: { ...center.kpis.management, topOutflow: ranking, bottomOutflow: ranking } },
  });
  const profitability = await api.profitability({ unitId, periodDays: "90" });
  vi.spyOn(api, "profitability").mockResolvedValue({
    ...profitability,
    byMonth: [
      {
        key: "2026-11",
        label: "nov/2026",
        revenue: "100.00",
        cardFees: "0.00",
        contribution: "30.00",
        contributionMarginPct: 30,
        grossMarginPct: 40,
      },
    ],
    rows: profitability.rows.map((r, i) => ({
      ...r,
      contributionMarginPct: 10 + i,
      realized: { ...r.realized, contributionMarginPct: 5 + i },
    })),
  });
  mount(admin(), api);
  await screen.findByRole("table", { name: "Maiores margens" });
  const titles = [
    "Entradas e saídas por mês",
    "Valor do estoque e custo médio",
    "Preço médio de aquisição",
    "Vendas por mês (sazonalidade)",
    "Previsão para os próximos 30 dias — estimativa",
    "Margem de contribuição por mês",
    "Maiores margens",
    "Menores margens",
    "Validade por faixa",
    "Distribuição por unidade",
    "Mais saída",
    "Menos saída",
    "Perdas por mês",
  ];
  for (const title of titles) {
    const table = await screen.findByRole("table", { name: title });
    expect(
      screen.getByRole("img", { name: (name) => name.startsWith(title + ",") || name.startsWith(title + ".") }),
    ).toBeVisible();
    expect(table.parentElement).toHaveAttribute("tabindex", "0");
    expect(table.parentElement).toHaveAccessibleName(title);
    for (const header of within(table).getAllByRole("columnheader")) expect(header).toHaveAttribute("scope", "col");
    expect(within(table).getAllByRole("link")[0]).toHaveAttribute("href");
  }
  expect(screen.getByText(/Há doses sem custo/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Gráficos" })).toHaveAttribute("aria-current", "page");
});
it("linha, link com teclado e barra abrem detalhe com unidade, vacina e limites do mês", async () => {
  const api = createStockMock(admin());
  const vaccineId = (await api.center({ unitId })).rows.find((r) => r.physical > 0)!.vaccineId;
  window.history.replaceState(null, "", `/estoque/graficos?unidade=0&meses=6&vacina=${vaccineId}`);
  mount(admin(), api);
  const table = await screen.findByRole("table", { name: "Entradas e saídas por mês" });
  const link = within(table).getByRole("link", { name: "nov/2026" });
  const target = `/estoque/historico?unitId=0&from=2026-11-01&to=2026-11-13&vaccineId=${vaccineId}`;
  expect(link).toHaveAttribute("href", target);
  link.focus();
  const clicked = vi.fn((e: Event) => e.preventDefault());
  link.addEventListener("click", clicked);
  await userEvent.keyboard("{Enter}");
  expect(clicked).toHaveBeenCalledOnce();
  fireEvent.click(link.closest("tr")!.querySelector("td")!);
  expect(push).toHaveBeenLastCalledWith(target);
  const image = screen.getByRole("img", { name: /^Entradas e saídas por mês/ });
  await waitFor(() => expect(image.querySelectorAll(".recharts-rectangle").length).toBeGreaterThan(0));
  const bars = image.querySelectorAll(".recharts-rectangle");
  expect(bars.length).toBeGreaterThan(0);
  fireEvent.click(bars[bars.length - 1]!);
  expect(push).toHaveBeenLastCalledWith(target);
});
it("filtros ficam na URL somente como códigos e voltar restaura a consulta", async () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "insights");
  const expected = await api.insights({ unitId });
  mount(admin(), api);
  await screen.findByRole("table", { name: "Entradas e saídas por mês" });
  await userEvent.selectOptions(screen.getByLabelText("Período"), "24");
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), "0");
  await userEvent.selectOptions(screen.getByLabelText("Vacina"), expected.forecast.rows[0]!.vaccineId);
  await waitFor(() =>
    expect(spy).toHaveBeenLastCalledWith({
      unitId: undefined,
      months: "24",
      vaccineId: expected.forecast.rows[0]!.vaccineId,
    }),
  );
  expect([...new URLSearchParams(window.location.search).keys()].sort()).toEqual(["meses", "unidade", "vacina"]);
  act(() => {
    window.history.replaceState(null, "", `/estoque/graficos?unidade=${unitId}&meses=12`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith({ unitId, months: "12", vaccineId: undefined }));
  expect(screen.getByLabelText("Período")).toHaveValue("12");
});
it("sem custos não há séries monetárias nem consulta de margens; sem vendas há aviso", async () => {
  const session = getMockSession("aplicador");
  const api = createStockMock(session);
  const margins = vi.spyOn(api, "profitability");
  const { container } = mount(session, api);
  await screen.findByRole("table", { name: "Perdas por mês" });
  expect(container.textContent).not.toContain("R$");
  expect(screen.queryByRole("img", { name: /^Margem/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("img", { name: /^Vendas por mês/ })).not.toBeInTheDocument();
  expect(screen.getAllByText(/custos de todas as unidades/).length).toBeGreaterThan(0);
  expect(
    screen.getByText("As vendas aparecem só para quem tem acesso às vendas nas unidades da consulta."),
  ).toBeVisible();
  expect(margins).not.toHaveBeenCalled();
  expect(
    within(screen.getByRole("table", { name: "Valor do estoque e custo médio" })).queryByRole("columnheader", {
      name: /R\$/,
    }),
  ).not.toBeInTheDocument();
});
it("previsão explicita estimativa, janela, método, histórico e quantidades aproximadas", async () => {
  mount();
  const table = await screen.findByRole("table", { name: "Previsão para os próximos 30 dias — estimativa" });
  expect(screen.getByText(`13/11/2026 a 13/12/2026. ${C.STOCK_INSIGHT_FORECAST_METHOD}`)).toBeVisible();
  expect(table).toHaveTextContent("≈");
  expect(table).toHaveTextContent(C.STOCK_INSIGHT_HISTORY_LABELS.none);
  for (const link of within(table).getAllByRole("link"))
    expect(link.getAttribute("href")).toMatch(/^\/compras\/sugestao\?unitId=/);
});
it("vazio não inventa séries; erro tem nova tentativa e carregamento tem esqueleto", async () => {
  const api = createStockMock(admin());
  const data = await api.insights({ unitId });
  const spy = vi
    .spyOn(api, "insights")
    .mockRejectedValueOnce(new Error("indisponível"))
    .mockResolvedValue({
      ...data,
      flows: [],
      stock: [],
      acquisition: [],
      sales: { available: true, rows: [] },
      forecast: { ...data.forecast, rows: [] },
    });
  mount(admin(), api);
  expect(screen.getByRole("status", { name: "Carregando dados do estoque" })).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  await waitFor(() => expect(screen.getAllByText("Sem dados nesta seleção.").length).toBeGreaterThanOrEqual(5));
  expect(spy).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("img", { name: /^Entradas e saídas/ })).not.toBeInTheDocument();
});
it("validação local e da API fica junto do filtro", async () => {
  window.history.replaceState(null, "", "/estoque/graficos?meses=7");
  const api = createStockMock(admin());
  const spy = vi
    .spyOn(api, "insights")
    .mockRejectedValue(
      new ProblemError(
        problemFromCode("validation_failed", { errors: [{ path: "vaccineId", message: "Vacina não encontrada" }] }),
      ),
    );
  mount(admin(), api);
  expect(screen.getByLabelText("Período")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByText("Use 6, 12 ou 24 meses")).toBeVisible();
  expect(spy).not.toHaveBeenCalled();
  await userEvent.selectOptions(screen.getByLabelText("Período"), "6");
  await screen.findByText("Vacina não encontrada");
  expect(screen.getByLabelText("Vacina")).toHaveAccessibleDescription("Vacina não encontrada");
});
it("stock.read bloqueia a página sem consultar a fachada", () => {
  const session = { ...admin(), permissions: [] };
  const api = createStockMock(session);
  const spy = vi.spyOn(api, "insights");
  mount(session, api);
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(spy).not.toHaveBeenCalled();
});
it("financial falso domina valores recebidos e permissão de margem usa a unidade do filtro", async () => {
  const session = admin();
  const remote = session.units[1]!;
  session.units = session.units.map((u) => ({
    ...u,
    permissions: u.id === remote.id ? ["stock.read"] : session.permissions,
  }));
  window.history.replaceState(null, "", `/estoque/graficos?unidade=${remote.id}`);
  const api = createStockMock(session);
  const data = await api.insights({ unitId });
  vi.spyOn(api, "insights").mockResolvedValue({ ...data, financial: false });
  const margin = vi.spyOn(api, "profitability");
  mount(session, api);
  const table = await screen.findByRole("table", { name: "Valor do estoque e custo médio" });
  expect(table).not.toHaveTextContent("R$");
  expect(margin).not.toHaveBeenCalled();
});
it("valores nulos na tabela permanecem ausentes, nunca viram zero", () => {
  render(
    <DataChart
      title="Margens ausentes"
      rows={[{ id: "a", label: "Vacina sintética", href: "/estoque/rentabilidade", values: { margin: null } }]}
      series={[{ key: "margin", label: "Margem (%)", type: "percent" }]}
    />,
  );
  const table = screen.getByRole("table", { name: "Margens ausentes" });
  expect(table).toHaveTextContent("—");
  expect(table).not.toHaveTextContent("0,0%");
});
