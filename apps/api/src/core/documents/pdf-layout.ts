import { inflateSync } from 'node:zlib';
import { type DocumentPage, type DocumentWord, findRecent } from './document-layout.js';
import {
  type CMap,
  decodeWith,
  isRegular,
  isSpace,
  NUMBER,
  type Operand,
  type ParsedPdf,
  readHex,
  type RawStream,
  readLiteral,
  winAnsi,
} from './pdf-text.js';

/**
 * O texto do PDF COM POSIÇÃO (ADR-0064): o rótulo e o valor de um boleto ou de uma fatura só se ligam pelo lugar em que
 * estão na página ("Vencimento" em cima, a data embaixo). Também separa as imagens de página inteira, que são as páginas
 * escaneadas sem texto. "Melhor esforço", na linha de `pdf-text.ts`: nunca lança erro e nunca registra o conteúdo.
 */

export interface PdfPageImage {
  /** JPEG pronto, PNM (sem compressão) ou TIFF (fax G4), que o reconhecimento de texto abre direto. */
  readonly format: 'jpeg' | 'pnm' | 'tiff';
  readonly data: Buffer;
  readonly width: number;
  readonly height: number;
}

export interface PdfPageLayout extends DocumentPage {
  /** A página é uma imagem (escaneada): sem texto próprio, ou com quase nenhum. */
  readonly scanned: boolean;
  readonly images: readonly PdfPageImage[];
  /** O tamanho da página como aparece na tela, em pontos; só com `frames`. */
  readonly frame?: PageFrame;
}
export interface PageFrame {
  readonly width: number;
  readonly height: number;
}
/** Uma caixa na página, de 0 a 1 em relação à largura e à altura, a partir do canto de cima. */
export interface PageBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
/** A imagem de uma página escaneada e o lugar dela na página. */
export interface PlacedImage extends PdfPageImage {
  readonly box: PageBox | null;
}

export interface LayoutOptions {
  /** Extrai as imagens das páginas escaneadas. */
  readonly images?: boolean;
  /** Põe a página na posição da tela (recorte e rotação) e devolve o tamanho dela: é o que o destaque do trecho usa. */
  readonly frames?: boolean;
  readonly maxPages?: number;
}

const MAX_PAGES = 30;
/**
 * Tetos do documento inteiro, somados a cada uso: um PDF pequeno pode citar o mesmo conteúdo ou a mesma imagem muitas vezes. Uma
 * nota de 30 páginas usa perto de 15 mil trechos e de 100 mil letras.
 */
const MAX_RUNS = 40_000;
const MAX_CHARS = 1_000_000;
const MAX_CONTENT = 32 * 1024 * 1024;
const MAX_IMAGES_BYTES = 64 * 1024 * 1024;
/** Páginas escaneadas com a imagem extraída (o reconhecimento de texto lê até seis). */
const MAX_IMAGE_PAGES = 6;
/** Menor imagem que pode ser uma página ou um documento escaneado (logotipos e códigos de barras ficam fora). */
const MIN_IMAGE_SIDE = 500;
const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
/** Com menos caracteres que isto, a página com imagem grande conta como escaneada. */
const SCANNED_TEXT_CHARS = 80;

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];

interface Font {
  readonly cmap: CMap | null;
  readonly bytesPerCode: 1 | 2;
  /** Largura de um código, em milésimos de em. */
  readonly width: (code: number) => number;
}
const FALLBACK_FONT: Font = { cmap: null, bytesPerCode: 1, width: () => 500 };

/** O valor cru de `/chave` num dicionário, com colchetes e `<<>>` equilibrados; nulo se a chave não está no 1º nível. */
export function dictValue(dict: string, key: string): string | null {
  const re = new RegExp(`/${key}(?![A-Za-z0-9])\\s*`, 'g');
  for (let m = re.exec(dict); m; m = re.exec(dict)) {
    // Só o primeiro nível: `/Font` do `/Resources` não é o `/Font` da página.
    if (depthAt(dict, m.index) > 1) continue;
    const start = m.index + m[0].length;
    if (dict[start] !== '[' && dict[start] !== '<') {
      const ref = /^(\d+\s+\d+\s+R\b|\/?[^\s/<>[\]()]+)/.exec(dict.slice(start, start + 200));
      return ref?.[1] ?? null;
    }
    let depth = 0;
    for (let i = start; i < dict.length; i++) {
      if (dict[i] === '(') i = readLiteral(dict, i)[1] - 1;
      else if (dict.startsWith('<<', i)) {
        depth++;
        i++;
      } else if (dict.startsWith('>>', i)) {
        depth--;
        i++;
      } else if (dict[i] === '[') depth++;
      else if (dict[i] === ']') depth--;
      if (depth <= 0) return dict.slice(start, i + 1);
    }
    return dict.slice(start);
  }
  return null;
}

function depthAt(dict: string, at: number): number {
  let depth = 0;
  for (let i = 0; i < at; i++) {
    if (dict.startsWith('<<', i)) {
      depth++;
      i++;
    } else if (dict.startsWith('>>', i)) {
      depth--;
      i++;
    }
  }
  return depth;
}

const refOf = (value: string | null): number | null => {
  const m = value === null ? null : /^(\d+)\s+\d+\s+R/.exec(value);
  return m ? Number(m[1]) : null;
};
const refsOf = (value: string | null): number[] =>
  value === null ? [] : [...value.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number(m[1]));

class Reader {
  private readonly fonts = new Map<number, Font>();
  readonly pdf: ParsedPdf;
  /** O que ainda cabe nos tetos do documento. */
  readonly left = { runs: MAX_RUNS, chars: MAX_CHARS, content: MAX_CONTENT, images: MAX_IMAGES_BYTES };
  constructor(pdf: ParsedPdf) {
    this.pdf = pdf;
  }

  /** O valor da chave, seguindo a referência quando houver uma. */
  resolve(dict: string, key: string): string | null {
    const value = dictValue(dict, key);
    const ref = refOf(value);
    return ref === null ? value : (this.pdf.objects.get(ref)?.trim() ?? this.streamDict(ref));
  }

  streamDict(num: number): string | null {
    return this.pdf.streams.findLast((s) => s.num === num)?.dict ?? null;
  }

  /** As fontes da página: nome do recurso → fonte. */
  pageFonts(resources: string | null): Map<string, Font> {
    const out = new Map<string, Font>();
    const dict = resources ? this.resolve(resources, 'Font') : null;
    for (const m of (dict ?? '').matchAll(/\/([^\s/<>[\]()%{}]+)\s+(\d+)\s+\d+\s+R/g))
      out.set(m[1]!, this.font(Number(m[2])));
    return out;
  }

  private font(num: number): Font {
    const known = this.fonts.get(num);
    if (known) return known;
    const dict = this.pdf.objects.get(num) ?? '';
    const unicode = refOf(dictValue(dict, 'ToUnicode'));
    const cmap = unicode === null ? null : (this.pdf.cmapByObject.get(unicode) ?? null);
    const composite = /\/Subtype\s*\/Type0\b/.test(dict);
    const font: Font = {
      cmap,
      bytesPerCode: composite ? 2 : 1,
      width: composite ? this.compositeWidths(dict) : this.simpleWidths(dict),
    };
    this.fonts.set(num, font);
    return font;
  }

  private simpleWidths(dict: string): (code: number) => number {
    const first = Number(dictValue(dict, 'FirstChar') ?? 0);
    const list = (this.resolve(dict, 'Widths') ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    return (code) => list[code - first] || 500;
  }

  private compositeWidths(dict: string): (code: number) => number {
    const child = refsOf(this.resolve(dict, 'DescendantFonts'))[0];
    const descendant = child === undefined ? '' : (this.pdf.objects.get(child) ?? '');
    const fallback = Number(dictValue(descendant, 'DW') ?? 1000);
    const widths = new Map<number, number>();
    const spans: [number, number, number][] = [];
    const tokens = (this.resolve(descendant, 'W') ?? '').slice(1).match(/\[|\]|-?\d+(?:\.\d+)?/g) ?? [];
    for (let i = 0; i < tokens.length;) {
      const start = Number(tokens[i]);
      if (tokens[i + 1] === '[') {
        let j = i + 2;
        for (let code = start; j < tokens.length && tokens[j] !== ']'; j++, code++) widths.set(code, Number(tokens[j]));
        i = j + 1;
      } else {
        spans.push([start, Number(tokens[i + 1]), Number(tokens[i + 2])]);
        i += 3;
      }
    }
    return (code) => widths.get(code) ?? spans.find(([lo, hi]) => code >= lo && code <= hi)?.[2] ?? fallback;
  }
}

/** Um trecho mostrado de uma vez, com o lugar na página. */
interface Run {
  readonly text: string;
  readonly x0: number;
  readonly x1: number;
  readonly y: number;
  readonly size: number;
}

/** Interpreta os operadores de texto e de posição de um conteúdo. */
function contentRuns(
  s: string,
  fonts: ReadonlyMap<string, Font>,
  out: Run[],
  left: Reader['left'],
  start: Matrix = IDENTITY,
  /** Onde cada imagem ou formulário foi desenhado, pelo nome. */
  placed?: Map<string, Matrix>,
): void {
  const stack: Operand[] = [];
  let array: (string | number)[] | null = null;
  let ctm: Matrix = start;
  const saved: Matrix[] = [];
  let line: Matrix = IDENTITY;
  let text: Matrix = IDENTITY;
  let font = FALLBACK_FONT;
  let size = 1;
  let leading = 0;
  let charSpace = 0;
  let wordSpace = 0;
  let stretch = 1;
  const numbers = (count: number): number[] | null => {
    const list = stack.slice(-count);
    return list.length === count && list.every((v) => typeof v === 'number') ? list : null;
  };
  const move = (x: number, y: number): void => {
    line = multiply([1, 0, 0, 1, x, y], line);
    text = line;
  };
  const advance = (by: number): void => {
    text = multiply([1, 0, 0, 1, by, 0], text);
  };
  const show = (bytes: string): void => {
    let width = 0;
    let shown = '';
    for (let i = 0; i + font.bytesPerCode <= bytes.length; i += font.bytesPerCode) {
      const code = font.bytesPerCode === 2 ? (bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1) : bytes.charCodeAt(i);
      const part = bytes.slice(i, i + font.bytesPerCode);
      shown += font.cmap ? decodeWith(font.cmap, part) : font.bytesPerCode === 1 ? winAnsi(part) : '';
      width += ((font.width(code) / 1000) * size + charSpace + (code === 32 ? wordSpace : 0)) * stretch;
    }
    const from = multiply(text, ctm);
    advance(width);
    const to = multiply(text, ctm);
    if (shown.trim() === '' || left.runs <= 0 || shown.length > left.chars) return;
    left.runs--;
    left.chars -= shown.length;
    out.push({
      text: shown,
      x0: Math.min(from[4], to[4]),
      x1: Math.max(from[4], to[4]),
      y: from[5],
      size: Math.max(1, Math.abs(size) * Math.hypot(from[2], from[3])),
    });
  };
  const operator = (word: string, at: number): number => {
    const last = stack.at(-1);
    switch (word) {
      case 'q':
        if (saved.length < 64) saved.push(ctm);
        break;
      case 'Q':
        ctm = saved.pop() ?? ctm;
        break;
      case 'cm': {
        const m = numbers(6);
        if (m) ctm = multiply(m as unknown as Matrix, ctm);
        break;
      }
      case 'Do':
        if (placed && typeof last === 'object' && !Array.isArray(last) && !placed.has(last.name))
          placed.set(last.name, ctm);
        break;
      case 'BT':
        line = text = IDENTITY;
        break;
      case 'Tf': {
        const name = stack.find((v): v is { name: string } => typeof v === 'object' && !Array.isArray(v));
        if (name) font = fonts.get(name.name) ?? FALLBACK_FONT;
        if (typeof last === 'number') size = last;
        break;
      }
      case 'Td':
      case 'TD': {
        const m = numbers(2);
        if (!m) break;
        if (word === 'TD') leading = -m[1]!;
        move(m[0]!, m[1]!);
        break;
      }
      case 'Tm': {
        const m = numbers(6);
        if (m) line = text = m as unknown as Matrix;
        break;
      }
      case 'T*':
        move(0, -leading);
        break;
      case 'TL':
        if (typeof last === 'number') leading = last;
        break;
      case 'Tc':
        if (typeof last === 'number') charSpace = last;
        break;
      case 'Tw':
        if (typeof last === 'number') wordSpace = last;
        break;
      case 'Tz':
        if (typeof last === 'number') stretch = last / 100;
        break;
      case 'Tj':
        if (typeof last === 'string') show(last);
        break;
      case "'":
      case '"':
        move(0, -leading);
        if (typeof last === 'string') show(last);
        break;
      case 'TJ':
        for (const item of Array.isArray(last) ? last : []) {
          if (typeof item === 'number') advance((-item / 1000) * size * stretch);
          else show(item);
        }
        break;
      case 'ID': {
        const end = /\sEI(?=\s|$)/g;
        end.lastIndex = at;
        const m = end.exec(s);
        return m ? m.index + 3 : s.length;
      }
    }
    return at;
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
  while (i < s.length && left.runs > 0) {
    const ch = s[i]!;
    if (isSpace(s.charCodeAt(i))) i++;
    else if (ch === '%') while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++;
    else if (ch === '(' || (ch === '<' && s[i + 1] !== '<')) {
      const [bytes, next] = ch === '(' ? readLiteral(s, i) : readHex(s, i);
      push(bytes);
      i = next;
    } else if (ch === '[') {
      array = [];
      i++;
    } else if (ch === ']') {
      if (array) {
        const done = array;
        array = null;
        push(done);
      }
      i++;
    } else if (ch === '<' || ch === '>') i += s[i + 1] === ch ? 2 : 1;
    else if (!isRegular(ch) && ch !== '/') i++;
    else {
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
}

/** Junta os trechos vizinhos da mesma linha e parte no espaço: as palavras com a caixa de cada uma. */
function wordsOf(runs: readonly Run[], ordinals = false): DocumentWord[] {
  // O "º" e o "ª" viram "o" e "a" na normalização: "Nº 12" e "1ª" só ficam como impressos no contrato.
  const clean = (text: string): string =>
    ordinals ? text.replace(/[^ºª]+/g, (part) => part.normalize('NFKC')) : text.normalize('NFKC');
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x0 - b.x0);
  const lines: Run[][] = [];
  for (const run of sorted) {
    const line = findRecent(lines, (l) => Math.abs(l[0]!.y - run.y) <= Math.min(l[0]!.size, run.size) * 0.35);
    if (line) line.push(run);
    else lines.push([run]);
  }
  const words: DocumentWord[] = [];
  for (const line of lines) {
    let open: { text: string; x0: number; x1: number; run: Run } | null = null;
    const close = (): void => {
      if (open && open.text !== '')
        words.push({
          text: clean(open.text),
          x0: open.x0,
          x1: open.x1,
          // O PDF conta a altura de baixo para cima; a página lida, de cima para baixo.
          top: -open.run.y - open.run.size * 0.75,
          bottom: -open.run.y + open.run.size * 0.2,
          confidence: 100,
        });
      open = null;
    };
    for (const run of line.sort((a, b) => a.x0 - b.x0)) {
      const each = (run.x1 - run.x0) / Math.max(1, run.text.length);
      let x = run.x0;
      const last = open as { x1: number } | null;
      if (last && run.x0 - last.x1 > run.size * 0.18) close();
      for (const part of run.text.split(/(\s+)/)) {
        const end = x + each * part.length;
        if (part.trim() === '') {
          if (part !== '') close();
        } else if (open) {
          const current: { text: string; x0: number; x1: number; run: Run } = open;
          open = { ...current, text: current.text + part, x1: end };
        } else open = { text: part, x0: x, x1: end, run };
        x = end;
      }
    }
    close();
  }
  return words;
}

/** O que a página herda da árvore quando não traz o próprio. */
const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'] as const;

/** Os dicionários das páginas, na ordem da árvore de páginas (ou na ordem do arquivo, sem a árvore). */
function pageDicts(pdf: ParsedPdf, max: number): string[] {
  const { objects } = pdf;
  const isPage = (text: string) => /\/Type\s*\/Page(?![A-Za-z])/.test(text);
  const root = [...objects.values()].find((t) => /\/Type\s*\/Catalog\b/.test(t));
  const pages = refOf(root ? dictValue(root, 'Pages') : null);
  const out: string[] = [];
  const seen = new Set<number>();
  const walk = (num: number, inherited: ReadonlyMap<string, string>): void => {
    const text = objects.get(num);
    if (!text || seen.has(num) || out.length >= max) return;
    seen.add(num);
    const own = INHERITED.map((key) => [key, dictValue(text, key)] as const);
    if (isPage(text)) {
      const missing = own.filter(([key, value]) => value === null && inherited.has(key));
      out.push(
        missing.length > 0
          ? text.replace(/<</, () => `<<${missing.map(([key]) => `/${key} ${inherited.get(key)!}`).join(' ')} `)
          : text,
      );
      return;
    }
    const next = new Map(inherited);
    for (const [key, value] of own) if (value !== null) next.set(key, value);
    for (const kid of refsOf(dictValue(text, 'Kids'))) walk(kid, next);
  };
  if (pages !== null) walk(pages, new Map([['Resources', '<<>>']]));
  return out.length > 0 ? out : [...objects.values()].filter(isPage).slice(0, max);
}

/** Do espaço do PDF para o da tela: o recorte da página na origem e a rotação dela desfeita. */
function pageFrame(reader: Reader, page: string): { frame: PageFrame; matrix: Matrix } {
  const box = (key: string): number[] | null => {
    const list = (reader.resolve(page, key) ?? '').match(/-?\d*\.?\d+/g)?.map(Number) ?? [];
    if (list.length !== 4) return null;
    const [a, b, c, d] = list as [number, number, number, number];
    const sides = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
    return sides[2]! - sides[0]! > 1 && sides[3]! - sides[1]! > 1 ? sides : null;
  };
  const [x0, y0, x1, y1] = (box('CropBox') ?? box('MediaBox') ?? [0, 0, 612, 792]) as [number, number, number, number];
  const [w, h] = [x1 - x0, y1 - y0];
  switch ((((Math.round(Number(reader.resolve(page, 'Rotate') ?? 0) / 90) || 0) % 4) + 4) % 4) {
    case 1:
      return { frame: { width: h, height: w }, matrix: [0, -1, 1, 0, -y0, x1] };
    case 2:
      return { frame: { width: w, height: h }, matrix: [-1, 0, 0, -1, x1, y1] };
    case 3:
      return { frame: { width: h, height: w }, matrix: [0, 1, -1, 0, y1, -x0] };
    default:
      return { frame: { width: w, height: h }, matrix: [1, 0, 0, 1, -x0, -y0] };
  }
}

/** A caixa de uma palavra na página da tela. */
export const wordBox = (w: Pick<DocumentWord, 'x0' | 'x1' | 'top' | 'bottom'>, frame: PageFrame): PageBox => ({
  x: w.x0 / frame.width,
  y: (w.top + frame.height) / frame.height,
  w: (w.x1 - w.x0) / frame.width,
  h: (w.bottom - w.top) / frame.height,
});

const numberIn = (dict: string, key: string): number => Number(dictValue(dict, key) ?? NaN);

/** As imagens grandes da página, só pelo dicionário: nada é descompactado aqui. */
function largeImages(
  reader: Reader,
  resources: string | null,
): { num: number; stream: RawStream; width: number; height: number }[] {
  return [...new Set(refsOf(resources ? reader.resolve(resources, 'XObject') : null))].flatMap((num) => {
    const stream = reader.pdf.streams.findLast((s) => s.num === num);
    if (!stream || !/\/Subtype\s*\/Image\b/.test(stream.dict)) return [];
    const width = numberIn(stream.dict, 'Width');
    const height = numberIn(stream.dict, 'Height');
    const large = Math.max(width, height) >= MIN_IMAGE_SIDE && Math.min(width, height) >= MIN_IMAGE_SIDE / 2;
    return large ? [{ num, stream, width, height }] : [];
  });
}

/** As que o reconhecimento de texto consegue abrir, dentro do teto do documento. */
function pageImages(reader: Reader, large: ReturnType<typeof largeImages>): (PdfPageImage & { num: number })[] {
  const { pdf, left } = reader;
  const images: (PdfPageImage & { num: number })[] = [];
  for (const { num, stream, width, height } of large) {
    if (left.images <= 0) break;
    const stored = pdf.bytes.subarray(stream.start, stream.end);
    const data = pdf.decrypt ? pdf.decrypt(stored, stream.num, stream.gen) : stored;
    const image = data && imageData(reader, stream.dict, data, width, height);
    // Cobra o teto mesmo quando a imagem não abre: descompactar já custou.
    left.images -= image ? image.data.length : MAX_IMAGE_BYTES / 4;
    if (image) images.push({ ...image, num });
  }
  return images;
}

function imageData(reader: Reader, dict: string, data: Buffer, width: number, height: number): PdfPageImage | null {
  const filters = [...(dictValue(dict, 'Filter') ?? '').matchAll(/\/?(\w+)/g)].map((m) => m[1]);
  let bytes = data;
  if (filters[0] === 'FlateDecode' && filters.length <= 2) {
    try {
      bytes = inflateSync(data, { maxOutputLength: MAX_IMAGE_BYTES });
    } catch {
      return null;
    }
    filters.shift();
  }
  if (filters[0] === 'DCTDecode' && filters.length === 1) return { format: 'jpeg', data: bytes, width, height };
  const parms = reader.resolve(dict, 'DecodeParms') ?? '';
  if (filters[0] === 'CCITTFaxDecode' && filters.length === 1)
    return numberIn(parms.replace(/^\[|\]$/g, ''), 'K') < 0
      ? { format: 'tiff', data: faxTiff(bytes, width, height, /\/BlackIs1\s+true/.test(parms)), width, height }
      : null;
  if (filters.length > 0) return null;
  const bits = numberIn(dict, 'BitsPerComponent');
  const space = reader.resolve(dict, 'ColorSpace') ?? '';
  const channels = /DeviceRGB|\/N\s+3\b/.test(space) || bytes.length >= width * height * 3 ? 3 : 1;
  if (bits === 1) {
    // No PBM o 1 é preto; no PDF, o 0.
    const row = Math.ceil(width / 8) + (Number(/\/Predictor\s+(\d+)/.exec(parms)?.[1] ?? 1) >= 10 ? 1 : 0);
    const flat = unpredict(bytes, Math.ceil(width / 8), row, height, 1);
    return (
      flat && {
        format: 'pnm',
        data: Buffer.concat([Buffer.from(`P4\n${width} ${height}\n`), flat.map((b) => b ^ 255)]),
        width,
        height,
      }
    );
  }
  if (bits !== 8 || /Indexed|DeviceCMYK|\/N\s+4\b/.test(space)) return null;
  const row = width * channels + (Number(/\/Predictor\s+(\d+)/.exec(parms)?.[1] ?? 1) >= 10 ? 1 : 0);
  const flat = unpredict(bytes, width * channels, row, height, channels);
  return (
    flat && {
      format: 'pnm',
      data: Buffer.concat([Buffer.from(`P${channels === 3 ? 6 : 5}\n${width} ${height}\n255\n`), flat]),
      width,
      height,
    }
  );
}

/** Desfaz os filtros de linha do PNG (`/Predictor` 10 a 15); sem eles, devolve os próprios bytes. */
function unpredict(data: Buffer, width: number, row: number, height: number, step: number): Buffer | null {
  if (data.length < row * height) return null;
  if (row === width) return data.subarray(0, width * height);
  const out = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++) {
    const kind = data[y * row]!;
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const left = x >= step ? out[at - step]! : 0;
      const up = y > 0 ? out[at - width]! : 0;
      const corner = y > 0 && x >= step ? out[at - width - step]! : 0;
      let guess = 0;
      if (kind === 1) guess = left;
      else if (kind === 2) guess = up;
      else if (kind === 3) guess = (left + up) >> 1;
      else if (kind === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[at] = data[y * row + 1 + x]! + guess;
    }
  }
  return out;
}

/** O fax G4 do escâner num TIFF de uma tira só (os dados são os mesmos; muda o envelope). */
function faxTiff(data: Buffer, width: number, height: number, blackIs1: boolean): Buffer {
  const tags: [number, number, number][] = [
    [256, 4, width],
    [257, 4, height],
    [258, 3, 1],
    [259, 3, 4],
    [262, 3, blackIs1 ? 1 : 0],
    [273, 4, 0],
    [278, 4, height],
    [279, 4, data.length],
  ];
  const head = Buffer.alloc(8 + 2 + tags.length * 12 + 4);
  head.write('II', 0, 'latin1');
  head.writeUInt16LE(42, 2);
  head.writeUInt32LE(8, 4);
  head.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, type, value], k) => {
    const at = 10 + k * 12;
    head.writeUInt16LE(tag, at);
    head.writeUInt16LE(type, at + 2);
    head.writeUInt32LE(1, at + 4);
    head.writeUInt32LE(tag === 273 ? head.length : value, at + 8);
  });
  return Buffer.concat([head, data]);
}

/**
 * As páginas do PDF já aberto: as palavras com a posição e, com `images`, as imagens das páginas escaneadas (só o reconhecimento
 * de texto as usa).
 */
export function pdfLayout(
  pdf: ParsedPdf,
  { images: wanted = true, frames = false, maxPages = MAX_PAGES }: LayoutOptions = {},
): PdfPageLayout[] {
  try {
    const reader = new Reader(pdf);
    let imagePages = 0;
    const contents = new Map(pdf.contents.map((c) => [c.num, c.data]));
    const used = new Set<number>();
    return pageDicts(pdf, maxPages).map((page) => {
      const screen = frames ? pageFrame(reader, page) : null;
      const { words, large } = readPage(reader, contents, used, page, screen?.matrix);
      const chars = words.reduce((sum, w) => sum + w.text.length, 0);
      const scanned = large.length > 0 && chars < SCANNED_TEXT_CHARS;
      const images = scanned && wanted && imagePages < MAX_IMAGE_PAGES ? pageImages(reader, large) : [];
      if (images.length > 0) imagePages++;
      return {
        words,
        scanned,
        images: images.map(({ num: _num, ...image }) => image),
        ...(screen ? { frame: screen.frame } : {}),
      };
    });
  } catch {
    return [];
  }
}

/** O texto e as imagens grandes de uma página. `placed` recebe onde cada recurso foi desenhado. */
function readPage(
  reader: Reader,
  contents: ReadonlyMap<number, string>,
  used: Set<number>,
  page: string,
  matrix?: Matrix,
  placed?: Map<string, Matrix>,
): { words: DocumentWord[]; large: ReturnType<typeof largeImages>; resources: string | null } {
  const { left, pdf } = reader;
  const resources = reader.resolve(page, 'Resources');
  const value = dictValue(page, 'Contents');
  const single = refOf(value);
  // `/Contents` é um stream, uma lista de streams ou a referência a uma lista.
  const refs = single !== null && !contents.has(single) ? refsOf(pdf.objects.get(single) ?? null) : refsOf(value);
  const runs: Run[] = [];
  /** O conteúdo de cada stream, enquanto couber no teto do documento. */
  const take = (num: number): string => {
    const text = contents.get(num) ?? '';
    if (text.length > left.content) return '';
    left.content -= text.length;
    return text;
  };
  const forms = refsOf(resources ? reader.resolve(resources, 'XObject') : null).filter((n) => contents.has(n));
  for (const num of refs) used.add(num);
  contentRuns(refs.map(take).join('\n'), reader.pageFonts(resources), runs, left, matrix, placed);
  // O formulário (modelo) tem os próprios recursos e o próprio sistema de posição.
  for (const num of forms.filter((n) => !used.has(n))) {
    used.add(num);
    const own = reader.resolve(reader.streamDict(num) ?? '', 'Resources');
    contentRuns(take(num), reader.pageFonts(own ?? resources), runs, left, matrix);
  }
  return { words: wordsOf(runs, matrix !== undefined), large: largeImages(reader, resources), resources };
}

/** As imagens de uma página escaneada (a partir de 1), uma página por vez, com o lugar de cada uma na página. */
export function pdfPageImages(pdf: ParsedPdf, number: number, maxPages: number): PlacedImage[] {
  try {
    const reader = new Reader(pdf);
    const page = pageDicts(pdf, maxPages)[number - 1];
    if (page === undefined) return [];
    const { frame, matrix } = pageFrame(reader, page);
    const placed = new Map<string, Matrix>();
    const contents = new Map([...pdf.contents, ...pdf.drawings].map((c) => [c.num, c.data]));
    const { large, resources } = readPage(reader, contents, new Set(), page, matrix, placed);
    const names = new Map(
      [
        ...((resources && reader.resolve(resources, 'XObject')) ?? '').matchAll(
          /\/([^\s/<>[\]()%{}]+)\s+(\d+)\s+\d+\s+R/g,
        ),
      ].map((m) => [Number(m[2]), m[1]!]),
    );
    return pageImages(reader, large).map(({ num, ...image }) => {
      const at = placed.get(names.get(num) ?? '');
      return { ...image, box: at ? imageBox(at, frame) : null };
    });
  } catch {
    return [];
  }
}

/** O quadrado de lado 1 em que a imagem é desenhada, na página da tela. Nulo se ela foi desenhada virada. */
function imageBox(at: Matrix, frame: PageFrame): PageBox | null {
  const [a, b, c, d, e, f] = at;
  if (a <= 0 || d <= 0 || Math.abs(b) > a * 0.02 || Math.abs(c) > d * 0.02) return null;
  return { x: e / frame.width, y: 1 - (f + d) / frame.height, w: a / frame.width, h: d / frame.height };
}
