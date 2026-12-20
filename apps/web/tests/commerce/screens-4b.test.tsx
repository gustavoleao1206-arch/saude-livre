import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getCommerceStore } from "@/mocks/commerce/store";
import { CompaniesPage, CompanyDetailPage } from "@/features/companies/companies";
import { ContractsPage, ContractDetailPage } from "@/features/companies/contracts";
import { TitlesPage, TitleDetailPage } from "@/features/finance/titles";
import { TransfersPage } from "@/features/finance/transfers";
import { StatementPage } from "@/features/finance/statement";
import { BatchPage } from "@/features/finance/settlements";
import { FinanceDashboardPage, FinanceConfigurationPage } from "@/features/finance/dashboard";
import { SalesListPage } from "@/features/sales/list";
import { SaleFormPage } from "@/features/sales/form";
import { SaleDetailPage } from "@/features/sales/detail";
import * as companiesData from "@/features/companies/data";
import * as financeData from "@/features/finance/data";
import { createCompaniesMock } from "@/mocks/commerce/companies";
import { createFinanceMock } from "@/mocks/commerce/finance";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { admin, manager, cid, reset } from "./fixtures";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/financeiro",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  reset();
});
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const pages: [string, () => ReactNode][] = [
  ["Empresas", () => <CompaniesPage />],
  ["Empresa", () => <CompanyDetailPage id={cid(1000)} />],
  ["Contratos", () => <ContractsPage />],
  ["Contrato", () => <ContractDetailPage id={cid(1011)} />],
  ["Receber", () => <TitlesPage direction="receivable" />],
  ["Pagar", () => <TitlesPage direction="payable" />],
  ["Título", () => <TitleDetailPage id={cid(1042)} />],
  ["Transferências", () => <TransfersPage />],
  ["Extrato", () => <StatementPage id={cid(200)} />],
  ["Lote", () => <BatchPage id={cid(1030)} />],
  ["Fluxo", () => <FinanceDashboardPage />],
  ["Configurações", () => <FinanceConfigurationPage />],
];
it.each(pages)("%s com permissão carrega", async (_name, node) => {
  mount(node());
  await waitFor(() => expect(screen.queryAllByText(/Carregando (dados|registros)…/)).toHaveLength(0));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getAllByRole("navigation").length).toBeGreaterThan(0);
});
it.each(pages)("%s sem permissão não consulta fachadas", (_name, node) => {
  const a = vi.spyOn(companiesData, "createCompaniesData"),
    b = vi.spyOn(financeData, "createFinanceData");
  mount(node(), getMockSession("aplicador"));
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(a).not.toHaveBeenCalled();
  expect(b).not.toHaveBeenCalled();
});
it("contato fica fora do DOM para gerente da unidade", async () => {
  const { container } = mount(<CompanyDetailPage id={cid(1000)} />, manager());
  await screen.findByText(/O contato é dado pessoal/);
  expect(container.innerHTML).not.toMatch(/Contato Sintético|contato@example.test/);
  expect(screen.queryByRole("button", { name: "Editar empresa" })).not.toBeInTheDocument();
});
it("autor não decide e outro perfil vê todos os dados antes da aprovação", async () => {
  const view = mount(<TitleDetailPage id={cid(1042)} />, getMockSession("financeiro"));
  await screen.findByText(/Você lançou, conferiu/);
  expect(screen.queryByRole("button", { name: "Aprovar pagamento" })).not.toBeInTheDocument();
  view.unmount();
  mount(<TitleDetailPage id={cid(1042)} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Aprovar pagamento" }));
  const dialog = within(screen.getByRole("dialog"));
  for (const text of [
    "Contraparte",
    "Documento",
    "Valor",
    "Vencimento",
    "Categoria",
    "Unidade",
    "Lançado",
    "Conferido",
    "Conta administrativa 2",
  ])
    expect(dialog.getByText(text, { exact: true })).toBeVisible();
});
it("quem registrou a baixa não vê estorno", async () => {
  mount(<BatchPage id={cid(1030)} />, getMockSession("financeiro"));
  await screen.findByRole("table");
  expect(screen.queryByRole("button", { name: /Estornar/ })).not.toBeInTheDocument();
});
it("chave revelada é auditada, mostra titular e sai de todo DOM ao esconder e fechar", async () => {
  const { container } = mount(<TitleDetailPage id={cid(1073)} />, getMockSession("financeiro"));
  await userEvent.setup().click(await screen.findByRole("button", { name: "Conferir chave PIX" }));
  expect(container.innerHTML).not.toContain("devolucao@example.test");
  await userEvent.setup().click(screen.getByRole("button", { name: "Mostrar chave" }));
  expect(await screen.findByText("devolucao@example.test")).toBeVisible();
  expect(screen.getByText(/Titular:/)).toBeVisible();
  expect(getCommerceStore(admin()).audit.some((a) => a.action === "finance.payment_key_viewed")).toBe(true);
  await userEvent.setup().click(screen.getByRole("button", { name: "Esconder chave" }));
  expect(document.body.innerHTML).not.toContain("devolucao@example.test");
  await userEvent.setup().click(screen.getByRole("button", { name: "Fechar" }));
  expect(document.body.innerHTML).not.toContain("devolucao@example.test");
});
it("financeiro mostra E2E sem nome nem vacina e fluxo apenas soma pessoas", async () => {
  const view = mount(<TitleDetailPage id={cid(1053)} />, getMockSession("financeiro"));
  await screen.findByText(/Venda nº/);
  expect(view.container.innerHTML).not.toMatch(/Ana Família|Vacina sintética|Influenza/);
  expect(view.container.textContent).toMatch(/E[0-9]/);
  view.unmount();
  const flow = mount(<FinanceDashboardPage />, getMockSession("financeiro"));
  await screen.findByText(/Valores fora da série/);
  expect(flow.container.innerHTML).not.toMatch(/Ana Família|Vacina sintética|Influenza/);
  expect(screen.queryByRole("link", { name: /Consultar vendas/ })).not.toBeInTheDocument();
});
it("venda à empresa exibe fatura, empresa e contrato sem receber nem trocar", async () => {
  mount(<SaleDetailPage id={cid(1020)} />);
  await screen.findByRole("table", { name: "Fatura da empresa" });
  expect(screen.queryByRole("button", { name: "Receber" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Trocar itens/ })).not.toBeInTheDocument();
  expect(screen.getByText(/Para trocar itens, cancele e crie outra venda/)).toBeVisible();
});
it("CNPJ duplicado associa detail ao campo", async () => {
  const api = createCompaniesMock(admin());
  vi.spyOn(api, "createCompany").mockRejectedValue(
    new ProblemError(
      problemFromCode("company.cnpj_duplicate", {
        detail: "CNPJ já cadastrado nesta rede",
        errors: [{ path: "cnpj", message: "CNPJ já cadastrado nesta rede" }],
      }),
    ),
  );
  vi.spyOn(companiesData, "createCompaniesData").mockReturnValue(api);
  mount(<CompaniesPage />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Nova empresa" }));
  fireEvent.change(screen.getByLabelText("CNPJ", { exact: true }), { target: { value: "11222333000181" } });
  fireEvent.change(screen.getByLabelText("Razão social"), { target: { value: "Empresa de teste" } });
  await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.setup().click(screen.getByRole("button", { name: "Salvar empresa" }));
  await waitFor(() => expect(screen.getByLabelText("CNPJ", { exact: true })).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getByLabelText("CNPJ", { exact: true })).toHaveAccessibleDescription(
    expect.stringContaining("CNPJ já cadastrado"),
  );
});
it("conferência exige categoria no campo e mantém detail", async () => {
  mount(<TitleDetailPage id={cid(1040)} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Conferir título" }));
  await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.setup().click(screen.getByRole("button", { name: "Confirmar" }));
  await waitFor(() => expect(screen.getByLabelText("Categoria")).toHaveAttribute("aria-invalid", "true"));
});
it("conflito de versão recarrega título e explica", async () => {
  const api = createFinanceMock(admin());
  vi.spyOn(api, "approveTitle").mockRejectedValue(new ProblemError(problemFromCode("resource.version_conflict")));
  const read = vi.spyOn(api, "title");
  vi.spyOn(financeData, "createFinanceData").mockReturnValue(api);
  mount(<TitleDetailPage id={cid(1042)} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Aprovar pagamento" }));
  await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.setup().click(screen.getByRole("button", { name: "Confirmar" }));
  await screen.findByText(/Dados recarregados/);
  expect(read.mock.calls.length).toBeGreaterThan(1);
});

const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
async function confirmForm(label = "Confirmar") {
  const scope = screen.queryByRole("dialog") ? within(screen.getByRole("dialog")) : screen;
  await userEvent.setup().click(scope.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.setup().click(scope.getByRole("button", { name: label }));
}
it("formulário cria contrato com preço de serviço e datas", async () => {
  mount(<CompanyDetailPage id={cid(1000)} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Novo contrato" }));
  change("Início", "2026-01-01");
  change("Parcelas (1 a 12)", "3");
  await userEvent.setup().click(screen.getByRole("button", { name: "Adicionar preço" }));
  change("Tipo do item 1", "service");
  await screen.findByRole("option", { name: /Taxa domiciliar/ });
  change("Item 1", cid(500));
  change("Preço do item 1", "30,01");
  await confirmForm("Salvar contrato");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const last = getCommerceStore(admin()).contracts.at(-1)!;
  expect(last.installments).toBe(3);
  expect(last.prices[0]?.price).toBe("30.01");
});
it("formulário de venda à empresa salva o contrato e preço fixo", async () => {
  mount(<SaleFormPage />);
  await screen.findByLabelText("Cliente da venda");
  change("Cliente da venda", "company");
  await screen.findByRole("option", { name: /Contrato nº 2/ });
  change("Contrato ativo da unidade", cid(1011));
  change("Tipo do item", "service");
  await screen.findByRole("option", { name: /Taxa domiciliar/ });
  change("Vacina ou serviço", cid(500));
  change("Quantidade em doses / unidades", "3");
  await userEvent.setup().click(screen.getByRole("button", { name: "Salvar rascunho" }));
  await screen.findByText("Rascunho salvo. Confira os valores antes de confirmar a venda.");
  expect(getCommerceStore(admin()).sales.at(-1)).toMatchObject({
    customerKind: "company",
    total: "90.03",
    billing: "invoice",
  });
});
it("lançamento manual mostra centavos e cria três parcelas", async () => {
  mount(<TitlesPage direction="payable" />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Lançamento manual" }));
  await screen.findByLabelText("Descrição");
  change("Nome da contraparte", "Prestador de teste");
  change("Descrição", "Conta do teste de tela");
  change("Categoria", getCommerceStore(admin()).categories.find((c) => c.direction === "expense")!.id);
  change("Vencimento", "2027-01-31");
  change("Valor", "100,00");
  change("Parcelas (1 a 60)", "3");
  expect(screen.getByRole("table", { name: /Prévia/ })).toHaveTextContent("33,34");
  await confirmForm("Lançar títulos");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(
    getCommerceStore(admin())
      .titles.filter((t) => t.meta?.description.startsWith("Conta do teste de tela"))
      .map((t) => t.gross),
  ).toEqual(["33.34", "33.33", "33.33"]);
});
it("baixa pela tela registra lote exato e oferece extrato", async () => {
  mount(<TitleDetailPage id={cid(1043)} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Baixar título" }));
  await screen.findByLabelText("Conta da baixa");
  change("Conta da baixa", cid(200));
  change("Data da baixa", "2026-11-14");
  await confirmForm("Confirmar baixa");
  expect(await screen.findByRole("table", { name: "Linhas do lote" })).toHaveTextContent("123,45");
  expect(screen.getByRole("link", { name: "Abrir extrato da conta" })).toHaveAttribute(
    "href",
    `/financeiro/contas/${cid(200)}`,
  );
});
it("depósito pela tela envia o valor e outra pessoa confirma diferença", async () => {
  const view = mount(<TransfersPage />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Nova transferência ou depósito" }));
  await screen.findByLabelText("Tipo da movimentação");
  change("Tipo da movimentação", "deposit");
  change("Conta de origem", cid(101));
  change("Conta de destino", cid(200));
  change("Valor a transferir", "100,01");
  change("Data da movimentação", "2026-11-14");
  change("Nota", "Depósito teste de tela");
  await confirmForm("Confirmar movimentação");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  view.unmount();
  mount(<TransfersPage />, getMockSession("financeiro"));
  const row = (await screen.findByText("Depósito teste de tela")).closest("tr")!;
  await userEvent.setup().click(within(row).getByRole("button", { name: "Confirmar depósito" }));
  change("Valor recebido", "99,99");
  change("Data do crédito no banco", "2026-11-14");
  change("Nota da confirmação", "Diferença conferida");
  await confirmForm("Confirmar recebimento no banco");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(getCommerceStore(admin()).financeTransfers.at(-1)).toMatchObject({
    status: "done",
    amount: "100.01",
    receivedAmount: "99.99",
  });
});
it("extrato S11 continua disponível quando o detalhe 4a oculta banco da rede", async () => {
  mount(<StatementPage id={cid(200)} />, manager());
  await screen.findByText(/O saldo total desta conta é da rede/);
  expect(screen.getByText("Saldo atual: —")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByRole("table", { name: "Extrato financeiro" })).toHaveTextContent("30,01");
});

it("lista de vendas resolve a razão social mesmo com nome fantasia na resposta resumida", async () => {
  mount(<SalesListPage />);
  expect(await screen.findByText("Aurora Serviços Exemplo Ltda.", { selector: "p" })).toBeVisible();
});

vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
}));
