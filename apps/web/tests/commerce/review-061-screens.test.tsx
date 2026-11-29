import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore } from "@/mocks/commerce/store";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { createSalesMock } from "@/mocks/commerce/sales";
import * as financeData from "@/features/finance/data";
import * as salesData from "@/features/sales/data";
import { useCommerce } from "@/features/sales/shared";
import { CompaniesPage } from "@/features/companies/companies";
import { ContractsPage, ContractDetailPage } from "@/features/companies/contracts";
import { TitlesPage, TitleDetailPage } from "@/features/finance/titles";
import { TransfersPage } from "@/features/finance/transfers";
import { FinanceDashboardPage } from "@/features/finance/dashboard";
import { SettlementForm } from "@/features/finance/settlements";
import { SalesListPage } from "@/features/sales/list";
import { SaleDetailPage } from "@/features/sales/detail";
import { ApprovalsPage } from "@/features/sales/approvals";
import { installBrowserMocks } from "../browser-mocks";
import { admin, manager, cid, reset } from "./fixtures";
vi.mock("next/navigation", () => ({
  usePathname: () => "/financeiro",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
const db = () => getCommerceStore(admin());
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
async function loaded() {
  await waitFor(() => expect(screen.queryAllByText(/Carregando (dados|registros)…/)).toHaveLength(0));
}
async function confirm(label = "Confirmar", scope: HTMLElement = screen.getByRole("dialog")) {
  await userEvent.click(within(scope).getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.click(within(scope).getByRole("button", { name: label }));
}
const filterCases: [string, ReactNode, string[]][] = [
  [
    "títulos",
    <TitlesPage key="titles" direction="receivable" />,
    ["Situação do título", "Origem", "Unidade", "Tipo de contraparte", "Contraparte"],
  ],
  ["empresas", <CompaniesPage key="companies" />, ["Situação"]],
  ["contratos", <ContractsPage key="contracts" />, ["Empresa", "Unidade", "Situação do contrato"]],
  ["transferências", <TransfersPage key="transfers" />, ["Tipo de transferência", "Situação"]],
  ["vendas", <SalesListPage key="sales" />, ["Empresa"]],
];
it.each(filterCases)("1/2.1: filtros de %s têm nome exato, vazio e opção selecionável", async (_name, node, labels) => {
  mount(node);
  await loaded();
  for (const label of labels) {
    const select = screen.getByRole("combobox", { name: label }) as HTMLSelectElement;
    expect(select).toHaveValue("");
    expect(select.options[0]?.value).toBe("");
    if (select.options[1]) {
      const value = select.options[1].value;
      fireEvent.change(select, { target: { value } });
      expect(select).toHaveValue(value);
      expect(select).toHaveAccessibleName(label);
      fireEvent.change(select, { target: { value: "" } });
    }
  }
});
it("1: alcance e origem são localizados exatamente como no Playwright", async () => {
  mount(<FinanceDashboardPage />);
  await loaded();
  const select = screen.getByLabelText("Alcance", { exact: true });
  fireEvent.change(select, { target: { value: "network" } });
  expect(select).toHaveValue("network");
  await loaded();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it("1: quem lançou não aprova, outro perfil vê o cartão e aprova", async () => {
  const f = createFinanceMock(admin());
  const title = (
    await f.createTitle({
      direction: "payable",
      unitId: admin().activeUnitId!,
      categoryId: db().categories.find((c) => c.direction === "expense")!.id,
      counterparty: { kind: "other", name: "Prestador sintético" },
      description: "Conta manual revisão",
      dueOn: "2026-11-14",
      amount: "123.45",
    })
  ).items[0]!;
  const first = mount(<TitleDetailPage id={title.id} />);
  await loaded();
  expect(screen.queryByRole("button", { name: "Aprovar pagamento" })).not.toBeInTheDocument();
  first.unmount();
  mount(<TitleDetailPage id={title.id} />, getMockSession("financeiro"));
  await userEvent.click(await screen.findByRole("button", { name: "Aprovar pagamento" }));
  expect(within(screen.getByRole("dialog")).getByText("Prestador sintético")).toBeVisible();
  await confirm();
  expect(await screen.findByRole("button", { name: "Baixar título" })).toBeVisible();
  expect((await f.title(title.id)).status).toBe("approved");
});
function PermissionProbe({ target }: { target: string | null }) {
  const { canAt } = useCommerce();
  return <p>{String(canAt(target, "finance.write"))}</p>;
}
it("2.2: canAt exige escrita na unidade do registro ou na rede", () => {
  const s = admin();
  const local = { ...s, networkPermissions: [] };
  const a = mount(<PermissionProbe target={s.units[1]!.id} />, local);
  expect(screen.getByText("false")).toBeVisible();
  a.unmount();
  const b = mount(<PermissionProbe target={s.activeUnitId} />, {
    ...local,
    permissions: local.permissions.filter((p) => p !== "finance.write"),
  });
  expect(screen.getByText("false")).toBeVisible();
  b.unmount();
  const c = mount(<PermissionProbe target={s.activeUnitId} />, local);
  expect(screen.getByText("true")).toBeVisible();
  c.unmount();
  mount(<PermissionProbe target={null} />, s);
  expect(screen.getByText("true")).toBeVisible();
});
it.each([cid(1040), cid(1043), cid(1073)])(
  "2.2: título %s de outra unidade oculta escrita, baixa e chave",
  async (id) => {
    const s = admin();
    const raw = db().titles.find((t) => t.id === id)!;
    raw.unitId = s.units[1]!.id;
    if (raw.meta) raw.meta.unitId = raw.unitId;
    mount(<TitleDetailPage id={id} />, {
      ...s,
      networkPermissions: s.networkPermissions.filter((p) => p !== "finance.write"),
    });
    await loaded();
    for (const name of ["Editar título", "Conferir título", "Baixar título", "Conferir chave PIX"])
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  },
);
it("2.2/2.3: seleção e botão de baixa exigem aprovação e escrita no título", async () => {
  const s = admin();
  const other = db().titles.find((t) => t.id === cid(1043))!;
  other.unitId = s.units[1]!.id;
  other.meta!.unitId = other.unitId;
  const view = mount(<TitlesPage direction="payable" />, {
    ...s,
    networkPermissions: s.networkPermissions.filter((p) => p !== "finance.write"),
  });
  await loaded();
  expect(screen.queryByRole("checkbox", { name: "Selecionar Conta administrativa 2" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Selecionar Conta administrativa 3" })).not.toBeInTheDocument();
  view.unmount();
  mount(<TitleDetailPage id={cid(1042)} />);
  await loaded();
  expect(screen.queryByRole("button", { name: "Baixar título" })).not.toBeInTheDocument();
});
it("2.4: unidade do filtro, manual e alcance respeitam a permissão local", async () => {
  const s = { ...admin(), networkPermissions: [] };
  const view = mount(<TitlesPage direction="receivable" />, s);
  await loaded();
  expect(
    Array.from((screen.getByLabelText("Unidade", { exact: true }) as HTMLSelectElement).options).map((o) => o.value),
  ).toEqual(["", s.activeUnitId]);
  await userEvent.click(screen.getByRole("button", { name: "Lançamento manual" }));
  const manual = screen.getByLabelText("Unidade do título") as HTMLSelectElement;
  expect(
    Array.from(manual.options)
      .filter((o) => o.value)
      .map((o) => o.value),
  ).toEqual([s.activeUnitId]);
  view.unmount();
  mount(<FinanceDashboardPage />, s);
  await loaded();
  expect(Array.from((screen.getByLabelText("Alcance") as HTMLSelectElement).options).map((o) => o.value)).toEqual([
    s.activeUnitId,
  ]);
});
it("2.2: depósito e contas da transferência usam escrita pela unidade da conta", async () => {
  const s = admin();
  db().accounts.find((a) => a.id === cid(200))!.unitId = s.units[1]!.id;
  mount(<TransfersPage />, { ...s, networkPermissions: s.networkPermissions.filter((p) => p !== "finance.write") });
  await loaded();
  expect(screen.queryByRole("button", { name: "Confirmar depósito" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Nova transferência ou depósito" }));
  expect(
    within(screen.getByLabelText("Conta de origem")).queryByRole("option", { name: "Banco sintético 1" }),
  ).not.toBeInTheDocument();
});
it("2.7: Financeiro tem Conferência de caixas, aprovador de vendas não duplica atalho", async () => {
  const view = mount(<TitlesPage direction="receivable" />, getMockSession("financeiro"));
  expect(screen.getByRole("link", { name: "Conferência de caixas" })).toHaveAttribute("href", "/vendas/aprovacoes");
  view.unmount();
  mount(<TitlesPage direction="receivable" />);
  expect(screen.queryByRole("link", { name: "Conferência de caixas" })).not.toBeInTheDocument();
});
it("2.5/3.4: lista mostra razão social sem ler detalhes das vendas", async () => {
  const api = createSalesMock(admin());
  const get = vi.spyOn(api, "get");
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  mount(<SalesListPage />);
  await loaded();
  expect(within(screen.getByRole("table")).getByText("Aurora Serviços Exemplo Ltda.")).toBeVisible();
  expect(get).not.toHaveBeenCalled();
});
async function cancellation() {
  const sales = createSalesMock(admin());
  const sale = await sales.get(cid(1020));
  return sales.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 1 }],
    refundPlan: [],
    reason: "Cancelar uma unidade",
  });
}
it("2.5: detalhe reutiliza a venda já carregada para o pedido", async () => {
  await cancellation();
  const api = createSalesMock(admin());
  const get = vi.spyOn(api, "get");
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  mount(<SaleDetailPage id={cid(1020)} />);
  await loaded();
  expect(screen.getAllByRole("table", { name: "Fatura da empresa" }).length).toBeGreaterThan(0);
  expect(get).toHaveBeenCalledTimes(1);
});
it.each([false, true])("0.6.4: fila usa a fatura do pedido, indisponível=%s, sem ler vendas", async (missing) => {
  const request = await cancellation();
  const api = createSalesMock(manager());
  const get = vi.spyOn(api, "get").mockRejectedValue(new Error("A fila não deve ler vendas"));
  const list = vi.spyOn(api, "list").mockRejectedValue(new Error("A fila não deve listar vendas"));
  if (missing) vi.spyOn(api, "requests").mockResolvedValue({ items: [{ ...request, invoice: [] }], nextCursor: null });
  vi.spyOn(salesData, "createSalesData").mockReturnValue(api);
  mount(<ApprovalsPage />, manager());
  await loaded();
  const card = (await screen.findByRole("heading", { name: "Cancelamento com devolução · Venda 20" })).closest(
    "article",
  )!;
  if (missing) expect(within(card).getByText(/Fatura indisponível/)).toBeVisible();
  else {
    const table = within(card).getByRole("table", { name: "Fatura atual e nova fatura após cancelamento" });
    expect(table).toHaveTextContent("Valor atual");
    expect(table).toHaveTextContent("Valor após cancelamento");
    expect(table.querySelectorAll("tbody tr")).toHaveLength(request.invoice.length);
    expect(table).toHaveTextContent("Parcela cancelada");
    expect(within(card).queryByText(/Fatura indisponível/)).not.toBeInTheDocument();
    await userEvent.click(within(card).getByRole("button", { name: "Aprovar pedido" }));
    expect(
      within(screen.getByRole("dialog")).getByRole("table", { name: "Fatura atual e nova fatura após cancelamento" }),
    ).toBeVisible();
  }
  expect(get).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
});
it("3.1: histórico mostra valores e permite estorno por linha com confirmação", async () => {
  const batch = db().batches.find((b) => b.id === cid(1030))!;
  const titleId = batch.lines[0]!.titleId;
  const api = createFinanceMock(admin());
  const reverse = vi.spyOn(api, "reverseSettlement");
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
  mount(<TitleDetailPage id={titleId} />);
  await loaded();
  const table = screen.getByRole("table", { name: "Baixas do título" });
  for (const label of [
    "Data",
    "Conta",
    "Principal",
    "Juros",
    "Multa",
    "Desconto",
    "Retenções",
    "Valor",
    "Registrado por",
    "Estorno",
  ])
    expect(within(table).getByRole("columnheader", { name: label })).toBeVisible();
  expect(table).toHaveTextContent("entrada / crédito");
  await userEvent.click(within(table).getByRole("button", { name: /^Ações:/ }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Baixa duplicada" } });
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await waitFor(() => expect(reverse).toHaveBeenCalledWith(cid(1031), { reason: "Baixa duplicada" }));
  await waitFor(() =>
    expect(screen.getByRole("table", { name: "Baixas do título" })).toHaveTextContent("Baixa duplicada"),
  );
  expect(screen.queryByRole("button", { name: "Estornar" })).not.toBeInTheDocument();
});
it.each(["own", "local", "refund"])("3.1: histórico impede estorno %s", async (kind) => {
  const batch = db().batches.find((b) => b.id === cid(1030))!;
  const titleId = batch.lines[0]!.titleId;
  const s = kind === "own" ? getMockSession("financeiro") : admin();
  if (kind === "local") s.networkPermissions = [];
  if (kind === "refund") {
    const t = db().titles.find((t) => t.id === titleId)!;
    t.origin = "refund";
    t.meta!.origin = "refund";
  }
  mount(<TitleDetailPage id={titleId} />, s);
  await loaded();
  expect(screen.queryByRole("button", { name: "Estornar" })).not.toBeInTheDocument();
});
it("3.1/4.1: estorno recusado por crédito mostra detail sem remover histórico", async () => {
  const sales = createSalesMock(admin());
  const sale = await sales.get(cid(1020));
  const request = await sales.createRequest(sale.id, {
    kind: "cancellation",
    version: sale.version,
    items: [{ itemId: sale.items[0]!.id, quantity: 3 }],
    refundPlan: [],
    reason: "Cancelar compra",
  });
  await createSalesMock(manager()).approveRequest(request.id, { saleVersion: request.saleVersion });
  const titleId = db().batches.find((b) => b.id === cid(1030))!.lines[0]!.titleId;
  mount(<TitleDetailPage id={titleId} />);
  await loaded();
  await userEvent.click(
    within(screen.getByRole("table", { name: "Baixas do título" })).getByRole("button", { name: /^Ações:/ }),
  );
  await userEvent.click(screen.getByRole("menuitem", { name: "Excluir" }));
  fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Estorno solicitado" } });
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  expect(
    await screen.findByText(
      "A venda já tem crédito ou devolução sobre este valor; resolva-os antes de estornar a baixa.",
    ),
  ).toBeVisible();
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Fechar" }));
  expect(screen.getByRole("table", { name: "Baixas do título" }).querySelectorAll("tbody tr")).toHaveLength(1);
});
async function settlementForm(charges: boolean) {
  const f = createFinanceMock(admin());
  const raw = db().titles.find((t) => t.origin === "sale_invoice" && t.status === "open")!;
  const title = {
    ...(await f.title(raw.id)),
    openAmount: "1000.00",
    dueOn: "2026-11-01",
    lateCharges: charges ? { finePercent: "2.00", interestPercentPerMonth: "1.00" } : null,
  };
  const options = {
    accounts: (await f.accounts({})).items,
    categories: (await f.categories({})).items,
    acquirers: (await f.acquirers()).items,
    companies: [],
    suppliers: [],
  };
  const session = admin();
  const view = mount(<SettlementForm titles={[title]} options={options} onDone={vi.fn()} />, session);
  await loaded();
  return () =>
    view.rerender(
      <SessionProvider session={session}>
        <SettlementForm titles={[{ ...title }]} options={{ ...options }} onDone={vi.fn()} />
      </SessionProvider>,
    );
}
it("3.2: sugere mora no vencido, permite editar e recalcula quando a data muda", async () => {
  await settlementForm(true);
  const date = screen.getByLabelText("Data da baixa");
  const interest = screen.getByLabelText("Juros · linha 1");
  const fine = screen.getByLabelText("Multa · linha 1");
  fireEvent.change(date, { target: { value: "2026-11-16" } });
  await waitFor(() => expect(interest).toHaveValue("5,00"));
  expect(fine).toHaveValue("20,00");
  expect(fine).toHaveAccessibleDescription("sugerido pelo contrato");
  fireEvent.change(fine, { target: { value: "12,34" } });
  expect(fine).toHaveValue("12,34");
  fireEvent.change(date, { target: { value: "2026-12-01" } });
  await waitFor(() => expect(interest).toHaveValue("10,00"));
  expect(fine).toHaveValue("20,00");
  fireEvent.change(date, { target: { value: "2026-11-01" } });
  await waitFor(() => expect(interest).toHaveValue("0,00"));
  expect(fine).toHaveValue("0,00");
});
it("3.2: sem encargos contratuais, multa e juros começam zerados", async () => {
  await settlementForm(false);
  fireEvent.change(screen.getByLabelText("Data da baixa"), { target: { value: "2026-11-16" } });
  expect(screen.getByLabelText("Juros · linha 1")).toHaveValue("0,00");
  expect(screen.getByLabelText("Multa · linha 1")).toHaveValue("0,00");
});
it("3.3: Financeiro inclui serviços nos preços do contrato", async () => {
  mount(<ContractDetailPage id={cid(1010)} />, getMockSession("financeiro"));
  await loaded();
  await userEvent.click(screen.getByRole("button", { name: "Editar rascunho" }));
  await userEvent.click(screen.getByRole("button", { name: "Adicionar preço" }));
  fireEvent.change(screen.getByLabelText("Tipo do item 1", { exact: true }), { target: { value: "service" } });
  expect(await screen.findByRole("option", { name: "Taxa domiciliar sintética" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Item 1", { exact: true }), { target: { value: cid(500) } });
  fireEvent.change(screen.getByLabelText("Preço do item 1", { exact: true }), { target: { value: "30,01" } });
  await confirm("Salvar contrato");
  await waitFor(() =>
    expect(db().contracts.find((c) => c.id === cid(1010))!.prices).toMatchObject([
      { itemId: cid(500), price: "30.01" },
    ]),
  );
});

it("0.6.4: baixa preserva multa e juros editados quando o pai renderiza de novo", async () => {
  const rerender = await settlementForm(true);
  fireEvent.change(screen.getByLabelText("Multa · linha 1"), { target: { value: "12,34" } });
  fireEvent.change(screen.getByLabelText("Juros · linha 1"), { target: { value: "7,89" } });
  rerender();
  await loaded();
  expect(screen.getByLabelText("Multa · linha 1")).toHaveValue("12,34");
  expect(screen.getByLabelText("Juros · linha 1")).toHaveValue("7,89");
});

vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
