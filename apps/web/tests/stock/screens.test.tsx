import { selectRecordAction } from "../components/record-action-test-utils";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { getStockState } from "@/mocks/supplies/stock-state";
import { createStockMock } from "@/mocks/supplies/stock";
import * as stockData from "@/features/stock/data";
import * as supplierData from "@/features/suppliers/data";
import * as purchaseData from "@/features/purchases/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { ReceiptFormPage } from "@/features/stock/receipt-form";
import { ReceiptsPage, ReceiptPage } from "@/features/stock/receipts";
import { OverviewPage } from "@/features/stock/overview";
import { StockLotsPage } from "@/features/stock/center/lots";
import { ApprovalsPage, BlocksPage, RecallsPage, OpeningPage, MinimumsPage } from "@/features/stock/operations";
import { InventoriesPage, InventoryPage } from "@/features/stock/inventories";
import { ColdChainPage, ReadingsPage } from "@/features/stock/cold-chain";
import { LotActions } from "@/features/stock/lot-actions";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId, xml, key, supplierCnpj } from "./fixtures";
const routing = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => routing }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  routing.push.mockClear();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
function mount(node: ReactNode, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const pages: [string, () => ReactNode][] = [
  ["Visão geral", () => <OverviewPage />],
  ["Recebimentos", () => <ReceiptsPage />],
  ["Novo", () => <ReceiptFormPage />],
  ["Detalhe", () => <ReceiptPage id={getStockState(admin()).receipts[0]!.id} />],
  ["Aprovações", () => <ApprovalsPage />],
  ["Bloqueios", () => <BlocksPage />],
  ["Recolhimentos", () => <RecallsPage />],
  ["Inventários", () => <InventoriesPage />],
  ["Contagem", () => <InventoryPage id={getStockState(admin()).inventories[0]!.id} />],
  ["Saldo inicial", () => <OpeningPage />],
  ["Mínimos", () => <MinimumsPage />],
  ["Cadeia", () => <ColdChainPage />],
  ["Leituras", () => <ReadingsPage id={getStockState(admin()).equipments[0]!.id} />],
];
it.each(pages)("%s com leitura exibe conteúdo", async (_name, page) => {
  mount(page());
  expect(screen.queryByText("Você não tem acesso a esta área")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.queryAllByText(/Carregando (dados|registros)…/)).toHaveLength(0));
  expect(screen.getByRole("navigation", { name: "Estoque" })).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
it.each(pages)("%s sem permissão não monta dados nem ações", async (_name, page) => {
  const factory = vi.spyOn(stockData, "createStockData");
  mount(page(), getMockSession("recepcao"));
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(screen.queryByRole("navigation", { name: "Estoque" })).not.toBeInTheDocument();
  expect(factory).not.toHaveBeenCalled();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
async function importXml(content = xml()) {
  const input = await screen.findByLabelText("Enviar a nota (XML, PDF ou foto)");
  const file = new File([content], "nota-sintetica.xml", { type: "text/xml" });
  Object.defineProperty(file, "text", { value: async () => content });
  await userEvent.setup().upload(input, file);
  return file;
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
async function confirm(label = "Confirmar") {
  const scope = screen.queryByRole("dialog") ? within(screen.getByRole("dialog")) : screen;
  await userEvent.setup().click(scope.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.setup().click(scope.getByRole("button", { name: label }));
}
async function importedForm() {
  await importXml();
  await screen.findByText(/Dados importados/);
  await screen.findByText(/Pela GTIN da nota/);
  await screen.findByRole("option", { name: /Pedido 3 .*100 doses pendentes/ });
  change(
    "Item do pedido (opcional)",
    getSuppliesStore(admin()).orders.find((o) => o.status === "approved")!.items[0]!.id,
  );
  change("Temperatura de chegada (°C)", "5");
}
it("Aplicador importa XML, escolhe pedido e recebe dois lotes sem fornecedores/compras", async () => {
  const suppliers = vi.spyOn(supplierData, "createSuppliersData"),
    purchases = vi.spyOn(purchaseData, "createPurchasesData");
  const api = createStockMock(getMockSession("aplicador")),
    receive = vi.spyOn(api, "createReceipt"),
    options = vi.spyOn(api, "receiptOptions");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<ReceiptFormPage />, getMockSession("aplicador"));
  await importedForm();
  expect(screen.getByLabelText("Chave de acesso")).toHaveValue(key());
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(10);
  expect(screen.getByLabelText("Doses do lote 2")).toHaveValue(10);
  await confirm("Confirmar recebimento");
  // Uma nota só: ao lançar, abre os detalhes do recebimento (como antes da fila).
  await waitFor(() => expect(routing.push).toHaveBeenCalledWith(expect.stringMatching(/^\/estoque\/recebimentos\//)));
  expect(receive).toHaveBeenCalledOnce();
  expect(receive.mock.calls[0]![0].items[0]!.orderItemId).toBeTruthy();
  expect(options).toHaveBeenCalledWith({ unitId, issuerCnpj: supplierCnpj });
  expect(suppliers).not.toHaveBeenCalled();
  expect(purchases).not.toHaveBeenCalled();
  expect(JSON.stringify(receive.mock.calls)).not.toContain("<nfeProc");
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("<nfeProc");
});
it.each(["missing", "inactive"])("recebimento manual avisa fornecedor %s", async (state) => {
  const store = getSuppliesStore(admin());
  if (state === "inactive") store.suppliers[0]!.status = "inactive";
  mount(<ReceiptFormPage />, getMockSession("aplicador"));
  await screen.findByLabelText("CNPJ do emitente");
  change("CNPJ do emitente", state === "missing" ? "60701190000104" : supplierCnpj);
  expect(
    await screen.findByText(
      state === "missing"
        ? "Fornecedor não cadastrado: peça o cadastro a quem gere fornecedores"
        : "Fornecedor desativado: a nota não pode ser recebida",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("option", { name: /doses pendentes/ })).not.toBeInTheDocument();
});
it("avisa custo acima de 5% usando a opção do pedido e limpa vínculo ao trocar apresentação", async () => {
  mount(<ReceiptFormPage />, getMockSession("aplicador"));
  await importedForm();
  change("Produto", "330,00");
  expect(await screen.findByText("Preço acima do pedido em mais de 5%. Confira antes de receber.")).toBeVisible();
  expect(screen.queryByText(/Variação sobre o pedido/)).not.toBeInTheDocument();
  change("Apresentação", getSuppliesStore(admin()).products[1]!.id);
  await waitFor(() => expect(screen.getByLabelText("Item do pedido (opcional)")).toHaveValue(""));
  expect(screen.queryByText(/Preço acima do pedido/)).not.toBeInTheDocument();
});
it("XML inválido aparece no campo e avisos da leitura aparecem na tela", async () => {
  mount(<ReceiptFormPage />);
  await importXml("<outro/>");
  expect(await screen.findByText(/Não lida: O XML não é de uma NF-e/)).toBeVisible();
  await importXml(xml().replace(/<rastro>.*?<\/rastro>/g, ""));
  expect(await screen.findByText(/a nota não traz o lote/)).toBeVisible();
});
it.each([
  ["stock.receipt_issuer_mismatch", "invoice.issuerCnpj", "CNPJ do emitente"],
  ["stock.receipt_recipient_mismatch", "invoice.recipientCnpj", "CNPJ do destinatário"],
  ["stock.invoice_total_mismatch", "invoice.total", "Total da nota"],
  ["stock.conversion_invalid", "items.0.quantity", "Quantidade comercial"],
  ["stock.lot_mismatch", "items.0.lots.0.expiresOn", "Validade do lote 1"],
  ["stock.short_expiry_unconfirmed", "items.0.confirmShortExpiry", "Confirmar validade curta (menos de 30 dias)"],
] as const)("erro %s chega ao campo %s", async (code, path, label) => {
  const api = createStockMock(admin());
  vi.spyOn(api, "createReceipt").mockRejectedValue(
    new ProblemError(problemFromCode(code, { errors: [{ path, message: "Confira este campo" }] })),
  );
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<ReceiptFormPage />);
  await importedForm();
  await confirm("Confirmar recebimento");
  await waitFor(() => expect(screen.getByLabelText(label, { exact: true })).toHaveAttribute("aria-invalid", "true"));
  expect(screen.getByLabelText(label, { exact: true })).toHaveAccessibleDescription(
    expect.stringContaining("Confira este campo"),
  );
});
it("Aplicador devolve recebimento usando receipt.supplier sem consulta de fornecedores", async () => {
  const s = getMockSession("aplicador"),
    api = createStockMock(s),
    r = getStockState(s).receipts[0]!;
  const suppliers = vi.spyOn(supplierData, "createSuppliersData"),
    request = vi.spyOn(api, "requestReturn");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<ReceiptPage id={r.id} />, s);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Devolver ao fornecedor" }));
  change("Lote a devolver", r.items[0]!.lots[0]!.lot.id);
  change("Chave da NF de devolução", key(777));
  change("Motivo da devolução", "Devolução sintética");
  await confirm();
  await screen.findByText(/Pedido enviado para aprovação/);
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ supplierId: r.supplier.id, receiptId: r.id }));
  expect(suppliers).not.toHaveBeenCalled();
});
it("contagem aberta nunca renderiza esperado/diferença, mesmo se resposta trouxer valores", async () => {
  const api = createStockMock(admin()),
    inv = await api.openInventory({ unitId }),
    b = (await api.balances({ unitId })).items[0]!;
  const r = await api.saveCounts(inv.id, { version: inv.version, counts: [{ lotId: b.lot.id, countedDoses: 7 }] });
  r.counts[0]!.expectedDoses = 876543;
  r.counts[0]!.difference = -876536;
  vi.spyOn(api, "inventory").mockResolvedValue(r);
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<InventoryPage id={inv.id} />);
  await screen.findByText(/Contagem cega:/);
  expect(screen.queryByText(/876|Esperado|Diferença/)).not.toBeInTheDocument();
  await screen.findByLabelText(
    `Lote ${b.lot.lotNumber} — ${b.lot.product.vaccineName} ${b.lot.product.tradeName} — doses contadas`,
  );
  expect(
    screen.getByLabelText(
      `Lote ${b.lot.lotNumber} — ${b.lot.product.vaccineName} ${b.lot.product.tradeName} — doses contadas`,
    ),
  ).toHaveValue(7);
  for (const el of document.querySelectorAll("*")) {
    for (const attr of el.attributes)
      if (/^(title|aria-|data-|value)/.test(attr.name)) expect(attr.value).not.toMatch(/876[.,]?543|-876[.,]?536/);
    if (el instanceof HTMLInputElement) expect(el.value).not.toMatch(/876[.,]?543|-876[.,]?536/);
  }
});
it("perda acima do limite mostra pedido pendente e aprovação exige outra pessoa", async () => {
  const api = createStockMock(admin()),
    b = (await api.balances({ unitId })).items.find((v) => !v.expired && v.available > 11)!;
  mount(<LotActions balance={b} onDone={() => {}} />);
  await selectRecordAction("Excluir", /^Ações: Lote/);
  change("Quantidade de doses", "11");
  await confirm();
  expect(await screen.findByText(/Acima do limite de 10 doses no dia/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver aprovação" })).toBeVisible();
  const requests = await api.requests({ unitId });
  expect(requests.items.find((r) => r.requested.userId === admin().user.id)?.canDecide).toBe(false);
});
it("auditor lê estoque mas não vê escrita nem saldo inicial no menu", async () => {
  // ADR-0045 (T-0075): os cartões de lote ficam em "Lotes e vencimentos".
  mount(<StockLotsPage />, getMockSession("auditor"));
  await screen.findByText(/· DEMO-1$/, { selector: "h3" });
  expect(screen.queryByRole("button", { name: /^Registrar perda/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Bloquear" })).not.toBeInTheDocument();
  expect(
    within(screen.getByRole("navigation", { name: "Estoque" })).queryByRole("link", { name: "Saldo inicial" }),
  ).not.toBeInTheDocument();
});
it("equipamento mantém faixa travada na edição", async () => {
  const db = getStockState(admin()),
    e = db.equipments[0]!;
  mount(<ColdChainPage />);
  await selectRecordAction("Alterar");
  expect(screen.getByLabelText("Faixa mínima (°C)")).toBeDisabled();
  expect(screen.getByLabelText("Faixa máxima (°C)")).toBeDisabled();
  expect(e.locked).toBe(true);
});

it("Gerente escolhe fornecedor na devolução pela lista, sem consultar detalhe", async () => {
  const suppliersApi = supplierData.createSuppliersData(admin());
  const list = vi.spyOn(suppliersApi, "list"),
    get = vi.spyOn(suppliersApi, "get");
  vi.spyOn(supplierData, "createSuppliersData").mockReturnValue(suppliersApi);
  const api = createStockMock(admin()),
    request = vi.spyOn(api, "requestReturn");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<ReceiptsPage />);
  await screen.findByRole("link", { name: /Nota 9001/ });
  await userEvent.setup().click(screen.getByRole("button", { name: "Devolver ao fornecedor" }));
  await screen.findByLabelText("Fornecedor da devolução");
  change("Fornecedor da devolução", getSuppliesStore(admin()).suppliers[0]!.id);
  change("Lote a devolver", getStockState(admin()).lots[0]!.id);
  change("Chave da NF de devolução", key(778));
  change("Motivo da devolução", "Conferência sintética");
  await confirm();
  await screen.findByText("Devolução enviada para aprovação");
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ receiptId: null }));
  expect(list).toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});
it("Aplicador vê apenas devolução vinculada ao detalhe do recebimento", async () => {
  mount(<ReceiptsPage />, getMockSession("aplicador"));
  await screen.findByRole("link", { name: /Nota 9001/ });
  expect(screen.queryByRole("button", { name: "Devolver ao fornecedor" })).not.toBeInTheDocument();
});
it("pedido próprio aparece para Aplicador e explica o controle duplo", async () => {
  const session = getMockSession("aplicador"),
    api = createStockMock(session),
    b = (await api.balances({ unitId })).items.find((v) => v.available > 11)!;
  await api.recordLoss({ unitId, lotId: b.lot.id, doses: 11, reason: "broken" });
  mount(<ApprovalsPage />, session);
  expect(await screen.findByText("Quem pediu não aprova")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Aprovar pedido/ })).not.toBeInTheDocument();
});
it("registra excursão, oferece bloqueio e mostra a leitura corrigida sem apagar", async () => {
  const e = getStockState(admin()).equipments[1]!;
  await createStockMock(admin()).setLotLocation({
    unitId,
    lotId: getStockState(admin()).lots[0]!.id,
    equipmentId: e.id,
  });
  mount(<ReadingsPage id={e.id} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Registrar leitura" }));
  change("Temperatura atual (°C)", "9");
  change("Temperatura mínima (°C)", "3");
  change("Temperatura máxima (°C)", "10");
  change("Horário da medição", "2026-11-13T11:00");
  await confirm();
  await screen.findByText("Leitura registrada fora da faixa");
  await user.click(screen.getAllByRole("button", { name: "Pôr em quarentena os lotes deste equipamento" })[0]!);
  expect(await screen.findByLabelText(/^DEMO-1 ·/)).toBeChecked();
  await confirm("Confirmar quarentena");
  expect(await screen.findByText("1 lote posto em quarentena. Aguardando avaliação técnica.")).toBeVisible();
  expect(
    getStockState(admin()).blocks.some((b) => b.origin === "temperature_excursion" && b.lot.lotNumber === "DEMO-1"),
  ).toBe(true);
  await selectRecordAction("Alterar", /^Ações: Leitura/);
  change("Temperatura atual (°C)", "5");
  change("Temperatura máxima (°C)", "7");
  change("Motivo da correção", "Digitação incorreta");
  await confirm();
  const link = await screen.findByRole("link", { name: "Leitura corrigida — ver correção" });
  expect(link.closest("article")!.querySelector(".line-through")).toBeTruthy();
  const original = link.closest("article")!;
  const correctionLink = screen.getByRole("link", { name: "Ver leitura original" });
  const correction = correctionLink.closest("article")!;
  expect(within(original).getByText(/Atual: 9,0 °C/)).toBeVisible();
  expect(within(correction).getByText(/Atual: 5,0 °C/)).toBeVisible();
  expect(link).toHaveAttribute("href", `#${correction.id}`);
  expect(correctionLink).toHaveAttribute("href", `#${original.id}`);
});
it("lote encontrado continua no formulário após salvar parcial e recarregar", async () => {
  const api = createStockMock(admin()),
    inv = await api.openInventory({ unitId });
  mount(<InventoryPage id={inv.id} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Lote encontrado na contagem" }));
  change("Apresentação", getSuppliesStore(admin()).products[0]!.id);
  change("Número do lote encontrado", "ENCONTRADO");
  change("Validade (aaaa-mm-dd ou mês/ano)", "12/2028");
  change("Doses encontradas", "5");
  await confirm("Salvar contagem parcial");
  await screen.findByText("Contagem parcial salva");
  await waitFor(() => expect(screen.getByLabelText("Número do lote encontrado")).toHaveValue("ENCONTRADO"));
  expect(screen.getByLabelText("Doses encontradas")).toHaveValue(5);
});

it("reimportar o mesmo XML preserva fornecedor e permite enviar", async () => {
  const api = createStockMock(admin()),
    receive = vi.spyOn(api, "createReceipt");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<ReceiptFormPage />);
  await importedForm();
  const supplier = screen.getByLabelText("Fornecedor identificado pelo CNPJ");
  const supplierId = (supplier as HTMLSelectElement).value;
  expect(supplierId).not.toBe("");
  await importXml();
  await waitFor(() => expect(supplier).toHaveValue(supplierId));
  change(
    "Item do pedido (opcional)",
    getSuppliesStore(admin()).orders.find((o) => o.status === "approved")!.items[0]!.id,
  );
  await confirm("Confirmar recebimento");
  expect(await screen.findByText("Lançada")).toBeVisible();
  expect(screen.getByText("Repetida na fila")).toBeVisible();
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({ supplierId }));
});
it("CNPJ incompleto ou inválido não consulta nem alerta; válido espera digitação", async () => {
  const api = createStockMock(admin()),
    options = vi.spyOn(api, "receiptOptions");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<ReceiptFormPage />);
  await screen.findByLabelText("CNPJ do emitente");
  change("CNPJ do emitente", "11222333");
  await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
  expect(options).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  change("CNPJ do emitente", "11222333000180");
  await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
  expect(options).not.toHaveBeenCalled();
  change("CNPJ do emitente", supplierCnpj);
  expect(options).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByLabelText("Fornecedor identificado pelo CNPJ")).not.toHaveValue(""));
  expect(options).toHaveBeenCalledOnce();
});
it("UN pede escolha explícita; itens e recusas têm grupos nomeados", async () => {
  mount(<ReceiptFormPage />);
  await importXml(xml().replace("<uCom>CX</uCom>", "<uCom>UN</uCom>"));
  expect(await screen.findByText("A nota usa 'UN': escolha se é frasco, embalagem ou dose")).toBeVisible();
  expect(screen.getByLabelText("Unidade comercial", { exact: true })).toHaveValue("");
  expect(screen.getByRole("group", { name: /^Item 1 — / })).toBeVisible();
  await userEvent.setup().click(screen.getByRole("button", { name: "Adicionar recusa" }));
  expect(screen.getByRole("group", { name: "Recusa 1" })).toBeVisible();
});
it("salvar e submeter em seguida usa retorno novo, bloqueando ações durante save e reload", async () => {
  const api = createStockMock(admin()),
    inv = await api.openInventory({ unitId });
  const originalSave = api.saveCounts.bind(api),
    originalRead = api.inventory.bind(api);
  let finishSave!: () => void, finishReload!: () => void;
  vi.spyOn(api, "saveCounts").mockImplementation(async (...args) => {
    await new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    return originalSave(...args);
  });
  vi.spyOn(api, "inventory")
    .mockResolvedValueOnce(inv)
    .mockImplementation(async (id) => {
      await new Promise<void>((resolve) => {
        finishReload = resolve;
      });
      return originalRead(id);
    });
  const submit = vi.spyOn(api, "submitInventory");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  mount(<InventoryPage id={inv.id} />);
  const inputs = await screen.findAllByRole("spinbutton", { name: /doses contadas/ });
  fireEvent.change(inputs[0]!, { target: { value: "100" } });
  await confirm("Salvar contagem parcial");
  const sub = screen.getByRole("button", { name: "Submeter contagem" });
  expect(sub).toBeDisabled();
  expect(screen.getByRole("button", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
  finishSave();
  await screen.findByText("Contagem parcial salva");
  expect(sub).toBeDisabled();
  await waitFor(() => expect(finishReload).toBeTypeOf("function"));
  finishReload();
  await waitFor(() => expect(sub).toBeEnabled());
  await userEvent.setup().click(sub);
  expect(screen.getByText(/lotes sem contagem não serão ajustados/)).toBeVisible();
  await confirm();
  await screen.findByText("Inventário submetido para aprovação");
  expect(submit).toHaveBeenCalledWith(inv.id, { version: inv.version + 1 });
  expect(screen.queryByText("Este cadastro foi alterado por outra pessoa")).not.toBeInTheDocument();
  finishReload();
});
it("inventário de outra unidade carrega saldos dela e fica somente leitura", async () => {
  const api = createStockMock(admin()),
    db = getStockState(admin()),
    inv = db.inventories[0]!;
  const balances = vi.spyOn(api, "balances");
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  expect(inv.unitId).not.toBe(unitId);
  mount(<InventoryPage id={inv.id} />);
  expect(await screen.findByText(`Para contar ou decidir, troque para a unidade ${inv.unitName}`)).toBeVisible();
  await waitFor(() => expect(balances).toHaveBeenCalledWith(expect.objectContaining({ unitId: inv.unitId })));
  expect(balances.mock.calls.every(([q]) => q.unitId === inv.unitId)).toBe(true);
  expect(
    screen.queryByRole("button", { name: /Salvar contagem|Submeter contagem|Aprovar inventário|Cancelar inventário/ }),
  ).not.toBeInTheDocument();
});
it("erro de seleção na excursão pertence ao grupo e recebe foco", async () => {
  const e = getStockState(admin()).equipments[0]!;
  await createStockMock(admin()).setLotLocation({
    unitId,
    lotId: getStockState(admin()).lots[0]!.id,
    equipmentId: e.id,
  });
  mount(<ReadingsPage id={e.id} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Registrar leitura" }));
  change("Temperatura atual (°C)", "9");
  change("Temperatura mínima (°C)", "3");
  change("Temperatura máxima (°C)", "10");
  change("Horário da medição", "2026-11-13T11:00");
  await confirm();
  await screen.findByText("Leitura registrada fora da faixa");
  await userEvent
    .setup()
    .click((await screen.findAllByRole("button", { name: "Pôr em quarentena os lotes deste equipamento" }))[0]!);
  const group = await screen.findByRole("group", { name: "Lotes para bloqueio" });
  for (const checkbox of within(group).getAllByRole("checkbox"))
    if ((checkbox as HTMLInputElement).checked) await userEvent.click(checkbox);
  await confirm("Confirmar quarentena");
  await waitFor(() => expect(group).toHaveFocus());
  expect(group).toHaveAccessibleDescription("Marque ao menos um lote");
  expect(screen.getByLabelText("Motivo do bloqueio")).toHaveAttribute("aria-invalid", "false");
});
it.each(["release", "loss", "partial"])("resultado de %s persiste na página e recebe foco", async (mode) => {
  const api = createStockMock(admin()),
    l = getStockState(admin()).lots[0]!;
  await api.createBlock({ unitId, lotId: l.id, doses: mode === "partial" ? 2 : 1, reason: "Bloqueio para teste" });
  mount(<BlocksPage />);
  const reason = await screen.findByText(/restantes · Bloqueio para teste/);
  const card = reason.closest("article")!;
  if (mode !== "loss") await selectRecordAction("Excluir", card);
  else await userEvent.click(within(card).getByRole("button", { name: /^Descartar doses bloqueadas/ }));
  if (mode !== "loss") change("Motivo da liberação", "Conferência concluída");
  if (mode === "partial") change("Quantidade de doses", "1");
  await confirm();
  const result = await screen.findByText(mode !== "loss" ? "Doses liberadas" : "Perda registrada");
  if (mode === "partial") expect(card).toBeInTheDocument();
  else await waitFor(() => expect(card).not.toBeInTheDocument());
  await waitFor(() => expect(result.closest('[role="status"]')).toHaveFocus());
});
it("lote recolhido explica retenção e permite descarte sem oferecer liberar", async () => {
  const api = createStockMock(admin()),
    b = (await api.balances({ unitId })).items.find((b) => b.recallActive)!;
  const block = (await api.blocks({ unitId, lotId: b.lot.id })).items[0]!;
  mount(<LotActions balance={b} block={block} onDone={() => {}} />);
  expect(screen.getByText("Lote em recolhimento: as doses ficam bloqueadas até o recolhimento terminar")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Liberar" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Descartar doses bloqueadas/ })).toBeVisible();
});
it("hash abre pedido próprio, desliga minha decisão e rola após montagem", async () => {
  const api = createStockMock(admin()),
    l = getStockState(admin()).lots[0]!;
  const loss = await api.recordLoss({ unitId, lotId: l.id, doses: 11, reason: "broken" });
  window.history.replaceState(null, "", `#${loss.request!.id}`);
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    mount(<ApprovalsPage />);
    await screen.findByText("Quem pediu não aprova");
    expect(screen.getByLabelText("Aguardando minha decisão")).not.toBeChecked();
    await waitFor(() => expect(scroll).toHaveBeenCalled());
  } finally {
    window.history.replaceState(null, "", "/");
  }
});
it("falha ao carregar lotes de Movimentos aparece e lote desconhecido não vira Todos", async () => {
  const api = createStockMock(admin());
  vi.spyOn(api, "balances").mockImplementation(async (q) => {
    if (q.includeEmpty === "true") throw new Error("Falha sintética");
    return { items: [], nextCursor: null };
  });
  vi.spyOn(stockData, "createStockData").mockReturnValue(api);
  // ADR-0045 (T-0075): o livro-razão fica em "Lotes e vencimentos" e o lote vem do `?lote=` (só UUID).
  const unknown = "01900000-0000-7000-8000-0000000000aa";
  window.history.replaceState(null, "", `/estoque/lotes?lote=${unknown}`);
  try {
    mount(<StockLotsPage />);
    const section = (await screen.findByText("Livro-razão")).closest("section")!;
    // A falha da lista e a recusa do lote desconhecido podem aparecer juntas (dois avisos).
    expect((await within(section).findAllByRole("alert"))[0]).toBeVisible();
    expect(within(section).getByLabelText("Lote")).toHaveValue(unknown);
    expect(within(section).getByRole("option", { name: "Lote não encontrado" })).toBeInTheDocument();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});
it("erro da lista de fornecedores é visível na devolução", async () => {
  const api = supplierData.createSuppliersData(admin());
  vi.spyOn(api, "list").mockRejectedValue(new Error("Falha sintética"));
  vi.spyOn(supplierData, "createSuppliersData").mockReturnValue(api);
  mount(<ReceiptsPage />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Devolver ao fornecedor" }));
  const dialog = screen.getByRole("dialog");
  expect(await within(dialog).findByRole("alert")).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: "Confirmar" })).not.toBeInTheDocument();
});
it("todas as tabelas possuem região focável e caption", async () => {
  mount(<OverviewPage />);
  await waitFor(() => expect(screen.queryAllByText(/Carregando (dados|registros)…/)).toHaveLength(0));
  const tables = screen.getAllByRole("table");
  expect(tables.length).toBeGreaterThan(0);
  for (const table of tables) {
    const caption = table.querySelector("caption")!;
    expect(caption.textContent).toBeTruthy();
    expect(table.parentElement).toHaveAttribute("role", "region");
    expect(table.parentElement).toHaveAttribute("aria-label", caption.textContent);
    expect(table.parentElement).toHaveAttribute("tabindex", "0");
  }
});

it("lista preserva selo de quarentena dos recebimentos históricos", async () => {
  const db = getStockState(admin());
  db.receipts[0]!.quarantine = true;
  mount(<ReceiptsPage />);
  expect(await screen.findByText("Quarentena")).toBeVisible();
});
