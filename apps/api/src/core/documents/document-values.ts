import { centsToMoney, DOCUMENT_READING_MAX_BYTES, IsoDateSchema, moneyToCents } from '@sl/contracts';
import { ProblemException } from '../errors/problem.exception.js';
import { AI_DOCUMENT_MEDIA_TYPES, type AiDocumentMediaType } from './document-reader.provider.js';

/*
 * (ADR-0037) Regras locais da leitura de documentos, comuns às telas (conta a pagar e recebimento de estoque): o
 * arquivo aceito e a limpeza de cada valor que a IA devolve. Tudo o que a IA traz passa por aqui antes de virar
 * rascunho; o que não confere volta nulo.
 */

/** Os primeiros bytes de cada tipo: o `Content-Type` sozinho não basta. */
export function magicMatches(type: AiDocumentMediaType, bytes: Buffer): boolean {
  switch (type) {
    case 'application/pdf':
      return bytes.subarray(0, 1024).includes('%PDF-');
    case 'image/jpeg':
      return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/webp':
      return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
  }
}

/**
 * O arquivo enviado (o corpo cru): o tipo do `Content-Type`, aceito e conferido pelos primeiros bytes, até 5 MB.
 * Senão, `document.file_invalid`.
 */
export function acceptedDocument(contentType: string | undefined, body: unknown): AiDocumentMediaType {
  const mediaType = (contentType ?? '').split(';', 1)[0]!.trim().toLowerCase() as AiDocumentMediaType;
  if (
    !AI_DOCUMENT_MEDIA_TYPES.includes(mediaType) ||
    !Buffer.isBuffer(body) ||
    body.length === 0 ||
    body.length > DOCUMENT_READING_MAX_BYTES ||
    !magicMatches(mediaType, body)
  ) {
    throw new ProblemException('document.file_invalid');
  }
  return mediaType;
}

/** Texto curto de uma linha, sem controles; nulo se ficar curto demais. */
export function cleanLine(value: string | null | undefined, min: number, max: number): string | null {
  if (!value) return null;
  const text = value
    // eslint-disable-next-line no-control-regex -- tira os caracteres de controle do texto lido
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
  return text.length >= min ? text : null;
}

/**
 * Número decimal com ponto, como o pedido à IA ("1234.5678", "10"), ou escrito à brasileira, com vírgula ("1.234,5678",
 * "10,0000") → "1234.5678", com até `maxDecimals` casas e até 12 dígitos inteiros; nulo se não for um número assim.
 * Sem vírgula, um ponto só é a casa decimal ("1.000" = 1). Zero passa (quem chama decide).
 */
export function normalizeDecimal(value: string | number | null | undefined, maxDecimals: number): string | null {
  if (value === null || value === undefined) return null;
  let text = String(value)
    .replace(/^R\$\s*/i, '')
    .replace(/\s+/g, '')
    .trim();
  if (text.includes(',')) {
    if (/^\d{1,3}(\.\d{3})*,\d+$/.test(text) || /^\d+,\d+$/.test(text))
      text = text.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) text = text.replace(/,/g, '');
    else return null;
  } else if (/^\d{1,3}(\.\d{3}){2,}$/.test(text)) {
    text = text.replace(/\./g, '');
  }
  const match = /^(\d{1,12})(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const integer = match[1]!.replace(/^0+(?=\d)/, '');
  const decimals = (match[2] ?? '').replace(/0+$/, '');
  if (decimals.length > maxDecimals) return null;
  return decimals ? `${integer}.${decimals}` : integer;
}

/** "1234.56", "1.234,56" ou "1234,56" → "1234.56"; nulo se não for um valor positivo de até 12 dígitos. */
export function normalizeAmount(value: string | null | undefined): string | null {
  if (!value) return null;
  let text = value.replace(/^R\$\s*/i, '').trim();
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(text)) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,12},\d{1,2}$/.test(text)) text = text.replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+\.\d{1,2}$/.test(text)) text = text.replace(/,/g, '');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) return null;
  const cents = moneyToCents(text);
  return cents > 0n ? centsToMoney(cents) : null;
}

/** Valor em reais que pode ser zero (desconto, IPI): "0.00" quando não veio; nulo quando veio e não é valor. */
export function normalizeMoneyOrZero(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value.trim() === '') return '0.00';
  const decimal = normalizeDecimal(value, 2);
  return decimal === null ? null : centsToMoney(moneyToCents(decimal));
}

/** Data real entre 2000 e 2100, `AAAA-MM-DD`. */
export function normalizeDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = IsoDateSchema.safeParse(value.trim());
  if (!parsed.success) return null;
  const year = Number(parsed.data.slice(0, 4));
  return year >= 2000 && year <= 2100 ? parsed.data : null;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * Data como costuma vir impressa: "AAAA-MM-DD", "DD/MM/AAAA", "DD/MM/AA" ou só o mês ("MM/AAAA", "MM/AA",
 * "AAAA-MM"). O mês sozinho vira o ÚLTIMO dia (`monthOnly: 'last'`, a validade, como no M04 2.4.5) ou o PRIMEIRO
 * (`'first'`, a fabricação). Nulo se não for uma data real entre 2000 e 2100.
 */
export function normalizeLooseDate(
  value: string | null | undefined,
  monthOnly: 'first' | 'last' = 'last',
): string | null {
  if (!value) return null;
  const text = value.trim();
  const iso = normalizeDate(text);
  if (iso) return iso;
  const year4 = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text);
  if (dmy) return normalizeDate(`${String(year4(dmy[3]!))}-${pad2(Number(dmy[2]))}-${pad2(Number(dmy[1]))}`);
  const my = /^(\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text) ?? null;
  const ym = /^(\d{4})-(\d{1,2})$/.exec(text) ?? null;
  const year = my ? year4(my[2]!) : ym ? Number(ym[1]) : NaN;
  const month = my ? Number(my[1]) : ym ? Number(ym[2]) : NaN;
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return null;
  const day = monthOnly === 'first' ? 1 : new Date(Date.UTC(year, month, 0)).getUTCDate();
  return normalizeDate(`${String(year)}-${pad2(month)}-${pad2(day)}`);
}
