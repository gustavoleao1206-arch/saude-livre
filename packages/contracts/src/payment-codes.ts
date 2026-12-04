import { isValidCnpj, normalizeCnpj } from './br.js';
import { centsToMoney } from './money.js';
import { NFE_ACCESS_KEY_PATTERN, nfeAccessKeyCheckDigit, normalizeNfeAccessKey, parseNfeAccessKey } from './nfe.js';

/*
 * Leitura grátis dos códigos de pagamento e da chave da NF-e (ADR-0037). Funções puras, sem dependência,
 * iguais na tela (leitor de código de barras, código colado) e na API (texto do PDF). Só devolvem o que
 * passa nos dígitos verificadores: um código com um dígito errado nunca preenche nada.
 *
 * Boleto de cobrança (FEBRABAN):
 * - código de barras, 44 dígitos: banco(3) moeda(1) DV geral(1) fator de vencimento(4) valor(10)
 *   campo livre(25);
 * - linha digitável, 47 dígitos: campo 1 = banco + moeda + campo livre 1–5, com DV; campo 2 = campo
 *   livre 6–15, com DV; campo 3 = campo livre 16–25, com DV; campo 4 = DV geral; campo 5 = fator + valor;
 * - DV dos campos 1 a 3: módulo 10 (abaixo);
 * - DV geral: módulo 11 sobre as 43 posições sem o DV, pesos 2 a 9 da direita para a esquerda;
 *   DV = 11 − resto, e o resultado 0, 10 ou 11 vira 1 (o DV geral do boleto nunca é 0);
 * - moeda: só 9 (real); a 0 ("outras moedas") é recusada.
 *
 * Arrecadação (contas de consumo e tributos), "Layout padrão de arrecadação/recebimento com utilização
 * do código de barras" da FEBRABAN, versão 8 (vigente desde 01/06/2026):
 * - código de barras, 44 dígitos: produto "8"(1) segmento(1) identificador de valor(1) DV geral(1)
 *   valor(11) empresa/órgão(4, ou a raiz do CNPJ com 8 no segmento 6) campo livre;
 * - linha digitável ("representação numérica"), 48 dígitos: 4 blocos de 11 posições, cada um seguido do
 *   seu DV. Os DVs dos blocos não fazem parte do código de barras;
 * - o identificador de valor (3º dígito) escolhe o módulo, do DV geral e dos DVs dos blocos:
 *   6 (valor efetivo em reais) e 7 (quantidade de moeda ou valor a reajustar por índice) → módulo 10;
 *   8 (valor efetivo em reais) e 9 (quantidade de moeda ou valor a reajustar) → módulo 11;
 * - módulo 10: pesos 2, 1, 2, 1… da direita para a esquerda; somam-se os ALGARISMOS de cada produto;
 *   DV = 10 − (soma mod 10), e resto 0 dá DV 0. É a mesma conta dos campos da linha do boleto;
 * - módulo 11: pesos 2 a 9 da direita para a esquerda; DV = 11 − resto. Pelo layout, "quando o resto da
 *   divisão for igual a 0 ou 1, atribui-se ao DV o dígito 0, e quando for 10, o dígito 1" (11 − 10 já dá
 *   1). É a regra da chave da NF-e, então `nfeAccessKeyCheckDigit` é reaproveitado. Os exemplos do layout
 *   (01230067896 → módulo 10 = 3, módulo 11 = 0) estão nos testes;
 * - o DV geral é a 4ª posição, calculado sobre as outras 43;
 * - valor: posições 5 a 15, em centavos, quando o identificador é 6 ou 8. Com 7 ou 9 é uma referência
 *   (quantidade de moeda, valor a reajustar), e o valor volta `null`;
 * - segmentos (2º dígito): 1 a 7 e 9. O 0 e o 8 não existem no layout, e o código é recusado;
 * - o vencimento não vem no código.
 *
 * Fator de vencimento do boleto: dias desde 07/10/1997 (fator 1000 = 03/07/2000; 9999 = 21/02/2025).
 * Em 22/02/2025 o fator voltou a 1000: no ciclo novo, 1000 = 22/02/2025, ou seja, cada ciclo fica 9.000
 * dias depois do anterior. O código não diz o ciclo: das datas possíveis do mesmo fator, vale a mais
 * próxima da data de referência (hoje), o que acerta qualquer vencimento até cerca de 12 anos antes ou
 * depois dela. No empate exato, a data mais nova. Fator 0000 = sem vencimento. Fatores 0001 a 0999 só
 * existiram de 1997 a 2000 e ficam no ciclo antigo. As contas são em dias UTC, sem fuso local.
 */

// ---------------------------------------------------------------- tipos

export type PaymentCodeKind = 'boleto' | 'utility';

export interface PaymentCodeOk {
  ok: true;
  /** `boleto` (cobrança bancária) ou `utility` (arrecadação: consumo, tributos, multas). */
  kind: PaymentCodeKind;
  /** Código de barras, 44 dígitos. */
  barcode: string;
  /** Linha digitável, só dígitos: 47 (boleto) ou 48 (arrecadação). */
  digitableLine: string;
  /** Código do banco (3 dígitos) no boleto; `null` na arrecadação. */
  bankCode: string | null;
  /** Valor em reais, texto com 2 casas ("123.45"); `null` sem valor fixo (zeros) ou valor de referência. */
  amount: string | null;
  /** Vencimento "AAAA-MM-DD" (boleto); `null` com fator 0000 e na arrecadação. */
  dueOn: string | null;
  /** Segmento da arrecadação; `null` no boleto. */
  segment: { code: string; label: string } | null;
}

export type PaymentCodeErrorReason = 'length' | 'check_digit' | 'not_a_code';

export interface PaymentCodeError {
  ok: false;
  /**
   * `length`: a quantidade de dígitos não é 44, 47 ou 48; `check_digit`: algum dígito verificador não
   * confere; `not_a_code`: há letras ou outros sinais, ou os dígitos não formam um código conhecido
   * (inclusive uma chave de NF-e válida colada no lugar do boleto).
   */
  reason: PaymentCodeErrorReason;
}

export type PaymentCodeResult = PaymentCodeOk | PaymentCodeError;

export interface NfeKeyOk {
  ok: true;
  /** Chave normalizada (44 posições). */
  key: string;
  /** Código IBGE da UF (cUF), 2 dígitos. */
  uf: string;
  /** Mês de emissão, "AAAA-MM". */
  yearMonth: string;
  /** CNPJ do emitente, 14 posições (pode ser alfanumérico). */
  issuerCnpj: string;
  /** Modelo do documento ("55"). */
  model: string;
  /** Série, sem zeros à esquerda. */
  series: string;
  /** Número da nota (nNF), sem zeros à esquerda. */
  number: string;
}

export type NfeKeyErrorReason = 'length' | 'check_digit' | 'not_a_code' | 'invalid_field';

export interface NfeKeyError {
  ok: false;
  /**
   * `length`: não tem 44 posições; `check_digit`: o dígito verificador não confere; `not_a_code`: há
   * sinais fora da máscara ou letras fora do CNPJ; `invalid_field`: a conta fecha, mas a UF, o mês, o
   * modelo (só 55), o tipo de emissão ou o CNPJ do emitente não existe.
   */
  reason: NfeKeyErrorReason;
}

export type NfeKeyResult = NfeKeyOk | NfeKeyError;

export interface DocumentCodes {
  /** Boletos e contas de arrecadação, sem repetição (pelo código de barras), na ordem do texto. */
  paymentCodes: PaymentCodeOk[];
  /** Chaves de NF-e, sem repetição, na ordem do texto. */
  nfeKeys: NfeKeyOk[];
  /** CNPJs válidos soltos no texto (fora dos códigos achados), normalizados, sem repetição. */
  cnpjs: string[];
}

/** Segmentos da arrecadação (2º dígito do código), conforme o layout da FEBRABAN. */
export const UTILITY_SEGMENT_LABELS: Readonly<Record<string, string>> = {
  '1': 'Prefeituras',
  '2': 'Saneamento',
  '3': 'Energia elétrica e gás',
  '4': 'Telecomunicações',
  '5': 'Órgãos governamentais',
  '6': 'Carnês e assemelhados ou demais empresas identificadas pelo CNPJ',
  '7': 'Multas de trânsito',
  '9': 'Uso exclusivo do banco',
};

/** Tamanho máximo do texto examinado por `findDocumentCodes` (o resto é ignorado). */
export const DOCUMENT_TEXT_MAX_LENGTH = 2_000_000;

// ---------------------------------------------------------------- dígitos verificadores

const digitAt = (digits: string, index: number): number => digits.charCodeAt(index) - 48;

/** Módulo 10 da FEBRABAN: pesos 2, 1, 2, 1… da direita para a esquerda, somando os algarismos dos produtos. */
const mod10 = (digits: string): number => {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    const product = digitAt(digits, i) * weight;
    sum += product > 9 ? product - 9 : product;
    weight = weight === 2 ? 1 : 2;
  }
  return (10 - (sum % 10)) % 10;
};

/** Módulo 11 da arrecadação: resto 0 ou 1 → 0; resto 10 → 1. Mesma regra da chave da NF-e. */
const utilityMod11 = (digits: string): number => nfeAccessKeyCheckDigit(digits);

/**
 * Módulo 11 do DV geral do boleto: o resultado 0, 10 ou 11 vira 1. Com a regra da NF-e, o DV 0 só sai
 * com resto 0 ou 1 (11 e 10), e o resto 10 já dá 1; então basta trocar o 0 por 1.
 */
const boletoMod11 = (digits: string): number => nfeAccessKeyCheckDigit(digits) || 1;

// ---------------------------------------------------------------- datas e valores

const DAY_MS = 86_400_000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
/** 07/10/1997, a base do fator de vencimento, em dias desde 01/01/1970 (UTC). */
const DUE_FACTOR_BASE_DAY = Date.UTC(1997, 9, 7) / DAY_MS;
/** O fator volta a 1000 depois do 9999: cada ciclo tem 9.000 dias. */
const DUE_FACTOR_CYCLE_DAYS = 9000;

/** "AAAA-MM-DD" → dias desde 01/01/1970 (UTC). Data inexistente → `RangeError`. */
function dayFromIsoDate(value: string): number {
  const match = ISO_DATE_PATTERN.exec(value);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
      return date.getTime() / DAY_MS;
    }
  }
  throw new RangeError('Data de referência inválida: use AAAA-MM-DD');
}

const isoDateFromDay = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** Vencimento do fator, no ciclo mais próximo da referência (ver o comentário do topo). */
function dueDateFromFactor(factor: number, referenceDay: number): string | null {
  if (factor === 0) return null;
  const firstCycle = DUE_FACTOR_BASE_DAY + factor;
  if (factor < 1000) return isoDateFromDay(firstCycle);
  const cycles = Math.max(0, Math.round((referenceDay - firstCycle) / DUE_FACTOR_CYCLE_DAYS));
  return isoDateFromDay(firstCycle + cycles * DUE_FACTOR_CYCLE_DAYS);
}

/** Valor em centavos (só dígitos) → "1234.50"; zero → `null` (sem valor fixo). */
function amountFromCents(digits: string): string | null {
  const cents = BigInt(digits);
  return cents === 0n ? null : centsToMoney(cents);
}

// ---------------------------------------------------------------- boleto de cobrança

/** Campos da linha digitável protegidos pelo módulo 10: [início, fim) e o DV na posição `fim`. */
const BOLETO_LINE_FIELDS = [
  [0, 9],
  [10, 20],
  [21, 31],
] as const;

const boletoBarcodeFromLine = (line: string): string =>
  line.slice(0, 4) +
  line.slice(32, 33) +
  line.slice(33, 47) +
  line.slice(4, 9) +
  line.slice(10, 20) +
  line.slice(21, 31);

function boletoLineFromBarcode(barcode: string): string {
  const field1 = barcode.slice(0, 4) + barcode.slice(19, 24);
  const field2 = barcode.slice(24, 34);
  const field3 = barcode.slice(34, 44);
  return (
    field1 +
    String(mod10(field1)) +
    field2 +
    String(mod10(field2)) +
    field3 +
    String(mod10(field3)) +
    barcode.slice(4, 5) +
    barcode.slice(5, 19)
  );
}

const boletoGeneralDigitOk = (barcode: string): boolean =>
  boletoMod11(barcode.slice(0, 4) + barcode.slice(5)) === digitAt(barcode, 4);

/**
 * Depois dos dígitos verificadores, a moeda (4ª posição) precisa ser 9, o real. A 0 ("outras moedas")
 * não diz o valor em reais. Exigir o 9 também afasta números que passariam no único DV do código de
 * barras por acaso (cerca de 1 em 10), como as chaves de NF-e de 2020 a 2028, que têm 0 a 8 nessa
 * posição (o 2º dígito do ano).
 */
function boletoResult(barcode: string, line: string, referenceDay: number): PaymentCodeResult {
  if (barcode.slice(3, 4) !== '9') return fail('not_a_code');
  return {
    ok: true,
    kind: 'boleto',
    barcode,
    digitableLine: line,
    bankCode: barcode.slice(0, 3),
    amount: amountFromCents(barcode.slice(9, 19)),
    dueOn: dueDateFromFactor(Number(barcode.slice(5, 9)), referenceDay),
    segment: null,
  };
}

function parseBoletoBarcode(barcode: string, referenceDay: number): PaymentCodeResult {
  if (!boletoGeneralDigitOk(barcode)) return fail('check_digit');
  return boletoResult(barcode, boletoLineFromBarcode(barcode), referenceDay);
}

function parseBoletoLine(line: string, referenceDay: number): PaymentCodeResult {
  for (const [start, end] of BOLETO_LINE_FIELDS) {
    if (mod10(line.slice(start, end)) !== digitAt(line, end)) return fail('check_digit');
  }
  const barcode = boletoBarcodeFromLine(line);
  if (!boletoGeneralDigitOk(barcode)) return fail('check_digit');
  return boletoResult(barcode, line, referenceDay);
}

// ---------------------------------------------------------------- arrecadação

interface UtilityHeader {
  checkDigit: (digits: string) => number;
  /** Identificador 6 ou 8: valor efetivo em reais. 7 ou 9: referência. */
  effectiveValue: boolean;
  segment: { code: string; label: string };
}

/** Lê os 3 primeiros dígitos (produto 8, segmento, identificador de valor); `null` se não forem válidos. */
function utilityHeader(code: string): UtilityHeader | null {
  if (!code.startsWith('8')) return null;
  const segmentCode = code.slice(1, 2);
  const label = UTILITY_SEGMENT_LABELS[segmentCode];
  if (label === undefined) return null;
  const identifier = code.slice(2, 3);
  const segment = { code: segmentCode, label };
  if (identifier === '6' || identifier === '7')
    return { checkDigit: mod10, effectiveValue: identifier === '6', segment };
  if (identifier === '8' || identifier === '9') {
    return { checkDigit: utilityMod11, effectiveValue: identifier === '8', segment };
  }
  return null;
}

function utilityLineFromBarcode(barcode: string, checkDigit: (digits: string) => number): string {
  let line = '';
  for (let start = 0; start < 44; start += 11) {
    const block = barcode.slice(start, start + 11);
    line += block + String(checkDigit(block));
  }
  return line;
}

const utilityGeneralDigitOk = (barcode: string, header: UtilityHeader): boolean =>
  header.checkDigit(barcode.slice(0, 3) + barcode.slice(4)) === digitAt(barcode, 3);

const utilityResult = (barcode: string, line: string, header: UtilityHeader): PaymentCodeOk => ({
  ok: true,
  kind: 'utility',
  barcode,
  digitableLine: line,
  bankCode: null,
  amount: header.effectiveValue ? amountFromCents(barcode.slice(4, 15)) : null,
  dueOn: null,
  segment: header.segment,
});

function parseUtilityBarcode(barcode: string): PaymentCodeResult {
  const header = utilityHeader(barcode);
  if (!header) return fail('not_a_code');
  if (!utilityGeneralDigitOk(barcode, header)) return fail('check_digit');
  return utilityResult(barcode, utilityLineFromBarcode(barcode, header.checkDigit), header);
}

function parseUtilityLine(line: string): PaymentCodeResult {
  const header = utilityHeader(line);
  if (!header) return fail('not_a_code');
  let barcode = '';
  for (let start = 0; start < 48; start += 12) {
    const block = line.slice(start, start + 11);
    if (header.checkDigit(block) !== digitAt(line, start + 11)) return fail('check_digit');
    barcode += block;
  }
  if (!utilityGeneralDigitOk(barcode, header)) return fail('check_digit');
  return utilityResult(barcode, line, header);
}

// ---------------------------------------------------------------- leitura de um código

const fail = (reason: PaymentCodeErrorReason): PaymentCodeError => ({ ok: false, reason });

/** Maior entrada aceita por `parsePaymentCode` (o código com máscara e espaços cabe com folga). */
const PAYMENT_CODE_INPUT_MAX_LENGTH = 256;
/** Separadores aceitos entre os dígitos: espaços e quebras de linha, ponto, hífen e traços tipográficos. */
const PAYMENT_CODE_SEPARATORS = /[\s.\-‐-–]/g;
const ONLY_DIGITS_PATTERN = /^\d+$/;

/** Despacha pelo tamanho; `digits` só tem dígitos. */
function parseCodeDigits(digits: string, referenceDay: number, nfeKeyChecked: boolean): PaymentCodeResult {
  switch (digits.length) {
    case 44:
      if (digits.startsWith('8')) return parseUtilityBarcode(digits);
      // A chave da NF-e também tem 44 dígitos (e o DANFE traz o código de barras dela): não é boleto.
      if (!nfeKeyChecked && parseNfeAccessKey(digits) !== null) return fail('not_a_code');
      return parseBoletoBarcode(digits, referenceDay);
    case 47:
      return parseBoletoLine(digits, referenceDay);
    case 48:
      return digits.startsWith('8') ? parseUtilityLine(digits) : fail('not_a_code');
    default:
      return fail('length');
  }
}

/**
 * Lê um boleto (código de barras de 44 dígitos ou linha digitável de 47) ou uma conta de arrecadação
 * (44 ou 48, começando com 8), com ou sem espaços, pontos, hífens e quebras de linha. Confere todos os
 * dígitos verificadores e devolve o código nas duas formas, o banco, o valor, o vencimento e o segmento.
 * `reference` é a data de hoje ("AAAA-MM-DD"), usada para escolher o ciclo do fator de vencimento;
 * data inválida → `RangeError`.
 */
export function parsePaymentCode(input: string, reference: string): PaymentCodeResult {
  const referenceDay = dayFromIsoDate(reference);
  if (input.length > PAYMENT_CODE_INPUT_MAX_LENGTH) return fail('length');
  const digits = input.replace(PAYMENT_CODE_SEPARATORS, '');
  if (!ONLY_DIGITS_PATTERN.test(digits)) return fail('not_a_code');
  return parseCodeDigits(digits, referenceDay, false);
}

/**
 * Agrupa a linha digitável como ela é impressa:
 * - boleto: `00000.00000 00000.000000 00000.000000 0 00000000000000`;
 * - arrecadação: `00000000000-0 00000000000-0 00000000000-0 00000000000-0`.
 * Aceita também o código de barras de 44 dígitos (converte para a linha). Não confere os dígitos
 * verificadores (use `parsePaymentCode`). O que não reconhece volta só com os dígitos, ou como veio se
 * tiver outros caracteres.
 */
export function formatDigitableLine(line: string): string {
  let digits = line.replace(PAYMENT_CODE_SEPARATORS, '');
  if (!ONLY_DIGITS_PATTERN.test(digits)) return line;
  if (digits.length === 44) {
    if (!digits.startsWith('8')) digits = boletoLineFromBarcode(digits);
    else {
      const header = utilityHeader(digits);
      if (header) digits = utilityLineFromBarcode(digits, header.checkDigit);
    }
  }
  if (digits.length === 47) {
    return `${digits.slice(0, 5)}.${digits.slice(5, 10)} ${digits.slice(10, 15)}.${digits.slice(15, 21)} ${digits.slice(21, 26)}.${digits.slice(26, 32)} ${digits.slice(32, 33)} ${digits.slice(33)}`;
  }
  if (digits.length === 48) {
    const blocks: string[] = [];
    for (let start = 0; start < 48; start += 12) {
      blocks.push(`${digits.slice(start, start + 11)}-${digits.slice(start + 11, start + 12)}`);
    }
    return blocks.join(' ');
  }
  return digits;
}

// ---------------------------------------------------------------- chave da NF-e

/** Caracteres possíveis na chave já sem a máscara (letras só no CNPJ alfanumérico do emitente). */
const NFE_KEY_CHARS_PATTERN = /^[0-9A-Z]+$/;

/**
 * Lê a chave de acesso da NF-e (com ou sem espaços e pontuação) e diz por que ela não vale. As regras
 * são as de `parseNfeAccessKey` (nfe.ts): dígito verificador, UF, mês, modelo 55, tipo de emissão e
 * CNPJ do emitente. Tem outro nome porque `parseNfeAccessKey` já é exportado pelo pacote.
 * Layout: cUF(2) AAMM(4) CNPJ(14) modelo(2) série(3) nNF(9) tpEmis(1) cNF(8) cDV(1).
 */
export function readNfeAccessKey(value: string): NfeKeyResult {
  if (value.length > PAYMENT_CODE_INPUT_MAX_LENGTH) return { ok: false, reason: 'length' };
  const key = normalizeNfeAccessKey(value);
  if (!NFE_KEY_CHARS_PATTERN.test(key)) return { ok: false, reason: 'not_a_code' };
  if (key.length !== 44) return { ok: false, reason: 'length' };
  if (!NFE_ACCESS_KEY_PATTERN.test(key)) return { ok: false, reason: 'not_a_code' };
  if (nfeAccessKeyCheckDigit(key.slice(0, 43)) !== digitAt(key, 43)) return { ok: false, reason: 'check_digit' };
  const parts = parseNfeAccessKey(key);
  if (!parts) return { ok: false, reason: 'invalid_field' };
  return {
    ok: true,
    key,
    uf: key.slice(0, 2),
    yearMonth: `20${key.slice(2, 4)}-${key.slice(4, 6)}`,
    issuerCnpj: parts.issuerCnpj,
    model: parts.model,
    series: String(parts.series),
    number: String(parts.number),
  };
}

// ---------------------------------------------------------------- busca em texto livre

/** Tamanhos procurados, do maior para o menor: a linha de 48 e a de 47 contêm trechos de 44. */
const CANDIDATE_SIZES = [48, 47, 44] as const;
/** Maior trecho entre dois grupos de dígitos do mesmo código ("23790.12345  60000…", "-X "). */
const MAX_SEPARATOR_LENGTH = 8;

/** Sequência de grupos de dígitos separados só por espaços, pontos, hífens e uma quebra de linha. */
interface DigitChain {
  parts: string[];
  textStarts: number[];
  textEnds: number[];
  digitCount: number;
}

interface TextSpan {
  start: number;
  end: number;
}

const emptyChain = (): DigitChain => ({ parts: [], textStarts: [], textEnds: [], digitCount: 0 });

const isDigitCode = (code: number): boolean => code >= 48 && code <= 57;

/**
 * Como um caractere entre dois grupos de dígitos conta: 0 = encerra a sequência; 1 = separador (espaço,
 * tabulação, espaço sem quebra, ponto, hífen, traço); 2 = quebra de linha. O `\r` é tratado por quem chama.
 */
function separatorKind(code: number): 0 | 1 | 2 {
  if (code === 10 || code === 0x2028 || code === 0x2029) return 2;
  if (
    code === 32 ||
    code === 9 ||
    code === 46 ||
    code === 45 ||
    code === 0xa0 ||
    code === 0x202f ||
    (code >= 0x2000 && code <= 0x200a) ||
    (code >= 0x2010 && code <= 0x2013)
  ) {
    return 1;
  }
  return 0;
}

/**
 * Procura os códigos de uma sequência. Cada candidato começa e termina num limite de grupo (o código
 * impresso tem os seus próprios espaços); de cada início, tenta 48, 47 e 44 dígitos e fica com o primeiro
 * que passa nos dígitos verificadores. Achado um código, a busca continua depois dele.
 */
function scanChain(chain: DigitChain, accept: (digits: string) => boolean, spans: TextSpan[]): void {
  const digits = chain.parts.join('');
  const digitStarts: number[] = [];
  const groupEnds = new Uint8Array(digits.length + 1);
  let position = 0;
  for (const part of chain.parts) {
    digitStarts.push(position);
    position += part.length;
    groupEnds[position] = 1;
  }
  let group = 0;
  while (group < digitStarts.length) {
    const start = digitStarts[group] ?? 0;
    const size = CANDIDATE_SIZES.find(
      (candidate) => groupEnds[start + candidate] === 1 && accept(digits.slice(start, start + candidate)),
    );
    if (size === undefined) {
      group += 1;
      continue;
    }
    let last = group;
    while ((digitStarts[last + 1] ?? Infinity) < start + size) last += 1;
    spans.push({ start: chain.textStarts[group] ?? 0, end: chain.textEnds[last] ?? 0 });
    group = last + 1;
  }
}

/** Trecho que pode ser um CNPJ solto: letras, dígitos e a máscara, sem espaços. */
const CNPJ_TOKEN_PATTERN = /[0-9A-Za-z./-]+/g;
const CNPJ_PLAIN_PATTERN = /^\d{14}$/;
/** Com letras (CNPJ alfanumérico), só com a máscara completa. */
const CNPJ_MASKED_PATTERN = /^[0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\/[0-9A-Z]{4}-\d{2}$/;
const isMaskPunctuation = (char: string | undefined): boolean => char === '.' || char === '/' || char === '-';

/** Tira a pontuação das pontas ("11.222.333/0001-81." no fim da frase). */
function trimMaskPunctuation(token: string): string {
  let start = 0;
  let end = token.length;
  while (start < end && isMaskPunctuation(token[start])) start += 1;
  while (end > start && isMaskPunctuation(token[end - 1])) end -= 1;
  return token.slice(start, end);
}

/**
 * Procura, em texto livre (de um PDF ou de OCR), linhas digitáveis e códigos de barras de boleto e de
 * arrecadação, chaves de NF-e e CNPJs. Os dígitos podem vir quebrados por espaços, pontos, hífens e uma
 * quebra de linha simples (uma linha em branco separa). Só volta o que passa nos dígitos verificadores,
 * sem repetição e na ordem do texto.
 * - Chave da NF-e e boleto (44 dígitos): a chave válida vale como chave, não como boleto.
 * - CNPJ: só o que está solto, 14 dígitos com ou sem a máscara `00.000.000/0000-00` (alfanumérico só com
 *   a máscara), e fora dos códigos achados (o último campo da linha do boleto tem 14 dígitos).
 * - A chave com CNPJ alfanumérico só é achada por `readNfeAccessKey`: aqui procuramos dígitos.
 * - Examina só os primeiros `DOCUMENT_TEXT_MAX_LENGTH` caracteres. Tempo linear, sem expressões que
 *   possam retroceder.
 */
export function findDocumentCodes(text: string, reference: string): DocumentCodes {
  const referenceDay = dayFromIsoDate(reference);
  const source = text.length > DOCUMENT_TEXT_MAX_LENGTH ? text.slice(0, DOCUMENT_TEXT_MAX_LENGTH) : text;
  const result: DocumentCodes = { paymentCodes: [], nfeKeys: [], cnpjs: [] };
  const seen = new Set<string>();
  const spans: TextSpan[] = [];

  const accept = (digits: string): boolean => {
    if (digits.length === 44 && !digits.startsWith('8')) {
      const nfe = readNfeAccessKey(digits);
      if (nfe.ok) {
        if (!seen.has(`nfe:${nfe.key}`)) {
          seen.add(`nfe:${nfe.key}`);
          result.nfeKeys.push(nfe);
        }
        return true;
      }
    }
    const code = parseCodeDigits(digits, referenceDay, true);
    if (!code.ok) return false;
    if (!seen.has(`code:${code.barcode}`)) {
      seen.add(`code:${code.barcode}`);
      result.paymentCodes.push(code);
    }
    return true;
  };

  let chain = emptyChain();
  const flush = (): void => {
    if (chain.digitCount >= 44) scanChain(chain, accept, spans);
    if (chain.parts.length > 0) chain = emptyChain();
  };

  const length = source.length;
  let i = 0;
  while (i < length) {
    if (isDigitCode(source.charCodeAt(i))) {
      const start = i;
      i += 1;
      while (i < length && isDigitCode(source.charCodeAt(i))) i += 1;
      chain.parts.push(source.slice(start, i));
      chain.textStarts.push(start);
      chain.textEnds.push(i);
      chain.digitCount += i - start;
      continue;
    }
    // Entre dois grupos: só separadores, no máximo uma quebra de linha, num trecho curto.
    const start = i;
    let breaks = 0;
    let joins = true;
    while (i < length) {
      const code = source.charCodeAt(i);
      if (isDigitCode(code)) break;
      if (joins) {
        // "\r\n" conta uma quebra só (no "\n"); "\r" sozinho também é quebra.
        const kind = code === 13 ? (source.charCodeAt(i + 1) === 10 ? 1 : 2) : separatorKind(code);
        if (kind === 0 || i - start >= MAX_SEPARATOR_LENGTH) joins = false;
        else if (kind === 2) {
          breaks += 1;
          if (breaks > 1) joins = false;
        }
      }
      i += 1;
    }
    if (!joins) flush();
  }
  flush();

  let spanIndex = 0;
  for (const match of source.matchAll(CNPJ_TOKEN_PATTERN)) {
    const raw = match[0];
    if (raw.length < 14 || raw.length > 24) continue;
    const token = trimMaskPunctuation(raw).toUpperCase();
    if (!CNPJ_PLAIN_PATTERN.test(token) && !CNPJ_MASKED_PATTERN.test(token)) continue;
    const start = match.index;
    const end = start + raw.length;
    while (spanIndex < spans.length && (spans[spanIndex]?.end ?? 0) <= start) spanIndex += 1;
    if ((spans[spanIndex]?.start ?? Infinity) < end) continue;
    if (!isValidCnpj(token)) continue;
    const cnpj = normalizeCnpj(token);
    if (!seen.has(`cnpj:${cnpj}`)) {
      seen.add(`cnpj:${cnpj}`);
      result.cnpjs.push(cnpj);
    }
  }
  return result;
}
