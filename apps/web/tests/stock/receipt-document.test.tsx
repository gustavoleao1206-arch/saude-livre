import { StrictMode } from "react";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { createStockMock } from "@/mocks/supplies/stock";
import { MOCK_DANFE_MARKERS } from "@/mocks/supplies/stock-receipts";
import * as nfeReader from "@/lib/nfe/read-nfe-xml";
import * as stockData from "@/features/stock/data";
import { draftFields, ReceiptFormPage } from "@/features/stock/receipt-form";
import { installBrowserMocks } from "../browser-mocks";
import { approvedOrder, key, xml } from "./fixtures";

const routing = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => routing }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  routing.push.mockClear();
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});
const noteLabel = "Enviar a nota (XML, PDF ou foto)";
const noteHelp =
  "Envie o XML da NF-e, o PDF ou a foto da DANFE: o sistema preenche o recebimento. Confira tudo antes de confirmar.";
const session = () => getMockSession("aplicador");
const api = () => createStockMock(session());
function mount(stock = api(), strict = false) {
  vi.spyOn(stockData, "createStockData").mockReturnValue(stock);
  const page = (
    <SessionProvider session={session()}>
      <ReceiptFormPage />
    </SessionProvider>
  );
  return render(strict ? <StrictMode>{page}</StrictMode> : page);
}
function file(content = "%PDF-1.4 DANFE sintética", name = "danfe.pdf", type = "application/pdf") {
  const result = new File([content], name, { type });
  Object.defineProperty(result, "text", { value: async () => content, configurable: true });
  Object.defineProperty(result, "arrayBuffer", { value: async () => new TextEncoder().encode(content).buffer });
  return result;
}
async function upload(document = file()) {
  // O seletor é oculto: simula a entrega do arquivo pelo diálogo nativo.
  fireEvent.change(await screen.findByLabelText(noteLabel), { target: { files: [document] } });
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

it("lê PDF, preenche a nota e só lança o recebimento após a conferência", async () => {
  const stock = api();
  const read = vi.spyOn(stock, "readReceiptDocument");
  const receive = vi.spyOn(stock, "createReceipt");
  mount(stock);
  await upload();
  expect(
    await screen.findByText(
      "Nota lida. Confira a nota, as apresentações, os lotes, as validades e as doses antes de confirmar.",
    ),
  ).toBeVisible();
  const draft = (await read.mock.results[0]!.value) as C.StockReceiptDocumentDraft;
  const item = draft.nfe.items[0]!;
  const product = getSuppliesStore(session()).products.find((p) => p.id === draft.productSuggestions[0]!.productId)!;
  expect(screen.getByLabelText("Chave de acesso")).toHaveValue(draft.nfe.accessKey);
  expect(screen.getByLabelText("Número da nota")).toHaveValue(draft.nfe.number);
  expect(screen.getByLabelText("CNPJ do emitente")).toHaveValue(draft.nfe.issuerCnpj);
  expect(screen.getByLabelText("Emissão")).toHaveValue(draft.nfe.issuedOn);
  expect(screen.getByLabelText("Apresentação")).toHaveValue(product.id);
  expect(screen.getByLabelText("Quantidade comercial")).toHaveValue(2);
  expect(screen.getByLabelText("Número do lote 1")).toHaveValue(item.lots[0]!.lotNumber);
  expect(screen.getByLabelText("Validade do lote 1")).toHaveValue(item.lots[0]!.expiresOn);
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(2 * C.dosesPerCommercialUnit("pack", product));
  expect(receive).not.toHaveBeenCalled();
  await screen.findByRole("option", { name: /Pedido 3 .*100 doses pendentes/ });
  change("Item do pedido (opcional)", approvedOrder().items[0]!.id);
  change("Temperatura de chegada (°C)", "5");
  await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.setup().click(screen.getByRole("button", { name: "Confirmar recebimento" }));
  await waitFor(() => expect(routing.push).toHaveBeenCalledWith(expect.stringMatching(/^\/estoque\/recebimentos\//)));
  expect(receive).toHaveBeenCalledOnce();
  expect(receive.mock.calls[0]![0].installments).toEqual(draft.nfe.installments);
});

it("usa a sugestão por número do item sem GTIN e converte as caixas em doses", async () => {
  const stock = api();
  const draft = await stock.readReceiptDocument(file());
  draft.nfe.items[0]!.gtin = null;
  draft.nfe.items[0]!.itemNumber = 7;
  draft.productSuggestions[0]!.itemNumber = 7;
  vi.spyOn(stock, "readReceiptDocument").mockResolvedValue(draft);
  mount(stock);
  await upload();
  await screen.findByText(/^Nota lida\./);
  const product = getSuppliesStore(session()).products.find((p) => p.id === draft.productSuggestions[0]!.productId)!;
  expect(screen.getByLabelText("Apresentação")).toHaveValue(product.id);
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(2 * C.dosesPerCommercialUnit("pack", product));
});

it("prioriza o GTIN e ignora sugestões de outro item ou fora do catálogo carregado", async () => {
  const draft = (await api().readReceiptDocument(file())).nfe;
  const products = getSuppliesStore(session()).products;
  const matched = products.find((p) => p.gtin === draft.items[0]!.gtin)!;
  const other = products.find((p) => p.id !== matched.id)!;
  const suggestions = [{ itemNumber: 1, productId: other.id }];
  expect(draftFields(draft, products, suggestions).items[0]!.productId).toBe(matched.id);
  draft.items[0]!.gtin = null;
  for (const invalid of [
    [{ itemNumber: 2, productId: matched.id }],
    [{ itemNumber: 1, productId: "ausente" }],
    [{ itemNumber: 1, productId: null }],
  ]) {
    expect(draftFields(draft, products, invalid).items[0]).toMatchObject({ productId: "", lots: [{ doses: 2 }] });
  }
});

it.each([
  [MOCK_DANFE_MARKERS.noAi, "ai_disabled"],
  [MOCK_DANFE_MARKERS.notInvoice, "not_an_invoice"],
] as const)("mostra o aviso de %s sem inventar itens ou emissão", async (marker, warning) => {
  mount();
  await upload(file(marker));
  expect(
    await screen.findByText("Lemos só os dados da nota. Informe os itens, os lotes e as validades."),
  ).toBeVisible();
  expect(screen.getByText(C.DOCUMENT_READING_WARNING_LABELS[warning])).toBeVisible();
  expect(screen.queryByLabelText("Apresentação")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Emissão")).toHaveValue("");
  expect(screen.getByRole("button", { name: "Adicionar item" })).toBeEnabled();
  if (warning === "not_an_invoice") expect(screen.getByLabelText("Chave de acesso")).toHaveValue("");
});

it.each([
  file("planilha", "planilha.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
  file(""),
  new File([new Uint8Array(C.DOCUMENT_READING_MAX_BYTES + 1)], "grande.pdf", { type: "application/pdf" }),
])("recusa $name antes da API com alerta associado e foco no botão", async (invalid) => {
  const stock = api();
  const read = vi.spyOn(stock, "readReceiptDocument");
  const readXml = vi.spyOn(nfeReader, "readNfeFile");
  mount(stock);
  await upload(invalid);
  const button = screen.getByRole("button", { name: noteLabel });
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute("aria-invalid", "true");
  expect(button).toHaveAccessibleDescription(expect.stringContaining(stockData.receiptNoteFileProblem(invalid)!));
  expect(screen.getByRole("alert")).toHaveTextContent(stockData.receiptNoteFileProblem(invalid)!);
  expect(read).not.toHaveBeenCalled();
  expect(readXml).not.toHaveBeenCalled();
  expect(screen.queryByText(/^Arquivo:/)).not.toBeInTheDocument();
});

it("tem botão acessível, ajuda associada e seletor oculto sem forçar câmera", async () => {
  const { container } = mount();
  const button = await screen.findByRole("button", { name: noteLabel });
  const input = screen.getByLabelText(noteLabel);
  expect(button).toBeVisible();
  expect(button).toHaveAccessibleDescription(noteHelp);
  expect(input).not.toBeVisible();
  expect(container.querySelectorAll('input[type="file"]')).toHaveLength(1);
  expect(input).toHaveAttribute("accept", stockData.RECEIPT_NOTE_ACCEPT);
  expect(input).not.toHaveAttribute("capture");
  const open = vi.spyOn(input, "click");
  button.focus();
  await userEvent.setup().keyboard("{Enter}");
  expect(open).toHaveBeenCalledOnce();
});

it("desabilita a leitura com aria-busy enquanto aguarda a API", async () => {
  const stock = api();
  const draft = await stock.readReceiptDocument(file());
  const pending = deferred<C.StockReceiptDocumentDraft>();
  vi.spyOn(stock, "readReceiptDocument").mockReturnValue(pending.promise);
  mount(stock);
  await upload();
  const button = screen.getByRole("button", { name: "Lendo a nota…" });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(screen.queryByText(/^Arquivo:/)).not.toBeInTheDocument();
  expect(screen.getByText("A leitura pode levar até 2 minutos.")).toBeVisible();
  await act(async () => pending.resolve(draft));
  expect(screen.getByRole("button", { name: noteLabel })).toBeEnabled();
  expect(screen.getByText("Arquivo: danfe.pdf")).toBeVisible();
});

it.each(["success", "error"])("ignora resposta antiga da DANFE após o XML (%s)", async (result) => {
  const stock = api();
  const draft = await stock.readReceiptDocument(file());
  const pending = deferred<C.StockReceiptDocumentDraft>();
  vi.spyOn(stock, "readReceiptDocument").mockReturnValue(pending.promise);
  mount(stock);
  await upload();
  // Um evento de seleção já em trânsito também deve invalidar a leitura anterior,
  // mesmo com o botão desabilitado durante a chamada da API.
  fireEvent.change(screen.getByLabelText("Lendo a nota…"), {
    target: { files: [file(xml(1234), "nota.xml", "text/xml")] },
  });
  await screen.findByText(/Dados importados/);
  await act(async () => (result === "success" ? pending.resolve(draft) : pending.reject(new Error("falha antiga"))));
  expect(screen.getByLabelText("Chave de acesso")).toHaveValue(key(1234));
  expect(screen.queryByText(/^Nota lida\./)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: noteLabel })).toHaveAttribute("aria-invalid", "false");
  expect(screen.getByText("Arquivo: nota.xml")).toBeVisible();
  expect(screen.getByLabelText("Doses do lote 1")).toHaveValue(10);
  expect(screen.getByLabelText("Doses do lote 2")).toHaveValue(10);
});

it("a DANFE mais recente prevalece sobre outro documento e XML ainda pendentes", async () => {
  const stock = api();
  const draft = await stock.readReceiptDocument(file());
  const old = deferred<C.StockReceiptDocumentDraft>();
  vi.spyOn(stock, "readReceiptDocument").mockReturnValueOnce(old.promise).mockResolvedValue(draft);
  const oldXml = deferred<string>();
  const xmlFile = file(xml(), "nota.xml", "text/xml");
  // O leitor local fica pendente para simular a troca de origem durante a leitura.
  Object.defineProperty(xmlFile, "text", { value: () => oldXml.promise, configurable: true });
  mount(stock);
  await upload();
  fireEvent.change(screen.getByLabelText("Lendo a nota…"), { target: { files: [xmlFile] } });
  await upload();
  await screen.findByText(/^Nota lida\./);
  await act(async () => {
    old.resolve({ ...draft, nfe: { ...draft.nfe, number: 999 } });
    oldXml.resolve(xml());
  });
  expect(screen.getByLabelText("Número da nota")).toHaveValue(draft.nfe.number);
  expect(screen.getByLabelText("Chave de acesso")).toHaveValue(draft.nfe.accessKey);
});

it.each(["success", "error"])("ignora resposta antiga do XML após o PDF (%s)", async (result) => {
  const stock = api();
  const draft = await stock.readReceiptDocument(file());
  const pendingXml = deferred<string>();
  const pendingPdf = deferred<C.StockReceiptDocumentDraft>();
  const xmlFile = file(xml(1234), "antiga.xml", "text/xml");
  Object.defineProperty(xmlFile, "text", { value: () => pendingXml.promise });
  vi.spyOn(stock, "readReceiptDocument").mockReturnValue(pendingPdf.promise);
  mount(stock);
  await upload(xmlFile);
  await upload(file());
  await act(async () =>
    result === "success" ? pendingXml.resolve(xml(1234)) : pendingXml.reject(new Error("falha antiga")),
  );
  const button = screen.getByRole("button", { name: "Lendo a nota…" });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByText(/Dados importados/)).not.toBeInTheDocument();
  await act(async () => pendingPdf.resolve(draft));
  expect(screen.getByLabelText("Chave de acesso")).toHaveValue(draft.nfe.accessKey);
  expect(screen.getByText("Arquivo: danfe.pdf")).toBeVisible();
});

it("usa o mesmo alerta para XML e PDF e o remove após uma leitura válida", async () => {
  const stock = api();
  vi.spyOn(stock, "readReceiptDocument").mockRejectedValue(
    new ProblemError(problemFromCode("document.file_invalid", { detail: "PDF ilegível." })),
  );
  mount(stock);
  await upload(file("<outro/>", "nota.xml", "text/xml"));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("O XML não é de uma NF-e (falta o grupo infNFe).");
  // O foco vem de um efeito depois do alerta: espera por ele (na CI, a conferência imediata falhava).
  await waitFor(() => expect(screen.getByRole("button", { name: noteLabel })).toHaveFocus());
  await upload();
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("PDF ilegível."));
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("button", { name: noteLabel })).toHaveAccessibleDescription(`${noteHelp} PDF ilegível.`);
  await upload(file(xml(), "nota.xml", "text/xml"));
  await screen.findByText(/Dados importados/);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByText("Arquivo: nota.xml")).toBeVisible();
});

it.each(["document.file_invalid", "validation_failed", "payload_too_large"] as const)(
  "erro %s preserva os campos preenchidos",
  async (code) => {
    const stock = api();
    const problem =
      code === "payload_too_large"
        ? problemFromCode("internal_error", { status: 413, detail: "Arquivo grande demais." })
        : problemFromCode(code, { detail: "Não foi possível ler este documento sintético." });
    vi.spyOn(stock, "readReceiptDocument").mockRejectedValue(new ProblemError(problem));
    mount(stock);
    await upload(file(xml(), "nota.xml", "text/xml"));
    await screen.findByText(/Dados importados/);
    await upload();
    expect(await screen.findByRole("alert")).toHaveTextContent(problem.detail!);
    await waitFor(() => expect(screen.getByRole("button", { name: noteLabel })).toHaveFocus());
    expect(screen.getByLabelText("Chave de acesso")).toHaveValue(key());
    expect(screen.getByLabelText("Número do lote 1")).toHaveValue("TESTE-A");
  },
);

it("consulta o status uma vez, inclusive em StrictMode, e avisa que a IA está desligada", async () => {
  const stock = api();
  const status = vi
    .spyOn(stock, "receiptDocumentStatus")
    .mockResolvedValue({ aiEnabled: false, monthlyLimit: 300, usedThisMonth: 0, estimatedCostUsd: "0.00" });
  mount(stock, true);
  expect(
    await screen.findByText(/A leitura dos itens por IA está desligada: da foto ou do PDF, só a chave da nota\./),
  ).toBeVisible();
  await upload();
  await screen.findByText(/^Nota lida\./);
  expect(status).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: noteLabel })).toHaveAccessibleDescription(
    `${noteHelp} A leitura dos itens por IA está desligada: da foto ou do PDF, só a chave da nota.`,
  );
});

it("falha do status não impede a leitura", async () => {
  const stock = api();
  vi.spyOn(stock, "receiptDocumentStatus").mockRejectedValue(new Error("indisponível"));
  mount(stock);
  await upload();
  expect(await screen.findByText(/^Nota lida\./)).toBeVisible();
});

it("mantém campos obrigatórios vazios, mostra avisos e exige correção antes de receber", async () => {
  const stock = api();
  const draft = await stock.readReceiptDocument(file());
  draft.nfe.accessKey = "";
  draft.nfe.issuedOn = "";
  draft.nfe.items[0]!.lots[0]!.lotNumber = "";
  draft.nfe.items[0]!.lots[0]!.expiresOn = "";
  draft.nfe.warnings = ["Item 1: validade não encontrada."];
  draft.reading.warnings = ["nfe_lots_incomplete"];
  vi.spyOn(stock, "readReceiptDocument").mockResolvedValue(draft);
  const receive = vi.spyOn(stock, "createReceipt");
  mount(stock);
  await upload();
  await screen.findByText(/^Nota lida\./);
  for (const label of ["Chave de acesso", "Emissão", "Número do lote 1", "Validade do lote 1"])
    expect(screen.getByLabelText(label)).toHaveValue("");
  expect(screen.getByText("Item 1: validade não encontrada.")).toBeVisible();
  expect(screen.getByText(C.DOCUMENT_READING_WARNING_LABELS.nfe_lots_incomplete)).toBeVisible();
  change("Temperatura de chegada (°C)", "5");
  await userEvent.setup().click(screen.getByLabelText("Conferi os dados e confirmo esta operação"));
  await userEvent.setup().click(screen.getByRole("button", { name: "Confirmar recebimento" }));
  await waitFor(() => expect(screen.getByLabelText("Validade do lote 1")).toHaveAttribute("aria-invalid", "true"));
  expect(receive).not.toHaveBeenCalled();
});

it("acrescenta os avisos de unidade comercial aos avisos do documento", async () => {
  const stock = api();
  const draft = await stock.readReceiptDocument(file());
  draft.nfe.items[0]!.commercialUnitText = "UN";
  draft.reading.warnings = ["ai_unavailable"];
  vi.spyOn(stock, "readReceiptDocument").mockResolvedValue(draft);
  mount(stock);
  await upload();
  expect(await screen.findByText("A nota usa 'UN': escolha se é frasco, embalagem ou dose")).toBeVisible();
  expect(
    screen.getByText("Unidade comercial não reconhecida: selecione a unidade e confira as doses dos lotes."),
  ).toBeVisible();
  expect(screen.getByText(C.DOCUMENT_READING_WARNING_LABELS.ai_unavailable)).toBeVisible();
});
