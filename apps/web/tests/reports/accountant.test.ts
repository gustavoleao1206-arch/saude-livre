import { describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { accountantFile } from "@/features/reports/accountant-file";
import { accountantGroups, accountantLines, type PurchaseNote } from "@/features/reports/accountant-lines";
import { cellsOf, unzip } from "./unzip";

const CNPJ = "11222333000181";
const OTHER_CNPJ = "12ABC34501DE35";
const keyOf = (number: number) => {
  const first = `2726111144477700016155001${String(number).padStart(9, "0")}100001234`;
  return first + String(C.nfeAccessKeyCheckDigit(first));
};
const item = (n: number, over: Partial<C.NfeDraftItem> & { lot?: string; expiresOn?: string } = {}) => {
  const { lot, expiresOn = "2027-06-30", ...rest } = over;
  return {
    itemNumber: n,
    gtin: null,
    supplierCode: null,
    ncm: "30024120",
    cfop: "5102",
    description: `Vacina fictícia ${String(n)}`,
    anvisaCode: null,
    commercialUnitText: "CX",
    quantity: "1.0000",
    unitPrice: "100.00",
    productValue: "100.00",
    discount: "0.00",
    freight: "0.00",
    insurance: "0.00",
    other: "0.00",
    ipi: "0.00",
    icmsSt: "0.00",
    pisCst: "06",
    cofinsCst: "06",
    lots: lot ? [{ lotNumber: lot, quantity: "1", manufacturedOn: null, expiresOn }] : [],
    ...rest,
  } satisfies C.NfeDraftItem;
};
const note = (number: number, items: C.NfeDraftItem[], over: Partial<PurchaseNote> = {}): PurchaseNote => ({
  accessKey: keyOf(number),
  number,
  series: 1,
  issuedOn: "2026-11-10",
  issuerCnpj: "11444777000161",
  issuerName: "Distribuidora fictícia",
  recipientCnpj: CNPJ,
  total: "100.00",
  items,
  installments: [],
  warnings: [],
  ...over,
});
const row = (key: string, values: Record<string, C.ReportCell>) => ({
  key,
  values: {
    unit: "Unidade fictícia",
    vaccine: "Vacina fictícia",
    lot: "L1",
    expiresOn: "2027-06-30",
    product: "Vacina fictícia 1 dose",
    manufacturer: "Laboratório fictício",
    cnpj: C.formatCnpj(CNPJ),
    origin: "Nota de entrada",
    ncm: null,
    supplier: null,
    invoices: null,
    invoiceKeys: null,
    onHand: 2,
    unitCost: "50.00",
    cost: "100.00",
    ...values,
  },
});
const table = (rows: ReturnType<typeof row>[]): C.ReportTable =>
  C.ReportTableSchema.parse({
    code: "stock-position",
    title: C.REPORT_CATALOG["stock-position"].title,
    generatedAt: "2026-12-31T23:00:00.000Z",
    query: {
      unitIds: ["70000000-0000-4000-8000-000000000001"],
      from: "2026-12-31",
      to: "2026-12-31",
      groupBy: "lot",
      compare: "none",
      vaccineId: null,
      packageId: null,
      lossReason: null,
      comparedFrom: null,
      comparedTo: null,
    },
    units: [{ id: "70000000-0000-4000-8000-000000000001", name: "Unidade fictícia" }],
    columns: C.reportColumns("stock-position", "lot", "none"),
    rows,
    totals: null,
    notes: ["Observação da API"],
    truncated: false,
  });
const only = (values: Record<string, C.ReportCell>, notes: PurchaseNote[]) =>
  accountantLines(table([row("a", values)]), notes)[0]!;

describe("planilha para o contador: o CST de cada lote", () => {
  it("com a chave do recebimento, usa só aquela nota e o item do lote", () => {
    const notes = [
      note(1, [
        item(1, { lot: "L2", pisCst: "04", cofinsCst: "04" }),
        item(2, { lot: "L1", pisCst: "01", cofinsCst: "01" }),
      ]),
      note(2, [item(1, { lot: "L1", pisCst: "06" })]),
    ];
    expect(
      only({ invoiceKeys: C.formatAccessKey(keyOf(1)), invoices: "1/1", supplier: "Do CRM", ncm: "3002.41.20" }, notes),
    ).toMatchObject({
      source: "key",
      pisCst: "01 · Tributável, alíquota básica",
      cofinsCst: "01 · Tributável, alíquota básica",
      ncm: "3002.41.20",
      supplier: "Do CRM",
      invoices: "1/1",
      issuedOn: "10/11/2026",
    });
  });

  it("sem o XML da nota do recebimento, não usa outra nota do mesmo lote", () => {
    expect(only({ invoiceKeys: C.formatAccessKey(keyOf(9)) }, [note(1, [item(1, { lot: "L1" })])])).toMatchObject({
      source: "note_missing",
      pisCst: null,
    });
  });

  it("nota sem o lote escrito: vale só se todos os itens têm a mesma classificação", () => {
    const keys = { invoiceKeys: C.formatAccessKey(keyOf(1)) };
    expect(only(keys, [note(1, [item(1), item(2)])])).toMatchObject({ source: "key", ncm: "3002.41.20" });
    expect(only(keys, [note(1, [item(1), item(2, { pisCst: "01" })])])).toMatchObject({
      source: "lot_missing_in_note",
      pisCst: null,
    });
  });

  it("no saldo inicial, casa pelo lote e pela validade, e traz os dados da nota", () => {
    const pending = { lot: "haa 77", expiresOn: "2027-04-08", origin: "Saldo inicial (cadastro pendente)" };
    expect(only(pending, [note(1, [item(1, { lot: "HAA77", expiresOn: "2027-04-08" })])])).toMatchObject({
      source: "lot",
      ncm: "3002.41.20",
      pisCst: "06 · Alíquota zero",
      supplier: "Distribuidora fictícia",
      invoices: "1/1",
      invoiceKeys: C.formatAccessKey(keyOf(1)),
    });
    // Mesmo número com outra validade é outro lote.
    expect(only(pending, [note(1, [item(1, { lot: "HAA77", expiresOn: "2028-01-01" })])]).source).toBe("lot_not_found");
  });

  it("nota emitida depois da data não conta, e a do mesmo CNPJ vem primeiro", () => {
    const late = note(1, [item(1, { lot: "L1" })], { issuedOn: "2027-01-02" });
    expect(only({}, [late]).source).toBe("lot_not_found");
    const other = note(2, [item(1, { lot: "L1", pisCst: "01", cofinsCst: "01" })], { recipientCnpj: OTHER_CNPJ });
    const own = note(3, [item(1, { lot: "L1" })]);
    expect(only({}, [other, own])).toMatchObject({ pisCst: "06 · Alíquota zero", invoices: "3/1" });
    expect(only({}, [other])).toMatchObject({ source: "lot", invoices: "2/1" });
  });

  it("sem número de lote ou sem XML, o CST fica em branco e o motivo aparece", () => {
    expect(only({ lot: null }, [note(1, [item(1, { lot: "L1" })])])).toMatchObject({ source: "no_lot", pisCst: null });
    expect(only({}, [])).toMatchObject({ source: "no_xml", pisCst: null });
  });
});

describe("planilha para o contador: a soma por NCM e CST", () => {
  const rows = [
    row("zero", { lot: "ZERO", cost: "1000.00" }),
    row("mono", { lot: "MONO", cost: "200.01", onHand: 3 }),
    row("mono2", { lot: "MONO", cost: "100.00", onHand: 1, unit: "Outra unidade" }),
    row("misto", { lot: "MISTO", cost: "50.00" }),
    row("sem", { lot: null, cost: "10.00" }),
  ];
  const notes = [
    note(1, [
      item(1, { lot: "ZERO" }),
      item(2, { lot: "MONO", ncm: "30021590", pisCst: "04", cofinsCst: "04" }),
      item(3, { lot: "MISTO", pisCst: "01", cofinsCst: "06" }),
    ]),
  ];

  it("separa, soma em centavos e só simula onde a lei não exclui", () => {
    const groups = accountantGroups(accountantLines(table(rows), notes));
    expect(groups.map((g) => [g.ncm, g.pisCst.slice(0, 2), g.lots, g.onHand, g.cents, g.simulatedCents])).toEqual([
      ["3002.15.90", "04", 2, 4, 30001, 2775],
      ["3002.41.20", "01", 1, 2, 5000, null],
      ["3002.41.20", "06", 1, 2, 100000, 0],
      ["Não informado", "Nã", 1, 2, 1000, null],
    ]);
    expect(groups.map((g) => g.check)).toEqual([
      "Conferir o inciso II (monofásica) e o § 1º, II (alíquota zero na revenda)",
      "Mais de um CST: conferir nas notas",
      "Fora: compra com alíquota zero (§ 1º, II)",
      "Falta o CST da compra",
    ]);
  });

  it("o Excel tem o resumo, o estoque, os itens das notas e as informações", async () => {
    const file = accountantFile(table(rows), notes, {
      format: "xlsx",
      timeZone: "America/Maceio",
      generatedBy: "Pessoa fictícia",
    });
    expect(file.fileName).toBe("estoque-para-o-contador_2026-12-31.xlsx");
    const files = unzip(new Uint8Array(await file.blob.arrayBuffer()));
    const names = [...files.get("xl/workbook.xml")!.matchAll(/name="([^"]+)"/g)].map((m) => m[1]);
    expect(names).toEqual(["Resumo", "Estoque", "Itens das notas", "Informações"]);
    const summary = cellsOf(files.get("xl/worksheets/sheet1.xml")!);
    expect(summary).toMatchObject({
      A2: "Posição em 31/12/2026 · Unidade fictícia",
      B5: "NCM",
      H5: "Simulação de 9,25% (a validar)",
      B6: "3002.15.90",
      G6: "300.01",
      H6: "27.75",
      H8: "0.00",
      A10: "Total",
      E10: "5",
      F10: "10",
      G10: "1360.01",
      H10: "27.75",
    });
    // Falta o CST: a simulação fica vazia, não zero.
    expect(summary.H9).toBeUndefined();
    const stock = cellsOf(files.get("xl/worksheets/sheet2.xml")!);
    expect(stock).toMatchObject({ A1: "NCM", S1: "De onde veio o CST", A7: "Total", K7: "10", M7: "1360.01" });
    expect(stock.S6).toBe("Cadastro sem número de lote");
    const items = cellsOf(files.get("xl/worksheets/sheet3.xml")!);
    expect(items).toMatchObject({ A2: "1/1", H2: "3002.41.20", J2: "06 · Alíquota zero", L2: "ZERO" });
    expect(Object.values(cellsOf(files.get("xl/worksheets/sheet4.xml")!))).toContain("Observação da API");
  });

  it("o CSV traz o resumo e o estoque no formato brasileiro, sem fórmula", async () => {
    const perigo = row("p", { product: "=HYPERLINK(1)", lot: "ZERO" });
    const file = accountantFile(table([perigo]), notes, {
      format: "csv",
      timeZone: "America/Maceio",
      generatedBy: "Pessoa fictícia",
    });
    expect(file.fileName).toBe("estoque-para-o-contador_2026-12-31.csv");
    const bytes = new Uint8Array(await file.blob.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("\r\nResumo por NCM e CST\r\nCNPJ;NCM;");
    expect(text).toContain(
      "\r\n11.222.333/0001-81;3002.41.20;06 · Alíquota zero;06 · Alíquota zero;1;2;100,00;0,00;Fora: compra com alíquota zero (§ 1º, II)\r\n",
    );
    expect(text).toContain(";'=HYPERLINK(1);");
    expect(text).toContain(";30/06/2027;2;50,00;100,00;");
  });

  it("sem estoque e sem XML, o arquivo sai vazio e sem a aba das notas", async () => {
    const file = accountantFile(table([]), [], { format: "xlsx", timeZone: "America/Maceio", generatedBy: "X" });
    const files = unzip(new Uint8Array(await file.blob.arrayBuffer()));
    expect(files.has("xl/worksheets/sheet4.xml")).toBe(false);
    expect(file.lines).toEqual([]);
  });
});
