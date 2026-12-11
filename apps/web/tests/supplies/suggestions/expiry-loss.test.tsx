import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { PurchaseSuggestion } from "@sl/contracts";
import { SuggestionsTable } from "@/features/purchases/suggestions/table";
const item: PurchaseSuggestion = {
  vaccineId: "90000000-0000-4000-8000-000000000001",
  vaccineName: "Vacina sintética",
  usedLast90Days: 80,
  coverageNeed: 20,
  scheduled: 0,
  pendingDoses: 0,
  minimum: 0,
  available: 10,
  openOrders: 0,
  incomingTransfers: 0,
  expiryLoss: { doses: 20, percent: 20.5, warning: true },
  suggestedDoses: 10,
  outflow: { d30: 20, d60: 50, d90: 80, d365: 80 },
  historyDays: 120,
  history: "ok",
  dailyAverage: 1,
  lastYearSamePeriod: null,
  demand: 20,
  expiringBeforeUse: 0,
  usable: 10,
  transferable: 0,
  suggestedBeforeTransfers: 10,
  ruptureOn: null,
  ruptureRisk: false,
  buyBy: null,
  coverageAfterDays: null,
  supplier: null,
  leadTime: null,
  lastCostPerDose: null,
  estimatedCost: null,
  products: [],
};
it("exibe perdas e selo sem modificar a sugestão, e preserva percentual nulo", () => {
  const props = { coverageDays: 30, financial: false, edits: {}, errors: {}, onEdit: vi.fn() };
  const view = render(<SuggestionsTable items={[item]} {...props} />);
  expect(screen.getByText("20 doses (20,5 %) vencidas em 90 dias")).toBeVisible();
  expect(screen.getByText("Atenção: perda por vencimento")).toBeVisible();
  const row = screen.getByRole("rowheader", { name: /Vacina sintética/ }).closest("tr")!;
  expect(row.querySelectorAll("td")[2]).toHaveTextContent("10");
  view.rerender(
    <SuggestionsTable items={[{ ...item, expiryLoss: { doses: 0, percent: null, warning: false } }]} {...props} />,
  );
  expect(screen.getByText("0 doses (—) vencidas em 90 dias")).toBeVisible();
  expect(screen.queryByText("Atenção: perda por vencimento")).not.toBeInTheDocument();
  expect(props.onEdit).not.toHaveBeenCalled();
});
