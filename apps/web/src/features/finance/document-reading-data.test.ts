import * as C from "@sl/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProblemError } from "@/lib/api/problem";
import {
  createDocumentReadingData,
  documentFileKind,
  DOCUMENT_PHOTO_MAX_BYTES,
  documentFileProblem,
  emptyFinanceDraft,
  financeDraftFromNfe,
  matchSupplier,
  withPaymentCode,
} from "./document-reading-data";

vi.unmock("./document-reading-data");
vi.unmock("@/features/finance/document-reading-data");

const UNIT = "019a0000-0000-7000-8000-000000000001";
const SUPPLIER = "019a0000-0000-7000-8000-000000000003";
const session = { activeUnitId: UNIT } as unknown as C.SessionContext;

/** Boleto sintético válido (banco 341, ciclo novo do fator). */
function boletoBarcode(dueOn: string, cents: number): string {
  const days = (Date.parse(`${dueOn}T00:00:00Z`) - Date.parse("2025-02-22T00:00:00Z")) / 86_400_000;
  const body = `3419${String(1000 + days)}${String(cents).padStart(10, "0")}${"1".repeat(25)}`;
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number(body[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  return `${body.slice(0, 4)}${String(dv === 0 || dv >= 10 ? 1 : dv)}${body.slice(4)}`;
}
const code = C.parsePaymentCode(boletoBarcode("2026-12-20", 15990), "2026-12-03");
if (!code.ok) throw new Error("boleto sintético inválido");

const nfe: C.NfeDraft = {
  accessKey: "2".repeat(44),
  number: 1234,
  series: 1,
  issuedOn: "2026-12-01",
  issuerCnpj: "11222333000181",
  issuerName: "Distribuidora Fictícia Ltda",
  recipientCnpj: "11444777000161",
  total: "300.00",
  items: [],
  installments: [
    { number: "001", dueOn: "2026-12-30", amount: "150.00" },
    { number: "002", dueOn: "2027-01-30", amount: "150.00" },
  ],
  warnings: [],
};

describe("fachada da leitura de documentos (ADR-0037)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("aceita PDF, foto e XML (pelo tipo ou pela extensão) e recusa o resto, o vazio e o grande demais", () => {
    expect(documentFileKind(new File(["x"], "boleto.PDF"))).toEqual({ kind: "api", type: "application/pdf" });
    expect(documentFileKind(new File(["x"], "foto", { type: "image/webp" }))).toEqual({
      kind: "api",
      type: "image/webp",
    });
    expect(documentFileKind(new File(["x"], "nota.xml"))).toEqual({ kind: "nfe_xml" });
    expect(documentFileProblem(new File(["x"], "planilha.xlsx"))).toMatch(/PDF/);
    expect(documentFileProblem(new File([], "vazio.pdf"))).toMatch(/vazio/);
    const bytes = (size: number, name: string) => new File([new Uint8Array(size)], name);
    expect(documentFileProblem(bytes(C.DOCUMENT_READING_MAX_BYTES + 1, "grande.pdf"))).toMatch(/5 MB/);
    // A foto do celular passa de 5 MB: a tela a reduz antes de enviar (ADR-0037).
    expect(documentFileProblem(bytes(C.DOCUMENT_READING_MAX_BYTES + 1, "celular.jpg"))).toBeNull();
    expect(documentFileProblem(bytes(DOCUMENT_PHOTO_MAX_BYTES + 1, "enorme.jpg"))).toMatch(/30 MB/);
    expect(documentFileProblem(new File(["x"], "conta.jpg"))).toBeNull();
  });

  it("o XML da nota vira o rascunho com todas as duplicatas, o total e a emissão, e o fornecedor liga pelo CNPJ", () => {
    const draft = financeDraftFromNfe(nfe);
    expect(draft).toMatchObject({
      reading: { source: "local", kind: "nfe", warnings: ["several_installments"] },
      supplier: { supplierId: null, cnpj: "11222333000181", name: "Distribuidora Fictícia Ltda" },
      documentNumber: "1234",
      description: "Nota fiscal 1234",
      dueOn: "2026-12-30",
      amount: "300.00",
      documentTotal: "300.00",
      series: "1",
      issuedOn: "2026-12-01",
      installments: 2,
      parcels: [
        { dueOn: "2026-12-30", amount: "150.00", paymentCode: null },
        { dueOn: "2027-01-30", amount: "150.00", paymentCode: null },
      ],
    });
    expect(C.FinanceTitleDocumentDraftSchema.parse(draft)).toEqual(draft);
    const linked = matchSupplier(draft, [{ id: SUPPLIER, cnpj: "11222333000181", status: "active" }]);
    expect(linked.supplier?.supplierId).toBe(SUPPLIER);
    const missing = matchSupplier(draft, [{ id: SUPPLIER, cnpj: "11222333000181", status: "inactive" }]);
    expect(missing.reading.warnings).toContain("supplier_not_registered");
  });

  it("o código lido na tela vale mais: valor e vencimento dele, com os avisos, e sai o código inválido", () => {
    const base = {
      ...emptyFinanceDraft({ source: "ai", kind: "other", warnings: ["code_invalid"] }),
      amount: "100.00",
      dueOn: "2026-12-10",
      filled: ["amount", "dueOn"] as C.FinanceDraftField[],
    };
    const draft = withPaymentCode(base, code);
    expect(draft).toMatchObject({
      paymentCode: code.digitableLine,
      amount: "159.90",
      dueOn: "2026-12-20",
      reading: { kind: "boleto", warnings: ["amount_from_code", "due_date_from_code"] },
      filled: ["dueOn", "amount", "paymentCode"],
    });
  });

  it("PDF e foto vão como os próprios bytes, com o tipo, o CSRF e a unidade; o XML não sai do navegador", async () => {
    const seen: Request[] = [];
    const draft = { ...emptyFinanceDraft({ source: "local", kind: "boleto", warnings: [] }), paymentCode: null };
    vi.stubGlobal("fetch", async (input: Request) => {
      seen.push(input.clone());
      return Response.json(draft);
    });
    const data = createDocumentReadingData(session);
    const pdf = new File([new TextEncoder().encode("%PDF-1.4 fictício")], "conta.pdf", { type: "application/pdf" });
    expect(await data.read(pdf)).toEqual(draft);
    const request = seen[0]!;
    expect(request.method).toBe("POST");
    expect(new URL(request.url).pathname).toBe("/api/v1/finance/titles/read-document");
    expect(request.headers.get("content-type")).toBe("application/pdf");
    expect(request.headers.get("x-sl-requested-with")).toBe("fetch");
    expect(request.headers.get("x-unit-id")).toBe(UNIT);
    expect(new TextDecoder().decode(await request.arrayBuffer())).toBe("%PDF-1.4 fictício");

    await expect(data.read(new File(["<nada/>"], "nota.xml"))).rejects.toBeInstanceOf(ProblemError);
    await expect(data.read(new File(["x"], "planilha.xlsx"))).rejects.toMatchObject({
      problem: { code: "document.file_invalid" },
    });
    expect(seen).toHaveLength(1);
  });
});
