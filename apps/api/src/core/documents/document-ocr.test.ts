import { describe, expect, it } from 'vitest';
import { linesOf } from './document-layout.js';
import { DocumentOcr, parseTsv } from './document-ocr.js';

const HEADER = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
type Box = readonly [text: string, left: number, top: number, width: number, height: number, line?: number];
const tsv = (boxes: readonly Box[]) =>
  [
    HEADER,
    '1\t1\t0\t0\t0\t0\t0\t0\t2000\t2000\t-1\t',
    ...boxes.map(([text, l, t, w, h, line = 1], i) =>
      ['5', '1', '1', '1', line, i + 1, l, t, w, h, 91, text].join('\t'),
    ),
  ].join('\n');
const text = (boxes: readonly Box[]) => linesOf(parseTsv(tsv(boxes))).map((l) => l.words.map((w) => w.text).join(' '));

/** Um "Tesseract" de mentira: um programa do Node que lê a entrada e devolve o que o teste manda. */
const fake = (script: string) => ({ command: process.execPath, args: ['-e', script] });
const soon = () => Date.now() + 5_000;

describe('parseTsv', () => {
  it('foto reta: as palavras nas linhas impressas', () => {
    expect(
      text([
        ['Vencimento', 100, 100, 200, 30],
        ['15/01/2027', 340, 100, 200, 30],
        ['Valor', 100, 200, 90, 30, 2],
      ]),
    ).toEqual(['Vencimento 15/01/2027', 'Valor']);
  });

  it('foto torta: o rótulo e o valor voltam à mesma linha', () => {
    // Uma linha que desce 120 pontos em 1.000: sem desentortar, o fim dela cairia na linha de baixo.
    const slope = (x: number) => Math.round(x * 0.12);
    const line = (y: number, n: number, words: readonly string[]): Box[] =>
      words.map((w, i) => [w, 100 + i * 330, y + slope(i * 330), 200, 52, n]);
    expect(
      text([
        ...line(100, 1, ['Vencimento', 'em', 'dia', '15/01/2027']),
        ...line(190, 2, ['Valor', 'a', 'pagar', '387,90']),
      ]),
    ).toEqual(['Vencimento em dia 15/01/2027', 'Valor a pagar 387,90']);
  });

  it('foto deitada: lê na direção das linhas', () => {
    // Texto de baixo para cima (a foto girada um quarto de volta).
    expect(
      text([
        ['Vencimento', 100, 800, 30, 200, 1],
        ['15/01/2027', 100, 500, 30, 200, 1],
        ['Valor', 200, 900, 30, 100, 2],
        ['387,90', 200, 650, 30, 130, 2],
      ]),
    ).toEqual(['Vencimento 15/01/2027', 'Valor 387,90']);
  });
});

describe('DocumentOcr', () => {
  it('desligado: não abre programa nenhum', async () => {
    expect(await new DocumentOcr(false, { command: '/nao/existe', args: [] }).read(Buffer.from('x'), soon())).toEqual({
      ok: false,
      reason: 'disabled',
    });
  });

  it('manda a imagem pela entrada e lê a saída', async () => {
    const out = JSON.stringify(tsv([['Total', 10, 10, 50, 20]]));
    const ocr = new DocumentOcr(
      true,
      fake(
        `let n=0;process.stdin.on('data',c=>n+=c.length).on('end',()=>{if(n!==3)process.exit(2);process.stdout.write(${out})})`,
      ),
    );
    const read = await ocr.read(Buffer.from('abc'), soon());
    expect(read.ok && read.page.words.map((w) => w.text)).toEqual(['Total']);
  });

  it('programa que falta ou falha: avisa, sem lançar erro', async () => {
    expect(await new DocumentOcr(true, { command: '/nao/existe', args: [] }).read(Buffer.from('x'), soon())).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(await new DocumentOcr(true, fake('process.exit(1)')).read(Buffer.from('x'), soon())).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it('nunca espera para sempre: passa do prazo, encerra o programa', async () => {
    const started = Date.now();
    const read = await new DocumentOcr(true, fake('setInterval(()=>{},1000)')).read(Buffer.from('x'), started + 700);
    expect(read).toEqual({ ok: false, reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('uma leitura por vez, e a fila cheia responde na hora', async () => {
    const ocr = new DocumentOcr(true, fake(`setTimeout(()=>process.stdout.write(${JSON.stringify(HEADER)}),120)`));
    const results = await Promise.all(Array.from({ length: 6 }, () => ocr.read(Buffer.from('x'), soon())));
    expect(results.filter((r) => r.ok)).toHaveLength(4);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, reason: 'timeout' },
      { ok: false, reason: 'timeout' },
    ]);
  });
});
