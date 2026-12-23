// (ADR-0037) Documentos SINTÉTICOS para o E2E da leitura de documentos: um PDF de uma página com o texto em
// Helvetica, sem compressão (o leitor de texto grátis da API o lê sem IA), e o código de barras de um boleto
// fictício com os dígitos verificadores certos. Mesmo formato de `apps/api/test/support/documents.ts`.

import { parsePaymentCode } from "@sl/contracts";

const escapePdf = (text: string) => text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

/** O marcador do documento sintético que a leitura por IA SIMULADA da API lê (`SYNTHETIC_DOCUMENT_MARKER`). */
const SYNTHETIC_DOCUMENT_MARKER = "SL-DOCUMENTO-SINTETICO";

/**
 * PDF de uma página com estas linhas de texto. `ai` é o JSON que a leitura por IA simulada da API devolve (num
 * comentário do PDF, fora do texto da página); sem ele, a simulação não "lê" o arquivo.
 */
export function syntheticPdf(lines: readonly string[], ai?: Record<string, unknown>): Buffer {
  const content = ["BT", "/F1 10 Tf", "14 TL", "40 800 Td", ...lines.map((l) => `(${escapePdf(l)}) Tj T*`), "ET"].join(
    "\n",
  );
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${String(Buffer.byteLength(content, "latin1"))} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  let pdf = "%PDF-1.4\n";
  if (ai) pdf += `% ${SYNTHETIC_DOCUMENT_MARKER} ${JSON.stringify(ai)}\n`;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${String(i + 1)} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

/** Código de barras (44 dígitos) de um boleto fictício do banco 341, no ciclo novo do fator. Cada `free` é outro boleto. */
export function boletoBarcode(dueOn: string, cents: number, free = "1".repeat(25)): string {
  const days = (Date.parse(`${dueOn}T00:00:00Z`) - Date.parse("2025-02-22T00:00:00Z")) / 86_400_000;
  const body = `3419${String(1000 + days)}${String(cents).padStart(10, "0")}${free}`;
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number(body[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  return `${body.slice(0, 4)}${String(dv === 0 || dv >= 10 ? 1 : dv)}${body.slice(4)}`;
}

/** A linha digitável de um boleto fictício; `n` diferente é outro boleto. */
export function boletoLine(dueOn: string, cents: number, n = 1): string {
  const parsed = parsePaymentCode(boletoBarcode(dueOn, cents, String(n).padStart(25, "4")), dueOn);
  if (!parsed.ok) throw new Error("boleto sintético inválido");
  return parsed.digitableLine;
}

const BAR_PATTERNS = ["00110", "10001", "01001", "11000", "00101", "10100", "01100", "00011", "10010", "01010"];

/** O código de barras (Intercalado 2 de 5) desenhado em SVG, com a margem branca que o leitor procura. */
export function barcodeSvg(code: string, module = 3, height = 90): string {
  const widths: number[] = [1, 1, 1, 1];
  for (let i = 0; i < code.length; i += 2)
    for (let k = 0; k < 5; k++)
      for (const digit of [code[i], code[i + 1]]) widths.push(BAR_PATTERNS[Number(digit)]![k] === "1" ? 3 : 1);
  widths.push(3, 1, 1);
  let x = 0;
  const bars = widths.map((w, i) => {
    const rect =
      i % 2 === 0
        ? `<rect x="${String(x * module)}" y="0" width="${String(w * module)}" height="${String(height)}"/>`
        : "";
    x += w;
    return rect;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(x * module)}" height="${String(height)}">${bars.join("")}</svg>`;
}

/** Um PDF em que cada página é só uma foto (JPEG), como o que sai do digitalizador: não tem texto nenhum. */
export function scannedPdf(photos: readonly { jpeg: Buffer; width: number; height: number }[]): Buffer {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets: number[] = [];
  let at = chunks[0]!.length;
  const push = (data: Buffer) => {
    chunks.push(data);
    at += data.length;
  };
  const object = (id: number, ...parts: (string | Buffer)[]) => {
    offsets[id] = at;
    push(Buffer.from(`${String(id)} 0 obj\n`, "latin1"));
    for (const part of parts) push(typeof part === "string" ? Buffer.from(part, "latin1") : part);
    push(Buffer.from("\nendobj\n", "latin1"));
  };
  const pages = photos.map((_, i) => 3 + i * 3);
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(
    2,
    `<< /Type /Pages /Kids [${pages.map((id) => `${String(id)} 0 R`).join(" ")}] /Count ${String(photos.length)} >>`,
  );
  photos.forEach(({ jpeg, width, height }, i) => {
    const id = pages[i]!;
    const draw = "q 595 0 0 842 0 0 cm /Im0 Do Q";
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${String(id + 1)} 0 R >> >> /Contents ${String(id + 2)} 0 R >>`,
    );
    object(
      id + 1,
      `<< /Type /XObject /Subtype /Image /Width ${String(width)} /Height ${String(height)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${String(jpeg.length)} >>\nstream\n`,
      jpeg,
      "\nendstream",
    );
    object(id + 2, `<< /Length ${String(draw.length)} >>\nstream\n${draw}\nendstream`);
  });
  const xref = at;
  const size = 3 + photos.length * 3;
  let tail = `xref\n0 ${String(size)}\n0000000000 65535 f \n`;
  for (let id = 1; id < size; id++) tail += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  tail += `trailer\n<< /Size ${String(size)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  push(Buffer.from(tail, "latin1"));
  return Buffer.concat(chunks);
}
