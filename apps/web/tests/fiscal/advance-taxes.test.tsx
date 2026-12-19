import { createRequire } from "node:module";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { SessionProvider } from "@/lib/session/session-provider";
import { FiscalAdvanceTaxesPage } from "@/features/fiscal/advance-taxes";
import { resetApplicationsStore } from "@/mocks/applications/store";
import { commerceMockControls } from "@/mocks/commerce/store";
import { createSalesMock } from "@/mocks/commerce/sales";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { reception } from "../commerce/fixtures";
import { packageSale } from "../packages/fixtures";
import { applyDose } from "../support/doses";
import { admin, nationalInput, settingsInput, setup, certificateInput } from "./fixtures";

/** ADR-0055 §3: o que o cliente paga antes da dose antecipa CBS e IBS, e a dose aplicada acerta. */

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal/antecipacao",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run(node: Element, options: unknown): Promise<{ violations: unknown[] }>;
};
const violations = async (node: Element) =>
  (await axe.run(node, { rules: { "color-contrast": { enabled: false } } })).violations;

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  setup();
  resetApplicationsStore();
});
const unit = () => admin().units.find((u) => u.id === admin().activeUnitId)!;
const mount = (session = admin()) =>
  render(
    <SessionProvider session={session}>
      <FiscalAdvanceTaxesPage />
    </SessionProvider>,
  );
/** O relógio da API fictícia para em novembro de 2026. */
async function november() {
  fireEvent.change(await screen.findByLabelText("Mês"), { target: { value: "2026-11" } });
  fireEvent.change(screen.getByLabelText("CNPJ da unidade"), { target: { value: unit().id } });
}
/** CBS de 0,90% e IBS de 0,10%, com a redução de 60% das vacinas: 0,36% e 0,04%. */
async function withRule() {
  const api = createFiscalMock(admin());
  await api.uploadCertificate(unit().legalEntityId, certificateInput);
  await api.updateSettings(unit().legalEntityId, {
    ...settingsInput,
    national: { ...nationalInput, ibsCbs: { cst: "200", classCode: "200029", operationIndicator: null } },
  });
  await api.createTaxRate({
    municipalityCode: null,
    validFrom: "2026-01-01",
    validTo: null,
    cbsRate: "0.90",
    ibsStateRate: "0.10",
    ibsMunicipalRate: "0.00",
    excludeIss: false,
    excludePisCofins: false,
    legalBasis: "Regra sintética de teste",
  } as never);
  await api.createTaxClassification({
    cst: "200",
    classCode: "200029",
    description: "Classificação sintética",
    validFrom: "2026-01-01",
    validTo: null,
    cbsReduction: "60.00",
    ibsStateReduction: "60.00",
    ibsMunicipalReduction: "60.00",
    legalBasis: "Regra sintética de teste",
  } as never);
}
/** Vendida e paga em 14/11 por R$ 240,00; a primeira das três doses é aplicada em 20/11. */
async function paidPackage() {
  const { sale, doses } = await packageSale();
  await createSalesMock(reception()).pay(sale.id, { method: "cash", amount: "240.00", tendered: "240.00" });
  commerceMockControls.now = "2026-11-25T15:00:00Z";
  applyDose(doses[0]!.id, "2026-11-20T13:00:00Z");
  return sale;
}
const entityTable = async () =>
  within(await screen.findByRole("table", { name: `CBS e IBS do mês: ${unit().legalEntityName}` }));
const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent!.replaceAll("\u00a0", " "));

it("mostra o mês do CNPJ, a venda e o aviso do ano de teste", async () => {
  await withRule();
  const sale = await paidPackage();
  const store = getFiscalStore(admin());
  expect(store.taxRates).toHaveLength(1);
  const view = mount();
  await november();
  const table = await entityTable();
  const [, advanced, supplied, offset, , debit, balance] = table.getAllByRole("row");
  const own = await createFiscalMock(admin()).advanceTaxSales({ month: "2026-11", limit: 100 });
  const mine = own.items.find((s) => s.sale.id === sale.id)!;
  expect(mine.advanced).toEqual({ base: "240.00", cbs: "0.86", ibs: "0.10" });
  expect(mine.supplied).toEqual({ base: "80.00", cbs: "0.29", ibs: "0.03" });
  expect(mine.balance).toMatchObject({ base: "160.00" });
  expect(cells(advanced!)[0]).toContain("Pago antes da dose");
  expect(cells(supplied!)[0]).toContain("Doses aplicadas e serviços");
  expect(cells(offset!)[2]).toContain("−");
  expect(cells(debit!)[0]).toContain("Débito do mês");
  expect(cells(balance!)[0]).toContain("Antecipação em aberto em 25/11/2026");
  expect(screen.getByText(/2026 é ano de teste/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("CNPJ da unidade"), { target: { value: "" } });
  expect(await screen.findByText("Nenhum movimento no mês.")).toBeVisible();
  expect(screen.getByText(/Base legal: LC 214\/2025, art. 10/)).toBeVisible();
  const sales = within(await screen.findByRole("table", { name: "Antecipação por venda" }));
  expect(sales.getByRole("link", { name: `Venda ${sale.number}` })).toHaveAttribute("href", `/vendas/${sale.id}`);
  expect(await violations(view.container)).toEqual([]);
});

it("sem regra cadastrada, diz o valor que ficou fora da conta", async () => {
  await paidPackage();
  mount();
  await november();
  expect(await screen.findByText(/falta a regra de CBS e IBS deste CNPJ/)).toBeVisible();
});

it("recusa o mês futuro sem consultar, e a unidade só vê o CNPJ dela", async () => {
  const view = mount();
  const month = await screen.findByLabelText("Mês");
  fireEvent.change(month, { target: { value: "2099-01" } });
  expect(screen.getByRole("alert")).toHaveTextContent("Escolha um mês entre janeiro de 2026 e o mês atual.");
  expect(month).toHaveAttribute("aria-invalid", "true");
  expect(screen.queryByRole("heading", { name: "Venda a venda" })).not.toBeInTheDocument();
  view.unmount();
  const manager = getMockSession("gerente");
  const own = await createFiscalMock(manager).advanceTaxes({ month: "2026-11" });
  expect(own.entities.map((e) => e.legalEntity.id)).toEqual([unit().legalEntityId]);
  const noAccess = mount(getMockSession("aplicador"));
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  noAccess.unmount();
});
