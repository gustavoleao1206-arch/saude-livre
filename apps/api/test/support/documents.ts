import { SYNTHETIC_DOCUMENT_MARKER } from '../../src/core/documents/document-reader.provider.js';

/**
 * (ADR-0037) Documentos SINTÉTICOS para os testes da leitura: um PDF de uma página com o texto em Helvetica (sem
 * compressão) e uma "foto" PNG que só tem o cabeçalho. `ai` vira o marcador do documento sintético com o JSON que a
 * leitura simulada devolve (num comentário do PDF, que não aparece no texto da página).
 */
export interface SyntheticDocument {
  readonly lines?: readonly string[];
  readonly ai?: Record<string, unknown>;
}

const escapePdf = (text: string) => text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export function syntheticPdf({ lines = [], ai }: SyntheticDocument = {}): Buffer {
  const content = ['BT', '/F1 10 Tf', '14 TL', '40 800 Td', ...lines.map((l) => `(${escapePdf(l)}) Tj T*`), 'ET'].join(
    '\n',
  );
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${String(Buffer.byteLength(content, 'latin1'))} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let pdf = '%PDF-1.4\n';
  if (ai) pdf += `% ${SYNTHETIC_DOCUMENT_MARKER} ${JSON.stringify(ai)}\n`;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${String(i + 1)} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/** "Foto" PNG sintética: o cabeçalho do PNG e o marcador com o JSON da leitura simulada. */
export function syntheticPng(ai?: Record<string, unknown>): Buffer {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const marker = ai ? `\n${SYNTHETIC_DOCUMENT_MARKER} ${JSON.stringify(ai)}\n` : '\nfoto sem marcador\n';
  return Buffer.concat([header, Buffer.from(marker, 'latin1')]);
}

/** Boleto sintético válido (banco 341, ciclo novo do fator): o código de barras de 44 dígitos. */
export function boletoBarcode(dueOn: string, cents: number, free = '1'.repeat(25)): string {
  const days = (Date.parse(`${dueOn}T00:00:00Z`) - Date.parse('2025-02-22T00:00:00Z')) / 86_400_000;
  const body = `3419${String(1000 + days)}${String(cents).padStart(10, '0')}${free}`;
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number(body[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const dv = 11 - (sum % 11);
  return `${body.slice(0, 4)}${String(dv === 0 || dv >= 10 ? 1 : dv)}${body.slice(4)}`;
}
