// (ADR-0037, etapa 2) A leitura da DANFE pela foto ou pelo PDF na fachada do estoque: o arquivo vai como os próprios
// bytes, o que não é aceito é recusado antes da rede, a chave lida na foto vale mais e a API fictícia devolve um
// rascunho que o recebimento aceita.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import {
  createStockData,
  RECEIPT_DOCUMENT_ACCEPT,
  RECEIPT_NOTE_ACCEPT,
  receiptDocumentFileProblem,
  receiptDocumentFileType,
  receiptDocumentMessages,
  receiptNoteFileKind,
  receiptNoteFileProblem,
  withAccessKey,
} from "@/features/stock/data";
import { getMockSession } from "@/mocks/session";
import { createStockMock } from "@/mocks/supplies/stock";
import { MOCK_DANFE_MARKERS } from "@/mocks/supplies/stock-receipts";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";

vi.unmock("@/features/stock/data");

const session = getMockSession("gerente");
const SUPPLIER_CNPJ = "11444777000161";
const keyOf = (number: number, yymm = "2611", cnpj = SUPPLIER_CNPJ) => {
  const first43 = `27${yymm}${cnpj}55001${String(number).padStart(9, "0")}112345678`;
  const key = first43 + String(C.nfeAccessKeyCheckDigit(first43));
  const parsed = C.readNfeAccessKey(key);
  if (!parsed.ok) throw new Error("chave sintética inválida");
  return parsed;
};

const draft = (
  nfe: Partial<C.NfeDraft> = {},
  warnings: C.DocumentReadingWarning[] = [],
): C.StockReceiptDocumentDraft => ({
  reading: { source: "ai", kind: "other", warnings },
  nfe: {
    accessKey: "",
    number: 0,
    series: 0,
    issuedOn: "",
    issuerCnpj: "",
    issuerName: "",
    recipientCnpj: "11222333000181",
    total: "0.00",
    items: [],
    installments: [],
    warnings: [],
    ...nfe,
  },
  productSuggestions: [],
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetSuppliesStore();
});

describe("leitura da DANFE no recebimento (fachada)", () => {
  it("aceita PDF e foto (pelo tipo ou pela extensão) e recusa o XML, o vazio e o grande demais", () => {
    expect(RECEIPT_DOCUMENT_ACCEPT).not.toContain("xml");
    expect(receiptDocumentFileType(new File(["x"], "nota.PDF"))).toBe("application/pdf");
    expect(receiptDocumentFileType(new File(["x"], "foto", { type: "image/webp" }))).toBe("image/webp");
    expect(receiptDocumentFileType(new File(["x"], "nota.xml", { type: "text/xml" }))).toBeNull();
    expect(receiptDocumentFileProblem(new File(["x"], "foto.jpg"))).toBeNull();
    expect(receiptDocumentFileProblem(new File([""], "foto.jpg"))).toMatch(/vazio/);
    expect(receiptDocumentFileProblem(new File(["<nfeProc/>"], "nota.xml"))).toMatch(/XML/);
    const big = new File([new Uint8Array(C.DOCUMENT_READING_MAX_BYTES + 1)], "nota.pdf");
    expect(receiptDocumentFileProblem(big)).toMatch(/5 MB/);
  });

  it('o botão "Enviar a nota" aceita o XML, o PDF e a foto, e diz para onde cada um vai', () => {
    for (const accepted of [".xml", ".pdf", ".jpg", "image/webp"]) expect(RECEIPT_NOTE_ACCEPT).toContain(accepted);
    expect(receiptNoteFileKind(new File(["<nfeProc/>"], "nota.XML"))).toBe("xml");
    expect(receiptNoteFileKind(new File(["<nfeProc/>"], "nota", { type: "application/xml" }))).toBe("xml");
    expect(receiptNoteFileKind(new File(["x"], "nota.pdf"))).toBe("document");
    expect(receiptNoteFileKind(new File(["x"], "foto", { type: "image/jpeg" }))).toBe("document");
    expect(receiptNoteFileKind(new File(["x"], "planilha.xlsx"))).toBeNull();
    expect(receiptNoteFileProblem(new File(["x"], "planilha.xlsx"))).toMatch(/XML, o PDF ou a foto/);
    expect(receiptNoteFileProblem(new File(["<nfeProc/>"], "nota.xml"))).toBeNull();
    expect(receiptNoteFileProblem(new File([""], "nota.xml"))).toMatch(/vazio/);
    expect(receiptNoteFileProblem(new File(["x"], "foto.png"))).toBeNull();
    const big = new File([new Uint8Array(C.DOCUMENT_READING_MAX_BYTES + 1)], "foto.jpg");
    expect(receiptNoteFileProblem(big)).toMatch(/5 MB/);
  });

  it("o PDF vai como os próprios bytes, com o tipo, o CSRF e a unidade; o arquivo não aceito nem sai do navegador", async () => {
    const seen: Request[] = [];
    const answer = draft();
    vi.stubGlobal("fetch", async (input: Request) => {
      seen.push(input.clone());
      return Response.json(answer);
    });
    const data = createStockData(session);
    const pdf = new File([new TextEncoder().encode("%PDF-1.4 sintético")], "danfe.pdf", { type: "application/pdf" });
    expect(await data.readReceiptDocument(pdf)).toEqual(answer);
    const request = seen[0]!;
    expect(request.method).toBe("POST");
    expect(new URL(request.url).pathname).toBe("/api/v1/stock/receipts/read-document");
    expect(request.headers.get("content-type")).toBe("application/pdf");
    expect(request.headers.get(C.CSRF_HEADER)).toBe(C.CSRF_HEADER_VALUE);
    expect(request.headers.get(C.UNIT_HEADER)).toBe(session.activeUnitId);
    expect(new TextDecoder().decode(await request.arrayBuffer())).toBe("%PDF-1.4 sintético");

    await expect(data.readReceiptDocument(new File(["<nfeProc/>"], "nota.xml"))).rejects.toMatchObject({
      problem: { code: "document.file_invalid" },
    });
    expect(seen).toHaveLength(1);
  });

  it("a chave lida na foto vale mais: número, série e emitente dela, sem o aviso de chave ausente", () => {
    const key = keyOf(2002);
    const read = draft(
      { number: 999, series: 1, issuerCnpj: "45723174000110", issuerName: "Outro", issuedOn: "2026-10-30" },
      ["nfe_key_missing", "nfe_lots_incomplete"],
    );
    const fixed = withAccessKey(read, key);
    expect(fixed.reading).toEqual({
      source: "ai",
      kind: "nfe",
      warnings: ["nfe_fields_from_key", "nfe_lots_incomplete"],
    });
    expect(fixed.nfe).toMatchObject({
      accessKey: key.key,
      number: 2002,
      series: 1,
      issuerCnpj: SUPPLIER_CNPJ,
      issuerName: "",
      issuedOn: "",
    });
    expect(fixed.nfe.warnings).toEqual(["A data de emissão lida não confere com a chave de acesso: digite-a."]);
    // A mesma chave: nada muda. Nada lido: sem o aviso de divergência.
    expect(withAccessKey(fixed, key)).toBe(fixed);
    expect(withAccessKey(draft({}, ["nfe_key_missing"]), key).reading.warnings).toEqual([]);
    expect(receiptDocumentMessages(fixed)).toEqual([
      C.DOCUMENT_READING_WARNING_LABELS.nfe_fields_from_key,
      C.DOCUMENT_READING_WARNING_LABELS.nfe_lots_incomplete,
      "A data de emissão lida não confere com a chave de acesso: digite-a.",
    ]);
  });

  it("API fictícia: o rascunho do pedido pendente vira o recebimento; os marcadores simulam a IA desligada e o que não é nota", async () => {
    suppliesMockControls.latencyMs = 0;
    const stock = createStockMock(session);
    const read = await stock.readReceiptDocument(new File(["%PDF-1.4 danfe sintética"], "danfe.pdf"));
    expect(read.reading).toEqual({ source: "ai", kind: "nfe", warnings: [] });
    expect(C.readNfeAccessKey(read.nfe.accessKey).ok).toBe(true);
    expect(read.nfe.items).toHaveLength(1);
    expect(read.productSuggestions[0]!.productId).toBeTruthy();
    const item = read.nfe.items[0]!;
    const receipt = await stock.createReceipt({
      unitId: session.activeUnitId,
      supplierId: (await stock.receiptOptions({ unitId: session.activeUnitId, issuerCnpj: read.nfe.issuerCnpj }))
        .supplier!.id,
      invoice: {
        accessKey: read.nfe.accessKey,
        number: read.nfe.number,
        series: read.nfe.series,
        issuedOn: read.nfe.issuedOn,
        issuerCnpj: read.nfe.issuerCnpj,
        recipientCnpj: read.nfe.recipientCnpj,
        total: read.nfe.total,
      },
      arrivalTemperatureC: 5,
      withoutOrderReason: "Leitura da DANFE sintética",
      items: [
        {
          productId: read.productSuggestions[0]!.productId!,
          commercialUnit: "pack",
          quantity: Number(item.quantity),
          costs: { product: item.productValue },
          lots: item.lots.map((l) => ({
            lotNumber: l.lotNumber,
            expiresOn: l.expiresOn,
            doses: Number(l.quantity) * 10,
          })),
        },
      ],
    });
    expect(receipt.invoice.accessKey).toBe(read.nfe.accessKey);
    // O próximo arquivo é outra nota (número novo).
    expect((await stock.readReceiptDocument(new File(["%PDF-1.4"], "outra.pdf"))).nfe.number).toBe(read.nfe.number + 1);

    const noAi = await stock.readReceiptDocument(new File([`%PDF-1.4 ${MOCK_DANFE_MARKERS.noAi}`], "danfe.pdf"));
    expect(noAi.reading.warnings).toEqual(["ai_disabled", "nfe_items_missing"]);
    expect(noAi.nfe.items).toEqual([]);
    const other = await stock.readReceiptDocument(new File([MOCK_DANFE_MARKERS.notInvoice], "boleto.png"));
    expect(other.reading.warnings).toContain("not_an_invoice");
    await expect(stock.readReceiptDocument(new File(["x"], "planilha.xlsx"))).rejects.toMatchObject({
      problem: { code: "document.file_invalid" },
    });
    expect(await stock.receiptDocumentStatus()).toMatchObject({ aiEnabled: true });
  });
});
