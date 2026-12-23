import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { createStockMock } from "@/mocks/supplies/stock";
import * as facade from "@/features/stock/data";
import { OverviewPage, alertHref } from "@/features/stock/overview";
import { CurrentStockPage } from "@/features/stock/center/current";
import { StockLotsPage } from "@/features/stock/center/lots";
import { StockExpiring } from "@/features/dashboard/stock-expiring";
import { number } from "@/features/stock/center/common";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId, receipt } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("recharts", async (original) => {
  const actual = await original<typeof import("recharts")>();
  const { cloneElement } = await import("react");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      cloneElement(children, { width: 640, height: 280 } as object),
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-08T15:00:00Z";
  window.history.replaceState(null, "", "/estoque");
});
afterEach(() => vi.useRealTimers());
function mount(ui: ReactNode, session = admin(), api = createStockMock(session)) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return render(<SessionProvider session={session}>{ui}</SessionProvider>);
}
it("painel mostra os números da fachada, valores e links filtrados", async () => {
  const api = createStockMock(admin());
  const expected = await api.center({ unitId, periodDays: "90" });
  mount(<OverviewPage />, admin(), api);
  await screen.findByRole("heading", { name: "Quantidades" });
  for (const [label, key] of [
    ["Vacinas ativas", "vaccines"],
    ["Doses físicas", "physical"],
    ["Disponíveis", "available"],
    ["Reservadas", "reserved"],
    ["Em quarentena", "quarantine"],
    ["Vencidas", "expired"],
    ["Em trânsito", "inTransit"],
    ["Vencem em até 30 dias", "expiringSoon"],
    ["Sem estoque", "out"],
    ["Críticas", "critical"],
    ["Baixas", "low"],
    ["Excesso", "excess"],
  ] as const) {
    expect(screen.getByRole("heading", { name: label }).closest("a")).toHaveTextContent(
      number(expected.kpis.quantity[key]),
    );
  }
  const link = screen.getByRole("heading", { name: "Críticas" }).closest("a")!;
  expect(new URL(link.href).searchParams.get("situacao")).toBe("critical");
  expect(screen.getByRole("heading", { name: "Valores" })).toBeVisible();
  expect(screen.getByText(/doses sem custo não entram no valor/)).toBeVisible();
  expect(screen.getByText("Aguardando tributos e taxas")).toBeVisible();
  expect(screen.getByRole("link", { name: "Visão geral" })).toHaveAttribute("aria-current", "page");
});
it("lucro previsto negativo aparece com o sinal, sem derrubar o painel", async () => {
  const api = createStockMock(admin());
  const base = await api.center({ unitId, periodDays: "90" });
  const negative = C.StockCenterSchema.parse({
    ...base,
    kpis: {
      ...base.kpis,
      money: {
        ...base.kpis.money!,
        unknownCostDoses: 0,
        unpricedDoses: 0,
        grossProfit: "-40.00",
        weightedMarginPct: -25,
      },
    },
  });
  vi.spyOn(api, "center").mockResolvedValue(negative);
  mount(<OverviewPage />, admin(), api);
  const card = (await screen.findByRole("heading", { name: "Lucro bruto potencial" })).closest("a")!;
  expect(card).toHaveTextContent(/-\s?R\$\s?40,00/);
});
it("aplicador não vê grupo Valores, moedas ou custos nos gráficos", async () => {
  const { container } = mount(<OverviewPage />, getMockSession("aplicador"));
  await screen.findByRole("heading", { name: "Quantidades" });
  expect(screen.queryByRole("heading", { name: "Valores" })).not.toBeInTheDocument();
  expect(container.textContent).not.toContain("R$");
});
it("período e unidade consultam a fachada e ficam no link; voltar restaura os filtros", async () => {
  const api = createStockMock(admin()),
    spy = vi.spyOn(api, "center"),
    summarySpy = vi.spyOn(api, "dailySummary");
  mount(<OverviewPage />, admin(), api);
  await screen.findByRole("heading", { name: "Quantidades" });
  await waitFor(() => expect(summarySpy).toHaveBeenLastCalledWith({ unitId }));
  await userEvent.selectOptions(screen.getByLabelText("Período"), "180");
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith({ unitId, periodDays: "180" }));
  expect(window.location.search).toContain("periodo=180");
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), "0");
  await screen.findByRole("heading", { name: "Comparativo de unidades" });
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith({ unitId: undefined, periodDays: "180" }));
  await waitFor(() => expect(summarySpy).toHaveBeenLastCalledWith({ unitId: undefined }));
  act(() => {
    window.history.replaceState(null, "", `/estoque?periodo=30&unidade=${unitId}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await waitFor(() => expect(spy).toHaveBeenLastCalledWith({ unitId, periodDays: "30" }));
});
it("recarga a cada 60 s e ao voltar à aba, preserva os cartões e limpa o intervalo", async () => {
  const api = createStockMock(admin()),
    spy = vi.spyOn(api, "center");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const view = mount(<OverviewPage />, admin(), api);
  await screen.findByRole("heading", { name: "Quantidades" });
  const before = spy.mock.calls.length;
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(spy.mock.calls.length).toBe(before + 1);
  expect(screen.getByRole("heading", { name: "Quantidades" })).toBeVisible();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(spy.mock.calls.length).toBe(before + 2);
  view.unmount();
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(spy.mock.calls.length).toBe(before + 2);
});
it("erro recuperável e dados antigos durante atualização", async () => {
  const api = createStockMock(admin());
  const spy = vi.spyOn(api, "center").mockRejectedValueOnce(new Error("indisponível"));
  mount(<OverviewPage />, admin(), api);
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  await screen.findByRole("heading", { name: "Quantidades" });
  let resolve!: (v: C.StockCenter) => void;
  const original = await createStockMock(admin()).center({ unitId });
  spy.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Atualizar" }));
  expect(screen.getByText("Atualizando…")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Quantidades" })).toBeVisible();
  await act(async () => resolve(original));
});
it("estoque atual filtra situação e busca, limpa vazio, consolida e abre lotes com teclado", async () => {
  const api = createStockMock(admin());
  const expected = await api.center({ unitId });
  const row = expected.rows.find((r) => r.physical > 0)!;
  const lots = vi.spyOn(api, "centerLots");
  window.history.replaceState(null, "", "/estoque/atual");
  mount(<CurrentStockPage />, admin(), api);
  const table = await screen.findByRole("table", { name: "Estoque atual por vacina" });
  await userEvent.click(screen.getByRole("checkbox", { name: C.STOCK_LEVEL_LABELS[row.level] }));
  for (const other of expected.rows.filter((r) => r.level !== row.level))
    expect(within(table).queryByRole("button", { name: other.vaccineName })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Buscar vacina"), { target: { value: "Não existe esta vacina" } });
  expect(screen.getByText("Nenhuma vacina nesta seleção")).toBeVisible();
  await userEvent.click(screen.getAllByRole("button", { name: "Limpar filtros" })[0]!);
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), "0");
  await userEvent.selectOptions(await screen.findByLabelText("Visualização"), "consolidado");
  const consolidatedTable = await screen.findByRole("table", { name: "Estoque atual por vacina" });
  await waitFor(() =>
    expect(within(consolidatedTable).queryByRole("columnheader", { name: /^Unidade/ })).not.toBeInTheDocument(),
  );
  const trigger = within(consolidatedTable).getByRole("button", { name: row.vaccineName });
  trigger.focus();
  await userEvent.keyboard("{Enter}");
  const dialog = await screen.findByRole("dialog", { name: row.vaccineName });
  await waitFor(() =>
    expect(lots).toHaveBeenLastCalledWith({ unitId: undefined, vaccineId: row.vaccineId, periodDays: "90" }),
  );
  expect((await within(dialog).findAllByRole("article")).length).toBeGreaterThan(0);
  expect(dialog.contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
});
it("lotes filtram faixas e risco, exibem origem, razão, custos ausentes e frascos", async () => {
  const api = createStockMock(admin());
  const expected = await api.centerLots({ unitId });
  const risky = expected.items.find((l) => l.riskDoses > 0)!;
  window.history.replaceState(null, "", "/estoque/lotes");
  mount(<StockLotsPage />, admin(), api);
  const title = `${risky.lot.product.vaccineName} · ${risky.lot.lotNumber}`;
  const article = (await screen.findByRole("heading", { name: title, level: 3 })).closest("article")!;
  expect(article).toHaveAttribute("id", risky.lot.id);
  expect(within(article).getByRole("link", { name: `Rastrear lote ${risky.lot.lotNumber}` })).toHaveAttribute(
    "href",
    `/estoque/lotes/${risky.lot.id}/rastreio`,
  );
  expect(article).toHaveTextContent(`${number(risky.riskDoses)} doses podem vencer antes do uso`);
  expect(article).toHaveTextContent("Saldo inicial");
  expect(article).toHaveTextContent("Razão do lote");
  expect(article).toHaveTextContent("Sem custo informado");
  await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${C.STOCK_EXPIRY_BAND_LABELS[risky.band]}`) }));
  expect(new URLSearchParams(window.location.search).get("faixa")).toBe(risky.band);
  expect(screen.queryAllByRole("heading", { level: 3 }).filter((h) => h.closest("article")?.id).length).toBe(
    expected.items.filter((l) => l.band === risky.band).length,
  );
  await userEvent.click(screen.getByRole("checkbox", { name: "Só com risco de vencer" }));
  expect(window.location.search).toContain("risco=1");
  expect(document.getElementById("frascos-abertos")).toContainElement(
    screen.getByRole("heading", { name: "Frascos abertos" }),
  );
});
it("origem de recebimento vem da fachada e ações só existem para lotes da unidade ativa", async () => {
  const api = createStockMock(admin());
  await api.createReceipt(receipt());
  const original = await api.centerLots({ unitId });
  const fromReceipt = original.items.find((l) => l.origin.invoiceNumber === "1234")!;
  const remote = {
    ...fromReceipt,
    unitId: admin().units[1]!.id,
    unitName: admin().units[1]!.name,
    lot: { ...fromReceipt.lot, id: "90000000-0000-4000-8000-000000000001", lotNumber: "OUTRA-UNIDADE" },
  };
  vi.spyOn(api, "centerLots").mockResolvedValue({ ...original, items: [fromReceipt, remote] });
  window.history.replaceState(null, "", "/estoque/lotes?unidade=0");
  mount(<StockLotsPage />, admin(), api);
  const local = (
    await screen.findByRole("heading", {
      name: `${fromReceipt.lot.product.vaccineName} · ${fromReceipt.lot.lotNumber}`,
    })
  ).closest("article")!;
  expect(local).toHaveTextContent(`Recebido de ${fromReceipt.origin.supplierName} · NF 1234`);
  await waitFor(() => expect(within(local).getAllByRole("button").length).toBeGreaterThan(0));
  const other = screen
    .getByRole("heading", { name: `${remote.lot.product.vaccineName} · OUTRA-UNIDADE` })
    .closest("article")!;
  expect(other).toHaveTextContent(`Para agir neste lote, troque para a unidade ${remote.unitName}`);
  expect(within(other).queryByRole("button")).not.toBeInTheDocument();
});
it("cartão inicial usa doses e total de lotes da API, sem dinheiro", async () => {
  const expected = await createStockMock(admin()).center({ unitId, periodDays: "90" });
  const lots = expected.expiryBands
    .filter((b) => ["d0_7", "d8_15", "d16_30"].includes(b.band))
    .reduce((n, b) => n + b.lots, 0);
  const { container } = mount(<StockExpiring />);
  const link = await screen.findByRole("link", { name: /Ver vencimentos/ });
  expect(link).toHaveTextContent(`${number(expected.kpis.quantity.expiringSoon)} doses`);
  expect(link).toHaveTextContent(`${number(lots)} lotes`);
  expect(container.textContent).not.toContain("R$");
});
it("alertas apontam para os novos destinos", () => {
  const entityId = "90000000-0000-4000-8000-000000000001";
  for (const [entityType, target] of [
    ["lot", `/estoque/lotes#${entityId}`],
    ["balance", `/estoque/lotes#${entityId}`],
    ["vaccine", `/estoque/atual?vacina=${entityId}`],
    ["stock_open_vial", "/estoque/lotes#frascos-abertos"],
  ] as const)
    expect(alertHref({ entityType, entityId } as C.StockAlert)).toBe(target);
});
it("frascos vencidos mantêm a perda e recarregam a central, os lotes e os saldos", async () => {
  const api = createStockMock(admin());
  const vial = (await api.openVials({ unitId })).items[0]!;
  suppliesMockControls.now = "2026-12-08T21:00:00Z";
  const loss = vi.spyOn(api, "recordLoss"),
    center = vi.spyOn(api, "center"),
    lots = vi.spyOn(api, "centerLots"),
    balances = vi.spyOn(api, "balances");
  window.history.replaceState(null, "", "/estoque/lotes");
  mount(<StockLotsPage />, admin(), api);
  const section = within(screen.getByRole("heading", { name: "Frascos abertos" }).closest("section")!);
  await userEvent.click(await section.findByRole("button", { name: "Registrar perda" }));
  const dialog = within(screen.getByRole("dialog", { name: "Registrar perda" }));
  expect(dialog.getByRole("spinbutton", { name: "Quantidade de doses" })).toHaveValue(vial.remainingDoses);
  await userEvent.click(dialog.getByRole("checkbox", { name: "Conferi os dados e confirmo esta operação" }));
  const reads = [center.mock.calls.length, lots.mock.calls.length, balances.mock.calls.length];
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar" }));
  await waitFor(() =>
    expect(loss).toHaveBeenCalledWith(
      expect.objectContaining({
        unitId,
        lotId: vial.lot.id,
        openVialId: vial.id,
        doses: vial.remainingDoses,
        reason: "opened_vial_expired",
      }),
    ),
  );
  expect(await section.findByText("Nenhum frasco multidose aberto")).toBeVisible();
  expect(section.getByText("Perda registrada")).toBeVisible();
  expect(center.mock.calls.length).toBeGreaterThan(reads[0]!);
  expect(lots.mock.calls.length).toBeGreaterThan(reads[1]!);
  expect(balances.mock.calls.length).toBeGreaterThan(reads[2]!);
});
it("carrega todas as páginas dos saldos para ações e mantém o lote da URL no razão", async () => {
  const api = createStockMock(admin());
  const original = await api.balances({ unitId, includeEmpty: "false" });
  const last = original.items.at(-1)!;
  const load = api.balances;
  const spy = vi
    .spyOn(api, "balances")
    .mockImplementation(async (query) =>
      query.includeEmpty === "false"
        ? query.cursor
          ? { items: original.items.slice(1), nextCursor: null }
          : { items: original.items.slice(0, 1), nextCursor: "pagina-seguinte" }
        : load(query),
    );
  window.history.replaceState(null, "", `/estoque/lotes?lote=${last.lot.id}`);
  mount(<StockLotsPage />, admin(), api);
  const article = (
    await screen.findByRole("heading", { name: `${last.lot.product.vaccineName} · ${last.lot.lotNumber}` })
  ).closest("article")!;
  await waitFor(() => expect(within(article).getAllByRole("button").length).toBeGreaterThan(0));
  expect(spy).toHaveBeenCalledWith({ unitId, includeEmpty: "false", cursor: "pagina-seguinte" });
  expect(screen.getByLabelText("Lote")).toHaveValue(last.lot.id);
});
it("aplicador não vê moedas nas listas ou no painel lateral", async () => {
  const session = getMockSession("aplicador");
  const api = createStockMock(session);
  const row = (await api.center({ unitId: session.activeUnitId! })).rows[0]!;
  window.history.replaceState(null, "", "/estoque/atual");
  const view = mount(<CurrentStockPage />, session, api);
  const table = await screen.findByRole("table", { name: "Estoque atual por vacina" });
  await userEvent.click(within(table).getByRole("button", { name: row.vaccineName }));
  const dialog = await screen.findByRole("dialog", { name: row.vaccineName });
  await within(dialog).findAllByRole("article");
  expect(document.body.textContent).not.toContain("R$");
  expect(within(dialog).queryByRole("heading", { name: "Valores" })).not.toBeInTheDocument();
  view.unmount();
  window.history.replaceState(null, "", "/estoque/lotes");
  mount(<StockLotsPage />, session, api);
  await screen.findAllByRole("article");
  expect(document.body.textContent).not.toContain("R$");
});
it("lote compartilhado tem uma âncora canônica e não duplica IDs entre unidades", async () => {
  const api = createStockMock(admin());
  const original = await api.centerLots({ unitId });
  const local = original.items[0]!;
  const remote = { ...local, unitId: admin().units[1]!.id, unitName: admin().units[1]!.name };
  vi.spyOn(api, "centerLots").mockResolvedValue({ ...original, items: [remote, local] });
  window.history.replaceState(null, "", "/estoque/lotes?unidade=0");
  mount(<StockLotsPage />, admin(), api);
  await screen.findByText(`Para agir neste lote, troque para a unidade ${remote.unitName}.`);
  expect(document.querySelectorAll(`[id="${local.lot.id}"]`)).toHaveLength(1);
  expect(document.getElementById(local.lot.id)).toHaveTextContent(local.unitName);
});
