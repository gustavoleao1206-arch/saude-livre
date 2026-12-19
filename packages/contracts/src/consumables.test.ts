import { describe, expect, it } from 'vitest';
import {
  ConsumableCountRequestSchema,
  ConsumableCreateRequestSchema,
  ConsumableOpeningRequestSchema,
  ConsumableOutputRequestSchema,
  ConsumableUpdateRequestSchema,
  consumableQuantityText,
  consumableReceiptSplit,
  nfeAccessKeyCheckDigit,
  StockReceiptConsumableRequestSchema,
  StockReceiptCreateRequestSchema,
} from './index.js';

const ID = '10000000-0000-4000-8000-000000000001';
const OTHER = '10000000-0000-4000-8000-000000000002';
const first43 = '2726121144477700016155001000000301112345678';
const costs = { product: '90.00' };
const errors = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((i) => i.path.join('.')) ?? [];

describe('Insumos (0.70.0, ADR-0054 §11)', () => {
  it('a quantidade sai com a unidade no singular e no plural', () => {
    expect(consumableQuantityText(1, 'pair')).toBe('1 par');
    expect(consumableQuantityText(1200, 'unit')).toBe('1.200 unidades');
    expect(consumableQuantityText(0, 'box')).toBe('0 caixas');
  });

  it('o cadastro guarda o NCM sem pontos; o campo vazio vira nulo', () => {
    const base = { name: 'Seringa 3 mL', category: 'application', unit: 'unit' };
    expect(ConsumableCreateRequestSchema.parse({ ...base, ncm: '9018.31.19', gtin: '', cest: '' })).toMatchObject({
      ncm: '90183119',
      gtin: null,
      cest: null,
      taxClassCode: null,
    });
    expect(errors(ConsumableCreateRequestSchema.safeParse({ ...base, ncm: '9018' }))).toEqual(['ncm']);
    // Na alteração, o que não veio não muda.
    expect(ConsumableUpdateRequestSchema.parse({ version: 1, name: 'Seringa 5 mL' })).toEqual({
      version: 1,
      name: 'Seringa 5 mL',
    });
  });

  it('a perda pede o motivo, o uso não; cada insumo aparece uma vez', () => {
    const line = { consumableId: ID, quantity: 2 };
    const parse = (value: object) => errors(ConsumableOutputRequestSchema.safeParse({ unitId: ID, ...value }));
    expect(parse({ kind: 'consumption', lines: [line] })).toEqual([]);
    expect(parse({ kind: 'loss', reason: '', lines: [line] })).toEqual(['reason']);
    expect(parse({ kind: 'loss', reason: 'Quebrou', lines: [line, { ...line, consumableId: OTHER }] })).toEqual([]);
    expect(parse({ kind: 'consumption', lines: [line, line] })).toEqual(['lines']);
    expect(parse({ kind: 'consumption', lines: [] })).toEqual(['lines']);
    expect(parse({ kind: 'consumption', lines: [{ ...line, quantity: 0 }] })).toEqual(['lines.0.quantity']);
    expect(parse({ kind: 'entry', lines: [line] })).toEqual(['kind']);
  });

  it('o saldo inicial exige motivo e custo; a contagem aceita zero', () => {
    const opening = (value: object) =>
      errors(ConsumableOpeningRequestSchema.safeParse({ unitId: ID, reason: 'Abertura', ...value }));
    expect(opening({ lines: [{ consumableId: ID, quantity: 5, unitCost: '0.4525' }] })).toEqual([]);
    expect(opening({ lines: [{ consumableId: ID, quantity: 5 }] })).toEqual(['lines.0.unitCost']);
    expect(opening({ reason: '', lines: [{ consumableId: ID, quantity: 5, unitCost: '1.00' }] })).toEqual(['reason']);
    const count = { unitId: ID, lines: [{ consumableId: ID, counted: 0, expected: 12 }] };
    expect(ConsumableCountRequestSchema.parse(count)).toEqual({ ...count, reason: null });
  });

  it('a parte recusada sai do custo na proporção, com arredondamento no centavo', () => {
    const line = { quantity: 3, unitsPerPackage: 1, refusedQuantity: 1 };
    expect(consumableReceiptSplit(line, 1000n)).toEqual({ total: 3, accepted: 2, acceptedCents: 667n });
    expect(consumableReceiptSplit({ ...line, refusedQuantity: 3 }, 1000n).acceptedCents).toBe(0n);
    expect(consumableReceiptSplit({ quantity: 2, unitsPerPackage: 100, refusedQuantity: 0 }, 9000n)).toEqual({
      total: 200,
      accepted: 200,
      acceptedCents: 9000n,
    });
  });

  it('na nota, a recusa pede o motivo e não passa da quantidade', () => {
    const parse = (value: object) =>
      errors(StockReceiptConsumableRequestSchema.safeParse({ consumableId: ID, quantity: 2, costs, ...value }));
    expect(parse({})).toEqual([]);
    expect(parse({ unitsPerPackage: 100, refusedQuantity: 50 })).toEqual(['refusalReason']);
    expect(parse({ refusedQuantity: 3, refusalReason: 'damaged' })).toEqual(['refusedQuantity']);
    expect(parse({ quantity: 1_000_000, unitsPerPackage: 100 })).toEqual(['quantity']);
  });

  it('a nota só de insumos dispensa a temperatura; sem nenhum item, não entra', () => {
    const note = {
      unitId: ID,
      supplierId: ID,
      invoice: {
        accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
        number: 301,
        series: 1,
        issuedOn: '2026-12-10',
        issuerCnpj: '11444777000161',
        recipientCnpj: '11222333000181',
        total: '90.00',
      },
      items: [],
    };
    const consumables = [{ consumableId: ID, quantity: 2, costs }];
    const parse = (value: object) => errors(StockReceiptCreateRequestSchema.safeParse({ ...note, ...value }));
    expect(parse({ consumables })).toEqual([]);
    expect(parse({})).toEqual(['items']);
    expect(parse({ consumables: [{ ...consumables[0], isBonus: true }] })).toEqual(['withoutOrderReason']);
    const vaccine = {
      productId: ID,
      commercialUnit: 'dose',
      quantity: 1,
      costs,
      lots: [{ lotNumber: 'A1', expiresOn: '2027-06-30', doses: 1 }],
    };
    expect(parse({ items: [vaccine], consumables, withoutOrderReason: 'Urgência' })).toEqual(['arrivalTemperatureC']);
  });
});
