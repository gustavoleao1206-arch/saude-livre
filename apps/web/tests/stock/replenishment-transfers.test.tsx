import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { SessionProvider } from "@/lib/session/session-provider";
import { TransferSuggestionsPage } from "@/features/stock/replenishment/transfers";
import * as facade from "@/features/stock/data";
import { createStockMock } from "@/mocks/supplies/stock";
import { ensureLot, getStockState, post } from "@/mocks/supplies/stock-state";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { admin, unitId } from "./fixtures";
import { installBrowserMocks } from "../browser-mocks";
const params = vi.hoisted(() => vi.fn(() => new URLSearchParams()));
vi.mock("next/navigation", () => ({
  useSearchParams: params,
  useRouter: () => ({ push: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  params.mockImplementation(() => new URLSearchParams());
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-09T15:00:00Z";
});
async function fixture() {
  const s = admin(),
    api = createStockMock(s),
    db = getStockState(s);
  const ara = s.units.find((u) => u.code === "ARA-01")!;
  const p = getSuppliesStore(s).products.find((p) => p.status === "active" && p.vaccineName.startsWith("Hepatite B"))!;
  const lot = ensureLot(db, getSuppliesStore(s), { productId: p.id, lotNumber: "SOBRA-ARA", expiresOn: "2028-06-30" });
  post(db, s, { unitId: ara.id, lot, kind: "opening", onHandDelta: 500 });
  await api.updateMinimums({ unitId, minimums: [{ vaccineId: p.vaccineId, minDoses: 1000 }] });
  const data = await api.transferSuggestions({ vaccineId: p.vaccineId });
  const item = data.items.find((i) => i.to.unitId === unitId && i.from.unitId === ara.id)!;
  vi.spyOn(api, "transferSuggestions").mockResolvedValue({ ...data, items: [item], skippedCrossEntity: 3 });
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return { api, data, item, s };
}
it.each([true, false])(
  "lotes FEFO, motivos, CNPJs pulados, ações por unidade e custo só com financial=%s",
  async (financial) => {
    const { api, data, item, s } = await fixture();
    vi.mocked(api.transferSuggestions).mockResolvedValue({
      ...data,
      items: [{ ...item, avoidedPurchase: "123.45" }],
      financial,
      skippedCrossEntity: 3,
    });
    const view = render(
      <SessionProvider session={s}>
        <TransferSuggestionsPage />
      </SessionProvider>,
    );
    await screen.findByText(/SOBRA-ARA/);
    expect(screen.getByText(/3 pares de unidades de CNPJs diferentes ficaram de fora/)).toBeVisible();
    expect(screen.getByText("Repõe o mínimo do destino")).toBeVisible();
    expect(screen.getByRole("button", { name: "Enviar estes lotes" })).toBeDisabled();
    const request = new URL(
      screen.getByRole("link", { name: "Pedir estas doses" }).getAttribute("href")!,
      "http://local",
    );
    expect(request.searchParams.get("de")).toBe(item.from.unitId);
    expect(request.searchParams.get("itens")).toContain(item.lots[0]!.productId);
    if (financial) expect(screen.getByText("Compra evitada (estimativa): R$ 123,45")).toBeVisible();
    else expect(screen.queryByText(/Compra evitada/)).not.toBeInTheDocument();
    view.rerender(
      <SessionProvider session={{ ...s, activeUnitId: item.from.unitId }}>
        <TransferSuggestionsPage />
      </SessionProvider>,
    );
    await screen.findByRole("link", { name: "Enviar estes lotes" });
    expect(screen.getByRole("button", { name: "Pedir estas doses" })).toBeDisabled();
    const link = screen.getByRole("link", { name: "Enviar estes lotes" });
    const params = new URL(link.getAttribute("href")!, "http://local").searchParams;
    expect(params.get("para")).toBe(item.to.unitId);
    expect(params.get("lotes")).toContain(item.lots[0]!.lotId);
    expect(within(screen.getByRole("table")).getByRole("columnheader", { name: "Venceriam na origem" })).toBeVisible();
  },
);

it("preserva destino, vacina e o mesmo horizonte do link da compra", async () => {
  const { api, item, s } = await fixture();
  params.mockImplementation(
    () => new URLSearchParams({ vaccineId: item.vaccineId, toUnitId: item.to.unitId, horizonDays: "120" }),
  );
  render(
    <SessionProvider session={s}>
      <TransferSuggestionsPage />
    </SessionProvider>,
  );
  await screen.findByText(/SOBRA-ARA/);
  expect(api.transferSuggestions).toHaveBeenCalledWith({
    vaccineId: item.vaccineId,
    toUnitId: item.to.unitId,
    horizonDays: 120,
  });
});
