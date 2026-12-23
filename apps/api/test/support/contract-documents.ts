import type { DocumentPage } from '../../src/core/documents/document-layout.js';
import { cnpjFrom } from './admin.js';

/**
 * (ADR-0067) Contratos de empresa SINTÉTICOS em PDF, com nomes e CNPJs inventados. O texto corre sozinho pela página, com cabeçalho e
 * numeração como num contrato de verdade, e a tabela de preços passa de uma folha para a outra.
 */

// ---------------------------------------------------------------- o PDF

const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
];
const EXTRA: Record<string, number> = { '–': 0x96, '—': 0x97, '“': 0x93, '”': 0x94, '‘': 0x91, '’': 0x92, '•': 0x95 };
const WIDE: Record<string, number> = {
  '–': 556,
  '—': 1000,
  '“': 333,
  '”': 333,
  '‘': 222,
  '’': 222,
  '•': 350,
  º: 365,
  ª: 370,
  '§': 556,
};
const code = (ch: string): number => EXTRA[ch] ?? ch.charCodeAt(0);
const widthOf = (ch: string): number => WIDE[ch] ?? HELVETICA[ch.normalize('NFD').charCodeAt(0) - 32] ?? 556;
const textWidth = (text: string, size: number): number =>
  ([...text].reduce((sum, ch) => sum + widthOf(ch), 0) / 1000) * size;

const WIDTHS = Array.from({ length: 224 }, (_, i) => {
  const byte = i + 32;
  const extra = Object.entries(EXTRA).find(([, c]) => c === byte)?.[0];
  return widthOf(extra ?? String.fromCharCode(byte));
});

export interface Placed {
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly size?: number;
}
export type PdfPage = readonly Placed[] | { readonly jpeg: Buffer; readonly width: number; readonly height: number };

/** O PDF com cada texto no lugar; uma página pode ser só a imagem (escaneada). */
export function contractPdf(pages: readonly PdfPage[]): Buffer {
  const objects: Buffer[] = [];
  const add = (body: string | Buffer): number =>
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'));
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('');
  add(
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 255 /Widths [${WIDTHS.join(' ')}] >>`,
  );
  const kids = pages.map((page) => {
    const image = 'jpeg' in page ? page : null;
    const picture =
      image &&
      add(
        Buffer.concat([
          Buffer.from(
            `<< /Type /XObject /Subtype /Image /Width ${String(image.width)} /Height ${String(image.height)} /ColorSpace /DeviceRGB ` +
              `/BitsPerComponent 8 /Filter /DCTDecode /Length ${String(image.jpeg.length)} >>\nstream\n`,
            'latin1',
          ),
          image.jpeg,
          Buffer.from('\nendstream', 'latin1'),
        ]),
      );
    const content = image
      ? 'q 595 0 0 842 0 0 cm /Im1 Do Q'
      : (page as readonly Placed[])
          .map(({ x, y, text, size = 10 }) => {
            const bytes = [...text].map((ch) => String.fromCharCode(code(ch))).join('');
            const escaped = bytes.replace(/([\\()])/g, '\\$1');
            return `BT /F1 ${String(size)} Tf 1 0 0 1 ${x.toFixed(2)} ${(842 - y).toFixed(2)} Tm (${escaped}) Tj ET`;
          })
          .join('\n');
    const stream = add(`<< /Length ${String(Buffer.byteLength(content, 'latin1'))} >>\nstream\n${content}\nendstream`);
    const xobject = picture ? ` /XObject << /Im1 ${String(picture)} 0 R >>` : '';
    return add(
      `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >>${xobject} >> /Contents ${String(stream)} 0 R >>`,
    );
  });
  // O tamanho da folha vem da árvore, como em muitos PDFs.
  objects[1] = Buffer.from(
    `<< /Type /Pages /MediaBox [0 0 595 842] /Kids [${kids.map((k) => `${String(k)} 0 R`).join(' ')}] /Count ${String(kids.length)} >>`,
  );
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let size = parts[0]!.length;
  const xref = objects.map((body, i) => {
    const whole = Buffer.concat([Buffer.from(`${String(i + 1)} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    const at = size;
    parts.push(whole);
    size += whole.length;
    return `${String(at).padStart(10, '0')} 00000 n \n`;
  });
  parts.push(
    Buffer.from(
      `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${xref.join('')}` +
        `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(size)}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------- o texto corrido

export type Block =
  | string
  | { readonly title: string }
  | {
      readonly table: {
        readonly columns: readonly number[];
        readonly header: readonly string[];
        readonly rows: readonly (readonly string[])[];
      };
    }
  | { readonly newPage: true };

const LEFT = 60;
const RIGHT = 535;
const TOP = 90;
const BOTTOM = 770;

/** Os parágrafos nas folhas, com cabeçalho e "Página 1 de 3" em todas. */
export function contractPages(blocks: readonly Block[], header = 'Instrumento particular – via digital'): Placed[][] {
  const pages: Placed[][] = [[]];
  let y = TOP;
  const line = (cells: readonly Placed[], height: number): void => {
    if (y + height > BOTTOM) {
      pages.push([]);
      y = TOP;
    }
    for (const c of cells) pages.at(-1)!.push({ ...c, y });
    y += height;
  };
  const wrap = (text: string, width: number, size: number): string[] => {
    const lines: string[] = [];
    for (const word of text.split(' ')) {
      const last = lines.at(-1);
      if (last !== undefined && textWidth(`${last} ${word}`, size) <= width)
        lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    return lines;
  };
  for (const block of blocks) {
    if (typeof block === 'string') {
      for (const text of wrap(block, RIGHT - LEFT, 10)) line([{ x: LEFT, y, text }], 14);
      y += 6;
    } else if ('title' in block) {
      y += 6;
      for (const text of wrap(block.title, RIGHT - LEFT, 11)) line([{ x: LEFT, y, text, size: 11 }], 16);
      y += 4;
    } else if ('newPage' in block) {
      pages.push([]);
      y = TOP;
    } else {
      const { columns, header: head, rows } = block.table;
      for (const row of [head, ...rows]) {
        const cells = row.map((text, i) => wrap(text, (columns[i + 1] ?? RIGHT) - columns[i]! - 12, 9));
        const height = Math.max(...cells.map((c) => c.length));
        if (y + height * 11 + 7 > BOTTOM) {
          pages.push([]);
          y = TOP;
        }
        for (let n = 0; n < height; n++)
          line(
            cells.flatMap((c, i) => (c[n] ? [{ x: columns[i]!, y, text: c[n]!, size: 9 }] : [])),
            11,
          );
        y += 7;
      }
      y += 6;
    }
  }
  return pages.map((page, i) => [
    { x: LEFT, y: 40, text: header, size: 8 },
    ...page,
    { x: 270, y: 815, text: `Página ${String(i + 1)} de ${String(pages.length)}`, size: 8 },
  ]);
}

export const digitalContract = (blocks: readonly Block[]): Buffer => contractPdf(contractPages(blocks));

/** As páginas como o reconhecimento de imagem as devolve: as mesmas palavras, em pixels da imagem. */
export function recognizedPages(blocks: readonly Block[], width = 1240, height = 1754): DocumentPage[] {
  const [sx, sy] = [width / 595, height / 842];
  return contractPages(blocks).map((page) => ({
    words: page.flatMap(({ x, y, text, size = 10 }) => {
      let at = x;
      return text.split(' ').map((word) => {
        const w = textWidth(word, size);
        const box = { x: at * sx, y: (y - size * 0.75) * sy, w: w * sx, h: size * 0.95 * sy };
        at += w + textWidth(' ', size);
        return { text: word, x0: box.x, x1: box.x + box.w, top: box.y, bottom: box.y + box.h, confidence: 91, at: box };
      });
    }),
  }));
}

/** A saída em tabela do Tesseract para as mesmas palavras. */
export const recognizedTsv = (page: DocumentPage): string =>
  [
    'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
    ...page.words.map((w, i) => {
      const line = Math.round(w.top);
      const cell = [w.x0, w.top, w.x1 - w.x0, w.bottom - w.top].map((n) => String(Math.round(n)));
      return ['5', '1', '1', '1', String(line), String(i), ...cell, String(w.confidence), w.text].join('\t');
    }),
  ].join('\n');

// ---------------------------------------------------------------- os contratos

export interface ContractFixture {
  readonly client: { readonly name: string; readonly cnpj: string };
  readonly clinic: { readonly name: string; readonly cnpj: string };
}
export const formatted = (cnpj: string): string => cnpj.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5');

export const SAMPLE_CLIENT = { name: 'Metalúrgica Horizonte Exemplo Ltda.', cnpj: cnpjFrom('771234560001') };
export const SAMPLE_CLINIC = { name: 'Clínica Modelo de Vacinas Ltda.', cnpj: cnpjFrom('661234560001') };

/** Tabela de 40 linhas: não cabe numa folha só. */
export const LONG_TABLE_ROWS: readonly (readonly string[])[] = Array.from({ length: 40 }, (_, i) => [
  `Vacina Exemplo ${String(i + 1).padStart(2, '0')}`,
  `R$ ${String(100 + i)},00`,
  '10%',
  `R$ ${(90 + i * 0.9).toFixed(2).replace('.', ',')}`,
]);

export interface CorporateOptions {
  readonly prices?: Block;
  readonly number?: string;
  readonly starts?: string;
  readonly ends?: string;
  readonly payment?: string;
  readonly annex?: boolean;
  readonly extra?: readonly Block[];
}

/** Convênio faturado à empresa, com a tabela no Anexo I. */
export function corporateContract(f: ContractFixture, options: CorporateOptions = {}): Block[] {
  const { prices, number = '045/2026', starts = '01/01/2027', ends = '31/12/2027', annex = true, extra = [] } = options;
  return [
    { title: `CONTRATO DE CONVÊNIO DE VACINAÇÃO EMPRESARIAL Nº ${number}` },
    `CONTRATANTE: ${f.client.name}, pessoa jurídica de direito privado, inscrita no CNPJ sob o nº ${formatted(f.client.cnpj)}, Inscrição Estadual nº 24.123.456-7, com sede na Avenida das Indústrias, nº 1500, Galpão 3, Bairro Distrito Industrial, Maceió/AL, CEP 57082-000, e-mail contato@horizonte.exemplo, neste ato representada por seu Diretor Financeiro, Sr. Carlos Exemplo da Silva, brasileiro, portador do CPF nº 529.982.247-25 e RG nº 1234567 SSP/AL.`,
    `CONTRATADA: ${f.clinic.name}, pessoa jurídica de direito privado, inscrita no CNPJ sob o nº ${formatted(f.clinic.cnpj)}, com sede na Rua das Flores, nº 10, Bairro Serraria, Maceió/AL, CEP 57046-000, neste ato representada por sua Sócia-Administradora, Sra. Joana Modelo de Souza.`,
    { title: 'CLÁUSULA PRIMEIRA – DO OBJETO' },
    '1.1. O presente contrato tem por objeto a prestação de serviços de vacinação aos colaboradores da CONTRATANTE, com os preços do Anexo I.',
    '1.2. São beneficiários os colaboradores da CONTRATANTE e seus dependentes diretos, mediante apresentação do crachá funcional e de documento com foto.',
    '1.3. Os serviços serão prestados nas unidades da CONTRATADA localizadas na Serraria e na Ponta Verde, em Maceió/AL.',
    { title: 'CLÁUSULA SEGUNDA – DA VIGÊNCIA' },
    `2.1. O presente contrato vigorará de ${starts} a ${ends}.`,
    '2.2. A renovação não é automática e depende de termo aditivo, assinado com antecedência mínima de 30 (trinta) dias corridos do término da vigência, acompanhado de nova tabela de preços.',
    { title: 'CLÁUSULA TERCEIRA – DO PREÇO E DO PAGAMENTO' },
    options.payment ??
      '3.1. Os serviços serão faturados mensalmente contra a CONTRATANTE, com pagamento por boleto bancário no prazo de 28 (vinte e oito) dias contados da emissão da nota fiscal.',
    '3.2. O recebimento de todas as unidades será centralizado na matriz da CONTRATADA.',
    '3.3. O atraso no pagamento sujeita a CONTRATANTE à multa de 2% (dois por cento) e a juros de mora de 1% (um por cento) ao mês.',
    '3.4. Os preços serão reajustados anualmente pela variação do IPCA.',
    { title: 'CLÁUSULA QUARTA – DA RESCISÃO' },
    '4.1. Qualquer das partes poderá rescindir este contrato mediante aviso prévio de 60 (sessenta) dias, por escrito.',
    ...extra,
    'E, por estarem de acordo, as partes assinam o presente instrumento.',
    'Maceió/AL, 10 de dezembro de 2026.',
    ...(annex
      ? ([
          { title: 'ANEXO I – TABELA DE PREÇOS' },
          prices ?? {
            table: {
              columns: [60, 300, 390, 460],
              header: ['Vacina', 'Preço de tabela', 'Desconto', 'Preço do convênio'],
              rows: LONG_TABLE_ROWS,
            },
          },
        ] as Block[])
      : []),
  ];
}
