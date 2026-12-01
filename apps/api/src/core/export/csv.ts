import { reportCsvText } from '@sl/contracts';

/**
 * CSV para importação (ADR-0027 §4): BOM UTF-8, `;`, CRLF e uma só linha de cabeçalho. O texto livre passa pela
 * mesma proteção contra fórmula e pelas mesmas aspas do M12 (`reportCsvText`); dinheiro, datas e números vêm do
 * banco num formato fechado e vão como estão.
 */

export type CsvKind = 'text' | 'money' | 'date' | 'number';

export interface CsvColumn<R> {
  readonly label: string;
  readonly kind: CsvKind;
  readonly value: (row: R) => string | number | null;
}

const MONEY = /^-?\d+(\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `150.00` → `150,00`; `-3.5` → `-3,5`. Recusa o que não é número (nunca vira texto sem proteção). */
export const csvMoney = (value: string): string => {
  if (!MONEY.test(value)) throw new Error(`Valor inválido no CSV: ${value}`);
  return value.replace('.', ',');
};

/** O oposto de um valor em texto (`150.00` → `-150.00`; zero fica zero). */
export const negateMoney = (value: string): string => {
  if (value.startsWith('-')) return value.slice(1);
  return /^0+(\.0+)?$/.test(value) ? value : `-${value}`;
};

const cell = (kind: CsvKind, value: string | number | null): string => {
  if (value === null || value === '') return '';
  switch (kind) {
    case 'money':
      return csvMoney(String(value));
    case 'date': {
      const text = String(value);
      if (!DATE.test(text)) throw new Error(`Data inválida no CSV: ${text}`);
      return text;
    }
    case 'number':
      if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error(`Número inválido no CSV: ${value}`);
      return String(value);
    default:
      return reportCsvText(String(value));
  }
};

export function csvTable<R>(columns: readonly CsvColumn<R>[], rows: readonly R[]): string {
  const lines = [columns.map((column) => reportCsvText(column.label)).join(';')];
  for (const row of rows) lines.push(columns.map((column) => cell(column.kind, column.value(row))).join(';'));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
