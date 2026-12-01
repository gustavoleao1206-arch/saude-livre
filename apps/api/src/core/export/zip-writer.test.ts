import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readZip, unzipTest } from '../../../test/support/zip.js';
import { dosDateTime, ZipWriter } from './zip-writer.js';

/** ADR-0027 §2: o ZIP feito à mão, aberto por dois leitores independentes (Info-ZIP e o `zipfile` do Python). */
describe('ZipWriter', () => {
  const stamp = { modifiedAt: new Date('2026-12-01T13:45:31Z'), timeZone: 'America/Maceio' };

  it('gera um ZIP que o unzip e o Python abrem, com deflate, store, UTF-8 e a hora local', () => {
    const zip = new ZipWriter(stamp);
    const csv = `\uFEFFNúmero;Valor\r\n${'1;150,00\r\n'.repeat(200)}`;
    const binario = randomBytes(2048);
    zip.add('LEIA-ME.txt', 'Exportação contábil — competência 2026-11\r\n');
    zip.add('notas-fiscais.csv', csv);
    zip.add('xml/autorizadas/NFSe-1_SIM123.xml', '<NFSe><infNFSe Id="NFS1"/></NFSe>');
    zip.add('aleatório.bin', binario);
    zip.add('vazio.txt', '');
    expect(zip.entryCount).toBe(5);
    const bytes = zip.finish();

    expect(unzipTest(bytes)).toContain('No errors detected');
    const lidos = readZip(bytes);
    expect(lidos.map((e) => e.name)).toEqual([
      'LEIA-ME.txt',
      'notas-fiscais.csv',
      'xml/autorizadas/NFSe-1_SIM123.xml',
      'aleatório.bin',
      'vazio.txt',
    ]);
    const porNome = new Map(lidos.map((e) => [e.name, e]));
    expect(porNome.get('notas-fiscais.csv')!.content.toString('utf8')).toBe(csv);
    // O CSV repetitivo comprime (deflate); os bytes aleatórios não comprimem e vão sem compressão (store).
    expect(porNome.get('notas-fiscais.csv')!.method).toBe(8);
    expect(porNome.get('aleatório.bin')!.method).toBe(0);
    expect(porNome.get('aleatório.bin')!.content.equals(binario)).toBe(true);
    expect(porNome.get('vazio.txt')!.size).toBe(0);
    expect(lidos.every((e) => e.utf8Flag)).toBe(true);
    // 13h45min31s UTC = 10h45min30s em Maceió (DOS guarda os segundos de 2 em 2).
    expect(porNome.get('LEIA-ME.txt')!.dateTime).toEqual([2026, 12, 1, 10, 45, 30]);
  });

  it('ZIP vazio também é válido', () => {
    expect(readZip(new ZipWriter(stamp).finish())).toEqual([]);
  });

  it('recusa nome absoluto, com .., barra invertida, repetido ou depois de fechar', () => {
    const zip = new ZipWriter(stamp);
    for (const nome of ['/etc/passwd', '../fora.txt', 'a/../../b', 'pasta\\arquivo', 'a//b', 'pasta/', '', 'a\nb']) {
      expect(() => zip.add(nome, 'x'), JSON.stringify(nome)).toThrow(/Nome inválido/);
    }
    zip.add('a.txt', 'x');
    expect(() => zip.add('a.txt', 'y')).toThrow(/repetido/);
    zip.finish();
    expect(() => zip.add('b.txt', 'x')).toThrow(/fechado/);
    expect(() => zip.finish()).toThrow(/fechado/);
  });

  it('data DOS: o dia e a hora no fuso pedido, e 1980-01-01 para antes de 1980', () => {
    const virada = new Date('2026-12-01T02:30:00Z');
    const maceio = dosDateTime(virada, 'America/Maceio');
    // 30/11/2026 23h30 em Maceió.
    expect(maceio.date).toBe(((2026 - 1980) << 9) | (11 << 5) | 30);
    expect(maceio.time).toBe((23 << 11) | (30 << 5));
    expect(dosDateTime(new Date('1970-01-01T12:00:00Z'), 'UTC')).toEqual({ date: (1 << 5) | 1, time: 0 });
  });
});
