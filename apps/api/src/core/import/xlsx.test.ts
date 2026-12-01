import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildXlsx } from '../../../test/support/xlsx.js';
import { ZipWriter } from '../export/zip-writer.js';
import { plainNumber, readXlsx, type XlsxErrorReason, type XlsxLimits } from './xlsx.js';
import { decodeEntities, xmlTokens } from './xml.js';
import { ZipReader } from './zip-reader.js';

const LIMITS: XlsxLimits = {
  maxEntries: 200,
  maxTotalBytes: 50 * 1024 * 1024,
  maxRecords: 10_001,
  maxColumns: 100,
};

const reasonOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as { reason?: XlsxErrorReason }).reason ?? (error as Error).name;
  }
  return 'sem erro';
};

/** Troca 4 bytes (UInt32LE) no diretório central da primeira parte com o nome indicado. */
function patchCentral(zip: Buffer, name: string, offset: number, value: number): Buffer {
  const out = Buffer.from(zip);
  for (let p = 0; p < out.length - 46; p++) {
    if (out.readUInt32LE(p) !== 0x02014b50) continue;
    const nameLength = out.readUInt16LE(p + 28);
    if (out.toString('utf8', p + 46, p + 46 + nameLength) !== name) continue;
    if (offset === 8) out.writeUInt16LE(value, p + offset);
    else out.writeUInt32LE(value, p + offset);
    return out;
  }
  throw new Error(`parte ${name} não encontrada`);
}

describe('leitor de XLSX (ADR-0033)', () => {
  it('a primeira aba: strings compartilhadas, texto rico, texto embutido, números e células vazias puladas', () => {
    const xlsx = buildXlsx([
      ['Nome', 'telefone', 'E-mail', 'Nome', 'Razão Social', 'CNPJ'],
      [
        'Ana Contato',
        82988776655,
        'ana@exemplo.test',
        'Vacinas Fictícias',
        'Fictícia Distribuidora Ltda',
        11222333000181,
      ],
      [
        { rich: ['Bruno ', 'Representante'] },
        null,
        null,
        { inline: 'Fantasia & Cia <2>' },
        'Outra Ltda',
        { raw: '1.1222333000181E+13' },
      ],
      [null, null, null, null, null, null],
      ['Carla', { raw: '5.0' }, true, false, 'Terceira Ltda', '04.252.011/0001-10'],
    ]);
    const rows = readXlsx(xlsx, LIMITS);
    expect(rows).toEqual([
      { line: 1, cells: ['Nome', 'telefone', 'E-mail', 'Nome', 'Razão Social', 'CNPJ'] },
      {
        line: 2,
        cells: [
          'Ana Contato',
          '82988776655',
          'ana@exemplo.test',
          'Vacinas Fictícias',
          'Fictícia Distribuidora Ltda',
          '11222333000181',
        ],
      },
      // A leitura fonética (`<rPh>`) não entra; a célula vazia no meio vira texto vazio.
      { line: 3, cells: ['Bruno Representante', '', '', 'Fantasia & Cia <2>', 'Outra Ltda', '11222333000181'] },
      // A linha 4 não tem valor: sai.
      { line: 5, cells: ['Carla', '5', 'TRUE', 'FALSE', 'Terceira Ltda', '04.252.011/0001-10'] },
    ]);
  });

  it('linhas em branco no topo, prefixo de namespace e a primeira aba oculta (lê a primeira visível)', () => {
    const rows = readXlsx(
      buildXlsx([['CNPJ'], ['11222333000181']], {
        prefix: 'x',
        firstRow: 3,
        extraSheetFirst: { hidden: true, rows: [['Aba oculta']] },
      }),
      LIMITS,
    );
    expect(rows).toEqual([
      { line: 3, cells: ['CNPJ'] },
      { line: 4, cells: ['11222333000181'] },
    ]);
    // Sem estar oculta, a primeira aba é a lida.
    expect(readXlsx(buildXlsx([['x']], { extraSheetFirst: { hidden: false, rows: [['Primeira']] } }), LIMITS)).toEqual([
      { line: 1, cells: ['Primeira'] },
    ]);
  });

  it('número do XML como texto decimal, sem expoente e sem ".0"', () => {
    expect(plainNumber('11222333000181')).toBe('11222333000181');
    expect(plainNumber('1.1222333000181E+13')).toBe('11222333000181');
    expect(plainNumber('8.2988776655E10')).toBe('82988776655');
    expect(plainNumber('5.0')).toBe('5');
    expect(plainNumber('43529.5')).toBe('43529.5');
    expect(plainNumber('-1.5E-3')).toBe('-0.0015');
    expect(plainNumber('0')).toBe('0');
    expect(plainNumber('007')).toBe('7');
    expect(plainNumber('texto')).toBe('texto');
  });

  it('arquivo que não é ZIP, ZIP truncado e parte com o conteúdo trocado (CRC): corrompido', () => {
    expect(reasonOf(() => readXlsx(Buffer.from('CLICODIGO;CLINOME\n1;Fulano\n'), LIMITS))).toBe('corrupt');
    const xlsx = buildXlsx([['CNPJ'], ['11222333000181']]);
    expect(reasonOf(() => readXlsx(xlsx.subarray(0, Math.floor(xlsx.length / 2)), LIMITS))).toBe('corrupt');
    // Um byte trocado no meio dos dados comprimidos da aba.
    const flipped = Buffer.from(xlsx);
    const local = flipped.indexOf(Buffer.from('xl/worksheets/sheet1.xml')) - 30;
    expect(flipped.readUInt32LE(local)).toBe(0x04034b50);
    const data = local + 30 + flipped.readUInt16LE(local + 26) + flipped.readUInt16LE(local + 28);
    flipped[data + 10] = flipped[data + 10]! ^ 0xff;
    expect(['corrupt', 'too_large']).toContain(reasonOf(() => readXlsx(flipped, LIMITS)));
    // ZIP válido sem a pasta de trabalho.
    const vazio = new ZipWriter({ modifiedAt: new Date(), timeZone: 'America/Maceio' });
    vazio.add('qualquer.txt', 'nada');
    expect(reasonOf(() => readXlsx(vazio.finish(), LIMITS))).toBe('no_sheet');
  });

  it('bomba de ZIP: a soma declarada acima do teto, o tamanho declarado mentiroso e partes demais', () => {
    // 60 MB de zeros comprimem para poucos KB: a soma declarada passa dos 50 MB e nada é descompactado.
    const grande = buildXlsx([['CNPJ']], { extraParts: { 'xl/media/zeros.bin': Buffer.alloc(60 * 1024 * 1024) } });
    expect(grande.length).toBeLessThan(5 * 1024 * 1024);
    expect(reasonOf(() => readXlsx(grande, LIMITS))).toBe('too_large');

    // A aba declara 100 bytes, mas descompacta muito mais: para no tamanho declarado.
    const zip = new ZipWriter({ modifiedAt: new Date(), timeZone: 'America/Maceio' });
    const bomba = Buffer.alloc(5 * 1024 * 1024, 0x41);
    zip.add('xl/worksheets/sheet1.xml', bomba);
    const mentiroso = patchCentral(zip.finish(), 'xl/worksheets/sheet1.xml', 24, 100);
    const reader = ZipReader.open(mentiroso, LIMITS);
    expect(reasonOf(() => reader.read('xl/worksheets/sheet1.xml'))).toBe('too_large');

    const muitas = new ZipWriter({ modifiedAt: new Date(), timeZone: 'America/Maceio' });
    for (let i = 0; i < 201; i++) muitas.add(`parte-${i}.xml`, '<a/>');
    expect(reasonOf(() => readXlsx(muitas.finish(), LIMITS))).toBe('too_large');
    expect(deflateRawSync(bomba).length).toBeLessThan(bomba.length);
  });

  it('ZIP cifrado (bit 0) e ZIP64 não são aceitos', () => {
    const xlsx = buildXlsx([['CNPJ']]);
    expect(reasonOf(() => readXlsx(patchCentral(xlsx, 'xl/workbook.xml', 8, 0x0801), LIMITS))).toBe('unsupported');
    expect(reasonOf(() => readXlsx(patchCentral(xlsx, 'xl/workbook.xml', 24, 0xffffffff), LIMITS))).toBe('unsupported');
  });

  it('DOCTYPE, entidade externa e entidade fora das cinco do XML: recusados sem expandir nada', () => {
    const comDoctype =
      '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>' +
      '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&e;</t></is></c></row></sheetData></worksheet>';
    expect(reasonOf(() => readXlsx(buildXlsx([], { sheetXml: comDoctype }), LIMITS))).toBe('unsafe');
    const entidade =
      '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&nbsp;</t></is></c></row></sheetData></worksheet>';
    expect(reasonOf(() => readXlsx(buildXlsx([], { sheetXml: entidade }), LIMITS))).toBe('unsafe');
    expect(reasonOf(() => decodeEntities('&#0;'))).toBe('corrupt');
    expect(reasonOf(() => decodeEntities('solto & sem ponto e vírgula'))).toBe('corrupt');
    expect(decodeEntities('&lt;&gt;&amp;&quot;&apos;&#65;&#x42;')).toBe(`<>&"'AB`);
    const malformado = '<worksheet><sheetData><row r="1"><c r="A1"';
    expect(reasonOf(() => readXlsx(buildXlsx([], { sheetXml: malformado }), LIMITS))).toBe('corrupt');
  });

  it('linhas e colunas acima do limite', () => {
    const rows = Array.from({ length: 5 }, (_v, i) => [`linha ${i}`]);
    expect(reasonOf(() => readXlsx(buildXlsx(rows), { ...LIMITS, maxRecords: 4 }))).toBe('too_many_rows');
    expect(readXlsx(buildXlsx(rows), { ...LIMITS, maxRecords: 5 })).toHaveLength(5);
    const larga = [Array.from({ length: 4 }, (_v, i) => `c${i}`)];
    expect(reasonOf(() => readXlsx(buildXlsx(larga), { ...LIMITS, maxColumns: 3 }))).toBe('too_many_columns');
    // Célula sem valor além do limite (formatação até o fim da linha) não conta.
    const formatada =
      '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c><c r="XFD1" s="3"/></row>' +
      '<row r="1048576" s="2"/></sheetData></worksheet>';
    expect(readXlsx(buildXlsx([], { sheetXml: formatada }), { ...LIMITS, maxColumns: 3 })).toEqual([
      { line: 1, cells: ['a'] },
    ]);
  });

  it('o leitor de XML tira o prefixo, decodifica os atributos e aceita > dentro de aspas', () => {
    const tokens = [
      ...xmlTokens('<?xml version="1.0"?><!-- nota --><x:a b="1 &gt; 0" c=\'>\'>t<![CDATA[<cru>]]></x:a>'),
    ];
    expect(tokens).toEqual([
      { type: 'open', name: 'a', attrs: { b: '1 > 0', c: '>' }, selfClosing: false },
      { type: 'text', text: 't' },
      { type: 'text', text: '<cru>' },
      { type: 'close', name: 'a' },
    ]);
  });
});
