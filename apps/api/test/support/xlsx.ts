import { ZipWriter } from '../../src/core/export/zip-writer.js';

/**
 * XLSX SINTÉTICO para os testes da importação de planilhas (ADR-0033), montado com o gerador de ZIP do projeto: as
 * partes mínimas que o Excel grava (tipos, relações, pasta de trabalho, strings compartilhadas e a aba). Nada vem de
 * planilha real.
 *
 * Cada célula pode ser texto (vai para as strings compartilhadas, como o Excel faz), número (fica `<v>` numérico,
 * como o CNPJ ou o telefone digitados sem formatação), `{ inline }` (texto embutido na célula), `{ rich }` (texto rico
 * em partes) ou nulo (célula vazia, pulada pela referência da coluna).
 */

export type XlsxCell = string | number | boolean | null | { inline: string } | { rich: string[] } | { raw: string };

export interface XlsxOptions {
  /** Abas antes da que interessa (a primeira visível é a lida); `hidden` marca a primeira como oculta. */
  readonly extraSheetFirst?: { readonly hidden: boolean; readonly rows: readonly (readonly XlsxCell[])[] };
  /** Prefixo de namespace nas marcas da aba (algumas ferramentas gravam `<x:row>`). */
  readonly prefix?: string;
  /** Número da primeira linha (as anteriores ficam vazias, como numa planilha com linhas em branco no topo). */
  readonly firstRow?: number;
  /** Troca a aba inteira (para os testes de XML malformado ou com DOCTYPE). */
  readonly sheetXml?: string;
  /** Partes extras no ZIP. */
  readonly extraParts?: Readonly<Record<string, string | Buffer>>;
}

const esc = (v: string) =>
  v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const colName = (index: number): string => {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

function sheetXml(rows: readonly (readonly XlsxCell[])[], strings: string[], options: XlsxOptions): string {
  const p = options.prefix ? `${options.prefix}:` : '';
  const ns = options.prefix ? ` xmlns:${options.prefix}` : ' xmlns';
  const index = (text: string) => {
    let i = strings.indexOf(text);
    if (i === -1) {
      strings.push(text);
      i = strings.length - 1;
    }
    return i;
  };
  const first = options.firstRow ?? 1;
  const body = rows
    .map((row, r) => {
      const line = first + r;
      const cells = row
        .map((cell, c) => {
          if (cell === null) return '';
          const ref = `${colName(c)}${line}`;
          if (typeof cell === 'number') return `<${p}c r="${ref}"><${p}v>${String(cell)}</${p}v></${p}c>`;
          if (typeof cell === 'boolean') return `<${p}c r="${ref}" t="b"><${p}v>${cell ? 1 : 0}</${p}v></${p}c>`;
          if (typeof cell === 'string') return `<${p}c r="${ref}" t="s"><${p}v>${index(cell)}</${p}v></${p}c>`;
          if ('raw' in cell) return `<${p}c r="${ref}"><${p}v>${cell.raw}</${p}v></${p}c>`;
          if ('inline' in cell) {
            return `<${p}c r="${ref}" t="inlineStr"><${p}is><${p}t>${esc(cell.inline)}</${p}t></${p}is></${p}c>`;
          }
          // Texto rico: guardado nas strings compartilhadas como várias partes `<r><t>`.
          strings.push(`\u0000rich:${JSON.stringify(cell.rich)}`);
          return `<${p}c r="${ref}" t="s"><${p}v>${strings.length - 1}</${p}v></${p}c>`;
        })
        .join('');
      return `<${p}row r="${line}">${cells}</${p}row>`;
    })
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<${p}worksheet${ns}="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<${p}dimension ref="A1"/><${p}sheetData>${body}</${p}sheetData></${p}worksheet>`
  );
}

function sharedStringsXml(strings: readonly string[]): string {
  const items = strings
    .map((s) => {
      if (s.startsWith('\u0000rich:')) {
        const parts = JSON.parse(s.slice('\u0000rich:'.length)) as string[];
        return `<si>${parts.map((t, i) => `<r>${i > 0 ? '<rPr><b/></rPr>' : ''}<t xml:space="preserve">${esc(t)}</t></r>`).join('')}<rPh sb="0" eb="1"><t>フリガナ</t></rPh></si>`;
      }
      return `<si><t xml:space="preserve">${esc(s)}</t></si>`;
    })
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" ` +
    `uniqueCount="${strings.length}">${items}</sst>`
  );
}

/** O XLSX com as linhas na primeira aba visível. */
export function buildXlsx(rows: readonly (readonly XlsxCell[])[], options: XlsxOptions = {}): Buffer {
  const zip = new ZipWriter({ modifiedAt: new Date('2026-12-01T12:00:00Z'), timeZone: 'America/Maceio' });
  const strings: string[] = [];
  const sheets: { name: string; xml: string; hidden: boolean }[] = [];
  if (options.extraSheetFirst) {
    sheets.push({
      name: 'Outra',
      xml: sheetXml(options.extraSheetFirst.rows, strings, {}),
      hidden: options.extraSheetFirst.hidden,
    });
  }
  sheets.push({ name: 'Planilha1', xml: options.sheetXml ?? sheetXml(rows, strings, options), hidden: false });
  zip.add(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/></Types>',
  );
  zip.add(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
  );
  zip.add(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets
        .map(
          (s, i) =>
            `<sheet name="${s.name}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`,
        )
        .join('') +
      '</sheets></workbook>',
  );
  zip.add(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets
        .map(
          (_s, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
      '</Relationships>',
  );
  sheets.forEach((s, i) => zip.add(`xl/worksheets/sheet${i + 1}.xml`, s.xml));
  zip.add('xl/sharedStrings.xml', sharedStringsXml(strings));
  for (const [name, content] of Object.entries(options.extraParts ?? {})) zip.add(name, content);
  return zip.finish();
}
