import { parentPort } from 'node:worker_threads';
import { type DocumentFields, readDocumentFields, readDocumentText } from './document-fields.js';
import type { DocumentPage } from './document-layout.js';
import { pdfLayout } from './pdf-layout.js';
import { parsePdf, pdfTexts } from './pdf-text.js';

/**
 * A thread que abre o documento (ADR-0064). O arquivo costuma vir de fora da rede: um PDF feito para travar o leitor gasta o tempo e a
 * memória daqui, e a API segue atendendo. O texto lido fica nesta thread; para fora vão só os campos. Quem chama é o
 * `DocumentParser`, que impõe os limites.
 */
export interface FieldOptions {
  readonly today: string;
  readonly ownCnpjs: ReadonlySet<string>;
}
export type ParserJob =
  | { readonly kind: 'pdf'; readonly bytes: Uint8Array; readonly images: boolean }
  | { readonly kind: 'fields'; readonly extra: readonly DocumentPage[]; readonly options: FieldOptions };

export interface PdfSummary {
  /** `encrypted`: pede senha. `damaged`: não abre. */
  readonly problem: 'encrypted' | 'damaged' | null;
  /** Há algum texto fora das páginas (o texto corrido do arquivo). */
  readonly loose: boolean;
  readonly pages: readonly {
    readonly text: boolean;
    readonly scanned: boolean;
    readonly images: readonly Uint8Array[];
  }[];
}
export interface FieldsReading {
  readonly fields: DocumentFields;
  /** Achou um código ou uma chave no texto corrido, fora das páginas. */
  readonly found: boolean;
}

let pages: DocumentPage[] = [];
let texts: readonly string[] = [];

function openPdf(bytes: Uint8Array, images: boolean): PdfSummary {
  const parsed = parsePdf(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (!parsed.ok) return { problem: parsed.reason === 'encrypted' ? 'encrypted' : 'damaged', loose: false, pages: [] };
  const extracted = pdfTexts(parsed.pdf);
  if (extracted.ok) texts = extracted.texts;
  const layout = pdfLayout(parsed.pdf, { images });
  pages = layout.filter((p) => p.words.length > 0).map((p) => ({ words: p.words }));
  return {
    problem: null,
    loose: texts.some((t) => t.trim() !== ''),
    pages: layout.map((p) => ({ text: p.words.length > 0, scanned: p.scanned, images: p.images.map((i) => i.data) })),
  };
}

function readFields(extra: readonly DocumentPage[], options: FieldOptions): FieldsReading {
  const all = [...pages, ...extra];
  const fields = readDocumentFields(all, options);
  // O texto corrido acha o código que a posição não achou (um PDF fora do padrão).
  if (fields.parcels.some((p) => p.code) || fields.nfeKey !== null) return { fields, found: true };
  const loose = readDocumentText(texts, options.today);
  return loose ? { fields: readDocumentFields([...all, loose], options), found: true } : { fields, found: false };
}

parentPort?.on('message', (job: ParserJob) => {
  parentPort!.postMessage(job.kind === 'pdf' ? openPdf(job.bytes, job.images) : readFields(job.extra, job.options));
});
