import { type DocumentLine, type DocumentWord, linesOf } from './document-layout.js';
import type { PageBox } from './pdf-layout.js';

/**
 * (ADR-0067) O texto de um contrato com a origem de cada trecho: as linhas das páginas em sequência, sem o cabeçalho e o rodapé que
 * se repetem, e o caminho de volta de qualquer pedaço do texto para a página e as caixas das palavras. Só funções puras: rodam na
 * thread que abre o arquivo.
 */

export interface ContractWord extends DocumentWord {
  /** O lugar na página, de 0 a 1; nulo quando a imagem não diz (o trecho aparece sem destaque). */
  readonly box: PageBox | null;
}

export interface ContractPage {
  readonly number: number;
  readonly words: readonly ContractWord[];
}

/** De onde o valor saiu. O CPF e o RG de quem assina nunca entram abertos. */
export interface Excerpt {
  readonly page: number;
  readonly quote: string;
  readonly boxes: readonly PageBox[];
  /** A menor certeza das palavras do trecho: 100 no texto do PDF. */
  readonly confidence: number;
}

export interface TextLine {
  readonly page: number;
  readonly start: number;
  readonly end: number;
  readonly words: readonly ContractWord[];
  /** Início de cada palavra no texto corrido. */
  readonly at: readonly number[];
}

export interface Sentence {
  readonly start: number;
  readonly end: number;
  /** Sem acento e em minúsculas, com o mesmo tamanho do original. */
  readonly folded: string;
}

const MAX_QUOTE = 300;
const MAX_BOXES = 12;

/** Sem acento e em minúsculas, letra por letra: as posições continuam as mesmas do texto original. */
export function fold(text: string): string {
  let out = '';
  for (const ch of text) {
    const plain = ch === 'º' ? 'o' : ch === 'ª' ? 'a' : ch.normalize('NFD')[0]!.toLowerCase();
    out += plain.length === ch.length ? plain : ch;
  }
  return out;
}

/** O CPF com ou sem pontuação, com espaço no meio ou partido entre duas linhas. */
const CPF = /(?<![\d./-])\d{3}\s?[.,]?\s?\d{3}\s?[.,]?\s?\d{3}\s?[-–—./]?\s?\d{2}(?![\d/]|[.,]\d)/g;
const RG =
  /\b(RG|R\.G\.|Identidade)((?:\s*(?:n[ºo°.]*|:|sob|civil|RG))*\s*)(?:[A-Z]{2}\s?[-–.]?\s?)?\d[\d.\sxX-]{3,}[\dxX]/gi;
/** O documento pessoal de quem assina não interessa ao cadastro. */
export const maskPersonal = (text: string): string => text.replace(CPF, '•••').replace(RG, '$1$2•••');
/** O nome sem o CPF: a razão social do MEI termina com o número da pessoa. */
export const withoutPersonal = (text: string): string =>
  oneLine(maskPersonal(text).replace(/(?:\bCPF\b[\s:nNºo°.]*)?•••/g, ' ')).replace(/[\s,;:–-]+$/, '');

/** Uma linha, sem espaço sobrando. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

const HEADING =
  /^(clausula\s+[a-z0-9]+|anexo\s+([ivx]+|\d+|[a-z])\b|\d{1,2}(\.\d{1,2})*\s*[.)–-]\s*\S|\d{1,2}(\.\d{1,2})+\s+\S|§\s*\d|paragrafo\s+(unico|\w+)|[a-z]\)\s|[ivx]{1,5}\s*[-–)]\s)/;
const LABEL = /^[a-z][a-z /()-]{2,45}:(\s|$)/;
/** Pontos que não terminam a frase. */
const ABBREVIATION =
  /(?:^|[\s("'])(?:n|no|art|arts|sr|sra|srs|dr|dra|av|r|al|tv|rod|est|cj|ltda|s\.a|me|epp|inc|exmo|ex|obs|tel|fl|fls|pag|p|cel|ap|apto|bl|qd|lt|cep|c)$/;

export class ContractText {
  readonly text: string;
  readonly folded: string;
  /** Igual a `folded`, com espaço no lugar da quebra de linha que só segue o parágrafo. */
  readonly flat: string;
  readonly lines: readonly TextLine[];
  /** Onde estão os documentos pessoais: o trecho cortado no meio de um deles também sai mascarado. */
  private readonly personal: readonly { start: number; end: number }[];
  private parts: readonly Sentence[] | null = null;

  constructor(pages: readonly ContractPage[]) {
    const kept = withoutRunningLines(
      pages.map((page) => ({ page: page.number, lines: linesOf({ words: page.words }) as ContractLine[] })),
    );
    const lines: TextLine[] = [];
    let text = '';
    for (const { page, line } of kept) {
      // "contra-" no fim da linha e "tada" na outra são uma palavra só.
      const first = line.words[0]!.text;
      const broken = /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(first);
      if (broken) text = text.slice(0, -1);
      else if (text !== '') text += '\n';
      const start = text.length;
      const at: number[] = [];
      line.words.forEach((word, i) => {
        if (i > 0) text += ' ';
        at.push(text.length);
        text += word.text;
      });
      lines.push({ page, start, end: text.length, words: line.words, at });
    }
    this.text = text;
    this.folded = fold(text);
    this.flat = this.folded.replace(/\n/g, (_, at: number) => (this.startsItem(at + 1) ? '\n' : ' '));
    this.lines = lines;
    this.personal = [CPF, RG].flatMap((re) =>
      [...text.matchAll(re)].map((m) => ({
        start: m.index + (m[1] === undefined ? 0 : m[1].length + m[2]!.length),
        end: m.index + m[0].length,
      })),
    );
  }

  /** O pedaço do texto, sem CPF nem RG. */
  private open(start: number, end: number): string {
    const hidden = this.personal
      .filter((p) => p.start < end && p.end > start)
      .sort((a, b) => a.start - b.start || b.end - a.end);
    let out = '';
    let at = start;
    for (const p of hidden) {
      if (p.end <= at) continue;
      if (p.start >= at) out += this.text.slice(at, p.start);
      out += '•••';
      at = p.end;
    }
    return out + this.text.slice(at, Math.max(at, end));
  }

  /** A linha abre outra cláusula, outro item ou outro rótulo ("Fim: …"). */
  private startsItem(at: number): boolean {
    const next = this.folded.slice(at, at + 80);
    return HEADING.test(next) || LABEL.test(next);
  }

  /** As frases do texto: terminam no ponto, no ponto e vírgula ou onde começa outro item, cláusula ou rótulo. */
  get sentences(): readonly Sentence[] {
    if (this.parts) return this.parts;
    const { folded } = this;
    const out: Sentence[] = [];
    let start = 0;
    const cut = (end: number): void => {
      if (folded.slice(start, end).trim() !== '') out.push({ start, end, folded: folded.slice(start, end) });
      start = end;
    };
    for (let i = 0; i < folded.length; i++) {
      const ch = folded[i]!;
      if (ch === '\n') {
        if (this.startsItem(i + 1)) cut(i + 1);
      } else if ((ch === ';' || ch === '.') && /\s/.test(folded[i + 1] ?? ' ')) {
        if (ch === '.' && (ABBREVIATION.test(folded.slice(Math.max(0, i - 8), i)) || this.isNumbering(start, i)))
          continue;
        cut(i + 1);
      }
    }
    cut(folded.length);
    this.parts = out;
    return out;
  }

  /** As frases fora dos trechos dados (as tabelas): a que encosta neles fica só com a parte de fora. */
  sentencesOutside(spans: readonly { readonly start: number; readonly end: number }[]): Sentence[] {
    return this.sentences.flatMap((s) => {
      let pieces = [{ start: s.start, end: s.end }];
      for (const span of spans)
        pieces = pieces.flatMap((p) =>
          span.start >= p.end || span.end <= p.start
            ? [p]
            : [
                { start: p.start, end: span.start },
                { start: span.end, end: p.end },
              ].filter((x) => x.end > x.start),
        );
      return pieces
        .map((p) => ({ ...p, folded: this.folded.slice(p.start, p.end) }))
        .filter((p) => p.folded.trim() !== '');
    });
  }

  /** "1." ou "5.2." no começo da frase é o número do item, não o fim dela. */
  private isNumbering(start: number, at: number): boolean {
    return /^\s*(clausula\s+)?\d{1,2}(\.\d{1,2})*$/.test(this.folded.slice(start, at));
  }

  sentenceAt(position: number): Sentence {
    const all = this.sentences;
    return all.findLast((s) => s.start <= position) ?? { start: 0, end: this.text.length, folded: this.folded };
  }

  lineAt(position: number): TextLine | undefined {
    return this.lines.findLast((l) => l.start <= position);
  }

  /** A origem do pedaço `[start, end)`: a página, as caixas das palavras e a frase em volta. */
  excerpt(start: number, end: number): Excerpt {
    const touched = this.lines.filter((l) => l.end > start && l.start < end);
    const page = touched[0]?.page ?? 1;
    let confidence = 100;
    const boxes: PageBox[] = [];
    for (const line of touched) {
      const words = line.words.filter((w, i) => line.at[i]! < end && line.at[i]! + w.text.length > start);
      for (const w of words) confidence = Math.min(confidence, w.confidence);
      const box = unionBox(words.flatMap((w) => (w.box ? [w.box] : [])));
      if (line.page === page && box && boxes.length < MAX_BOXES) boxes.push(box);
    }
    return { page, quote: this.quote(start, end), boxes, confidence: Math.round(confidence) };
  }

  private quote(start: number, end: number): string {
    const sentence = this.sentenceAt(start);
    let from = Math.min(sentence.start, start);
    let to = Math.max(sentence.end, end);
    if (to - from > MAX_QUOTE) {
      const room = Math.max(0, MAX_QUOTE - (end - start));
      from = Math.max(from, start - Math.floor(room / 2));
      to = Math.min(to, Math.max(end, from + MAX_QUOTE));
      // Só palavras inteiras.
      while (from > sentence.start && !/\s/.test(this.text[from - 1]!)) from--;
      while (to < sentence.end && !/\s/.test(this.text[to]!)) to++;
    }
    const cut = oneLine(this.open(from, to));
    return `${from > sentence.start ? '… ' : ''}${cut}${to < sentence.end ? ' …' : ''}`.slice(0, MAX_QUOTE * 2);
  }
}

export const unionBox = (boxes: readonly PageBox[]): PageBox | null => {
  if (boxes.length === 0) return null;
  const clamp = (n: number): number => Math.min(1, Math.max(0, n));
  const x0 = clamp(Math.min(...boxes.map((b) => b.x)));
  const y0 = clamp(Math.min(...boxes.map((b) => b.y)));
  const x1 = clamp(Math.max(...boxes.map((b) => b.x + b.w)));
  const y1 = clamp(Math.max(...boxes.map((b) => b.y + b.h)));
  const short = (n: number): number => Math.round(n * 10_000) / 10_000;
  return { x: short(x0), y: short(y0), w: short(x1 - x0), h: short(y1 - y0) };
};

interface ContractLine extends DocumentLine {
  readonly words: readonly ContractWord[];
}

const PAGE_NUMBER = /^((pagina|pag|fls?|folha)\.?\s*)?\d{1,3}(\s*(\/|de)\s*\d{1,3})?$/;
/** O cabeçalho de uma tabela que continua não é o cabeçalho da folha. */
const TABLE_HEADER = /\b(preco|valor|vacina|imunizante|servico|dose|doses)\b/;

/** Tira a numeração e o que se repete no alto e no pé das folhas, para a cláusula não ser cortada no meio. */
function withoutRunningLines(
  pages: readonly { page: number; lines: readonly ContractLine[] }[],
): { page: number; line: ContractLine }[] {
  const key = (line: ContractLine): string => fold(line.words.map((w) => w.text).join(' ')).replace(/\d+/g, '#');
  const seen = new Map<string, number>();
  const edge = (lines: readonly ContractLine[]): Set<ContractLine> =>
    new Set(lines.length > 8 ? [...lines.slice(0, 3), ...lines.slice(-3)] : lines.slice(0, 1).concat(lines.slice(-1)));
  for (const { lines } of pages) {
    for (const text of new Set([...edge(lines)].map(key))) seen.set(text, (seen.get(text) ?? 0) + 1);
  }
  const often = Math.max(3, Math.ceil(pages.length * 0.5));
  return pages.flatMap(({ page, lines }) => {
    const edges = edge(lines);
    return lines
      .filter((line) => {
        if (!edges.has(line)) return true;
        const text = key(line);
        if (PAGE_NUMBER.test(fold(line.words.map((w) => w.text).join(' ')))) return false;
        return (seen.get(text) ?? 0) < often || TABLE_HEADER.test(text);
      })
      .map((line) => ({ page, line }));
  });
}

// ---------------------------------------------------------------- valores no texto

const MONTHS = [
  'janeiro',
  'fevereiro',
  'marco',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];
const DATE = new RegExp(
  `(?<!\\d)(?:(\\d{1,2})\\s*[/.-]\\s*(\\d{1,2})\\s*[/.-]\\s*(\\d{4})|(\\d{1,2})o?\\s+(?:dias?\\s+)?(?:do mes\\s+)?de\\s+(${MONTHS.join('|')})\\s+(?:do ano\\s+)?(?:de\\s+)?(\\d{4}))(?!\\d)`,
  'g',
);

export interface FoundDate {
  readonly iso: string;
  readonly start: number;
  readonly end: number;
}

/** As datas escritas no trecho (sem acento), com a posição. Data que não existe fica de fora. */
export function datesIn(folded: string, offset = 0): FoundDate[] {
  return [...folded.matchAll(DATE)].flatMap((m) => {
    const day = Number(m[1] ?? m[4]);
    const month = m[2] ? Number(m[2]) : MONTHS.indexOf(m[5]!) + 1;
    const year = Number(m[3] ?? m[6]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (year < 2000 || year > 2100 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return [];
    return [{ iso: date.toISOString().slice(0, 10), start: offset + m.index, end: offset + m.index + m[0].length }];
  });
}

const UNITS = ['zero', 'um', 'dois', 'tres', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze'];
const TENS: Record<string, number> = {
  quinze: 15,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  sessenta: 60,
  noventa: 90,
  cento: 100,
};
const WRITTEN =
  'quarenta\\s+e\\s+cinco|cento\\s+e\\s+vinte|cento\\s+e\\s+oitenta|vinte\\s+e\\s+quatro|trinta\\s+e\\s+seis|' +
  [...UNITS.slice(1), 'uma', 'duas', ...Object.keys(TENS)].join('|');
/** Uma quantidade: "30", "30 (trinta)", "trinta (30)" ou "trinta". Dois grupos de captura. */
export const COUNT = `(?:(\\d{1,4})(?:\\s*\\([^)]{1,40}\\))?|(${WRITTEN})(?:\\s*\\(\\s*\\d{1,4}\\s*\\))?)`;

export function countOf(digits: string | undefined, words: string | undefined): number | null {
  if (digits) return Number(digits);
  if (!words) return null;
  return words.split(/\s+e\s+/).reduce((sum, w) => {
    const word = w.trim();
    if (word === 'oitenta') return sum + 80;
    const unit = UNITS.indexOf(word === 'uma' ? 'um' : word === 'duas' ? 'dois' : word);
    return sum + (unit >= 0 ? unit : (TENS[word] ?? 0));
  }, 0);
}

/** "2%", "2,00%", "2% (dois por cento)", "2 (dois) por cento". Um grupo. */
export const PERCENT = '(\\d{1,3}(?:[.,]\\d{1,4})?)\\s*(?:\\([^)]{1,60}\\)\\s*)?(?:%|por cento)';
export const percentOf = (text: string): string | null => {
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) && value >= 0 && value <= 999 ? value.toFixed(2) : null;
};

/** "R$ 1.250,00". O reconhecimento de imagem às vezes lê o cifrão como S. */
export const MONEY = 'r[$s]\\s*(\\d{1,3}(?:\\.\\d{3})+(?:,\\d{2})?|\\d{1,9}(?:,\\d{2})?)(?![\\d,.]\\d)';
export const moneyOf = (text: string): string | null => {
  const plain = text.replace(/\./g, '').replace(',', '.');
  return /^\d{1,9}(\.\d{2})?$/.test(plain) ? Number(plain).toFixed(2) : null;
};
