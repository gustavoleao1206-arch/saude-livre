// Referência: ADR-0052 (etapa 0).
//
// Planilha do Excel (.xlsx) montada no navegador, sem biblioteca: um ZIP sem compressão com os XMLs do formato
// (ECMA-376). Só o que a exportação usa: várias abas, linhas de título, cabeçalho fixo com filtro, larguras, total e
// cinco tipos de coluna. O texto vai como texto: o Excel não tira o zero da esquerda, não arredonda chave de acesso e
// não executa fórmula.

export type XlsxType = "text" | "integer" | "decimal" | "money" | "date";
/** Dinheiro e decimal em texto (`"1234.56"`), data em `AAAA-MM-DD`, inteiro em número; nulo é célula vazia. */
export type XlsxValue = string | number | null;
export interface XlsxColumn {
  readonly header: string;
  readonly width: number;
  readonly type?: XlsxType;
}
export interface XlsxSheet {
  /** Até 31 caracteres, sem `[]:*?/\`. */
  readonly name: string;
  /** Linhas de texto antes do cabeçalho; a primeira sai em negrito. */
  readonly intro?: readonly string[];
  readonly columns: readonly XlsxColumn[];
  readonly rows: readonly (readonly XlsxValue[])[];
  readonly total?: readonly XlsxValue[];
}

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const encoder = new TextEncoder();
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";

// Os caracteres de controle que o XML 1.0 não aceita saem: um só deles impede o Excel de abrir o arquivo.
const INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const escape = (text: string) =>
  text
    .replace(INVALID, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** Estilos de `styles.xml`, pela posição em `cellXfs`. */
const STYLE = { text: 0, header: 1, integer: 2, money: 3, date: 4, bold: 5, boldInteger: 6, boldMoney: 7 } as const;
const styleOf = (type: XlsxType, bold: boolean): number => {
  if (type === "integer") return bold ? STYLE.boldInteger : STYLE.integer;
  if (type === "money") return bold ? STYLE.boldMoney : STYLE.money;
  if (type === "date") return STYLE.date;
  return bold ? STYLE.bold : STYLE.text;
};
const STYLES = `${DECLARATION}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8">${[
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>',
  '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
  '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
  '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
  '<xf numFmtId="3" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>',
  '<xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>',
].join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** 0 → A, 25 → Z, 26 → AA. */
const letters = (index: number): string =>
  (index >= 26 ? letters(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + (index % 26));

/** O dia no calendário do Excel: 1 é 01/01/1900, com o 29/02/1900 que ele inventou. */
const dateSerial = (iso: string) =>
  Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / (24 * 60 * 60 * 1000));

const textCell = (ref: string, value: string, style: number) =>
  `<c r="${ref}" s="${String(style)}" t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`;

function cell(ref: string, value: XlsxValue, type: XlsxType, bold: boolean): string {
  if (value === null || value === "") return "";
  const style = String(styleOf(type, bold));
  if (type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(String(value)))
    return `<c r="${ref}" s="${style}"><v>${String(dateSerial(String(value)))}</v></c>`;
  if ((type === "integer" || type === "money" || type === "decimal") && /^-?\d+(?:\.\d+)?$/.test(String(value)))
    return `<c r="${ref}" s="${style}"><v>${String(value)}</v></c>`;
  return textCell(ref, String(value), bold ? STYLE.bold : STYLE.text);
}

function sheetXml(sheet: XlsxSheet): string {
  const intro = sheet.intro ?? [];
  // Uma linha em branco separa o título do cabeçalho.
  const header = intro.length > 0 ? intro.length + 2 : 1;
  const last = letters(sheet.columns.length - 1);
  const lines = [
    ...intro.map((text, i) => {
      const row = String(i + 1);
      return `<row r="${row}">${textCell(`A${row}`, text, i === 0 ? STYLE.bold : STYLE.text)}</row>`;
    }),
    `<row r="${String(header)}">${sheet.columns
      .map((column, i) => textCell(`${letters(i)}${String(header)}`, column.header, STYLE.header))
      .join("")}</row>`,
    ...[...sheet.rows, ...(sheet.total ? [sheet.total] : [])].map((values, i) => {
      const row = String(header + 1 + i);
      const bold = i === sheet.rows.length;
      return `<row r="${row}">${values
        .map((value, c) => cell(`${letters(c)}${row}`, value, sheet.columns[c]?.type ?? "text", bold))
        .join("")}</row>`;
    }),
  ];
  const below = `A${String(header + 1)}`;
  return `${DECLARATION}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${String(header)}" topLeftCell="${below}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="${below}" sqref="${below}"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${sheet.columns
    .map((column, i) => {
      const n = String(i + 1);
      return `<col min="${n}" max="${n}" width="${String(column.width)}" customWidth="1"/>`;
    })
    .join("")}</cols><sheetData>${lines.join("")}</sheetData>${
    sheet.rows.length > 0 ? `<autoFilter ref="A${String(header)}:${last}${String(header + sheet.rows.length)}"/>` : ""
  }</worksheet>`;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** ZIP sem compressão (método 0), com os nomes em UTF-8. A data é fixa: o mesmo conteúdo dá o mesmo arquivo. */
function zip(files: readonly { name: string; content: string }[]): Uint8Array<ArrayBuffer> {
  const entries = files.map((file) => ({ name: encoder.encode(file.name), data: encoder.encode(file.content) }));
  const size = entries.reduce((sum, e) => sum + 30 + 46 + 2 * e.name.length + e.data.length, 22);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  const u16 = (value: number) => {
    view.setUint16(at, value, true);
    at += 2;
  };
  const u32 = (value: number) => {
    view.setUint32(at, value, true);
    at += 4;
  };
  const bytes = (value: Uint8Array) => {
    out.set(value, at);
    at += value.length;
  };
  // Da versão ao tamanho do nome e do campo extra: igual no cabeçalho do arquivo e no índice.
  const common = (e: { name: Uint8Array; data: Uint8Array }, crc: number) => {
    u16(20);
    u16(0x0800);
    u16(0);
    u16(0);
    u16(0x21);
    u32(crc);
    u32(e.data.length);
    u32(e.data.length);
    u16(e.name.length);
    u16(0);
  };
  const index = entries.map((e) => {
    const start = at;
    const crc = crc32(e.data);
    u32(0x04034b50);
    common(e, crc);
    bytes(e.name);
    bytes(e.data);
    return { ...e, start, crc };
  });
  const directory = at;
  for (const e of index) {
    u32(0x02014b50);
    u16(20);
    common(e, e.crc);
    u16(0);
    u16(0);
    u16(0);
    u32(0);
    u32(e.start);
    bytes(e.name);
  }
  const directorySize = at - directory;
  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(index.length);
  u16(index.length);
  u32(directorySize);
  u32(directory);
  u16(0);
  return out;
}

export function buildXlsx(sheets: readonly XlsxSheet[]): Uint8Array<ArrayBuffer> {
  const numbered = sheets.map((sheet, i) => ({ sheet, n: String(i + 1) }));
  const workbook = `${DECLARATION}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets>${numbered
    .map(({ sheet, n }) => `<sheet name="${escape(sheet.name)}" sheetId="${n}" r:id="rId${n}"/>`)
    .join("")}</sheets></workbook>`;
  const styles = String(sheets.length + 1);
  return zip([
    {
      name: "[Content_Types].xml",
      content: `${DECLARATION}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${numbered
        .map(
          ({ n }) =>
            `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join(
          "",
        )}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      content: `${DECLARATION}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    { name: "xl/workbook.xml", content: workbook },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `${DECLARATION}<Relationships xmlns="${PACKAGE}/relationships">${numbered
        .map(({ n }) => `<Relationship Id="rId${n}" Type="${RELATIONS}/worksheet" Target="worksheets/sheet${n}.xml"/>`)
        .join("")}<Relationship Id="rId${styles}" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: "xl/styles.xml", content: STYLES },
    ...numbered.map(({ sheet, n }) => ({ name: `xl/worksheets/sheet${n}.xml`, content: sheetXml(sheet) })),
  ]);
}
