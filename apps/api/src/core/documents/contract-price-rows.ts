import type { ContractPriceKind } from '@sl/contracts';
import {
  type ContractText,
  type ContractWord,
  countOf,
  type Excerpt,
  fold,
  maskPersonal,
  oneLine,
  type TextLine,
} from './contract-text.js';

/**
 * (ADR-0067) Os preços do contrato: a tabela, mesmo quando continua na outra folha, e o preço escrito no meio da cláusula. A dose
 * avulsa e o pacote ficam separados, e o total do pacote nunca vira preço por dose. Dúvida vira aviso para a pessoa, não valor:
 * quando não dá para saber qual é o preço, ele fica em branco, com o motivo.
 */
export interface PriceFound {
  readonly description: string;
  /** Pelo texto; nulo quando ele não diz (o catálogo decide). */
  readonly itemKind: ContractPriceKind | null;
  /** Doses do pacote; 1 na dose avulsa e no serviço. */
  readonly quantity: number;
  /** Por dose ou serviço; no pacote, o total. */
  readonly price: string | null;
  readonly listPrice: string | null;
  readonly discountPercent: string | null;
  readonly paymentMethod: string | null;
  readonly unitText: string | null;
  readonly issue: string | null;
  /** O texto manda tirar o item da tabela (aditivo). */
  readonly removed: boolean;
  readonly source: Excerpt;
}

type Column = 'name' | 'doses' | 'price' | 'package' | 'list' | 'discount' | 'payment' | 'unit' | 'other';
interface HeaderColumn {
  readonly kind: Column;
  readonly x0: number;
  readonly x1: number;
  readonly text: string;
}
interface Cell {
  readonly text: string;
  readonly folded: string;
  readonly x0: number;
  readonly x1: number;
}

const AMOUNT = /(?:r[$s]\s*)?(\d{1,3}(?:\.\d{3})+,\d{2}|\d{1,6},\d{2})(?!\s*%|\d)/;
const WHOLE = /r[$s]\s*(\d{1,3}(?:\.\d{3})*)(?![\d,.])/;
const amountIn = (folded: string): string | null => {
  const m = AMOUNT.exec(folded) ?? WHOLE.exec(folded);
  if (!m) return null;
  const value = Number(m[1]!.replace(/\./g, '').replace(',', '.'));
  return value > 0 ? value.toFixed(2) : null;
};

const NAME_HEAD =
  /\b(vacinas?|imunizantes?|imunobiologicos?|descricao|itens|item|servicos?|produtos?|pacotes?|combos?|procedimentos?|exames?)\b/;
const MONEY_HEAD = /\b(precos?|valor(?:es)?|unitario|total|r\$|desconto|desc|avulsa|convenio|tabela|particular)\b/;

function columnKind(folded: string): Column {
  const text = oneLine(folded);
  if (/forma\s+de\s+pagamento|condic(?:ao|oes)|^pagamento/.test(text)) return 'payment';
  if (/%|\bdesc(onto)?\b/.test(text) && !/\b(com|preco|valor)\b/.test(text)) return 'discount';
  const money =
    /\b(precos?|valor(es)?|unitario|total|r\$|avulsa|convenio|conveniad[oa]s?|colaborador(es)?|particular|balcao)\b/.test(
      text,
    );
  if (money && /\b(pacotes?|combos?|esquema|total)\b/.test(text)) return 'package';
  if (money && /\b(cheio|de\s+tabela|tabela|balcao|particular|normal|sem\s+desconto|publico)\b/.test(text))
    return 'list';
  if (/^(n[o°.]*\s*(?:de\s+)?)?(doses?|qtd\.?|quant\.?|quantidade|esquema)(\s+(?:de\s+)?doses?)?$/.test(text))
    return 'doses';
  if (money || /\b(por|cada)\s+dose\b/.test(text)) return 'price';
  if (NAME_HEAD.test(text)) return 'name';
  if (/\b(unidade|local|filial)\b/.test(text)) return 'unit';
  return 'other';
}

/** As palavras da linha em células: o vão maior que o de um espaço abre outra. */
function cellsOf(words: readonly ContractWord[]): Cell[] {
  const cells: { words: ContractWord[]; x1: number }[] = [];
  for (const word of words) {
    const last = cells.at(-1);
    const size = word.bottom - word.top;
    if (last && word.x0 - last.x1 < size * 0.95) {
      last.words.push(word);
      last.x1 = Math.max(last.x1, word.x1);
    } else cells.push({ words: [word], x1: word.x1 });
  }
  const joined = cells.map((c) => {
    const text = c.words.map((w) => w.text).join(' ');
    return { text, folded: fold(text), x0: c.words[0]!.x0, x1: c.x1 };
  });
  // "R$      250,00": o cifrão alinhado à esquerda da coluna volta para o valor.
  return joined.reduce<Cell[]>((out, cell) => {
    const last = out.at(-1);
    if (last && /^r[$s]$/.test(last.folded.trim()) && /^\d/.test(cell.folded))
      out[out.length - 1] = {
        text: `${last.text} ${cell.text}`,
        folded: `${last.folded} ${cell.folded}`,
        x0: last.x0,
        x1: cell.x1,
      };
    else out.push(cell);
    return out;
  }, []);
}

/** O cabeçalho, que pode ocupar até três linhas: as células de cima e de baixo que se sobrepõem são a mesma coluna. */
function headerColumns(lines: readonly TextLine[]): HeaderColumn[] {
  const columns: { text: string; x0: number; x1: number }[] = [];
  for (const line of lines)
    for (const cell of cellsOf(line.words)) {
      const same = columns.find((c) => Math.min(c.x1, cell.x1) - Math.max(c.x0, cell.x0) > 0);
      if (same) {
        same.text += ` ${cell.folded}`;
        same.x0 = Math.min(same.x0, cell.x0);
        same.x1 = Math.max(same.x1, cell.x1);
      } else columns.push({ text: cell.folded, x0: cell.x0, x1: cell.x1 });
    }
  return columns.sort((a, b) => a.x0 - b.x0).map((c) => ({ ...c, kind: columnKind(c.text) }));
}

/** Um título em cima da tabela ("Preços das vacinas") atravessa as colunas; uma linha do cabeçalho fica em cima da coluna dela. */
function titled(head: readonly TextLine[]): boolean {
  if (head.length === 1) return false;
  return head.some((line) => {
    const cells = cellsOf(line.words);
    if (cells.some((c) => c.text.length > 45 || /\d{3}/.test(c.text))) return true;
    if (cells.length !== 1) return false;
    const others = headerColumns(head.filter((l) => l !== line));
    return others.filter((c) => Math.min(c.x1, cells[0]!.x1) - Math.max(c.x0, cells[0]!.x0) > 0).length !== 1;
  });
}

const isHeader = (folded: string): boolean =>
  NAME_HEAD.test(folded) && MONEY_HEAD.test(folded) && amountIn(folded) === null && folded.length < 160;
const SECTION =
  /^(?:tabela\s+de\s+)?(pacotes?|combos?|doses?\s+avulsas?|vacinas?(?:\s+avulsas?)?|servicos?|procedimentos|exames)\b[^.;]{0,40}$/;
const ENDS =
  /^(clausula|paragrafo|§|obs|observac|\d{1,2}(\.\d{1,2})+\s|as\s+partes|e,?\s+por\s+estarem|testemunhas|assinatura|total\s+geral)/;

interface Section {
  readonly kind: ContractPriceKind;
  /** "Doses avulsas": o preço é de uma dose. Só "Vacinas" não diz isso. */
  readonly single: boolean;
}
const sectionOf = (folded: string): Section | null => {
  const kind = /pacote|combo/.test(folded)
    ? 'package'
    : /servico|procedimento|exame/.test(folded)
      ? 'service'
      : /dose|vacina/.test(folded)
        ? 'vaccine'
        : null;
  return kind && { kind, single: /avulsa/.test(folded) };
};

const PER_DOSE = /\bunitari[oa]\b|\b(?:por|cada|da|de|uma)\s+dose\b|\bavulsa\b|\bdose$/;

/** O que sobra do título da coluna de preço sem as palavras de preço: "Preço Ponta Verde" → "ponta verde". */
const columnLabel = (text: string): string =>
  oneLine(
    text.replace(
      /\b(?:precos?|valor(?:es)?|unitari[oa]|total|avulsa|doses?|pacotes?|combos?|esquema|completo|convenio|unidades?|clinica|filial|por|para|n?[ao]s?|d[aeo]s?|em)\b|r[$s]|[()/:–-]/g,
      ' ',
    ),
  );
/** Títulos que não são de unidade: forma de pagamento ou tipo de pessoa. */
const NOT_A_PLACE =
  /\b(vista|prazo|pix|cartao|credito|debito|boleto|dinheiro|especie|parcelad[oa]|colaborador(?:es)?|funcionari[oa]s?|dependentes?|titular(?:es)?|associad[oa]s?|beneficiari[oa]s?|conveniad[oa]s?|criancas?|adult[oa]s?|pediatric[oa]|infantil|idos[oa]s?|final|com|sem|desconto|novo|atual|anterior|antigo|vigente)\b/;

/** "3 doses", "3 (três) doses", "pacote com 3". */
export function dosesIn(folded: string): number | null {
  const m =
    /(?:(\d{1,2})(?:\s*\([^)]{1,20}\))?|\b(duas|tres|quatro|cinco|seis)(?:\s*\(\d{1,2}\))?)\s*doses?\b/.exec(folded) ??
    /\b(?:pacote|combo|esquema)\s+(?:com|de)\s+(?:(\d{1,2})|(duas|tres|quatro|cinco|seis))\b(?!\s*(?:meses|anos|mes|ano))/.exec(
      folded,
    );
  const count = m ? countOf(m[1], m[2]) : null;
  return count !== null && count >= 1 && count <= 50 ? count : null;
}

interface Table {
  readonly rows: PriceFound[];
  /** Os trechos do texto que são tabela, para a leitura das cláusulas não os repetir. */
  readonly spans: { start: number; end: number }[];
}

interface Money {
  readonly column: HeaderColumn;
  readonly amount: string;
}
interface Draft {
  cells: Map<Column, string>;
  /** Todos os valores da linha, cada um com a coluna dele. */
  money: Money[];
  lines: TextLine[];
  section: Section | null;
}

export function readPriceTables(doc: ContractText): Table {
  const rows: PriceFound[] = [];
  const spans: { start: number; end: number }[] = [];
  const { lines } = doc;
  const foldedLine = (line: TextLine): string => doc.folded.slice(line.start, line.end);
  let columns: HeaderColumn[] | null = null;
  let section: Section | null = null;
  let open: Draft | null = null;
  let idle = 0;
  let start = 0;
  const flush = (): void => {
    if (open) rows.push(...rowsOf(doc, open, columns ?? []));
    open = null;
  };
  const close = (end: number): void => {
    flush();
    if (columns) spans.push({ start, end });
    columns = null;
    section = null;
    idle = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const folded = foldedLine(line);
    // O cabeçalho numa linha só, ou partido em duas ou três.
    const height = [1, 2, 3].find((n) => {
      const head = lines.slice(i, i + n);
      return (
        head.length === n &&
        head.every((l) => l.page === line.page && amountIn(foldedLine(l)) === null && !ENDS.test(foldedLine(l))) &&
        isHeader(head.map(foldedLine).join(' ')) &&
        (n > 1 || cellsOf(head[0]!.words).length >= 2) &&
        !titled(head) &&
        headerColumns(head).filter((c) => c.kind !== 'other').length >= 2 &&
        headerColumns(head).some((c) => c.kind === 'name') &&
        headerColumns(head).some((c) => c.kind === 'price' || c.kind === 'package' || c.kind === 'list')
      );
    });
    if (height !== undefined) {
      const next = headerColumns(lines.slice(i, i + height));
      // O mesmo cabeçalho no alto da folha seguinte continua a tabela.
      if (columns && line.page !== lines[i - 1]?.page) flush();
      else {
        if (columns) close(line.start);
        start = line.start;
        const above = lines[i - 1] ? foldedLine(lines[i - 1]!) : '';
        section = SECTION.test(above) ? sectionOf(above) : null;
      }
      columns = next;
      i += height - 1;
      continue;
    }
    if (!columns) continue;
    const placed = place(line, columns);
    // "1.1  Hepatite B  R$ 250,00" é uma linha numerada da tabela, e não a cláusula 1.1.
    const numbered = /^\d{1,2}(\.\d{1,2})+\s/.test(folded) && placed.money.length > 0 && placed.cells.has('name');
    if ((ENDS.test(folded) && !numbered) || (/^anexo\b/.test(folded) && amountIn(folded) === null)) {
      close(line.start);
      continue;
    }
    if (placed.money.length > 0) {
      flush();
      idle = 0;
      open = { ...placed, lines: [line], section };
      continue;
    }
    const name = placed.cells.get('name') ?? '';
    if (SECTION.test(folded) && !/\d+\s*dose/.test(folded)) {
      flush();
      section = sectionOf(folded);
      idle = 0;
      continue;
    }
    const previous = lines[i - 1];
    const near =
      open &&
      previous &&
      previous.page === line.page &&
      line.words[0]!.top - previous.words[0]!.bottom < (line.words[0]!.bottom - line.words[0]!.top) * 0.8;
    // O nome ou a condição que quebrou de linha dentro da célula.
    if (open && near && idle < 3 && placed.cells.size > 0 && folded.length < 140) {
      const row: Draft = open;
      for (const [kind, text] of placed.cells) row.cells.set(kind, `${row.cells.get(kind) ?? ''} ${text}`.trim());
      row.lines.push(line);
      idle++;
      continue;
    }
    // O nome sozinho, com o valor na linha de baixo (a célula do nome tem duas linhas).
    const below = lines[i + 1];
    if (
      name &&
      folded.length < 100 &&
      below &&
      !place(below, columns).cells.get('name') &&
      place(below, columns).money.length > 0
    ) {
      flush();
      const next = place(below, columns);
      next.cells.set('name', name);
      open = { ...next, lines: [line, below], section };
      idle = 0;
      i++;
      continue;
    }
    if (++idle > 2 || folded.length > 140) close(line.start);
  }
  close(doc.text.length);
  return { rows, spans };
}

/** Cada célula na coluna mais próxima do cabeçalho; um valor em reais nunca cai na coluna do nome. */
function place(line: TextLine, columns: readonly HeaderColumn[]): { cells: Map<Column, string>; money: Money[] } {
  const cells = new Map<Column, string>();
  const money: Money[] = [];
  const isMoney = (c: Column): boolean => c === 'price' || c === 'package' || c === 'list';
  for (const cell of cellsOf(line.words)) {
    const amount = amountIn(cell.folded);
    const wholeCell = amount !== null && /^[\sr$s\d.,]+$/.test(cell.folded);
    const options = columns.filter((c) =>
      wholeCell ? isMoney(c.kind) : !isMoney(c.kind) || amount !== null || /^[-–—*\s]+$|consult/.test(cell.folded),
    );
    const center = (cell.x0 + cell.x1) / 2;
    const distance = (c: HeaderColumn): number => {
      const overlap = Math.min(c.x1, cell.x1) - Math.max(c.x0, cell.x0);
      return overlap > 0
        ? -overlap / Math.min(c.x1 - c.x0, cell.x1 - cell.x0)
        : Math.min(Math.abs(center - c.x0), Math.abs(center - c.x1));
    };
    const best = [...options].sort((a, b) => distance(a) - distance(b))[0];
    if (!best) continue;
    if (amount !== null && isMoney(best.kind)) {
      money.push({ column: best, amount });
      if (cells.has(best.kind)) continue;
    }
    cells.set(best.kind, `${cells.get(best.kind) ?? ''} ${cell.text}`.trim());
  }
  return { cells, money };
}

const percentIn = (folded: string): string | null => {
  const m = /(\d{1,2}(?:[.,]\d{1,2})?)\s*%?/.exec(folded);
  const value = m ? Number(m[1]!.replace(',', '.')) : NaN;
  return value > 0 && value < 100 ? value.toFixed(2) : null;
};
const clean = (text: string, max: number): string | null =>
  oneLine(maskPersonal(text).replace(/\.{3,}|_{3,}/g, ' '))
    .replace(/^[\s–:;,.-]+|[\s–:;,-]+$/g, '')
    .slice(0, max) || null;

/** Uma coluna de preço por unidade ("Preço Serraria | Preço Ponta Verde"): os nomes, ou nulo quando não é esse o caso. */
function placeColumns(draft: Draft, columns: readonly HeaderColumn[]): string[] | null {
  const repeated = (['price', 'package'] as const).filter((k) => columns.filter((c) => c.kind === k).length > 1);
  if (repeated.length === 0 || draft.cells.has('unit')) return null;
  const labels = columns.filter((c) => repeated.some((k) => k === c.kind)).map((c) => columnLabel(c.text));
  const unique = [...new Set(labels)];
  return unique.length > 1 && unique.every((l) => /[a-z]{3}/.test(l) && !NOT_A_PLACE.test(l)) ? unique : null;
}

/** As linhas de preço de uma linha da tabela: com a dose avulsa e o pacote lado a lado, são duas. */
function rowsOf(doc: ContractText, draft: Draft, columns: readonly HeaderColumn[]): PriceFound[] {
  const places = placeColumns(draft, columns);
  if (places)
    return places.flatMap((label) => {
      const own = columns.filter((c) => (c.kind !== 'price' && c.kind !== 'package') || columnLabel(c.text) === label);
      const money = draft.money.filter((m) => own.includes(m.column));
      const cells = new Map([...draft.cells].filter(([kind]) => kind !== 'price' && kind !== 'package'));
      for (const m of money) if (m.column.kind !== 'list') cells.set(m.column.kind, `R$ ${m.amount.replace('.', ',')}`);
      cells.set('unit', label);
      return cells.has('price') || cells.has('package') ? rowsOf(doc, { ...draft, cells, money }, own) : [];
    });
  const get = (kind: Column): string => draft.cells.get(kind) ?? '';
  const amount = (kind: Column): string | null => amountIn(fold(get(kind)));
  const description = clean(get('name').replace(/^\d{1,3}(?:\.\d{1,2})*\s*[.)–-]?\s+(?=\D)/, ''), 300);
  if (!description) return [];
  const folded = fold(description);
  const at = { start: draft.lines[0]!.start, end: draft.lines.at(-1)!.end };
  const written =
    dosesIn(folded) ??
    (/^\D*\d{1,2}\D*$/.test(get('doses')) ? Number(/\d{1,2}/.exec(get('doses'))![0]) : dosesIn(fold(get('doses'))));
  const isPackage = /\b(pacote|combo|kit|esquema\s+completo)\b/.test(folded) || draft.section?.kind === 'package';
  const isSingle = /\b(dose\s+avulsa|avulsa|por\s+dose|dose\s+unica)\b/.test(folded) || draft.section?.single === true;
  const discount = percentIn(fold(get('discount')));
  const list = amount('list');
  const base = {
    description,
    paymentMethod: clean(get('payment'), 120),
    unitText: clean(get('unit'), 120),
    removed: false,
    source: { ...doc.excerpt(at.start, at.end), quote: rowQuote(draft) },
  };
  // Dois preços para o mesmo item, sem o título dizer de quem é cada um: a pessoa informa o que vale.
  const doubtful = (['price', 'package'] as const).some(
    (k) => new Set(draft.money.filter((m) => m.column.kind === k).map((m) => m.amount)).size > 1,
  );
  const make = (
    kind: ContractPriceKind | null,
    quantity: number,
    price: string | null,
    extra: string[] = [],
  ): PriceFound => {
    const own = doubtful ? ['Há mais de um preço na mesma linha do PDF. Informe o do convênio.', ...extra] : [...extra];
    let final = doubtful ? null : price;
    if (doubtful) {
      // Sem conta nenhuma sobre um valor em dúvida.
    } else if (final === null && list !== null && discount !== null) {
      final = discounted(list, discount);
      own.push(`Preço calculado: ${br(list)} menos ${discount.replace('.', ',')}%. O PDF não traz o valor final.`);
    } else if (
      final !== null &&
      list !== null &&
      discount !== null &&
      Math.abs(Number(discounted(list, discount)) - Number(final)) > 0.02
    )
      own.push('O desconto impresso não bate com o preço final. Vale o preço final escrito no PDF.');
    // O preço cheio menor que o cobrado não é preço cheio.
    const cheio = list !== null && final !== null && Number(list) < Number(final) ? null : list;
    return {
      ...base,
      itemKind: kind,
      quantity,
      price: final,
      listPrice: cheio,
      discountPercent: discount,
      issue: own.join(' ') || null,
    };
  };
  const kindHere = draft.section?.kind ?? null;
  const single = amount('price');
  const total = amount('package');
  const hasSingle = columns.some((c) => c.kind === 'price');
  if (single !== null && total !== null) {
    // Uma dose só, com unitário e total iguais, é a mesma linha.
    if (!isPackage && (written === null || written === 1) && single === total) return [make(kindHere, 1, single)];
    return [
      ...(isPackage ? [] : [make(kindHere === 'service' ? 'service' : 'vaccine', 1, single)]),
      make('package', written ?? 1, total, written === null ? ['O PDF não diz quantas doses o pacote tem.'] : []),
    ];
  }
  const value = single ?? total;
  if (isPackage || (total !== null && single === null && !isSingle && hasSingle))
    return [
      make('package', written ?? 1, value, written === null ? ['O PDF não diz quantas doses o pacote tem.'] : []),
    ];
  // "Hepatite B — 3 doses — R$ 690,00": o texto não diz se o valor é de cada dose ou do total.
  if (written !== null && written > 1 && !isSingle && value !== null) {
    const perDose = columns.some((c) => c.kind === 'price' && PER_DOSE.test(oneLine(c.text)));
    return perDose
      ? [make('vaccine', 1, value)]
      : [
          make(null, written, value, [
            `O PDF fala em ${String(written)} doses. Confira se o valor é de cada dose ou do pacote.`,
          ]),
        ];
  }
  return [make(isSingle ? 'vaccine' : kindHere, 1, value)];
}

const rowQuote = (draft: Draft): string =>
  maskPersonal(
    draft.lines
      .map((l) =>
        cellsOf(l.words)
          .map((c) => c.text)
          .join(' | '),
      )
      .join(' '),
  ).slice(0, 300);
const br = (money: string): string => `R$ ${money.replace('.', ',')}`;

/** O preço com o desconto, em centavos inteiros. */
export function discounted(list: string, percent: string): string {
  const cents = Math.round(Number(list) * 100);
  const off = Math.round(Number(percent) * 100);
  return (Math.round((cents * (10_000 - off)) / 10_000) / 100).toFixed(2);
}

// ---------------------------------------------------------------- preço no meio da cláusula

const IN_TEXT = /r[$s]\s*(\d{1,3}(?:\.\d{3})+(?:,\d{2})?|\d{1,6}(?:,\d{2})?)(?![\d,.]\d)/g;
const ITEM =
  /\b(?:vacinas?|imunizantes?|servicos?\s+de|consultas?\s+de|exames?\s+de)\s+(?:contra\s+(?:a\s+|o\s+)?|d[aeo]\s+)?((?:[a-z0-9-]+)(?:\s+(?!(?:no|na|nos|nas|em|por|pel[oa]|com|sera|fica[a-z]*|passa[a-z]*|tera|custa[a-z]*|vale[a-z]*|r[$s]?|cujo|e|que|ao|a|o|valor|preco|doses?|avulsa|pacote|para)\b)[a-z0-9()-]+){0,4})/;

/** O valor citado só para comparar. */
const BEFORE_VALUE =
  /\b(?:antes|anterior(?:mente)?|antig[oa]|ate\s+entao|(?:no|em)\s+(?:lugar|vez)\s+de|em\s+substituicao\s+ao?)\b[^,;.]{0,30}$|\b(?:economia|desconto)\s+de\s*$/;

/** "A dose avulsa da vacina contra Hepatite B custa R$ 250,00 e o pacote de 3 doses, R$ 690,00." */
export function readPriceSentences(doc: ContractText, skip: readonly { start: number; end: number }[]): PriceFound[] {
  const out: PriceFound[] = [];
  for (const { folded, start } of doc.sentencesOutside(skip)) {
    const exclusion = /\b(?:exclui|excluid[oa]s?|excluindo-se|retirad[oa]s?|suprimid[oa]s?)\b/.test(folded);
    const item = ITEM.exec(folded);
    if (exclusion && item && !/r[$s]\s*\d/.test(folded) && /\b(tabela|precos?|anexo|itens?)\b/.test(folded)) {
      const from = start + item.index + item[0].length - item[1]!.length;
      out.push({
        description: oneLine(doc.text.slice(from, from + item[1]!.length)),
        itemKind: /pacote|combo/.test(folded) ? 'package' : null,
        quantity: 1,
        price: null,
        listPrice: null,
        discountPercent: null,
        paymentMethod: null,
        unitText: null,
        issue: null,
        removed: true,
        source: doc.excerpt(from, from + item[1]!.length),
      });
      continue;
    }
    if (!/\b(dose|doses|pacote|combo|vacina|vacinas|consulta|exame|servico)\b/.test(folded)) continue;
    if (/\b(multa|juros|tarifa|taxa|minimo|teto|limite|frete|deslocamento)\b/.test(folded)) continue;
    let from = 0;
    /** A linha do valor anterior desta frase. */
    let last: number | null = null;
    /** O valor anterior já passou: o próximo é o novo, mesmo com o item escrito depois. */
    let replaced = false;
    for (const m of folded.matchAll(IN_TEXT)) {
      const context = folded.slice(from, m.index);
      const contextAt = from;
      const after = folded.slice(m.index + m[0].length).replace(/^\s*\([^)]{0,120}\)/, '');
      // "de R$ 250,00 (…) para R$ 230,00", "custava R$ 250,00, passa a R$ 230,00": o primeiro é o preço anterior ou cheio.
      if (
        (/^\s*,?\s*(?:para|por)\s+(?:o\s+valor\s+de\s+)?r[$s]\s*\d/.test(after) &&
          /\b(?:de|do\s+valor\s+de)\s*$/.test(context)) ||
        /^\s*,?\s*(?:e\s+)?(?:pass(?:a|am|ara|arao|ando)|sera\s+(?:de|reajustad))\b[^;.]{0,60}?r[$s]\s*\d/.test(
          after,
        ) ||
        BEFORE_VALUE.test(context)
      ) {
        replaced = true;
        continue;
      }
      from = m.index + m[0].length;
      const price = amountIn(`r$ ${m[1]!}`);
      const isPackage = /\b(pacote|combo|esquema\s+completo)\b/.test(context);
      const isSingle =
        /\b(avulsa|por\s+dose|cada\s+dose|a\s+dose|unitari[oa])\b/.test(
          `${context} ${folded.slice(from, from + 20)}`,
        ) && !isPackage;
      if (!price) continue;
      if (!isPackage && !isSingle && !ITEM.test(context) && !(replaced && last === null && item)) {
        // Outro valor para o mesmo item ("R$ 250,00 na Serraria e R$ 240,00 na Ponta Verde"): a pessoa informa o que vale.
        if (last !== null && out[last]!.price !== price)
          out[last] = {
            ...out[last]!,
            price: null,
            issue: 'A frase do PDF traz mais de um valor para este item. Informe o do convênio.',
          };
        continue;
      }
      const own = ITEM.exec(context) ?? item;
      const inContext = ITEM.exec(context);
      const at = own ? (inContext ? contextAt : 0) + own.index + own[0].length - own[1]!.length : null;
      const doses = dosesIn(context);
      const name =
        own && at !== null
          ? oneLine(doc.text.slice(start + at, start + at + own[1]!.length)).replace(/\s+(?:d[aeo]s?|e)$/i, '')
          : null;
      const issues = [
        ...(name ? [] : ['O texto não diz de qual vacina é este preço.']),
        ...(isPackage && doses === null ? ['O PDF não diz quantas doses o pacote tem.'] : []),
      ];
      last = out.length;
      out.push({
        description: name ? (isPackage ? `Pacote ${name}` : name) : isPackage ? 'Pacote' : 'Dose avulsa',
        itemKind: isPackage
          ? 'package'
          : isSingle
            ? 'vaccine'
            : /\b(servico|consulta|exame)/.test(context)
              ? 'service'
              : null,
        quantity: isPackage ? (doses ?? 1) : 1,
        price,
        listPrice: null,
        discountPercent: null,
        paymentMethod: null,
        unitText: null,
        issue: issues.join(' ') || null,
        removed: false,
        source: doc.excerpt(start + m.index, start + m.index + m[0].length),
      });
    }
  }
  return out;
}
