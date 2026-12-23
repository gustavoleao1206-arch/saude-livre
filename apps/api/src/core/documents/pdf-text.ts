import { constants, inflateRawSync, inflateSync } from 'node:zlib';
import { emptyPasswordDecryptor, type StreamDecryptor } from './pdf-crypt.js';

/**
 * Leitor de TEXTO de PDF, sem dependência (ADR-0037, na linha do leitor de XLSX da ADR-0033): acha a linha digitável do
 * boleto, a chave da NF-e e os CNPJs ANTES de pagar uma leitura por IA. É "melhor esforço": quem chama só aceita o
 * código que passa nos dígitos verificadores, então devolver várias leituras do mesmo PDF é seguro e desejado.
 *
 * 1. O cabeçalho `%PDF-` nos primeiros 1.024 bytes; `/Encrypt` no trailer ou no stream de xref: o arquivo que abre sem
 *    senha é decifrado (`pdf-crypt.ts`), e o que pede senha é recusado (`encrypted`).
 * 2. Os streams pela varredura de `N G obj << … >> stream … endstream` (a tabela xref vive quebrada): o `/Length`
 *    direto quando bate com o `endstream`, senão a busca pelo `endstream`. Só `/FlateDecode` (ou nenhum filtro); as
 *    imagens, os programas de fonte, o xref, os metadados e qualquer outro filtro ou preditor são pulados.
 * 3. Contra a bomba de deflate: teto de streams, de bytes descompactados por stream (`maxOutputLength`) e da soma.
 * 4. Os streams descompactados viram: object streams (dicionários de fonte e de recursos), CMaps ToUnicode (`bfchar` e
 *    `bfrange`, nas duas formas) e streams de conteúdo (as strings de `Tj`, `TJ`, `'` e `"`, com a fonte do `Tf`).
 * 5. Os textos candidatos, do mais provável ao menos: cada string pelo ToUnicode da SUA fonte (quando o nome do recurso
 *    leva a uma fonte com ToUnicode) ou como WinAnsi; tudo como WinAnsi; as strings dos dicionários (campos de
 *    formulário, anotações, metadados); e tudo por cada CMap achado. Entre duas strings mostradas na mesma linha não
 *    dá para saber se há espaço (o Chrome parte "11" em dois `Tj` com um `Td` no meio): cada leitura sai com espaço e
 *    sem espaço ali. O texto sai em NFKC (a ligadura "ﬁ" vira "fi").
 *
 * Nunca lança erro com entrada ruim: devolve o motivo ou o que deu para ler. Nunca registra o conteúdo.
 */

export interface PdfTextLimits {
  /** Bytes do arquivo (acima disso: `too_large`). */
  readonly maxInputBytes: number;
  /** Streams examinados (os seguintes são ignorados). */
  readonly maxStreams: number;
  /** Bytes descompactados de UM stream (passou disso, o stream é pulado). */
  readonly maxStreamOutput: number;
  /** Bytes descompactados somados (esgotou, os streams seguintes são pulados). */
  readonly maxTotalOutput: number;
  /** Caracteres de todos os textos devolvidos, somados. */
  readonly maxTextChars: number;
}

export const PDF_TEXT_LIMITS: PdfTextLimits = {
  maxInputBytes: 5 * 1024 * 1024,
  maxStreams: 2_000,
  maxStreamOutput: 20 * 1024 * 1024,
  maxTotalOutput: 50 * 1024 * 1024,
  maxTextChars: 2_000_000,
};

export type PdfTextFailure = 'not_pdf' | 'encrypted' | 'too_large' | 'malformed';

export type PdfTextResult =
  | { readonly ok: true; readonly texts: string[]; readonly pages: number | null }
  | { readonly ok: false; readonly reason: PdfTextFailure };

/** `N G obj`. Os limites evitam que uma sequência enorme de algarismos dentro de um stream custe o quadrado do tamanho. */
const OBJECT_HEAD = /(\d{1,10})\s+(\d{1,5})\s+obj\b/g;
/** Maior dicionário ou objeto lido como texto (o resto é cortado). */
const MAX_OBJECT_CHARS = 64 * 1024;
/** CMaps que viram textos candidatos (os demais ainda servem pela fonte). */
const MAX_CMAP_CANDIDATES = 16;
/** No `TJ`, o recuo (milésimos de em) a partir do qual há um espaço entre as palavras. */
const WORD_GAP = -200;

/** Streams sem texto: imagens, programas de fonte, xref, metadados XMP e arquivos anexos. */
const NO_TEXT =
  /\/Subtype\s*\/Image\b|\/Length[123]\b|\/Subtype\s*\/(?:Type1C|CIDFontType0C|OpenType)\b|\/Type\s*\/(?:XRef|Metadata|EmbeddedFile)\b/;
export const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
/** 0x80–0x9F no WinAnsi (o resto é igual ao Latin-1); os buracos da tabela viram NUL e saem na limpeza. */
const WIN_ANSI_80 = '€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0' + '\0‘’“”•–—˜™š›œ\0žŸ';
const ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  f: '\f',
  '(': '(',
  ')': ')',
  '\\': '\\',
};

export interface RawStream {
  readonly num: number;
  readonly gen: number;
  readonly dict: string;
  readonly start: number;
  readonly end: number;
}

/** Separador entre strings mostradas na mesma linha: espaço numa leitura, nada na outra. */
const SOFT_GAP = '\u0001';
/** Uma string mostrada (bytes como Latin-1) com o nome da fonte, ou um separador (`' '`, `'\n'` ou `SOFT_GAP`). */
type Piece = string | { readonly bytes: string; readonly font: string | null };
export type Operand = string | number | { readonly name: string } | (string | number)[];

interface Codespace {
  readonly n: number;
  readonly lo: readonly number[];
  readonly hi: readonly number[];
}
interface Span {
  readonly n: number;
  readonly lo: number;
  readonly hi: number;
  readonly base: readonly number[] | null;
  readonly list: readonly string[] | null;
}
export interface CMap {
  readonly codespace: readonly Codespace[];
  /** Tamanhos de código em bytes, do menor ao maior. */
  readonly lengths: readonly number[];
  /** `bfchar`, pela chave `tamanho:código`. */
  readonly chars: ReadonlyMap<string, string>;
  /** `bfrange`, consultado sob demanda (uma faixa enorme não vira um mapa enorme). */
  readonly spans: readonly Span[];
}

export const isSpace = (c: number): boolean => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
export const isRegular = (ch: string | undefined): boolean =>
  ch !== undefined && !isSpace(ch.charCodeAt(0)) && !'()<>[]{}/%'.includes(ch);
const isOctal = (ch: string | undefined): boolean => ch !== undefined && ch >= '0' && ch <= '7';

/** Índice do último elemento de `sorted` que é ≤ `value` (ou -1). */
function lastAtMost(sorted: readonly number[], value: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! <= value) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

export function winAnsi(bytes: string): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes.charCodeAt(i);
    out += c >= 0x80 && c <= 0x9f ? WIN_ANSI_80[c - 0x80]! : bytes[i]!;
  }
  return out;
}

function utf16be(bytes: string): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out += String.fromCharCode((bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1));
  }
  return out;
}

/** String de texto de dicionário: UTF-16BE ou UTF-8 com BOM, senão PDFDocEncoding (≈ WinAnsi). */
function textString(bytes: string): string {
  if (bytes.startsWith('\xfe\xff')) return utf16be(bytes.slice(2));
  if (bytes.startsWith('\xef\xbb\xbf')) return Buffer.from(bytes.slice(3), 'latin1').toString('utf8');
  return winAnsi(bytes);
}

/** Em NFKC, sem caracteres de controle, sem espaços repetidos e sem linhas vazias. */
function tidy(raw: string): string {
  const text = raw.normalize('NFKC');
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) out += '\n';
    else if (c === 9) out += ' ';
    else if (c >= 32 && c !== 0x7f) out += text[i]!;
  }
  return out
    .replace(/ {2,}/g, ' ')
    .replace(/ ?\n[\n ]*/g, '\n')
    .trim();
}

const isReadable = (text: string): boolean =>
  /[0-9A-Za-z]/.test(text) &&
  ![...text].some((ch) => {
    const c = ch.charCodeAt(0);
    return (c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 0xfffd;
  });

/** A string literal a partir do `(`: os bytes (como Latin-1) e a posição depois do `)` que a fecha. */
export function readLiteral(s: string, start: number): [string, number] {
  let out = '';
  let depth = 1;
  let i = start + 1;
  while (i < s.length) {
    const ch = s[i++]!;
    if (ch === '\\') {
      const next = s[i++];
      if (next === undefined) break;
      const escaped = ESCAPES[next];
      if (escaped !== undefined) out += escaped;
      else if (isOctal(next)) {
        let code = next.charCodeAt(0) - 48;
        for (let k = 0; k < 2 && isOctal(s[i]); k++) code = code * 8 + s.charCodeAt(i++) - 48;
        out += String.fromCharCode(code & 0xff);
      } else if (next === '\r') {
        if (s[i] === '\n') i++;
      } else if (next !== '\n') out += next;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return [out, i];
    if (ch === '\r') {
      out += '\n';
      if (s[i] === '\n') i++;
    } else out += ch;
  }
  return [out, i];
}

function hexBytes(hex: string): string {
  const digits = hex.length % 2 === 0 ? hex : `${hex}0`;
  let out = '';
  for (let i = 0; i < digits.length; i += 2) out += String.fromCharCode(parseInt(digits.slice(i, i + 2), 16));
  return out;
}

/** A string hexadecimal a partir do `<` (ímpar ganha um 0 no fim) e a posição depois do `>`. */
export function readHex(s: string, start: number): [string, number] {
  const close = s.indexOf('>', start + 1);
  const end = close < 0 ? s.length : close;
  return [hexBytes(s.slice(start + 1, end).replace(/[^0-9A-Fa-f]/g, '')), end + 1];
}

/** Os streams do arquivo, achados pela varredura (não pelo xref). */
function findStreams(raw: string, maxStreams: number): RawStream[] {
  const headEnds: number[] = [];
  const headNums: number[] = [];
  const headGens: number[] = [];
  for (const m of raw.matchAll(OBJECT_HEAD)) {
    headEnds.push(m.index + m[0].length);
    headNums.push(Number(m[1]));
    headGens.push(Number(m[2]));
  }
  const endobjs: number[] = [];
  for (let p = raw.indexOf('endobj'); p >= 0; p = raw.indexOf('endobj', p + 6)) endobjs.push(p);
  const out: RawStream[] = [];
  let pos = 0;
  while (out.length < maxStreams) {
    const k = raw.indexOf('stream', pos);
    if (k < 0) break;
    pos = k + 6;
    if ((k >= 3 && raw.startsWith('end', k - 3)) || isRegular(raw[k - 1])) continue;
    // O dicionário termina logo antes de `stream` e começa no `N G obj` mais próximo, sem `endobj` no meio.
    let j = k - 1;
    while (j > k - 256 && j > 0 && isSpace(raw.charCodeAt(j))) j--;
    if (raw[j] !== '>' || raw[j - 1] !== '>') continue;
    const h = lastAtMost(headEnds, j);
    const dictStart = h < 0 ? -1 : headEnds[h]!;
    if (dictStart < 0 || k - dictStart > MAX_OBJECT_CHARS) continue;
    const e = lastAtMost(endobjs, k);
    if (e >= 0 && endobjs[e]! >= dictStart) continue;
    const dict = raw.slice(dictStart, k);
    let start = k + 6;
    while (raw[start] === ' ' || raw[start] === '\t') start++;
    if (raw[start] === '\r') start++;
    if (raw[start] === '\n') start++;
    let end = -1;
    const length = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict);
    if (length) {
      const candidate = start + Number(length[1]);
      if (candidate <= raw.length && /^\s*endstream/.test(raw.slice(candidate, candidate + 64))) end = candidate;
    }
    if (end < 0) {
      const found = raw.indexOf('endstream', start);
      end = found < 0 ? raw.length : found;
      if (end > start && raw[end - 1] === '\n') end--;
      if (end > start && raw[end - 1] === '\r') end--;
    }
    out.push({ num: headNums[h]!, gen: headGens[h]!, dict, start, end });
    pos = end;
  }
  return out;
}

/** O trailer (ou o dicionário do stream de xref) que traz o `/Encrypt`; nulo no arquivo sem proteção. */
function encryptionTrailer(outside: string, streams: readonly RawStream[]): string | null {
  const encrypt = /\/Encrypt(?![A-Za-z])/;
  for (let p = outside.indexOf('trailer'); p >= 0; p = outside.indexOf('trailer', p + 7)) {
    const tail = outside.slice(p, p + 4096);
    const stop = tail.indexOf('startxref');
    const trailer = stop < 0 ? tail : tail.slice(0, stop);
    if (encrypt.test(trailer)) return trailer;
  }
  return streams.find((s) => /\/Type\s*\/XRef\b/.test(s.dict) && encrypt.test(s.dict))?.dict ?? null;
}

/** Os bytes da string que vem depois de `/chave` num dicionário. */
function stringValue(dict: string, key: string): Buffer | null {
  const m = new RegExp(`/${key}\\s*(?=[(<])`).exec(dict);
  if (!m) return null;
  const at = m.index + m[0].length;
  return Buffer.from((dict[at] === '(' ? readLiteral(dict, at) : readHex(dict, at))[0], 'latin1');
}

/** Como decifrar os streams do arquivo protegido que abre sem senha; nulo quando ele pede senha. */
function decryptorOf(trailer: string, objects: ReadonlyMap<number, string>): StreamDecryptor | null {
  const ref = /\/Encrypt\s+(\d+)\s+\d+\s+R/.exec(trailer);
  const inline = ref ? null : /\/Encrypt\s*(<<[\s\S]*)/.exec(trailer);
  const dict = ref ? objects.get(Number(ref[1])) : inline?.[1];
  if (!dict) return null;
  const id = /\/ID\s*\[\s*(?=[(<])/.exec(trailer);
  const at = id ? id.index + id[0].length : -1;
  return emptyPasswordDecryptor({
    dict,
    bytesOf: (key) => stringValue(dict, key),
    id:
      at < 0
        ? Buffer.alloc(0)
        : Buffer.from((trailer[at] === '(' ? readLiteral(trailer, at) : readHex(trailer, at))[0], 'latin1'),
  });
}

/** O texto (sem o stream) de cada objeto `N G obj`; a última definição vence (atualização incremental). */
function indexObjects(outside: string): Map<number, string> {
  const objects = new Map<number, string>();
  const heads = [...outside.matchAll(OBJECT_HEAD)];
  heads.forEach((m, k) => {
    const start = m.index + m[0].length;
    const body = outside.slice(start, Math.min(heads[k + 1]?.index ?? outside.length, start + MAX_OBJECT_CHARS));
    const end = body.indexOf('endobj');
    objects.set(Number(m[1]), end < 0 ? body : body.slice(0, end));
  });
  return objects;
}

/** Os objetos de um object stream (`/N` pares "número deslocamento" antes de `/First`). */
function readObjectStream(dict: string, data: string, objects: Map<number, string>): void {
  const count = /\/N\s+(\d+)/.exec(dict);
  const first = /\/First\s+(\d+)/.exec(dict);
  if (!count || !first || Number(first[1]) > data.length) return;
  const base = Number(first[1]);
  const numbers = data.slice(0, base).match(/\d+/g) ?? [];
  const entries: [number, number][] = [];
  for (let k = 0; k + 1 < numbers.length && entries.length < Number(count[1]); k += 2) {
    entries.push([Number(numbers[k]), base + Number(numbers[k + 1])]);
  }
  entries.sort((a, b) => a[1] - b[1]);
  entries.forEach(([num, start], k) => {
    const end = Math.min(entries[k + 1]?.[1] ?? data.length, start + MAX_OBJECT_CHARS);
    if (!objects.has(num) && start <= end) objects.set(num, data.slice(start, end));
  });
}

/** Os bytes do stream (como Latin-1) depois do filtro; nulo se o filtro não é aceito, falha ou passa do teto. */
function decodeStream(
  bytes: Buffer,
  raw: string,
  stream: RawStream,
  budget: { used: number },
  limits: PdfTextLimits,
  decrypt: StreamDecryptor | null,
): string | null {
  const room = Math.min(limits.maxStreamOutput, limits.maxTotalOutput - budget.used);
  if (room <= 0) return null;
  const filter = /\/Filter\s*(\[[^\]]*\]|\/[^\s/<>[\]()]+)/.exec(stream.dict);
  if (!filter) {
    if (/\/Filter\b/.test(stream.dict) || stream.end - stream.start > room) return null;
    budget.used += stream.end - stream.start;
    const plain = decrypt?.(bytes.subarray(stream.start, stream.end), stream.num, stream.gen);
    if (decrypt) return plain?.toString('latin1') ?? null;
    return raw.slice(stream.start, stream.end);
  }
  const names = [...filter[1]!.matchAll(/\/([^\s/<>[\]()]+)/g)].map((m) => m[1]);
  if (names.length !== 1 || (names[0] !== 'FlateDecode' && names[0] !== 'Fl')) return null;
  const predictor = /\/Predictor\s+(\d+)/.exec(stream.dict);
  if (predictor && Number(predictor[1]) > 1) return null;
  const stored = bytes.subarray(stream.start, stream.end);
  const data = decrypt ? decrypt(stored, stream.num, stream.gen) : stored;
  if (!data || data.length < 2) return null;
  // Cabeçalho zlib válido (CMF/FLG); sem ele, o deflate cru que alguns geradores gravam.
  const zlib = (data[0]! & 0x0f) === 8 && ((data[0]! << 8) | data[1]!) % 31 === 0;
  // SYNC_FLUSH: o stream truncado ainda devolve o que deu para descompactar.
  const options = { maxOutputLength: room, finishFlush: constants.Z_SYNC_FLUSH };
  try {
    const out = zlib ? inflateSync(data, options) : inflateRawSync(data, options);
    budget.used += out.length;
    return out.toString('latin1');
  } catch (error) {
    // Passou do teto (a bomba) ou dado corrompido: o stream é pulado e o trabalho feito conta no total.
    budget.used += (error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE' ? room : data.length;
    return null;
  }
}

/** As strings mostradas por um stream de conteúdo, com a fonte e os separadores. */
function contentPieces(s: string, out: Piece[], room: { chars: number }): void {
  const stack: Operand[] = [];
  let array: (string | number)[] | null = null;
  let nested = 0;
  let font: string | null = null;
  let shown = false;
  let y = 0;
  let scale = 1;
  const newline = (): void => {
    if (out.length > 0 && out[out.length - 1] !== '\n') out.push('\n');
    shown = false;
  };
  const add = (bytes: string): void => {
    out.push({ bytes, font });
    room.chars -= bytes.length;
  };
  const show = (operand: Operand | undefined): void => {
    if (typeof operand !== 'string') return;
    if (shown) out.push(SOFT_GAP);
    add(operand);
    shown = true;
  };
  const push = (value: Operand): void => {
    if (array) {
      if (typeof value === 'string' || typeof value === 'number') array.push(value);
    } else {
      if (stack.length >= 16) stack.shift();
      stack.push(value);
    }
  };
  let i = 0;
  while (i < s.length && room.chars > 0) {
    const ch = s[i]!;
    if (isSpace(s.charCodeAt(i))) {
      i++;
    } else if (ch === '%') {
      while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++;
    } else if (ch === '(' || (ch === '<' && s[i + 1] !== '<')) {
      const [bytes, next] = ch === '(' ? readLiteral(s, i) : readHex(s, i);
      push(bytes);
      i = next;
    } else if (ch === '[') {
      if (array) nested++;
      else array = [];
      i++;
    } else if (ch === ']') {
      if (nested > 0) nested--;
      else if (array) {
        const done = array;
        array = null;
        push(done);
      }
      i++;
    } else if (ch === '<' || ch === '>') {
      i += s[i + 1] === ch ? 2 : 1;
    } else if (!isRegular(ch) && ch !== '/') {
      i++;
    } else {
      let j = i + 1;
      while (j < s.length && isRegular(s[j])) j++;
      const word = s.slice(i, j);
      i = j;
      if (ch === '/') push({ name: word.slice(1) });
      else if (NUMBER.test(word)) push(Number(word));
      else if (!array) {
        i = operator(word, i);
        stack.length = 0;
      }
    }
  }

  function operator(word: string, at: number): number {
    const last = stack[stack.length - 1];
    switch (word) {
      case 'BT':
        y = 0;
        scale = 1;
        shown = false;
        break;
      case 'ET':
      case 'T*':
        newline();
        break;
      case 'Tf': {
        const name = stack.find((v): v is { name: string } => typeof v === 'object' && !Array.isArray(v));
        if (name) font = name.name;
        break;
      }
      case 'Td':
      case 'TD':
        if (typeof last === 'number') {
          if (last !== 0) newline();
          y += last * scale;
        }
        break;
      case 'Tm': {
        const d = stack[stack.length - 3];
        if (typeof d === 'number' && d !== 0) scale = d;
        // Só quebra a linha quando a altura muda (há gerador que posiciona letra por letra com Tm).
        if (typeof last === 'number') {
          if (Math.abs(last - y) > 0.01) newline();
          y = last;
        }
        break;
      }
      case 'Tj':
        show(last);
        break;
      case "'":
      case '"':
        newline();
        show(last);
        break;
      case 'TJ':
        if (Array.isArray(last)) {
          let started = false;
          let gap = false;
          for (const item of last) {
            if (typeof item === 'number') {
              gap ||= item < WORD_GAP;
              continue;
            }
            if (!started) show(item);
            else {
              if (gap) out.push(' ');
              add(item);
            }
            started = true;
            gap = false;
          }
        }
        break;
      case 'ID': {
        // Imagem embutida: os bytes até ` EI` não são operadores.
        const end = /\sEI(?=\s|$)/g;
        end.lastIndex = at;
        const m = end.exec(s);
        return m ? m.index + 3 : s.length;
      }
    }
    return at;
  }
}

function sections(text: string, name: string): string[] {
  return [...text.matchAll(new RegExp(`begin${name}([\\s\\S]*?)end${name}`, 'g'))].map((m) => m[1]!);
}

/** Strings hexadecimais (só os dígitos), `[`, `]` e nomes (`/x`, que tiram o par do lugar se ignorados). */
const cmapTokens = (body: string): string[] =>
  [...body.matchAll(/<([0-9A-Fa-f\s]*)>|\[|\]|\/[^\s/<>[\]()]+/g)].map((m) =>
    m[1] !== undefined ? m[1].replace(/\s+/g, '') : m[0],
  );
const isHexToken = (t: string): boolean => t !== '[' && t !== ']' && !t.startsWith('/');

function byteList(hex: string): number[] {
  return [...hexBytes(hex)].map((ch) => ch.charCodeAt(0));
}

function sourceCode(hex: string | undefined): { n: number; code: number } | null {
  if (hex === undefined || !isHexToken(hex)) return null;
  const list = byteList(hex);
  if (list.length < 1 || list.length > 4) return null;
  return { n: list.length, code: list.reduce((acc, b) => acc * 256 + b, 0) };
}

/** Destino UTF-16BE como unidades (um byte só, fora da norma, vale como o próprio caractere). */
function units(hex: string): number[] {
  const list = byteList(hex);
  if (list.length % 2 === 1) return list;
  const out: number[] = [];
  for (let i = 0; i < list.length; i += 2) out.push((list[i]! << 8) | list[i + 1]!);
  return out;
}

const fromUnits = (list: readonly number[]): string => String.fromCharCode(...list);

function parseCMap(text: string): CMap | null {
  const codespace: Codespace[] = [];
  for (const body of sections(text, 'codespacerange')) {
    const tokens = cmapTokens(body).filter(isHexToken);
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const lo = byteList(tokens[i]!);
      const hi = byteList(tokens[i + 1]!);
      if (lo.length === hi.length && lo.length >= 1 && lo.length <= 4) codespace.push({ n: lo.length, lo, hi });
    }
  }
  const chars = new Map<string, string>();
  const spans: Span[] = [];
  const sizes = new Set<number>();
  for (const body of sections(text, 'bfchar')) {
    const tokens = cmapTokens(body);
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const src = sourceCode(tokens[i]);
      const dst = tokens[i + 1]!;
      if (!src || !isHexToken(dst)) continue;
      chars.set(`${src.n}:${src.code}`, fromUnits(units(dst)));
      sizes.add(src.n);
    }
  }
  for (const body of sections(text, 'bfrange')) {
    const tokens = cmapTokens(body);
    let i = 0;
    while (i + 2 < tokens.length) {
      const lo = sourceCode(tokens[i]);
      const hi = sourceCode(tokens[i + 1]);
      const dst = tokens[i + 2]!;
      const ok = lo !== null && hi !== null && lo.n === hi.n && lo.code <= hi.code;
      if (dst === '[') {
        const close = tokens.indexOf(']', i + 3);
        const end = close < 0 ? tokens.length : close;
        const list = tokens.slice(i + 3, end).map((t) => (isHexToken(t) ? fromUnits(units(t)) : ''));
        if (ok) spans.push({ n: lo.n, lo: lo.code, hi: hi.code, base: null, list });
        i = end + 1;
      } else {
        if (ok && isHexToken(dst)) spans.push({ n: lo.n, lo: lo.code, hi: hi.code, base: units(dst), list: null });
        i += 3;
      }
      if (ok) sizes.add(lo.n);
    }
  }
  if (chars.size === 0 && spans.length === 0) return null;
  const lengths = codespace.length > 0 ? codespace.map((c) => c.n) : sizes.size > 0 ? [...sizes] : [2];
  return { codespace, lengths: [...new Set(lengths)].sort((a, b) => a - b), chars, spans };
}

function lookup(cmap: CMap, n: number, code: number): string | undefined {
  const char = cmap.chars.get(`${n}:${code}`);
  if (char !== undefined) return char;
  for (const span of cmap.spans) {
    if (span.n !== n || code < span.lo || code > span.hi) continue;
    if (span.list) return span.list[code - span.lo];
    if (span.base && span.base.length > 0) {
      const out = [...span.base];
      out[out.length - 1] = (out[out.length - 1]! + code - span.lo) & 0xffff;
      return fromUnits(out);
    }
  }
  return undefined;
}

const codeAt = (bytes: string, p: number, n: number): number => {
  let code = 0;
  for (let k = 0; k < n; k++) code = code * 256 + bytes.charCodeAt(p + k);
  return code;
};

/** Os bytes pelo CMap; código sem mapa fica de fora. */
export function decodeWith(cmap: CMap, bytes: string): string {
  let out = '';
  let p = 0;
  while (p < bytes.length) {
    let n = 0;
    for (const range of cmap.codespace) {
      if (p + range.n > bytes.length) continue;
      let fits = true;
      for (let k = 0; k < range.n && fits; k++) {
        const b = bytes.charCodeAt(p + k);
        fits = b >= range.lo[k]! && b <= range.hi[k]!;
      }
      if (fits) {
        n = range.n;
        break;
      }
    }
    if (n === 0) {
      n = cmap.lengths.find((len) => p + len <= bytes.length && lookup(cmap, len, codeAt(bytes, p, len))) ?? 0;
      n ||= cmap.lengths[0] ?? 2;
    }
    if (p + n > bytes.length) break;
    out += lookup(cmap, n, codeAt(bytes, p, n)) ?? '';
    p += n;
  }
  return out;
}

/** Nome do recurso de fonte (`/F1`) → o ToUnicode da fonte, pelos dicionários `/Font` de todos os objetos. */
function fontCMaps(objects: ReadonlyMap<number, string>, byObject: ReadonlyMap<number, CMap>): Map<string, CMap> {
  const toUnicode = new Map<number, CMap>();
  for (const [num, text] of objects) {
    const m = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(text);
    const cmap = m ? byObject.get(Number(m[1])) : undefined;
    if (cmap) toUnicode.set(num, cmap);
  }
  const byName = new Map<string, CMap>();
  for (const text of objects.values()) {
    for (const m of text.matchAll(/\/Font\s*(?:<<([^>]*)>>|(\d+)\s+\d+\s+R)/g)) {
      const body = m[1] ?? objects.get(Number(m[2])) ?? '';
      for (const r of body.matchAll(/\/([^\s/<>[\]()%{}]+)\s+(\d+)\s+\d+\s+R/g)) {
        const cmap = toUnicode.get(Number(r[2]));
        if (cmap && !byName.has(r[1]!)) byName.set(r[1]!, cmap);
      }
    }
  }
  return byName;
}

type Decode = (bytes: string, font: string | null) => string;

function render(pieces: readonly Piece[], decode: Decode, gap: string, max: number): string {
  const parts: string[] = [];
  let size = 0;
  for (const piece of pieces) {
    const text = typeof piece !== 'string' ? decode(piece.bytes, piece.font) : piece === SOFT_GAP ? gap : piece;
    parts.push(text);
    size += text.length;
    if (size > max) break;
  }
  return tidy(parts.join(''));
}

/** As strings legíveis dos dicionários (campos de formulário, anotações, metadados). */
function dictionaryText(sources: readonly string[], max: number): string {
  const found: string[] = [];
  let size = 0;
  for (const source of sources) {
    const re = /[(<]/g;
    let m: RegExpExecArray | null;
    while (size < max && (m = re.exec(source)) !== null) {
      if (source[m.index] === '<' && source[m.index + 1] === '<') {
        re.lastIndex = m.index + 2;
        continue;
      }
      const [bytes, next] = source[m.index] === '(' ? readLiteral(source, m.index) : readHex(source, m.index);
      re.lastIndex = next;
      const text = textString(bytes);
      if (isReadable(text)) {
        found.push(text);
        size += text.length + 1;
      }
    }
  }
  return tidy(found.join('\n'));
}

export function pageCount(objects: ReadonlyMap<number, string>): number | null {
  let count = 0;
  let leaves = 0;
  for (const text of objects.values()) {
    if (/\/Type\s*\/Pages\b/.test(text)) count = Math.max(count, Number(/\/Count\s+(\d+)/.exec(text)?.[1] ?? 0));
    else if (/\/Type\s*\/Page\b/.test(text)) leaves++;
  }
  return count > 0 ? count : leaves > 0 ? leaves : null;
}

/** O arquivo aberto uma vez só, para o texto corrido, o texto com posição (`pdf-layout.ts`) e as imagens. */
export interface ParsedPdf {
  readonly bytes: Buffer;
  readonly streams: readonly RawStream[];
  readonly objects: ReadonlyMap<number, string>;
  readonly dictionaries: readonly string[];
  /** Os streams com texto, na ordem do arquivo. */
  readonly contents: readonly { readonly num: number; readonly data: string }[];
  /** Os que só desenham imagens (a página escaneada): dizem o lugar da imagem na folha. */
  readonly drawings: readonly { readonly num: number; readonly data: string }[];
  readonly cmaps: readonly CMap[];
  readonly cmapByObject: ReadonlyMap<number, CMap>;
  /** Decifra um stream do arquivo protegido que abre sem senha; nulo no arquivo sem proteção. */
  readonly decrypt: StreamDecryptor | null;
}

export type ParsedPdfResult =
  { readonly ok: true; readonly pdf: ParsedPdf } | { readonly ok: false; readonly reason: PdfTextFailure };

/** Abre o PDF: streams, objetos, CMaps e conteúdos. Nunca lança erro. */
export function parsePdf(input: Uint8Array, limits: Partial<PdfTextLimits> = {}): ParsedPdfResult {
  const lim: PdfTextLimits = { ...PDF_TEXT_LIMITS, ...limits };
  try {
    if (input.byteLength > lim.maxInputBytes) return { ok: false, reason: 'too_large' };
    const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    const raw = bytes.toString('latin1');
    if (!raw.slice(0, 1024).includes('%PDF-')) return { ok: false, reason: 'not_pdf' };
    const streams = findStreams(raw, lim.maxStreams);
    const between: string[] = [];
    let p = 0;
    for (const stream of streams) {
      between.push(raw.slice(p, stream.start));
      p = stream.end;
    }
    between.push(raw.slice(p));
    const outside = between.join('\n');
    const objects = indexObjects(outside);
    const trailer = encryptionTrailer(outside, streams);
    const decrypt = trailer === null ? null : decryptorOf(trailer, objects);
    if (trailer !== null && decrypt === null) return { ok: false, reason: 'encrypted' };

    // Protegido, só as strings dos object streams vêm em claro.
    const dictionaries = decrypt ? [] : [outside];
    const cmaps = new Map<string, CMap>();
    const cmapByObject = new Map<number, CMap>();
    const contents: { num: number; data: string }[] = [];
    const drawings: { num: number; data: string }[] = [];
    const budget = { used: 0 };
    for (const stream of streams) {
      if (NO_TEXT.test(stream.dict)) continue;
      const data = decodeStream(bytes, raw, stream, budget, lim, decrypt);
      if (data === null) continue;
      if (/\/Type\s*\/ObjStm\b/.test(stream.dict)) {
        readObjectStream(stream.dict, data, objects);
        dictionaries.push(data);
      } else if (/begin(?:cmap|bfchar|bfrange)\b/.test(data)) {
        const cmap = cmaps.get(data) ?? parseCMap(data);
        if (cmap) {
          cmaps.set(data, cmap);
          cmapByObject.set(stream.num, cmap);
        }
      } else if (/\bBT\b/.test(data) && /\bET\b/.test(data)) contents.push({ num: stream.num, data });
      else if (data.length < 4096 && /\bDo\b/.test(data)) drawings.push({ num: stream.num, data });
    }
    if (streams.length === 0 && objects.size === 0) return { ok: false, reason: 'malformed' };
    return {
      ok: true,
      pdf: {
        bytes,
        streams,
        objects,
        dictionaries,
        contents,
        drawings,
        cmaps: [...cmaps.values()],
        cmapByObject,
        decrypt,
      },
    };
  } catch {
    // Defesa final: entrada ruim nunca derruba quem chama.
    return { ok: false, reason: 'malformed' };
  }
}

/** Os textos candidatos do PDF, do mais provável ao menos provável. */
export function extractPdfText(input: Uint8Array, limits: Partial<PdfTextLimits> = {}): PdfTextResult {
  const parsed = parsePdf(input, limits);
  return parsed.ok ? pdfTexts(parsed.pdf, limits) : parsed;
}

/** O mesmo, do arquivo já aberto. */
export function pdfTexts(pdf: ParsedPdf, limits: Partial<PdfTextLimits> = {}): PdfTextResult {
  const lim: PdfTextLimits = { ...PDF_TEXT_LIMITS, ...limits };
  const { objects, dictionaries, cmaps, cmapByObject } = pdf;
  try {
    const pieces: Piece[] = [];
    const room = { chars: lim.maxTextChars };
    for (const content of pdf.contents) {
      if (room.chars <= 0) break;
      if (pieces.length > 0) pieces.push('\n');
      contentPieces(content.data, pieces, room);
    }

    const candidates: ((max: number) => string)[] = [];
    const both = (decode: Decode): void => {
      candidates.push((max) => render(pieces, decode, ' ', max));
      candidates.push((max) => render(pieces, decode, '', max));
    };
    if (cmaps.length > 0) {
      const fonts = fontCMaps(objects, cmapByObject);
      both((b, font) => {
        const cmap = font === null ? undefined : fonts.get(font);
        return cmap ? decodeWith(cmap, b) : winAnsi(b);
      });
    }
    both(winAnsi);
    candidates.push((max) => dictionaryText(dictionaries, max));
    for (const cmap of cmaps.slice(0, MAX_CMAP_CANDIDATES)) both((b) => decodeWith(cmap, b));
    const texts: string[] = [];
    let left = lim.maxTextChars;
    for (const candidate of candidates) {
      if (left <= 0) break;
      const text = candidate(left).slice(0, left);
      if (text === '' || texts.includes(text)) continue;
      texts.push(text);
      left -= text.length;
    }
    return { ok: true, texts, pages: pageCount(objects) };
  } catch {
    // Defesa final: entrada ruim nunca derruba quem chama.
    return { ok: false, reason: 'malformed' };
  }
}
