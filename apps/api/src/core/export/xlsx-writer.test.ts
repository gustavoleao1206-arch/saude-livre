import { describe, expect, it } from 'vitest';
import { readZip, unzipTest } from '../../../test/support/zip.js';
import { buildXlsx, type XlsxSheet } from './xlsx-writer.js';

const stamp = { modifiedAt: new Date('2026-12-31T15:00:00Z'), timeZone: 'America/Maceio' };
const files = (sheets: XlsxSheet[]) => {
  const zip = buildXlsx(sheets, stamp);
  unzipTest(zip);
  return new Map(readZip(zip).map((e) => [e.name, e.content.toString('utf8')]));
};
const cells = (sheet: string): Record<string, string> =>
  Object.fromEntries(
    [...sheet.matchAll(/<c r="([A-Z]+\d+)"[^>]*>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>/g)].map((m) => [
      m[1]!,
      (m[2] ?? m[3])!,
    ]),
  );

describe('planilha do Excel sem biblioteca', () => {
  it('monta as abas com o cabeçalho, os tipos e o filtro; texto é texto', () => {
    const out = files([
      {
        name: 'Diário',
        columns: [
          { header: 'Data', width: 12, type: 'date' },
          { header: 'Conta', width: 12 },
          { header: 'Valor', width: 14, type: 'money' },
        ],
        rows: [
          ['2026-12-31', '01.02', '1250.50'],
          [null, '=1+1', null],
        ],
      },
      { name: 'Vazia & cia', columns: [{ header: 'A', width: 5 }], rows: [] },
    ]);
    expect([...out.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    expect(out.get('xl/workbook.xml')).toContain('name="Vazia &amp; cia"');
    const sheet = out.get('xl/worksheets/sheet1.xml')!;
    // 31/12/2026 no calendário do Excel.
    expect(cells(sheet)).toEqual({
      A1: 'Data',
      B1: 'Conta',
      C1: 'Valor',
      A2: '46387',
      B2: '01.02',
      C2: '1250.50',
      B3: '=1+1',
    });
    expect(sheet).not.toContain('<f>');
    expect(sheet).toContain('<autoFilter ref="A1:C3"/>');
    expect(out.get('xl/worksheets/sheet2.xml')).not.toContain('autoFilter');
  });

  it('tira o caractere de controle que impede o Excel de abrir, e passa da coluna Z', () => {
    const columns = Array.from({ length: 28 }, (_, i) => ({ header: `C${String(i)}`, width: 5 }));
    const out = files([{ name: 'A', columns, rows: [columns.map(() => 'a\u0001<b>&"c"')] }]);
    const found = cells(out.get('xl/worksheets/sheet1.xml')!);
    expect(found.AB1).toBe('C27');
    expect(found.AB2).toBe('a&lt;b&gt;&amp;&quot;c&quot;');
  });

  it('recusa data ou valor fora do formato', () => {
    const one = (type: 'date' | 'money', value: string) => () =>
      buildXlsx([{ name: 'A', columns: [{ header: 'A', width: 5, type }], rows: [[value]] }], stamp);
    expect(one('date', '31/12/2026')).toThrow('Data inválida');
    expect(one('money', '1.250,50')).toThrow('Valor inválido');
  });
});
