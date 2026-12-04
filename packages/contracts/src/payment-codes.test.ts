import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_TEXT_MAX_LENGTH,
  findDocumentCodes,
  formatDigitableLine,
  parsePaymentCode,
  readNfeAccessKey,
} from './payment-codes.js';

/*
 * Os códigos dos testes são sintéticos e montados aqui, com dígitos verificadores calculados por funções
 * escritas de novo neste arquivo (não pelas do módulo testado). As funções do teste são presas aos
 * exemplos do layout de arrecadação da FEBRABAN (versão 8).
 */

const REF = '2026-12-03';

// ---------------------------------------------------------------- dígitos verificadores (independentes)

const digitsOf = (s: string): number[] => [...s].map((c) => c.charCodeAt(0) - 48);

/** Módulo 10: pesos 2, 1… da direita; soma os algarismos de cada produto; resto 0 → 0. */
function mod10(s: string): number {
  const total = digitsOf(s)
    .reverse()
    .reduce((acc, d, i) => {
      const product = d * (i % 2 === 0 ? 2 : 1);
      return acc + Math.floor(product / 10) + (product % 10);
    }, 0);
  return total % 10 === 0 ? 0 : 10 - (total % 10);
}

/** Resto do módulo 11 com pesos 2 a 9 da direita para a esquerda. */
const rest11 = (s: string): number =>
  digitsOf(s)
    .reverse()
    .reduce((acc, d, i) => acc + d * (2 + (i % 8)), 0) % 11;

/** Boleto: DV = 11 − resto; 0, 10 ou 11 → 1. */
function boletoDv(s: string): number {
  const dv = 11 - rest11(s);
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
}

/** Arrecadação: resto 0 ou 1 → 0; resto 10 → 1; senão 11 − resto. */
function utilityDv(s: string): number {
  const rest = rest11(s);
  if (rest === 0 || rest === 1) return 0;
  if (rest === 10) return 1;
  return 11 - rest;
}

/** CNPJ (numérico ou alfanumérico, valor = ASCII − 48). */
function withCnpjDigits(base12: string): string {
  const dv = (s: string, weights: number[]): number => {
    const rest = weights.reduce((acc, w, i) => acc + (s.charCodeAt(i) - 48) * w, 0) % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  const d1 = dv(base12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = dv(base12 + String(d1), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return base12 + String(d1) + String(d2);
}

// ---------------------------------------------------------------- montagem dos códigos

const DAY = 86_400_000;
const dayOf = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / DAY;
const addDays = (iso: string, days: number): string => new Date((dayOf(iso) + days) * DAY).toISOString().slice(0, 10);
const oldFactor = (iso: string): string => String(dayOf(iso) - dayOf('1997-10-07')).padStart(4, '0');
const newFactor = (iso: string): string => String(1000 + dayOf(iso) - dayOf('2025-02-22'));

function boletoBarcode(bank: string, factor: string, amount: string, free: string): string {
  const withoutDv = `${bank}9${factor}${amount}${free}`;
  expect(withoutDv).toHaveLength(43);
  return withoutDv.slice(0, 4) + String(boletoDv(withoutDv)) + withoutDv.slice(4);
}

function boletoLine(barcode: string): string {
  const field = (s: string): string => s + String(mod10(s));
  return (
    field(barcode.slice(0, 4) + barcode.slice(19, 24)) +
    field(barcode.slice(24, 34)) +
    field(barcode.slice(34, 44)) +
    barcode.slice(4, 5) +
    barcode.slice(5, 19)
  );
}

const boletoBarcodeDvOk = (barcode: string): boolean =>
  boletoDv(barcode.slice(0, 4) + barcode.slice(5)) === Number(barcode[4]);
/** DV geral certo e moeda 9 (real). */
const boletoBarcodeIsValid = (barcode: string): boolean => boletoBarcodeDvOk(barcode) && barcode[3] === '9';

function boletoLineIsValid(line: string): boolean {
  const fieldsOk = [
    [0, 9],
    [10, 20],
    [21, 31],
  ].every(([start, end]) => mod10(line.slice(start, end)) === Number(line[end ?? 0]));
  const barcode =
    line.slice(0, 4) + line.slice(32, 33) + line.slice(33) + line.slice(4, 9) + line.slice(10, 20) + line.slice(21, 31);
  return fieldsOk && boletoBarcodeIsValid(barcode);
}

const utilityDigit = (identifier: string | undefined, s: string): number =>
  identifier === '6' || identifier === '7' ? mod10(s) : utilityDv(s);

function utilityBarcode(segment: string, identifier: string, value: string, rest: string): string {
  const withoutDv = `8${segment}${identifier}${value}${rest}`;
  expect(withoutDv).toHaveLength(43);
  return withoutDv.slice(0, 3) + String(utilityDigit(identifier, withoutDv)) + withoutDv.slice(3);
}

function utilityLine(barcode: string): string {
  let line = '';
  for (let i = 0; i < 44; i += 11) {
    const block = barcode.slice(i, i + 11);
    line += block + String(utilityDigit(barcode[2], block));
  }
  return line;
}

function utilityLineIsValid(line: string): boolean {
  const identifier = line[2];
  if (line[0] !== '8' || !'1234579'.includes(line[1] ?? 'x') || !'6789'.includes(identifier ?? 'x')) return false;
  let barcode = '';
  for (let i = 0; i < 48; i += 12) {
    const block = line.slice(i, i + 11);
    if (utilityDigit(identifier, block) !== Number(line[i + 11])) return false;
    barcode += block;
  }
  return utilityDigit(identifier, barcode.slice(0, 3) + barcode.slice(4)) === Number(barcode[3]);
}

function nfeKey(fields: {
  uf: string;
  yymm: string;
  cnpj: string;
  model: string;
  series: string;
  number: string;
  emission: string;
  code: string;
}): string {
  const body = `${fields.uf}${fields.yymm}${fields.cnpj}${fields.model}${fields.series}${fields.number}${fields.emission}${fields.code}`;
  expect(body).toHaveLength(43);
  const rest = rest11(body);
  return body + String(rest < 2 ? 0 : 11 - rest);
}

/** Todas as trocas de um dígito numa posição. */
const variants = (code: string, index: number): string[] =>
  [...'0123456789'].filter((d) => d !== code[index]).map((d) => code.slice(0, index) + d + code.slice(index + 1));

const formatBoletoLine = (l: string): string =>
  `${l.slice(0, 5)}.${l.slice(5, 10)} ${l.slice(10, 15)}.${l.slice(15, 21)} ${l.slice(21, 26)}.${l.slice(26, 32)} ${l.slice(32, 33)} ${l.slice(33)}`;
const formatUtilityLine = (l: string): string =>
  [0, 12, 24, 36].map((i) => `${l.slice(i, i + 11)}-${l.slice(i + 11, i + 12)}`).join(' ');

// ---------------------------------------------------------------- fixtures

const CNPJ = withCnpjDigits('123456780001');
const CNPJ_MASKED = `${CNPJ.slice(0, 2)}.${CNPJ.slice(2, 5)}.${CNPJ.slice(5, 8)}/${CNPJ.slice(8, 12)}-${CNPJ.slice(12)}`;
const BOLETO = boletoBarcode('341', newFactor('2026-12-15'), '0000154390', '1090000012345671234567000');
const BOLETO_LINE = boletoLine(BOLETO);
const NFE_KEY = nfeKey({
  uf: '27',
  yymm: '2611',
  cnpj: CNPJ,
  model: '55',
  series: '001',
  number: '000004321',
  emission: '1',
  code: '12345678',
});
const WATER = utilityBarcode('2', '6', '00000012345', '01232026121512345678901234567');
const ENERGY = utilityBarcode('3', '8', '00000098765', '00451234567890123456789012345');

describe('dígitos verificadores do teste presos aos exemplos da FEBRABAN', () => {
  it('módulo 10 e 11 da sequência 01230067896 (layout de arrecadação, v8)', () => {
    expect(mod10('01230067896')).toBe(3);
    expect(utilityDv('01230067896')).toBe(0);
  });

  it('DV geral dos exemplos do layout (43 posições)', () => {
    const forty = '0000215048200974123220154098290108605940';
    expect(mod10(`822${forty}`)).toBe(1);
    expect(rest11(`822${forty}`)).toBe(1);
    expect(utilityDv(`822${forty}`)).toBe(0);
  });

  it('fator de vencimento e CNPJ de exemplo', () => {
    expect(oldFactor('2000-07-03')).toBe('1000');
    expect(oldFactor('2025-02-21')).toBe('9999');
    expect(newFactor('2025-02-22')).toBe('1000');
    expect(withCnpjDigits('123456780001')).toBe('12345678000195');
    expect(withCnpjDigits('12ABC34501DE')).toBe('12ABC34501DE35');
  });
});

describe('parsePaymentCode: boleto de cobrança', () => {
  it('lê o código de barras e devolve a linha digitável', () => {
    expect(parsePaymentCode(BOLETO, REF)).toEqual({
      ok: true,
      kind: 'boleto',
      barcode: BOLETO,
      digitableLine: BOLETO_LINE,
      bankCode: '341',
      amount: '1543.90',
      dueOn: '2026-12-15',
      segment: null,
    });
  });

  it('lê a linha digitável com máscara, espaços e quebra de linha, e devolve o código de barras', () => {
    const typed = formatBoletoLine(BOLETO_LINE).replace(' ', '\n ');
    const result = parsePaymentCode(typed, REF);
    expect(result).toMatchObject({ ok: true, barcode: BOLETO, digitableLine: BOLETO_LINE, amount: '1543.90' });
    expect(parsePaymentCode(` ${BOLETO.slice(0, 20)}-${BOLETO.slice(20)}\t`, REF)).toMatchObject({
      ok: true,
      digitableLine: BOLETO_LINE,
    });
  });

  it('um dígito errado em cada campo da linha é recusado', () => {
    const fields = { campo1: [0, 9], campo2: [10, 20], campo3: [21, 31], dvGeral: [32, 32], fatorValor: [33, 46] };
    for (const [name, [first, last]] of Object.entries(fields)) {
      let detected = 0;
      for (let i = first ?? 0; i <= (last ?? 0); i += 1) {
        for (const wrong of variants(BOLETO_LINE, i)) {
          if (boletoLineIsValid(wrong)) continue;
          expect(parsePaymentCode(wrong, REF), `${name}, posição ${String(i)}`).toEqual({
            ok: false,
            reason: 'check_digit',
          });
          detected += 1;
        }
      }
      expect(detected, name).toBeGreaterThan(0);
    }
  });

  it('nos campos 1 a 3 (módulo 10) qualquer troca de um dígito é pega', () => {
    for (let i = 0; i < 32; i += 1) {
      for (const wrong of variants(BOLETO_LINE, i)) expect(parsePaymentCode(wrong, REF).ok).toBe(false);
    }
  });

  it('concorda com a conta do teste em toda troca de um dígito (linha e código de barras)', () => {
    for (let i = 0; i < 47; i += 1) {
      for (const changed of variants(BOLETO_LINE, i)) {
        expect(parsePaymentCode(changed, REF).ok, changed).toBe(boletoLineIsValid(changed));
      }
    }
    for (let i = 0; i < 44; i += 1) {
      for (const changed of variants(BOLETO, i)) {
        if (changed.startsWith('8')) continue; // vira arrecadação
        const result = parsePaymentCode(changed, REF);
        expect(result.ok, changed).toBe(boletoBarcodeIsValid(changed));
        if (!result.ok) expect(result.reason).toBe(boletoBarcodeDvOk(changed) ? 'not_a_code' : 'check_digit');
      }
    }
  });

  it('só a moeda 9 (real): a 0 é recusada mesmo com os dígitos certos', () => {
    const withoutDv = `0010${'1'.repeat(4)}${'0'.repeat(9)}1${'4'.repeat(25)}`;
    const foreign = withoutDv.slice(0, 4) + String(boletoDv(withoutDv)) + withoutDv.slice(4);
    expect(boletoBarcodeDvOk(foreign)).toBe(true);
    expect(parsePaymentCode(foreign, REF)).toEqual({ ok: false, reason: 'not_a_code' });
    expect(parsePaymentCode(boletoLine(foreign), REF)).toEqual({ ok: false, reason: 'not_a_code' });
  });

  it('vencimento antes do reinício do fator (2024)', () => {
    const code = boletoBarcode('001', oldFactor('2024-05-10'), '0000010000', '0'.repeat(25));
    expect(parsePaymentCode(code, REF)).toMatchObject({ ok: true, dueOn: '2024-05-10', amount: '100.00' });
  });

  it('vencimento depois do reinício (22/02/2025) e as pontas dos ciclos', () => {
    const code = (factor: string): string => boletoBarcode('237', factor, '0000000999', '1'.repeat(25));
    expect(parsePaymentCode(code(newFactor('2026-12-15')), REF)).toMatchObject({ dueOn: '2026-12-15' });
    expect(parsePaymentCode(code('9999'), REF)).toMatchObject({ dueOn: '2025-02-21' });
    expect(parsePaymentCode(code('1000'), REF)).toMatchObject({ dueOn: '2025-02-22' });
    expect(parsePaymentCode(code('1000'), '2001-01-01')).toMatchObject({ dueOn: '2000-07-03' });
  });

  it('o mesmo fator vale a data do ciclo mais próximo da referência', () => {
    const code = boletoBarcode('104', '1500', '0000005000', '2'.repeat(25));
    expect(parsePaymentCode(code, '2001-06-01')).toMatchObject({ dueOn: addDays('1997-10-07', 1500) });
    expect(parsePaymentCode(code, REF)).toMatchObject({ dueOn: addDays('2025-02-22', 500) });
  });

  it('fator 0000 = sem vencimento; valor zerado = sem valor', () => {
    const code = boletoBarcode('033', '0000', '0000000000', '3'.repeat(25));
    expect(parsePaymentCode(code, REF)).toMatchObject({ ok: true, dueOn: null, amount: null, bankCode: '033' });
  });

  it('data de referência inválida é erro de programação', () => {
    expect(() => parsePaymentCode(BOLETO, '2026-02-30')).toThrow(RangeError);
    expect(() => parsePaymentCode(BOLETO, '03/12/2026')).toThrow(RangeError);
  });
});

describe('parsePaymentCode: arrecadação', () => {
  it('identificador 6 (módulo 10) com valor', () => {
    const line = utilityLine(WATER);
    expect(parsePaymentCode(WATER, REF)).toEqual({
      ok: true,
      kind: 'utility',
      barcode: WATER,
      digitableLine: line,
      bankCode: null,
      amount: '123.45',
      dueOn: null,
      segment: { code: '2', label: 'Saneamento' },
    });
    expect(parsePaymentCode(formatUtilityLine(line), REF)).toMatchObject({ ok: true, barcode: WATER });
  });

  it('identificador 8 (módulo 11) com valor', () => {
    const line = utilityLine(ENERGY);
    expect(parsePaymentCode(line, REF)).toMatchObject({
      ok: true,
      kind: 'utility',
      barcode: ENERGY,
      digitableLine: line,
      amount: '987.65',
      segment: { code: '3', label: 'Energia elétrica e gás' },
    });
    expect(parsePaymentCode(ENERGY, REF)).toMatchObject({ ok: true, digitableLine: line });
  });

  it('identificadores 7 e 9: valor de referência, sem valor', () => {
    const traffic = utilityBarcode('7', '7', '00000012345', '9'.repeat(29));
    expect(parsePaymentCode(traffic, REF)).toMatchObject({
      ok: true,
      amount: null,
      segment: { code: '7', label: 'Multas de trânsito' },
    });
    const city = utilityBarcode('1', '9', '00000012345', '8'.repeat(29));
    expect(parsePaymentCode(utilityLine(city), REF)).toMatchObject({ ok: true, amount: null });
  });

  it('valor zerado com identificador 6 = sem valor', () => {
    const code = utilityBarcode('4', '6', '0'.repeat(11), '5'.repeat(29));
    expect(parsePaymentCode(code, REF)).toMatchObject({ ok: true, amount: null });
  });

  it('linha de 48 com o DV de um bloco errado', () => {
    for (const code of [WATER, ENERGY]) {
      const line = utilityLine(code);
      for (const position of [11, 23, 35, 47]) {
        for (const wrong of variants(line, position)) {
          expect(parsePaymentCode(wrong, REF)).toEqual({ ok: false, reason: 'check_digit' });
        }
      }
    }
  });

  it('concorda com a conta do teste em toda troca de um dígito da linha', () => {
    for (const code of [WATER, ENERGY]) {
      const line = utilityLine(code);
      for (let i = 0; i < 48; i += 1) {
        for (const changed of variants(line, i)) {
          expect(parsePaymentCode(changed, REF).ok, changed).toBe(utilityLineIsValid(changed));
        }
      }
    }
  });

  it('DV geral errado no código de barras', () => {
    for (const wrong of variants(ENERGY, 3)) {
      expect(parsePaymentCode(wrong, REF)).toEqual({ ok: false, reason: 'check_digit' });
    }
  });

  it('segmento 0 ou 8 e identificador fora de 6 a 9 não são códigos', () => {
    expect(parsePaymentCode(utilityBarcode('8', '6', '1'.repeat(11), '1'.repeat(29)), REF)).toMatchObject({
      reason: 'not_a_code',
    });
    expect(parsePaymentCode(utilityBarcode('0', '8', '1'.repeat(11), '1'.repeat(29)), REF)).toMatchObject({
      reason: 'not_a_code',
    });
    expect(parsePaymentCode(utilityBarcode('2', '5', '1'.repeat(11), '1'.repeat(29)), REF)).toMatchObject({
      reason: 'not_a_code',
    });
  });
});

describe('parsePaymentCode: entradas que não são código', () => {
  it('letras, vazio, tamanho e linha de 48 sem o 8', () => {
    expect(parsePaymentCode(`${BOLETO.slice(0, 10)}O${BOLETO.slice(11)}`, REF)).toEqual({
      ok: false,
      reason: 'not_a_code',
    });
    expect(parsePaymentCode('boleto', REF)).toEqual({ ok: false, reason: 'not_a_code' });
    expect(parsePaymentCode('', REF)).toEqual({ ok: false, reason: 'not_a_code' });
    expect(parsePaymentCode(BOLETO.slice(0, 43), REF)).toEqual({ ok: false, reason: 'length' });
    expect(parsePaymentCode(`${BOLETO}1`, REF)).toEqual({ ok: false, reason: 'length' });
    expect(parsePaymentCode(' '.repeat(300) + BOLETO, REF)).toEqual({ ok: false, reason: 'length' });
    expect(parsePaymentCode(`1${utilityLine(WATER).slice(1)}`, REF)).toEqual({ ok: false, reason: 'not_a_code' });
  });

  it('a chave da NF-e colada no lugar do boleto não vira boleto', () => {
    expect(parsePaymentCode(NFE_KEY, REF)).toEqual({ ok: false, reason: 'not_a_code' });
  });
});

describe('formatDigitableLine', () => {
  it('agrupa o boleto como impresso, a partir da linha ou do código de barras', () => {
    const expected = formatBoletoLine(BOLETO_LINE);
    expect(expected).toMatch(/^\d{5}\.\d{5} \d{5}\.\d{6} \d{5}\.\d{6} \d \d{14}$/);
    expect(formatDigitableLine(BOLETO_LINE)).toBe(expected);
    expect(formatDigitableLine(BOLETO)).toBe(expected);
    expect(formatDigitableLine(expected)).toBe(expected);
  });

  it('agrupa a arrecadação em 4 blocos com o DV', () => {
    const expected = formatUtilityLine(utilityLine(ENERGY));
    expect(expected).toMatch(/^(\d{11}-\d ){3}\d{11}-\d$/);
    expect(formatDigitableLine(utilityLine(ENERGY))).toBe(expected);
    expect(formatDigitableLine(ENERGY)).toBe(expected);
  });

  it('o que não reconhece volta como veio', () => {
    expect(formatDigitableLine('12.34')).toBe('1234');
    expect(formatDigitableLine('abc')).toBe('abc');
  });
});

describe('readNfeAccessKey', () => {
  it('lê a chave em grupos de 4 e devolve os campos', () => {
    const grouped = NFE_KEY.replace(/(\d{4})(?=\d)/g, '$1 ');
    expect(readNfeAccessKey(grouped)).toEqual({
      ok: true,
      key: NFE_KEY,
      uf: '27',
      yearMonth: '2026-11',
      issuerCnpj: CNPJ,
      model: '55',
      series: '1',
      number: '4321',
    });
  });

  it('CNPJ alfanumérico do emitente', () => {
    const cnpj = withCnpjDigits('12ABC34501DE');
    const key = nfeKey({
      uf: '35',
      yymm: '2612',
      cnpj,
      model: '55',
      series: '010',
      number: '000000077',
      emission: '1',
      code: '87654321',
    });
    expect(readNfeAccessKey(key.toLowerCase())).toMatchObject({
      ok: true,
      issuerCnpj: cnpj,
      series: '10',
      number: '77',
    });
  });

  it('dígito errado, tamanho, sinais estranhos e campos que não existem', () => {
    for (const wrong of variants(NFE_KEY, 43))
      expect(readNfeAccessKey(wrong)).toEqual({ ok: false, reason: 'check_digit' });
    expect(readNfeAccessKey(NFE_KEY.slice(0, 43))).toEqual({ ok: false, reason: 'length' });
    expect(readNfeAccessKey(`chave: ${NFE_KEY}`)).toEqual({ ok: false, reason: 'not_a_code' });
    expect(readNfeAccessKey(`A${NFE_KEY.slice(1)}`)).toEqual({ ok: false, reason: 'not_a_code' });
    const base = {
      uf: '27',
      yymm: '2611',
      cnpj: CNPJ,
      model: '55',
      series: '001',
      number: '000004321',
      emission: '1',
      code: '12345678',
    };
    expect(readNfeAccessKey(nfeKey({ ...base, uf: '99' }))).toEqual({ ok: false, reason: 'invalid_field' });
    expect(readNfeAccessKey(nfeKey({ ...base, yymm: '2613' }))).toEqual({ ok: false, reason: 'invalid_field' });
    expect(readNfeAccessKey(nfeKey({ ...base, model: '65' }))).toEqual({ ok: false, reason: 'invalid_field' });
    expect(readNfeAccessKey(nfeKey({ ...base, cnpj: '11222333000182' }))).toEqual({
      ok: false,
      reason: 'invalid_field',
    });
  });
});

describe('findDocumentCodes', () => {
  const RANDOM_47 = '9876543210'.repeat(5).slice(0, 47);
  const RANDOM_44 = `2379${'8765432109'.repeat(4)}`; // moeda 9, DV geral errado
  const RANDOM_48 = `8${'1357924680'.repeat(5).slice(0, 47)}`;
  const keyGroups = NFE_KEY.match(/\d{1,4}/g) ?? [];

  it('os números soltos do texto não passam nos dígitos verificadores', () => {
    expect(parsePaymentCode(RANDOM_47, REF).ok).toBe(false);
    expect(parsePaymentCode(RANDOM_44, REF).ok).toBe(false);
    expect(parsePaymentCode(RANDOM_48, REF).ok).toBe(false);
    expect(readNfeAccessKey(RANDOM_44).ok).toBe(false);
  });

  it('acha só os códigos válidos num texto bagunçado de PDF', () => {
    const text = [
      'FORNECEDOR EXEMPLO DE VACINAS LTDA',
      `CNPJ: ${CNPJ_MASKED}.   Inscrição estadual: 123456789`,
      'Cliente: CNPJ 11.222.333/0001-82 (Sacado)',
      `Pedido nº ${RANDOM_47} — Protocolo ${RANDOM_44}`,
      `Controle 12345678901234 Lote ${RANDOM_48}`,
      'Linha digitável:',
      formatBoletoLine(BOLETO_LINE),
      `Código de barras: ${BOLETO}`,
      'Chave de acesso da NF-e:',
      keyGroups.slice(0, 6).join(' '),
      keyGroups.slice(6).join(' '),
      `Conta de energia: ${formatUtilityLine(utilityLine(ENERGY))}`,
      'Página 1 de 1',
    ].join('\n');
    const found = findDocumentCodes(text, REF);
    expect(found.paymentCodes.map((c) => c.barcode)).toEqual([BOLETO, ENERGY]);
    expect(found.paymentCodes[0]).toMatchObject({ kind: 'boleto', amount: '1543.90', dueOn: '2026-12-15' });
    expect(found.paymentCodes[1]).toMatchObject({ kind: 'utility', amount: '987.65' });
    expect(found.nfeKeys).toEqual([expect.objectContaining({ key: NFE_KEY, issuerCnpj: CNPJ, number: '4321' })]);
    expect(found.cnpjs).toEqual([CNPJ]);
  });

  it('uma linha em branco separa os grupos; "\\r\\n" e espaços duplos não', () => {
    const half = keyGroups.slice(0, 5).join(' ');
    const rest = keyGroups.slice(5).join(' ');
    expect(findDocumentCodes(`${half}\n\n${rest}`, REF).nfeKeys).toEqual([]);
    expect(findDocumentCodes(`${half}\r\n${rest}`, REF).nfeKeys).toHaveLength(1);
    expect(findDocumentCodes(`${half}  ${rest}`, REF).nfeKeys).toHaveLength(1);
  });

  it('o CNPJ dentro de um código achado não volta como CNPJ solto', () => {
    const inLine = boletoBarcode('001', '0000', '0000000000', '0'.repeat(25));
    const line = boletoLine(inLine);
    const lastField = line.slice(33);
    const text = `${formatBoletoLine(line)}\nCNPJ ${CNPJ}`;
    const found = findDocumentCodes(text, REF);
    expect(found.paymentCodes).toHaveLength(1);
    expect(found.cnpjs).toEqual([CNPJ]);
    expect(found.cnpjs).not.toContain(lastField);
  });

  it('CNPJ alfanumérico só com a máscara', () => {
    const alnum = withCnpjDigits('12ABC34501DE');
    const masked = `${alnum.slice(0, 2)}.${alnum.slice(2, 5)}.${alnum.slice(5, 8)}/${alnum.slice(8, 12)}-${alnum.slice(12)}`;
    expect(findDocumentCodes(`CNPJ ${masked.toLowerCase()}`, REF).cnpjs).toEqual([alnum]);
    expect(findDocumentCodes(`CNPJ ${alnum}`, REF).cnpjs).toEqual([]);
  });

  it('textos grandes ou maliciosos terminam rápido, e o texto além do limite é ignorado', () => {
    const inputs = [
      '1 '.repeat(1_000_000),
      '8'.repeat(3_000_000),
      `${'-'.repeat(1_999_000)}a`,
      `${'1.'.repeat(999_000)}x`,
      '11.222.333/0001-8'.repeat(100_000),
    ];
    const started = Date.now();
    for (const input of inputs) {
      expect(findDocumentCodes(input, REF)).toEqual({ paymentCodes: [], nfeKeys: [], cnpjs: [] });
    }
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(findDocumentCodes(`${'x'.repeat(DOCUMENT_TEXT_MAX_LENGTH)} ${BOLETO}`, REF).paymentCodes).toEqual([]);
    expect(findDocumentCodes(`${'x'.repeat(1000)} ${BOLETO}`, REF).paymentCodes).toHaveLength(1);
  }, 30_000);
});
