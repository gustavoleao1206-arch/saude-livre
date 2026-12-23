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

/** Um texto na posição da página A4 (72 pontos por polegada, `y` de cima para baixo). */
export type PlacedText = readonly [x: number, y: number, text: string];

/**
 * (ADR-0064) PDF sintético de uma ou mais páginas com cada texto na sua posição, como sai de um banco ou de um sistema: o
 * rótulo em cima ou ao lado do valor. Uma página sem texto simula a escaneada (`image`: o JPEG dela).
 */
export function placedPdf(pages: readonly (readonly PlacedText[] | { readonly image: Buffer })[]): Buffer {
  const objects: Buffer[] = [];
  const add = (body: string | Buffer): number =>
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'));
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const page of pages) {
    const image = 'image' in page ? page.image : null;
    const content = image
      ? 'q 595 0 0 842 0 0 cm /Im1 Do Q'
      : (page as readonly PlacedText[])
          .map(([x, y, text]) => `BT /F1 9 Tf 1 0 0 1 ${String(x)} ${String(842 - y)} Tm (${escapePdf(text)}) Tj ET`)
          .join('\n');
    const picture = image
      ? add(
          Buffer.concat([
            Buffer.from(
              '<< /Type /XObject /Subtype /Image /Width 1240 /Height 1754 /ColorSpace /DeviceGray /BitsPerComponent 8 ' +
                `/Filter /DCTDecode /Length ${String(image.length)} >>\nstream\n`,
              'latin1',
            ),
            image,
            Buffer.from('\nendstream', 'latin1'),
          ]),
        )
      : null;
    const stream = add(`<< /Length ${String(Buffer.byteLength(content, 'latin1'))} >>\nstream\n${content}\nendstream`);
    const xobject = picture ? ` /XObject << /Im1 ${String(picture)} 0 R >>` : '';
    kids.push(
      add(
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ' +
          `/Resources << /Font << /F1 3 0 R >>${xobject} >> /Contents ${String(stream)} 0 R >>`,
      ),
    );
  }
  objects[1] = Buffer.from(
    `<< /Type /Pages /Kids [${kids.map((k) => `${String(k)} 0 R`).join(' ')}] /Count ${String(kids.length)} >>`,
    'latin1',
  );
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let size = parts[0]!.length;
  const offsets = objects.map((body, i) => {
    const at = size;
    const whole = Buffer.concat([Buffer.from(`${String(i + 1)} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    parts.push(whole);
    size += whole.length;
    return at;
  });
  const xref = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(
    Buffer.from(
      `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${xref}` +
        `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(size)}\n%%EOF\n`,
      'latin1',
    ),
  );
  return Buffer.concat(parts);
}

export interface SyntheticBoleto {
  readonly line: string;
  readonly beneficiary: string;
  readonly cnpj: string;
  readonly payer: string;
  readonly payerCnpj: string;
  readonly number: string;
  /** dd/mm/aaaa */
  readonly dueOn: string;
  readonly issuedOn: string;
  /** Como impresso: 1.200,00 */
  readonly amount: string;
}

/** A ficha de compensação, com os campos nos lugares de sempre: o rótulo em cima do valor. */
export const boletoPage = (b: SyntheticBoleto): PlacedText[] => [
  [40, 60, 'BANCO DE TESTE S.A.'],
  [230, 60, b.line],
  [40, 90, 'Local de pagamento'],
  [450, 90, 'Vencimento'],
  [40, 102, 'Pagável em qualquer banco até o vencimento'],
  [450, 102, b.dueOn],
  [40, 120, 'Beneficiário'],
  [450, 120, 'Agência/Código do beneficiário'],
  [40, 132, `${b.beneficiary} - CNPJ ${b.cnpj}`],
  [450, 132, '1234/56789-0'],
  [40, 150, 'Data do documento'],
  [150, 150, 'Nº do documento'],
  [270, 150, 'Espécie doc.'],
  [340, 150, 'Data do processamento'],
  [450, 150, 'Nosso número'],
  [40, 162, b.issuedOn],
  [150, 162, b.number],
  [270, 162, 'DM'],
  [340, 162, b.issuedOn],
  [450, 162, '109/01234567-8'],
  [450, 180, '(=) Valor do documento'],
  [450, 192, b.amount],
  [40, 260, 'Pagador'],
  [40, 272, `${b.payer} - CNPJ ${b.payerCnpj}`],
];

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
