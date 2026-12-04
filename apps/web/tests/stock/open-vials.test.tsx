import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider } from "@/lib/session/session-provider";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { getStockState } from "@/mocks/supplies/stock-state";
import { createStockMock } from "@/mocks/supplies/stock";
import * as stockData from "@/features/stock/data";
import { OverviewPage } from "@/features/stock/overview";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
function mount(session = admin()) {
  return render(
    <SessionProvider session={session}>
      <OverviewPage />
    </SessionProvider>,
  );
}
const section = () => within(screen.getByRole("heading", { name: "Frascos abertos" }).closest("section")!);
function expireVial() {
  const vial = getStockState(admin()).openVials[0]!;
  suppliesMockControls.now = "2026-11-13T21:00:00Z";
  return vial;
}
it("mostra apresentação, lote DEMO-2, doses, hora da unidade e quem abriu", async () => {
  const vial = getStockState(admin()).openVials[0]!;
  mount();
  const content = section();
  expect(await content.findByText("3 de 10 doses usadas")).toBeVisible();
  expect(content.getByRole("heading", { name: `${vial.lot.product.tradeName} · Lote DEMO-2` })).toBeVisible();
  expect(content.getByText("Restam 7 doses")).toBeVisible();
  expect(content.getByText("Vence às 17:00")).toBeVisible();
  expect(content.getByText(/Aberto por/)).toHaveTextContent(vial.opened.name);
  expect(content.queryByRole("button", { name: "Registrar perda" })).not.toBeInTheDocument();
  expect(document.getElementById("frascos-abertos")).toContainElement(
    content.getByRole("heading", { name: "Frascos abertos" }),
  );
});
it("vencido oferece perda preenchida com openVialId e, ao registrar, recarrega frascos e avisos", async () => {
  const vial = expireVial();
  const api = createStockMock(admin());
  const loss = vi.spyOn(api, "recordLoss");
  const alerts = vi.spyOn(api, "alerts");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount();
  const content = section();
  expect(await content.findByText("Venceu às 17:00")).toHaveClass("text-warning");
  await waitFor(() => expect(alerts).toHaveBeenCalledTimes(1));
  expect(loss).not.toHaveBeenCalled();
  const alert = (await api.alerts({ unitId })).items.find((item) => item.kind === "open_vial_expired")!;
  expect(await screen.findByRole("link", { name: (name) => name.startsWith(alert.message) })).toHaveAttribute(
    "href",
    "/estoque#frascos-abertos",
  );
  await userEvent.click(content.getByRole("button", { name: "Registrar perda" }));
  const dialog = within(screen.getByRole("dialog", { name: "Registrar perda" }));
  expect(dialog.getByText(/Lote DEMO-2/)).toBeVisible();
  expect(dialog.getByRole("spinbutton", { name: "Quantidade de doses" })).toHaveValue(7);
  expect(dialog.getByRole("combobox", { name: "Motivo da perda" })).toHaveValue("opened_vial_expired");
  await userEvent.click(dialog.getByRole("checkbox", { name: "Conferi os dados e confirmo esta operação" }));
  await userEvent.click(dialog.getByRole("button", { name: "Confirmar" }));
  expect(loss).toHaveBeenCalledWith(
    expect.objectContaining({
      unitId,
      lotId: vial.lot.id,
      doses: 7,
      reason: "opened_vial_expired",
      openVialId: vial.id,
    }),
  );
  expect(await content.findByText("Nenhum frasco multidose aberto")).toBeVisible();
  expect(content.getByText("Perda registrada")).toBeVisible();
  expect(content.queryByText("Restam 7 doses")).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.queryByRole("link", { name: (name) => name.startsWith(alert.message) })).not.toBeInTheDocument(),
  );
  expect(alerts.mock.calls.length).toBeGreaterThanOrEqual(3);
});
it("sem stock.loss mostra o vencimento, sem botão de perda", async () => {
  expireVial();
  mount({ ...admin(), permissions: admin().permissions.filter((p) => p !== "stock.loss"), networkPermissions: [] });
  const content = section();
  await content.findByText("Venceu às 17:00");
  expect(content.queryByRole("button", { name: "Registrar perda" })).not.toBeInTheDocument();
});
it("vazio informa que nenhum frasco multidose está aberto", async () => {
  getStockState(admin()).openVials = [];
  mount();
  expect(await section().findByText("Nenhum frasco multidose aberto")).toBeVisible();
  expect(section().queryByText("Nenhum registro encontrado")).not.toBeInTheDocument();
});
it("sem stock.read não consulta frascos", () => {
  const api = createStockMock(admin());
  const read = vi.spyOn(api, "openVials");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount({ ...admin(), permissions: [] });
  expect(screen.queryByRole("heading", { name: "Frascos abertos" })).not.toBeInTheDocument();
  expect(read).not.toHaveBeenCalled();
});
