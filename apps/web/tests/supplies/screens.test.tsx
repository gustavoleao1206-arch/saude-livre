import { selectRecordAction } from "../components/record-action-test-utils";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { getSuppliesStore, resetSuppliesStore, roleIds, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { createPurchasesMock } from "@/mocks/supplies/purchases";
import { CatalogPage, ProductForm, VaccineForm } from "@/features/catalog/catalog";
import { SuppliersPage, SupplierDetailPage, SupplierForm } from "@/features/suppliers/suppliers";
import { PurchasesPage } from "@/features/purchases/list";
import { PurchaseFormPage } from "@/features/purchases/form";
import { PurchaseDetailPage } from "@/features/purchases/detail";
import { ApprovalLimitsPage } from "@/features/purchases/limits";
import { approvalMessages } from "@/features/purchases/shared";
import { installBrowserMocks } from "../browser-mocks";
const routing = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => routing }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  routing.push.mockClear();
});
function mount(node: ReactNode, profile: MockProfile | C.SessionContext = "admin") {
  return render(
    <SessionProvider session={typeof profile === "string" ? getMockSession(profile) : profile}>{node}</SessionProvider>,
  );
}
const noop = () => {};
it.each([
  ["catálogo", <CatalogPage key="CatalogPage" />],
  ["fornecedores", <SuppliersPage key="SuppliersPage" />],
  ["fornecedor", <SupplierDetailPage key="SupplierDetailPage" id={supplyId(201)} />],
  ["compras", <PurchasesPage key="PurchasesPage" />],
  ["pedido", <PurchaseDetailPage key="PurchaseDetailPage" id={supplyId(302)} />],
  ["novo", <PurchaseFormPage key="PurchaseFormPage" />],
  ["edição", <PurchaseFormPage key="PurchaseFormPage" id={supplyId(301)} />],
  ["alçadas", <ApprovalLimitsPage key="ApprovalLimitsPage" />],
])("%s não busca nem mostra ações sem permissão", async (_name, node) => {
  mount(node, "recepcao");
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
it("catálogo gerenciável exige permissão de rede, não só efetiva", async () => {
  const session = getMockSession();
  session.networkPermissions = [];
  mount(<CatalogPage />, session);
  await screen.findByText("Influenza sintética");
  expect(screen.queryByRole("button", { name: "Nova vacina" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Editar/ })).not.toBeInTheDocument();
});
it("leitores não gerem fornecedores, pedidos nem alçadas", async () => {
  let mounted = mount(<SupplierDetailPage id={supplyId(201)} />, "auditor");
  await screen.findByRole("heading", { name: "Distribuidora Sintética 1" });
  expect(screen.queryByRole("button", { name: "Editar fornecedor" })).not.toBeInTheDocument();
  mounted.unmount();
  mounted = mount(<PurchasesPage />, "auditor");
  await screen.findByRole("link", { name: "Pedido 1" });
  expect(screen.queryByRole("link", { name: "Novo pedido" })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Alçadas de aprovação" })).not.toBeInTheDocument();
  mounted.unmount();
  mount(<PurchaseDetailPage id={supplyId(302)} />, "auditor");
  await screen.findByRole("heading", { name: "Pedido 2" });
  expect(screen.queryByRole("button", { name: "Aprovar" })).not.toBeInTheDocument();
});
it("cria vacina, reporta duplicidade no campo e confirma desativação", async () => {
  mount(<CatalogPage />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Nova vacina" }));
  await user.type(screen.getByLabelText("Nome da vacina"), "Influenza sintética");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.getByLabelText("Nome da vacina")).toHaveAttribute("aria-invalid", "true"));
  await user.clear(screen.getByLabelText("Nome da vacina"));
  await user.type(screen.getByLabelText("Nome da vacina"), "Vacina criada no teste");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Vacina salva com sucesso.");
  const row = (await screen.findByText("Vacina criada no teste")).closest("li")!;
  await selectRecordAction("Excluir", row);
  expect(getSuppliesStore(getMockSession()).vaccines.find((v) => v.name === "Vacina criada no teste")?.status).toBe(
    "active",
  );
  await user.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await screen.findByText("Situação atualizada com sucesso.");
  expect(getSuppliesStore(getMockSession()).vaccines.find((v) => v.name === "Vacina criada no teste")?.status).toBe(
    "inactive",
  );
});
it("formulário de vacina valida o contrato", async () => {
  mount(<VaccineForm onSaved={noop} onReload={noop} />);
  await userEvent.setup().click(screen.getByRole("button", { name: "Salvar" }));
  expect(screen.getByLabelText("Nome da vacina")).toHaveAttribute("aria-invalid", "true");
});
it("apresentação travada mostra explicação e campos desabilitados", () => {
  const db = getSuppliesStore(getMockSession());
  mount(<ProductForm product={db.products[0]} vaccines={db.vaccines} onSaved={noop} onReload={noop} />);
  expect(screen.getByText(/Fatores e faixa travados/)).toBeVisible();
  for (const label of [
    "Doses por frasco",
    "Frascos por embalagem",
    "Validade depois de aberto (horas)",
    "Conservação mínima (°C)",
    "Conservação máxima (°C)",
  ])
    expect(screen.getByLabelText(label)).toBeDisabled();
  expect(screen.getByLabelText("Nome comercial")).toBeEnabled();
});
it("multidose, faixa e GTIN inválidos ficam nos campos", async () => {
  const db = getSuppliesStore(getMockSession());
  mount(
    <ProductForm
      product={{ ...db.products[1]!, openVialHours: null, storageMinC: 9, gtin: "12345678" }}
      vaccines={db.vaccines}
      onSaved={noop}
      onReload={noop}
    />,
  );
  await userEvent.setup().click(screen.getByRole("button", { name: "Salvar" }));
  for (const label of ["Validade depois de aberto (horas)", "Conservação máxima (°C)", "GTIN"])
    expect(screen.getByLabelText(label)).toHaveAttribute("aria-invalid", "true");
});
it("vacina inativa chega ao campo vaccineId", async () => {
  const db = getSuppliesStore(getMockSession());
  mount(<ProductForm vaccines={db.vaccines} onSaved={noop} onReload={noop} />);
  const user = userEvent.setup();
  await user.selectOptions(screen.getByLabelText("Vacina"), supplyId(4));
  await user.type(screen.getByLabelText("Fabricante"), "Laboratório Teste");
  await user.type(screen.getByLabelText("Nome comercial"), "Produto Teste");
  await user.type(screen.getByLabelText("Registro ANVISA"), "1234567890123");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.getByLabelText("Vacina")).toHaveAttribute("aria-invalid", "true"));
});
it.each(["novo", "edição"])("formulário %s não oferece os campos removidos", (mode) => {
  mount(
    <SupplierForm
      supplier={mode === "edição" ? getSuppliesStore(getMockSession()).suppliers[0] : undefined}
      onSaved={noop}
      onReload={noop}
    />,
  );
  for (const label of ["Número da AFE", "Número da licença sanitária", "Validade da licença"])
    expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  expect(screen.getByLabelText("Razão social")).toBeVisible();
  expect(screen.getByLabelText("E-mail do contato")).toBeVisible();
});
it("lista mantém busca e situação sem filtro sanitário", async () => {
  mount(<SuppliersPage />);
  await screen.findByText("Distribuidora Sintética 1");
  expect(screen.queryByLabelText("Licença sanitária")).not.toBeInTheDocument();
  expect(screen.queryByText(/licença|\bAFE\b/i)).not.toBeInTheDocument();
  expect(screen.getByLabelText("Buscar razão social, nome fantasia ou CNPJ")).toBeVisible();
  expect(screen.getByLabelText("Situação")).toBeVisible();
});
it("contato fica fora da lista, aparece formatado só no detalhe", async () => {
  const mounted = mount(<SuppliersPage />);
  await screen.findByText("Distribuidora Sintética 1");
  expect(screen.queryByText("Contato fictício")).not.toBeInTheDocument();
  expect(screen.queryByText("comercial@example.test")).not.toBeInTheDocument();
  mounted.unmount();
  mount(<SupplierDetailPage id={supplyId(202)} />);
  await screen.findByText("12.ABC.345/01DE-35");
  expect(screen.queryByText(/licença|\bAFE\b/i)).not.toBeInTheDocument();
  expect(screen.getByText("Contato fictício")).toBeVisible();
  expect(screen.getByText("(82) 99999-8888")).toBeVisible();
});
it("CNPJ minúsculo normaliza, duplicado bloqueia salvar e edição é leitura", async () => {
  const mounted = mount(<SupplierForm onSaved={noop} onReload={noop} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("CNPJ"), "12abc34501de35");
  expect(screen.getByLabelText("CNPJ")).toHaveValue("12.ABC.345/01DE-35");
  await user.type(screen.getByLabelText("Razão social"), "Fornecedor teste");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText(/Este fornecedor já está cadastrado:/)).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Salvar" })).toBeDisabled());
  mounted.unmount();
  mount(<SupplierForm supplier={getSuppliesStore(getMockSession()).suppliers[0]} onSaved={noop} onReload={noop} />);
  expect(screen.getByLabelText("CNPJ")).toHaveAttribute("readonly");
});
it("fila usa awaitingMyApproval e contador", async () => {
  mount(<PurchasesPage />);
  const user = userEvent.setup();
  await screen.findByRole("link", { name: "Pedido 1" });
  await user.click(screen.getByRole("button", { name: "Aguardando minha aprovação" }));
  await screen.findByRole("button", { name: "Aguardando minha aprovação (1 nesta página)" });
  expect(screen.getByRole("link", { name: "Pedido 2" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Pedido 1" })).not.toBeInTheDocument();
});
it.each(["author", "over_limit", "no_limit_configured", "no_permission"] as const)(
  "aprovação bloqueada por %s",
  async (blocked) => {
    const session = getMockSession("gerente");
    const db = getSuppliesStore(session);
    if (blocked !== "author") {
      session.user.id = supplyId(880);
      suppliesMockControls.memberships[session.user.id] =
        blocked === "no_limit_configured" ? [] : [{ roleId: roleIds.unit_manager, unitId: session.activeUnitId }];
    }
    if (blocked === "over_limit") db.orders[1]!.total = "25000.00";
    if (blocked === "no_permission") session.permissions = session.permissions.filter((p) => p !== "purchases.approve");
    mount(<PurchaseDetailPage id={supplyId(302)} />, session);
    await screen.findByRole("heading", { name: "Pedido 2" });
    if (blocked === "no_permission") expect(screen.queryByRole("button", { name: "Aprovar" })).not.toBeInTheDocument();
    else {
      expect(screen.getByRole("button", { name: "Aprovar" })).toBeDisabled();
      expect(screen.getByText(approvalMessages[blocked])).toBeVisible();
    }
  },
);
it.each([
  ["submit", 301, "Submeter para aprovação", false],
  ["approve", 302, "Aprovar", false],
  ["reject", 302, "Rejeitar", true],
  ["send", 303, "Marcar como enviado", false],
  ["cancel", 301, "Excluir", true],
  ["close", 305, "Encerrar saldo pendente", true],
] as const)("%s exige confirmação e motivo quando aplicável", async (action, id, label, reason) => {
  mount(<PurchaseDetailPage id={supplyId(id)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: label }));
  const order = getSuppliesStore(getMockSession()).orders.find((o) => o.id === supplyId(id))!;
  expect(order.version).toBe(1);
  if (reason) {
    if (action === "cancel") expect(screen.getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
    else {
      await user.click(screen.getByRole("button", { name: "Confirmar" }));
      expect(screen.getByLabelText("Motivo")).toHaveAttribute("aria-invalid", "true");
    }
    await user.type(screen.getByLabelText("Motivo"), "Motivo sintético confirmado");
  }
  await user.click(screen.getByRole("button", { name: action === "cancel" ? "Confirmar exclusão" : "Confirmar" }));
  await screen.findByText("Ação realizada com sucesso.");
  expect(order.status).toBe(C.PURCHASE_ORDER_TRANSITIONS[action].to);
});
it("conflito de versão exige recarregar e refazer", async () => {
  mount(<PurchaseDetailPage id={supplyId(301)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Submeter para aprovação" }));
  await createPurchasesMock(getMockSession()).update(supplyId(301), { version: 1, notes: "Alteração concorrente" });
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  expect(await screen.findByText(/Este cadastro foi alterado por outra pessoa/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Recarregar" }));
  await screen.findByText("Alteração concorrente");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
it("novo pedido valida itens, calcula total e permite fornecedor ativo", async () => {
  mount(<PurchaseFormPage />);
  const user = userEvent.setup();
  await screen.findByLabelText("Fornecedor");
  await screen.findByRole("option", { name: "Fornecedor Exemplo 3" });
  await user.selectOptions(screen.getByLabelText("Fornecedor"), supplyId(203));
  await waitFor(() => expect(screen.getByRole("button", { name: "Criar pedido" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Criar pedido" }));
  expect(screen.getByLabelText("Apresentação do item 1")).toHaveAttribute("aria-invalid", "true");
  await screen.findByRole("option", { name: /Apresentação sintética 1/ });
  await user.selectOptions(screen.getByLabelText("Apresentação do item 1"), supplyId(101));
  await user.type(screen.getByLabelText("Preço por embalagem do item 1"), "0,10");
  await user.click(screen.getByRole("button", { name: "Adicionar item" }));
  await user.selectOptions(screen.getByLabelText("Apresentação do item 2"), supplyId(102));
  await user.type(screen.getByLabelText("Preço por embalagem do item 2"), "0,20");
  expect(screen.getByText("Total do pedido: R$ 0,30")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Criar pedido" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalled());
});
it("editar rascunho e impedir edição após submissão", async () => {
  const mounted = mount(<PurchaseFormPage id={supplyId(301)} />);
  expect(await screen.findByLabelText("Unidade")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Salvar rascunho" })).toBeVisible();
  mounted.unmount();
  mount(<PurchaseFormPage id={supplyId(302)} />);
  await screen.findByText(/Somente rascunhos/);
  expect(screen.queryByRole("button", { name: "Salvar rascunho" })).not.toBeInTheDocument();
});
it("alçadas mostram três estados e salvam tabela inteira", async () => {
  mount(<ApprovalLimitsPage />);
  const user = userEvent.setup();
  await screen.findByLabelText("Alçada de Gerente");
  expect(screen.getByLabelText("Valor máximo de Gerente")).toHaveValue("20000,00");
  expect(screen.getByLabelText("Alçada de Financeiro")).toHaveValue("unlimited");
  await user.selectOptions(screen.getByLabelText("Alçada de Gerente"), "none");
  await user.selectOptions(screen.getByLabelText("Alçada de Financeiro"), "limited");
  await user.type(screen.getByLabelText("Valor máximo de Financeiro"), "1.234,50");
  await user.click(screen.getByRole("button", { name: "Salvar alçadas" }));
  await screen.findByText("Alterações salvas com sucesso.");
  const limits = getSuppliesStore(getMockSession()).limits;
  expect(limits.find((l) => l.roleId === roleIds.unit_manager)?.configured).toBe(false);
  expect(limits.find((l) => l.roleId === roleIds.finance)?.maxTotal).toBe("1234.50");
});
it("filtros de período sinalizam intervalo inválido", async () => {
  mount(<PurchasesPage />);
  fireEvent.change(screen.getByLabelText("Criados de"), { target: { value: "2026-12-31" } });
  fireEvent.change(screen.getByLabelText("Criados até"), { target: { value: "2026-01-01" } });
  expect(screen.getByText("A data final deve ser igual ou posterior à inicial")).toBeVisible();
});

it("salva nome de apresentação travada preservando fatores desabilitados", async () => {
  const db = getSuppliesStore(getMockSession());
  const saved = vi.fn();
  mount(<ProductForm product={db.products[0]} vaccines={db.vaccines} onSaved={saved} onReload={noop} />);
  const user = userEvent.setup();
  await user.clear(screen.getByLabelText("Nome comercial"));
  await user.type(screen.getByLabelText("Nome comercial"), "Nome atualizado");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(db.products[0]!.tradeName).toBe("Nome atualizado");
  expect(db.products[0]!.dosesPerVial).toBe(1);
});
it("fornecedor desativado após a carga responde no campo supplierId", async () => {
  mount(<PurchaseFormPage />);
  const user = userEvent.setup();
  await screen.findByRole("option", { name: "Fornecedor Exemplo 1" });
  await user.selectOptions(screen.getByLabelText("Fornecedor"), supplyId(201));
  await screen.findByRole("option", { name: /Apresentação sintética 1/ });
  await user.selectOptions(screen.getByLabelText("Apresentação do item 1"), supplyId(101));
  await user.type(screen.getByLabelText("Preço por embalagem do item 1"), "10,00");
  getSuppliesStore(getMockSession()).suppliers[0]!.status = "inactive";
  await user.click(screen.getByRole("button", { name: "Criar pedido" }));
  await waitFor(() => expect(screen.getByLabelText("Fornecedor")).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getByLabelText("Fornecedor")).toHaveAccessibleDescription(
    C.problemCodeInfo("supplier.inactive").message,
  );
  expect(routing.push).not.toHaveBeenCalled();
});
it("apresentação desativada após a carga responde no item correto", async () => {
  mount(<PurchaseFormPage />);
  const user = userEvent.setup();
  await screen.findByRole("option", { name: "Fornecedor Exemplo 1" });
  await user.selectOptions(screen.getByLabelText("Fornecedor"), supplyId(201));
  await screen.findByRole("option", { name: /Apresentação sintética 1/ });
  await user.selectOptions(screen.getByLabelText("Apresentação do item 1"), supplyId(101));
  await user.type(screen.getByLabelText("Preço por embalagem do item 1"), "10,00");
  getSuppliesStore(getMockSession()).products[0]!.status = "inactive";
  await user.click(screen.getByRole("button", { name: "Criar pedido" }));
  await waitFor(() => expect(screen.getByLabelText("Apresentação do item 1")).toHaveAttribute("aria-invalid", "true"));
  expect(routing.push).not.toHaveBeenCalled();
});
it("fornecedor exige confirmação para desativar e reativar", async () => {
  mount(<SupplierDetailPage id={supplyId(201)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Excluir" }));
  const db = getSuppliesStore(getMockSession());
  expect(db.suppliers[0]!.status).toBe("active");
  await user.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await user.click(await screen.findByRole("button", { name: /Reativar/ }));
  expect(db.suppliers[0]!.status).toBe("inactive");
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  await screen.findByRole("button", { name: "Excluir" });
  expect(db.suppliers[0]!.status).toBe("active");
});
it("Financeiro gerencia fornecedor e aprova sem criar pedidos nem gerenciar catálogo", async () => {
  let mounted = mount(<SuppliersPage />, "financeiro");
  expect(screen.getByRole("button", { name: "Novo fornecedor" })).toBeVisible();
  mounted.unmount();
  mounted = mount(<CatalogPage />, "financeiro");
  await screen.findByText("Influenza sintética");
  expect(screen.queryByRole("button", { name: "Nova vacina" })).not.toBeInTheDocument();
  mounted.unmount();
  mounted = mount(<PurchaseDetailPage id={supplyId(302)} />, "financeiro");
  expect(await screen.findByRole("button", { name: "Aprovar" })).toBeEnabled();
  mounted.unmount();
  mount(<PurchasesPage />, "financeiro");
  await screen.findByRole("link", { name: "Pedido 2" });
  expect(screen.queryByRole("link", { name: "Novo pedido" })).not.toBeInTheDocument();
});
