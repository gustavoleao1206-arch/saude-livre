import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractPdfText, PDF_TEXT_LIMITS, type PdfTextLimits } from './pdf-text.js';

/** Objeto do PDF sintético: dicionário/valor, stream (dicionário sem `/Length` + bytes) ou número livre. */
type PdfObject = string | { readonly dict: string; readonly data: Buffer } | null;

/** PDF sintético: objetos numerados a partir de 1, tabela xref e trailer. */
function buildPdf(objects: readonly PdfObject[], trailer = '/Root 1 0 R'): Buffer {
  const chunks: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let size = chunks[0]!.length;
  const xref: string[] = ['0000000000 65535 f \n'];
  objects.forEach((obj, k) => {
    if (obj === null) {
      xref.push('0000000000 65535 f \n');
      return;
    }
    xref.push(`${String(size).padStart(10, '0')} 00000 n \n`);
    const head = `${k + 1} 0 obj\n`;
    const chunk =
      typeof obj === 'string'
        ? Buffer.from(`${head}${obj}\nendobj\n`, 'latin1')
        : Buffer.concat([
            Buffer.from(
              `${head}<< ${obj.dict}${obj.dict.includes('/Length') ? '' : ` /Length ${obj.data.length}`} >>\nstream\n`,
              'latin1',
            ),
            obj.data,
            Buffer.from('\nendstream\nendobj\n', 'latin1'),
          ]);
    chunks.push(chunk);
    size += chunk.length;
  });
  chunks.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n${xref.join('')}trailer\n<< /Size ${objects.length + 1} ${trailer} >>\n` +
        `startxref\n${size}\n%%EOF\n`,
      'latin1',
    ),
  );
  return Buffer.concat(chunks);
}

const flate = (text: string, dict = '') => ({
  dict: `/Filter /FlateDecode ${dict}`.trim(),
  data: deflateSync(Buffer.from(text, 'latin1')),
});

/** Object stream com os objetos dados (número, texto). */
function objectStream(entries: readonly [number, string][]) {
  const header: string[] = [];
  let offset = 0;
  for (const [num, text] of entries) {
    header.push(`${num} ${offset}`);
    offset += text.length + 1;
  }
  const head = `${header.join(' ')}\n`;
  return {
    dict: `/Type /ObjStm /N ${entries.length} /First ${head.length} /Filter /FlateDecode`,
    data: deflateSync(Buffer.from(head + entries.map(([, text]) => text).join('\n'), 'latin1')),
  };
}

const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
const page = (contents: string, fonts = '/F1 4 0 R') =>
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << ${fonts} >> >> /Contents ${contents} >>`;
const HELVETICA = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

/** Uma página em Helvetica: o conteúdo é o objeto 5; os extras começam no 6. */
const simplePdf = (content: PdfObject, extra: readonly PdfObject[] = [], trailer?: string) =>
  buildPdf([CATALOG, PAGES, page('5 0 R'), HELVETICA, content, ...extra], trailer);

/** Linha digitável sintética (os dígitos verificadores não importam aqui). */
const LINHA = '23790.12345 60000.000000 00000.000000 1 12340000012345';

function textsOf(pdf: Uint8Array, limits?: Partial<PdfTextLimits>): string[] {
  const result = extractPdfText(pdf, limits);
  if (!result.ok) throw new Error(`esperava texto, veio ${result.reason}`);
  return result.texts;
}

/** Gerador pseudoaleatório determinístico (LCG). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state;
  };
}

// Fonte Type0/Identity-H fictícia: os ids de glifo de 2 bytes e o ToUnicode que os leva aos caracteres.
const GLYPHS = new Map<string, number>([
  [' ', 0x03],
  ['-', 0x10],
  ['.', 0x11],
  ['/', 0x12],
  ...[...'0123456789'].map((d, k): [string, number] => [d, 0x13 + k]),
  ['C', 0x26],
  ['N', 0x27],
  ['P', 0x28],
  ['J', 0x29],
]);
const glyphHex = (text: string) =>
  `<${[...text].map((ch) => GLYPHS.get(ch)!.toString(16).padStart(4, '0')).join(' ')}>`;
const TO_UNICODE = [
  '/CIDInit /ProcSet findresource begin',
  '12 dict begin',
  'begincmap',
  '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
  '/CMapName /Adobe-Identity-UCS def',
  '/CMapType 2 def',
  '1 begincodespacerange',
  '<0000> <FFFF>',
  'endcodespacerange',
  '4 beginbfchar',
  '<0003> <0020>',
  '<0010> <002D>',
  '<0011> <002E>',
  '<0012> <002F>',
  'endbfchar',
  '2 beginbfrange',
  '<0013> <001C> <0030>',
  '<0026> <0029> [<0043> <004E> <0050> <004A>]',
  'endbfrange',
  'endcmap',
  'CMapName currentdict /CMap defineresource pop',
  'end',
  'end',
].join('\n');

let bomb: Buffer | undefined;
/** 60 MB de zeros comprimidos (~60 KB). */
const BOMB = () => (bomb ??= deflateSync(Buffer.alloc(60 * 1024 * 1024)));

describe('leitor de texto de PDF (ADR-0037)', () => {
  it('Helvetica em stream FlateDecode: a linha digitável sai inteira e as páginas são contadas', () => {
    const pdf = simplePdf(flate(`BT /F1 12 Tf 72 720 Td (Linha digit\\341vel: ${LINHA}) Tj ET`));
    expect(extractPdfText(pdf)).toEqual({ ok: true, texts: [`Linha digitável: ${LINHA}`], pages: 1 });
    // Qualquer Uint8Array serve, não só Buffer.
    expect(textsOf(new Uint8Array(pdf))).toEqual([`Linha digitável: ${LINHA}`]);
  });

  it('/Length indireto, [/FlateDecode], CRLF e sem xref: o stream é achado pelo endstream', () => {
    const data = deflateSync(Buffer.from(`BT /F1 12 Tf (${LINHA}) Tj ET`, 'latin1'));
    const pdf = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 2 0 R /Filter [/FlateDecode] >>\r\nstream\r\n', 'latin1'),
      data,
      Buffer.from('\r\nendstream\nendobj\n2 0 obj\n123\nendobj\n', 'latin1'),
    ]);
    expect(extractPdfText(pdf)).toEqual({ ok: true, texts: [LINHA], pages: null });
  });

  it('Type0/Identity-H com ToUnicode (bfchar e bfrange nas duas formas) e fontes num object stream', () => {
    const type0 =
      '<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+Ficticia /Encoding /Identity-H ' +
      '/DescendantFonts [7 0 R] /ToUnicode 8 0 R >>';
    const cidFont =
      '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+Ficticia ' +
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /W [] >>';
    const content = `BT /F1 9 Tf 40 800 Td (Total a pagar) Tj /C2_0 9 Tf 0 -14 Td ${glyphHex('CNPJ 11.222.333/0001-81')} Tj ET`;
    const pdf = buildPdf([
      CATALOG,
      PAGES,
      page('5 0 R', '/F1 4 0 R /C2_0 6 0 R'),
      HELVETICA,
      flate(content),
      null, // 6 e 7 vivem no object stream 9
      null,
      flate(TO_UNICODE),
      objectStream([
        [6, type0],
        [7, cidFont],
      ]),
    ]);
    const texts = textsOf(pdf);
    // Primeiro, cada string pela sua fonte; depois tudo como WinAnsi (sem o CNPJ); depois tudo pelo CMap.
    expect(texts[0]).toBe('Total a pagar\nCNPJ 11.222.333/0001-81');
    expect(texts[1]).toMatch(/^Total a pagar\n/);
    expect(texts[1]).not.toContain('CNPJ');
    expect(texts).toContain('CNPJ 11.222.333/0001-81');
  });

  it('como o Chrome: o "11" partido em dois Tj por um Td horizontal, ActualText e ligadura em NFKC', () => {
    const cmap = TO_UNICODE.replace('4 beginbfchar', '5 beginbfchar\n<00C0> <FB01>');
    const content = [
      'BT /C2_0 16 Tf 1 0 0 -1 8 114 Tm',
      `${glyphHex('CNPJ 1')} Tj 48.765625 0 Td ${glyphHex('1.222.333/0001-81')} Tj`,
      '/Span<</ActualText (fi) >> BDC <00C0> Tj EMC ET',
    ].join('\n');
    const type0 = '<< /Type /Font /Subtype /Type0 /BaseFont /CCCCCC+Ficticia /Encoding /Identity-H /ToUnicode 6 0 R >>';
    const pdf = buildPdf([CATALOG, PAGES, page('5 0 R', '/C2_0 4 0 R'), type0, flate(content), flate(cmap)]);
    expect(textsOf(pdf).slice(0, 2)).toEqual(['CNPJ 1 1.222.333/0001-81 fi', 'CNPJ 11.222.333/0001-81fi']);
  });

  it('CMap de 1 byte sem codespacerange (fonte simples em subconjunto)', () => {
    const cmap =
      'begincmap\n2 beginbfchar\n<01> <0031>\n<02> <0032>\nendbfchar\n1 beginbfrange\n<03> <05> <0041>\nendbfrange\nendcmap';
    const font =
      '<< /Type /Font /Subtype /TrueType /BaseFont /BBBBBB+Ficticia /FirstChar 1 /LastChar 5 /ToUnicode 6 0 R >>';
    const pdf = buildPdf([
      CATALOG,
      PAGES,
      page('5 0 R'),
      font,
      flate('BT /F1 10 Tf (\\001\\002\\003\\004\\005) Tj ET'),
      flate(cmap),
    ]);
    expect(textsOf(pdf)[0]).toBe('12ABC');
  });

  it('TJ com recuos: abaixo de -200 vira espaço, recuo pequeno não', () => {
    const pdf = simplePdf(
      flate(
        'BT /F1 10 Tf 72 700 Td [(2379) 15 (0.12345) -320 (60000.000000) -280 (000) -40 (00.000000) -250 (1) -300 ' +
          '(12340000012345)] TJ ET',
      ),
    );
    expect(textsOf(pdf)).toEqual([LINHA]);
  });

  it('string literal: parênteses escapados e aninhados, octal, barra invertida, \\n, continuação e WinAnsi', () => {
    const literal =
      String.raw`(Pag\341vel \(at\351 o vencimento\) \\ barra \060\061\062 (aninhado) \0612 \200 linha\nnova` +
      '\\\njunto)';
    const pdf = simplePdf(flate(`BT /F1 10 Tf ${literal} Tj ET`));
    expect(textsOf(pdf)).toEqual(['Pagável (até o vencimento) \\ barra 012 (aninhado) 12 € linha\nnovajunto']);
  });

  it('linhas: Td com ty, T*, aspas e Tm em outra altura; Tj seguidos com e sem espaço; imagem embutida pulada', () => {
    const content = [
      "BT /F1 10 Tf 10 700 Td (linha um) Tj 0 -12 Td (linha dois) Tj T* (tres) Tj (quatro) ' ET",
      'BT 1 0 0 1 10 600 Tm (2) Tj 1 0 0 1 16 600 Tm (3) Tj 1 0 0 1 10 580 Tm (abaixo) Tj (junto) Tj ET',
      'q BI /W 2 /H 1 /BPC 8 /CS /G ID \x00(\xff) EI Q',
      'BT /F1 10 Tf 10 500 Td (fim) Tj ET',
    ].join('\n');
    expect(textsOf(simplePdf(flate(content)))).toEqual([
      'linha um\nlinha dois\ntres\nquatro\n2 3\nabaixo junto\nfim',
      'linha um\nlinha dois\ntres\nquatro\n23\nabaixojunto\nfim',
    ]);
  });

  it('conteúdo sem filtro e strings de dicionário (campo de formulário, título em UTF-16) como candidato', () => {
    const widget = `<< /Type /Annot /Subtype /Widget /FT /Tx /T (linha) /V (${LINHA}) /Rect [0 0 10 10] >>`;
    const info = '<< /Title <FEFF0042006F006C00650074006F00200046006900630074> >>';
    const content = { dict: '', data: Buffer.from('BT /F1 10 Tf (Boleto) Tj ET', 'latin1') };
    const texts = textsOf(simplePdf(content, [widget, info], '/Root 1 0 R /Info 7 0 R'));
    expect(texts[0]).toBe('Boleto');
    expect(texts[1]).toContain(LINHA);
    expect(texts[1]).toContain('Boleto Fict');
  });

  it('não é PDF: outro formato, vazio, ou o %PDF- depois dos primeiros 1.024 bytes', () => {
    const pdf = simplePdf(flate(`BT /F1 10 Tf (${LINHA}) Tj ET`));
    expect(extractPdfText(Buffer.from('PK\x03\x04 planilha', 'latin1'))).toEqual({ ok: false, reason: 'not_pdf' });
    expect(extractPdfText(Buffer.alloc(0))).toEqual({ ok: false, reason: 'not_pdf' });
    expect(extractPdfText(Buffer.concat([Buffer.alloc(1100, 0x20), pdf]))).toEqual({ ok: false, reason: 'not_pdf' });
    // Lixo antes do cabeçalho, dentro dos 1.024 bytes, ainda vale.
    expect(textsOf(Buffer.concat([Buffer.alloc(500, 0x20), pdf]))).toEqual([LINHA]);
    // Cabeçalho sem nenhum objeto: malformed.
    expect(extractPdfText(Buffer.from(`%PDF-1.7\n${'lixo sem objetos '.repeat(10)}`))).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  it('/Encrypt no trailer ou no dicionário do stream de xref: encrypted', () => {
    const content = flate('BT /F1 10 Tf (x) Tj ET');
    expect(extractPdfText(simplePdf(content, [], '/Root 1 0 R /Encrypt 9 0 R /ID [<00ff> <00ff>]'))).toEqual({
      ok: false,
      reason: 'encrypted',
    });
    const xrefStream = { dict: '/Type /XRef /Size 7 /W [1 2 1] /Root 1 0 R /Encrypt 9 0 R', data: Buffer.alloc(28) };
    expect(extractPdfText(simplePdf(content, [xrefStream]))).toEqual({ ok: false, reason: 'encrypted' });
  });

  it('bomba de deflate (60 MB de zeros): o stream é pulado, o resto é lido, sem demora', () => {
    const pdf = buildPdf([
      CATALOG,
      PAGES,
      page('[5 0 R 6 0 R]'),
      HELVETICA,
      { dict: '/Filter /FlateDecode', data: BOMB() },
      flate(`BT /F1 10 Tf (${LINHA}) Tj ET`),
    ]);
    const started = performance.now();
    const result = extractPdfText(pdf);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(result).toEqual({ ok: true, texts: [LINHA], pages: 1 });
  });

  it('várias bombas: o teto da soma para a descompressão, até do stream bom que vem depois', () => {
    const objects: PdfObject[] = [CATALOG, PAGES, page('5 0 R'), HELVETICA, flate('BT /F1 10 Tf (antes) Tj ET')];
    for (let k = 0; k < 20; k++) objects.push({ dict: '/Filter /FlateDecode', data: BOMB() });
    objects.push(flate('BT /F1 10 Tf (depois) Tj ET'));
    const pdf = buildPdf(objects);
    let started = performance.now();
    expect(textsOf(pdf, { maxStreamOutput: 1024 * 1024, maxTotalOutput: 3 * 1024 * 1024 })).toEqual(['antes']);
    expect(performance.now() - started).toBeLessThan(2_000);
    // Com os tetos padrão (20 MB por stream, 50 MB no total) também para.
    started = performance.now();
    expect(textsOf(pdf)).toEqual(['antes']);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it('o total de caracteres devolvidos respeita maxTextChars', () => {
    const pdf = simplePdf(flate(`BT /F1 10 Tf ${'(0123456789) Tj '.repeat(1000)} ET`), [
      `<< /V (${'9'.repeat(500)}) >>`,
    ]);
    const texts = textsOf(pdf, { maxTextChars: 300 });
    expect(texts.join('').length).toBeLessThanOrEqual(300);
    expect(texts[0]).toMatch(/^0123456789 0123456789 /);
  });

  it('stream de lixo, PDF cortado em qualquer ponto e bytes trocados: nunca lança', () => {
    const next = random(42);
    const garbage = Buffer.from([0x78, 0x9c, ...Array.from({ length: 500 }, () => next() & 0xff)]);
    const pdf = buildPdf([
      CATALOG,
      PAGES,
      page('[5 0 R 6 0 R]'),
      HELVETICA,
      { dict: '/Filter /FlateDecode', data: garbage },
      flate(`BT /F1 10 Tf (${LINHA}) Tj ET`),
    ]);
    expect(textsOf(pdf)).toEqual([LINHA]);
    for (let cut = 0; cut < pdf.length; cut += 3) {
      const result = extractPdfText(pdf.subarray(0, cut));
      expect(result.ok || result.reason === 'not_pdf' || result.reason === 'malformed').toBe(true);
    }
    for (let k = 0; k < 500; k++) {
      const copy = Buffer.from(pdf);
      for (let f = 0; f < 4; f++) copy[next() % copy.length] = next() & 0xff;
      expect(() => extractPdfText(copy)).not.toThrow();
    }
  });

  it('milhões de algarismos seguidos num stream não travam a leitura', () => {
    const pdf = buildPdf([
      CATALOG,
      PAGES,
      page('[5 0 R]'),
      HELVETICA,
      flate(`BT /F1 10 Tf (${LINHA}) Tj ET`),
      { dict: '', data: Buffer.alloc(3_000_000, '0') },
    ]);
    const start = performance.now();
    expect(textsOf(pdf)).toEqual([LINHA]);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('acima do teto de tamanho: too_large (o padrão é 5 MB)', () => {
    const pdf = simplePdf(flate(`BT /F1 10 Tf (${LINHA}) Tj ET`));
    expect(extractPdfText(pdf, { maxInputBytes: 100 })).toEqual({ ok: false, reason: 'too_large' });
    const big = Buffer.alloc(PDF_TEXT_LIMITS.maxInputBytes + 1, 0x20);
    big.write('%PDF-1.7\n', 0, 'latin1');
    expect(extractPdfText(big)).toEqual({ ok: false, reason: 'too_large' });
  });
});
