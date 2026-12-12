import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import * as C from "@sl/contracts";
import { alertHref, OverviewPage } from "@/features/stock/overview";
import * as stockData from "@/features/stock/data";
import { SessionProvider } from "@/lib/session/session-provider";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId } from "./fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));

beforeAll(installBrowserMocks);
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-29T15:00:00Z";
});
afterEach(() => vi.restoreAllMocks());

function transferAlert(kind: "transfer_to_receive" | "transfer_discrepancy"): C.StockAlert {
  return C.StockAlertSchema.parse({
    kind,
    severity: "warning",
    priority: "high",
    key: C.stockAlertKeyOf(kind, unitId, supplyId(4701)),
    unitId,
    unitName: "Unidade sintética",
    message: C.STOCK_ALERT_KIND_LABELS[kind],
    entityType: "stock_transfer",
    entityId: supplyId(4701),
    dueOn: null,
  });
}

it.each(["transfer_to_receive", "transfer_discrepancy"] as const)(
  "alertHref direciona %s ao detalhe da transferência",
  (kind) => {
    const alert = transferAlert(kind);
    expect(alertHref(alert)).toBe(`/estoque/transferencias/${alert.entityId}`);
  },
);

it("lista o alerta de transferência a receber com a mensagem e o link para o detalhe", async () => {
  const alert = transferAlert("transfer_to_receive");
  const api = createStockMock(admin());
  vi.spyOn(api, "alerts").mockResolvedValue({ items: [alert] });
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);

  render(
    <SessionProvider session={admin()}>
      <OverviewPage />
    </SessionProvider>,
  );

  const section = screen.getByRole("heading", { name: "Alertas" }).closest("section")!;
  const link = await within(section).findByRole("link", { name: "Transferência a receber" });
  expect(link).toBeVisible();
  expect(within(section).getByText("Alto")).toBeVisible();
  expect(within(section).getByRole("link", { name: "Ver todos os alertas" })).toHaveAttribute(
    "href",
    "/estoque/alertas",
  );
  expect(link).toHaveAttribute("href", `/estoque/transferencias/${alert.entityId}`);
  await waitFor(() => expect(screen.queryAllByText(/Carregando (dados|registros)…/)).toHaveLength(0));
});

it.each([
  ["stock_inventory", "inventory_awaiting_approval", `/estoque/inventarios/${supplyId(4701)}`],
  ["unit", "daily_check_pending", "/estoque/inventarios"],
  ["unit", "inventory_overdue", "/estoque/inventarios"],
  ["stock_open_vial", "open_vial_expired", "/estoque/lotes#frascos-abertos"],
] as const)("alertHref direciona a entidade %s e o aviso %s", (entityType, kind, href) => {
  expect(alertHref({ ...transferAlert("transfer_to_receive"), entityType, kind })).toBe(href);
});
