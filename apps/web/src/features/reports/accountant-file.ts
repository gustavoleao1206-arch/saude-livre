// Referência: ADR-0052 (etapa 0).
//
// Os arquivos da planilha para o contador: Excel (resumo, estoque, itens das notas e informações) e CSV (o resumo e o
// estoque no mesmo arquivo, no formato dos outros relatórios: BOM, `;` e vírgula decimal).
import * as C from "@sl/contracts";
import { buildXlsx, XLSX_MIME, type XlsxColumn, type XlsxType, type XlsxValue } from "@/lib/files/xlsx";
import {
  type AccountantGroup,
  accountantGroups,
  type AccountantLine,
  accountantLines,
  centsOf,
  CST_SOURCE_LABELS,
  cstLabel,
  NOT_INFORMED,
  PRESUMED_CREDIT_PERCENT,
  type PurchaseNote,
} from "./accountant-lines";
import type { ReportCsvFile } from "./data";

export type AccountantFormat = "xlsx" | "csv";
export interface AccountantFileOptions {
  readonly format: AccountantFormat;
  readonly timeZone: string;
  readonly generatedBy: string;
}

interface Column<T> extends XlsxColumn {
  readonly value: (row: T) => XlsxValue;
  readonly total?: (rows: readonly T[]) => XlsxValue;
}

const money = (cents: number) => (cents / 100).toFixed(2);
const sum = <T>(rows: readonly T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0);

const GROUP_COLUMNS: readonly Column<AccountantGroup>[] = [
  { header: "CNPJ", width: 20, value: (g) => g.cnpj, total: () => "Total" },
  { header: "NCM", width: 14, value: (g) => g.ncm },
  { header: "CST do PIS na compra", width: 34, value: (g) => g.pisCst },
  { header: "CST da COFINS na compra", width: 34, value: (g) => g.cofinsCst },
  { header: "Lotes", width: 8, type: "integer", value: (g) => g.lots, total: (all) => sum(all, (g) => g.lots) },
  { header: "Doses", width: 8, type: "integer", value: (g) => g.onHand, total: (all) => sum(all, (g) => g.onHand) },
  {
    header: "Valor do estoque",
    width: 16,
    type: "money",
    value: (g) => money(g.cents),
    total: (all) => money(sum(all, (g) => g.cents)),
  },
  {
    header: `Simulação de ${PRESUMED_CREDIT_PERCENT} (a validar)`,
    width: 18,
    type: "money",
    value: (g) => (g.simulatedCents === null ? null : money(g.simulatedCents)),
    total: (all) => money(sum(all, (g) => g.simulatedCents ?? 0)),
  },
  { header: "O que conferir no art. 381", width: 64, value: (g) => g.check },
];

const LINE_COLUMNS: readonly Column<AccountantLine>[] = [
  { header: "NCM", width: 14, value: (l) => l.ncm ?? NOT_INFORMED, total: () => "Total" },
  { header: "CST do PIS na compra", width: 34, value: (l) => l.pisCst ?? NOT_INFORMED },
  { header: "CST da COFINS na compra", width: 34, value: (l) => l.cofinsCst ?? NOT_INFORMED },
  { header: "CNPJ", width: 20, value: (l) => l.cnpj },
  { header: "Unidade", width: 26, value: (l) => l.unit },
  { header: "Vacina", width: 30, value: (l) => l.vaccine },
  { header: "Apresentação", width: 34, value: (l) => l.product },
  { header: "Fabricante", width: 22, value: (l) => l.manufacturer },
  { header: "Lote", width: 16, value: (l) => l.lot },
  { header: "Validade", width: 12, type: "date", value: (l) => l.expiresOn },
  { header: "Doses", width: 8, type: "integer", value: (l) => l.onHand, total: (all) => sum(all, (l) => l.onHand) },
  { header: "Custo por dose", width: 14, type: "money", value: (l) => l.unitCost },
  {
    header: "Valor do estoque",
    width: 16,
    type: "money",
    value: (l) => l.cost,
    total: (all) => money(sum(all, (l) => centsOf(l.cost))),
  },
  { header: "Origem", width: 32, value: (l) => l.origin },
  { header: "Fornecedor", width: 34, value: (l) => l.supplier },
  { header: "Notas de entrada (número/série)", width: 18, value: (l) => l.invoices },
  { header: "Emissão", width: 14, value: (l) => l.issuedOn },
  { header: "Chaves das notas", width: 58, value: (l) => l.invoiceKeys },
  { header: "De onde veio o CST", width: 36, value: (l) => CST_SOURCE_LABELS[l.source] },
];

type NoteItem = { note: PurchaseNote; item: C.NfeDraftItem };
const ITEM_COLUMNS: readonly Column<NoteItem>[] = [
  { header: "Nota (número/série)", width: 14, value: ({ note }) => `${String(note.number)}/${String(note.series)}` },
  { header: "Emissão", width: 12, type: "date", value: ({ note }) => note.issuedOn || null },
  { header: "Fornecedor", width: 34, value: ({ note }) => note.issuerName },
  { header: "CNPJ do fornecedor", width: 20, value: ({ note }) => C.formatCnpj(note.issuerCnpj) },
  { header: "CNPJ que recebeu", width: 20, value: ({ note }) => C.formatCnpj(note.recipientCnpj) },
  { header: "Item", width: 6, type: "integer", value: ({ item }) => item.itemNumber },
  { header: "Descrição na nota", width: 44, value: ({ item }) => item.description },
  { header: "NCM", width: 14, value: ({ item }) => (item.ncm ? C.formatNcm(item.ncm) : NOT_INFORMED) },
  { header: "CFOP", width: 8, value: ({ item }) => item.cfop ?? null },
  { header: "CST do PIS", width: 34, value: ({ item }) => (item.pisCst ? cstLabel(item.pisCst) : NOT_INFORMED) },
  {
    header: "CST da COFINS",
    width: 34,
    value: ({ item }) => (item.cofinsCst ? cstLabel(item.cofinsCst) : NOT_INFORMED),
  },
  { header: "Lotes", width: 24, value: ({ item }) => item.lots.map((lot) => lot.lotNumber).join("; ") },
  { header: "Quantidade", width: 12, type: "decimal", value: ({ item }) => item.quantity },
  { header: "Unidade", width: 10, value: ({ item }) => item.commercialUnitText },
  { header: "Valor do item", width: 14, type: "money", value: ({ item }) => item.productValue },
  { header: "Chave da nota", width: 58, value: ({ note }) => C.formatAccessKey(note.accessKey) },
];

function infoOf(table: C.ReportTable, notes: readonly PurchaseNote[], options: AccountantFileOptions) {
  return [
    ["Relatório", `${table.title}, para o contador`],
    ["Posição em", C.reportDateLabel(table.query.to!)],
    ["Unidades", table.units.map((unit) => unit.name).join(", ")],
    ["Gerado em", C.reportDateTimeLabel(table.generatedAt, options.timeZone)],
    ["Gerado por", options.generatedBy],
    ["XMLs de compra lidos", String(notes.length)],
    ["CST", "É o que o fornecedor informou na nota dele. O CST de entrada da empresa é o contador quem define."],
    [
      "Simulação",
      `${PRESUMED_CREDIT_PERCENT} sobre o valor do estoque (LC 214/2025, art. 381, § 3º, I). Não é o crédito: o direito e o valor dependem da conferência do contador.`,
    ],
    ["Simulação", "Bens que a própria empresa importou usam outra conta (art. 381, § 3º, II)."],
    ["Prazo", "O crédito presumido é apurado e apropriado até o fim de junho de 2027 (art. 381, § 4º, I)."],
    ...(table.truncated ? [["Atenção", `Relatório cortado em ${String(C.REPORT_MAX_ROWS)} linhas.`]] : []),
    ...table.notes.map((note) => ["Observação", note]),
  ] as [string, string][];
}

const rowsOf = <T>(columns: readonly Column<T>[], rows: readonly T[]) =>
  rows.map((row) => columns.map((column) => column.value(row)));
const totalOf = <T>(columns: readonly Column<T>[], rows: readonly T[]) =>
  columns.map((column) => column.total?.(rows) ?? null);

/** A célula do CSV, no formato brasileiro dos relatórios. */
function csvCell(type: XlsxType | undefined, value: XlsxValue): string {
  if (value === null) return "";
  if (type === "date") return C.reportDateLabel(String(value));
  if (type === "money" || type === "decimal") return String(value).replace(".", ",");
  return type === "integer" ? String(value) : C.reportCsvText(String(value));
}
function csvBlock<T>(title: string, columns: readonly Column<T>[], rows: readonly T[]): string[] {
  return [
    C.reportCsvText(title),
    columns.map((column) => C.reportCsvText(column.header)).join(";"),
    ...[...rowsOf(columns, rows), totalOf(columns, rows)].map((values) =>
      values.map((value, i) => csvCell(columns[i]!.type, value)).join(";"),
    ),
  ];
}

export interface AccountantFile extends ReportCsvFile {
  readonly lines: readonly AccountantLine[];
}

export function accountantFile(
  table: C.ReportTable,
  notes: readonly PurchaseNote[],
  options: AccountantFileOptions,
): AccountantFile {
  const lines = accountantLines(table, notes);
  const groups = accountantGroups(lines);
  const info = infoOf(table, notes, options);
  const fileName = `estoque-para-o-contador_${table.query.to!}.${options.format}`;
  if (options.format === "csv") {
    const text = [
      ...info.slice(0, 6).map((pair) => pair.map(C.reportCsvText).join(";")),
      "",
      ...csvBlock("Resumo por NCM e CST", GROUP_COLUMNS, groups),
      "",
      ...csvBlock("Estoque por NCM e CST", LINE_COLUMNS, lines),
      "",
      ...info.slice(6).map((pair) => pair.map(C.reportCsvText).join(";")),
    ].join("\r\n");
    return { fileName, lines, blob: new Blob([`\uFEFF${text}\r\n`], { type: "text/csv;charset=utf-8" }) };
  }
  const items = notes.flatMap((note) => note.items.map((item) => ({ note, item })));
  const bytes = buildXlsx([
    {
      name: "Resumo",
      intro: [
        "Estoque por NCM e CST da compra",
        `Posição em ${C.reportDateLabel(table.query.to!)} · ${table.units.map((unit) => unit.name).join(", ")}`,
        `A coluna de ${PRESUMED_CREDIT_PERCENT} é uma simulação para o contador validar (LC 214/2025, art. 381).`,
      ],
      columns: GROUP_COLUMNS,
      rows: rowsOf(GROUP_COLUMNS, groups),
      total: totalOf(GROUP_COLUMNS, groups),
    },
    {
      name: "Estoque",
      columns: LINE_COLUMNS,
      rows: rowsOf(LINE_COLUMNS, lines),
      total: totalOf(LINE_COLUMNS, lines),
    },
    ...(items.length > 0
      ? [{ name: "Itens das notas", columns: ITEM_COLUMNS, rows: rowsOf(ITEM_COLUMNS, items) }]
      : []),
    {
      name: "Informações",
      columns: [
        { header: "Campo", width: 24 },
        { header: "Valor", width: 130 },
      ],
      rows: info,
    },
  ]);
  return { fileName, lines, blob: new Blob([bytes], { type: XLSX_MIME }) };
}
