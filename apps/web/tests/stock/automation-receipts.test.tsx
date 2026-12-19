import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionProvider } from "@/lib/session/session-provider";
import type * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { ReceiptFormPage } from "@/features/stock/receipt-form";
import { ReceiptPage } from "@/features/stock/receipts";
import * as data from "@/features/stock/data";
import { getMockSession } from "@/mocks/session";
import { createStockMock } from "@/mocks/supplies/stock";
import { resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { admin, receipt, xml } from "./fixtures";
import { installBrowserMocks } from "../browser-mocks";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
function file(number = 1234, transform = (s: string) => s) {
  const content = transform(xml(number));
  const f = new File([content], `${number}.xml`, { type: "text/xml" });
  Object.defineProperty(f, "text", { value: async () => content });
  return f;
}
function mount(api = createStockMock(admin())) {
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  render(
    <SessionProvider session={admin()}>
      <ReceiptFormPage />
    </SessionProvider>,
  );
  return api;
}
async function upload(files: File[]) {
  fireEvent.change(await screen.findByLabelText("Enviar a nota (XML, PDF ou foto)"), { target: { files } });
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function scan(code: string) {
  change("Código do frasco ou da caixa", code);
  fireEvent.keyDown(screen.getByLabelText("Código do frasco ou da caixa"), { key: "Enter" });
}
async function confirm() {
  change("Temperatura de chegada (°C)", "5");
  change("Justificativa do recebimento sem pedido", "Conferência sintética sem pedido");
  await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.setup().click(screen.getByRole("button", { name: "Confirmar recebimento" }));
}
it("o aplicador confere o XML sem acessar os custos gerenciais no formulário, lançamento e histórico", async () => {
  const session = getMockSession("aplicador");
  const api = createStockMock(session);
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  render(
    <SessionProvider session={session}>
      <ReceiptFormPage />
    </SessionProvider>,
  );
  await upload([file(2001)]);
  await screen.findByText(/Pela GTIN/);
  expect(screen.getByLabelText("Número da nota")).toHaveValue(2001);
  expect(screen.queryByText(/Custo de aquisição|Custo por dose|Variação sobre o pedido/)).not.toBeInTheDocument();
  const created = await api.createReceipt(receipt(2002));
  expect(created.invoice.total).toBeNull();
  expect((await api.receipt(created.id)).items[0]).toMatchObject({
    acquisitionCost: null,
    unitCostPerDose: null,
    priceVariancePercent: null,
    doses: 20,
  });
  expect(
    (await api.receipts({ unitId: created.unitId })).items.find((row) => row.id === created.id)?.invoiceTotal,
  ).toBeNull();
  expect((await createStockMock(admin()).receipt(created.id)).invoice.total).toBe("300.00");
});

it("dois XML avançam na fila após confirmação, sem lançar o segundo; repetido é identificado", async () => {
  const api = mount(),
    save = vi.spyOn(api, "createReceipt");
  await upload([file(2001), file(2002), file(2002)]);
  expect(await screen.findByText("Repetida na fila")).toBeVisible();
  await screen.findByText(/Pela GTIN/);
  expect(screen.getByLabelText("Número da nota")).toHaveValue(2001);
  await confirm();
  await waitFor(() => expect(screen.getByLabelText("Número da nota")).toHaveValue(2002));
  expect(save).toHaveBeenCalledOnce();
  expect(screen.getByText("Lançada")).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver recebimento" })).toHaveAttribute(
    "href",
    expect.stringMatching(/recebimentos\//),
  );
  expect(screen.getByLabelText("Conferi os dados e confirmo esta operação")).not.toBeChecked();
  await screen.findByText(/Pela GTIN/);
  await confirm();
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("0 notas ainda não lançadas")).toBeVisible();
});
it("a nota com dois itens mostra os dois, com os lotes de cada um", async () => {
  mount();
  const second = `<det nItem="2"><prod><cEAN>SEM GTIN</cEAN><xProd>Outra vacina sintética</xProd><uCom>CX</uCom><qCom>1.0000</qCom><vProd>0.00</vProd><rastro><nLote>TESTE-C</nLote><qLote>1.000</qLote><dVal>2027-09-30</dVal></rastro></prod></det>`;
  await upload([file(2001, (s) => s.replace("</det><total>", `</det>${second}<total>`)), file(2002)]);
  await screen.findByText(/Pela GTIN/);
  expect(screen.getByRole("group", { name: /^Item 1 —/ })).toBeVisible();
  const added = within(screen.getByRole("group", { name: /^Item 2 —/ }));
  expect(added.getByText(/Item 2 da nota · Outra vacina sintética/)).toBeVisible();
  expect(added.getByLabelText("Número do lote 1")).toHaveValue("TESTE-C");
  // A nota seguinte da fila volta a um item só.
  const user = userEvent.setup();
  await user.click(screen.getAllByRole("button", { name: "Tirar da fila" })[0]!);
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmar" }));
  await waitFor(() => expect(screen.getByLabelText("Número da nota")).toHaveValue(2002));
  expect(screen.queryByRole("group", { name: /^Item 2 —/ })).toBeNull();
});
it("guarda o XML na API e liga cada item ao da nota", async () => {
  const api = mount(),
    save = vi.spyOn(api, "createReceipt"),
    store = vi.spyOn(api, "storeNfe");
  await upload([file(2001)]);
  await screen.findByText(/Pela GTIN/);
  expect(store).toHaveBeenCalledOnce();
  expect(screen.queryByText(/O XML não foi guardado/)).not.toBeInTheDocument();
  await confirm();
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].items[0]!.invoiceItemNumber).toBe(1);
  expect((await save.mock.results[0]!.value).xmlStored).toBe(true);
});
it("sem conseguir guardar o XML, avisa o motivo e o recebimento segue", async () => {
  const api = mount(),
    save = vi.spyOn(api, "createReceipt");
  await upload([file(2001, (s) => s.replace("<cStat>100</cStat>", "<cStat>110</cStat>"))]);
  expect(await screen.findByText(/O XML não foi guardado: O XML não traz a autorização da SEFAZ/)).toBeVisible();
  await screen.findByText(/Pela GTIN/);
  await confirm();
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect((await save.mock.results[0]!.value).xmlStored).toBe(false);
});
/** A API com a unidade numa Filial, ou com a nota emitida por um CNPJ da rede. */
function withOptions(patch: Partial<C.StockReceiptOptions>) {
  const api = createStockMock(admin());
  const options = api.receiptOptions.bind(api);
  vi.spyOn(api, "receiptOptions").mockImplementation(async (query) => ({ ...(await options(query)), ...patch }));
  return mount(api);
}
it("compra na Filial: avisa que as compras entram pela Matriz e envia o motivo", async () => {
  const api = withOptions({ branchPurchase: { headOfficeUnit: "Matriz fictícia" } }),
    save = vi.spyOn(api, "createReceipt");
  save.mockRejectedValueOnce(new ProblemError(problemFromCode("stock.receipt_branch_reason_required")));
  await upload([file(2001)]);
  expect(await screen.findByText(/As compras entram pela Matriz \(Matriz fictícia\)/)).toBeVisible();
  await screen.findByText(/Pela GTIN/);
  await confirm();
  expect((await screen.findAllByText(/Explique por que esta nota entra na Filial/)).length).toBeGreaterThan(0);
  change("Motivo da compra na Filial", "Urgência da campanha");
  await userEvent.setup().click(screen.getByRole("button", { name: "Confirmar recebimento" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1]![0].branchReason).toBe("Urgência da campanha");
});
it("nota de um CNPJ da rede: manda receber em Transferências", async () => {
  withOptions({ supplier: null, orderItems: [], ownNote: true });
  await upload([file(2001)]);
  expect(await screen.findByRole("link", { name: "Receba as doses em Transferências" })).toHaveAttribute(
    "href",
    "/estoque/transferencias",
  );
  expect(screen.queryByText(/Fornecedor não cadastrado/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Motivo da compra na Filial")).not.toBeInTheDocument();
});
it("o recebimento sem o XML aceita o arquivo depois, só o da própria nota", async () => {
  const api = createStockMock(admin());
  const created = await api.createReceipt(receipt(2003));
  vi.spyOn(data, "createStockData").mockReturnValue(api);
  render(
    <SessionProvider session={admin()}>
      <ReceiptPage id={created.id} />
    </SessionProvider>,
  );
  const input = await screen.findByLabelText("Enviar o XML da nota");
  fireEvent.change(input, { target: { files: [file(2004)] } });
  expect(await screen.findByText("O arquivo enviado é da nota 2004, e não desta.")).toBeVisible();
  fireEvent.change(input, { target: { files: [file(2003)] } });
  expect(await screen.findByText("XML da nota guardado.")).toBeVisible();
  expect(screen.queryByLabelText("Enviar o XML da nota")).not.toBeInTheDocument();
});
it("usa vínculo do fornecedor e envia campos fiscais e retenção", async () => {
  const api = createStockMock(admin()),
    learned = receipt(2000);
  learned.items[0]!.supplierCode = "VAC-101";
  await api.createReceipt(learned);
  mount(api);
  const save = vi.spyOn(api, "createReceipt");
  await upload([
    file(2001, (s) => s.replace("<cEAN>", "<cProd>VAC-101</cProd><NCM>30022019</NCM><CFOP>5102</CFOP><cEAN>")),
  ]);
  expect(await screen.findByText(/Pela Código do fornecedor/)).toBeVisible();
  expect(screen.getByLabelText("Apresentação")).toHaveValue(supplyId(101));
  await userEvent.setup().click(screen.getAllByLabelText("Reter este lote na conferência")[0]!);
  change("Motivo da retenção", "Embalagem danificada");
  await confirm();
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].items[0]).toMatchObject({
    supplierCode: "VAC-101",
    gtin: "7891234567895",
    ncm: "30022019",
    cfop: "5102",
    lots: [
      expect.objectContaining({ holdReason: "Embalagem danificada" }),
      expect.objectContaining({ holdReason: null }),
    ],
  });
});
it("conflito mostra as duas opções e não escolhe", async () => {
  const api = createStockMock(admin()),
    learned = receipt(2000);
  learned.items[0]!.supplierCode = "VAC-102";
  await api.createReceipt(learned);
  mount(api);
  await upload([
    file(2001, (s) =>
      s.replace(
        "<cEAN>7891234567895</cEAN>",
        "<cProd>VAC-102</cProd><med><cProdANVISA>1234567890121</cProdANVISA></med>",
      ),
    ),
  ]);
  expect(await screen.findByText(/O código VAC-102 deste fornecedor/)).toBeVisible();
  expect(screen.getByLabelText("Apresentação")).toHaveValue("");
  const option1 = screen.getByRole("button", { name: /Apresentação sintética 1 ·/i });
  expect(screen.getByRole("button", { name: /Apresentação sintética 2 ·/i })).toBeVisible();
  fireEvent.click(option1);
  expect(screen.getByLabelText("Apresentação")).toHaveValue(supplyId(101));
  expect(screen.getByText(/Ao lançar, o código VAC-102/)).toBeVisible();
});
it("nome sugere sem seleção automática e falha de casamento mantém GTIN local", async () => {
  const api = mount();
  await upload([
    file(2001, (s) => s.replace("7891234567895", "SEM GTIN").replace("Vacina sintética", "Apresentação Sintética 3")),
  ]);
  expect(await screen.findByText("Sugestões pelo nome")).toBeVisible();
  expect(screen.getByLabelText("Apresentação")).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: /Apresentação sintética 2 ·/i }));
  expect(screen.getByLabelText("Apresentação")).toHaveValue(supplyId(102));
  vi.spyOn(api, "matchReceiptItems").mockRejectedValue(new Error("indisponível"));
  await upload([file(2002)]);
  fireEvent.click(await screen.findByRole("button", { name: "Conferir nota 2002" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirmar" }));
  await waitFor(() => expect(screen.getByLabelText("Apresentação")).toHaveValue(supplyId(101)));
});
it("conferência marca lote, avisa divergência de validade e lote fora da nota", async () => {
  mount();
  await upload([file()]);
  await screen.findByText(/Pela GTIN/);
  fireEvent.click(screen.getByRole("button", { name: "Conferir com o leitor" }));
  scan("(01)07891234567895(17)270630(10) teste-a ");
  expect(screen.getByText("Conferido pelo leitor")).toBeVisible();
  scan("(10)TESTE-A(17)281231");
  expect(screen.getByText("A validade do código (31/12/2028) é diferente da nota (30/06/2027)")).toBeVisible();
  // Ajuste do Claude: a validade divergente desfaz a marca de conferido.
  expect(screen.queryByText("Conferido pelo leitor")).not.toBeInTheDocument();
  scan("(10)FORA");
  expect(screen.getByText("O lote FORA não está na nota deste item")).toBeVisible();
  scan("(01)07891000315507(10)TESTE-A");
  expect(screen.getByText("O código é de outra apresentação")).toBeVisible();
});
it("nota já lançada fica identificada na fila e não é lançada novamente", async () => {
  const api = createStockMock(admin());
  const existing = await api.createReceipt(receipt(2001));
  mount(api);
  const save = vi.spyOn(api, "createReceipt");
  await upload([file(2001), file(2002)]);
  expect(await screen.findByText("Já lançada")).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver recebimento" })).toHaveAttribute(
    "href",
    `/estoque/recebimentos/${existing.id}`,
  );
  await waitFor(() => expect(screen.getByLabelText("Número da nota")).toHaveValue(2002));
  expect(save).not.toHaveBeenCalled();
  await screen.findByText(/Pela GTIN/);
  await confirm();
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0]![0].invoice.number).toBe(2002);
});
it("troca de nota pede confirmação das mudanças e mantém fila só em memória", async () => {
  mount();
  await upload([file(2001), file(2002)]);
  await screen.findByText(/Pela GTIN/);
  change("Temperatura de chegada (°C)", "5");
  fireEvent.click(screen.getByRole("button", { name: "Conferir nota 2002" }));
  expect(await screen.findByRole("dialog", { name: "Trocar nota da conferência" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Voltar à conferência" }));
  expect(screen.getByLabelText("Número da nota")).toHaveValue(2001);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("2001.xml");
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
});
it("não confirma retenção sem motivo e não recebe enquanto identifica produtos", async () => {
  const api = createStockMock(admin());
  let resolve!: (r: Awaited<ReturnType<typeof api.matchReceiptItems>>) => void;
  const matching = vi.spyOn(api, "matchReceiptItems").mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  mount(api);
  const save = vi.spyOn(api, "createReceipt");
  await upload([file(2001)]);
  await waitFor(() => expect(matching).toHaveBeenCalledOnce());
  expect(screen.getByRole("button", { name: "Confirmar recebimento" })).toBeDisabled();
  resolve({
    items: [
      {
        productId: supplyId(101),
        commercialUnit: null,
        matchedBy: "gtin",
        conflict: false,
        suggestions: [],
        consumable: null,
      },
    ],
  });
  await screen.findByText(/Pela GTIN/);
  await userEvent.setup().click(screen.getAllByLabelText("Reter este lote na conferência")[0]!);
  await confirm();
  expect(await screen.findByText("Informe o motivo da retenção com 3 a 300 caracteres")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
});

it("retoma a conferência incompleta na fila sem herdar confirmação nem movimentar o estoque", async () => {
  const api = mount();
  const save = vi.spyOn(api, "createReceipt");
  await upload([file(2001), file(2002)]);
  await screen.findByText(/Pela GTIN/);
  change("Temperatura de chegada (°C)", "4");
  change("Doses do lote 1", "7");
  fireEvent.click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  expect(screen.getByText(/Faltam 3 doses/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Conferir nota 2002" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirmar" }));
  await waitFor(() => expect(screen.getByLabelText("Número da nota")).toHaveValue(2002));
  await screen.findByText(/Pela GTIN/);
  fireEvent.click(screen.getByRole("button", { name: "Retomar nota 2001" }));
  const modal = screen.queryByRole("button", { name: "Confirmar" });
  if (modal) fireEvent.click(modal);
  await screen.findByText(/Conferência retomada/);
  await waitFor(() => expect(screen.getByLabelText("Temperatura de chegada (°C)")).toBeEnabled());
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(7);
  expect(screen.getByLabelText("Temperatura de chegada (°C)")).toHaveValue(4);
  expect(screen.getByLabelText("Conferi os dados e confirmo esta operação")).not.toBeChecked();
  expect(save).not.toHaveBeenCalled();
});

it("sem apresentação cadastrada não presume fator e converte os lotes só depois da escolha", async () => {
  mount();
  await upload([file(2201, (note) => note.replace("7891234567895", "SEM GTIN"))]);
  await screen.findByText(/Apresentação pendente/);
  await waitFor(() => expect(screen.getByLabelText("Apresentação")).toBeEnabled());
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(null);
  change("Apresentação", supplyId(101));
  fireEvent.click(await screen.findByRole("button", { name: "Aplicar quantidades da nota aos lotes" }));
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(10);
  expect(screen.getByLabelText("Doses do lote 2")).toHaveValue(10);
  expect(screen.getByText(/20 de 20 doses distribuídas/)).toBeVisible();
});

it("mostra aviso de reserva pendente e permite abrir a nota recebida sem refazer a entrada", async () => {
  const api = mount();
  const create = api.createReceipt.bind(api);
  const save = vi.spyOn(api, "createReceipt").mockImplementation(async (input) => ({
    ...(await create(input)),
    reservationSyncPending: true,
  }));
  await upload([file(2400)]);
  await screen.findByText(/Pela GTIN/);
  await confirm();
  expect(await screen.findByText(/A agenda tentará reservar as doses/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Ver recebimento" })).toBeVisible();
  expect(save).toHaveBeenCalledOnce();
});

it("uma entrada feita em outra tela após a prévia devolve acesso à nota já lançada", async () => {
  const api = mount();
  await upload([file(2500)]);
  await screen.findByText(/Pela GTIN/);
  const existing = await api.createReceipt(receipt(2500));
  const save = vi.spyOn(api, "createReceipt");
  await confirm();
  expect(await screen.findByText("Já lançada")).toBeVisible();
  expect(save).toHaveBeenCalledOnce();
  expect(screen.getByRole("link", { name: "Ver recebimento" })).toHaveAttribute(
    "href",
    `/estoque/recebimentos/${existing.id}`,
  );
});
