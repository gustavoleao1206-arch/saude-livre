// Insumos no estoque (ADR-0054 §11): catálogo, saldo, uso, contagem, estorno e a nota com vacina e seringa.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { CatalogPage } from "@/features/catalog/catalog";
import { ConsumablesPage } from "@/features/stock/consumables/page";
import * as data from "@/features/stock/data";
import { ReceiptFormPage } from "@/features/stock/receipt-form";
import { ReceiptPage } from "@/features/stock/receipts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createStockMock } from "@/mocks/supplies/stock";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "../components/record-action-test-utils";
import { admin, receipt, unitId, xml } from "./fixtures";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/estoque/insumos");
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
const SERINGA = supplyId(701),
  LUVA = supplyId(702);
function mount(node: ReactNode, session = admin(), api = createStockMock(session)) {
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  render(<SessionProvider session={session}>{node}</SessionProvider>);
  return api;
}
const dialog = async () => within(await screen.findByRole("dialog"));
const balance = async (id: string, api = createStockMock(admin())) =>
  (await api.consumableStock({ unitId })).items.find((i) => i.consumable.id === id)!;
/** O texto da tela usa espaço fixo no valor: a busca compara com espaço comum. */
const text = (value: string | RegExp) => ({ name: value });

describe("catálogo", () => {
  async function openTab(session = admin()) {
    mount(<CatalogPage />, session);
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Insumos" }));
    await screen.findByRole("heading", { name: "Seringa descartável 3 mL sintética" });
    return user;
  }

  it("cadastra, recusa o nome repetido e guarda a aba no endereço", async () => {
    const user = await openTab();
    expect(window.location.search).toBe("?aba=insumos");
    await user.click(screen.getByRole("button", { name: "Novo insumo" }));
    const form = await dialog();
    const set = (label: string | RegExp, value: string) =>
      fireEvent.change(form.getByLabelText(label), { target: { value } });
    set("Nome do insumo", "seringa DESCARTAVEL 3 mL sintética");
    set("Categoria", "application");
    set("Unidade de controle", "unit");
    set("NCM", "9018.31.19");
    await user.click(form.getByRole("button", { name: "Salvar" }));
    expect((await form.findAllByText("Já existe um insumo com este nome."))[0]).toBeVisible();
    set("Nome do insumo", "Agulha 25x7 sintética");
    await user.click(form.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Insumo salvo com sucesso.")).toBeInTheDocument();
    const row = (await screen.findByRole("heading", { name: "Agulha 25x7 sintética" })).closest("li")!;
    expect(row).toHaveTextContent("9018.31.19");
    expect(within(row).queryByText("Falta o NCM")).toBeNull();
  });

  it("depois do primeiro movimento, a unidade de controle fica travada, com o motivo", async () => {
    await openTab();
    await selectRecordAction("Alterar", "Ações: Seringa descartável 3 mL sintética");
    const form = await dialog();
    expect(form.getByLabelText("Unidade de controle")).toBeDisabled();
    expect(form.getByText(/não muda depois do primeiro movimento/)).toBeVisible();
  });

  it("quem só lê o catálogo não vê o cadastro", async () => {
    await openTab(getMockSession("gerente"));
    expect(screen.queryByRole("button", { name: "Novo insumo" })).toBeNull();
  });
});

describe("tela Insumos", () => {
  it("mostra saldo, custo médio e valor; o uso baixa o saldo e entra no histórico", async () => {
    const api = mount(<ConsumablesPage />);
    const table = await screen.findByRole("table", { name: "Saldo dos insumos" });
    expect(within(table).getByRole("cell", text("400 unidades"))).toBeInTheDocument();
    expect(table).toHaveTextContent(/R\$\s0,4500/);
    const save = vi.spyOn(api, "recordConsumableOutput");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Registrar uso" }));
    const form = await dialog();
    // Sem nada preenchido, nada sai.
    await user.click(form.getByRole("button", { name: "Confirmar uso" }));
    expect((await form.findAllByText("Preencha ao menos um insumo"))[0]).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    const line = within(form.getByRole("group", { name: /^Seringa descartável/ }));
    fireEvent.change(line.getByLabelText("Quantidade usada"), { target: { value: "30" } });
    await user.click(form.getByRole("button", { name: "Confirmar uso" }));
    expect(await screen.findByText("Uso registrado.")).toBeInTheDocument();
    expect(save.mock.calls[0]![0]).toEqual({
      unitId,
      kind: "consumption",
      reason: null,
      lines: [{ consumableId: SERINGA, quantity: 30 }],
    });
    expect((await balance(SERINGA, api)).onHand).toBe(370);
    const history = within(screen.getByRole("list", { name: "Movimentos dos insumos" }));
    expect(await history.findByText("−30 unidades")).toBeVisible();
    await waitFor(() => expect(screen.getAllByText("370 unidades").length).toBeGreaterThan(0));
  });

  it("a saída maior que o saldo volta com o erro no insumo certo", async () => {
    mount(<ConsumablesPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Registrar perda" }));
    const form = await dialog();
    const luva = within(form.getByRole("group", { name: /^Luva/ }));
    fireEvent.change(luva.getByLabelText("Quantidade perdida"), { target: { value: "500" } });
    await user.click(form.getByRole("button", { name: "Confirmar perda" }));
    expect((await form.findAllByText("Escreva ao menos 3 caracteres"))[0]).toBeVisible();
    fireEvent.change(form.getByLabelText("O que aconteceu"), { target: { value: "Caixa molhada" } });
    await user.click(form.getByRole("button", { name: "Confirmar perda" }));
    await waitFor(() => expect(luva.getByLabelText("Quantidade perdida")).toHaveAttribute("aria-invalid", "true"));
    expect((await balance(LUVA)).onHand).toBe(120);
  });

  it("a contagem aceita zero, deixa em branco o que não foi contado e diz quantos divergiram", async () => {
    const api = mount(<ConsumablesPage />);
    const save = vi.spyOn(api, "countConsumables");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Contar" }));
    const form = await dialog();
    fireEvent.change(within(form.getByRole("group", { name: /^Luva/ })).getByLabelText("Quantidade contada"), {
      target: { value: "0" },
    });
    await user.click(form.getByRole("button", { name: "Confirmar contagem" }));
    expect(await screen.findByText("Contagem registrada. 1 insumo teve diferença.")).toBeInTheDocument();
    expect(save.mock.calls[0]![0].lines).toEqual([{ consumableId: LUVA, counted: 0, expected: 120 }]);
    expect((await balance(LUVA, api)).onHand).toBe(0);
    expect((await balance(SERINGA, api)).onHand).toBe(400);
  });

  it("o saldo inicial só oferece o insumo sem movimento e exige o custo", async () => {
    const api = mount(<ConsumablesPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Saldo inicial" }));
    const form = await dialog();
    expect(form.queryByRole("group", { name: /^Seringa/ })).toBeNull();
    const line = within(form.getByRole("group", { name: /^Caixa de descarte/ }));
    fireEvent.change(line.getByLabelText("Quantidade em estoque"), { target: { value: "6" } });
    fireEvent.change(form.getByLabelText("De onde vem este saldo"), { target: { value: "Contagem de abertura" } });
    await user.click(form.getByRole("button", { name: "Confirmar saldo inicial" }));
    expect((await form.findAllByText("Informe o custo"))[0]).toBeVisible();
    fireEvent.change(line.getByLabelText(/^Custo de cada unidade/), { target: { value: "12,3456" } });
    await user.click(form.getByRole("button", { name: "Confirmar saldo inicial" }));
    expect(await screen.findByText("Saldo inicial registrado.")).toBeInTheDocument();
    expect(await balance(supplyId(703), api)).toMatchObject({ onHand: 6, averageCost: "12.3456", canOpen: false });
  });

  it("o estorno pede o motivo e marca o lançamento", async () => {
    const api = createStockMock(admin());
    await api.recordConsumableOutput({
      unitId,
      kind: "loss",
      reason: "Quebrou",
      lines: [{ consumableId: LUVA, quantity: 5 }],
    });
    mount(<ConsumablesPage />, admin(), api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Estornar Perda · Luva de procedimento M sintética" }));
    const form = await dialog();
    fireEvent.change(form.getByLabelText("Motivo do estorno"), { target: { value: "Lançado em dobro" } });
    await user.click(form.getByRole("button", { name: "Confirmar estorno" }));
    expect(await screen.findByText("Lançamento estornado.")).toBeInTheDocument();
    expect(await screen.findByText("Estornado")).toBeVisible();
    expect((await balance(LUVA, api)).onHand).toBe(120);
  });

  it("o aplicador registra o uso e conta, sem custo, sem estorno", async () => {
    mount(<ConsumablesPage />, getMockSession("aplicador"));
    expect(await screen.findByRole("button", { name: "Contar" })).toBeVisible();
    const table = screen.getByRole("table", { name: "Saldo dos insumos" });
    expect(within(table).queryByRole("columnheader", { name: "Custo médio" })).toBeNull();
    expect(screen.queryByText(/R\$/)).toBeNull();
    await screen.findByRole("list", { name: "Movimentos dos insumos" });
    expect(screen.queryByRole("button", { name: /^Estornar/ })).toBeNull();
  });

  it("sem insumo cadastrado, aponta o catálogo", async () => {
    const store = getSuppliesStore(admin());
    const api = createStockMock(admin());
    store.consumables.length = 0;
    mount(<ConsumablesPage />, admin(), api);
    expect(await screen.findByRole("link", { name: "Cadastrar no catálogo" })).toHaveAttribute(
      "href",
      "/catalogo?aba=insumos",
    );
    expect(screen.queryByRole("button", { name: "Registrar uso" })).toBeNull();
  });
});

describe("nota com insumos", () => {
  const syringe = (gtin: string) =>
    `<det nItem="2"><prod><cProd>SER-3</cProd><cEAN>${gtin}</cEAN><xProd>SERINGA 3ML C/100</xProd><NCM>90183119</NCM><CFOP>5102</CFOP><uCom>CX</uCom><qCom>2.0000</qCom><vProd>90.00</vProd></prod></det>`;
  function file(number: number, gtin = "SEM GTIN") {
    const content = xml(number)
      .replace("</det><total>", `</det>${syringe(gtin)}<total>`)
      .replace("<vNF>300.00</vNF>", "<vNF>390.00</vNF>");
    const f = new File([content], `${number}.xml`, { type: "text/xml" });
    Object.defineProperty(f, "text", { value: async () => content });
    return f;
  }
  const upload = async (...files: File[]) =>
    fireEvent.change(await screen.findByLabelText("Enviar a nota (XML, PDF ou foto)"), { target: { files } });
  const change = (label: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  async function confirm() {
    await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
    await userEvent.setup().click(screen.getByRole("button", { name: "Confirmar recebimento" }));
  }
  const supply = (n = 1) => within(screen.getByRole("group", { name: new RegExp(`^Insumo ${n} —`) }));

  it("vacina e seringa entram juntas; na próxima nota a seringa já vem identificada", async () => {
    const api = mount(<ReceiptFormPage />);
    const save = vi.spyOn(api, "createReceipt");
    const user = userEvent.setup();
    await upload(file(2001), file(2002));
    await screen.findByText(/Pela GTIN/);
    await user.click(screen.getByRole("button", { name: "O item 2 é insumo" }));
    expect(screen.queryByRole("group", { name: /^Item 2 —/ })).toBeNull();
    // A caixa pede o fator: a conta só fecha depois de informar quantas vêm em cada uma.
    expect(supply().getByText("Entram no estoque: a conferir")).toBeVisible();
    expect(supply().getByLabelText("Quantidade na nota")).toHaveValue(2);
    expect(supply().getByLabelText("Produto")).toHaveValue("90,00");
    fireEvent.change(supply().getByLabelText("Insumo"), { target: { value: SERINGA } });
    fireEvent.change(supply().getByLabelText("Quantas vêm em cada uma"), { target: { value: "100" } });
    expect(supply().getByText("Entram no estoque: 200 unidades")).toBeVisible();
    expect(supply().getByText(/Custo do que entra: R\$\s90,00 · Cada: R\$\s0,4500/)).toBeVisible();
    change("Temperatura de chegada (°C)", "5");
    change("Justificativa do recebimento sem pedido", "Urgência sintética");
    await confirm();
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    const sent = save.mock.calls[0]![0];
    expect(sent.items).toHaveLength(1);
    expect(sent.consumables).toEqual([
      expect.objectContaining({
        consumableId: SERINGA,
        invoiceItemNumber: 2,
        supplierCode: "SER-3",
        gtin: null,
        ncm: "90183119",
        cfop: "5102",
        quantity: 2,
        unitsPerPackage: 100,
        refusedQuantity: 0,
        refusalReason: null,
      }),
    ]);
    expect((await balance(SERINGA, api)).onHand).toBe(600);

    // A segunda nota do mesmo fornecedor, na fila.
    await waitFor(() => expect(screen.getByLabelText("Número da nota")).toHaveValue(2002));
    await waitFor(() => expect(supply().getByLabelText("Insumo")).toHaveValue(SERINGA));
    expect(supply().getByText(/Identificado por: Código do fornecedor/)).toBeVisible();
    expect(supply().getByText("Entram no estoque: 200 unidades")).toBeVisible();
    expect(screen.queryByRole("group", { name: /^Item 2 —/ })).toBeNull();
    // O engano tem volta, com o item inteiro da nota.
    await user.click(screen.getByRole("button", { name: "O insumo 1 é vacina" }));
    expect(screen.queryByRole("group", { name: /^Insumo 1 —/ })).toBeNull();
    expect(screen.getByRole("group", { name: /^Item 2 —/ })).toBeVisible();
  });

  it("o GTIN do cadastro reconhece a seringa já na primeira nota", async () => {
    mount(<ReceiptFormPage />);
    await upload(file(2001, "7890000000017"));
    await waitFor(() => expect(supply().getByLabelText("Insumo")).toHaveValue(SERINGA));
    expect(supply().getByText(/Identificado por: GTIN da nota/)).toBeVisible();
    // Só o código do fornecedor lembra o fator da caixa.
    expect(supply().getByLabelText("Quantas vêm em cada uma")).toHaveValue(null);
    expect(screen.getByText(/Revise o cadastro, a quantidade, a recusa ou o custo dos insumos 1/)).toBeVisible();
  });

  it("cadastra o insumo novo sem sair da nota nem confirmar a entrada", async () => {
    const api = mount(<ReceiptFormPage />);
    const save = vi.spyOn(api, "createReceipt");
    const user = userEvent.setup();
    await upload(file(2001));
    await screen.findByText(/Pela GTIN/);
    await user.click(screen.getByRole("button", { name: "O item 2 é insumo" }));
    await user.click(supply().getByRole("button", { name: "Cadastrar insumo novo" }));
    const form = await dialog();
    expect(form.getByLabelText("Nome do insumo")).toHaveValue("SERINGA 3ML C/100");
    expect(form.getByLabelText("NCM")).toHaveValue("90183119");
    fireEvent.change(form.getByLabelText("Categoria"), { target: { value: "application" } });
    fireEvent.change(form.getByLabelText("Unidade de controle"), { target: { value: "unit" } });
    await user.click(form.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("group", { name: "Insumo 1 — SERINGA 3ML C/100" })).toBeVisible();
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByText("Confirme os dados antes de continuar")).toBeNull();
  });

  it("a nota só de insumos dispensa a temperatura; a recusa pede quantidade e motivo", async () => {
    const api = mount(<ReceiptFormPage />);
    const save = vi.spyOn(api, "createReceipt");
    const user = userEvent.setup();
    const base = receipt(3001).invoice;
    await user.click(await screen.findByRole("button", { name: "Adicionar insumo" }));
    expect(screen.queryByRole("group", { name: /^Item 1 —/ })).toBeNull();
    expect(screen.getByText("Nenhuma vacina nesta nota.")).toBeVisible();
    expect(screen.queryByLabelText("Temperatura de chegada (°C)")).toBeNull();
    change("Chave de acesso", base.accessKey);
    change("Número da nota", "3001");
    change("Emissão", "2026-11-13");
    change("Total da nota", "45,00");
    change("CNPJ do emitente", base.issuerCnpj);
    await waitFor(() => expect(screen.getByLabelText("Fornecedor identificado pelo CNPJ")).toHaveValue(supplyId(201)));
    fireEvent.change(supply().getByLabelText("Insumo"), { target: { value: LUVA } });
    fireEvent.change(supply().getByLabelText("Quantidade na nota"), { target: { value: "50" } });
    fireEvent.change(supply().getByLabelText("Produto"), { target: { value: "45,00" } });
    await user.click(supply().getByLabelText("Parte deste insumo foi recusada na porta"));
    await confirm();
    expect((await supply().findAllByText("Informe a quantidade recusada"))[0]).toBeVisible();
    fireEvent.change(supply().getByLabelText("Quantidade recusada"), { target: { value: "10" } });
    await user.click(screen.getByRole("button", { name: "Confirmar recebimento" }));
    expect((await supply().findAllByText("Selecione o motivo da recusa"))[0]).toBeVisible();
    fireEvent.change(supply().getByLabelText("Motivo da recusa"), { target: { value: "damaged" } });
    expect(supply().getByText("Entram no estoque: 40 pares")).toBeVisible();
    expect(supply().getByText(/Custo do que entra: R\$\s36,00/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Confirmar recebimento" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0]).toMatchObject({ items: [], arrivalTemperatureC: null, storageEquipmentId: null });
    expect((await balance(LUVA, api)).onHand).toBe(160);
  });

  it("o detalhe mostra o insumo, o que foi recusado e o custo; sem vacina, não há validade a corrigir", async () => {
    const api = createStockMock(admin());
    const created = await api.createReceipt({
      ...receipt(3002),
      invoice: { ...receipt(3002).invoice, total: "90.00" },
      items: [],
      arrivalTemperatureC: null,
      withoutOrderReason: null,
      consumables: [
        C.StockReceiptConsumableRequestSchema.parse({
          consumableId: SERINGA,
          quantity: 2,
          unitsPerPackage: 100,
          refusedQuantity: 50,
          refusalReason: "damaged",
          costs: { product: "90.00" },
          lotNumber: "ser-1",
        }),
      ],
    });
    mount(<ReceiptPage id={created.id} />, admin(), api);
    const section = (await screen.findByRole("heading", { name: "Insumos da nota" })).closest("section")!;
    expect(section).toHaveTextContent("Entraram 150 unidades · Na nota: 2 com 100 unidades em cada");
    expect(section).toHaveTextContent(/R\$\s67,50 · R\$\s0,4500 cada/);
    expect(section).toHaveTextContent("Recusados na porta: 50 unidades");
    expect(section).toHaveTextContent("Lote SER-1");
    expect(screen.queryByText(/Temperatura de chegada/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Devolver ao fornecedor" })).toBeNull();
  });
});
