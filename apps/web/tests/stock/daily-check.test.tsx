import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { toast } from "sonner";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { getStockState, balance } from "@/mocks/supplies/stock-state";
import { createStockMock } from "@/mocks/supplies/stock";
import * as stockData from "@/features/stock/data";
import { InventoriesPage, InventoryPage } from "@/features/stock/inventories";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";

const routing = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => routing }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  routing.push.mockClear();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
const counter = () => getMockSession("aplicador");
const mount = (node: ReactNode, session = counter()) =>
  render(<SessionProvider session={session}>{node}</SessionProvider>);
const stockBalance = (lotId: string) => {
  const db = getStockState(admin());
  return balance(
    db,
    admin(),
    unitId,
    db.lots.find((lot) => lot.id === lotId)!,
  );
};
const countLabel = (lotId: string) => {
  const lot = stockBalance(lotId).lot;
  return `Lote ${lot.lotNumber} — ${lot.product.vaccineName} ${lot.product.tradeName} — doses contadas`;
};
async function confirm(label = "Confirmar") {
  const scope = screen.queryByRole("dialog") ? within(screen.getByRole("dialog")) : screen;
  await userEvent.click(scope.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(scope.getByRole("button", { name: label }));
}
async function submitted(session = counter(), difference = -1) {
  const api = createStockMock(session);
  let r = await api.openInventory({ unitId, scope: "daily" });
  r = await api.saveCounts(r.id, {
    version: r.version,
    counts: r.dayLots.map((lotId, index) => ({
      lotId,
      countedDoses: stockBalance(lotId).onHand + (index === 0 ? difference : 0),
    })),
  });
  return api.submitInventory(r.id, { version: r.version });
}

it("Conferir o dia abre na unidade ativa e leva à contagem, com lotes do dia primeiro e selos", async () => {
  const db = getStockState(admin());
  const optional = db.lots.find((lot) => lot.lotNumber === "DEMO-1")!;
  db.movements
    .filter((movement) => movement.lot.id === optional.id)
    .forEach((movement) => {
      movement.recorded.at = "2026-11-12T15:00:00Z";
    });
  const api = createStockMock(counter());
  const open = vi.spyOn(api, "openInventory");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  const list = mount(<InventoriesPage />);
  await userEvent.click(screen.getByRole("button", { name: "Conferir o dia" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
  expect(open).toHaveBeenCalledWith({ unitId, scope: "daily" });
  const r = (await api.inventories({ unitId, status: "open" })).items[0]!;
  expect(routing.push).toHaveBeenCalledWith(`/estoque/inventarios/${r.id}#contagem`);
  list.unmount();
  mount(<InventoryPage id={r.id} />);
  const daily = await screen.findByRole("region", { name: "Lotes do dia" });
  expect(within(daily).getByText("Conte todos os lotes do dia")).toBeVisible();
  expect(within(daily).getByText("Frasco aberto")).toBeVisible();
  expect(within(daily).getAllByText("Movimentou hoje").length).toBeGreaterThan(0);
  const toggle = screen.getByRole("button", { name: "Outros lotes (opcional)" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByLabelText(countLabel(optional.id))).not.toBeVisible();
  expect(daily.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByLabelText(countLabel(optional.id))).toBeVisible();
});

it.each(["open", "submitted"] as const)(
  "avisa e leva ao inventário ativo %s quando a API recusa outra abertura",
  async (status) => {
    const api = createStockMock(counter());
    const active = status === "submitted" ? await submitted() : await api.openInventory({ unitId });
    const notice = vi.spyOn(toast, "info");
    mount(<InventoriesPage />);
    await userEvent.click(screen.getByRole("button", { name: "Conferir o dia" }));
    await waitFor(() => expect(routing.push).toHaveBeenCalledWith(`/estoque/inventarios/${active.id}#contagem`));
    expect(notice).toHaveBeenCalledWith("Já existe um inventário em andamento nesta unidade.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
);

it("enviar sem contar mostra o detail junto da lista e foca o primeiro lote do dia sem contagem", async () => {
  const r = await createStockMock(counter()).openInventory({ unitId, scope: "daily" });
  mount(<InventoryPage id={r.id} />);
  await screen.findByRole("region", { name: "Lotes do dia" });
  await userEvent.click(screen.getByRole("button", { name: "Submeter contagem" }));
  await confirm();
  expect(await screen.findByRole("alert")).toHaveTextContent(`Falta contar ${r.dayLots.length} lotes do dia.`);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() =>
    expect(within(screen.getByRole("region", { name: "Lotes do dia" })).getAllByRole("spinbutton")[0]).toHaveFocus(),
  );
});

it.each([0, -1])("contar e enviar pela tela respeita fechamento ou aprovação (diferença %s)", async (difference) => {
  const r = await createStockMock(counter()).openInventory({ unitId, scope: "daily" });
  mount(<InventoryPage id={r.id} />);
  await screen.findByRole("region", { name: "Lotes do dia" });
  for (const [index, lotId] of r.dayLots.entries()) {
    fireEvent.change(screen.getByLabelText(countLabel(lotId)), {
      target: { value: String(stockBalance(lotId).onHand + (index === 0 ? difference : 0)) },
    });
  }
  expect(screen.queryByText(/Esperado|Diferença|Aplicações no dia/)).not.toBeInTheDocument();
  await confirm("Salvar contagem parcial");
  await screen.findByText("Contagem parcial salva");
  await waitFor(() => expect(screen.getByRole("button", { name: "Submeter contagem" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "Submeter contagem" }));
  await confirm();
  expect(
    await screen.findByText(
      difference === 0
        ? "Conferência fechada: tudo bateu"
        : "Conferência enviada: há diferença, e quem aprova foi avisado",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: /Esperado|Diferença|Aplicações no dia/ })).not.toBeInTheDocument();
  if (difference) {
    expect(screen.queryByRole("button", { name: "Excluir" })).not.toBeInTheDocument();
    expect(screen.getByText("Só quem aprova pode cancelar a contagem enviada")).toBeVisible();
  }
});

it("quem aprova vê aplicações no dia, pistas da falta e os links, sem nomes de pacientes", async () => {
  const r = await submitted();
  mount(<InventoryPage id={r.id} />, admin());
  expect(await screen.findByRole("columnheader", { name: "Aplicações no dia" })).toBeVisible();
  expect(screen.getByText("Confira as doses aplicadas e não registradas")).toBeVisible();
  expect(screen.getByRole("link", { name: "Pessoas vacinadas com este lote" })).toHaveAttribute(
    "href",
    `/estoque?lote=${r.dayLots[0]}`,
  );
  expect(screen.getByRole("link", { name: "Fila de aplicação" })).toHaveAttribute("href", "/aplicacoes");
  expect(screen.getByRole("button", { name: "Excluir" })).toBeEnabled();
  expect(screen.queryByText(/Ana Exemplo|Bia Menor Exemplo/)).not.toBeInTheDocument();
});

it("quem tem ajuste mas contou também não cancela a enviada, no detalhe nem na lista", async () => {
  const r = await submitted(admin());
  const view = mount(<InventoryPage id={r.id} />, admin());
  await screen.findByText("Só quem aprova pode cancelar a contagem enviada");
  expect(screen.queryByRole("button", { name: "Excluir" })).not.toBeInTheDocument();
  expect(screen.queryByRole("columnheader", { name: "Esperado" })).not.toBeInTheDocument();
  view.unmount();
  mount(<InventoriesPage />, admin());
  await screen.findByText("Só quem aprova pode cancelar a contagem enviada");
  const card = screen.getByRole("link", { name: `Inventário · ${r.unitName} — ${r.id}` }).closest("article")!;
  await userEvent.click(within(card).getByRole("button", { name: /^Ações:/ }));
  expect(screen.queryByRole("menuitem", { name: "Excluir" })).not.toBeInTheDocument();
});

it("lista closed com rótulo, data, tipo, tom de sucesso e filtro por tipo", async () => {
  const r = await submitted(counter(), 0);
  const api = createStockMock(counter());
  const list = vi.spyOn(api, "inventories");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<InventoriesPage />);
  expect(await screen.findByText(C.STOCK_INVENTORY_STATUS_LABELS.closed)).toHaveClass("text-success");
  const card = screen.getByRole("link", { name: `Inventário · ${r.unitName} — ${r.id}` }).closest("article")!;
  expect(card).toHaveTextContent("Conferência do dia · 13/11/2026");
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Tipo de inventário" }), "daily");
  await waitFor(() => expect(list).toHaveBeenLastCalledWith({ unitId, cursor: undefined, scope: "daily" }));
});

it("sem stock.count não oferece Conferir o dia", async () => {
  mount(<InventoriesPage />, { ...admin(), permissions: admin().permissions.filter((p) => p !== "stock.count") });
  await screen.findByRole("combobox", { name: "Tipo de inventário" });
  expect(screen.queryByRole("button", { name: "Conferir o dia" })).not.toBeInTheDocument();
});

it("inclui lote do dia com saldo zerado e não revela o saldo recebido da API", async () => {
  const db = getStockState(admin());
  const lot = db.lots.find((item) => item.lotNumber === "DEMO-1")!;
  const movement = db.movements.find((item) => item.lot.id === lot.id)!;
  db.movements.push({ ...movement, id: "80000000-0000-4000-8000-000000099999", kind: "consume", onHandDelta: -100 });
  const r = await createStockMock(counter()).openInventory({ unitId, scope: "daily" });
  mount(<InventoryPage id={r.id} />);
  expect(await screen.findByLabelText(countLabel(lot.id))).toHaveValue(null);
  expect(screen.queryByText(/Esperado|Diferença/)).not.toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Lotes do dia" })).getByLabelText(countLabel(lot.id))).toBeVisible();
});

it("recarrega os lotes do dia quando um movimento novo impede o envio", async () => {
  const db = getStockState(admin());
  const laterLot = db.lots.find((lot) => lot.lotNumber === "DEMO-1")!;
  const movement = db.movements.find((item) => item.lot.id === laterLot.id)!;
  movement.recorded.at = "2026-11-12T15:00:00Z";
  const api = createStockMock(counter());
  let r = await api.openInventory({ unitId, scope: "daily" });
  r = await api.saveCounts(r.id, {
    version: r.version,
    counts: r.dayLots.map((lotId) => ({ lotId, countedDoses: stockBalance(lotId).onHand })),
  });
  mount(<InventoryPage id={r.id} />);
  await screen.findByRole("region", { name: "Lotes do dia" });
  expect(screen.getByLabelText(countLabel(laterLot.id))).not.toBeVisible();
  movement.recorded.at = "2026-11-13T15:00:00Z";
  await userEvent.click(screen.getByRole("button", { name: "Submeter contagem" }));
  await confirm();
  expect(await screen.findByRole("alert")).toHaveTextContent("Falta contar 1 lote do dia.");
  await waitFor(() => expect(screen.getByLabelText(countLabel(laterLot.id))).toHaveFocus());
  expect(screen.getByLabelText(countLabel(laterLot.id))).toBeVisible();
});
