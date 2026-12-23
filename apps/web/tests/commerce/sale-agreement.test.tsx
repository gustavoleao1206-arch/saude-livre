// ADR-0067 (T-0104): o convênio na venda à pessoa, com os dados fictícios. O que não pode falhar: sem a tela nova ligada
// nada muda no balcão; o preço só vem do convênio que vale hoje, com o direito conferido; o que está fora do convênio
// segue a tabela da clínica; e o preço combinado não acumula desconto.
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CompaniesUnitsProvider } from "@/features/companies/redesign/rollout";
import { QuickSale } from "@/features/sales/quick-sale";
import { createDraft, saleContext } from "@/features/sales/quick-sale-data";
import { SessionProvider } from "@/lib/session/session-provider";
import { createCompaniesMock } from "@/mocks/commerce/companies";
import { createSalesMock } from "@/mocks/commerce/sales";
import { getCommerceStore } from "@/mocks/commerce/store";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../browser-mocks";
import { admin, cid, input, reset } from "./fixtures";

const { params } = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => params,
  usePathname: () => "/vendas/nova",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
vi.mock("@/features/sales/quick-sale-data", () => ({ createDraft: vi.fn(), saleContext: vi.fn() }));

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  reset();
  window.history.replaceState({}, "", "/vendas/nova");
  vi.mocked(saleContext).mockResolvedValue({
    unitId: admin().activeUnitId,
    appointments: [],
    entitlements: [],
    drafts: [],
    truncated: false,
    vaccines: [],
  });
  vi.mocked(createDraft).mockImplementation((s, v) => createSalesMock(s).create(v));
});

/** Um convênio que cobre a taxa domiciliar a R$ 20,00, pago pela pessoa no caixa. */
async function agreement(startsOn = "2026-11-01", endsOn = "2027-10-31") {
  const created = await createCompaniesMock(admin()).createContract({
    companyId: cid(1000),
    unitId: admin().activeUnitId!,
    startsOn,
    endsOn,
    paymentTermDays: 0,
    terms: { payer: "beneficiary", kind: "agreement", eligibility: "Apresentar o crachá" },
    priceItems: [{ itemKind: "service", itemId: cid(500), price: "20.00" }],
  });
  // Quem lança não ativa.
  const other = createCompaniesMock(getMockSession("financeiro"));
  return other.activateContract(created.id, { version: created.version });
}
const mount = (id?: string, units: string[] = admin().units.map((u) => u.id)) =>
  render(
    <CompaniesUnitsProvider units={units}>
      <SessionProvider session={admin()}>
        <QuickSale id={id} />
      </SessionProvider>
    </CompaniesUnitsProvider>,
  );
async function addPersonAndItem() {
  const name = await screen.findByRole("combobox", { name: "Paciente para novos itens" });
  fireEvent.change(name, { target: { value: "Ana Família" } });
  fireEvent.click(await screen.findByRole("option", { name: "Ana Família Exemplo" }));
  fireEvent.click(screen.getByRole("button", { name: "O pagador é o paciente" }));
  const lookup = screen.getByRole("combobox", { name: /Buscar vacina/ });
  fireEvent.change(lookup, { target: { value: "Taxa domiciliar" } });
  fireEvent.keyDown(lookup, { key: "Enter" });
  return screen.findByRole("article", { name: /Taxa domiciliar/ });
}
const picker = () => screen.findByRole("combobox", { name: "Convênio" });

it("com a tela nova desligada, o balcão continua como era", async () => {
  await agreement();
  mount(undefined, []);
  const row = await addPersonAndItem();
  expect(screen.queryByRole("combobox", { name: "Convênio" })).not.toBeInTheDocument();
  expect(row).not.toHaveTextContent("Convênio");
});

it("o preço do convênio exige conferir o direito, mostra a origem e não aceita outro desconto", async () => {
  const c = await agreement();
  mount();
  const row = await addPersonAndItem();
  fireEvent.change(within(row).getByLabelText("Desconto do item 1"), { target: { value: "1,00" } });
  fireEvent.change(await picker(), { target: { value: c.id } });
  await waitFor(() => expect(row).toHaveTextContent(`contrato nº ${c.number}`));
  expect(row).toHaveTextContent("R$ 20,00");
  expect(row).toHaveTextContent(/tabela da clínica/);
  expect(within(row).queryByLabelText("Desconto do item 1")).not.toBeInTheDocument();
  expect(screen.getByText("Apresentar o crachá")).toBeVisible();
  expect(screen.getAllByText("Confirme que a pessoa tem direito ao convênio.")[0]).toBeVisible();
  expect(createDraft).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("checkbox", { name: "Conferi que a pessoa tem direito a este convênio" }));
  fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
  await screen.findByText("Rascunho salvo");
  expect(vi.mocked(createDraft).mock.calls[0]![1]).toMatchObject({
    agreement: { contractId: c.id, eligibilityConfirmed: true },
    saleDiscount: null,
  });
  const sale = getCommerceStore(admin()).sales.at(-1)!;
  expect(sale).toMatchObject({
    status: "draft",
    total: "20.00",
    company: null,
    agreement: { contractId: c.id, contractNumber: c.number },
    items: [{ listPrice: "20.00", priceSource: { contractId: c.id } }],
  });
});

it("trocar a pessoa pede outra conferência do direito", async () => {
  const c = await agreement();
  mount();
  const row = await addPersonAndItem();
  fireEvent.change(await picker(), { target: { value: c.id } });
  const check = await screen.findByRole("checkbox", { name: "Conferi que a pessoa tem direito a este convênio" });
  fireEvent.click(check);
  expect(check).toBeChecked();
  // Mais um item para a mesma pessoa não muda quem foi conferido.
  fireEvent.change(within(row).getByLabelText(/Quantidade/), { target: { value: "2" } });
  expect(check).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Trocar Paciente para novos itens" }));
  const name = await screen.findByRole("combobox", { name: "Paciente para novos itens" });
  fireEvent.change(name, { target: { value: "Bruno" } });
  fireEvent.click(await screen.findByRole("option", { name: "Bruno Família Exemplo" }));
  await waitFor(() => expect(check).not.toBeChecked());
});

it("tirar o convênio volta para a tabela da clínica", async () => {
  const c = await agreement();
  mount();
  const row = await addPersonAndItem();
  const before = row.textContent;
  fireEvent.change(await picker(), { target: { value: c.id } });
  await waitFor(() => expect(row).toHaveTextContent("R$ 20,00"));
  fireEvent.change(await picker(), { target: { value: "" } });
  await waitFor(() => expect(row.textContent).toBe(before));
});

it.each([
  ["antes do início", "2026-11-15", "2027-10-31"],
  ["depois do fim", "2026-01-01", "2026-11-13"],
])("%s, o convênio nem aparece para escolher", async (_when, startsOn, endsOn) => {
  await agreement(startsOn, endsOn);
  mount();
  const row = await addPersonAndItem();
  expect(row).toBeVisible();
  expect(screen.queryByRole("combobox", { name: "Convênio" })).not.toBeInTheDocument();
});

it("o convênio que terminou com a venda aberta avisa e segura a confirmação, mesmo com a tela nova desligada", async () => {
  const c = await agreement();
  const sale = await createSalesMock(admin()).create(
    input({ agreement: { contractId: c.id, eligibilityConfirmed: true } }),
  );
  Object.assign(
    getCommerceStore(admin()).contracts.find((r) => r.id === c.id)!,
    { endsOn: "2026-11-13" },
  );
  mount(sale.id, []);
  expect(await screen.findByText(/Este convênio não vale mais hoje nesta unidade/)).toBeVisible();
  for (const button of screen.getAllByRole("button", { name: "Confirmar venda" })) expect(button).toBeDisabled();
});
