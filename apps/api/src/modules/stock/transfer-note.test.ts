import { describe, expect, it } from 'vitest';
import { transferNoteProblems, type TransferNoteItem, type TransferSentLine } from './transfer-note.js';

const GTIN = '7891000315507';
const line = (over: Partial<TransferSentLine> = {}, product: Partial<TransferSentLine['product']> = {}) => ({
  lotNumber: 'L1',
  doses: 20,
  product: { name: 'Hexa', gtin: GTIN, dosesPerVial: 1, vialsPerPack: 10, ...product },
  ...over,
});
const item = (over: Partial<TransferNoteItem> = {}): TransferNoteItem => ({
  itemNumber: 1,
  cfop: '5152',
  gtin: GTIN,
  unit: 'CX',
  quantity: '2.0000',
  lots: [{ lotNumber: 'L1', quantity: '2.0000' }],
  ...over,
});
const check = (items: TransferNoteItem[], lines: TransferSentLine[], sameState = true) =>
  transferNoteProblems(items, lines, sameState);

describe('NF-e de transferência contra o envio (ADR-0054)', () => {
  it('caixas, frascos e doses viram doses e conferem por lote', () => {
    expect(check([item()], [line()])).toEqual([]);
    expect(
      check([item({ unit: 'FR', quantity: '20', lots: [{ lotNumber: 'L1', quantity: '20' }] })], [line()]),
    ).toEqual([]);
    expect(
      check(
        [
          item({ unit: 'DOSE', quantity: '15', lots: [{ lotNumber: 'L1', quantity: '15' }] }),
          item({ itemNumber: 2, unit: 'DOSE', quantity: '5', lots: [{ lotNumber: 'L1', quantity: '5' }] }),
        ],
        [line()],
      ),
    ).toEqual([]);
  });

  it('a unidade que a nota não explica vale se bater como dose, frasco ou embalagem', () => {
    const un = (quantity: string) => item({ unit: 'UN', quantity, lots: [{ lotNumber: 'L1', quantity }] });
    expect(check([un('20.0000')], [line()])).toEqual([]);
    expect(check([un('2.0000')], [line()])).toEqual([]);
    expect(check([un('3.0000')], [line()])).toEqual(['Lote L1: a quantidade da nota não bate com 20 doses do envio.']);
  });

  it('quantidade, lote a mais e lote a menos aparecem um a um', () => {
    expect(check([item()], [line({ doses: 19 })])).toEqual(['Lote L1: a nota tem 20 doses e o envio tem 19 doses.']);
    expect(check([item({ lots: [{ lotNumber: 'L9', quantity: '2.0000' }] })], [line()])).toEqual([
      'Lote L9: está na nota e não está no envio.',
      'Lote L1: está no envio e não está na nota.',
    ]);
  });

  it('CFOP de venda é recusado, e o estado decide entre 5 e 6', () => {
    expect(check([item({ cfop: '5102' })], [line()])).toEqual([
      'Item 1: o CFOP não é de transferência (5.152 ou 5.409).',
    ]);
    expect(check([item({ cfop: '5409' })], [line()])).toEqual([]);
    expect(check([item({ cfop: '5152' })], [line()], false)).toEqual([
      'Item 1: o CFOP não é de transferência (6.152 ou 6.409).',
    ]);
    expect(check([item({ cfop: '6152' })], [line()], false)).toEqual([]);
  });

  it('sem lote na nota, confere por GTIN a soma dos lotes; sem os dois, recusa', () => {
    const twoLots = [line({ doses: 12 }), line({ lotNumber: 'L2', doses: 8 })];
    expect(check([item({ lots: [] })], twoLots)).toEqual([]);
    expect(check([item({ lots: [], quantity: '1.0000' })], twoLots)).toEqual([
      'Hexa: a nota tem 10 doses e o envio tem 20 doses.',
    ]);
    expect(check([item({ lots: [], gtin: null })], [line()])).toEqual([
      'Item 1: a nota não traz o lote nem o GTIN de uma vacina do envio.',
      'Lote L1: está no envio e não está na nota.',
    ]);
  });

  it('o mesmo número de lote em duas apresentações se separa pelo GTIN', () => {
    const other = '7891000315514';
    expect(
      check(
        [
          item(),
          item({ itemNumber: 2, gtin: other, quantity: '1.0000', lots: [{ lotNumber: 'L1', quantity: '1.0000' }] }),
        ],
        [line(), line({ doses: 10 }, { gtin: other })],
      ),
    ).toEqual([]);
  });

  it('a soma dos lotes é a quantidade do item, e fração de dose não passa', () => {
    expect(check([item({ quantity: '3.0000' })], [line()])).toEqual([
      'Item 1: a soma dos lotes não é a quantidade do item.',
    ]);
    const half = item({ quantity: '1.9500', lots: [{ lotNumber: 'L1', quantity: '1.9500' }] });
    expect(check([half], [line()])).toEqual(['Lote L1: a nota tem 19,5 doses e o envio tem 20 doses.']);
  });
});
