import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SessionProvider } from "@/lib/session/session-provider";
import { SupplierComparisonPage } from "@/features/purchases/comparison/page";
import * as facade from "@/features/stock/data";
import { createStockMock } from "@/mocks/supplies/stock";
import { getMockSession } from "@/mocks/session";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const session = getMockSession("admin");
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-12-09T15:00:00Z";
});
const mount = () =>
  render(
    <SessionProvider session={session}>
      <SupplierComparisonPage />
    </SessionProvider>,
  );
it("mostra histórico, critérios em texto, fornecedor único e tabela equivalente ao gráfico", async () => {
  const api = createStockMock(session);
  const data = await api.supplierComparison({ months: 12 });
  const vaccine = data.vaccines.find((v) => v.suppliers.length > 0)!;
  const supplier = vaccine.suppliers[0]!;
  const list = vi.spyOn(api, "supplierComparison").mockResolvedValue({
    ...data,
    vaccines: [
      {
        ...vaccine,
        suppliers: [
          { ...supplier, bestIn: ["average_cost", "lead_time"] },
          { ...supplier, supplierId: crypto.randomUUID(), supplierName: "Fornecedor de comparação", bestIn: [] },
        ],
      },
      { ...vaccine, vaccineId: crypto.randomUUID(), vaccineName: "Vacina com um fornecedor", suppliers: [supplier] },
    ],
  });
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  mount();
  await screen.findByText("Menor custo médio");
  expect(screen.getByText("Menor prazo de entrega")).toBeVisible();
  expect(screen.getByText("Só um fornecedor no período: sem comparação")).toBeVisible();
  const table = screen.getByRole("table", { name: `Recebimentos de ${vaccine.vaccineName}` });
  expect(within(table).getByRole("columnheader", { name: "Ocorrências" })).toBeVisible();
  expect(screen.getAllByRole("table", { name: `Custo mensal — ${supplier.supplierName}` }).length).toBeGreaterThan(0);
  expect(screen.getByText(/Não são cotações/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("Meses (3 a 24)"), { target: { value: "3" } });
  await waitFor(() => expect(list).toHaveBeenLastCalledWith({ months: 3 }));
  fireEvent.change(screen.getByLabelText("Meses (3 a 24)"), { target: { value: "25" } });
  expect(screen.getByRole("alert")).toHaveTextContent("Use de 3 a 24 meses");
});
it("403 não mostra valores e informa falta de permissão", async () => {
  const api = createStockMock(session);
  vi.spyOn(api, "supplierComparison").mockRejectedValue(new ProblemError(problemFromCode("access.forbidden")));
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  mount();
  expect(await screen.findByRole("alert")).toHaveTextContent("Você não tem permissão");
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});
