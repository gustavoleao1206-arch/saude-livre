import { createRequire } from "node:module";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider } from "@/lib/session/session-provider";
import { CustomerAdvancesPage } from "@/features/finance/customer-advances";
import * as financeData from "@/features/finance/data";
import { resetApplicationsStore } from "@/mocks/applications/store";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { createSalesMock } from "@/mocks/commerce/sales";
import { commerceMockControls, getCommerceStore } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import * as C from "@sl/contracts";
import { installBrowserMocks } from "../browser-mocks";
import { packageSale } from "../packages/fixtures";
import { applyDose, reverseDose } from "../support/doses";
import { admin, manager, reception, reset } from "./fixtures";

/** ADR-0055: o dinheiro do pacote é adiantamento até a dose ser aplicada. */

vi.mock("next/navigation", () => ({
  usePathname: () => "/financeiro/adiantamentos",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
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
  reset();
  resetApplicationsStore();
});
const mount = (session = admin()) =>
  render(
    <SessionProvider session={session}>
      <CustomerAdvancesPage />
    </SessionProvider>,
  );
/** O relógio da API fictícia para em novembro de 2026. */
const november = async () => fireEvent.change(await screen.findByLabelText("Mês"), { target: { value: "2026-11" } });
/** Vendido por R$ 240,00 em 14/11: três doses de R$ 80,00. */
async function soldPackage(paid = true) {
  const { sale, doses } = await packageSale();
  if (paid) await createSalesMock(reception()).pay(sale.id, { method: "cash", amount: "240.00", tendered: "240.00" });
  commerceMockControls.now = "2026-11-25T15:00:00Z";
  return { sale, doses };
}
const api = () => createFinanceMock(admin());
const rowOf = async (situation: C.CustomerAdvanceSituation, saleId: string) =>
  (await api().customerAdvanceSales({ month: "2026-11", situation, limit: 100 })).items.find(
    (row) => row.sale.id === saleId,
  );
const signed = (value: string) => (value.startsWith("-") ? -C.moneyToCents(value.slice(1)) : C.moneyToCents(value));

it("a dose aplicada tira o valor do adiantamento, e o estorno devolve", async () => {
  const { sale, doses } = await soldPackage();
  expect(await rowOf("advance", sale.id)).toMatchObject({
    received: "240.00",
    recognized: "0.00",
    balance: "240.00",
    openDoses: 3,
  });
  applyDose(doses[0]!.id, "2026-11-20T13:00:00Z");
  expect(await rowOf("advance", sale.id)).toMatchObject({ recognized: "80.00", balance: "160.00", openDoses: 2 });
  reverseDose(doses[0]!.id, "2026-11-21T13:00:00Z");
  expect(await rowOf("advance", sale.id)).toMatchObject({ recognized: "0.00", balance: "240.00", openDoses: 3 });
  const { total } = await api().customerAdvances({ month: "2026-11" });
  expect(
    signed(total.opening) +
      signed(total.received) -
      signed(total.returned) -
      signed(total.recognized) +
      signed(total.receivableChange),
  ).toBe(signed(total.closing));
});

it("a tela mostra o movimento, as vendas e o que falta receber", async () => {
  const { sale, doses } = await soldPackage(false);
  applyDose(doses[0]!.id, "2026-11-20T13:00:00Z");
  const view = mount();
  await november();
  expect(await screen.findByRole("heading", { name: "Movimento até 25/11/2026" })).toBeVisible();
  expect(screen.getByText("Saldo no início do mês")).toBeVisible();
  expect(screen.getByText("A receber de doses já aplicadas")).toBeVisible();
  await userEvent.selectOptions(screen.getByLabelText("Situação"), "receivable");
  const table = within(await screen.findByRole("table", { name: "Vendas do adiantamento" }));
  const row = table.getByRole("link", { name: `Venda ${sale.number}` }).closest("tr")!;
  expect(row).toHaveTextContent(/80,00/);
  expect(table.getByRole("columnheader", { name: "A receber" })).toBeInTheDocument();
  expect(await violations(view.container)).toEqual([]);
});

it("o pacote vencido vira pendência e leva às vendas, sem virar receita", async () => {
  const { sale, doses } = await soldPackage();
  for (const dose of getCommerceStore(admin()).entitlements.filter((d) => doses.some((v) => v.id === d.id)))
    Object.assign(dose.package!, { usableUntil: "2026-11-20", expired: true });
  mount();
  await november();
  expect(await screen.findByText(/1 venda tem pacote vencido com dose sem uso/)).toHaveTextContent(
    /Isso não vira receita sozinho/,
  );
  await userEvent.click(screen.getByRole("button", { name: "Ver vendas" }));
  expect(screen.getByLabelText("Situação")).toHaveValue("expired");
  const table = within(await screen.findByRole("table", { name: "Vendas do adiantamento" }));
  expect(table.getAllByText("Vencido")).toHaveLength(1);
  expect(table.getByRole("link", { name: `Venda ${sale.number}` })).toBeVisible();
});

it("o gerente vê só a unidade dele; sem permissão, nada é consultado; mês futuro é recusado", async () => {
  const list = await createFinanceMock(manager()).customerAdvances({ month: "2026-11" });
  expect(list.units.every((u) => u.unit.id === manager().activeUnitId)).toBe(true);
  const view = mount(manager());
  expect(await screen.findByLabelText("Unidade")).toHaveValue(manager().activeUnitId);
  expect(screen.queryByRole("option", { name: "Todas" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Mês"), { target: { value: "2099-01" } });
  expect(screen.getByRole("alert")).toHaveTextContent("Escolha um mês entre janeiro de 2026 e o mês atual.");
  view.unmount();
  const facade = vi.spyOn(financeData, "createFinanceData");
  mount(getMockSession("aplicador"));
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(facade).not.toHaveBeenCalled();
});
