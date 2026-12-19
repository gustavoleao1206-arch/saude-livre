import { describe, expect, it } from 'vitest';
import {
  transferNoteProblems,
  type TransferNoteItem,
  type TransferSentConsumable,
  type TransferSentLine,
} from './transfer-note.js';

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
      'Item 1: não traz o lote nem o GTIN de uma vacina do envio, nem foi escolhido para um insumo.',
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

  describe('insumo: o item escolhido por quem envia (§12)', () => {
    const syringe = (over: Partial<TransferSentConsumable> = {}): TransferSentConsumable => ({
      name: 'Seringa 3 mL',
      unit: 'unit',
      gtin: null,
      quantity: 500,
      noteItemNumber: 2,
      ...over,
    });
    const noted = (over: Partial<TransferNoteItem> = {}) =>
      item({ itemNumber: 2, gtin: null, unit: 'UN', quantity: '500.0000', lots: [], ...over });
    const withSyringe = (note: Partial<TransferNoteItem>, sent: Partial<TransferSentConsumable> = {}) =>
      transferNoteProblems([item(), noted(note)], [line()], true, [syringe(sent)]);

    it('na unidade de controle a quantidade é a mesma; em embalagem, um múltiplo inteiro', () => {
      expect(withSyringe({})).toEqual([]);
      expect(withSyringe({ unit: 'CX', quantity: '5.0000' })).toEqual([]);
      expect(withSyringe({ quantity: '250.0000' })).toEqual([
        'Seringa 3 mL: a nota tem 250 UN no item 2 e o envio tem 500 unidades.',
      ]);
      expect(withSyringe({ unit: 'CX', quantity: '3.0000' })).toEqual([
        'Seringa 3 mL: a nota tem 3 CX no item 2 e o envio tem 500 unidades.',
      ]);
      expect(withSyringe({ unit: 'CX', quantity: '5.0000' }, { unit: 'box', quantity: 10 })).toEqual([
        'Seringa 3 mL: a nota tem 5 CX no item 2 e o envio tem 10 caixas.',
      ]);
    });

    it('sem o item, com o CFOP de venda ou com o código de barras de outro produto, recusa', () => {
      expect(withSyringe({}, { noteItemNumber: null })).toEqual([
        'Item 2: não traz o lote nem o GTIN de uma vacina do envio, nem foi escolhido para um insumo.',
        'Seringa 3 mL: escolha o item da nota que traz este insumo.',
      ]);
      expect(withSyringe({ cfop: '5102' })).toEqual(['Item 2: o CFOP não é de transferência (5.152 ou 5.409).']);
      expect(withSyringe({ gtin: GTIN }, { gtin: '7891000315514' })).toEqual([
        'Seringa 3 mL: o código de barras do item 2 da nota é de outro produto.',
      ]);
    });

    it('o item da vacina não serve para o insumo: o lote fica sem nota', () => {
      expect(withSyringe({}, { noteItemNumber: 1, quantity: 20 })).toEqual([
        'Item 2: não traz o lote nem o GTIN de uma vacina do envio, nem foi escolhido para um insumo.',
        'Lote L1: está no envio e não está na nota.',
      ]);
    });

    it('a nota só de insumos confere sem lote nenhum', () => {
      expect(transferNoteProblems([noted()], [], true, [syringe()])).toEqual([]);
    });
  });
});
