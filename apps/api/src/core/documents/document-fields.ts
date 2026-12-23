import {
  centsToMoney,
  findDocumentCodes,
  isValidCnpj,
  isValidCpf,
  moneyToCents,
  type NfeKeyOk,
  normalizeCnpj,
  type PaymentCodeOk,
} from '@sl/contracts';
import { type DocumentLine, type DocumentPage, type DocumentWord, linesOf, pageText } from './document-layout.js';
import { cleanLine, normalizeAmount, normalizeDate, normalizeLooseDate } from './text-values.js';

/**
 * Os campos de uma conta (boleto, fatura, conta de consumo, nota) a partir das palavras com posição (ADR-0064), venham do
 * texto do PDF ou do reconhecimento da foto. Regras simples e conferíveis: acha o rótulo impresso e lê o valor à direita
 * ou logo abaixo, na mesma coluna. Nunca inventa: sem rótulo ou sem um valor do tipo certo, o campo fica nulo; com valores
 * diferentes para o mesmo rótulo, ou lidos com pouca certeza, o campo sai marcado como incerto.
 */

export type DocumentFieldName =
  'supplier' | 'documentNumber' | 'series' | 'description' | 'issuedOn' | 'dueOn' | 'amount' | 'paymentCode';

export interface DocumentParty {
  readonly cnpj: string | null;
  /** CPF só mascarado (LGPD): serve para a pessoa conferir. */
  readonly cpfMasked: string | null;
  readonly name: string | null;
}

export interface DocumentParcel {
  readonly dueOn: string | null;
  readonly amount: string | null;
  readonly code: PaymentCodeOk | null;
}

export interface DocumentFields {
  readonly kind: 'boleto' | 'utility_bill' | 'nfe' | 'other';
  readonly nfeKey: NfeKeyOk | null;
  /** Quem recebe: beneficiário do boleto, prestador, emitente. */
  readonly beneficiary: DocumentParty;
  /** Quem paga: pagador do boleto, tomador, destinatário. */
  readonly payer: DocumentParty;
  /** CNPJs do documento sem papel claro. */
  readonly otherCnpjs: readonly string[];
  readonly documentNumber: string | null;
  readonly series: string | null;
  readonly description: string | null;
  readonly issuedOn: string | null;
  /** O impresso, para comparar com o do código. */
  readonly dueOn: string | null;
  readonly amount: string | null;
  /** O total da nota, que pode ser diferente do valor da parcela. */
  readonly total: string | null;
  /** Um por boleto ou duplicata, na ordem do vencimento. */
  readonly parcels: readonly DocumentParcel[];
  readonly uncertain: readonly DocumentFieldName[];
  /** Há uma linha digitável impressa que não passa nos dígitos verificadores. */
  readonly invalidCode: boolean;
  /** O arquivo traz contas de mais de um fornecedor: só a primeira foi lida. */
  readonly severalSuppliers: boolean;
}

/** Abaixo disto, a palavra reconhecida na foto é incerta. */
const LOW_CONFIDENCE = 70;

const plain = (text: string): string =>
  text
    .replace(/[º°]/g, 'o')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();

type LabelKind =
  | 'dueOn'
  | 'issuedOn'
  | 'amount'
  | 'total'
  | 'documentNumber'
  | 'series'
  | 'description'
  | 'beneficiary'
  | 'payer'
  | 'guarantor'
  /** (ADR-0071) O nosso número e a parcela, que só a leitura de cada boleto usa. */
  | 'ourNumber'
  | 'parcel'
  /** Rótulo conhecido que só serve para fechar a coluna do vizinho. */
  | 'other';

/** Rótulos impressos (sem acento, em maiúsculas), com o peso de cada um. O primeiro que casa em cada posição vence. */
const LABELS: readonly (readonly [LabelKind, number, RegExp])[] = [
  ['ourNumber', 1, /NOSSO NUMERO/y],
  ['parcel', 1, /(?:NUMERO DA |NO\.? (?:DA )?)?PARCELA\b(?! UNICA)/y],
  ['other', 0, /DATA (?:DO |DE )?PROCESSAMENTO|ESPECIE(?: DOC\.?)?|ACEITE|CARTEIRA|USO DO BANCO|QUANTIDADE/y],
  ['other', 0, /AGENCIA ?.? ?CODIGO(?: DO)?(?: BENEFICIARIO| CEDENTE)?|LOCAL DE PAGAMENTO|AUTENTICACAO MECANICA/y],
  ['other', 0, /VALOR TOTAL DOS PRODUTOS|VALOR DO FRETE|VALOR DO (?:SEGURO|IPI|ICMS|PIS|COFINS)|BASE DE CALCULO\S*/y],
  [
    'other',
    0,
    /NATUREZA DA OPERACAO|INSCRICAO (?:ESTADUAL|MUNICIPAL)|DATA (?:DA |DE )?(?:SAIDA|ENTRADA)\S*|HORA DA SAIDA/y,
  ],
  [
    'other',
    0,
    /\(?[-+=]?\)? ?(?:DESCONTO ?\/ ?ABATIMENTO|OUTRAS DEDUCOES|JUROS ?\/ ?MULTA|MORA ?\/ ?MULTA|OUTROS ACRESCIMOS)/y,
  ],
  ['guarantor', 0, /SACADOR ?(?:\/ ?AVALISTA)?|(?:BENEFICIARIO FINAL|AVALISTA)/y],
  ['dueOn', 3, /(?:DATA (?:DE |DO )?)?VENC(?:IMENTO|TO)?\b\.?(?! DOS?\b)|VENCE EM|PAGAR ATE(?: O DIA)?|PAGAVEL ATE/y],
  ['issuedOn', 4, /DATA (?:DE |DA )?EMISSAO(?: DA NF\S*| DA NOTA)?|DATA E HORA DA EMISSAO|EMITID[AO] EM/y],
  ['issuedOn', 2, /DATA (?:DO )?DOCUMENTO|EMISSAO/y],
  [
    'total',
    4,
    /VALOR TOTAL DA (?:NOTA(?: FISCAL)?|NFS?-?E?)|VALOR (?:TOTAL )?DOS? SERVICOS?|VALOR BRUTO(?: DA NOTA)?/y,
  ],
  ['amount', 6, /(?:TOTAL|VALOR)(?: TOTAL)? A PAGAR|\(?=?\)? ?VALOR (?:DO |TOTAL DO )?DOCUMENTO/y],
  ['amount', 4, /VALOR LIQUIDO(?: DA (?:NOTA(?: FISCAL)?|NFS?-?E))?|(?:VALOR (?:TOTAL )?|TOTAL )DA (?:FATURA|CONTA)/y],
  ['amount', 3, /VALOR TOTAL|\(?=?\)? ?VALOR COBRADO|VALOR DA (?:PARCELA|DUPLICATA|MENSALIDADE)/y],
  ['documentNumber', 5, /(?:NUMERO|NRO?\.?|NO\.?) (?:DO )?DOCUMENTO|NUMERO DA (?:NOTA(?: FISCAL)?|NFS?-?E|FATURA)/y],
  ['documentNumber', 4, /(?:NOTA FISCAL|NFS?-?E|FATURA|RECIBO)(?: [A-Z]+){0,5} (?:NO|NR|NUMERO)\b\.?:?/y],
  ['series', 2, /SERIE/y],
  [
    'description',
    3,
    /DISCRIMINACAO (?:DOS |DO )?SERVICOS?|DESCRICAO (?:DOS |DO )?SERVICOS?|REFERENTE A\b|SERVICO(?= ?:)/y,
  ],
  [
    'beneficiary',
    3,
    /BENEFICIARIO|CEDENTE|PRESTADOR(?: DE SERVICOS| DO SERVICO)?|EMITENTE|FAVORECIDO|FORNECEDOR|RECEBEDOR/y,
  ],
  ['payer', 3, /PAGADOR|SACADO|TOMADOR(?: DE SERVICOS| DO SERVICO)?|DESTINATARIO(?: ?\/ ?REMETENTE)?|CLIENTE/y],
];

interface Label {
  readonly kind: LabelKind;
  readonly weight: number;
  readonly line: number;
  /** Primeira e última palavra do rótulo na linha. */
  readonly from: number;
  readonly to: number;
  readonly x0: number;
  /** Onde começa a próxima coluna. */
  readonly right: number;
  /** Começa a coluna (não está no meio de uma frase). */
  readonly alone: boolean;
}

const height = (w: DocumentWord): number => Math.max(1, w.bottom - w.top);

/** Os rótulos de uma linha, com a coluna de cada um. */
function labelsOf(line: DocumentLine, index: number): Label[] {
  const starts: number[] = [];
  let text = '';
  for (const word of line.words) {
    starts.push(text.length);
    text += `${plain(word.text)} `;
  }
  const found: Omit<Label, 'right'>[] = [];
  for (let i = 0; i < line.words.length; i++) {
    for (const [kind, weight, pattern] of LABELS) {
      pattern.lastIndex = starts[i]!;
      const match = pattern.exec(text);
      if (!match) continue;
      const end = match.index + match[0].trimEnd().length;
      let to = i;
      while (to + 1 < starts.length && starts[to + 1]! < end) to++;
      const word = line.words[i]!;
      const before = line.words[i - 1];
      const alone = !before || word.x0 - before.x1 > height(word) * 0.9 || /[:|]$/.test(before.text);
      found.push({ kind, weight, line: index, from: i, to, x0: word.x0, alone });
      i = to;
      break;
    }
  }
  return found.map((label, k) => {
    const next = found.slice(k + 1).find((l) => l.alone);
    return { ...label, right: next ? next.x0 : Infinity };
  });
}

interface Reading<T> {
  readonly value: T;
  readonly weight: number;
  readonly confidence: number;
}

/** Lê o valor do rótulo: à direita dele, na mesma coluna; senão, nas duas linhas de baixo, na mesma coluna. */
function besides<T>(
  lines: readonly DocumentLine[],
  label: Label,
  parse: (text: string) => T | null,
): Reading<T> | null {
  const line = lines[label.line]!;
  const tolerance = height(line.words[label.from]!);
  const read = (words: readonly DocumentWord[], weight: number): Reading<T> | null => {
    const value = words.length ? parse(words.map((w) => w.text).join(' ')) : null;
    return value === null ? null : { value, weight, confidence: Math.min(...words.map((w) => w.confidence)) };
  };
  const same = read(
    line.words.slice(label.to + 1).filter((w) => w.x0 < label.right - 1),
    label.alone ? label.weight : label.weight * 0.3,
  );
  if (same) return same;
  if (!label.alone) return null;
  for (const below of lines.slice(label.line + 1, label.line + 3)) {
    if (below.top - line.bottom > tolerance * 3.5) break;
    const words = below.words.filter((w) => {
      const middle = (w.x0 + w.x1) / 2;
      return middle > label.x0 - tolerance && w.x0 < label.right - tolerance * 0.2;
    });
    const value = read(words, label.weight);
    if (value) return value;
  }
  return null;
}

const MONTHS = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];

/** A primeira data impressa no trecho: "15/01/2027", "15.01.27" ou "15 de janeiro de 2027". */
export function dateIn(text: string): string | null {
  for (const m of text.matchAll(/(?<![\d/.-])(\d{1,2}) ?([/.-]) ?(\d{1,2}) ?\2 ?(\d{4}|\d{2})(?![\d/])/g)) {
    const date = normalizeLooseDate(`${m[1]!}/${m[3]!}/${m[4]!}`);
    if (date) return date;
  }
  const long = /(?<!\d)(\d{1,2})[ /-]+(?:DE )?([A-Z]{3})[A-Z]*[ /-]+(?:DE )?(\d{4})/.exec(plain(text));
  const month = long ? MONTHS.indexOf(long[2]!) + 1 : 0;
  return long && month > 0
    ? normalizeDate(`${long[3]!}-${String(month).padStart(2, '0')}-${long[1]!.padStart(2, '0')}`)
    : null;
}

const MONEY = /(?<![\d.,/-])(\d{1,3}(?:\. ?\d{3})+|\d{1,9}) ?, ?(\d{2})(?![\d,/%]|\.\d)/g;

/** Os valores em reais do trecho, com centavos (sem centavos não é valor: pode ser número, CEP ou quantidade). */
export const amountsIn = (text: string): string[] =>
  [...text.matchAll(MONEY)]
    .map((m) => normalizeAmount(`${m[1]!.replace(/[. ]/g, '')},${m[2]!}`))
    .filter((v): v is string => v !== null);

const amountIn = (text: string): string | null => amountsIn(text)[0] ?? null;

/** Número do documento: tem de ter algarismo, sem o "NF" ou "Fatura nº" da frente. */
export function documentNumberIn(text: string): string | null {
  const bare = text
    .trim()
    .replace(
      /^(?:(?:NFS?-?e?|NF|Nota(?: Fiscal)?|Fatura|Fat|Dupl?(?:icata)?|Doc|DM|N[oº°r]\.?|N[uú]mero)\b\.?[\s:.-]*)+/i,
      '',
    );
  const token = /^[A-Za-z]{0,4}[\d][\w./-]{0,30}/.exec(bare)?.[0].replace(/[./-]+$/, '') ?? null;
  if (!token || dateIn(token) || amountIn(token)) return null;
  // Com pontos de milhar ("000.004.521"), é o número da nota.
  return /^\d{1,3}(?:\.\d{3})+$/.test(token) ? token.replace(/\./g, '').replace(/^0+(?=\d)/, '') : token;
}

const CNPJ = /(?<![\dA-Z])[\dA-Z]{2} ?\.? ?[\dA-Z]{3} ?\.? ?[\dA-Z]{3} ?\/? ?[\dA-Z]{4} ?-? ?\d{2}(?!\d)/g;
const CPF = /(?<!\d)\d{3} ?\. ?\d{3} ?\. ?\d{3} ?- ?\d{2}(?!\d)/g;

/** O nome: o trecho até o CNPJ, o CPF ou outro dado, sem a pontuação das pontas. */
function nameIn(text: string): string | null {
  const cut = text
    .split(/\s[-–|]?\s*(?:CNPJ|CPF|C\.N\.P\.J|INSC|IE\b)|\d{2}\.?\d{3}\.?\d{3}\/\d{4}|\d{3}\.\d{3}\.\d{3}-\d{2}/i)[0]!
    .replace(/^[\s:.|-]+|[\s:,|-]+$/g, '');
  const name = cleanLine(cut, 3, 120);
  return name &&
    /[A-Za-zÀ-ÿ]{3}/.test(name) &&
    !/^(?:CNPJ|CPF|NOME|RAZAO|ENDERECO|AGENCIA|CODIGO|VENCIMENTO|DATA|VALOR)/.test(plain(name))
    ? name
    : null;
}

const maskCpf = (cpf: string): string => {
  const d = cpf.replace(/\D/g, '');
  return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
};

/** O valor mais votado (soma dos pesos); incerto quando outro valor diferente chega perto ou a leitura foi fraca. */
export function elect<T>(readings: readonly Reading<T>[]): { value: T | null; uncertain: boolean } {
  const votes = new Map<string, { value: T; weight: number; confidence: number }>();
  for (const r of readings) {
    const key = JSON.stringify(r.value);
    const known = votes.get(key);
    if (known) {
      known.weight = Math.max(known.weight, r.weight) + 0.5;
      known.confidence = Math.max(known.confidence, r.confidence);
    } else votes.set(key, { value: r.value, weight: r.weight, confidence: r.confidence });
  }
  const [first, second] = [...votes.values()].sort((a, b) => b.weight - a.weight);
  if (!first) return { value: null, uncertain: false };
  const close = second !== undefined && second.weight >= first.weight - 0.5;
  return { value: first.value, uncertain: close || first.confidence < LOW_CONFIDENCE };
}

export interface PageReading {
  readonly text: string;
  readonly codes: readonly PaymentCodeOk[];
  readonly nfeKeys: readonly NfeKeyOk[];
  readonly values: {
    readonly [
      K in
        'dueOn' | 'issuedOn' | 'amount' | 'total' | 'documentNumber' | 'series' | 'description' | 'ourNumber' | 'parcel'
    ]: Reading<string>[];
  };
  readonly beneficiary: Reading<string>[];
  readonly payer: Reading<string>[];
  readonly parties: readonly {
    readonly role: 'beneficiary' | 'payer' | null;
    readonly cnpj: string | null;
    readonly cpf: string | null;
  }[];
  readonly parcels: readonly { readonly dueOn: string; readonly amount: string }[];
  readonly invalidCode: boolean;
}

export function readPage(page: DocumentPage, today: string): PageReading {
  const lines = linesOf(page);
  const text = pageText(page);
  const labels = lines.flatMap((line, i) => labelsOf(line, i));
  const read = (kind: LabelKind, parse: (t: string) => string | null, alone = false): Reading<string>[] =>
    labels.filter((l) => l.kind === kind && (l.alone || !alone)).flatMap((l) => besides(lines, l, parse) ?? []);
  const codes = findDocumentCodes(text, today);

  // De quem é cada CNPJ ou CPF: do último papel (beneficiário, pagador) que apareceu antes dele, na ordem da leitura.
  const parties: { role: 'beneficiary' | 'payer' | null; cnpj: string | null; cpf: string | null }[] = [];
  let role: 'beneficiary' | 'payer' | 'guarantor' | null = null;
  lines.forEach((line, i) => {
    const marks = labels.filter(
      (l) => l.line === i && l.alone && (l.kind === 'beneficiary' || l.kind === 'payer' || l.kind === 'guarantor'),
    );
    if (marks.length > 0) role = marks[0]!.kind as 'beneficiary' | 'payer' | 'guarantor';
    const content = plain(line.words.map((w) => w.text).join(' '));
    if (role === 'guarantor') return;
    for (const m of content.matchAll(CNPJ)) {
      const cnpj = normalizeCnpj(m[0].replace(/ /g, ''));
      if (isValidCnpj(cnpj)) parties.push({ role, cnpj, cpf: null });
    }
    for (const m of content.matchAll(CPF)) {
      const cpf = m[0].replace(/\D/g, '');
      if (isValidCpf(cpf)) parties.push({ role, cnpj: null, cpf });
    }
  });

  return {
    text,
    codes: codes.paymentCodes,
    nfeKeys: codes.nfeKeys,
    values: {
      dueOn: read('dueOn', dateIn),
      issuedOn: read('issuedOn', dateIn),
      amount: read('amount', amountIn),
      total: read('total', amountIn),
      documentNumber: read('documentNumber', documentNumberIn),
      series: read('series', (t) => /^\W*(\d{1,5}|[A-Z]{1,3})\b/.exec(t)?.[1] ?? null),
      description: read('description', (t) => cleanLine(t.replace(/^[\s:.-]+/, ''), 3, 200), true),
      ourNumber: read('ourNumber', (t) => /^\W*(\d[\d./-]{2,30})/.exec(t)?.[1]?.replace(/[./-]+$/, '') ?? null, true),
      parcel: read('parcel', (t) => /^\W*(\d{1,3}(?:\s*(?:\/|de)\s*\d{1,3})?)(?![\d.,/])/i.exec(t)?.[1] ?? null),
    },
    beneficiary: read('beneficiary', nameIn, true),
    payer: read('payer', nameIn, true),
    parties,
    parcels: duplicatesOf(lines),
    invalidCode: codes.paymentCodes.length === 0 && printedCodeIn(text) !== null,
  };
}

/** O trecho com o desenho de uma linha digitável: cinco blocos (boleto) ou quatro (conta de consumo). */
export const printedCodeIn = (text: string): string | null =>
  /\d{5}[. ]?\d{5} ?\d{5}[. ]?\d{6} ?\d{5}[. ]?\d{6} ?\d ?\d{14}/.exec(text)?.[0] ??
  /8\d{10}[- ]?\d ?\d{11}[- ]?\d ?\d{11}[- ]?\d ?\d{11}[- ]?\d/.exec(text)?.[0] ??
  null;

/** As duplicatas da nota (quadro "Fatura / Duplicatas"): vencimento e valor de cada uma, em pares. */
function duplicatesOf(lines: readonly DocumentLine[]): { dueOn: string; amount: string }[] {
  const textOf = (line: DocumentLine) => line.words.map((w) => w.text).join(' ');
  const start = lines.findIndex(
    (l) => /DUPLICATAS?\b/.test(plain(textOf(l))) && !/\d{2}\/\d{2}\/\d{2}/.test(textOf(l)),
  );
  if (start < 0) return [];
  const dates: string[] = [];
  const amounts: string[] = [];
  for (const line of lines.slice(start + 1, start + 14)) {
    const text = textOf(line);
    if (/CALCULO DO IMPOSTO|TRANSPORTADOR|DADOS DO PRODUTO|BASE DE CALCULO/.test(plain(text))) break;
    for (const m of text.matchAll(/\d{1,2}\/\d{1,2}\/\d{2,4}/g)) {
      const date = dateIn(m[0]);
      if (date) dates.push(date);
    }
    amounts.push(...amountsIn(text));
  }
  return dates.length > 0 && dates.length === amounts.length
    ? dates.map((dueOn, i) => ({ dueOn, amount: amounts[i]! }))
    : [];
}

/** O número do documento; nos boletos da mesma nota ("4521/1", "4521/2"), o número da nota. */
function numberOf(pages: readonly PageReading[], parcels: number, uncertain: Set<DocumentFieldName>): string | null {
  const readings = pages.flatMap((p) => p.values.documentNumber);
  const bases = new Set(readings.map((r) => r.value.replace(/[/-]\d{1,3}$/, '')));
  if (parcels > 1 && bases.size === 1) return [...bases][0]!;
  const { value, uncertain: doubt } = elect(readings);
  if (value !== null && doubt) uncertain.add('documentNumber');
  return value;
}

/** Junta as páginas do documento num só conjunto de campos. `ownCnpjs` são os da própria rede (quem paga). */
export function readDocumentFields(
  pages: readonly DocumentPage[],
  options: { readonly today: string; readonly ownCnpjs: ReadonlySet<string> },
): DocumentFields {
  const own = options.ownCnpjs;
  let read = pages.map((page) => readPage(page, options.today));

  // Contas de fornecedores diferentes no mesmo arquivo: fica a primeira, com o aviso.
  const issuerOf = (p: PageReading): string | null =>
    p.nfeKeys.find((k) => !own.has(k.issuerCnpj))?.issuerCnpj ??
    p.parties.find((x) => x.role === 'beneficiary' && x.cnpj && !own.has(x.cnpj))?.cnpj ??
    null;
  const issuers = [...new Set(read.map(issuerOf).filter((c): c is string => c !== null))];
  const severalSuppliers = issuers.length > 1;
  if (severalSuppliers) read = read.filter((p) => [null, issuers[0]].includes(issuerOf(p)));

  const uncertain = new Set<DocumentFieldName>();
  const pick = (field: keyof PageReading['values'], name: DocumentFieldName | null): string | null => {
    const { value, uncertain: doubt } = elect(read.flatMap((p) => p.values[field]));
    if (value !== null && doubt && name) uncertain.add(name);
    return value;
  };
  const codes = new Map<string, { code: PaymentCodeOk; page: PageReading }>();
  for (const page of read)
    for (const code of page.codes) if (!codes.has(code.barcode)) codes.set(code.barcode, { code, page });
  const nfeKey = read.flatMap((p) => p.nfeKeys).find((k) => !own.has(k.issuerCnpj)) ?? null;

  const total = pick('total', null);
  const printedAmount = pick('amount', codes.size === 1 ? null : 'amount');
  const printedDue = pick('dueOn', codes.size === 1 ? null : 'dueOn');

  // Um boleto por parcela; na nota com duplicatas, o boleto entra na duplicata dele.
  const duplicates = read.map((p) => p.parcels).find((list) => list.length > 0) ?? [];
  const slips = [...codes.values()].map(({ code, page }): DocumentParcel => {
    const onPage = page.codes.length === 1;
    return {
      dueOn: code.dueOn ?? (onPage ? elect(page.values.dueOn).value : null),
      amount: code.amount ?? (onPage ? elect(page.values.amount).value : null),
      code,
    };
  });
  const free = [...slips];
  const parcels: DocumentParcel[] = duplicates.map((d) => {
    const at = free.findIndex((s) => s.dueOn === d.dueOn && s.amount === d.amount);
    return at < 0 ? { ...d, code: null } : free.splice(at, 1)[0]!;
  });
  // Boletos que não casam com as duplicatas valem mais que elas: é o que se paga.
  const list = free.length > 0 ? slips : parcels;
  list.sort((a, b) => (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999'));

  const single = list.length === 1 ? list[0]! : null;
  // Com várias parcelas, um vencimento e um valor por parcela: o rótulo repetido não é dúvida.
  if (list.length > 1) for (const field of ['dueOn', 'amount'] as const) uncertain.delete(field);
  const amount = single?.amount ?? (list.length > 1 ? null : (printedAmount ?? total));
  const dueOn = single?.dueOn ?? (list.length > 1 ? null : printedDue);

  const parties = read.flatMap((p) => p.parties);
  const partyOf = (role: 'beneficiary' | 'payer', names: Reading<string>[]): DocumentParty => {
    const mine = parties.filter((p) => p.role === role && (role === 'payer' || !p.cnpj || !own.has(p.cnpj)));
    const cpf = mine.find((p) => p.cpf)?.cpf ?? null;
    return {
      cnpj: mine.find((p) => p.cnpj)?.cnpj ?? null,
      cpfMasked: cpf ? maskCpf(cpf) : null,
      name: elect(names).value,
    };
  };
  const beneficiary = partyOf(
    'beneficiary',
    read.flatMap((p) => p.beneficiary),
  );
  const ownPayer = parties.find((p) => p.cnpj && own.has(p.cnpj))?.cnpj ?? null;
  const labelled = partyOf(
    'payer',
    read.flatMap((p) => p.payer),
  );
  const payer = { ...labelled, cnpj: ownPayer ?? labelled.cnpj };
  const cnpj = nfeKey?.issuerCnpj ?? beneficiary.cnpj;
  if (cnpj === null && beneficiary.name !== null && elect(read.flatMap((p) => p.beneficiary)).uncertain)
    uncertain.add('supplier');
  const otherCnpjs = [...new Set(parties.map((p) => p.cnpj).filter((c): c is string => c !== null))].filter(
    (c) => !own.has(c) && c !== cnpj && c !== payer.cnpj,
  );

  const receipt = /RECEBEMOS DE (.{1,200}?) (?:OS|AS) (?:PRODUTOS|MERCADORIAS)/i.exec(
    read
      .map((p) => p.text)
      .join(' ')
      .replace(/\n/g, ' '),
  );
  const documentNumber = nfeKey?.number ?? numberOf(read, list.length, uncertain);
  const service = read.some((p) => /NFS-?E|NOTA FISCAL (?:ELETRONICA )?DE SERVICO/.test(plain(p.text)));
  const kind =
    codes.size > 0
      ? [...codes.values()][0]!.code.kind === 'boleto'
        ? 'boleto'
        : 'utility_bill'
      : nfeKey || service
        ? 'nfe'
        : 'other';
  return {
    kind,
    nfeKey,
    beneficiary: { ...beneficiary, cnpj, name: beneficiary.name ?? cleanLine(receipt?.[1], 3, 120) },
    payer,
    otherCnpjs,
    documentNumber,
    series: nfeKey?.series ?? (kind === 'nfe' ? pick('series', 'series') : null),
    description: pick('description', null),
    issuedOn: pick('issuedOn', 'issuedOn'),
    dueOn: printedDue ?? dueOn,
    amount: printedAmount ?? amount,
    total,
    parcels: list,
    uncertain: [...uncertain],
    invalidCode: codes.size === 0 && read.some((p) => p.invalidCode),
    severalSuppliers,
  };
}

/** Uma página só com o que o texto corrido do arquivo achou: códigos, chaves e CNPJs. Nulo se não achou nada. */
export function readDocumentText(texts: readonly string[], today: string): DocumentPage | null {
  const found = texts.map((t) => findDocumentCodes(t, today));
  const lines = [
    ...new Set([
      ...found.flatMap((x) => x.paymentCodes.map((c) => c.digitableLine)),
      ...found.flatMap((x) => x.nfeKeys.map((k) => k.key)),
      ...found.flatMap((x) => x.cnpjs),
    ]),
  ];
  if (lines.length === 0) return null;
  return {
    words: lines.map((text, i) => ({ text, x0: 0, x1: text.length, top: i * 10, bottom: i * 10 + 5, confidence: 100 })),
  };
}

/** A soma das parcelas, quando todas têm valor. */
export function parcelsTotal(parcels: readonly DocumentParcel[]): string | null {
  if (parcels.length === 0 || parcels.some((p) => p.amount === null)) return null;
  return centsToMoney(parcels.reduce((sum, p) => sum + moneyToCents(p.amount!), 0n));
}
