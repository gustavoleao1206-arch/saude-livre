import { XmlError, attrOf, xmlTokens } from './xml.js';
import { type ZipLimits, ZipReadError, ZipReader } from './zip-reader.js';

/**
 * Leitor de XLSX próprio, sem dependência (ADR-0033): só a PRIMEIRA aba visível, como texto.
 *
 * 1. O ZIP pelo diretório central (`zip-reader.ts`, com os tetos contra a bomba de ZIP).
 * 2. A pasta de trabalho por `_rels/.rels` (o padrão é `xl/workbook.xml`) e as relações dela
 *    (`xl/_rels/workbook.xml.rels`): a primeira `<sheet>` que não está oculta e o arquivo da aba.
 * 3. As strings compartilhadas (`xl/sharedStrings.xml`), com o texto rico (`<r><t>`) e sem a leitura fonética
 *    (`<rPh>`).
 * 4. A aba: `<row r>` e `<c r t>`, com `<v>` e `<is><t>`; as células vazias são puladas pela referência da coluna.
 *    Número vira texto sem notação científica e sem ".0" (o CNPJ e o telefone que o Excel guardou como número);
 *    data fica como o número de série (quem lê a coluna converte); verdadeiro e falso viram `TRUE` e `FALSE`.
 *
 * As linhas sem nenhum valor saem; `line` é o número da linha no Excel (o que a pessoa vê na planilha). Os erros dizem
 * só o motivo, nunca o conteúdo.
 */

export type XlsxErrorReason =
  'corrupt' | 'unsafe' | 'unsupported' | 'too_large' | 'no_sheet' | 'too_many_rows' | 'too_many_columns';

export class XlsxError extends Error {
  override readonly name = 'XlsxError';
  constructor(readonly reason: XlsxErrorReason) {
    super(`XLSX recusado: ${reason}`);
  }
}

export interface XlsxLimits extends ZipLimits {
  /** Linhas com valor, contando o cabeçalho. */
  readonly maxRecords: number;
  /** Colunas com valor (a célula com valor além disso recusa o arquivo). */
  readonly maxColumns: number;
}

export interface SheetRow {
  /** Número da linha na planilha (1 = primeira). */
  readonly line: number;
  readonly cells: readonly string[];
}

const MAX_EXCEL_ROW = 1_048_576;
const MAX_EXCEL_COLUMN = 16_384;

/** O texto de uma parte do ZIP: UTF-8 (com ou sem BOM) ou UTF-16 com BOM. */
function decodePart(bytes: Buffer): string {
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new XlsxError('corrupt');
  }
}

/** `_x000D_` e afins: o escape do OOXML para caracteres que o XML não leva (`_x005F_` é o próprio sublinhado). */
const unescapeOoxml = (text: string): string =>
  text.includes('_x')
    ? text.replace(/_x([0-9A-Fa-f]{4})_/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    : text;

/**
 * Número do XML como texto decimal, sem expoente e sem zeros à toa: `1.1222333000181E+13` → `11222333000181`,
 * `5.0` → `5`, `-1.5E-3` → `-0.0015`. Outro texto fica como veio.
 */
export function plainNumber(raw: string): string {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/.exec(raw.trim());
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) return raw.trim();
  const sign = m[1] === '-' ? '-' : '';
  const intPart = m[2] ?? '';
  const frac = m[3] ?? '';
  const exp = Number(m[4] ?? '0');
  const digits = intPart + frac;
  const point = intPart.length + exp;
  let whole: string;
  let decimals: string;
  if (point <= 0) {
    whole = '0';
    decimals = '0'.repeat(-point) + digits;
  } else if (point >= digits.length) {
    whole = digits + '0'.repeat(point - digits.length);
    decimals = '';
  } else {
    whole = digits.slice(0, point);
    decimals = digits.slice(point);
  }
  whole = whole.replace(/^0+(?=\d)/, '');
  decimals = decimals.replace(/0+$/, '');
  const text = decimals ? `${whole}.${decimals}` : whole;
  return sign && /[1-9]/.test(text) ? `-${text}` : text;
}

/** Coluna da referência (`B2` → 1). */
function columnOf(ref: string): number {
  const m = /^([A-Za-z]{1,3})\d*$/.exec(ref);
  if (!m) throw new XlsxError('corrupt');
  let col = 0;
  for (const ch of m[1]!.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  if (col > MAX_EXCEL_COLUMN) throw new XlsxError('corrupt');
  return col - 1;
}

/** Caminho da parte relativo à pasta de quem aponta (`worksheets/sheet1.xml` a partir de `xl/`). */
function resolvePart(baseDir: string, target: string): string {
  const parts = (target.startsWith('/') ? target.slice(1) : `${baseDir}${target}`).split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) throw new XlsxError('corrupt');
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

const dirOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);

interface Relationship {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}

function relationships(xml: string): Relationship[] {
  const out: Relationship[] = [];
  for (const token of xmlTokens(xml)) {
    if (token.type !== 'open' || token.name !== 'Relationship') continue;
    out.push({
      id: token.attrs.Id ?? '',
      type: token.attrs.Type ?? '',
      target: token.attrs.Target ?? '',
      external: token.attrs.TargetMode === 'External',
    });
  }
  return out;
}

function sharedStrings(xml: string): string[] {
  const out: string[] = [];
  let current: string | null = null;
  let inText = false;
  let phonetic = 0;
  for (const token of xmlTokens(xml)) {
    if (token.type === 'open') {
      if (token.name === 'si') {
        if (token.selfClosing) out.push('');
        else current = '';
      } else if (token.name === 'rPh' && !token.selfClosing) phonetic += 1;
      else if (token.name === 't' && !token.selfClosing && current !== null && phonetic === 0) inText = true;
    } else if (token.type === 'close') {
      if (token.name === 'si' && current !== null) {
        out.push(unescapeOoxml(current));
        current = null;
      } else if (token.name === 'rPh') phonetic = Math.max(0, phonetic - 1);
      else if (token.name === 't') inText = false;
    } else if (inText && current !== null) {
      current += token.text;
    }
  }
  return out;
}

function cellValue(type: string, value: string, hasValue: boolean, inline: string, strings: readonly string[]): string {
  switch (type) {
    case 's': {
      if (!hasValue) return '';
      const index = Number(value.trim());
      if (!Number.isInteger(index) || index < 0 || index >= strings.length) throw new XlsxError('corrupt');
      return strings[index]!;
    }
    case 'inlineStr':
      return unescapeOoxml(inline);
    case 'str':
      return unescapeOoxml(value);
    case 'b':
      return value.trim() === '1' ? 'TRUE' : value.trim() === '0' ? 'FALSE' : '';
    case 'e':
      return '';
    case 'd':
      return value.trim();
    default:
      return hasValue ? plainNumber(value) : '';
  }
}

function sheetRows(xml: string, strings: readonly string[], limits: XlsxLimits): SheetRow[] {
  const rows: SheetRow[] = [];
  let line = 0;
  let cells: string[] | null = null;
  let nextColumn = 0;
  // Célula em andamento.
  let column = -1;
  let type = 'n';
  let value = '';
  let hasValue = false;
  let inline = '';
  let inValue = false;
  let inInline = false;
  let inInlineText = false;
  let phonetic = 0;
  const finishRow = () => {
    if (cells && cells.some((c) => c.trim() !== '')) {
      rows.push({ line, cells: [...cells] });
      if (rows.length > limits.maxRecords) throw new XlsxError('too_many_rows');
    }
    cells = null;
  };
  for (const token of xmlTokens(xml)) {
    if (token.type === 'text') {
      if (inValue) value += token.text;
      else if (inInlineText && phonetic === 0) inline += token.text;
      continue;
    }
    if (token.type === 'open') {
      switch (token.name) {
        case 'row': {
          finishRow();
          const r = token.attrs.r;
          const next = r === undefined ? line + 1 : Number(r);
          if (!Number.isInteger(next) || next < 1 || next > MAX_EXCEL_ROW) throw new XlsxError('corrupt');
          line = next;
          nextColumn = 0;
          cells = token.selfClosing ? null : [];
          break;
        }
        case 'c': {
          if (!cells) break;
          const r = token.attrs.r;
          column = r === undefined ? nextColumn : columnOf(r);
          type = token.attrs.t ?? 'n';
          value = '';
          hasValue = false;
          inline = '';
          nextColumn = column + 1;
          if (token.selfClosing) column = -1;
          break;
        }
        case 'v':
          if (column >= 0 && !token.selfClosing) inValue = true;
          break;
        case 'is':
          if (column >= 0 && !token.selfClosing) inInline = true;
          break;
        case 'rPh':
          if (inInline && !token.selfClosing) phonetic += 1;
          break;
        case 't':
          if (inInline && !token.selfClosing) inInlineText = true;
          break;
      }
      continue;
    }
    switch (token.name) {
      case 'v':
        if (inValue) hasValue = true;
        inValue = false;
        break;
      case 't':
        inInlineText = false;
        break;
      case 'rPh':
        phonetic = Math.max(0, phonetic - 1);
        break;
      case 'is':
        inInline = false;
        break;
      case 'c': {
        if (column >= 0 && cells) {
          const text = cellValue(type, value, hasValue, inline, strings);
          if (text.trim() !== '') {
            if (column >= limits.maxColumns) throw new XlsxError('too_many_columns');
            while (cells.length < column) cells.push('');
            cells[column] = text;
          }
        }
        column = -1;
        break;
      }
      case 'row':
        finishRow();
        break;
    }
  }
  finishRow();
  return rows;
}

/** Lê a primeira aba visível do XLSX. */
export function readXlsx(bytes: Uint8Array, limits: XlsxLimits): SheetRow[] {
  try {
    const zip = ZipReader.open(bytes, limits);
    const part = (name: string): string | null => {
      const data = zip.read(name);
      return data ? decodePart(data) : null;
    };
    const root = part('_rels/.rels');
    const office = root
      ? relationships(root).find((r) => r.type.endsWith('/officeDocument') && !r.external)
      : undefined;
    const workbookPath = office ? resolvePart('', office.target) : 'xl/workbook.xml';
    const workbook = part(workbookPath);
    if (!workbook) throw new XlsxError('no_sheet');
    const sheets: { id: string | undefined; hidden: boolean }[] = [];
    for (const token of xmlTokens(workbook)) {
      if (token.type !== 'open' || token.name !== 'sheet') continue;
      const state = token.attrs.state;
      sheets.push({ id: attrOf(token.attrs, 'id', true), hidden: state === 'hidden' || state === 'veryHidden' });
    }
    const first = sheets.find((s) => !s.hidden) ?? sheets[0];
    if (!first?.id) throw new XlsxError('no_sheet');
    const baseDir = dirOf(workbookPath);
    const relsXml = part(`${baseDir}_rels/${workbookPath.slice(baseDir.length)}.rels`);
    if (!relsXml) throw new XlsxError('no_sheet');
    const rels = relationships(relsXml);
    const sheetRel = rels.find((r) => r.id === first.id);
    if (!sheetRel || sheetRel.external || !sheetRel.target) throw new XlsxError('no_sheet');
    const sheetXml = part(resolvePart(baseDir, sheetRel.target));
    if (!sheetXml) throw new XlsxError('no_sheet');
    const stringsRel = rels.find((r) => r.type.endsWith('/sharedStrings') && !r.external);
    const stringsPath = stringsRel ? resolvePart(baseDir, stringsRel.target) : `${baseDir}sharedStrings.xml`;
    const stringsXml = part(stringsPath);
    return sheetRows(sheetXml, stringsXml ? sharedStrings(stringsXml) : [], limits);
  } catch (error) {
    if (error instanceof XlsxError) throw error;
    if (error instanceof ZipReadError) throw new XlsxError(error.reason);
    if (error instanceof XmlError) throw new XlsxError(error.reason);
    // Leitura fora dos limites do buffer (ZIP truncado ou com deslocamentos falsos).
    if (error instanceof RangeError) throw new XlsxError('corrupt');
    throw error;
  }
}
