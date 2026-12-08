import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session/session-provider";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { createStockMock } from "@/mocks/supplies/stock";
import { createColdChainMock } from "@/mocks/supplies/cold-chain";
import { getStockState } from "@/mocks/supplies/stock-state";
import * as facade from "@/features/stock/data";
import * as coldFacade from "@/features/stock/cold-chain-data";
import { InventoryPage, InventoriesPage } from "@/features/stock/inventories";
import { ApprovalsPage, MinimumsPage, RecallsPage } from "@/features/stock/operations";
import { ReceiptPage, ReceiptsPage } from "@/features/stock/receipts";
import { ColdChainPage } from "@/features/stock/cold-chain";
import { admin, unitId } from "./fixtures";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "../components/record-action-test-utils";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
function mount(node: ReactNode, api = createStockMock(admin())) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  render(<SessionProvider session={admin()}>{node}</SessionProvider>);
}
async function confirm(reason?: string) {
  if (reason) {
    expect(screen.getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: reason } });
  }
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
}
it.each([false, true])("inventário: cancelar com versão e motivo, detalhe=%s", async (detail) => {
  const api = createStockMock(admin());
  const r = await api.openInventory({ unitId });
  const spy = vi.spyOn(api, "cancelInventory").mockResolvedValue({ ...r, status: "cancelled" });
  mount(detail ? <InventoryPage id={r.id} /> : <InventoriesPage />, api);
  if (detail) {
    const button = await screen.findByRole("button", { name: "Excluir" });
    await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "false"));
    await userEvent.click(button);
  } else await selectRecordAction("Excluir");
  expect(screen.getByRole("dialog")).toHaveTextContent("continua no histórico");
  await confirm("Contagem duplicada sintética");
  await waitFor(() =>
    expect(spy).toHaveBeenCalledWith(r.id, { version: r.version, reason: "Contagem duplicada sintética" }),
  );
});
it.each([false, true])("recebimento: abre formulário próprio de estorno, detalhe=%s", async (detail) => {
  const api = createStockMock(admin());
  const r = getStockState(admin()).receipts[0]!;
  const request = getStockState(admin()).requests[0]!;
  const spy = vi.spyOn(api, "requestReversal").mockResolvedValue(request);
  mount(detail ? <ReceiptPage id={r.id} /> : <ReceiptsPage />, api);
  if (detail) await userEvent.click(await screen.findByRole("button", { name: "Excluir" }));
  else await selectRecordAction("Excluir", `Ações: Nota ${r.invoice.number}`);
  expect(screen.getByRole("dialog", { name: "Pedir estorno" })).toHaveTextContent(
    "lançamento original fica no histórico",
  );
  fireEvent.change(screen.getByLabelText("Motivo do estorno"), { target: { value: "Nota duplicada sintética" } });
  await userEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  await waitFor(() => expect(spy).toHaveBeenCalledWith(r.id, { reason: "Nota duplicada sintética" }));
});
it("equipamento: inativa sem apagar leituras", async () => {
  const api = createColdChainMock(admin());
  const e = getStockState(admin()).equipments[0]!;
  const spy = vi.spyOn(api, "deactivateEquipment").mockResolvedValue(e);
  vi.spyOn(coldFacade, "createColdChainData").mockReturnValue(api);
  mount(<ColdChainPage />);
  await selectRecordAction("Excluir", `Ações: ${e.name}`);
  expect(screen.getByRole("dialog")).toHaveTextContent("continua no histórico");
  await confirm();
  await waitFor(() => expect(spy).toHaveBeenCalledWith(e.id, { version: e.version }));
});
it("mínimo: zera só a vacina escolhida e preserva as outras", async () => {
  const api = createStockMock(admin());
  const original = await api.minimums({ unitId });
  const positive = original.items.find((m) => (m.minDoses ?? 0) > 0)!;
  const spy = vi.spyOn(api, "updateMinimums").mockResolvedValue(original);
  mount(<MinimumsPage />, api);
  await selectRecordAction("Excluir", `Ações: ${positive.vaccineName}`);
  expect(screen.getByRole("dialog")).toHaveTextContent("será zerado");
  await confirm();
  await waitFor(() =>
    expect(spy).toHaveBeenCalledWith({
      unitId,
      minimums: original.items
        .filter((m) => m.minDoses !== null)
        .map((m) =>
          m.vaccineId === positive.vaccineId
            ? { vaccineId: m.vaccineId, minDoses: 0, idealDoses: null, maxDoses: null }
            : { vaccineId: m.vaccineId, minDoses: m.minDoses, idealDoses: m.idealDoses, maxDoses: m.maxDoses },
        ),
    }),
  );
});
it.each(["loss", "opening"] as const)("rejeita %s pendente com motivo e sem lançar saldo", async (kind) => {
  const api = createStockMock(admin());
  const r = { ...getStockState(admin()).requests[0]!, kind, status: "pending" as const, canDecide: true };
  vi.spyOn(api, "requests").mockResolvedValue({ items: [r], nextCursor: null });
  const spy = vi.spyOn(api, "rejectRequest").mockResolvedValue(r);
  mount(<ApprovalsPage />, api);
  await selectRecordAction("Excluir");
  expect(screen.queryByRole("menuitem", { name: "Alterar" })).not.toBeInTheDocument();
  expect(screen.getByRole("dialog")).toHaveTextContent("sem apagar o histórico nem lançar saldo");
  await confirm("Rejeição sintética");
  await waitFor(() => expect(spy).toHaveBeenCalledWith(r.id, { reason: "Rejeição sintética" }));
});
it("recolhimento encerrado mantém Excluir com motivo", async () => {
  const api = createStockMock(admin());
  const r = { ...getStockState(admin()).recalls[0]!, active: false };
  vi.spyOn(api, "recalls").mockResolvedValue({ items: [r], nextCursor: null });
  mount(<RecallsPage />, api);
  await userEvent.click(await screen.findByRole("button", { name: `Ações: Recolhimento ${r.lotNumber}` }));
  expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveAccessibleDescription(
    "Este recolhimento já foi encerrado.",
  );
  expect(screen.queryByRole("menuitem", { name: "Alterar" })).not.toBeInTheDocument();
});
