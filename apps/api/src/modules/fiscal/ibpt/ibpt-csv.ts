import type { Uf } from '@sl/contracts';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import { columnKey, CsvError, decodeCsv, parseCsvRecords } from '../../patients/legacy-import/csv.js';
import { type IbptQuote, quoteFromRow } from './ibpt-provider.js';

/**
 * A tabela oficial do IBPT em CSV ("TabelaIBPTax" + estado + versão, separada por ponto e vírgula). As colunas são
 * achadas pelo nome. `tipo` 1 = NBS (0 = NCM, 2 = LC 116); só interessa a linha do NBS do CNPJ. O estado não está no
 * conteúdo, só no nome do arquivo (conferido por quem chama). Nada do arquivo vai para log ou erro.
 */
const COLUMNS = {
  code: 'codigo',
  exception: 'ex',
  type: 'tipo',
  federal: 'nacionalfederal',
  state: 'estadual',
  municipal: 'municipal',
  validFrom: 'vigenciainicio',
  validTo: 'vigenciafim',
  key: 'chave',
  version: 'versao',
} as const;
const TYPE_NBS = '1';

/** "13,45" ou "13.45". Vazio ou texto vira NaN (a linha é recusada, nunca zerada). */
const decimal = (value: string): number =>
  /^\d{1,3}(?:[.,]\d+)?$/.test(value) ? Number(value.replace(',', '.')) : Number.NaN;

export function quoteFromCsv(bytes: Uint8Array, serviceCode: string, uf: Uf): IbptQuote {
  let records: string[][];
  try {
    records = parseCsvRecords(decodeCsv(bytes));
  } catch (error) {
    if (error instanceof CsvError) throw new ProblemException('fiscal.ibpt_file_invalid');
    throw error;
  }
  const header = (records[0] ?? []).map(columnKey);
  const index = Object.fromEntries(
    Object.entries(COLUMNS).map(([name, column]) => [name, header.indexOf(column)]),
  ) as Record<keyof typeof COLUMNS, number>;
  if (Object.values(index).includes(-1)) throw new ProblemException('fiscal.ibpt_file_invalid');

  const cell = (record: string[], name: keyof typeof COLUMNS) => (record[index[name]] ?? '').trim();
  const matches = records
    .slice(1)
    .filter(
      (r) =>
        cell(r, 'type') === TYPE_NBS &&
        cell(r, 'code').replace(/\D/g, '') === serviceCode &&
        /^0*$/.test(cell(r, 'exception')),
    );
  if (matches.length === 0) throw new ProblemException('fiscal.ibpt_code_not_found');
  // Duas linhas para o mesmo serviço não dizem qual vale: não se escolhe por conta própria.
  if (matches.length > 1) throw new ProblemException('fiscal.ibpt_file_invalid');
  const row = matches[0]!;
  const quote = quoteFromRow(serviceCode, uf, {
    federal: decimal(cell(row, 'federal')),
    state: decimal(cell(row, 'state')),
    municipal: decimal(cell(row, 'municipal')),
    validFrom: cell(row, 'validFrom'),
    validTo: cell(row, 'validTo'),
    version: cell(row, 'version'),
    key: cell(row, 'key'),
  });
  if (!quote) throw new ProblemException('fiscal.ibpt_file_invalid');
  return quote;
}
