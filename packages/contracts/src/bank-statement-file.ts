import { statementGaps } from './bank-matching.js';
import { isValidCnpj, isValidCpf } from './br.js';

/*
 * (0.78.0, ADR-0059 §2) Leitor do extrato bancário em OFX 1 (SGML) e OFX 2 (XML), usado pela API, pela tela (prévia antes do envio)
 * e pela API fictícia. Só texto: não resolve entidades externas, não segue endereço e não executa nada do arquivo.
 */

/** Tipo enviado no corpo do `POST /finance/bank-reconciliation/statements`. */
export const BANK_STATEMENT_FILE_TYPE = 'application/x-ofx';
export const BANK_STATEMENT_MAX_BYTES = 2 * 1024 * 1024;
export const BANK_STATEMENT_MAX_LINES = 5000;
export const BANK_LINE_MEMO_MAX = 200;

export interface BankStatementFileLine {
  /** `AAAA-MM-DD`. */
  postedOn: string;
  /** Centavos, com sinal: entrada positiva, saída negativa. Nunca zero. */
  cents: bigint;
  /** Número do lançamento no banco; muitos bancos recomeçam a cada arquivo. */
  fitId: string;
  type: string;
  /** Histórico já com CPF, e-mail e telefone mascarados. */
  memo: string;
  reference: string | null;
}

export interface BankStatementFile {
  bankId: string | null;
  branch: string | null;
  accountNumber: string | null;
  periodStart: string;
  periodEnd: string;
  /** Saldo informado pelo banco e o dia dele. */
  balance: { cents: bigint; on: string } | null;
  lines: BankStatementFileLine[];
  /** Linhas de saldo e de valor zero, que não são dinheiro andando. */
  skipped: number;
}

export type BankStatementFileProblem =
  'too_large' | 'not_ofx' | 'credit_card' | 'no_account' | 'currency' | 'too_many_lines' | 'invalid_line';

export const BANK_STATEMENT_FILE_PROBLEM_LABELS: Record<BankStatementFileProblem, string> = {
  too_large: 'O arquivo passa de 2 MB. Baixe o extrato em períodos menores.',
  not_ofx: 'O arquivo não é um extrato em OFX. No site do banco, escolha o formato OFX (ou "Money").',
  credit_card: 'Este é o extrato de um cartão de crédito. Envie o extrato da conta bancária.',
  no_account: 'O arquivo não traz os dados da conta bancária.',
  currency: 'O extrato não está em reais.',
  too_many_lines: `O arquivo tem mais de ${BANK_STATEMENT_MAX_LINES} lançamentos. Baixe o extrato em períodos menores.`,
  invalid_line: 'Um lançamento do arquivo está sem data ou valor válido. Baixe o extrato de novo no site do banco.',
};

export type BankStatementFileResult =
  { ok: true; statements: BankStatementFile[] } | { ok: false; problem: BankStatementFileProblem };

/** Existe no Node e no navegador; o pacote compila sem os tipos de nenhum dos dois. */
declare const TextDecoder: new (label: string, options?: { fatal?: boolean }) => { decode(bytes: Uint8Array): string };

class FileProblem extends Error {
  constructor(readonly problem: BankStatementFileProblem) {
    super(problem);
  }
}

// ---------------------------------------------------------------- texto

/** UTF-8 quando o arquivo é UTF-8 válido; senão Windows-1252, o que os bancos usam sem sempre declarar. */
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntities = (value: string): string =>
  value.replace(
    /&(?:#(\d{1,6})|#x([0-9a-f]{1,5})|([a-z]{2,4}));/gi,
    (all, dec?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const code = dec ? Number(dec) : Number.parseInt(hex!, 16);
      return code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
    },
  );

/** O histórico vem cortado em muitos bancos: o e-mail vale mesmo sem o final. */
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})*/g;
/** Com ou sem pontuação, com espaços no lugar dela e com zeros à esquerda (o campo de 14 posições dos bancos). */
const CPF = /(?<!\d)(0{0,3})(\d{3}[.\s-]?\d{3}[.\s-]?\d{3}[.\s-]?\d{2})(?!\d)/g;
const FORMATTED_CPF = /^\d{3}\.\d{3}\.\d{3}-\d{2}$/;
/** Celular com DDD, escrito de qualquer jeito; o fixo, só quando a escrita mostra que é telefone. */
const MOBILE = /(?<!\d)(?:\+?55[\s-]?)?(?:\([1-9]\d\)|[1-9][1-9])[\s-]?9\d{4}[\s-]?\d{4}(?!\d)/g;
const LANDLINE =
  /(?:\+?55[\s-]?)?\(\d{2}\)\s?\d{4}[-\s]?\d{4}(?!\d)|\+55\s?\d{10}(?!\d)|(?<!\d)[1-9][1-9]\s[2-5]\d{3}-\d{4}(?!\d)/g;

/** Tira do texto do banco o que identifica uma pessoa por documento ou contato. O nome fica: é o que permite conferir. */
export function maskBankText(value: string): string {
  const phone = (text: string) => `•••••-${text.slice(-4)}`;
  return value
    .replace(EMAIL, '•••@•••')
    .replace(CPF, (all, zeros: string, body: string) => {
      const digits = body.replace(/\D/g, '');
      if (!FORMATTED_CPF.test(body) && !isValidCpf(digits)) return all;
      if (zeros.length === 3 && isValidCnpj(all)) return all;
      return `•••.•••.•••-${digits.slice(-2)}`;
    })
    .replace(MOBILE, phone)
    .replace(LANDLINE, phone);
}

// eslint-disable-next-line no-control-regex -- tira os caracteres de controle do texto do banco
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
/** Hífen suave, largura zero e marcas de direção: os mesmos que `cleanText` recusa. */
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]+/g;
const clean = (value: string | undefined): string =>
  (value ?? '').replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();

function memoOf(fields: Fields): string {
  const name = clean(fields.NAME);
  const memo = clean(fields.MEMO);
  const text = !name || memo.toLowerCase().includes(name.toLowerCase()) ? memo : memo ? `${name} · ${memo}` : name;
  return maskBankText(text).slice(0, BANK_LINE_MEMO_MAX).trim() || 'Sem histórico';
}

/** Número do documento. O "-" que alguns bancos põem no lugar do vazio não é referência. */
function referenceOf(fields: Fields): string | null {
  const text = maskBankText(clean(fields.CHECKNUM ?? fields.REFNUM))
    .slice(0, 60)
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : null;
}

const plain = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();

/** "SALDO ANTERIOR", "SALDO DO DIA": alguns bancos mandam o saldo como se fosse um lançamento. */
const BALANCE_LINE = /^(?:SALDO|SDO)\b.*\b(?:ANTERIOR|DIA|FINAL|INICIAL|DISPONIVEL|ATUAL|BLOQUEADO)\b/;

// ---------------------------------------------------------------- data e valor

const ISO_DAY = (digits: string): string => `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;

/** Os 8 primeiros dígitos: a data que o banco mostra. O fuso do arquivo é ignorado. */
function dayOf(value: string | undefined): string | null {
  const match = /^\s*(\d{8})/.exec(value ?? '');
  if (!match) return null;
  const day = ISO_DAY(match[1]!);
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day && day >= '2000-01-01' ? day : null;
}

/** "-1234.56", "1.234,56", "+100,5" → centavos. Nulo quando não dá para ter certeza do valor. */
export function bankAmountCents(value: string | undefined): bigint | null {
  const text = (value ?? '').replace(/\s/g, '');
  const match = /^([+-]?)(\d[\d.,]*)$/.exec(text);
  if (!match) return null;
  const body = match[2]!;
  const at = Math.max(body.lastIndexOf('.'), body.lastIndexOf(','));
  let int = body;
  let frac = '';
  if (at >= 0) {
    int = body.slice(0, at);
    frac = body.slice(at + 1);
    const other = body[at] === '.' ? ',' : '.';
    const groups = int.split(other);
    // O separador de milhar é o outro, de três em três; o decimal aparece uma vez só.
    if (
      int.includes(body[at]!) ||
      (groups.length > 1 && !groups.every((g, i) => (i === 0 ? /^\d{1,3}$/ : /^\d{3}$/).test(g)))
    )
      return null;
    int = groups.join('');
    if (frac.length > 2 && !/^\d{2}0+$/.test(frac)) return null;
    // "1.500" pode ser mil e quinhentos ou um e cinquenta.
    if (frac.length === 3 && groups.length === 1 && /^[1-9]\d{0,2}$/.test(int)) return null;
    frac = frac.slice(0, 2);
  }
  if (!/^\d{1,12}$/.test(int)) return null;
  const cents = BigInt(int) * 100n + BigInt((frac + '00').slice(0, 2));
  return match[1] === '-' ? -cents : cents;
}

// ---------------------------------------------------------------- leitura

type Fields = Record<string, string>;
interface Raw {
  account: Fields;
  currency: string | null;
  list: Fields;
  balance: Fields;
  lines: Fields[];
}

const AGGREGATES = new Set(['STMTRS', 'BANKACCTFROM', 'BANKTRANLIST', 'STMTTRN', 'LEDGERBAL', 'AVAILBAL']);
/**
 * Saídas, quando o banco manda tudo positivo e só o tipo diz o lado. O sinal é de quem manda: a tarifa positiva sozinha é um estorno,
 * e só o débito positivo mostra que o arquivo não usa sinal.
 */
const OUTGOING = new Set(['DEBIT', 'PAYMENT', 'CHECK', 'FEE', 'SRVCHG', 'ATM', 'POS', 'DIRECTDEBIT', 'REPEATPMT']);

function scan(text: string): Raw[] {
  const statements: Raw[] = [];
  let lines = 0;
  let current: Raw | null = null;
  let place: string | null = null;
  // Os campos do OFX 1 não têm fechamento; os do OFX 2 têm. O valor é sempre o texto até a próxima marca.
  for (const [, slash, name, value] of text.matchAll(/<(\/?)([A-Za-z0-9_.]{1,40})(?:\s[^<>]{0,200})?>([^<]*)/g)) {
    const tag = name!.toUpperCase();
    if (slash) {
      if (tag === 'STMTRS') current = null;
      if (AGGREGATES.has(tag)) place = tag === 'STMTTRN' ? 'BANKTRANLIST' : null;
      continue;
    }
    if (tag === 'CCSTMTRS') throw new FileProblem('credit_card');
    if (tag === 'STMTRS') {
      current = { account: {}, currency: null, list: {}, balance: {}, lines: [] };
      statements.push(current);
      place = null;
      continue;
    }
    if (!current) continue;
    if (AGGREGATES.has(tag)) {
      place = tag;
      if (tag === 'STMTTRN') {
        current.lines.push({});
        if (++lines > BANK_STATEMENT_MAX_LINES) throw new FileProblem('too_many_lines');
      }
      continue;
    }
    const field = decodeEntities(value!).trim();
    if (!field) continue;
    const target =
      place === 'STMTTRN'
        ? current.lines.at(-1)!
        : place === 'BANKACCTFROM'
          ? current.account
          : place === 'BANKTRANLIST'
            ? current.list
            : place === 'LEDGERBAL'
              ? current.balance
              : null;
    if (target) target[tag] ??= field;
    else if (tag === 'CURDEF') current.currency = field.toUpperCase();
  }
  return statements;
}

function statementOf(raw: Raw): BankStatementFile {
  if (!raw.account.ACCTID) throw new FileProblem('no_account');
  if (raw.currency && raw.currency !== 'BRL') throw new FileProblem('currency');
  const read = raw.lines.map((fields) => {
    const postedOn = dayOf(fields.DTPOSTED) ?? dayOf(fields.DTUSER);
    const cents = bankAmountCents(fields.TRNAMT);
    if (postedOn === null || cents === null) throw new FileProblem('invalid_line');
    return {
      postedOn,
      cents,
      // Há banco que põe o documento de quem pagou dentro do número do lançamento.
      fitId: maskBankText(clean(fields.FITID)).slice(0, 255),
      type: clean(fields.TRNTYPE).toUpperCase().slice(0, 20) || 'OTHER',
      memo: memoOf(fields),
      reference: referenceOf(fields),
    };
  });
  const lines = read.filter((l) => l.cents !== 0n && !BALANCE_LINE.test(plain(l.memo)));
  if (lines.every((l) => l.cents > 0n) && lines.some((l) => l.type === 'DEBIT')) {
    for (const line of lines) if (OUTGOING.has(line.type)) line.cents = -line.cents;
  }
  const days = lines.map((l) => l.postedOn).sort();
  // Os dois lados do período podem vir trocados.
  const [start, end] = [dayOf(raw.list.DTSTART) ?? days[0], dayOf(raw.list.DTEND) ?? days.at(-1)].sort();
  if (!start || !end) throw new FileProblem('not_ofx');
  const balance = bankAmountCents(raw.balance.BALAMT);
  const on = dayOf(raw.balance.DTASOF);
  return {
    bankId: clean(raw.account.BANKID).slice(0, 20) || null,
    branch: clean(raw.account.BRANCHID).slice(0, 20) || null,
    accountNumber: clean(raw.account.ACCTID).slice(0, 40),
    // Há banco que põe a data do dia no período: vale também o que os lançamentos mostram.
    periodStart: days[0] && days[0] < start ? days[0] : start,
    periodEnd: [end, days.at(-1) ?? end].sort().at(-1)!,
    balance: balance !== null && on !== null ? { cents: balance, on } : null,
    lines,
    skipped: read.length - lines.length,
  };
}

/** No OFX 2, o texto pode vir em `<![CDATA[…]]>`: passa a ser texto comum, com as entidades. */
function withoutCdata(text: string): string {
  const open = '<![CDATA[';
  let out = '';
  let from = 0;
  for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, from)) {
    const end = text.indexOf(']]>', at);
    if (end < 0) break;
    out +=
      text.slice(from, at) +
      text
        .slice(at + open.length, end)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;');
    from = end + 3;
  }
  return out + text.slice(from);
}

/** Lê o arquivo. Nunca lança: o problema volta como valor, com o texto em `BANK_STATEMENT_FILE_PROBLEM_LABELS`. */
export function readBankStatement(bytes: Uint8Array): BankStatementFileResult {
  if (bytes.byteLength > BANK_STATEMENT_MAX_BYTES) return { ok: false, problem: 'too_large' };
  try {
    const text = decode(bytes);
    const at = text.search(/<OFX>/i);
    if (at < 0) throw new FileProblem('not_ofx');
    const statements = scan(withoutCdata(text.slice(at))).map(statementOf);
    if (statements.length === 0) throw new FileProblem('not_ofx');
    return { ok: true, statements };
  } catch (error) {
    if (error instanceof FileProblem) return { ok: false, problem: error.problem };
    throw error;
  }
}

// ---------------------------------------------------------------- de quem é o extrato

const accountChars = (value: string | null): string => (value ?? '').toUpperCase().replace(/[^0-9X]/g, '');
const noZeros = (value: string): string => value.replace(/^0+/, '');

/** O que não bate entre o arquivo e a conta cadastrada: o banco, a conta ou nada. */
export function bankStatementMismatch(
  file: Pick<BankStatementFile, 'bankId' | 'branch' | 'accountNumber'>,
  account: { bankCode: string | null; branch: string | null; accountNumber: string | null },
): 'bank' | 'account' | null {
  const bank = noZeros((file.bankId ?? '').replace(/\D/g, ''));
  const expectedBank = noZeros((account.bankCode ?? '').replace(/\D/g, ''));
  if (bank && expectedBank && bank !== expectedBank) return 'bank';
  const sent = accountChars(file.accountNumber);
  const full = accountChars(account.accountNumber);
  if (!full || !sent) return 'account';
  const branches = [accountChars(account.branch), accountChars(account.branch).slice(0, -1)]
    .filter(Boolean)
    .map(noZeros);
  // Com ou sem o dígito (o "X" às vezes vem como zero), e com ou sem a agência na frente.
  for (const expected of [full, full.replace('X', '0'), full.slice(0, -1)]) {
    const wanted = noZeros(expected);
    if (wanted.length < 2) continue;
    if (noZeros(sent) === wanted) return null;
    if (!sent.endsWith(wanted)) continue;
    const before = noZeros(sent.slice(0, -wanted.length)).replace(/0+$/, '');
    if (before === '' || branches.some((b) => b.replace(/0+$/, '') === before)) return null;
  }
  return 'account';
}

// ---------------------------------------------------------------- o mesmo lançamento em dois arquivos

export interface KnownBankLine {
  fitId: string;
  postedOn: string;
  cents: bigint;
  memo: string;
}

/**
 * Quais lançamentos do arquivo ainda não existem (ADR-0059 §2.1), pela posição no arquivo. Compara por quantidade: dois iguais no
 * mesmo dia entram os dois, e o mês reenviado não duplica. O histórico vem antes do número do banco, que recomeça em muitos arquivos.
 */
export function newBankLines(known: readonly KnownBankLine[], incoming: readonly KnownBankLine[]): number[] {
  const free = new Set(known.keys());
  let left = [...incoming.keys()];
  const memoKey = (l: KnownBankLine) => plain(l.memo).replace(/\s+/g, ' ');
  const passes: ((l: KnownBankLine) => string | null)[] = [
    (l) => JSON.stringify([l.fitId, l.postedOn, l.cents.toString(), memoKey(l)]),
    (l) => JSON.stringify([l.postedOn, l.cents.toString(), memoKey(l)]),
    (l) => (l.fitId ? JSON.stringify([l.fitId, l.postedOn, l.cents.toString()]) : null),
  ];
  for (const key of passes) {
    const pool = new Map<string, number[]>();
    for (const i of free) {
      const k = key(known[i]!);
      if (k !== null) pool.set(k, [...(pool.get(k) ?? []), i]);
    }
    left = left.filter((i) => {
      const k = key(incoming[i]!);
      const match = k === null ? undefined : pool.get(k)?.shift();
      if (match === undefined) return true;
      free.delete(match);
      return false;
    });
  }
  return left;
}

/**
 * O arquivo pode trazer mais de um extrato da mesma conta (um por mês): valem como um só, com o saldo do mais novo. Nulo quando há dias
 * sem extrato entre eles, que ficariam como cobertos.
 */
export function joinBankStatements(statements: readonly BankStatementFile[]): BankStatementFile | null {
  const ordered = [...statements].sort((a, b) =>
    a.periodEnd === b.periodEnd ? 0 : a.periodEnd < b.periodEnd ? -1 : 1,
  );
  const periods = ordered.map((s) => ({ from: s.periodStart, to: s.periodEnd }));
  if (statementGaps(periods).length > 0) return null;
  // Dois extratos que se cruzam repetem os lançamentos dos dias em comum.
  const lines: BankStatementFileLine[] = [];
  for (const s of ordered) lines.push(...newBankLines(lines, s.lines).map((i) => s.lines[i]!));
  return { ...ordered.at(-1)!, periodStart: periods.map((p) => p.from).sort()[0]!, lines };
}
export const BANK_STATEMENT_GAP_MESSAGE =
  'O arquivo traz períodos separados, com dias sem extrato no meio. Baixe o período inteiro ou envie um arquivo para cada parte.';
