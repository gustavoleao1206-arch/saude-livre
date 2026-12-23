import type { ContractDocumentKind, ImportFieldKey } from '@sl/contracts';
import { type Found, type PartyFound, readParties } from './contract-parties.js';
import { type PriceFound, readPriceSentences, readPriceTables } from './contract-price-rows.js';
import {
  type ContractPage,
  ContractText,
  COUNT,
  countOf,
  datesIn,
  type Excerpt,
  maskPersonal,
  oneLine,
  PERCENT,
  percentOf,
  type Sentence,
} from './contract-text.js';

/**
 * (ADR-0067) O que um documento diz, com a origem de cada coisa. O mesmo termo escrito duas vezes com valores diferentes aparece duas
 * vezes: quem decide é a pessoa. O que o texto não diz não aparece. Nada do documento é tratado como instrução.
 */
export const CONTRACT_READING_VERSION = 1;

/** Os termos lidos, com a chave do campo da revisão; `receiving`, `serving` e `contractRef` são frases que o cadastro resolve. */
export type FactKey = ImportFieldKey | 'receiving' | 'serving' | 'contractRef';
export type Facts = Partial<Record<FactKey, readonly Found[]>>;

export interface CitedAnnex {
  readonly label: string;
  /** O texto diz que os preços estão nele. */
  readonly prices: boolean;
  readonly source: Excerpt;
}
export interface ContractReading {
  readonly version: number;
  readonly kind: ContractDocumentKind;
  readonly parties: readonly PartyFound[];
  readonly facts: Facts;
  readonly prices: readonly PriceFound[];
  readonly annexes: { readonly cited: readonly CitedAnnex[]; readonly present: readonly string[] };
  /** Quantas páginas deram esta leitura: a releitura que lê menos não apaga a melhor. */
  readonly extent?: { readonly read: number; readonly images: number };
}

export const EMPTY_READING: ContractReading = {
  version: CONTRACT_READING_VERSION,
  kind: 'other',
  parties: [],
  facts: {},
  prices: [],
  annexes: { cited: [], present: [] },
};

const MAX_VALUES = 6;
const MAX_ROWS = 400;

class FactBook {
  readonly facts: Partial<Record<FactKey, Found[]>> = {};
  readonly doc: ContractText;
  // Escrito por extenso: nos testes a thread roda o `.ts` direto, sem propriedade de parâmetro.
  constructor(doc: ContractText) {
    this.doc = doc;
  }

  put(
    key: FactKey,
    value: string | null | undefined,
    start: number,
    end: number,
    extra: Pick<Found, 'note' | 'printed'> = {},
  ): void {
    if (value === null || value === undefined || value === '') return;
    const list = (this.facts[key] ??= []);
    // O mesmo valor repetido não é contradição.
    if (list.length >= MAX_VALUES || list.some((f) => f.value === value)) return;
    list.push({ value, source: this.doc.excerpt(start, end), ...extra });
  }
  has(key: FactKey): boolean {
    return (this.facts[key]?.length ?? 0) > 0;
  }
}

export function readContract(pages: readonly ContractPage[]): ContractReading {
  const doc = new ContractText(pages);
  if (doc.text.trim() === '') return EMPTY_READING;
  const { rows, spans } = readPriceTables(doc);
  const prices = [...rows, ...readPriceSentences(doc, spans)].slice(0, MAX_ROWS);
  const kind = documentKind(doc, rows.length);
  const book = new FactBook(doc);
  const sentences = doc.sentencesOutside(spans);
  heading(book, kind);
  for (const s of sentences) {
    period(book, s, kind);
    payment(book, s);
    late(book, s);
    adjustment(book, s);
    renewal(book, s);
    termination(book, s);
    people(book, s);
    places(book, s);
  }
  signature(book);
  objectOf(book);
  duration(book, sentences, kind);
  return {
    version: CONTRACT_READING_VERSION,
    kind,
    parties: kind === 'price_table' ? [] : readParties(doc),
    facts: book.facts,
    prices,
    annexes: annexes(doc, rows.length > 0),
  };
}

function documentKind(doc: ContractText, rows: number): ContractDocumentKind {
  const head = doc.folded.slice(0, 900);
  if (
    /\b(termo\s+aditivo|aditivo\s+(?:contratual|ao\s+contrato|n[o°.])|(?:primeiro|segundo|terceiro|quarto|quinto|\d{1,2}o)\s+(?:termo\s+)?aditivo|termo\s+de\s+aditamento)\b/.test(
      head,
    )
  )
    return 'amendment';
  const clauses = (doc.folded.match(/(?:^|\n)\s*clausula\b/g) ?? []).length;
  if (
    clauses >= 2 ||
    /\b(contrato|convenio)\s+(?:de|para|n)|instrumento\s+particular|termo\s+de\s+(?:convenio|credenciamento|parceria)/.test(
      head,
    )
  )
    return 'contract';
  return rows > 0 ? 'price_table' : 'other';
}

// ---------------------------------------------------------------- cabeçalho, objeto e assinatura

function heading(book: FactBook, kind: ContractDocumentKind): void {
  const { doc } = book;
  const head = doc.folded.slice(0, 2500);
  const number =
    /\b(?:contrato|convenio|instrumento)\b[^\n]{0,90}?\bn(?:umero|[o°.]{1,2})\s*:?\s*([a-z0-9][a-z0-9./-]{0,30}[a-z0-9]|\d)(?![a-z0-9])/.exec(
      head,
    );
  if (number && /\d/.test(number[1]!)) {
    const end = number.index + number[0].length;
    const start = end - number[1]!.length;
    book.put(
      kind === 'amendment' ? 'contractRef' : 'externalNumber',
      doc.text.slice(start, end).toUpperCase(),
      start,
      end,
    );
  }
  if (kind === 'amendment') {
    const ordinal =
      /\b(primeiro|segundo|terceiro|quarto|quinto|sexto|setimo|oitavo|nono|decimo|\d{1,2}o)\s+(?:termo\s+)?(?:de\s+)?aditivo/.exec(
        head,
      );
    const own = /aditivo(?:(?!contrato|convenio)[^\n]){0,30}?\bn(?:umero|[o°.]{1,2})\s*:?\s*(\d[\d./-]{0,14})/.exec(
      head,
    );
    if (own) {
      const end = own.index + own[0].length;
      book.put(
        'amendmentNumber',
        doc.text.slice(end - own[1]!.length, end).replace(/[./-]$/, ''),
        end - own[1]!.length,
        end,
      );
    } else if (ordinal) {
      const names = [
        'primeiro',
        'segundo',
        'terceiro',
        'quarto',
        'quinto',
        'sexto',
        'setimo',
        'oitavo',
        'nono',
        'decimo',
      ];
      const at = names.indexOf(ordinal[1]!);
      book.put(
        'amendmentNumber',
        at >= 0 ? `${String(at + 1)}º` : ordinal[1]!.replace(/o$/, 'º'),
        ordinal.index,
        ordinal.index + ordinal[1]!.length,
      );
    }
    return;
  }
  const title = head.slice(0, 700);
  const agreement = /\b(convenio|credenciamento|parceria)\b/.exec(title);
  const corporate = /\b(?:vacinacao|imunizacao|contrato)\s+(empresarial|corporativ[oa])\b/.exec(title);
  if (agreement) book.put('kind', 'agreement', agreement.index, agreement.index + agreement[0].length);
  else if (corporate) book.put('kind', 'corporate', corporate.index, corporate.index + corporate[0].length);
}

/** A cláusula do objeto, até o fim do primeiro item. */
function objectOf(book: FactBook): void {
  const { doc } = book;
  const at =
    /(?:^|\n)\s*(?:clausula\s+[^\n]{0,40}?|\d{1,2}\s*[.)–-]?\s*)?(?:d[oe]\s+)?objeto\b[^\n]{0,50}(?:\n|:|\s[-–]\s)/.exec(
      doc.folded,
    );
  if (!at) return;
  const from = at.index + at[0].length;
  const stop = /\n\s*(?:clausula\b|\d{1,2}\s*[.)–-]\s*\D|anexo\b)/.exec(doc.folded.slice(from));
  const limit = Math.min(from + (stop?.index ?? 900), from + 900);
  const inside = doc.sentences.filter((s) => s.end > from && s.start < limit);
  let end = from;
  for (const s of inside) {
    // O item seguinte da cláusula já é outro assunto.
    if (end - from > 40 && (s.end - from > 700 || /^\s*(?:\d{1,2}\.\d|§|paragrafo)/.test(s.folded))) break;
    end = Math.min(s.end, limit);
    if (end - from > 260) break;
  }
  const text = tidy(doc.text.slice(from, end));
  if (text.length >= 15) book.put('object', text.slice(0, 2000), from, end);
}

const tidy = (text: string): string =>
  oneLine(maskPersonal(text))
    .replace(/^(?:\d{1,2}(?:\.\d{1,2})*\s*[.)–-]?|§\s*\d+[ºo]?|[a-z]\))\s+/i, '')
    .replace(/^[\s–:;,.-]+/, '');

function signature(book: FactBook): void {
  const { doc } = book;
  const labelled = /(?:data\s+d[ae]\s+assinatura|assinad[oa]\s+em|firmad[oa]\s+em|celebrad[oa]\s+em)\s*:?\s*/g;
  for (const m of doc.folded.matchAll(labelled)) {
    const from = m.index + m[0].length;
    const date = datesIn(doc.folded.slice(from, from + 40), from)[0];
    // O aditivo cita a data do contrato original; a dele é a do fim.
    if (
      date &&
      date.start - from < 6 &&
      !/contrato[^.;]{0,80}$/.test(doc.folded.slice(Math.max(0, m.index - 80), m.index))
    )
      return book.put('signedOn', date.iso, date.start, date.end);
  }
  // "Maceió/AL, 10 de dezembro de 2026." no fecho.
  const lines = doc.lines.filter((l) => {
    const folded = doc.folded.slice(l.start, l.end);
    return folded.length < 90 && /^[a-z][a-z' ]{2,40}(?:\s*[/(–-]\s*[a-z]{2}\)?)?\s*,\s*(?:em\s+)?\d/.test(folded);
  });
  for (const line of lines.reverse()) {
    const date = datesIn(doc.folded.slice(line.start, line.end), line.start)[0];
    if (date) return book.put('signedOn', date.iso, date.start, date.end);
  }
}

// ---------------------------------------------------------------- vigência

const ABOUT_TABLE = /\b(tabela|precos|valores)\b/;
const RENEWS = /\b(renov|prorrog)/;
/** "Certidão válida até…", "alvará com validade…": a data é de outro papel, não do contrato. */
const OTHER_PAPER =
  /\b(?:certidao|certidoes|alvaras?|licencas?|propostas?|orcamentos?|apolices?|seguros?|certificados?|procuracao|procuracoes|laudos?|registros?|carteiras?|crachas?|cotacao|cotacoes)\b(?![^.;]*\b(?:contrato|convenio|vigencia|vigora|vigorara|vigera|presente)\b)/;
/** "Substitui o contrato vigente desde…": a data é do contrato antigo. */
const OLD_CONTRACT =
  /\b(?:substitu|revog)[a-z]*\b[^.;]{0,60}\b(?:contrato|convenio|instrumento|termo)\b|\b(?:contrato|convenio|instrumento)\s+(?:anterior|original|antigo)\b/;
const THIS_CONTRACT = /\b(?:presente|este|vigora|vigorara|vigera|passa\s+a|novo)\b/;
const aboutAnother = (lead: string): boolean => {
  if (OTHER_PAPER.test(lead)) return true;
  const old = OLD_CONTRACT.exec(lead);
  return old !== null && !THIS_CONTRACT.test(lead.slice(old.index + old[0].length));
};

function period(book: FactBook, s: Sentence, kind: ContractDocumentKind): void {
  const { folded } = s;
  const dates = datesIn(folded, s.start);
  const terms =
    /\b(vigencia|vigora[a-z]*|viger[a-z]*|vige|vigente|vigentes|vigor|validade|valid[oa]s?|vale|prazo|inicio|termino|efeitos)\b/.test(
      folded,
    ) ||
    (kind === 'amendment' && /\ba\s+partir\s+de\b/.test(folded));
  if (
    /\bprazo\s+(?:de\s+vigencia\s+)?(?:sera\s+|e\s+)?(?:por\s+)?indeterminado\b|\b(?:tempo|prazo)\s+indeterminado\b/.test(
      folded,
    ) &&
    !RENEWS.test(folded) &&
    !/\b(nao|vedad)\b[^.;]{0,40}indeterminado/.test(folded)
  ) {
    const at = folded.indexOf('indeterminado');
    book.put('indefinite', 'true', s.start + at, s.start + at + 'indeterminado'.length);
  }
  if (!terms || dates.length === 0) return;
  const table = ABOUT_TABLE.test(folded) && !/\bcontrato\b/.test(folded.slice(0, folded.search(ABOUT_TABLE)));
  const before = (at: number): string => folded.slice(Math.max(0, at - s.start - 60), at - s.start);
  let begin: (typeof dates)[number] | undefined;
  let finish: (typeof dates)[number] | undefined;
  for (const d of dates) {
    const lead = before(d.start);
    if (kind !== 'amendment' && aboutAnother(folded.slice(0, d.start - s.start))) continue;
    if (/(?:assinad|firmad|celebrad|datad)[oa]?\s*(?:em|de)?\s*(?:o\s+dia\s+)?$/.test(lead)) continue;
    if (
      /(?:\bate|\ba|\btermin[a-z]*(?:\s+em)?|\bfim(?:\s+em)?|\bfind[a-z]*(?:\s+em)?|\bencerr[a-z-]*(?:\s+em)?|\bvenc[a-z]*(?:\s+em)?)\s*:?\s*(?:o\s+)?(?:dia\s+)?$/.test(
        lead,
      ) &&
      !/a\s+partir\s+d[eo]\s*(?:dia\s+)?$/.test(lead)
    )
      finish ??= d;
    else if (
      /(?:\bde|\bem|\bdesde|\bpartir\s+d[eo]|\binici[a-z-]*(?:\s+(?:em|no))?|\binicio(?:\s+(?:em|da\s+vigencia))?|\bdo|:)\s*(?:o\s+)?(?:dia\s+)?$/.test(
        lead,
      )
    )
      begin ??= d;
  }
  if (!begin && !finish) return;
  // "de 01/01/2027 a 31/12/2027" sem falar em vigência só vale com a palavra na frase; já garantido por `terms`.
  if (begin && finish && finish.iso < begin.iso) return;
  if (table) {
    if (begin) book.put('tableValidFrom', begin.iso, begin.start, begin.end);
    if (finish) book.put('tableValidTo', finish.iso, finish.start, finish.end);
    if (kind === 'amendment' && begin) book.put('effectiveOn', begin.iso, begin.start, begin.end);
    return;
  }
  if (/\b(pagamento|fatura|boleto|reajust|multa)\b/.test(folded) && !/\bvigencia\b/.test(folded)) return;
  if (kind === 'amendment') {
    // No aditivo, "a partir de" é quando ele passa a valer; o novo fim é o da prorrogação.
    if (begin && (!finish || !/\b(vigencia|contrato)\b[^.;]{0,60}\bde\s*$/.test(before(begin.start))))
      book.put('effectiveOn', begin.iso, begin.start, begin.end);
    if (finish) book.put('endsOn', finish.iso, finish.start, finish.end);
    return;
  }
  if (begin) book.put('startsOn', begin.iso, begin.start, begin.end);
  if (finish) book.put('endsOn', finish.iso, finish.start, finish.end);
}

/** "Prazo de 12 meses" sem a data do fim: calcula e avisa. Com a data escrita, confere se as duas batem. */
function duration(book: FactBook, sentences: readonly Sentence[], kind: ContractDocumentKind): void {
  if (book.has('indefinite') || (kind === 'amendment' && book.has('endsOn'))) return;
  for (const s of sentences) {
    if (
      !/\b(vigencia|vigora[a-z]*|viger[a-z]*|vigor|validade)\b/.test(s.folded) ||
      RENEWS.test(s.folded) ||
      ABOUT_TABLE.test(s.folded) ||
      aboutAnother(s.folded)
    )
      continue;
    const m = new RegExp(`\\b${COUNT}\\s*(meses|mes|anos|ano)\\b`).exec(s.folded);
    const count = m && countOf(m[1], m[2]);
    if (!m || !count) continue;
    const months = m[3]!.startsWith('a') ? count * 12 : count;
    const written = `${String(count)} ${m[3]!.replace('mes', count === 1 ? 'mês' : 'mes')}`;
    const signing = /assinatura/.test(s.folded) ? book.facts.signedOn?.[0] : undefined;
    const from = book.facts.startsOn?.[0] ?? signing;
    if (!from || months > 600) return;
    const at = [s.start + m.index, s.start + m.index + m[0].length] as const;
    if (!book.has('startsOn'))
      book.put('startsOn', from.value, ...at, { note: 'O contrato conta a vigência da assinatura.' });
    const [y, mo, d] = from.value.split('-').map(Number) as [number, number, number];
    const lastDay = new Date(Date.UTC(y, mo - 1 + months + 1, 0)).getUTCDate();
    const end = new Date(Date.UTC(y, mo - 1 + months, Math.min(d, lastDay)) - 86_400_000);
    const printed = book.facts.endsOn ?? [];
    // "12 meses, de 01/03/2027 a 01/03/2028": um ou dois dias de diferença é jeito de contar, não contradição.
    if (printed.some((f) => Math.abs(Date.parse(f.value) - end.getTime()) <= 2 * 86_400_000)) return;
    book.put('endsOn', end.toISOString().slice(0, 10), ...at, {
      note:
        `Calculado: ${written} a partir de ${from.value.split('-').reverse().join('/')}.` +
        (printed.length > 0 ? ' O PDF escreve outra data de fim.' : ' O PDF não escreve a data do fim.'),
    });
    return;
  }
}

// ---------------------------------------------------------------- pagamento

const PAYS =
  /\b(pagamentos?|pag[oa]s?|pagar[a]?|pagarao|faturamento|faturad[oa]s?|faturas?|quitad[oa]s?|cobranca|cobrad[oa]s?|recebimentos?|parcelas?|vencimento)\b/;
const NOT_PAYMENT = /\b(rescis|rescind|denunci|resili|renov|prorrog|aditivo|reajust|foro|sigilo|confidencial)/;
const BENEFICIARY =
  '(?:beneficiari|colaborador|empregad|funcionari|servidor|associad|usuari|pacient|conveniado|titular|dependente)';

function payment(book: FactBook, s: Sentence): void {
  const { folded, start } = s;
  if (!PAYS.test(folded) || NOT_PAYMENT.test(folded)) return;
  const lateness = /\b(atras|mora|inadimpl)/.test(folded);
  const at = (m: RegExpExecArray, group?: string): [number, number] => {
    const from = start + m.index + (group ? m[0].indexOf(group) : 0);
    return [from, from + (group ?? m[0]).length];
  };
  const byPerson = new RegExp(
    `\\b(?:pag[oa]s?|pagamentos?|quitad[oa]s?|efetuad[oa]s?|realizad[oa]s?|cobrad[oa]s?)\\b[^.;]{0,90}?\\b(?:pel[oa]s?|por|d[oae]s?|a[os]{0,2}|diretamente)\\s+(?:proprios?\\s+|cada\\s+|respectiv[oa]s?\\s+)?${BENEFICIARY}[a-z]*|\\b(?:o|os|cada)\\s+${BENEFICIARY}[a-z]*\\s+(?:pagar[a-z]*|efetuar[a-z]*\\s+o\\s+pagamento)`,
  ).exec(folded);
  const byCompany =
    /\b(?:faturad[oa]s?|faturamento)\b[^.;]{0,60}?\b(?:contra|contratante|conveniada|empresa|cliente|mensal(?:mente)?)\b|\b(?:pag[oa]s?|pagamentos?|quitad[oa]s?|efetuad[oa]s?)\b[^.;]{0,60}?\bpela\s+(?:contratante|conveniada|empresa|cliente|convenente)\b|\b(?:contratante|conveniada|empresa|cliente|convenente)\s+(?:pagara|efetuara\s+o\s+pagamento|devera\s+pagar|se\s+obriga\s+a\s+pagar)/.exec(
      folded,
    );
  if (!lateness) {
    // "Nenhum valor será cobrado dos colaboradores", "sem custo para o beneficiário": é o contrário.
    const denied =
      byPerson &&
      /\b(?:nao|nenhuma?|sem\s+(?:qualquer\s+)?(?:custos?|onus|cobranca|pagamento|coparticipacao)|vedad[oa]|proibid[oa]|isent[oa]s?|tampouco|gratuit[a-z]*)\b[^.;]{0,70}$/.test(
        folded.slice(0, byPerson.index + byPerson[0].length),
      );
    if (byPerson && !denied) book.put('payer', 'beneficiary', ...at(byPerson));
    if (byCompany) book.put('payer', 'company', ...at(byCompany));
    methods(book, s);
    const cash = /\ba\s+vista\b/.exec(folded);
    const days = [...folded.matchAll(new RegExp(`${COUNT}\\s*dias?\\b(\\s+(?:corridos|uteis))?`, 'g'))].find((m) => {
      const after = folded.slice(m.index + m[0].length, m.index + m[0].length + 45);
      return (
        !/\b(antecedencia|aviso|suspens[a-z]*|superior|carencia)\b/.test(
          folded.slice(Math.max(0, m.index - 50), m.index),
        ) &&
        // O prazo para conferir ou contestar a fatura não é o do pagamento.
        !/^[^,;]*\b(contest|impugn|questiona|reclama|diverg|glosa|confer[ei]|verifica|analis|corrig|manifest)/.test(
          after,
        )
      );
    });
    const list = /(\d{1,3})((?:\s*(?:\/|,|e)\s*\d{1,3}){1,11})\s*(?:\([^)]{1,80}\)\s*)?dias\b/.exec(folded);
    // "30/60/90 dias": prazos que crescem.
    const steps = list ? [list[1]!, ...(list[2]!.match(/\d+/g) ?? [])].map(Number) : [];
    const several = list && steps.every((n, i) => n >= 5 && (i === 0 || n > steps[i - 1]!)) ? list : null;
    if (several) {
      const printed = oneLine(book.doc.text.slice(...at(several)));
      const note = `O contrato fala em ${printed}. Confira o prazo da primeira parcela e o número de parcelas.`;
      book.put('paymentTermDays', String(steps[0]), ...at(several), { note, printed });
      book.put('installments', String(steps.length), ...at(several), { note, printed });
      const event = eventOf(folded.slice(several.index));
      if (event) book.put('paymentTermEvent', event, ...at(several));
    } else if (days) {
      const value = countOf(days[1], days[2]);
      const useful = days[3]?.includes('uteis') ?? false;
      const range = [start + days.index, start + days.index + days[0].length] as const;
      if (value !== null)
        book.put('paymentTermDays', String(value), ...range, {
          ...(useful ? { note: 'O contrato conta dias úteis, e o sistema conta dias corridos. Confira o prazo.' } : {}),
          printed: oneLine(book.doc.text.slice(...range)),
        });
      const after = folded.slice(days.index + days[0].length, days.index + days[0].length + 140);
      const event = eventOf(after) ?? eventOf(folded.slice(0, days.index));
      if (event) {
        const from = start + days.index;
        book.put('paymentTermEvent', event, from, Math.min(s.end, from + days[0].length + 80));
      }
    } else if (cash && !/\bcartao\b/.test(folded.slice(cash.index))) book.put('paymentTermDays', '0', ...at(cash));
    const parts = new RegExp(`\\b(?:em\\s+)?(?:ate\\s+)?${COUNT}\\s*(?:x\\b|parcelas?\\b|vezes\\b|prestacoes\\b)`).exec(
      folded,
    );
    const once = /\bparcela\s+unica\b|\buma\s+unica\s+parcela\b/.exec(folded);
    if (once) book.put('installments', '1', ...at(once));
    else if (parts) {
      const count = countOf(parts[1], parts[2]);
      if (count)
        book.put('installments', String(count), ...at(parts), { printed: oneLine(book.doc.text.slice(...at(parts))) });
    }
  }
}

function eventOf(text: string): string | null {
  const m =
    /\b(emissao|recebimento|apresentacao|entrega|envio|aplicacao|atendimento|prestacao|realizacao|fechamento|ultimo\s+dia|final\s+do\s+mes|encerramento\s+do\s+mes)\b([^.;,]{0,50})/.exec(
      text,
    );
  if (!m) return null;
  if (/fechamento|ultimo|final|encerramento/.test(m[1]!)) return 'month_end';
  if (/aplicacao|atendimento|prestacao|realizacao/.test(m[1]!)) return 'service';
  const paper = /\b(nota|fatura|boleto|nf|nfs|documento)/.test(m[2]!);
  if (m[1] === 'emissao') return paper ? 'invoice_issue' : null;
  return paper ? 'invoice_receipt' : null;
}

const METHODS: readonly [string, RegExp][] = [
  ['boleto', /\bboletos?\b/],
  ['pix', /\bpix\b/],
  ['bank_transfer', /\b(transferencia|deposito|ted)\b/],
  ['card', /\bcart(?:ao|oes)\b(?!\s+de\s+vacin)/],
  ['cash', /\b(dinheiro|especie)\b/],
];
const METHOD_NAMES: Record<string, string> = {
  boleto: 'boleto',
  pix: 'PIX',
  bank_transfer: 'transferência',
  card: 'cartão',
  cash: 'dinheiro',
};

function methods(book: FactBook, s: Sentence): void {
  const found = METHODS.flatMap(([key, re]) => {
    const m = re.exec(s.folded);
    return m ? [{ key, start: s.start + m.index, end: s.start + m.index + m[0].length }] : [];
  });
  if (found.length === 1) book.put('paymentMethod', found[0]!.key, found[0]!.start, found[0]!.end);
  if (found.length < 2) return;
  const start = Math.min(...found.map((f) => f.start));
  const end = Math.max(...found.map((f) => f.end));
  book.put('paymentMethod', 'other', start, end, {
    note: `O contrato aceita mais de uma forma: ${found.map((f) => METHOD_NAMES[f.key]!).join(', ')}.`,
  });
}

function late(book: FactBook, s: Sentence): void {
  const { folded, start } = s;
  if (!/\b(atras|mora|moratori|inadimpl|vencid|impontualidade)/.test(folded)) return;
  const fine = new RegExp(`\\bmulta\\b[^.;%]{0,90}?${PERCENT}`).exec(folded);
  const interest = new RegExp(`\\bjuros\\b[^.;%]{0,90}?${PERCENT}([^.;%]{0,40})`).exec(folded);
  const put = (key: FactKey, m: RegExpExecArray, note?: string): void => {
    const from = start + m.index + m[0].indexOf(m[1]!);
    const end = start + m.index + m[0].length;
    book.put(key, percentOf(m[1]!), from, Math.min(end, from + 40), {
      printed: oneLine(book.doc.text.slice(from, Math.min(end, from + m[1]!.length + 14))),
      ...(note ? { note } : {}),
    });
  };
  if (fine && !/\b(rescis|rescind|denunci)/.test(folded.slice(0, fine.index))) put('lateFinePercent', fine);
  if (!interest) return;
  const daily = /\b(?:ao|por)\s+dia\b|\ba\.?\s?d\b/.test(interest[2]!);
  const yearly = /\b(?:ao|por)\s+ano\b|\ba\.?\s?a\b/.test(interest[2]!);
  put(
    'lateInterestPercent',
    interest,
    daily || yearly
      ? `O contrato fala em juros ao ${daily ? 'dia' : 'ano'}, e o sistema usa juros ao mês. Confira.`
      : undefined,
  );
}

function adjustment(book: FactBook, s: Sentence): void {
  const { folded, start } = s;
  if (
    !/\b(reajust|atualizad[oa]s?\s+(?:monetaria|anualmente)|correcao\s+monetaria)/.test(folded) ||
    /\b(atras|mora|inadimpl)/.test(folded)
  )
    return;
  const index = /\b(ipca-e|ipca|igp-?\s?m|igp-di|inpc|ipc(?:-fipe)?|incc|selic)\b/.exec(folded);
  if (index) {
    const from = start + index.index;
    book.put(
      'adjustmentIndex',
      book.doc.text
        .slice(from, from + index[0].length)
        .toUpperCase()
        .replace(/\s/g, ''),
      from,
      from + index[0].length,
    );
  }
  const every = new RegExp(
    `\\b(?:a\\s+cada|apos|periodicidade\\s+de|intervalo\\s+(?:minimo\\s+)?de)\\s+${COUNT}\\s*(meses|mes|anos|ano)\\b`,
  ).exec(folded);
  const yearly = /\banual(?:mente)?\b|\bpor\s+ano\b|\bcada\s+ano\b/.exec(folded);
  if (every) {
    const count = countOf(every[1], every[2]);
    if (count)
      book.put(
        'adjustmentMonths',
        String(every[3]!.startsWith('a') ? count * 12 : count),
        start + every.index,
        start + every.index + every[0].length,
      );
  } else if (yearly) book.put('adjustmentMonths', '12', start + yearly.index, start + yearly.index + yearly[0].length);
  const next = /\b(?:proximo|primeiro)\s+reajuste\b[^.;]{0,40}/.exec(folded);
  const date = next && datesIn(folded.slice(next.index), start + next.index)[0];
  if (date) book.put('nextAdjustmentOn', date.iso, date.start, date.end);
}

function renewal(book: FactBook, s: Sentence): void {
  const { folded, start } = s;
  const word = /\b(renov[a-z]*|prorrog[a-z]*)\b/.exec(folded);
  if (!word) return;
  const at = [start + word.index, start + word.index + word[0].length] as const;
  const automatic = /\b(automatic[oa](?:mente)?|tacit[oa](?:mente)?)\b/.test(folded);
  const refused = /\b(nao|sem|vedad[oa]|tampouco|inexist\w*)\b[^.;]{0,80}\b(automatic|tacit|renov|prorrog)/.test(
    folded,
  );
  const amendment = /\b(aditivo|aditamento|novo\s+contrato|novo\s+instrumento|acordo\s+escrito|por\s+escrito)\b/.test(
    folded,
  );
  if (amendment) book.put('renewal', 'amendment', ...at);
  else if (automatic && !refused) book.put('renewal', 'automatic', ...at);
  else if (refused && !automatic) book.put('renewal', 'none', ...at);
  if (/\bmulta\b/.test(folded)) return;
  const days = new RegExp(`${COUNT}\\s*dias?\\b`, 'g');
  for (const m of folded.matchAll(days)) {
    const around = folded.slice(Math.max(0, m.index - 90), m.index + m[0].length + 70);
    if (!/\b(anteceden|antes|previ[oa]|ate)/.test(around)) continue;
    const value = countOf(m[1], m[2]);
    if (value) book.put('renewalNoticeDays', String(value), start + m.index, start + m.index + m[0].length);
    break;
  }
  const table =
    /\b(?:nov[oa]s?|atualizad[oa]s?)\s+(?:tabelas?|precos)|\btabelas?\s+(?:de\s+precos\s+)?(?:nov|atualizad|vigente\s+para)|\btabela\s+de\s+precos\b/.exec(
      folded,
    );
  if (table) book.put('renewalNeedsPriceTable', 'true', start + table.index, start + table.index + table[0].length);
}

function termination(book: FactBook, s: Sentence): void {
  const { folded, start } = s;
  const word = /\b(rescis[a-z]*|rescind[a-z]*|denunci[a-z]*|resili[a-z]*|distrat[a-z]*)\b/.exec(folded);
  if (!word || RENEWS.test(folded)) return;
  const text = tidy(book.doc.text.slice(s.start, s.end));
  if (text.length > 40 && !book.has('terminationNotes'))
    book.put('terminationNotes', text.slice(0, 1000), s.start, s.end);
  const m = [...folded.matchAll(new RegExp(`${COUNT}\\s*dias?\\b`, 'g'))].find((d) =>
    /\b(aviso|anteceden|notifica|comunica|previ[oa])/.test(
      folded.slice(Math.max(0, d.index - 120), d.index + d[0].length + 60),
    ),
  );
  const value = m && countOf(m[1], m[2]);
  if (m && value) book.put('terminationNoticeDays', String(value), start + m.index, start + m.index + m[0].length);
}

// ---------------------------------------------------------------- pessoas, descontos e lugares

function people(book: FactBook, s: Sentence): void {
  const { folded } = s;
  const put = (key: FactKey, max: number): void => {
    const text = tidy(book.doc.text.slice(s.start, s.end));
    if (text.length > 15) book.put(key, text.slice(0, max), s.start, s.end);
  };
  const eligibility =
    /\b(elegib|elegivel|elegiveis|mediante\s+(?:a\s+)?apresentacao|comprova(?:cao|r|ndo|nte)|apresentar[a-z]*\s+(?:o\s+|a\s+)?(?:cracha|documento|carteira|contracheque)|vinculo\s+(?:empregaticio|com))/.test(
      folded,
    );
  const who = new RegExp(`\\b${BENEFICIARY}`).test(folded);
  if (eligibility && who && !/\b(nota\s+fiscal|fatura)\b/.test(folded) && !book.has('eligibility'))
    put('eligibility', 1000);
  if (
    /\b(?:sao|serao|considera[a-z-]*)\s+(?:como\s+)?beneficiari|\bbeneficiari[oa]s?\s*:|\bbeneficiari[oa]s?[^.;]{0,40}\b(?:sao|serao|compreende[a-z]*|abrange[a-z]*)\b|\bestend[a-z-]*[^.;]{0,60}dependentes/.test(
      folded,
    ) &&
    !book.has('beneficiaries')
  )
    put('beneficiaries', 1000);
  if (
    /\bdescontos?\b/.test(folded) &&
    /\d\s*%|por\s+cento|\bsobre\b/.test(folded) &&
    !/\b(multa|juros|folha)\b/.test(folded) &&
    !book.has('discountNotes')
  )
    put('discountNotes', 500);
}

function places(book: FactBook, s: Sentence): void {
  const { folded } = s;
  const text = (): string => oneLine(maskPersonal(book.doc.text.slice(s.start, s.end))).slice(0, 600);
  if (
    /\b(recebimentos?|pagamentos?|faturamento|cobrancas?|creditad[oa]s?|depositad[oa]s?)\b[^.;]{0,140}\b(matriz|filial|unidade|cnpj|centraliza[a-z]*|conta\s+(?:corrente|bancaria))\b|\bcentraliza[a-z]*\b[^.;]{0,80}\b(recebiment|pagament|faturament|cobranc)/.test(
      folded,
    )
  )
    book.put('receiving', text(), s.start, s.end);
  if (
    /\b(unidades?|filia(?:l|is)|matriz|clinicas?|enderecos?|locais|local)\b/.test(folded) &&
    /\b(prestad[oa]s?|realizad[oa]s?|atendimentos?|atendid[oa]s?|aplicad[oa]s?|aplicacao|servicos|vacinacao|executad[oa]s?)\b/.test(
      folded,
    )
  )
    book.put('serving', text(), s.start, s.end);
}

// ---------------------------------------------------------------- anexos

function annexes(doc: ContractText, hasRows: boolean): ContractReading['annexes'] {
  const cited = new Map<string, CitedAnnex>();
  const present = new Set<string>();
  const name = /\banexos?\s+(unico|[ivx]{1,5}|\d{1,2}|[a-e])\b/g;
  const lineStarts = new Set(doc.lines.map((l) => l.start));
  for (const m of doc.folded.matchAll(name)) {
    const label = `Anexo ${m[1] === 'unico' ? 'Único' : m[1]!.toUpperCase()}`;
    const line = doc.lineAt(m.index)!;
    const rest = doc.folded.slice(m.index + m[0].length, line.end);
    const title =
      lineStarts.has(m.index) &&
      rest.length < 90 &&
      !/\b(deste|do\s+contrato|que|sera|integra|conforme|faz)\b/.test(rest) &&
      !/[;,]$/.test(rest.trim());
    if (title) {
      // O título do anexo só vale com conteúdo embaixo: a lista de anexos no fim do contrato não é o anexo.
      const next = doc.lines[doc.lines.indexOf(line) + 1];
      const content = next && !/^(anexo|testemunhas|_)/.test(doc.folded.slice(next.start, next.end));
      if (content && doc.text.length - line.end > 60) {
        present.add(label);
        continue;
      }
    }
    if (cited.has(label)) continue;
    const s = doc.sentenceAt(m.index);
    cited.set(label, {
      label,
      prices: /\b(tabela|precos?|valor(?:es)?)\b/.test(s.folded),
      source: doc.excerpt(m.index, m.index + m[0].length),
    });
  }
  const table = /\btabela\s+(?:de\s+(?:precos|valores)\s+)?(?:em\s+)?anex[oa]\b/.exec(doc.folded);
  if (table && ![...cited.values()].some((a) => a.prices) && !hasRows)
    cited.set('Tabela de preços', {
      label: 'Tabela de preços',
      prices: true,
      source: doc.excerpt(table.index, table.index + table[0].length),
    });
  return { cited: [...cited.values()].slice(0, 12), present: [...present] };
}
