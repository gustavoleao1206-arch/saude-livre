import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore, resetSuppliesStore, roleIds, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { createPurchasesMock } from "@/mocks/supplies/purchases";
import { createCatalogMock } from "@/mocks/supplies/catalog";
import { createSuppliersMock } from "@/mocks/supplies/suppliers";
import * as purchasesData from "@/features/purchases/data";
import * as catalogData from "@/features/catalog/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { CatalogPage, ProductForm, VaccineForm } from "@/features/catalog/catalog";
import { SupplierDetailPage, SupplierForm } from "@/features/suppliers/suppliers";
import { PurchasesPage } from "@/features/purchases/list";
import { PurchaseFormPage } from "@/features/purchases/form";
import { PurchaseDetailPage } from "@/features/purchases/detail";
import { ApprovalLimitsPage } from "@/features/purchases/limits";
import { splitMessage } from "@/features/purchases/shared";
import { installBrowserMocks } from "../browser-mocks";
const routing = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => routing }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T01:30:00Z";
  routing.push.mockClear();
});
const noop = () => {};
function mount(node: ReactNode, session = getMockSession()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
function reviewer() {
  const session = getMockSession("gerente");
  session.user.id = supplyId(888);
  suppliesMockControls.memberships[session.user.id] = [{ roleId: roleIds.unit_manager, unitId: session.activeUnitId }];
  return session;
}
it("aviso vem do detalhe e se repete na confirmação de aprovar", async () => {
  const s = reviewer();
  getSuppliesStore(s).orders[2]!.total = "19000.00";
  mount(<PurchaseDetailPage id={supplyId(302)} />, s);
  await screen.findByText(splitMessage);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Aprovar" }));
  expect(within(screen.getByRole("dialog")).getByText(splitMessage)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  await waitFor(() => expect(screen.queryByText(splitMessage)).not.toBeInTheDocument());
});
it.each([301, 303, 304, 305, 306, 307, 308])("não mostra aviso fora do submetido (%s)", async (id) => {
  const s = reviewer();
  getSuppliesStore(s).orders[2]!.total = "19000.00";
  mount(<PurchaseDetailPage id={supplyId(id)} />, s);
  await screen.findByRole("heading", { name: `Pedido ${id - 300}` });
  expect(screen.queryByText(splitMessage)).not.toBeInTheDocument();
});
it("Gerente rejeita R$ 25 mil mesmo com aprovação bloqueada pela alçada", async () => {
  const s = reviewer();
  getSuppliesStore(s).orders[1]!.total = "25000.00";
  mount(<PurchaseDetailPage id={supplyId(302)} />, s);
  expect(await screen.findByRole("button", { name: "Aprovar" })).toBeDisabled();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Rejeitar" }));
  await user.type(screen.getByLabelText("Motivo"), "Rever orçamento");
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  await screen.findByText("Rascunho");
  expect(getSuppliesStore(s).orders[1]!.lastRejection?.reason).toBe("Rever orçamento");
});
it.each(["inactive", "expired", "missing"] as const)(
  "aprovação mostra licença e recusa fornecedor %s",
  async (kind) => {
    const db = getSuppliesStore(getMockSession());
    if (kind === "inactive") db.suppliers[0]!.status = "inactive";
    else db.suppliers[0]!.licenseValidUntil = kind === "missing" ? null : "2020-01-01";
    mount(<PurchaseDetailPage id={supplyId(302)} />);
    await screen.findByText(C.SUPPLIER_LICENSE_STATUS_LABELS[kind === "inactive" ? "valid" : kind]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Aprovar" }));
    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    expect(
      await screen.findByText(
        C.problemCodeInfo(kind === "inactive" ? "supplier.inactive" : "supplier.license_expired").message,
      ),
    ).toBeVisible();
    expect(db.orders[1]!.status).toBe("submitted");
  },
);
it.each(["inactive", "expired", "missing"] as const)(
  "preserva fornecedor atual %s e permite mudar só observações",
  async (kind) => {
    const db = getSuppliesStore(getMockSession());
    if (kind === "inactive") db.suppliers[0]!.status = "inactive";
    else db.suppliers[0]!.licenseValidUntil = kind === "missing" ? null : "2020-01-01";
    // Uma edição de observações também não deve reenviar/revalidar os itens atuais.
    db.products[0]!.status = "inactive";
    mount(<PurchaseFormPage id={supplyId(301)} />);
    await screen.findByRole("option", {
      name: kind === "inactive" ? "Distribuidora Sintética 1 (desativado)" : "Distribuidora Sintética 1",
    });
    expect(screen.getByLabelText("Fornecedor")).toHaveValue(supplyId(201));
    if (kind !== "inactive") expect(screen.getByText(C.SUPPLIER_LICENSE_STATUS_LABELS[kind])).toBeVisible();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Observações"), " alterado");
    await waitFor(() => expect(screen.getByRole("button", { name: "Salvar rascunho" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    await waitFor(() => expect(routing.push).toHaveBeenCalled());
    expect(db.orders[0]!.version).toBe(2);
    expect(db.orders[0]!.items[0]!.id).toBe(supplyId(401));
  },
);
it("não envia PATCH de pedido sem alteração", async () => {
  const api = createPurchasesMock(getMockSession());
  const update = vi.spyOn(api, "update");
  vi.spyOn(purchasesData, "createPurchasesData").mockReturnValue(api);
  mount(<PurchaseFormPage id={supplyId(301)} />);
  const button = await screen.findByRole("button", { name: "Salvar rascunho" });
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.setup().click(button);
  expect(await screen.findByText("Nenhuma alteração para salvar")).toBeVisible();
  expect(update).not.toHaveBeenCalled();
});
it("um catálogo paginado por formulário, filtro com debounce e reaproveitamento entre itens", async () => {
  const api = createCatalogMock(getMockSession());
  const original = api.listProducts;
  const list = vi.spyOn(api, "listProducts").mockImplementation((q) => original({ ...q, limit: 2 }));
  vi.spyOn(catalogData, "createCatalogData").mockReturnValue(api);
  mount(<PurchaseFormPage />);
  await screen.findByRole("option", { name: /Apresentação sintética 5/ });
  expect(list).toHaveBeenCalledTimes(3);
  const user = userEvent.setup();
  fireEvent.change(screen.getByLabelText("Buscar apresentação do item 1"), { target: { value: "sintética 2" } });
  expect(within(screen.getByLabelText("Apresentação do item 1")).getAllByRole("option")).toHaveLength(6);
  await waitFor(() =>
    expect(within(screen.getByLabelText("Apresentação do item 1")).getAllByRole("option")).toHaveLength(2),
  );
  await user.click(screen.getByRole("button", { name: "Adicionar item" }));
  expect(within(screen.getByLabelText("Apresentação do item 2")).getAllByRole("option")).toHaveLength(6);
  expect(list).toHaveBeenCalledTimes(3);
});
it("período inválido mostra erro sem consultar a API", async () => {
  const api = createPurchasesMock(getMockSession());
  const list = vi.spyOn(api, "list");
  vi.spyOn(purchasesData, "createPurchasesData").mockReturnValue(api);
  mount(<PurchasesPage />);
  await screen.findByRole("link", { name: "Pedido 1" });
  fireEvent.change(screen.getByLabelText("Criados de"), { target: { value: "2026-12-31" } });
  await waitFor(() => expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ from: "2026-12-31" })));
  list.mockClear();
  fireEvent.change(screen.getByLabelText("Criados até"), { target: { value: "2026-01-01" } });
  expect(screen.getByText("A data final deve ser igual ou posterior à inicial")).toBeVisible();
  await waitFor(() => expect(screen.queryByText("Carregando registros…")).not.toBeInTheDocument());
  expect(list).not.toHaveBeenCalled();
});
it("datas da lista e linha do tempo respeitam o fuso ativo atravessando meia-noite", async () => {
  const s = getMockSession();
  s.units.find((u) => u.id === s.activeUnitId)!.timezone = "America/Manaus";
  const list = mount(<PurchasesPage />, s);
  await screen.findByRole("link", { name: "Pedido 1" });
  expect(screen.getAllByText("12/11/2026, 21:30")).toHaveLength(8);
  list.unmount();
  mount(<PurchaseDetailPage id={supplyId(301)} />, s);
  expect(await screen.findByText(/Bruno Modelo · 12\/11\/2026, 21:30/)).toBeVisible();
});
it("edição apresenta CNPJ e telefone mascarados", () => {
  mount(<SupplierForm supplier={getSuppliesStore(getMockSession()).suppliers[0]} onSaved={noop} onReload={noop} />);
  expect(screen.getByLabelText("CNPJ")).toHaveValue("11.222.333/0001-81");
  expect(screen.getByLabelText("Telefone do contato")).toHaveValue("(82) 99999-8888");
});
it("fila só aparece para quem aprova", async () => {
  mount(<PurchasesPage />, getMockSession("auditor"));
  await screen.findByRole("link", { name: "Pedido 1" });
  expect(screen.queryByRole("button", { name: "Aguardando minha aprovação" })).not.toBeInTheDocument();
});
it("alçadas remapeiam limits.N.roleId depois de omitir linhas sem alçada", async () => {
  const api = createPurchasesMock(getMockSession());
  const update = vi.spyOn(api, "updateApprovalLimits").mockRejectedValue(
    new ProblemError(
      problemFromCode("validation_failed", {
        errors: [{ path: "limits.1.roleId", message: "Este papel não aprova pedidos de compra" }],
      }),
    ),
  );
  vi.spyOn(purchasesData, "createPurchasesData").mockReturnValue(api);
  mount(<ApprovalLimitsPage />);
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText("Alçada de Administrador"), "none");
  await user.click(screen.getByRole("button", { name: "Salvar alçadas" }));
  await waitFor(() => expect(screen.getByLabelText("Alçada de Gerente")).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getByLabelText("Alçada de Gerente")).toHaveAccessibleDescription(
    "Este papel não aprova pedidos de compra",
  );
  expect(screen.getByLabelText("Alçada de Financeiro")).not.toHaveAttribute("aria-invalid", "true");
  expect(update).toHaveBeenCalledWith({
    limits: [
      { roleId: roleIds.finance, maxTotal: null },
      { roleId: roleIds.unit_manager, maxTotal: "20000.00" },
    ],
  });
});
it.each(["vaccine", "product", "supplier"] as const)(
  "conflito de versão no formulário %s oferece recarga sem sobrescrever",
  async (kind) => {
    const s = getMockSession();
    const db = getSuppliesStore(s);
    const reload = vi.fn();
    const saved = vi.fn();
    if (kind === "vaccine") {
      mount(<VaccineForm vaccine={structuredClone(db.vaccines[0]!)} onSaved={saved} onReload={reload} />);
      await createCatalogMock(s).updateVaccine(supplyId(1), { version: 1, name: "Nome concorrente" });
    } else if (kind === "product") {
      mount(
        <ProductForm
          product={structuredClone(db.products[0]!)}
          vaccines={db.vaccines}
          onSaved={saved}
          onReload={reload}
        />,
      );
      await createCatalogMock(s).updateProduct(supplyId(101), { version: 1, tradeName: "Nome concorrente" });
    } else {
      mount(<SupplierForm supplier={structuredClone(db.suppliers[0]!)} onSaved={saved} onReload={reload} />);
      await createSuppliersMock(s).update(supplyId(201), { version: 1, corporateName: "Nome concorrente" });
    }
    const user = userEvent.setup();
    await user.type(
      screen.getByLabelText(
        kind === "vaccine" ? "Nome da vacina" : kind === "product" ? "Nome comercial" : "Razão social",
      ),
      " alterado",
    );
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText(C.problemCodeInfo("resource.version_conflict").message)).toBeVisible();
    expect(saved).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Recarregar" }));
    expect(reload).toHaveBeenCalledOnce();
  },
);
it("transição inválida exibe erro e permite recarregar estado atual", async () => {
  const api = createPurchasesMock(getMockSession());
  vi.spyOn(api, "submit").mockRejectedValue(new ProblemError(problemFromCode("purchase.invalid_transition")));
  vi.spyOn(purchasesData, "createPurchasesData").mockReturnValue(api);
  mount(<PurchaseDetailPage id={supplyId(301)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Submeter para aprovação" }));
  getSuppliesStore(getMockSession()).orders[0]!.status = "cancelled";
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  expect(await screen.findByText(C.problemCodeInfo("purchase.invalid_transition").message)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Recarregar" }));
  await screen.findByText("Cancelado");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
it("mantém dados durante recarga e devolve foco ao botão de editar fornecedor", async () => {
  mount(<SupplierDetailPage id={supplyId(201)} />);
  const user = userEvent.setup();
  const origin = await screen.findByRole("button", { name: "Editar fornecedor" });
  await user.click(origin);
  await user.type(screen.getByLabelText("Razão social"), " atualizado");
  suppliesMockControls.latencyMs = 30;
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText("Fornecedor atualizado com sucesso.");
  expect(screen.getByRole("heading", { name: "Distribuidora Sintética 1" })).toBeVisible();
  expect(screen.getByText("Atualizando fornecedor…")).toBeVisible();
  await screen.findByRole("heading", { name: "Distribuidora Sintética 1 atualizado" });
  await waitFor(() => expect(origin).toHaveFocus());
});
it("foco vai ao resultado anunciado quando ação deixa de existir", async () => {
  mount(<PurchaseDetailPage id={supplyId(302)} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Aprovar" }));
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  const result = await screen.findByText("Ação realizada com sucesso.");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Aprovar" })).not.toBeInTheDocument());
  expect(result).toHaveAttribute("role", "status");
  await waitFor(() => expect(result).toHaveFocus());
});
it("ação de catálogo tem nome do registro e foco segue para resultado quando linha some", async () => {
  mount(<CatalogPage />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Desativar Influenza sintética" }));
  await user.click(screen.getByRole("button", { name: "Confirmar" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Influenza sintética" })).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByText("Situação atualizada com sucesso.")).toHaveFocus());
});

it.each(["vaccine", "product", "supplier"] as const)("não envia edição sem mudanças de %s", async (kind) => {
  const db = getSuppliesStore(getMockSession());
  const saved = vi.fn();
  if (kind === "vaccine") mount(<VaccineForm vaccine={db.vaccines[0]} onSaved={saved} onReload={noop} />);
  else if (kind === "product")
    mount(<ProductForm product={db.products[0]} vaccines={db.vaccines} onSaved={saved} onReload={noop} />);
  else mount(<SupplierForm supplier={db.suppliers[0]} onSaved={saved} onReload={noop} />);
  await userEvent.setup().click(screen.getByRole("button", { name: "Salvar" }));
  expect(await screen.findByText("Nenhuma alteração para salvar")).toBeVisible();
  expect(saved).not.toHaveBeenCalled();
  for (const row of [db.vaccines[0], db.products[0], db.suppliers[0]]) expect(row?.version).toBe(1);
});
it("busca de vacina na tela distingue HPV4 de HPV9", async () => {
  const api = createCatalogMock(getMockSession());
  await api.createVaccine({ name: "HPV4", route: "oral" });
  await api.createVaccine({ name: "HPV9", route: "oral" });
  mount(<CatalogPage />);
  await screen.findByRole("heading", { name: "HPV9" });
  fireEvent.change(screen.getByLabelText("Buscar por nome ou sigla"), { target: { value: "hpv4" } });
  await waitFor(() => expect(screen.queryByRole("heading", { name: "HPV9" })).not.toBeInTheDocument());
  expect(screen.getByRole("heading", { name: "HPV4" })).toBeVisible();
});
