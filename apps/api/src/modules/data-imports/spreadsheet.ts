import {
  DATA_IMPORT_CSV_TYPE,
  DATA_IMPORT_FILE_NAME_MAX,
  DATA_IMPORT_MAX_COLUMNS,
  DATA_IMPORT_MAX_ROWS,
  DATA_IMPORT_MAX_UNCOMPRESSED_BYTES,
  DATA_IMPORT_MAX_ZIP_ENTRIES,
  DATA_IMPORT_XLSX_TYPE,
  type DataImportFormat,
  PATIENT_IMPORT_REQUIRED_COLUMNS,
} from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { readXlsx, type SheetRow, XlsxError, type XlsxErrorReason } from '../../core/import/xlsx.js';
import { columnKey, CsvError, decodeCsv, parseCsvRecords } from '../patients/legacy-import/csv.js';

/**
 * A planilha enviada pela tela (ADR-0033), em CSV ou XLSX, como cabeçalho e linhas de texto. Tudo na memória: nada
 * vai para disco, log ou erro. Os problemas dizem só o motivo, a linha ou o limite — nunca um valor do arquivo.
 */

export interface Sheet {
  readonly format: DataImportFormat;
  readonly header: readonly string[];
  /** Linhas de dados, com o número da linha no arquivo (cabeçalho = 1 no CSV; a linha do Excel no XLSX). */
  readonly rows: readonly SheetRow[];
}

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
/** Arquivo composto do Office: o .xls antigo e o .xlsx com senha. */
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const invalid = (detail: string) => new ProblemException('data_import.file_invalid', { detail });

const XLSX_DETAILS: Readonly<Record<Exclude<XlsxErrorReason, 'too_many_rows'>, string>> = {
  corrupt: 'O arquivo .xlsx está corrompido ou incompleto. Abra no Excel e salve de novo.',
  unsafe: 'O arquivo .xlsx tem um conteúdo que o sistema não aceita (DOCTYPE ou entidade externa).',
  unsupported: 'O arquivo .xlsx está cifrado ou num formato de ZIP não aceito. Salve de novo pelo Excel, sem senha.',
  too_large: 'O arquivo .xlsx descompactado passa de 50 MB ou tem partes demais.',
  no_sheet: 'O arquivo .xlsx não tem nenhuma aba com dados.',
  too_many_columns: `A planilha tem mais de ${DATA_IMPORT_MAX_COLUMNS} colunas preenchidas.`,
};

/** O formato pelo `Content-Type` (só os dois aceitos). */
export function formatOf(contentType: string | undefined): DataImportFormat | null {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  if (type === DATA_IMPORT_CSV_TYPE) return 'csv';
  if (type === DATA_IMPORT_XLSX_TYPE) return 'xlsx';
  return null;
}

function csvRows(bytes: Buffer): SheetRow[] {
  let records: string[][];
  try {
    records = parseCsvRecords(decodeCsv(bytes));
  } catch (error) {
    // A mensagem do leitor cita só o número da linha.
    if (error instanceof CsvError) throw invalid(`CSV: ${error.message}.`);
    throw error;
  }
  if (records.length > DATA_IMPORT_MAX_ROWS + 1) throw new ProblemException('data_import.too_many_rows');
  return records.map((cells, i) => {
    if (cells.slice(DATA_IMPORT_MAX_COLUMNS).some((c) => c.trim() !== '')) throw invalid(XLSX_DETAILS.too_many_columns);
    return { line: i + 1, cells: cells.slice(0, DATA_IMPORT_MAX_COLUMNS) };
  });
}

/** Lê o corpo cru da requisição (o `express.raw` só nas rotas de envio). */
export function readSheet(body: unknown, contentType: string | undefined): Sheet {
  const format = formatOf(contentType);
  const bytes = Buffer.isBuffer(body) && body.length > 0 ? body : null;
  if (!format || !bytes) throw invalid('Envie o próprio arquivo, em .xlsx (Excel) ou .csv.');
  const head = bytes.subarray(0, 8);
  if (head.equals(OLE_MAGIC)) {
    throw invalid('Este arquivo é do formato antigo do Excel (.xls) ou tem senha. Salve como .xlsx, sem senha.');
  }
  const zip = head.subarray(0, 4).equals(ZIP_MAGIC);
  let records: SheetRow[];
  if (format === 'xlsx') {
    if (!zip) throw invalid('O arquivo não é um .xlsx do Excel.');
    try {
      records = readXlsx(bytes, {
        maxEntries: DATA_IMPORT_MAX_ZIP_ENTRIES,
        maxTotalBytes: DATA_IMPORT_MAX_UNCOMPRESSED_BYTES,
        maxRecords: DATA_IMPORT_MAX_ROWS + 1,
        maxColumns: DATA_IMPORT_MAX_COLUMNS,
      });
    } catch (error) {
      if (!(error instanceof XlsxError)) throw error;
      if (error.reason === 'too_many_rows') throw new ProblemException('data_import.too_many_rows');
      throw invalid(XLSX_DETAILS[error.reason]);
    }
  } else {
    if (zip) throw invalid('O arquivo é do Excel (.xlsx): envie com a extensão .xlsx.');
    records = csvRows(bytes);
  }
  const trimmed = records.map((r) => ({ line: r.line, cells: r.cells.map((c) => c.trim()) }));
  const [header, ...rows] = trimmed;
  if (!header) throw new ProblemException('data_import.no_rows');
  return { format, header: header.cells, rows };
}

/** O relatório de pacientes do SuaERPWeb: as colunas obrigatórias (ADR-0023), pela chave sem acento. */
export function assertPatientHeader(header: readonly string[]): void {
  const keys = new Set(header.map(columnKey));
  const missing = PATIENT_IMPORT_REQUIRED_COLUMNS.filter((c) => !keys.has(c));
  if (missing.length > 0) {
    throw new ProblemException('data_import.header_invalid', {
      detail:
        `Faltam as colunas ${missing.map((c) => c.toUpperCase()).join(' e ')}. Envie o relatório de pacientes do ` +
        'SuaERPWeb com o cabeçalho na primeira linha.',
    });
  }
}

// eslint-disable-next-line no-control-regex -- intencional: tirar caracteres de controle e invisíveis do nome
const FILE_NAME_FORBIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/** Nome do arquivo do cabeçalho `X-File-Name` (percent-encoding): sem o caminho, sem controle, até 120 caracteres. */
export function sanitizeFileName(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // Sem percent-encoding válido: fica o texto como veio (ainda saneado abaixo).
  }
  const base = decoded.split(/[\\/]/).pop() ?? '';
  const clean = base.normalize('NFC').replace(FILE_NAME_FORBIDDEN, '').trim();
  if (!clean) return null;
  return Array.from(clean).slice(0, DATA_IMPORT_FILE_NAME_MAX).join('');
}
