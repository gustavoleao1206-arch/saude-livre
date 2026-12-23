import { describe, expect, it } from 'vitest';
import type { PriceFound } from '../../core/documents/contract-price-rows.js';
import { inheritPrices, priceRowIds } from './contract-import-review.js';

const row = (description: string, extra: Partial<PriceFound> = {}): PriceFound => ({
  description,
  itemKind: null,
  quantity: 1,
  price: '100.00',
  listPrice: null,
  discountPercent: null,
  paymentMethod: null,
  unitText: null,
  issue: null,
  removed: false,
  source: { page: 1, quote: description, boxes: [], confidence: 100 },
  ...extra,
});

describe('o nome das linhas de preço', () => {
  it('é o mesmo quando a releitura traz outra linha antes, muda a página ou o preço', () => {
    const [hepatite] = priceRowIds('doc', [row('Hepatite B')]);
    const again = priceRowIds('doc', [
      row('BCG'),
      row('HEPATITE  B', { price: '95.00', source: { page: 2, quote: '', boxes: [], confidence: 80 } }),
    ]);
    expect(again[1]).toBe(hepatite);
    expect(again[0]).not.toBe(hepatite);
  });

  it('separa a dose do pacote, cada unidade e a mesma linha repetida', () => {
    const ids = priceRowIds('doc', [
      row('Hepatite B', { itemKind: 'vaccine' }),
      row('Hepatite B', { itemKind: 'package', quantity: 3 }),
      row('Hepatite B', { itemKind: 'vaccine', unitText: 'Serraria' }),
      row('Hepatite B', { itemKind: 'vaccine' }),
    ]);
    expect(new Set(ids).size).toBe(4);
    expect(Math.max(...ids.map((id) => id.length))).toBeLessThan(80);
  });

  it('trocar o arquivo leva só as correções dele', () => {
    const fix = { id: 'velho:abc' } as never;
    const moved = inheritPrices({ 'velho:abc': fix, 'outro:abc': fix, 'new:1': fix }, 'velho', 'novo');
    expect(Object.keys(moved).sort()).toEqual(['new:1', 'novo:~abc', 'outro:abc']);
    // Trocado duas vezes antes de ler: continua com uma marca só.
    expect(Object.keys(inheritPrices(moved, 'novo', 'terceiro'))).toContain('terceiro:~abc');
  });
});
