import { ZipWriter } from './zip-writer.js';

/**
 * Planilha do Excel (.xlsx) sem biblioteca (ADR-0056 §9): um ZIP com os XMLs do formato (ECMA-376). Só o que a exportação usa:
 * abas, cabeçalho fixo com filtro, larguras e três tipos de coluna. O texto vai como texto: o Excel não tira o zero da esquerda,
 * não arredonda chave de acesso e não executa fórmula. A soma é de quem abre: o arquivo só traz o que está no diário.
 */
export type XlsxType = 'text' | 'money' | 'date';
/** Dinheiro em texto (`"1234.56"`), data em `AAAA-MM-DD`; nulo é célula vazia. */
export type XlsxValue = string | null;
export interface XlsxColumn {
  readonly header: string;
  readonly width: number;
  readonly type?: XlsxType;
}
export interface XlsxSheet {
  /** Até 31 caracteres, sem `[]:*?/\`. */
  readonly name: string;
  readonly columns: readonly XlsxColumn[];
  readonly rows: readonly (readonly XlsxValue[])[];
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

// Os caracteres de controle que o XML 1.0 não aceita saem: um só deles impede o Excel de abrir o arquivo.
// eslint-disable-next-line no-control-regex
const INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const escape = (text: string): string =>
  text
    .replace(INVALID, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** Estilos de `styles.xml`, pela posição em `cellXfs`. */
const STYLE = { text: 0, header: 1, money: 2, date: 3 } as const;
const STYLES = `${DECLARATION}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4">${[
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
  '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
  '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
].join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** 0 → A, 25 → Z, 26 → AA. */
const letters = (index: number): string =>
  (index >= 26 ? letters(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + (index % 26));

/** O dia no calendário do Excel: 1 é 01/01/1900, com o 29/02/1900 que ele inventou. */
const dateSerial = (iso: string): number =>
  Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000);

const textCell = (ref: string, value: string, style: number): string =>
  `<c r="${ref}" s="${String(style)}" t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`;

function cell(ref: string, value: XlsxValue, type: XlsxType): string {
  if (value === null || value === '') return '';
  if (type === 'text') return textCell(ref, value, STYLE.text);
  if (type === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Data inválida na planilha');
    return `<c r="${ref}" s="${String(STYLE.date)}"><v>${String(dateSerial(value))}</v></c>`;
  }
  if (!/^-?\d+(\.\d+)?$/.test(value)) throw new Error('Valor inválido na planilha');
  return `<c r="${ref}" s="${String(STYLE.money)}"><v>${value}</v></c>`;
}

function sheetXml(sheet: XlsxSheet): string {
  const last = letters(sheet.columns.length - 1);
  const rows = sheet.rows.map((values, i) => {
    const row = String(i + 2);
    return `<row r="${row}">${values
      .map((value, c) => cell(`${letters(c)}${row}`, value, sheet.columns[c]?.type ?? 'text'))
      .join('')}</row>`;
  });
  return `${DECLARATION}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${sheet.columns
    .map((column, i) => {
      const n = String(i + 1);
      return `<col min="${n}" max="${n}" width="${String(column.width)}" customWidth="1"/>`;
    })
    .join('')}</cols><sheetData><row r="1">${sheet.columns
    .map((column, i) => textCell(`${letters(i)}1`, column.header, STYLE.header))
    .join('')}</row>${rows.join('')}</sheetData>${
    rows.length > 0 ? `<autoFilter ref="A1:${last}${String(rows.length + 1)}"/>` : ''
  }</worksheet>`;
}

export function buildXlsx(sheets: readonly XlsxSheet[], stamp: { modifiedAt: Date; timeZone: string }): Buffer {
  const numbered = sheets.map((sheet, i) => ({ sheet, n: String(i + 1) }));
  const styles = String(sheets.length + 1);
  const zip = new ZipWriter(stamp);
  zip.add(
    '[Content_Types].xml',
    `${DECLARATION}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${numbered
      .map(
        ({ n }) =>
          `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      )
      .join(
        '',
      )}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  );
  zip.add(
    '_rels/.rels',
    `${DECLARATION}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  zip.add(
    'xl/workbook.xml',
    `${DECLARATION}<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets>${numbered
      .map(({ sheet, n }) => `<sheet name="${escape(sheet.name)}" sheetId="${n}" r:id="rId${n}"/>`)
      .join('')}</sheets></workbook>`,
  );
  zip.add(
    'xl/_rels/workbook.xml.rels',
    `${DECLARATION}<Relationships xmlns="${PACKAGE}/relationships">${numbered
      .map(({ n }) => `<Relationship Id="rId${n}" Type="${RELATIONS}/worksheet" Target="worksheets/sheet${n}.xml"/>`)
      .join('')}<Relationship Id="rId${styles}" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.add('xl/styles.xml', STYLES);
  for (const { sheet, n } of numbered) zip.add(`xl/worksheets/sheet${n}.xml`, sheetXml(sheet));
  return zip.finish();
}
