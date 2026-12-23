// Referência: ADR-0064.
//
// O preparo do arquivo no navegador, antes de enviar: a foto é aberta na posição certa (EXIF), reduzida ao tamanho que a
// leitura aceita e, com o reconhecimento de texto ligado no servidor, clareada. O código de barras é procurado aqui, na
// foto e nas páginas escaneadas do PDF. O arquivo original não muda e nada sai da memória da tela.
import * as C from "@sl/contracts";
import { decodePaymentBarcodes, toGray, type GrayImage } from "./barcode";

/** O lado maior da foto enviada e o da busca do código de barras. */
const READING_SIDE = 2400;
const BARCODE_SIDE = 3200;
/** Páginas escaneadas examinadas num PDF: as contas têm poucas, e o celular é lento. */
const MAX_PDF_IMAGES = 6;
/** (ADR-0071) Na conferência dos boletos, um carnê tem uma imagem por página, e a tela mostra o andamento. */
const MAX_BOLETO_IMAGES = 40;

export interface PreparedPhoto {
  readonly canvas: HTMLCanvasElement;
  readonly gray: GrayImage;
}

const nextFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Abre a imagem na posição certa e reduz ao lado pedido; nulo quando o navegador não a abre (arquivo com defeito). */
export async function openPhoto(file: Blob, side: number): Promise<PreparedPhoto | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return null;
  }
  try {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    // PNG transparente: o fundo é papel, não preto.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    return { canvas, gray: toGray(context.getImageData(0, 0, width, height).data, width, height) };
  } finally {
    bitmap.close();
  }
}

/** Divide cada ponto pela luz em volta dele: tira a sombra e o fundo cinza das tabelas, e deixa a letra escura. */
export function evenLight({ data, width, height }: GrayImage): Uint8ClampedArray {
  const radius = Math.max(8, Math.round(Math.max(width, height) / 60));
  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += data[y * width + x]!;
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1]! + row;
    }
  }
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const [top, bottom] = [Math.max(0, y - radius), Math.min(height, y + radius + 1)];
    for (let x = 0; x < width; x++) {
      const [left, right] = [Math.max(0, x - radius), Math.min(width, x + radius + 1)];
      const sum =
        sums[bottom * (width + 1) + right]! -
        sums[top * (width + 1) + right]! -
        sums[bottom * (width + 1) + left]! +
        sums[top * (width + 1) + left]!;
      const mean = sum / ((bottom - top) * (right - left));
      out[y * width + x] = mean < 1 ? 255 : (data[y * width + x]! / mean) * 235;
    }
  }
  return out;
}

const jpegOf = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

/** A foto em JPEG, dentro do limite de envio. */
export async function photoJpeg({ canvas, gray }: PreparedPhoto, even: boolean): Promise<Blob | null> {
  let source = canvas;
  if (even) {
    source = document.createElement("canvas");
    source.width = gray.width;
    source.height = gray.height;
    const context = source.getContext("2d");
    if (!context) return null;
    const image = context.createImageData(gray.width, gray.height);
    const light = evenLight(gray);
    for (let i = 0, p = 0; i < light.length; i++, p += 4) {
      image.data[p] = image.data[p + 1] = image.data[p + 2] = light[i]!;
      image.data[p + 3] = 255;
    }
    context.putImageData(image, 0, 0);
  }
  for (const quality of [0.88, 0.75, 0.6]) {
    const blob = await jpegOf(source, quality);
    if (blob && blob.size <= C.DOCUMENT_READING_MAX_BYTES) return blob;
  }
  return null;
}

export const readingPhoto = (file: Blob) => openPhoto(file, READING_SIDE);

/** Os códigos de barras de pagamento da imagem, conferidos pelos dígitos verificadores. */
export async function photoPaymentCodes(file: Blob, today: string): Promise<C.PaymentCodeOk[]> {
  try {
    const photo = await openPhoto(file, BARCODE_SIDE);
    if (!photo) return [];
    await nextFrame();
    const accept = (code: string) => C.parsePaymentCode(code, today).ok;
    return decodePaymentBarcodes(photo.gray, accept).flatMap((code) => {
      const parsed = C.parsePaymentCode(code, today);
      return parsed.ok ? [parsed] : [];
    });
  } catch {
    return [];
  }
}

/** As imagens JPEG guardadas num PDF: a página escaneada é uma delas. As pequenas são logotipos. */
export function pdfPhotos(bytes: Uint8Array, limit = MAX_PDF_IMAGES): Uint8Array[] {
  const out: Uint8Array[] = [];
  const find = (text: string, from: number) => {
    const first = text.charCodeAt(0);
    for (let i = bytes.indexOf(first, from); i >= 0; i = bytes.indexOf(first, i + 1)) {
      let k = 1;
      while (k < text.length && bytes[i + k] === text.charCodeAt(k)) k++;
      if (k === text.length) return i;
    }
    return -1;
  };
  for (let at = find("stream", 0); at >= 0 && out.length < limit; at = find("stream", at + 6)) {
    let start = at + 6;
    if (bytes[start] === 13) start++;
    if (bytes[start] === 10) start++;
    if (bytes[start] !== 0xff || bytes[start + 1] !== 0xd8 || bytes[start + 2] !== 0xff) continue;
    const end = find("endstream", start);
    if (end < 0) break;
    if (end - start > 20_000) out.push(bytes.subarray(start, end));
    at = end;
  }
  return out;
}

/** As páginas escaneadas de um PDF de boletos, na ordem do arquivo. */
export const pdfPagePhotos = (bytes: Uint8Array) => pdfPhotos(bytes, MAX_BOLETO_IMAGES);

/** Os códigos das páginas escaneadas do PDF, uma vez cada um. */
export async function pdfPaymentCodes(file: Blob, today: string): Promise<C.PaymentCodeOk[]> {
  try {
    const codes = new Map<string, C.PaymentCodeOk>();
    for (const photo of pdfPhotos(new Uint8Array(await file.arrayBuffer())))
      for (const code of await photoPaymentCodes(new Blob([photo as BlobPart], { type: "image/jpeg" }), today))
        codes.set(code.digitableLine, code);
    return [...codes.values()];
  } catch {
    return [];
  }
}

/** O resumo do conteúdo, para reconhecer o arquivo que já está guardado; nulo sem suporte (página sem HTTPS). */
export async function sha256Hex(file: Blob): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}
