import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { formatMoney, StockPage } from "@/features/stock/shared";
import { StockCostsPage } from "@/features/stock/costs/page";
import { ProblemError } from "@/lib/api/problem";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import * as data from "@/features/stock/data";
import { admin, receipt, unitId } from "./fixtures";
import { installBrowserMocks } from "../browser-mocks";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/estoque/custo-medio");
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
function mount(node: ReactNode, session = admin(), api = createStockMock(session)) {
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  render(<SessionProvider session={session}>{node}</SessionProvider>);
  return api;
}

describe("API fictícia do custo médio (ADR-0053)", () => {
  it("a média junta os lotes da apresentação no CNPJ; o custo informado entra uma vez só", async () => {
    const api = createStockMock(admin());
    const first = await api.costs({ unitId });
    expect(first.uncostedLots.length).toBeGreaterThan(0);
    const lot = first.uncostedLots[0]!;
    await expect(
      api.informCost({ unitId, lotId: lot.lot.id, doses: lot.doses + 1, unitCost: "10.00", reason: "Nota antiga" }),
    ).rejects.toMatchObject({ problem: { code: "stock.cost_changed" } });
    const position = await api.informCost({
      unitId,
      lotId: lot.lot.id,
      doses: lot.doses,
      unitCost: "10.00",
      reason: "Nota antiga",
    });
    expect(position.costedDoses).toBeGreaterThanOrEqual(lot.doses);
    const after = await api.costs({ unitId });
    expect(after.totals.uncostedDoses).toBe(first.totals.uncostedDoses - lot.doses);
    expect(after.totals.costedDoses).toBe(first.totals.costedDoses + lot.doses);
    await expect(
      api.informCost({ unitId, lotId: lot.lot.id, doses: lot.doses, unitCost: "12.00", reason: "Outra nota" }),
    ).rejects.toMatchObject({ problem: { code: "stock.cost_not_pending" } });
  });
  it("sem stock.costs.read recusa", async () => {
    await expect(createStockMock(getMockSession("aplicador")).costs({})).rejects.toMatchObject({
      problem: { code: "access.forbidden" },
    });
  });
});

describe("tela Custo médio", () => {
  it("mostra os totais, a média com quatro casas e as doses sem custo; informar atualiza a tela", async () => {
    const api = createStockMock(admin());
    await api.createReceipt(receipt());
    const before = await api.costs({ unitId });
    mount(<StockCostsPage />, admin(), api);
    const table = await screen.findByRole("table", { name: "Custo médio por vacina e CNPJ" });
    const costed = before.items.find((i) => i.averageCost !== null)!;
    expect(within(table).getAllByText(formatMoney(costed.averageCost!, 4)).length).toBeGreaterThan(0);
    expect(within(table).getAllByText("11.222.333/0001-81").length).toBeGreaterThan(0);
    expect(screen.getAllByText(formatMoney(before.totals.value))[0]).toBeVisible();

    const lot = before.uncostedLots[0]!;
    const buttons = screen.getAllByRole("button", { name: /^Informar custo ·/ });
    expect(buttons).toHaveLength(before.uncostedLots.length);
    const inform = vi.spyOn(api, "informCost");
    await userEvent.click(buttons[0]!);
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(/Custo por dose/), "1.69,5");
    await userEvent.click(within(dialog).getByRole("button", { name: "Confirmar custo" }));
    expect(within(dialog).getByLabelText(/Custo por dose/)).toHaveAttribute("aria-invalid", "true");
    expect(inform).not.toHaveBeenCalled();
    await userEvent.clear(within(dialog).getByLabelText(/Custo por dose/));
    await userEvent.type(within(dialog).getByLabelText(/Custo por dose/), "169,1234");
    await userEvent.type(within(dialog).getByLabelText(/De onde vem este custo/), "Nota fiscal 123");
    await userEvent.click(within(dialog).getByRole("button", { name: "Confirmar custo" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(inform).toHaveBeenCalledWith({
      unitId,
      lotId: lot.lot.id,
      doses: lot.doses,
      unitCost: "169.1234",
      reason: "Nota fiscal 123",
    });
    expect(screen.getByText(/^Custo informado\. Custo médio de /)).toBeVisible();
    await waitFor(() =>
      expect(screen.queryAllByRole("button", { name: /^Informar custo ·/ })).toHaveLength(
        before.uncostedLots.length - 1,
      ),
    );
  });

  it("se o estoque mudou durante o preenchimento, avisa e recarrega", async () => {
    const api = createStockMock(admin());
    vi.spyOn(api, "informCost").mockRejectedValue(
      new ProblemError({ type: "about:blank", title: "Mudou", status: 409, code: "stock.cost_changed" }),
    );
    const read = vi.spyOn(api, "costs");
    mount(<StockCostsPage />, admin(), api);
    await userEvent.click((await screen.findAllByRole("button", { name: /^Informar custo ·/ }))[0]!);
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(/Custo por dose/), "10,00");
    await userEvent.type(within(dialog).getByLabelText(/De onde vem este custo/), "Nota fiscal 123");
    await userEvent.click(within(dialog).getByRole("button", { name: "Confirmar custo" }));
    expect(await screen.findByText(/O estoque deste lote mudou enquanto você preenchia/)).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(1));
  });

  it("quem vê custos sem ajustar o estoque lê, mas não informa; sem custos, a tela e o link somem", async () => {
    const reader = { ...admin(), permissions: admin().permissions.filter((p) => p !== "stock.adjust") };
    mount(<StockCostsPage />, { ...reader, networkPermissions: reader.permissions });
    expect(await screen.findByRole("heading", { name: "Doses sem custo" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Informar custo ·/ })).not.toBeInTheDocument();
  });
  it("o link some para quem não vê custos", () => {
    mount(<StockPage title="Estoque">Conteúdo</StockPage>, getMockSession("aplicador"));
    const nav = within(screen.getByRole("navigation", { name: "Estoque" }));
    expect(nav.queryByRole("link", { name: "Custo médio" })).not.toBeInTheDocument();
  });
});
