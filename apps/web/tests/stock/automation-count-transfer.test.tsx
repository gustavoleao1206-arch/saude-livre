import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SessionProvider } from "@/lib/session/session-provider";
import * as data from "@/features/stock/data";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { InventoryPage } from "@/features/stock/inventories";
import { TransferCreatePage } from "@/features/stock/transfers/create";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/features/stock/transfers-data", async () => ({
  createStockTransfersData: () => ({ units: async () => ({ items: (await import("./transfers/fixtures")).units }) }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
function scan(code: string) {
  const input = screen.getByLabelText("Código do frasco ou da caixa");
  fireEvent.change(input, { target: { value: code } });
  fireEvent.keyDown(input, { key: "Enter" });
}
it.each(["full", "daily"] as const)(
  "inventário %s foca linha e adiciona encontrado sem revelar saldo nem consultar scan",
  async (scope) => {
    const api = createStockMock(admin()),
      inventory = await api.openInventory({ unitId, scope }),
      read = vi.spyOn(api, "scan");
    vi.spyOn(data, "createStockData").mockReturnValue(api);
    render(
      <SessionProvider session={admin()}>
        <InventoryPage id={inventory.id} />
      </SessionProvider>,
    );
    const field = await screen.findByLabelText(/^Lote DEMO-1 .*doses contadas/);
    await screen.findByLabelText("Código do frasco ou da caixa");
    scan("(01)07891234567895(10)demo-1");
    await waitFor(() => expect(field).toHaveFocus());
    expect(field.closest("[data-count-lot]")).toHaveClass("ring-2");
    scan("(01)07891234567895(17)281231(10)ENCONTRADO");
    fireEvent.click(screen.getByRole("button", { name: "Adicionar como lote encontrado" }));
    expect(await screen.findByLabelText("Número do lote encontrado")).toHaveValue("ENCONTRADO");
    expect(screen.getByLabelText("Apresentação")).toHaveValue(supplyId(101));
    expect(screen.getByLabelText("Validade (aaaa-mm-dd ou mês/ano)")).toHaveValue("2028-12-31");
    expect(screen.getByLabelText("Doses encontradas")).toHaveValue(null);
    expect(screen.queryByText(/Físico:|Disponível:|Esperado|Diferença/)).not.toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
  },
);
it("transferência seleciona lote local e diagnostica vencido sem inserir linha", async () => {
  const api = createStockMock(admin()),
    read = vi.spyOn(api, "scan");
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  render(
    <SessionProvider session={admin()}>
      <TransferCreatePage />
    </SessionProvider>,
  );
  await screen.findByLabelText("Código do frasco ou da caixa");
  const balances = await api.balances({ unitId }),
    lot = balances.items.find((b) => b.lot.lotNumber === "DEMO-1")!.lot;
  scan("DEMO-1");
  expect(screen.getByLabelText("Lote 1", { selector: "select" })).toHaveValue(lot.id);
  expect(read).not.toHaveBeenCalled();
  scan("DEMO-4");
  expect(
    await screen.findByText("O lote está vencido: não pode ser aplicado, reservado nem transferido."),
  ).toBeVisible();
  expect(read).toHaveBeenCalledWith({ unitId, code: "DEMO-4" });
  expect(screen.queryByLabelText("Lote 2", { selector: "select" })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Lote 1", { selector: "select" })).toHaveValue(lot.id);
});
