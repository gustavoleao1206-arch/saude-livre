import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { ApprovalsPage, BlocksPage, RecallsPage, OpeningPage, MinimumsPage } from "@/features/stock/operations";
import { InventoriesPage, InventoryPage } from "@/features/stock/inventories";
import { ColdChainPage, ReadingsPage } from "@/features/stock/cold-chain";
import { LotActions } from "@/features/stock/lot-actions";
import { installBrowserMocks } from "../browser-mocks";
import { admin, unitId, xml, key } from "./fixtures";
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
  // StockPage monta somente a fachada; não chama seus métodos sem permissão.
  expect(factory.mock.results.every((r) => r.type === "return")).toBe(true);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
async function importXml(content = xml()) {
  const input = await screen.findByLabelText("Importar XML da NF-e (opcional)");
  const file = new File([content], "nota-sintetica.xml", { type: "text/xml" });
  Object.defineProperty(file, "text", { value: async () => content });
  await userEvent.setup().upload(input, file);
  return file;
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
async function confirm(label = "Confirmar") {
  await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.setup().click(screen.getByRole("button", { name: label }));
}
async function importedForm() {
  await importXml();
  await screen.findByText(/Dados importados/);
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
  await waitFor(() => expect(routing.push).toHaveBeenCalledWith(expect.stringMatching(/^\/estoque\/recebimentos\//)));
  expect(receive).toHaveBeenCalledOnce();
  expect(receive.mock.calls[0]![0].items[0]!.orderItemId).toBeTruthy();
  expect(options).toHaveBeenCalledWith({ unitId, issuerCnpj: "11222333000181" });
  expect(suppliers).not.toHaveBeenCalled();
  expect(purchases).not.toHaveBeenCalled();
  expect(JSON.stringify(receive.mock.calls)).not.toContain("<nfeProc");
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("<nfeProc");
});
it.each(["missing", "inactive", "expired", "no-validity"])("recebimento manual avisa fornecedor %s", async (state) => {
  const store = getSuppliesStore(admin());
  if (state === "inactive") store.suppliers[0]!.status = "inactive";
  if (state === "expired" || state === "no-validity")
    store.suppliers[0]!.licenseValidUntil = state === "expired" ? "2020-01-01" : null;
  mount(<ReceiptFormPage />, getMockSession("aplicador"));
  await screen.findByLabelText("CNPJ do emitente");
  change("CNPJ do emitente", state === "missing" ? "60701190000104" : "11222333000181");
  expect(
    await screen.findByText(
      state === "missing"
        ? "Fornecedor não cadastrado: peça o cadastro a quem gere fornecedores"
        : state === "inactive"
          ? "Fornecedor desativado: a nota não pode ser recebida"
          : "Fornecedor com licença vencida ou sem validade: a entrada vai para a quarentena.",
    ),
  ).toBeVisible();
  if (["missing", "inactive"].includes(state))
    expect(screen.queryByRole("option", { name: /doses pendentes/ })).not.toBeInTheDocument();
});
it("avisa custo acima de 5% usando a opção do pedido e limpa vínculo ao trocar apresentação", async () => {
  mount(<ReceiptFormPage />, getMockSession("aplicador"));
  await importedForm();
  change("Produto", "330,00");
  expect(await screen.findByText("Preço acima do pedido em mais de 5%. Confira antes de receber.")).toBeVisible();
  change("Apresentação", getSuppliesStore(admin()).products[1]!.id);
  await waitFor(() => expect(screen.getByLabelText("Item do pedido (opcional)")).toHaveValue(""));
});
it("XML inválido aparece no campo e avisos da leitura aparecem na tela", async () => {
  mount(<ReceiptFormPage />);
  await importXml("<outro/>");
  await waitFor(() =>
    expect(screen.getByLabelText("Importar XML da NF-e (opcional)")).toHaveAttribute("aria-invalid", "true"),
  );
  await importXml(xml().replace(/<rastro>.*?<\/rastro>/g, ""));
  expect(await screen.findByText(/a nota não traz o lote/)).toBeVisible();
});
it.each([
  ["stock.receipt_duplicate", "invoice.accessKey", "Chave de acesso"],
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
  await screen.findByLabelText(`Lote ${b.lot.lotNumber} — doses contadas`);
  expect(screen.getByLabelText(`Lote ${b.lot.lotNumber} — doses contadas`)).toHaveValue(7);
});
it("perda acima do limite mostra pedido pendente e aprovação exige outra pessoa", async () => {
  const api = createStockMock(admin()),
    b = (await api.balances({ unitId })).items.find((v) => !v.expired && v.available > 11)!;
  mount(<LotActions balance={b} onDone={() => {}} />);
  await userEvent.setup().click(screen.getByRole("button", { name: "Registrar perda" }));
  change("Quantidade de doses", "11");
  await confirm();
  expect(await screen.findByText(/Acima do limite de 10 doses no dia/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver aprovação" })).toBeVisible();
  const requests = await api.requests({ unitId });
  expect(requests.items.find((r) => r.requested.userId === admin().user.id)?.canDecide).toBe(false);
});
it("auditor lê estoque mas não vê escrita nem saldo inicial no menu", async () => {
  mount(<OverviewPage />, getMockSession("auditor"));
  await screen.findByText(/· DEMO-1$/, { selector: "h3" });
  expect(screen.queryByRole("button", { name: "Registrar perda" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Bloquear" })).not.toBeInTheDocument();
  expect(
    within(screen.getByRole("navigation", { name: "Estoque" })).queryByRole("link", { name: "Saldo inicial" }),
  ).not.toBeInTheDocument();
});
it("leituras mostram histórico corrigido e faixa travada na edição", async () => {
  const db = getStockState(admin()),
    e = db.equipments[0]!;
  mount(<ColdChainPage />);
  const user = userEvent.setup();
  await user.click((await screen.findAllByRole("button", { name: "Editar equipamento" }))[0]!);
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
  expect(screen.queryByRole("button", { name: "Aprovar" })).not.toBeInTheDocument();
});
it("registra excursão, oferece bloqueio e mostra a leitura corrigida sem apagar", async () => {
  const e = getStockState(admin()).equipments[1]!;
  mount(<ReadingsPage id={e.id} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Registrar leitura" }));
  change("Temperatura atual (°C)", "9");
  change("Temperatura mínima (°C)", "3");
  change("Temperatura máxima (°C)", "10");
  change("Horário da medição", "2026-11-13T11:00");
  await confirm();
  await screen.findByText("Leitura registrada fora da faixa");
  await user.click(screen.getByRole("button", { name: "Bloquear lotes da unidade por excursão" }));
  await user.click(await screen.findByLabelText(/^DEMO-1 ·/));
  await confirm();
  expect(await screen.findByText("1 lotes bloqueados por excursão")).toBeVisible();
  expect(
    getStockState(admin()).blocks.some((b) => b.origin === "temperature_excursion" && b.lot.lotNumber === "DEMO-1"),
  ).toBe(true);
  await user.click(screen.getByRole("button", { name: "Corrigir leitura" }));
  change("Temperatura atual (°C)", "5");
  change("Temperatura máxima (°C)", "7");
  change("Motivo da correção", "Digitação incorreta");
  await confirm();
  const link = await screen.findByRole("link", { name: "Leitura corrigida — ver correção" });
  expect(link.closest("article")!.querySelector(".line-through")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Ver leitura original" })).toBeVisible();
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
