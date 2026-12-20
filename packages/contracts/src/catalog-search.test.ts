import { describe, expect, it } from 'vitest';
import {
  CATALOG_MATCH_RANKS,
  catalogSearchDocument,
  matchCatalog,
  parseCatalogQuery,
  similarCatalogNames,
  type CatalogSearchProduct,
  type CatalogSearchVaccine,
} from './index.js';

const uuid = (n: number) => `0193a4c2-1111-7000-8000-${String(n).padStart(12, '0')}`;
const vaccine = (n: number, name: string, rest: Partial<CatalogSearchVaccine> = {}): CatalogSearchVaccine => ({
  id: uuid(n),
  name,
  abbreviation: null,
  cardGroup: null,
  sipniCode: null,
  aliases: [],
  ...rest,
});
const product = (n: number, tradeName: string, rest: Partial<CatalogSearchProduct> = {}): CatalogSearchProduct => ({
  id: uuid(1000 + n),
  tradeName,
  manufacturer: 'Laboratório Sintético',
  gtin: null,
  anvisaRegistration: '1234567890123',
  sipniCode: null,
  ...rest,
});
/** Nomes de vacinas reais e marcas inventadas, só para exercitar a busca. */
const CATALOG: [CatalogSearchVaccine, CatalogSearchProduct[]][] = [
  [vaccine(1, 'Influenza quadrivalente', { abbreviation: 'INF4', cardGroup: 'influenza' }), []],
  [
    vaccine(2, 'Influenza alta dose', { cardGroup: 'influenza' }),
    [product(1, 'Gripalta Teste', { gtin: '07891234567895' })],
  ],
  [vaccine(3, 'Pneumocócica conjugada 20-valente', { abbreviation: 'VPC20', sipniCode: '107' }), []],
  [vaccine(4, 'Pneumocócica conjugada 15-valente', { abbreviation: 'VPC15' }), []],
  [vaccine(5, 'Tríplice bacteriana acelular adulto', { abbreviation: 'dTpa', aliases: ['Coqueluche'] }), []],
  [vaccine(6, 'Tríplice bacteriana acelular infantil', { abbreviation: 'DTPa' }), []],
  [
    vaccine(7, 'Dengue (atenuada)', { aliases: ['Qdenga'] }),
    [product(2, 'Marca Dengue', { manufacturer: 'Fábrica Ágil' })],
  ],
  [vaccine(8, 'HPV 9-valente', { abbreviation: 'HPV9' }), []],
  [vaccine(9, 'Hexavalente', { cardGroup: 'hexa_penta' }), []],
];
const search = (q: string) => {
  const query = parseCatalogQuery(q)!;
  return CATALOG.map(([v, p]) => ({ v, match: matchCatalog(query, catalogSearchDocument(v, p)) }))
    .filter((r) => r.match)
    .sort((a, b) => a.match!.rank - b.match!.rank || a.v.name.localeCompare(b.v.name));
};
const names = (q: string) => search(q).map((r) => r.v.name);

describe('busca do catálogo (T02)', () => {
  it('"gripe" acha as de influenza pela linha do cartão, sem cadastro de sinônimo', () => {
    const found = search('gripe');
    expect(found.map((r) => r.v.name)).toEqual(['Influenza alta dose', 'Influenza quadrivalente']);
    expect(found[1]!.match).toMatchObject({ field: 'equivalent', text: 'Influenza (gripe)' });
  });

  it('não depende de acento, maiúscula, espaço ou hífen', () => {
    for (const q of ['VPC20', 'vpc 20', 'Vpc-20', ' vpc20 '])
      expect(search(q)[0]).toMatchObject({ v: { abbreviation: 'VPC20' }, match: { field: 'abbreviation' } });
    expect(names('pneumococica')).toHaveLength(2);
    expect(names('PNEUMOCÓCICA 15')).toEqual(['Pneumocócica conjugada 15-valente']);
    expect(names('hpv 9')).toEqual(['HPV 9-valente']);
    expect(names('HPV9')).toEqual(['HPV 9-valente']);
  });

  it('nome alternativo, nome comercial e fabricante dizem por que apareceram', () => {
    expect(search('qdenga')[0]!.match).toEqual({
      rank: CATALOG_MATCH_RANKS.exactAlias,
      field: 'alias',
      text: 'Qdenga',
    });
    expect(search('gripalta')[0]!.match).toMatchObject({ field: 'trade_name', text: 'Gripalta Teste' });
    expect(search('fabrica agil')[0]!.match).toMatchObject({ field: 'manufacturer' });
    expect(search('influenza gripalta')[0]!.match).toMatchObject({ rank: CATALOG_MATCH_RANKS.acrossFields });
  });

  it('código exato vem primeiro e o do SI-PNI só vale inteiro', () => {
    expect(search('107')[0]!.match).toEqual({ rank: 0, field: 'sipni_code', text: '107' });
    expect(names('10')).toEqual([]);
    expect(search('0789.1234.567895')[0]!.match).toMatchObject({ rank: 0, field: 'gtin' });
    expect(search('891234')[0]!.match).toMatchObject({ rank: CATALOG_MATCH_RANKS.contains, field: 'gtin' });
    expect(search(uuid(5))[0]).toMatchObject({ v: { abbreviation: 'dTpa' }, match: { rank: 0, field: 'id' } });
  });

  it('siglas que só mudam na maiúscula aparecem juntas, com a grafia digitada primeiro', () => {
    expect(search('dTpa').map((r) => r.v.abbreviation)).toEqual(['dTpa', 'DTPa']);
    expect(search('DTPa').map((r) => r.v.abbreviation)).toEqual(['DTPa', 'dTpa']);
  });

  it('linha do cartão com mais de uma vacina não vira equivalência', () => {
    expect(names('pentavalente')).toEqual([]);
    expect(names('hexa')).toEqual(['Hexavalente']);
  });

  it('sem letra nem número não filtra; caractere especial não quebra', () => {
    expect(parseCatalogQuery('  ')).toBeNull();
    expect(parseCatalogQuery('%_()')).toBeNull();
    expect(parseCatalogQuery(undefined)).toBeNull();
    expect(names('(.*)dengue[')).toEqual(['Dengue (atenuada)']);
    expect(names('vacina que não existe')).toEqual([]);
  });
});

describe('cadastro parecido', () => {
  it('avisa no nome igual ou parecido e separa números e letras que distinguem', () => {
    expect(similarCatalogNames('Febre Amarela', 'febre  amarela')).toBe(true);
    expect(similarCatalogNames('Vacina contra dengue', 'Dengue (atenuada)')).toBe(true);
    expect(similarCatalogNames('Pneumocócica 15-valente', 'Pneumocócica 20-valente')).toBe(false);
    expect(similarCatalogNames('Hepatite A', 'Hepatite B')).toBe(false);
    expect(similarCatalogNames('Febre amarela', 'Raiva')).toBe(false);
    expect(similarCatalogNames('', 'Raiva')).toBe(false);
  });
});
