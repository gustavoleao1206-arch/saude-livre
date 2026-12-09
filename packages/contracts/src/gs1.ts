import { isValidGtin } from './catalog.js';

/**
 * (0.51.0, ADR-0045 etapa 2) Leitura do código do frasco ou da caixa: GS1 DataMatrix, GS1-128, QR com o GS1 Digital
 * Link, ou o código de barras simples (EAN-13, GTIN-14). Função pura, a mesma na tela e na API: o leitor USB ou
 * Bluetooth "digita" o código num campo, e a câmera entrega o mesmo texto.
 *
 * O que sai do código é uma **sugestão**: a tela confere com o cadastro (o GTIN da apresentação) e com os lotes da
 * unidade; nada é recebido, aplicado ou contado só pela leitura.
 */
export interface Gs1Reading {
  /** GTIN com 14 dígitos (o EAN-13 ganha um zero à esquerda), conferido pelo dígito verificador. */
  gtin: string | null;
  /** Lote (AI 10), como está no código. */
  lot: string | null;
  /** Validade (AI 17) em AAAA-MM-DD; o dia "00" vira o último dia do mês, como manda a GS1. */
  expiresOn: string | null;
  /** Fabricação (AI 11) em AAAA-MM-DD. */
  producedOn: string | null;
  /** Número de série (AI 21). */
  serial: string | null;
  /** Registro na ANVISA (AI 713, "NHRN Brasil"), quando o fabricante o põe no código. */
  anvisaCode: string | null;
  /** O formato reconhecido. */
  format: 'gs1' | 'digital_link' | 'gtin' | 'unknown';
  /** Problemas de leitura (dígito do GTIN errado, data impossível, separador ausente); vazio quando a leitura é limpa. */
  problems: string[];
}

/** O caractere separador GS (FNC1) que o leitor envia entre os campos de tamanho variável. */
const GS = String.fromCharCode(29);

/**
 * Leitores configurados como teclado às vezes não enviam o caractere 29 e trocam o separador por um texto. Estes são os
 * mais comuns; viram o GS antes da leitura.
 */
const GS_STAND_INS = [/<GS>/gi, /\{GS\}/gi, /\[GS\]/gi, /\\u001d/gi, /\\x1d/gi, /\^\]/g];

/** Tamanho do dado dos AIs de tamanho fixo (tabela de tamanhos predefinidos da GS1), pelo prefixo de 2 dígitos. */
const FIXED_DATA: Record<string, number> = {
  '00': 18,
  '01': 14,
  '02': 14,
  '03': 14,
  '04': 16,
  '11': 6,
  '12': 6,
  '13': 6,
  '14': 6,
  '15': 6,
  '16': 6,
  '17': 6,
  '18': 6,
  '19': 6,
  '20': 2,
  '31': 6,
  '32': 6,
  '33': 6,
  '34': 6,
  '35': 6,
  '36': 6,
  '41': 13,
};

/** Quantos dígitos tem o AI que começa o texto (2, 3 ou 4), pela tabela da GS1. */
function aiLength(s: string): number {
  const two = Number(s.slice(0, 2));
  if (two <= 22 || two === 30 || two === 37 || two >= 90) return 2;
  if ([23, 24, 25, 40, 41, 42, 71].includes(two)) return 3;
  return 4;
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** AAMMDD da GS1 → AAAA-MM-DD. O século segue a regra da GS1 (janela de 49 anos para trás e 50 para a frente). */
export function gs1Date(value: string, today = new Date()): string | null {
  if (!/^\d{6}$/.test(value)) return null;
  const yy = Number(value.slice(0, 2));
  const mm = Number(value.slice(2, 4));
  let dd = Number(value.slice(4, 6));
  if (mm < 1 || mm > 12) return null;
  const current = today.getUTCFullYear();
  let year = Math.floor(current / 100) * 100 + yy;
  if (year - current >= 51) year -= 100;
  else if (current - year >= 50) year += 100;
  const last = lastDayOfMonth(year, mm);
  if (dd === 0) dd = last;
  if (dd > last) return null;
  return `${String(year)}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

/** GTIN-8, 12, 13 ou 14 → GTIN-14 (zeros à esquerda); null se não for um GTIN com o dígito verificador certo. */
export function gtin14(value: string | null | undefined): string | null {
  const digits = (value ?? '').replace(/\D/g, '');
  if (!isValidGtin(digits)) return null;
  return digits.padStart(14, '0');
}

function empty(format: Gs1Reading['format']): Gs1Reading {
  return {
    gtin: null,
    lot: null,
    expiresOn: null,
    producedOn: null,
    serial: null,
    anvisaCode: null,
    format,
    problems: [],
  };
}

function apply(out: Gs1Reading, ai: string, raw: string, today: Date) {
  const data = raw.trim();
  switch (ai) {
    case '01':
    case '02': {
      const g = gtin14(data);
      if (g) out.gtin = g;
      else out.problems.push('O GTIN do código não confere (dígito verificador).');
      break;
    }
    case '10':
      out.lot = data || null;
      break;
    case '17': {
      const d = gs1Date(data, today);
      if (d) out.expiresOn = d;
      else out.problems.push('A validade do código não é uma data válida.');
      break;
    }
    case '11': {
      const d = gs1Date(data, today);
      if (d) out.producedOn = d;
      else out.problems.push('A data de fabricação do código não é uma data válida.');
      break;
    }
    case '21':
      out.serial = data || null;
      break;
    case '713':
      out.anvisaCode = data.replace(/\D/g, '') || null;
      break;
    default:
      break;
  }
}

/** Forma legível, com os AIs entre parênteses: "(01)07891234567895(17)271231(10)ABC123". */
function parseBracketed(text: string, today: Date): Gs1Reading {
  const out = empty('gs1');
  const re = /\((\d{2,4})\)([^(]*)/g;
  let m: RegExpExecArray | null;
  let found = false;
  while ((m = re.exec(text))) {
    found = true;
    apply(out, m[1]!, m[2]!.split(GS).join(''), today);
  }
  return found ? out : empty('unknown');
}

/**
 * Sem o separador, o campo variável engole o que vem depois. Quando o lote (ou a série) termina com uma validade
 * (17AAMMDD) que faz sentido e a validade ainda não foi lida, separa as duas e avisa para conferir.
 */
function splitTrailingExpiry(data: string, out: Gs1Reading, today: Date): string {
  if (out.expiresOn) return data;
  const m = /^(.+?)17(\d{6})$/.exec(data);
  if (!m || !gs1Date(m[2]!, today)) return data;
  out.expiresOn = gs1Date(m[2]!, today);
  out.problems.push('O leitor não enviou o separador entre os campos; confira o lote e a validade.');
  return m[1]!;
}

/** Forma do leitor: os AIs seguidos, com o GS depois de cada campo variável que não é o último. */
function parseRaw(text: string, today: Date): Gs1Reading {
  const out = empty('gs1');
  const hasSeparator = text.includes(GS);
  let rest = text;
  let guard = 0;
  while (rest.length > 0 && guard++ < 40) {
    if (rest.startsWith(GS)) {
      rest = rest.slice(1);
      continue;
    }
    if (!/^\d{2}/.test(rest)) {
      out.problems.push('Parte do código não segue o padrão GS1.');
      break;
    }
    const ai = rest.slice(0, aiLength(rest));
    rest = rest.slice(ai.length);
    const fixed = FIXED_DATA[ai.slice(0, 2)];
    let data: string;
    if (fixed !== undefined) {
      data = rest.slice(0, fixed);
      if (data.length < fixed) out.problems.push(`O campo (${ai}) do código está incompleto.`);
      rest = rest.slice(fixed);
    } else {
      const end = rest.indexOf(GS);
      data = end === -1 ? rest : rest.slice(0, end);
      rest = end === -1 ? '' : rest.slice(end + 1);
      if (!hasSeparator && end === -1 && (ai === '10' || ai === '21')) data = splitTrailingExpiry(data, out, today);
    }
    apply(out, ai, data, today);
  }
  return out;
}

/** GS1 Digital Link (QR): https://id.gs1.org/01/07891234567895/10/ABC123?17=271231 */
function parseDigitalLink(text: string, today: Date): Gs1Reading | null {
  // Sem `URL` (os contratos não dependem do ambiente): caminho e consulta pela forma do endereço.
  const m = /^https?:\/\/[^/?#]+(\/[^?#]*)?(?:\?([^#]*))?/i.exec(text);
  if (!m) return null;
  let parts: string[];
  let query: [string, string][];
  try {
    parts = (m[1] ?? '')
      .split('/')
      .filter(Boolean)
      .map((p) => decodeURIComponent(p));
    query = (m[2] ?? '')
      .split('&')
      .filter(Boolean)
      .map((pair): [string, string] => {
        const [k = '', v = ''] = pair.split('=');
        return [decodeURIComponent(k), decodeURIComponent(v.replace(/\+/g, ' '))];
      });
  } catch {
    return null;
  }
  const start = parts.findIndex((p, i) => (p === '01' || p === '02') && /^\d{8,14}$/.test(parts[i + 1] ?? ''));
  if (start === -1) return null;
  const out = empty('digital_link');
  for (let i = start; i + 1 < parts.length; i += 2)
    if (/^\d{2,4}$/.test(parts[i]!)) apply(out, parts[i]!, parts[i + 1]!, today);
  for (const [k, v] of query) if (/^\d{2,4}$/.test(k)) apply(out, k, v, today);
  return out;
}

/**
 * Lê o texto que o leitor ou a câmera entregaram. Aceita o prefixo de simbologia (`]d2`, `]C1`, `]Q3`, `]e0`) e o GS
 * como o caractere 29 ou um dos textos que os leitores usam no lugar dele. Um texto que não é GS1 nem um GTIN volta com
 * `format: 'unknown'` (pode ser a etiqueta interna ou o lote digitado à mão).
 */
export function parseGs1(input: string, today = new Date()): Gs1Reading {
  let text = input.trim();
  for (const re of GS_STAND_INS) text = text.replace(re, GS);
  if (!text) return empty('unknown');
  if (/^https?:\/\//i.test(text)) return parseDigitalLink(text, today) ?? empty('unknown');
  const body = text.replace(/^\][A-Za-z]\d/, '').replace(new RegExp(`^${GS}+`), '');
  if (/^(\d{8}|\d{12,14})$/.test(body)) {
    const g = gtin14(body);
    if (g) return { ...empty('gtin'), gtin: g };
  }
  if (body.startsWith('(')) return parseBracketed(body, today);
  const symbology = text !== body;
  if (/^\d{4}/.test(body) && (body.startsWith('01') || body.startsWith('02') || body.includes(GS) || symbology))
    return parseRaw(body, today);
  return empty('unknown');
}
