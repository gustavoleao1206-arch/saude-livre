import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { createStockMock } from "@/mocks/supplies/stock";
import * as stockData from "@/features/stock/data";
import { ReceiptFormPage } from "@/features/stock/receipt-form";
import { installBrowserMocks } from "../browser-mocks";
import { approvedOrder, xml } from "./fixtures";
const routing = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("@/features/stock/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/stock/data")>()),
  createStockData: (...args: Parameters<typeof createStockMock>) => createStockMock(...args),
}));
vi.mock("next/navigation", () => ({ useRouter: () => routing }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  routing.push.mockClear();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
it.each(["with", "without", "key", "number"] as const)(
  "encaminha as duplicatas do XML sem campos financeiros (duplicatas: %s)",
  async (variant) => {
    const hasDuplicates = variant !== "without";
    const session = getMockSession("aplicador"),
      api = createStockMock(session),
      receive = vi.spyOn(api, "createReceipt");
    vi.spyOn(stockData, "createStockData").mockReturnValue(api);
    render(
      <SessionProvider session={session}>
        <ReceiptFormPage />
      </SessionProvider>,
    );
    const content = hasDuplicates
      ? xml().replace(
          "</infNFe>",
          "<cobr><dup><nDup>001</nDup><dVenc>2026-12-31</dVenc><vDup>100.01</vDup></dup><dup><nDup>002</nDup><dVenc>2027-01-31</dVenc><vDup>199.99</vDup></dup></cobr></infNFe>",
        )
      : xml();
    const file = new File([content], "nota.xml", { type: "text/xml" });
    Object.defineProperty(file, "text", { value: async () => content });
    await userEvent.setup().upload(await screen.findByLabelText("Importar XML da NF-e (opcional)"), file);
    await screen.findByText(/Dados importados/);
    if (variant === "key" || variant === "number") {
      const field = screen.getByLabelText(variant === "key" ? "Chave de acesso" : "Número da nota") as HTMLInputElement;
      const original = field.value;
      fireEvent.change(field, { target: { value: variant === "key" ? "" : "987" } });
      // Voltar ao identificador original não recupera duplicatas invalidadas.
      fireEvent.change(field, { target: { value: original } });
    }

    await screen.findByRole("option", { name: /Pedido 3 .*100 doses pendentes/ });
    fireEvent.change(screen.getByLabelText("Item do pedido (opcional)"), {
      target: { value: approvedOrder().items[0]!.id },
    });
    fireEvent.change(screen.getByLabelText("Temperatura de chegada (°C)"), { target: { value: "5" } });
    await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
    await userEvent.setup().click(screen.getByRole("button", { name: "Confirmar recebimento" }));
    await waitFor(() => expect(routing.push).toHaveBeenCalled());
    expect(receive.mock.calls[0]![0].installments).toEqual(
      variant === "with"
        ? [
            { number: "001", dueOn: "2026-12-31", amount: "100.01" },
            { number: "002", dueOn: "2027-01-31", amount: "199.99" },
          ]
        : [],
    );
    expect(screen.queryByLabelText(/Parcela|Duplicata/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Título financeiro criado/)).not.toBeInTheDocument();
  },
);
