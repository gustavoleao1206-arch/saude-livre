import { beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getStockState } from "@/mocks/supplies/stock-state";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, supplyId, suppliesMockControls } from "@/mocks/supplies/store";
import * as facade from "@/features/stock/data";
import * as catalogFacade from "@/features/catalog/data";
import { OpeningPage, ApprovalsPage } from "@/features/stock/operations";
import { PendingItemsPage } from "@/features/stock/pending/list";
import { PendingItemPage } from "@/features/stock/pending/detail";
import { InventoryPage } from "@/features/stock/inventories";
import { CurrentStockPage } from "@/features/stock/center/current";
import { OverviewPage } from "@/features/stock/overview";
import { installBrowserMocks } from "../browser-mocks";
import { admin } from "./fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("recharts", async (original) => {
  const actual = await original<typeof import("recharts")>();
  const { cloneElement } = await import("react");
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      cloneElement(children, { width: 640, height: 280 } as object),
  };
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(suppliesMockControls.now));
  getStockState(admin());
  window.history.replaceState(null, "", "/estoque/cadastro-pendente");
});
afterEach(() => vi.useRealTimers());
function session() {
  const s = admin();
  return { ...s, activeUnitId: s.units.find((u) => u.id !== s.activeUnitId)!.id };
}
function approver() {
  const s = session();
  return { ...s, user: { ...s.user, id: supplyId(998), name: "Segunda pessoa sintética" } };
}
function mount(node: ReactNode, s = session(), api = createStockMock(s)) {
  vi.spyOn(facade, "createStockData").mockReturnValue(api);
  return render(<SessionProvider session={s}>{node}</SessionProvider>);
}
const change = (label: string, value: string, scope: Pick<typeof screen, "getByLabelText"> = screen) =>
  fireEvent.change(scope.getByLabelText(label, { exact: true }), { target: { value } });
async function confirm(label = "Confirmar") {
  const checkbox = screen.getByLabelText("Conferi os dados e confirmo esta operação");
  if (!(checkbox as HTMLInputElement).checked) await userEvent.click(checkbox);
  await userEvent.click(screen.getByRole("button", { name: label }));
}
async function seed(
  lines: C.StockOpeningRequest["pendingLines"] = [
    { vaccineId: supplyId(1), sourceDescription: "Influenza adulto", doses: 3, unitCostPerDose: "169.1234" },
  ],
) {
  const api = createStockMock(session());
  const request = await api.requestOpening({
    unitId: session().activeUnitId!,
    reason: "Implantação sintética",
    pendingLines: lines,
  });
  const approved = await createStockMock(approver()).approveRequest(request.id, {});
  const items = (await api.pendingItems({ unitId: session().activeUnitId! })).items;
  return { api, request, approved, items, item: items[0]! };
}
async function addPending(description = "Influenza adulto") {
  await userEvent.click(screen.getByRole("button", { name: "Adicionar linha pendente" }));
  const groups = screen.getAllByRole("group", { name: /Linha pendente/ });
  const scope = within(groups.at(-1)!);
  change("Vacina", supplyId(1), scope);
  change("Descrição na planilha", description, scope);
  change("Quantidade de doses", "3", scope);
  change("Custo por dose (opcional)", "169,1234", scope);
}
it.each([false, true])(
  "saldo inicial envia linha pendente sem inventar lote/validade, completa=%s",
  async (complete) => {
    const api = createStockMock(session());
    const save = vi.spyOn(api, "requestOpening");
    mount(<OpeningPage />, session(), api);
    await waitFor(() => expect(screen.getByRole("button", { name: "Adicionar linha pendente" })).toBeEnabled());
    if (complete) {
      const line = within(screen.getByRole("group", { name: "Linha 1" }));
      change("Apresentação", supplyId(101), line);
      change("Lote", "INICIAL-1", line);
      change("Validade (aaaa-mm-dd ou mês/ano)", "09/2027", line);
    } else await userEvent.click(screen.getByRole("button", { name: "Remover linha 1" }));
    await addPending();
    change("Motivo", "Implantação sintética");
    await confirm();
    expect(await screen.findByText(/Saldo inicial enviado para aprovação/)).toBeVisible();
    expect(save).toHaveBeenCalledOnce();
    const payload = save.mock.calls[0]![0];
    expect(payload.lines).toHaveLength(complete ? 1 : 0);
    expect(payload.pendingLines).toEqual([
      expect.objectContaining({
        vaccineId: supplyId(1),
        lotNumber: null,
        expiresOn: null,
        doses: 3,
        unitCostPerDose: "169.1234",
      }),
    ]);
    if (complete) expect(payload.lines![0]!.expiresOn).toBe("2027-09-30");
  },
);
it("saldo inicial exige uma linha e associa duplicação à descrição da segunda pendente", async () => {
  const api = createStockMock(session());
  const save = vi.spyOn(api, "requestOpening");
  mount(<OpeningPage />, session(), api);
  await waitFor(() => expect(screen.getByRole("button", { name: "Adicionar linha pendente" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "Remover linha 1" }));
  change("Motivo", "Implantação sintética");
  await confirm();
  expect(await screen.findByText("Informe ao menos uma linha")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await addPending();
  await addPending();
  await confirm();
  const second = within(screen.getByRole("group", { name: "Linha pendente 2" })).getByLabelText(
    "Descrição na planilha",
  );
  await waitFor(() => expect(second).toHaveAttribute("aria-invalid", "true"));
  expect(document.getElementById(second.getAttribute("aria-describedby")!.split(" ").at(-1)!)).toHaveTextContent(/.+/);
  expect(
    within(screen.getByRole("group", { name: "Linha pendente 1" })).getByLabelText("Descrição na planilha"),
  ).toHaveAttribute("aria-invalid", "false");
});
it("saldo inicial avisa total pendente da unidade e mantém link", async () => {
  const { api } = await seed();
  mount(<OpeningPage />, session(), api);
  expect(await screen.findByText(/Esta unidade tem 3 doses com cadastro pendente/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver cadastros pendentes" })).toHaveAttribute(
    "href",
    "/estoque/cadastro-pendente",
  );
});
it("lista usa vacina da URL e dados ausentes, custo de quatro casas e paginação", async () => {
  const { api, item } = await seed();
  const other = { ...item, id: supplyId(991), sourceDescription: "Influenza infantil" };
  const query = vi
    .spyOn(api, "pendingItems")
    .mockResolvedValueOnce({ items: [item], nextCursor: "pagina2", totalDosesRemaining: 6 })
    .mockResolvedValueOnce({ items: [other], nextCursor: null, totalDosesRemaining: 6 });
  window.history.replaceState(null, "", `/estoque/cadastro-pendente?vacina=${supplyId(1)}`);
  const view = mount(<PendingItemsPage />, session(), api);
  expect(await screen.findByText("6 doses pendentes")).toBeVisible();
  expect(query).toHaveBeenCalledWith(expect.objectContaining({ vaccineId: supplyId(1), status: "open" }));
  // As vacinas do filtro carregam à parte da lista.
  await waitFor(() => expect(screen.getByLabelText("Vacina")).toHaveValue(supplyId(1)));
  expect(screen.getAllByText("Lote não informado").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Validade não informada").length).toBeGreaterThan(0);
  expect(view.container.textContent).toContain("R$ 169,1234");
  await userEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument());
  expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "pagina2" }));
  expect(screen.getAllByRole("link", { name: /Influenza infantil/ }).length).toBeGreaterThan(0);
});
it("lista mostra validade vencida e pedido aguardando; custo oculto não vaza", async () => {
  const { api, item } = await seed([
    {
      vaccineId: supplyId(1),
      sourceDescription: "Influenza antiga",
      unitCostPerDose: "169.1234",
      expiresOn: "2026-10-31",
      doses: 3,
    },
  ]);
  const req = await api.requestPendingCompletion(item.id, {
    reason: "Conferência sintética",
    lines: [{ productId: supplyId(101), lotNumber: "ANTIGO", expiresOn: "2026-10-31", doses: 3 }],
  });
  const noCost = session();
  noCost.permissions = noCost.permissions.filter((p) => p !== "stock.costs.read");
  noCost.networkPermissions = noCost.networkPermissions.filter((p) => p !== "stock.costs.read");
  noCost.units = noCost.units.map((u) => ({
    ...u,
    permissions: u.permissions?.filter((p) => p !== "stock.costs.read"),
  }));
  const view = mount(<PendingItemsPage />, noCost);
  await screen.findByText("3 doses pendentes");
  expect(screen.getAllByText("Validade vencida").length).toBeGreaterThan(0);
  expect(screen.getAllByRole("link", { name: "Aguardando aprovação" })[0]).toHaveAttribute(
    "href",
    `/estoque/aprovacoes#${req.id}`,
  );
  expect(screen.getAllByText(/Custo oculto/).length).toBeGreaterThan(0);
  expect(view.container.textContent).not.toContain("R$");
});
it("filtros de unidade e situação ficam na URL e voltar restaura a consulta", async () => {
  const api = createStockMock(session());
  const query = vi.spyOn(api, "pendingItems");
  mount(<PendingItemsPage />, session(), api);
  await screen.findByText("Nenhum cadastro pendente.");
  await userEvent.selectOptions(screen.getByLabelText("Unidade"), "0");
  await userEvent.selectOptions(screen.getByLabelText("Situação"), "completed");
  await waitFor(() =>
    expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ unitId: undefined, status: "completed" })),
  );
  expect(window.location.search).toContain("unidade=0");
  expect(window.location.search).toContain("situacao=completed");
  act(() => {
    window.history.replaceState(null, "", "/estoque/cadastro-pendente");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await waitFor(() =>
    expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ unitId: session().activeUnitId, status: "open" })),
  );
});
it("detalhe mostra razão ordenado, mesma vacina, saldo restante e conclusão por outra pessoa", async () => {
  const { api, item } = await seed([
    {
      vaccineId: supplyId(1),
      sourceDescription: "Influenza adulto",
      lotNumber: "CONFIRMADO",
      expiresOn: "2027-09-30",
      doses: 3,
    },
  ]);
  const save = vi.spyOn(api, "requestPendingCompletion");
  mount(<PendingItemPage id={item.id} />, session(), api);
  await screen.findByLabelText("Apresentação");
  const select = screen.getByLabelText("Apresentação") as HTMLSelectElement;
  expect([...select.options].map((o) => o.value)).toEqual(["", supplyId(101), supplyId(104)]);
  expect(screen.getByLabelText("Lote", { exact: true })).toHaveValue("CONFIRMADO");
  expect(screen.getByLabelText("Validade (aaaa-mm-dd ou mês/ano)")).toHaveValue("2027-09-30");
  const ledger = screen.getByRole("table", { name: /Movimentos do cadastro pendente/ });
  expect(within(ledger).getByText("Saldo inicial com cadastro pendente")).toBeVisible();
  expect(within(ledger).getByText("+3")).toBeVisible();
  change("Apresentação", supplyId(101));
  change("Doses", "2");
  change("Motivo", "Conferência sintética");
  expect(screen.getByText("Continuará pendente 1 dose.")).toBeVisible();
  await confirm("Completar o cadastro");
  expect(await screen.findByText(/Pedido enviado para aprovação de outra pessoa/)).toBeVisible();
  await screen.findByText(/Já há um pedido aguardando aprovação/);
  expect(save).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Completar o cadastro" })).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /reservar|aplicar|transferir|ajustar|descartar/i }),
  ).not.toBeInTheDocument();
  expect((await api.pendingItem(item.id)).dosesRemaining).toBe(3);
});
it("detalhe recusa soma excedente e avisa validade vencida antes do envio", async () => {
  const { api, item } = await seed();
  const save = vi.spyOn(api, "requestPendingCompletion");
  mount(<PendingItemPage id={item.id} />, session(), api);
  await screen.findByLabelText("Apresentação");
  change("Apresentação", supplyId(101));
  change("Lote", "ANTIGO");
  change("Validade (aaaa-mm-dd ou mês/ano)", "10/2026");
  change("Doses", "4");
  change("Motivo", "Conferência sintética");
  expect(
    screen.getByText("Validade vencida: as doses entram bloqueadas como vencidas e vão para o descarte."),
  ).toBeVisible();
  await confirm("Completar o cadastro");
  expect(save).not.toHaveBeenCalled();
  expect(screen.getAllByText("A soma das doses não pode passar das doses restantes").length).toBeGreaterThan(0);
  change("Doses", "3");
  await confirm("Completar o cadastro");
  await screen.findByText(/Pedido enviado para aprovação de outra pessoa/);
  expect(save.mock.calls[0]![1].lines[0]!.expiresOn).toBe("2026-10-31");
});
it("detalhe sem recebimento na unidade do registro não monta formulário", async () => {
  const { item } = await seed();
  const s = session();
  s.permissions = s.permissions.filter((p) => p !== "stock.receive");
  s.networkPermissions = s.networkPermissions.filter((p) => p !== "stock.receive");
  s.units = s.units.map((u) => ({ ...u, permissions: u.permissions?.filter((p) => p !== "stock.receive") }));
  mount(<PendingItemPage id={item.id} />, s);
  expect(await screen.findByText("Precisa da permissão de recebimento")).toBeVisible();
  expect(screen.queryByLabelText("Apresentação")).not.toBeInTheDocument();
});
it("detalhe sem apresentação oferece catálogo, sem formulário", async () => {
  const { api, item } = await seed();
  const catalog = catalogFacade.createCatalogData(session());
  vi.spyOn(catalog, "listProducts").mockResolvedValue({ items: [], nextCursor: null });
  vi.spyOn(catalogFacade, "createCatalogData").mockReturnValue(catalog);
  mount(<PendingItemPage id={item.id} />, session(), api);
  expect(await screen.findByRole("link", { name: "Abrir o catálogo" })).toHaveAttribute("href", "/catalogo");
  expect(screen.queryByLabelText("Apresentação")).not.toBeInTheDocument();
});
it("pedido já aguardando e registro completado bloqueiam novo formulário; razão traz lote real", async () => {
  const { api, item } = await seed();
  const request = await api.requestPendingCompletion(item.id, {
    reason: "Conferência sintética",
    lines: [{ productId: supplyId(101), lotNumber: "REAL-1", expiresOn: "2027-09-30", doses: 3 }],
  });
  const view = mount(<PendingItemPage id={item.id} />, session(), api);
  await screen.findByText(/Já há um pedido aguardando aprovação/);
  expect(screen.queryByLabelText("Apresentação")).not.toBeInTheDocument();
  view.unmount();
  await createStockMock(approver()).approveRequest(request.id, {});
  mount(<PendingItemPage id={item.id} />, session(), api);
  await screen.findByText("Já completado");
  expect(screen.queryByLabelText("Apresentação")).not.toBeInTheDocument();
  const rows = within(screen.getByRole("table", { name: /Movimentos do cadastro pendente/ })).getAllByRole("row");
  expect(rows[1]).toHaveTextContent("+3");
  expect(rows[2]).toHaveTextContent("-3");
  expect(rows[2]).toHaveTextContent("REAL-1");
});
it("aprovações mostram linhas pendentes e o pedido de completar com apresentação e aviso", async () => {
  const { api, item } = await seed();
  const request = await api.requestPendingCompletion(item.id, {
    reason: "Conferência sintética",
    lines: [{ productId: supplyId(101), lotNumber: "REAL-1", expiresOn: "2027-09-30", doses: 3 }],
  });
  const pending = await api.requestOpening({
    unitId: session().activeUnitId!,
    reason: "Outra carga sintética",
    pendingLines: [{ vaccineId: supplyId(2), sourceDescription: "Hepatite B antiga", doses: 9 }],
  });
  mount(<ApprovalsPage />, approver());
  await screen.findByRole("heading", { name: "Linhas com cadastro pendente" });
  const opening = document.getElementById(pending.id)!;
  expect(opening).toHaveTextContent("Hepatite B antiga");
  expect(opening).toHaveTextContent("Lote não informado");
  expect(opening).toHaveTextContent("Validade não informada");
  expect(await screen.findByText(/Ao aprovar, as doses passam do cadastro pendente para o lote/)).toBeVisible();
  await waitFor(() => expect(document.getElementById(request.id)).toHaveTextContent("Apresentação:"));
  expect(within(document.getElementById(request.id)!).getByRole("button", { name: /Rejeitar pedido/ })).toBeVisible();
});
it("central mostra coluna, marca textual e indicador vindo da fachada", async () => {
  const { api } = await seed();
  const view = mount(<CurrentStockPage />, session(), api);
  await screen.findByRole("columnheader", { name: /Cadastro pendente/ });
  expect(screen.getByRole("option", { name: "Cadastro pendente" })).toBeInTheDocument();
  expect(screen.getAllByText("⚠ Cadastro pendente").length).toBeGreaterThan(0);
  view.unmount();
  mount(<OverviewPage />, session(), api);
  const metric = await screen.findByRole("heading", { name: "Cadastro pendente" });
  expect(metric.closest("a")).toHaveTextContent("3");
  expect(metric.closest("a")).toHaveAttribute("href", "/estoque/cadastro-pendente");
  expect(metric.closest("a")).toHaveTextContent("Doses bloqueadas até completar o cadastro");
});
it("inventário completo conta pendente às cegas, aceita zero e revela apenas depois para quem aprova", async () => {
  const { api, item } = await seed();
  const inventory = (await api.inventories({ unitId: session().activeUnitId!, status: "open" })).items[0]!;
  const save = vi.spyOn(api, "saveCounts");
  const view = mount(<InventoryPage id={inventory.id} />, session(), api);
  const region = await screen.findByRole("region", { name: "Cadastros pendentes" });
  expect(region).toHaveTextContent("Lote não informado");
  expect(region).toHaveTextContent("Validade não informada");
  expect(region).not.toHaveTextContent(/restantes|iniciais|esperad|3 doses/i);
  expect(screen.getByText("1 cadastro pendente sem contagem")).toBeVisible();
  change("Doses contadas", "0");
  await confirm("Salvar contagem parcial");
  await screen.findByText("Contagem parcial salva");
  expect(save.mock.calls[0]![1].counts).toContainEqual({ pendingItemId: item.id, countedDoses: 0 });
  const counted = await api.inventory(inventory.id);
  await api.submitInventory(counted.id, { version: counted.version });
  view.unmount();
  mount(<InventoryPage id={inventory.id} />, approver());
  const table = await screen.findByRole("table", { name: "Contagens dos cadastros pendentes" });
  expect(within(table).getByRole("columnheader", { name: "Esperado" })).toBeVisible();
  expect(table).toHaveTextContent("-3 doses");
});
it("conferência diária não busca nem mostra cadastros pendentes", async () => {
  const s = admin();
  const api = createStockMock(s);
  const inventory = await api.openInventory({ unitId: s.activeUnitId!, scope: "daily" });
  const pending = vi.spyOn(api, "pendingItems");
  mount(<InventoryPage id={inventory.id} />, s, api);
  await screen.findByRole("region", { name: "Lotes do dia" });
  expect(screen.queryByRole("heading", { name: "Cadastros pendentes" })).not.toBeInTheDocument();
  expect(pending).not.toHaveBeenCalled();
});
it.each([<PendingItemsPage key="list" />, <PendingItemPage key="detail" id={supplyId(1)} />])(
  "sem stock.read não monta dados protegidos",
  (node) => {
    const s = session();
    s.permissions = [];
    const api = createStockMock(s);
    const query = vi.spyOn(api, "pendingItems"),
      detail = vi.spyOn(api, "pendingItem");
    mount(node, s, api);
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
    expect(query).not.toHaveBeenCalled();
    expect(detail).not.toHaveBeenCalled();
  },
);
it("lista exibe esqueleto, erro recuperável e vazio após tentar novamente", async () => {
  const api = createStockMock(session());
  vi.spyOn(api, "pendingItems").mockRejectedValueOnce(new Error("Indisponível"));
  mount(<PendingItemsPage />, session(), api);
  expect(screen.getAllByRole("status", { name: "Carregando dados" }).length).toBeGreaterThan(0);
  await userEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
  expect(await screen.findByText("Nenhum cadastro pendente.")).toBeVisible();
});

it("assistente do alerta mantém unidade e vacina, filtra as origens sem custo e limpa a consulta", async () => {
  const { api, item } = await seed([
    { vaccineId: supplyId(1), sourceDescription: "Origem com valor", doses: 2, unitCostPerDose: "132.0000" },
    { vaccineId: supplyId(1), sourceDescription: "Origem nova", doses: 5 },
  ]);
  const query = vi.spyOn(api, "pendingItems");
  const filters = `?unidade=${item.unitId}&vacina=${item.vaccine.id}&regularizar=1&semCusto=1`;
  window.history.replaceState(null, "", `/estoque/cadastro-pendente${filters}`);
  mount(<PendingItemsPage />, session(), api);
  expect(await screen.findByText("5 doses pendentes")).toBeVisible();
  expect(query).toHaveBeenCalledWith(
    expect.objectContaining({ unitId: item.unitId, vaccineId: item.vaccine.id, withoutCost: "true" }),
  );
  expect(screen.getByRole("heading", { name: "Escolha a origem para regularizar" })).toBeVisible();
  expect(screen.getAllByRole("link", { name: "Regularizar" })[0]).toHaveAttribute(
    "href",
    `/estoque/cadastro-pendente/${item.id}${filters}`,
  );
  await userEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
  await screen.findByText("7 doses pendentes");
  expect(window.location.search).not.toMatch(/semCusto|vacina/);
});

it("prévia aceita dividir 80 em dois lotes, exige documento e trata cada custo sem preencher o saldo faltante", async () => {
  const { api, item } = await seed([{ vaccineId: supplyId(1), sourceDescription: "Origem nova", doses: 80 }]);
  const save = vi.spyOn(api, "requestPendingCompletion");
  const view = mount(<PendingItemPage id={item.id} />, session(), api);
  const first = within(await screen.findByRole("group", { name: "Lote real 1" }));
  change("Apresentação", supplyId(101), first);
  change("Lote", "TESTE-A", first);
  change("Validade (aaaa-mm-dd ou mês/ano)", "12/2099", first);
  change("Doses", "50", first);
  change("Custo por dose (opcional)", "143,0975", first);
  expect(screen.getByText("Continuarão pendentes: 30 doses")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Adicionar lote real" }));
  const second = within(screen.getByRole("group", { name: "Lote real 2" }));
  expect(second.getByLabelText("Doses")).toHaveValue(30);
  change("Apresentação", supplyId(101), second);
  change("Lote", "TESTE-B", second);
  change("Validade (aaaa-mm-dd ou mês/ano)", "12/2099", second);
  expect(screen.getByText("A origem ficará sem doses pendentes.")).toBeVisible();
  change("Motivo", "Conferência sintética");
  await confirm("Completar o cadastro");
  expect(save).not.toHaveBeenCalled();
  expect(first.getByLabelText("Documento de origem")).toHaveAttribute("aria-invalid", "true");
  change("Documento de origem", "Ficha de origem 322", first);
  expect(screen.getByLabelText("Conferi os dados e confirmo esta operação")).not.toBeChecked();
  await confirm("Completar o cadastro");
  await screen.findByText(/Pedido enviado para aprovação de outra pessoa/);
  expect(save).toHaveBeenCalledWith(
    item.id,
    expect.objectContaining({
      expectedDosesRemaining: 80,
      expectedMovementCount: 1,
      lines: [
        expect.objectContaining({
          doses: 50,
          documentedCost: { unitCostPerDose: "143.0975", reference: "Ficha de origem 322" },
        }),
        expect.objectContaining({ doses: 30 }),
      ],
    }),
  );
  expect(save.mock.calls[0]![1].lines[1]!.documentedCost).toBeUndefined();
  view.unmount();
  mount(<ApprovalsPage />, approver());
  expect(await screen.findByText(/Custo documentado de R\$ 143,0975 por dose · Ficha de origem 322/)).toBeVisible();
});

it("perfil sem acesso financeiro não vê filtros, entrada de custo ou indicação do valor da origem", async () => {
  const { item } = await seed();
  const s = session();
  s.permissions = s.permissions.filter((p) => p !== "stock.costs.read");
  s.networkPermissions = s.networkPermissions.filter((p) => p !== "stock.costs.read");
  s.units = s.units.map((u) => ({ ...u, permissions: u.permissions?.filter((p) => p !== "stock.costs.read") }));
  window.history.replaceState(null, "", "/estoque/cadastro-pendente?semCusto=1");
  const view = mount(<PendingItemsPage />, s);
  await screen.findByText("3 doses pendentes");
  expect(screen.queryByRole("button", { name: "Sem custo informado" })).not.toBeInTheDocument();
  view.unmount();
  const detail = mount(<PendingItemPage id={item.id} />, s);
  await screen.findByLabelText("Apresentação");
  expect(screen.queryByLabelText("Custo por dose (opcional)")).not.toBeInTheDocument();
  expect(detail.container.textContent).not.toMatch(/R\$|Custo documentado|Sem custo informado|169,1234/);
});

it("a conferência em outra unidade leva ao pedido correto sem alterar a unidade ativa", async () => {
  const { item, api } = await seed();
  const request = await api.requestPendingCompletion(item.id, {
    reason: "Lote conferido",
    lines: [{ productId: supplyId(101), lotNumber: "OUTRA", expiresOn: "2099-10-31", doses: 1 }],
  });
  const viewer = admin();
  expect(viewer.activeUnitId).not.toBe(item.unitId);
  const view = mount(<PendingItemPage id={item.id} />, viewer);
  const href = `/estoque/aprovacoes?unidade=${item.unitId}#${request.id}`;
  expect(await screen.findByRole("link", { name: "Aguardando aprovação" })).toHaveAttribute("href", href);
  view.unmount();
  const approvals = createStockMock(viewer);
  const query = vi.spyOn(approvals, "requests");
  window.history.replaceState(null, "", href);
  mount(<ApprovalsPage />, viewer, approvals);
  await waitFor(() => expect(query).toHaveBeenCalledWith(expect.objectContaining({ unitId: item.unitId })));
  expect(await screen.findByRole("link", { name: "Voltar à unidade ativa" })).toBeVisible();
  await waitFor(() => expect(document.getElementById(request.id)).toHaveTextContent("OUTRA"));
});
