import { parsePaymentCode } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import { boletoBarcode, boletoPage, placedPdf, type PlacedText } from '../../../test/support/documents.js';
import type { BoletoSlip } from './boleto-fields.js';
import { DocumentParser } from './document-parser.js';

const OWN = '11222333000181';
const SUPPLIER = '19131243000197';
const TODAY = '2026-12-23';
const line = (dueOn: string, cents: number): string => {
  const code = parsePaymentCode(boletoBarcode(dueOn, cents), TODAY);
  if (!code.ok) throw new Error('boleto sintético inválido');
  return code.digitableLine;
};
const br = (iso: string) => iso.split('-').reverse().join('/');
const money = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const page = (dueOn: string, cents: number, number: string, extra: Partial<{ line: string; cnpj: string }> = {}) =>
  boletoPage({
    line: extra.line ?? line(dueOn, cents),
    beneficiary: 'Fornecedor Exemplo Ltda',
    cnpj: extra.cnpj ?? '19.131.243/0001-97',
    payer: 'Clínica Sintética Ltda',
    payerCnpj: '11.222.333/0001-81',
    number,
    dueOn: br(dueOn),
    issuedOn: '15/12/2026',
    amount: money(cents),
  });
const down = (texts: readonly PlacedText[], y: number): PlacedText[] => texts.map(([x, at, t]) => [x, at + y, t]);

describe('boletos do arquivo (ADR-0071)', () => {
  const parser = new DocumentParser();
  const read = async (pdf: Buffer): Promise<readonly BoletoSlip[]> => {
    const parsing = parser.open(Date.now() + 20_000);
    try {
      expect((await parsing.pdf(pdf, false))?.problem).toBeNull();
      return (await parsing.boletos([], { today: TODAY, ownCnpjs: new Set([OWN]) }))!;
    } finally {
      parsing.close();
    }
  };
  it('um boleto por página, com a página, o valor, a data e quem recebe', async () => {
    const slips = await read(
      placedPdf([
        page('2027-01-10', 105493, '4521/1'),
        page('2027-02-10', 105493, '4521/2'),
        page('2027-03-10', 105494, '4521/3'),
      ]),
    );
    expect(slips.map((s) => [s.page, s.documentRef, s.printedAmount, s.printedDueOn])).toEqual([
      [1, '4521/1', '1054.93', '2027-01-10'],
      [2, '4521/2', '1054.93', '2027-02-10'],
      [3, '4521/3', '1054.94', '2027-03-10'],
    ]);
    expect(slips[0]).toMatchObject({
      source: 'text',
      valid: true,
      beneficiaryName: 'Fornecedor Exemplo Ltda',
      beneficiaryCnpj: SUPPLIER,
      payerCnpj: OWN,
      nossoNumero: '109/01234567-8',
      nfeKey: null,
    });
  });

  it('vários boletos na mesma página: cada um com o que está em volta dele', async () => {
    const slips = await read(
      placedPdf([
        [
          ...down(page('2027-01-10', 10000, '700/1'), -40),
          ...down(page('2027-02-10', 20000, '700/2'), 230),
          ...down(page('2027-03-10', 30000, '700/3'), 500),
        ],
      ]),
    );
    expect(slips.map((s) => [s.page, s.documentRef, s.printedAmount, s.printedDueOn, s.beneficiaryCnpj])).toEqual([
      [1, '700/1', '100.00', '2027-01-10', SUPPLIER],
      [1, '700/2', '200.00', '2027-02-10', SUPPLIER],
      [1, '700/3', '300.00', '2027-03-10', SUPPLIER],
    ]);
  });

  it('a página repetida e a de outro fornecedor aparecem como estão', async () => {
    const slips = await read(
      placedPdf([
        page('2027-01-10', 10000, '700/1'),
        page('2027-01-10', 10000, '700/1'),
        page('2027-01-15', 5000, '88', { cnpj: '45.723.174/0001-10' }),
      ]),
    );
    expect(slips.map((s) => s.page)).toEqual([1, 2, 3]);
    expect(slips[0]!.code).toBe(slips[1]!.code);
    expect(slips[2]!.beneficiaryCnpj).toBe('45723174000110');
  });

  it('o código com um algarismo trocado sai como está no papel, sem virar válido', async () => {
    const good = line('2027-01-10', 10000);
    const bad = `${good.slice(0, 12)}${good[12] === '9' ? '8' : '9'}${good.slice(13)}`;
    const [slip, ...rest] = await read(placedPdf([page('2027-01-10', 10000, '700/1', { line: bad })]));
    expect(rest).toEqual([]);
    expect(slip).toMatchObject({ valid: false, printedAmount: '100.00', printedDueOn: '2027-01-10', page: 1 });
    expect(slip!.code.replace(/\D/g, '')).toBe(bad);
  });

  it('o boleto sem linha digitável ainda é um boleto; a carta que veio junto não', async () => {
    const slips = await read(
      placedPdf([
        page('2027-01-10', 10000, '700/1', { line: '' }),
        [
          [40, 60, 'Prezado cliente, seguem os boletos da compra.'],
          [40, 90, 'Atenciosamente'],
        ],
      ]),
    );
    expect(slips).toHaveLength(1);
    expect(slips[0]).toMatchObject({ code: '', valid: false, printedAmount: '100.00' });
  });
});
