// (ADR-0037) Documentos SINTÉTICOS para o E2E da leitura de documentos: um PDF de uma página com o texto em
// Helvetica, sem compressão (o leitor de texto grátis da API o lê sem IA), e o código de barras de um boleto
// fictício com os dígitos verificadores certos. Mesmo formato de `apps/api/test/support/documents.ts`.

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

/** Código de barras (44 dígitos) de um boleto fictício do banco 341, no ciclo novo do fator de vencimento. */
export function boletoBarcode(dueOn: string, cents: number): string {
  const days = (Date.parse(`${dueOn}T00:00:00Z`) - Date.parse("2025-02-22T00:00:00Z")) / 86_400_000;
  const body = `3419${String(1000 + days)}${String(cents).padStart(10, "0")}${"1".repeat(25)}`;
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number(body[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  return `${body.slice(0, 4)}${String(dv === 0 || dv >= 10 ? 1 : dv)}${body.slice(4)}`;
}
