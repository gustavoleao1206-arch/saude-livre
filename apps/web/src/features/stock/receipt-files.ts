// (ADR-0037, etapa 2) Os arquivos que o recebimento aceita: o XML da NF-e (lido no navegador), o PDF e a foto da
// DANFE (lidos pela API). Sem dependências além dos contratos: a fachada (`data.ts`) os reexporta e a API fictícia
// (`@/mocks/supplies/stock`) os importa daqui, sem passar pela fachada que os testes trocam pela própria API fictícia.
import * as C from "@sl/contracts";

/** O PDF e as fotos da DANFE (a leitura pela API), para o `accept` de um `<input type="file">` só deles. */
export const RECEIPT_DOCUMENT_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp";

/** O que o botão "Enviar a nota" aceita: o XML da NF-e (lido no navegador), o PDF ou a foto da DANFE (pela API). */
export const RECEIPT_NOTE_ACCEPT = `.xml,text/xml,application/xml,${RECEIPT_DOCUMENT_ACCEPT}`;

const XML_TYPES: readonly string[] = ["text/xml", "application/xml"];

/**
 * Como ler o arquivo do botão "Enviar a nota": `xml` vai para `readNfeFile` (no navegador, sem rede) e `document`
 * para `stock.readReceiptDocument` (a API); nulo = o arquivo não é aceito.
 */
export function receiptNoteFileKind(file: Pick<File, "name" | "type">): "xml" | "document" | null {
  if (receiptDocumentFileType(file)) return "document";
  const extension = file.name.trim().toLowerCase().split(".").pop() ?? "";
  return extension === "xml" || XML_TYPES.includes(file.type) ? "xml" : null;
}

/** O problema do arquivo do botão "Enviar a nota" antes de ler; nulo = pode ler (o XML tem as conferências dele). */
export function receiptNoteFileProblem(file: File): string | null {
  const kind = receiptNoteFileKind(file);
  if (!kind) return "Envie o XML, o PDF ou a foto (JPG, PNG ou WebP) da nota.";
  if (file.size === 0) return "O arquivo está vazio.";
  return kind === "document" ? receiptDocumentFileProblem(file) : null;
}

const RECEIPT_DOCUMENT_EXTENSIONS: Readonly<Record<string, C.DocumentReadingFileType>> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** O tipo do arquivo para a leitura (pelo tipo do navegador ou pela extensão); nulo = não aceito (o XML inclusive). */
export function receiptDocumentFileType(file: Pick<File, "name" | "type">): C.DocumentReadingFileType | null {
  if ((C.DOCUMENT_READING_FILE_TYPES as readonly string[]).includes(file.type))
    return file.type as C.DocumentReadingFileType;
  return RECEIPT_DOCUMENT_EXTENSIONS[file.name.trim().toLowerCase().split(".").pop() ?? ""] ?? null;
}

/** O problema do arquivo antes de enviar (a tela avisa sem esperar a rede); nulo = pode ler. */
export function receiptDocumentFileProblem(file: File): string | null {
  if (!receiptDocumentFileType(file)) return "Use o PDF ou a foto (JPG, PNG ou WebP) da nota. O XML tem o botão dele.";
  if (file.size === 0) return "O arquivo está vazio.";
  if (file.size > C.DOCUMENT_READING_MAX_BYTES)
    return "O arquivo pode ter até 5 MB. Tire a foto de novo ou envie o PDF.";
  return null;
}
