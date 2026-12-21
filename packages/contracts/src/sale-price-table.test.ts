import { describe, expect, it } from 'vitest';
import {
  matchSalePrice,
  SalePriceTableSchema,
  salePriceSearchDocument,
  type SalePriceTableCatalog,
  type SalePriceTableRow,
} from './index.js';

const uuid = (n: number) => `0193a4c2-2222-7000-8000-${String(n).padStart(12, '0')}`;
const catalog = (rest: Partial<SalePriceTableCatalog> = {}): SalePriceTableCatalog => ({
  abbreviation: null,
  aliases: [],
  cardGroup: null,
  sipniCode: null,
  products: [],
  ...rest,
});
const row = (n: number, itemName: string, rest: Partial<SalePriceTableRow> = {}): SalePriceTableRow => ({
  itemKind: 'vaccine',
  itemId: uuid(n),
  itemName,
  current: { price: '100.00', source: 'unit', validFrom: '2026-12-01T12:00:00.000Z', unitPriceOlderThanNetwork: false },
  scheduled: null,
  catalog: catalog(),
  ...rest,
});
/** Nomes de vacinas reais com marcas, fabricantes e códigos inventados, só para exercitar a busca. */
const ROWS: SalePriceTableRow[] = [
  row(1, 'Meningocócica B', {
    catalog: catalog({
      products: [
        {
          tradeName: 'Menibê Sintética',
          manufacturer: 'Laboratório Exemplo',
          gtin: '07890000000017',
          anvisaRegistration: '1000000000001',
          sipniCode: null,
        },
      ],
    }),
  }),
  row(2, 'Meningocócica ACWY', { catalog: catalog({ abbreviation: 'MenACWY', aliases: ['Meningo quadrivalente'] }) }),
  row(3, 'Tríplice viral (sarampo, caxumba e rubéola)', { catalog: catalog({ abbreviation: 'SCR', sipniCode: '24' }) }),
  row(4, 'Hepatite A adulto'),
  row(5, 'Hepatite A pediátrica'),
  row(6, 'Aplicação domiciliar sintética', { itemKind: 'service', catalog: null }),
];
const search = (text: string) =>
  ROWS.filter((r) => matchSalePrice(text, salePriceSearchDocument(r)) !== null).map((r) => r.itemName);

describe('busca da tabela de preços (0.83.0)', () => {
  it('"meningo" acha a B e a ACWY, sem acento nem maiúscula', () => {
    expect(search('meningo')).toEqual(['Meningocócica B', 'Meningocócica ACWY']);
    expect(search('MENINGOCÓCICA')).toEqual(['Meningocócica B', 'Meningocócica ACWY']);
  });
  it('"triplice" acha "Tríplice"', () => {
    expect(search('triplice')).toEqual(['Tríplice viral (sarampo, caxumba e rubéola)']);
    expect(search('caxumba')).toEqual(['Tríplice viral (sarampo, caxumba e rubéola)']);
  });
  it('acha pela marca, pelo fabricante, pela sigla, pelo nome alternativo e pelo código', () => {
    expect(search('menibe')).toEqual(['Meningocócica B']);
    expect(search('laboratorio exemplo')).toEqual(['Meningocócica B']);
    expect(search('scr')).toEqual(['Tríplice viral (sarampo, caxumba e rubéola)']);
    expect(search('quadrivalente')).toEqual(['Meningocócica ACWY']);
    expect(search('07890000000017')).toEqual(['Meningocócica B']);
    expect(search('24')).toEqual(['Tríplice viral (sarampo, caxumba e rubéola)']);
  });
  it('distingue as apresentações pelo que as separa', () => {
    expect(search('hepatite a ped')).toEqual(['Hepatite A pediátrica']);
    expect(search('hepatite a')).toEqual(['Hepatite A adulto', 'Hepatite A pediátrica']);
  });
  it('serviços e pacotes são achados pelo nome', () => {
    expect(search('domiciliar')).toEqual(['Aplicação domiciliar sintética']);
  });
  it('texto sem letra nem número não filtra', () => {
    expect(matchSalePrice('  -- ', salePriceSearchDocument(ROWS[0]!))).toBeUndefined();
  });
  it('a tabela aceita item só com preço agendado, sem inventar preço vigente', () => {
    const parsed = SalePriceTableSchema.parse({
      unitId: uuid(100),
      evaluatedAt: '2026-12-21T12:00:00.000Z',
      items: [
        row(7, 'Dengue sintética', {
          current: null,
          scheduled: { price: '1234.50', source: 'network', validFrom: '2027-01-05T12:00:00.000Z' },
        }),
      ],
    });
    expect(parsed.items[0]!.current).toBeNull();
    expect(parsed.items[0]!.scheduled?.price).toBe('1234.50');
  });
});
