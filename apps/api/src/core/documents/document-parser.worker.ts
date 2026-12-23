import { parentPort } from 'node:worker_threads';
import { type BoletoSlip, looseSlips, type NumberedPage, readBoletoSlips } from './boleto-fields.js';
import { type DocumentFields, readDocumentFields, readDocumentText } from './document-fields.js';
import type { DocumentPage } from './document-layout.js';
import { type ContractReading, readContract } from './contract-reading.js';
import type { ContractPage } from './contract-text.js';
import { type PageFrame, pdfLayout, pdfPageImages, type PlacedImage, wordBox } from './pdf-layout.js';
import { type ParsedPdf, parsePdf, pdfTexts } from './pdf-text.js';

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
  | { readonly kind: 'fields'; readonly extra: readonly DocumentPage[]; readonly options: FieldOptions }
  // (ADR-0071) Os boletos do arquivo aberto, um por código, com a página de cada um.
  | { readonly kind: 'boletos'; readonly extra: readonly NumberedPage[]; readonly options: FieldOptions }
  // (ADR-0067) O contrato de empresa: mais páginas, uma imagem por vez e a origem de cada campo.
  | { readonly kind: 'contract'; readonly bytes: Uint8Array; readonly maxPages: number }
  | { readonly kind: 'contract-image'; readonly page: number; readonly maxPages: number }
  | { readonly kind: 'contract-fields'; readonly extra: readonly ContractPage[] };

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

export interface ContractSummary {
  readonly problem: 'encrypted' | 'damaged' | null;
  /** `text`: tem texto que serve. `image`: escaneada. `empty`: em branco. `unread`: tem algo que não deu para ler. */
  readonly pages: readonly ('text' | 'image' | 'empty' | 'unread')[];
  /** O arquivo tem mais páginas que o limite. */
  readonly more: boolean;
}

let pages: NumberedPage[] = [];
let texts: readonly string[] = [];

function openPdf(bytes: Uint8Array, images: boolean): PdfSummary {
  const parsed = parsePdf(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (!parsed.ok) return { problem: parsed.reason === 'encrypted' ? 'encrypted' : 'damaged', loose: false, pages: [] };
  const extracted = pdfTexts(parsed.pdf);
  if (extracted.ok) texts = extracted.texts;
  const layout = pdfLayout(parsed.pdf, { images });
  pages = layout.flatMap((p, i) => (p.words.length > 0 ? [{ words: p.words, number: i + 1, source: 'text' }] : []));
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

function readBoletos(extra: readonly NumberedPage[], options: FieldOptions): BoletoSlip[] {
  // A página escaneada com algum texto entra pelo que foi reconhecido na imagem dela.
  const scanned = new Set(extra.map((p) => p.number));
  const all = [...pages.filter((p) => !scanned.has(p.number)), ...extra].sort((a, b) => a.number - b.number);
  const slips = readBoletoSlips(all, options);
  return [...slips, ...looseSlips(texts, slips, options.today)];
}

let contract: ParsedPdf | null = null;
let contractPages: ContractPage[] = [];

/** Um contrato escaneado é maior que uma nota: os tetos acompanham. */
const CONTRACT_LIMITS = {
  maxInputBytes: 16 * 1024 * 1024,
  maxStreamOutput: 40 * 1024 * 1024,
  maxTotalOutput: 96 * 1024 * 1024,
};

/** O texto é de gente: quase só letras, números e pontuação. A fonte sem tabela de letras vira símbolos soltos. */
function readable(page: DocumentPage): boolean {
  const text = page.words.map((w) => w.text).join('');
  const good = text.match(/[\p{Script=Latin}\d.,;:/()%$ºª°§"'“”‘’–—!?@&+*_=|•-]/gu)?.length ?? 0;
  const letters = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  return good >= text.length * 0.8 && letters >= text.length * 0.3;
}

function openContract(bytes: Uint8Array, maxPages: number): ContractSummary {
  const parsed = parsePdf(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), CONTRACT_LIMITS);
  if (!parsed.ok) return { problem: parsed.reason === 'encrypted' ? 'encrypted' : 'damaged', pages: [], more: false };
  contract = parsed.pdf;
  const layout = pdfLayout(parsed.pdf, { images: false, frames: true, maxPages: maxPages + 1 });
  if (layout.length === 0) return { problem: 'damaged', pages: [], more: false };
  const states = layout.slice(0, maxPages).map((page, i) => {
    if (page.words.length === 0) return page.scanned ? 'image' : 'empty';
    if (page.scanned) return 'image';
    if (!readable(page)) return 'unread';
    const frame = page.frame as PageFrame;
    contractPages.push({ number: i + 1, words: page.words.map((w) => ({ ...w, box: wordBox(w, frame) })) });
    return 'text';
  });
  return { problem: null, pages: states, more: layout.length > maxPages };
}

const contractImages = (page: number, maxPages: number): PlacedImage[] =>
  contract ? pdfPageImages(contract, page, maxPages) : [];

const contractFields = (extra: readonly ContractPage[]): ContractReading =>
  readContract([...contractPages, ...extra].sort((a, b) => a.number - b.number));

function answer(job: ParserJob): unknown {
  switch (job.kind) {
    case 'pdf':
      return openPdf(job.bytes, job.images);
    case 'fields':
      return readFields(job.extra, job.options);
    case 'boletos':
      return readBoletos(job.extra, job.options);
    case 'contract':
      contractPages = [];
      return openContract(job.bytes, job.maxPages);
    case 'contract-image':
      return contractImages(job.page, job.maxPages);
    case 'contract-fields':
      return contractFields(job.extra);
  }
}

parentPort?.on('message', (job: ParserJob) => {
  parentPort!.postMessage(answer(job));
});
