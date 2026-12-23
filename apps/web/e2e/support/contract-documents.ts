// (ADR-0067) Contratos de empresa SINTÉTICOS em PDF para os E2E, com nomes e CNPJs inventados. O mesmo gerador de
// `apps/api/test/support/contract-documents.ts`: texto corrido com cabeçalho e numeração, e tabela que passa de folha.

// ---------------------------------------------------------------- o PDF

const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
];
const EXTRA: Record<string, number> = { "–": 0x96, "—": 0x97, "“": 0x93, "”": 0x94, "‘": 0x91, "’": 0x92, "•": 0x95 };
const WIDE: Record<string, number> = {
  "–": 556,
  "—": 1000,
  "“": 333,
  "”": 333,
  "‘": 222,
  "’": 222,
  "•": 350,
  º: 365,
  ª: 370,
  "§": 556,
};
const code = (ch: string): number => EXTRA[ch] ?? ch.charCodeAt(0);
const widthOf = (ch: string): number => WIDE[ch] ?? HELVETICA[ch.normalize("NFD").charCodeAt(0) - 32] ?? 556;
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
export function contractPdf(pages: readonly PdfPage[], padding = 0): Buffer {
  const objects: Buffer[] = [];
  const add = (body: string | Buffer): number =>
    objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"));
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("");
  add(
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /FirstChar 32 /LastChar 255 /Widths [${WIDTHS.join(" ")}] >>`,
  );
  const kids = pages.map((page) => {
    const image = "jpeg" in page ? page : null;
    const picture =
      image &&
      add(
        Buffer.concat([
          Buffer.from(
            `<< /Type /XObject /Subtype /Image /Width ${String(image.width)} /Height ${String(image.height)} /ColorSpace /DeviceRGB ` +
              `/BitsPerComponent 8 /Filter /DCTDecode /Length ${String(image.jpeg.length)} >>\nstream\n`,
            "latin1",
          ),
          image.jpeg,
          Buffer.from("\nendstream", "latin1"),
        ]),
      );
    const content = image
      ? "q 595 0 0 842 0 0 cm /Im1 Do Q"
      : (page as readonly Placed[])
          .map(({ x, y, text, size = 10 }) => {
            const bytes = [...text].map((ch) => String.fromCharCode(code(ch))).join("");
            const escaped = bytes.replace(/([\\()])/g, "\\$1");
            return `BT /F1 ${String(size)} Tf 1 0 0 1 ${x.toFixed(2)} ${(842 - y).toFixed(2)} Tm (${escaped}) Tj ET`;
          })
          .join("\n");
    const stream = add(`<< /Length ${String(Buffer.byteLength(content, "latin1"))} >>\nstream\n${content}\nendstream`);
    const xobject = picture ? ` /XObject << /Im1 ${String(picture)} 0 R >>` : "";
    return add(
      `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >>${xobject} >> /Contents ${String(stream)} 0 R >>`,
    );
  });
  // Um objeto que ninguém usa, só para o arquivo ter o tamanho de um contrato escaneado grande.
  if (padding) add(`<< /Length ${String(padding)} >>\nstream\n${"0".repeat(padding)}\nendstream`);
  // O tamanho da folha vem da árvore, como em muitos PDFs.
  objects[1] = Buffer.from(
    `<< /Type /Pages /MediaBox [0 0 595 842] /Kids [${kids.map((k) => `${String(k)} 0 R`).join(" ")}] /Count ${String(kids.length)} >>`,
  );
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let size = parts[0]!.length;
  const xref = objects.map((body, i) => {
    const whole = Buffer.concat([Buffer.from(`${String(i + 1)} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
    const at = size;
    parts.push(whole);
    size += whole.length;
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  parts.push(
    Buffer.from(
      `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n${xref.join("")}` +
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
export function contractPages(blocks: readonly Block[], header = "Instrumento particular – via digital"): Placed[][] {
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
    for (const word of text.split(" ")) {
      const last = lines.at(-1);
      if (last !== undefined && textWidth(`${last} ${word}`, size) <= width)
        lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    return lines;
  };
  for (const block of blocks) {
    if (typeof block === "string") {
      for (const text of wrap(block, RIGHT - LEFT, 10)) line([{ x: LEFT, y, text }], 14);
      y += 6;
    } else if ("title" in block) {
      y += 6;
      for (const text of wrap(block.title, RIGHT - LEFT, 11)) line([{ x: LEFT, y, text, size: 11 }], 16);
      y += 4;
    } else if ("newPage" in block) {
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

export const digitalContract = (blocks: readonly Block[], padding = 0): Buffer =>
  contractPdf(contractPages(blocks), padding);

// ---------------------------------------------------------------- os contratos

export const formatted = (cnpj: string): string => cnpj.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, "$1.$2.$3/$4-$5");

export interface AgreementOptions {
  readonly client: { readonly name: string; readonly cnpj: string };
  readonly clinic: { readonly name: string; readonly cnpj: string };
  readonly number: string;
  /** DD/MM/AAAA. */
  readonly starts: string;
  readonly ends: string;
  readonly signedOn?: string;
  /** Descrição e preço, como na tabela do contrato. */
  readonly prices: readonly (readonly [string, string])[];
  /** Bytes a mais no arquivo, para testar o envio de um PDF grande. */
  readonly padding?: number;
}
/** Convênio pago pela pessoa no caixa, com a tabela de preços no Anexo I. */
export function agreementContract(o: AgreementOptions): Buffer {
  return digitalContract(
    [
      { title: `CONTRATO DE CONVÊNIO DE VACINAÇÃO Nº ${o.number}` },
      `CONTRATADA: ${o.clinic.name}, pessoa jurídica de direito privado, inscrita no CNPJ sob o nº ${formatted(o.clinic.cnpj)}, com sede na Rua das Flores, nº 10, Bairro Serraria, Maceió/AL, neste ato representada por sua Sócia-Administradora, Sra. Joana Modelo de Souza.`,
      `CONTRATANTE: ${o.client.name}, pessoa jurídica de direito privado, inscrita no CNPJ sob o nº ${formatted(o.client.cnpj)}, com sede na Avenida das Indústrias, nº 1500, Bairro Distrito Industrial, Maceió/AL, CEP 57082-000, e-mail contato@convenio.exemplo, neste ato representada por seu Diretor, Sr. Carlos Exemplo da Silva.`,
      { title: "CLÁUSULA PRIMEIRA – DO OBJETO" },
      "1.1. O presente contrato tem por objeto a prestação de serviços de vacinação aos colaboradores da CONTRATANTE, com os preços do Anexo I.",
      "1.2. São beneficiários os colaboradores da CONTRATANTE e seus dependentes diretos, mediante apresentação do crachá funcional e de documento com foto.",
      { title: "CLÁUSULA SEGUNDA – DA VIGÊNCIA" },
      `2.1. O presente contrato vigorará de ${o.starts} a ${o.ends}.`,
      "2.2. A renovação não é automática e depende de termo aditivo, assinado com antecedência mínima de 30 (trinta) dias corridos do término da vigência, acompanhado de nova tabela de preços.",
      { title: "CLÁUSULA TERCEIRA – DO PREÇO E DO PAGAMENTO" },
      "3.1. O pagamento será feito diretamente pelo beneficiário à CONTRATADA, no ato do atendimento, em até 3 (três) parcelas no cartão de crédito.",
      "3.2. O recebimento de todas as unidades será centralizado na matriz da CONTRATADA.",
      { title: "CLÁUSULA QUARTA – DA RESCISÃO" },
      "4.1. Qualquer das partes poderá rescindir este contrato mediante aviso prévio de 60 (sessenta) dias, por escrito.",
      "E, por estarem de acordo, as partes assinam o presente instrumento.",
      ...(o.signedOn ? [`Maceió/AL, ${o.signedOn}.`] : []),
      { title: "ANEXO I – TABELA DE PREÇOS" },
      { table: { columns: [60, 420], header: ["Vacina", "Preço do convênio"], rows: o.prices } },
    ],
    o.padding,
  );
}

export interface AmendmentOptions extends Pick<AgreementOptions, "client" | "clinic" | "number" | "prices"> {
  /** DD/MM/AAAA. */
  readonly effectiveOn: string;
}
/** Aditivo parcial: só os itens da tabela mudam, e o resto do contrato continua. */
export function amendmentContract(o: AmendmentOptions): Buffer {
  return digitalContract([
    { title: `PRIMEIRO TERMO ADITIVO AO CONTRATO DE CONVÊNIO DE VACINAÇÃO Nº ${o.number}` },
    `CONTRATADA: ${o.clinic.name}, inscrita no CNPJ sob o nº ${formatted(o.clinic.cnpj)}.`,
    `CONTRATANTE: ${o.client.name}, inscrita no CNPJ sob o nº ${formatted(o.client.cnpj)}.`,
    { title: "CLÁUSULA PRIMEIRA – DOS PREÇOS" },
    `1.1. A partir de ${o.effectiveOn}, os preços abaixo passam a vigorar com os seguintes valores.`,
    { table: { columns: [60, 420], header: ["Vacina", "Preço do convênio"], rows: o.prices } },
    { title: "CLÁUSULA SEGUNDA – DAS DEMAIS CONDIÇÕES" },
    "2.1. Permanecem inalteradas as demais cláusulas e os preços não citados neste termo.",
  ]);
}
