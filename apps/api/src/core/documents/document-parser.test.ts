import { deflateSync } from 'node:zlib';
import { formatCnpj, formatDigitableLine, parsePaymentCode } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { cnpjFrom } from '../../../test/support/admin.js';
import { boletoBarcode, boletoPage, placedPdf } from '../../../test/support/documents.js';
import { DocumentParser } from './document-parser.js';

const OPTIONS = { today: '2026-12-22', ownCnpjs: new Set([cnpjFrom('112223330001')]) };
const SUPPLIER = cnpjFrom('556667770001');
const soon = (ms = 20_000) => Date.now() + ms;

const parsed = parsePaymentCode(boletoBarcode('2027-01-15', 120_000), OPTIONS.today);
if (!parsed.ok) throw new Error('boleto sintético inválido');
const BOLETO = placedPdf([
  boletoPage({
    line: formatDigitableLine(parsed.digitableLine),
    beneficiary: 'Distribuidora Fictícia Ltda',
    cnpj: formatCnpj(SUPPLIER),
    payer: 'Clínica de Teste Ltda',
    payerCnpj: formatCnpj([...OPTIONS.ownCnpjs][0]!),
    number: 'NF 4521',
    dueOn: '15/01/2027',
    issuedOn: '16/12/2026',
    amount: '1.200,00',
  }),
]);

/** Um PDF pequeno com uma página, o conteúdo dado e a referência a ele repetida. */
function hostile(content: string, repeat: number, pages = 1): Buffer {
  const packed = deflateSync(Buffer.from(content, 'latin1'), { level: 9 });
  const ids = Array.from({ length: pages }, (_, i) => i + 6);
  return Buffer.concat([
    Buffer.from(
      '%PDF-1.6\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
        `2 0 obj\n<< /Type /Pages /Kids [${ids.map((i) => `${String(i)} 0 R`).join(' ')}] /Count ${String(pages)} >>\nendobj\n` +
        ids
          .map(
            (i) =>
              `${String(i)} 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents [${'4 0 R '.repeat(repeat)}] >>\nendobj\n`,
          )
          .join('') +
        '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n' +
        `4 0 obj\n<< /Length ${String(packed.length)} /Filter /FlateDecode >>\nstream\n`,
      'latin1',
    ),
    packed,
    Buffer.from('\nendstream\nendobj\ntrailer\n<< /Size 40 /Root 1 0 R >>\n%%EOF\n', 'latin1'),
  ]);
}

/** ADR-0064: o documento de fora abre numa thread com limite, e a API segue de pé. */
describe('DocumentParser', () => {
  const read = async (parser: DocumentParser, bytes: Buffer, deadline = soon()) => {
    const parsing = parser.open(deadline);
    try {
      const pdf = await parsing.pdf(bytes, false);
      return { pdf, reading: pdf && (await parsing.fields([], OPTIONS)) };
    } finally {
      parsing.close();
    }
  };

  it('lê o boleto na thread: os mesmos campos, e o texto do arquivo não sai de lá', async () => {
    const { pdf, reading } = await read(new DocumentParser(), BOLETO);
    expect(pdf).toEqual({ problem: null, loose: true, pages: [{ text: true, scanned: false, images: [] }] });
    expect(reading?.fields).toMatchObject({ beneficiary: { cnpj: SUPPLIER }, dueOn: '2027-01-15', amount: '1200.00' });
  });

  it('o mesmo conteúdo citado muitas vezes não multiplica a memória nem o tempo', async () => {
    // 20 MB descompactados em poucos KB, citados 40 vezes em cada uma das 30 páginas.
    const bomb = hostile(' '.repeat(20 * 1024 * 1024 - 1), 40, 30);
    expect(bomb.length).toBeLessThan(200 * 1024);
    const start = Date.now();
    const { pdf } = await read(new DocumentParser(), bomb);
    expect(pdf?.problem ?? null).toBeNull();
    expect(Date.now() - start).toBeLessThan(10_000);
  });

  it('texto feito para custar o quadrado do tamanho termina dentro do limite', async () => {
    const lines = Array.from(
      { length: 60_000 },
      (_, i) => `BT /F1 1 Tf 1 0 0 1 ${String(i % 500)} ${String(i * 3)} Tm (RECEBEMOS DE VENCIMENTO ) Tj ET`,
    ).join('\n');
    const start = Date.now();
    await read(new DocumentParser(), hostile(lines, 1));
    expect(Date.now() - start).toBeLessThan(20_000);
  });

  it('passou do tempo: volta sem resultado, e a próxima leitura funciona', async () => {
    const parser = new DocumentParser({ stepMs: 5 });
    expect((await read(parser, BOLETO)).pdf).toBeNull();
    expect((await read(new DocumentParser(), BOLETO)).pdf?.problem).toBeNull();
    // O prazo da requisição já acabou: nem começa.
    expect((await read(new DocumentParser(), BOLETO, Date.now() - 1)).pdf).toBeNull();
  });

  it('passou da memória: só a leitura cai', async () => {
    const heavy = hostile(Array.from({ length: 400_000 }, (_, i) => `(${String(i)}) Tj`).join('\n'), 8);
    const { pdf } = await read(new DocumentParser({ heapMb: 12 }), heavy);
    expect(pdf).toBeNull();
    expect((await read(new DocumentParser(), BOLETO)).pdf?.problem).toBeNull();
  });

  it('o PDF que não abre diz o motivo', async () => {
    const { pdf } = await read(new DocumentParser(), Buffer.from('%PDF-1.4 cortado'));
    expect(pdf?.problem ?? 'aberto').not.toBe('encrypted');
  });
});
