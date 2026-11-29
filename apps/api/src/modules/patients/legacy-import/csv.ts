/**
 * Leitor de CSV próprio para a importação (MIG-01, ADR-0023), sem dependência nova: RFC 4180 (aspas, aspas dobradas e
 * quebra de linha dentro de aspas), separador `;`, `,` ou tabulação (o do cabeçalho), UTF-8 com ou sem BOM ou
 * Windows-1252 (a planilha salva como "CSV" no Excel em português). Nada do conteúdo vai para log ou erro: os erros
 * citam só o número da linha.
 */

export class CsvError extends Error {
  override readonly name = 'CsvError';
}

/** Texto do arquivo: UTF-8 quando válido (sem o BOM), senão Windows-1252. */
export function decodeCsv(bytes: Uint8Array): string {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.startsWith('﻿') ? text.slice(1) : text;
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** O separador do cabeçalho: o mais frequente fora de aspas entre `;`, `,` e tabulação. */
function separatorOf(text: string): string {
  const end = text.search(/\r?\n/);
  const header = end === -1 ? text : text.slice(0, end);
  const outside = header.replace(/"[^"]*"/g, '');
  const counts = [';', ',', '\t'].map((s) => [s, outside.split(s).length - 1] as const);
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  if (!best || best[1] === 0) throw new CsvError('O cabeçalho não tem separador (; , ou tabulação)');
  return best[0];
}

/** Linhas como listas de campos (as linhas vazias saem). */
export function parseCsvRecords(text: string): string[][] {
  const sep = separatorOf(text);
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  let line = 1;
  let quoteLine = 1;
  const push = () => {
    record.push(field);
    field = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === '\n') line++;
        field += c;
      }
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
      quoteLine = line;
    } else if (c === sep) push();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      push();
      if (record.some((f) => f.trim() !== '')) records.push(record);
      record = [];
      line++;
    } else field += c;
  }
  if (quoted) throw new CsvError(`Aspas sem fechamento a partir da linha ${String(quoteLine)}`);
  push();
  if (record.some((f) => f.trim() !== '')) records.push(record);
  return records;
}

/** Chave de coluna: sem acento, minúscula, espaços simples (o cabeçalho do Excel varia em detalhes). */
export const columnKey = (name: string): string =>
  name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** As linhas de dados como objetos pela chave da coluna, com o número da linha no arquivo (cabeçalho = 1). */
export function readCsvRows(bytes: Uint8Array): {
  columns: string[];
  rows: { line: number; values: Map<string, string> }[];
} {
  const [header, ...data] = parseCsvRecords(decodeCsv(bytes));
  if (!header) throw new CsvError('Arquivo vazio');
  const columns = header.map(columnKey);
  return {
    columns,
    rows: data.map((record, i) => ({
      line: i + 2,
      values: new Map(columns.map((c, j) => [c, (record[j] ?? '').trim()])),
    })),
  };
}
