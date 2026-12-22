import { formatCnpj, formatDigitableLine, parsePaymentCode } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { cnpjFrom } from '../../../test/support/admin.js';
import { boletoBarcode, boletoPage, type PlacedText, placedPdf } from '../../../test/support/documents.js';
import { readDocumentFields } from './document-fields.js';
import { linesOf } from './document-layout.js';
import { pdfLayout } from './pdf-layout.js';
import { parsePdf } from './pdf-text.js';

const TODAY = '2026-12-22';
const SUPPLIER = cnpjFrom('556667770001');
const OWN = cnpjFrom('112223330001');
const OTHER = cnpjFrom('667778880001');
const lineOf = (dueOn: string, cents: number, free?: string): string => {
  const parsed = parsePaymentCode(boletoBarcode(dueOn, cents, free), TODAY);
  if (!parsed.ok) throw new Error('boleto sintético inválido');
  return parsed.digitableLine;
};
const boleto = (patch: Partial<Parameters<typeof boletoPage>[0]> = {}) =>
  boletoPage({
    line: formatDigitableLine(lineOf('2027-01-15', 120_000)),
    beneficiary: 'Distribuidora Fictícia Ltda',
    cnpj: formatCnpj(SUPPLIER),
    payer: 'Clínica de Teste Ltda',
    payerCnpj: formatCnpj(OWN),
    number: 'NF 4521',
    dueOn: '15/01/2027',
    issuedOn: '16/12/2026',
    amount: '1.200,00',
    ...patch,
  });
const read = (...pages: (readonly PlacedText[])[]) => {
  const parsed = parsePdf(placedPdf(pages));
  if (!parsed.ok) throw new Error('PDF sintético inválido');
  return readDocumentFields(pdfLayout(parsed.pdf), { today: TODAY, ownCnpjs: new Set([OWN]) });
};

/** ADR-0064: os campos impressos, pela posição do rótulo. Documentos fictícios. */
describe('readDocumentFields', () => {
  it('boleto: quem recebe não é quem paga, o vencimento não é a emissão, e o número é o do documento', () => {
    const f = read(boleto());
    expect(f).toMatchObject({
      kind: 'boleto',
      beneficiary: { cnpj: SUPPLIER, name: 'Distribuidora Fictícia Ltda' },
      payer: { cnpj: OWN },
      issuedOn: '2026-12-16',
      dueOn: '2027-01-15',
      amount: '1200.00',
      invalidCode: false,
      severalSuppliers: false,
    });
    expect(f.documentNumber).toContain('4521');
    expect(f.parcels.map((p) => [p.dueOn, p.amount, p.code?.digitableLine])).toEqual([
      ['2027-01-15', '1200.00', lineOf('2027-01-15', 120_000)],
    ]);
  });

  it('dois boletos em páginas diferentes: duas parcelas, na ordem do vencimento', () => {
    const second = {
      line: formatDigitableLine(lineOf('2027-02-15', 60_000, '2'.repeat(25))),
      dueOn: '15/02/2027',
      amount: '600,00',
    };
    const first = { line: formatDigitableLine(lineOf('2027-01-15', 60_000)), amount: '600,00' };
    const f = read(boleto(second), boleto(first));
    expect(f.parcels.map((p) => [p.dueOn, p.amount])).toEqual([
      ['2027-01-15', '600.00'],
      ['2027-02-15', '600.00'],
    ]);
  });

  it('fatura sem código: o total, o vencimento e a emissão pelos rótulos', () => {
    const f = read([
      [40, 40, 'Serviços Fictícios de Limpeza Ltda'],
      [40, 54, `CNPJ: ${formatCnpj(OTHER)}`],
      [40, 80, 'Fatura nº 778'],
      [40, 100, 'Data de emissão: 02/12/2026'],
      [40, 114, 'Vencimento: 10/01/2027'],
      [40, 140, 'Limpeza mensal da clínica'],
      [40, 170, 'Total a pagar: R$ 350,40'],
    ]);
    expect(f).toMatchObject({ dueOn: '2027-01-10', issuedOn: '2026-12-02', amount: '350.40' });
    expect(f.documentNumber).toContain('778');
    expect([f.beneficiary.cnpj, ...f.otherCnpjs]).toContain(OTHER);
  });

  it('nada inventado: sem rótulo de valor nem de data, os campos ficam vazios', () => {
    const f = read([
      [40, 40, 'Ata da reunião de 10/12/2026'],
      [40, 60, 'Foram discutidos os 3 pontos da pauta e gastos de 1.500,00 no ano.'],
    ]);
    expect(f).toMatchObject({ dueOn: null, amount: null, documentNumber: null, parcels: [], total: null });
    expect(f.beneficiary.cnpj).toBeNull();
  });

  it('código impresso com um número trocado: avisa e não usa', () => {
    const good = lineOf('2027-01-15', 120_000);
    const bad = `${good.slice(0, 46)}${String((Number(good[46]) + 1) % 10)}`;
    const f = read(boleto({ line: formatDigitableLine(bad) }));
    expect(f.invalidCode).toBe(true);
    expect(f.parcels.every((p) => p.code === null)).toBe(true);
    expect(f).toMatchObject({ dueOn: '2027-01-15', amount: '1200.00' });
  });

  it('boletos de dois fornecedores no mesmo arquivo: lê o primeiro e avisa', () => {
    const f = read(
      boleto(),
      boleto({
        cnpj: formatCnpj(OTHER),
        beneficiary: 'Outra Fictícia SA',
        line: formatDigitableLine(lineOf('2027-01-20', 9_900, '3'.repeat(25))),
        dueOn: '20/01/2027',
        amount: '99,00',
      }),
    );
    expect(f.severalSuppliers).toBe(true);
    expect(f.beneficiary.cnpj).toBe(SUPPLIER);
    expect(f.parcels).toHaveLength(1);
  });

  it('a mesma linha junta as palavras de alturas parecidas e separa as de baixo', () => {
    const word = (text: string, x0: number, top: number) => ({
      text,
      x0,
      x1: x0 + 20,
      top,
      bottom: top + 10,
      confidence: 100,
    });
    const lines = linesOf({ words: [word('b', 50, 12), word('a', 10, 10), word('c', 10, 30)] });
    expect(lines.map((l) => l.words.map((w) => w.text).join(' '))).toEqual(['a b', 'c']);
  });
});
