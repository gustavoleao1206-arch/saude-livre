import { centsToMoney, IsoDateSchema, moneyToCents } from '@sl/contracts';

/*
 * (ADR-0037 e ADR-0064) A limpeza de cada valor lido de um documento, pelo texto, pelo OCR ou pela IA. Só funções puras: rodam também
 * na thread separada que abre o arquivo (`document-parser.worker.ts`).
 */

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
