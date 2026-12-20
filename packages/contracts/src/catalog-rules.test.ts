import { describe, expect, it } from 'vitest';
import {
  CATALOG_INDICATOR_FILTERS,
  catalogBlockedBy,
  CatalogCompareQuerySchema,
  catalogIndicators,
  CatalogIndicatorsSchema,
  CatalogLeafletRequestSchema,
  CatalogListQuerySchema,
  catalogProductRow,
  CatalogProductRowSchema,
  catalogVaccineRow,
  CatalogVaccineRowSchema,
  clinicalSheetGaps,
  compareCatalogPositions,
  listCatalogProducts,
  listCatalogVaccines,
  similarCatalogRecords,
  CatalogSimilarQuerySchema,
  type CatalogFacts,
  type CatalogProductFact,
  type CatalogVaccineFact,
} from './index.js';

const uuid = (n: number) => `0193a4c2-1111-7000-8000-${String(n).padStart(12, '0')}`;
const UNIT = uuid(1);
const OTHER = uuid(2);
const product = (n: number, rest: Partial<CatalogProductFact> = {}): CatalogProductFact => ({
  id: uuid(1000 + n),
  tradeName: `Marca ${n}`,
  manufacturer: 'Laboratório Sintético',
  anvisaRegistration: '1234567890123',
  gtin: null,
  sipniCode: null,
  rndsManufacturerCode: '1',
  ncm: '30024120',
  dosesPerVial: 1,
  vialsPerPack: 1,
  imageUrl: null,
  hasLeaflet: false,
  status: 'active',
  version: 1,
  updatedAt: '2026-12-01T12:00:00.000Z',
  ...rest,
});
const vaccine = (n: number, rest: Partial<CatalogVaccineFact> = {}): CatalogVaccineFact => ({
  id: uuid(100 + n),
  name: `Vacina ${String(n).padStart(2, '0')}`,
  abbreviation: null,
  route: 'intramuscular',
  immunizerType: null,
  cardGroup: null,
  alsoCovers: [],
  sipniCode: '107',
  status: 'active',
  version: 1,
  updatedAt: `2026-12-${String(n).padStart(2, '0')}T12:00:00.000Z`,
  aliases: [],
  products: [],
  ...rest,
});
const facts = (rest: Partial<CatalogFacts> = {}): CatalogFacts => ({
  unitId: UNIT,
  mode: 'management',
  sources: { stock: 'ok', prices: 'ok', deliveries: 'ok' },
  units: [
    { id: UNIT, name: 'Unidade A' },
    { id: OTHER, name: 'Unidade B' },
  ],
  vaccines: [
    vaccine(1, { products: [product(1)] }), // completa, com saldo e preço
    vaccine(2, { sipniCode: null }), // nenhuma apresentação, sem código
    vaccine(3, { products: [product(3, { status: 'inactive' })] }), // todas desativadas
    vaccine(4, { sipniCode: null, products: [product(4, { sipniCode: '9' }), product(5, { ncm: null })] }), // parcial
    vaccine(5, { status: 'inactive', sipniCode: null }), // desativada: sem pendência
    vaccine(6, { products: [product(6, { rndsManufacturerCode: null })] }), // zero aqui, tem na outra unidade
  ],
  doses: new Map([
    [UNIT, new Map([[uuid(1001), 12]])],
    [OTHER, new Map([[uuid(1006), 5]])],
  ]),
  pendingDoses: new Map([[uuid(102), 30]]),
  prices: new Map([
    [uuid(101), { amount: '150.00', source: 'unit', validFrom: '2026-12-01T00:00:00.000Z' }],
    [uuid(104), { amount: '90.00', source: 'network', validFrom: null }],
    [uuid(106), { amount: '0.00', source: 'network', validFrom: null }],
  ]),
  failedDeliveries: new Map([[uuid(1001), 2]]),
  ...rest,
});
const ids = (list: { item: CatalogVaccineFact }[]) => list.map((h) => h.item.name);

describe('indicadores e filtros (T03 e T04)', () => {
  it('cada indicador é o tamanho da lista que ele abre', () => {
    for (const status of ['active', 'inactive', 'all'] as const) {
      const f = facts();
      const result = CatalogIndicatorsSchema.parse(catalogIndicators(f, status, '2026-12-20T12:00:00.000Z'));
      const listed = (key: keyof typeof CATALOG_INDICATOR_FILTERS) =>
        listCatalogVaccines(f, { status, ...CATALOG_INDICATOR_FILTERS[key] }).length;
      expect(result.registered.total).toBe(listed('registered'));
      expect(result.inStock).toBe(listed('inStock'));
      expect(result.withoutActivePresentation.total).toBe(listed('withoutActivePresentation'));
      expect(result.integration.total).toBe(listed('integration'));
      expect(result.withoutPrice).toBe(listed('withoutPrice'));
      expect(result.incomplete.total).toBe(listed('incomplete'));
    }
  });

  it('separa nenhuma apresentação de todas desativadas, e zero de preço ausente', () => {
    const result = catalogIndicators(facts(), 'active', '2026-12-20T12:00:00.000Z');
    // A desativada da rede aparece mesmo com a lista só das ativas.
    expect(result.registered).toEqual({ total: 5, active: 5, inactive: 1 });
    expect(result.withoutActivePresentation).toEqual({ total: 2, none: 1, inactive: 1 });
    expect(result.incomplete).toEqual({ total: 3, withoutPresentation: 2, ncmMissing: 1 });
    expect(result.integration).toEqual({ total: 4, sipniMissing: 2, manufacturerMissing: 1, deliveryFailed: 1 });
    // A 06 tem preço zero: preço definido. Sem preço são a 02 e a 03.
    expect(result.withoutPrice).toBe(2);
    expect(ids(listCatalogVaccines(facts(), { status: 'all', price: 'missing' }))).toEqual(['Vacina 02', 'Vacina 03']);
  });

  it('fonte fora do ar ou restrita nunca vira zero', () => {
    const down = facts({
      sources: { stock: 'unavailable', prices: 'restricted', deliveries: 'unavailable' },
      doses: new Map(),
      prices: new Map(),
      failedDeliveries: new Map(),
    });
    const result = catalogIndicators(down, 'active', '2026-12-20T12:00:00.000Z');
    expect(result).toMatchObject({
      inStock: null,
      withoutPrice: null,
      integration: { total: null, deliveryFailed: null },
    });
    expect(result.integration.sipniMissing).toBe(2);
    expect(catalogBlockedBy(down, { stock: 'none' })).toEqual(['stock']);
    expect(catalogBlockedBy(down, { price: 'missing', integration: 'any' })).toEqual(['prices', 'deliveries']);
    expect(catalogBlockedBy(down, { q: 'x', route: 'oral' })).toEqual([]);
    const row = catalogVaccineRow(down, down.vaccines[0]!);
    expect(row.availability).toEqual({ state: 'unavailable', doses: null, pendingDoses: null });
    expect(row.price).toMatchObject({ state: 'restricted', amount: null });
    // Quem não pode ver os envios continua com as pendências do cadastro.
    const restricted = facts({ sources: { stock: 'ok', prices: 'ok', deliveries: 'restricted' } });
    expect(catalogIndicators(restricted, 'active', '2026-12-20T12:00:00.000Z').integration).toEqual({
      total: 3,
      sipniMissing: 2,
      manufacturerMissing: 1,
      deliveryFailed: null,
    });
  });

  it('filtros se combinam', () => {
    const list = (q: Parameters<typeof listCatalogVaccines>[1]) => ids(listCatalogVaccines(facts(), q));
    expect(list({ status: 'active', stock: 'elsewhere' })).toEqual(['Vacina 06']);
    expect(list({ status: 'active', stock: 'none', price: 'set' })).toEqual(['Vacina 04', 'Vacina 06']);
    expect(list({ status: 'active', presentation: 'inactive' })).toEqual(['Vacina 03']);
    expect(list({ status: 'active', registration: 'ncm_missing', integration: 'sipni_missing' })).toEqual([
      'Vacina 04',
    ]);
    expect(list({ status: 'all', manufacturer: 'laboratorio sintetico' })).toHaveLength(3);
    expect(list({ status: 'all', immunizerType: 'unset' })).toHaveLength(6);
    expect(list({ status: 'all', immunizerType: 'serum' })).toEqual([]);
  });
});

describe('ordem e página', () => {
  it('ordena sem empate aberto e a posição continua de onde parou', () => {
    const same = facts({ vaccines: Array.from({ length: 30 }, (_, n) => vaccine(n + 1, { name: 'Mesmo nome' })) });
    for (const order of ['name', 'name_desc', 'doses_desc', 'price_asc', 'price_desc', 'updated_desc'] as const) {
      const all = listCatalogVaccines(same, { order });
      const cut = all[12]!.position;
      const rest = all.filter((h) => compareCatalogPositions(h.position, cut) > 0);
      expect(rest).toEqual(all.slice(13));
    }
  });

  it('sem preço fica por último nas duas ordens, e sem a fonte a ordem volta para o nome', () => {
    const asc = ids(listCatalogVaccines(facts(), { status: 'active', order: 'price_asc' }));
    expect(asc).toEqual(['Vacina 06', 'Vacina 04', 'Vacina 01', 'Vacina 02', 'Vacina 03']);
    const desc = ids(listCatalogVaccines(facts(), { status: 'active', order: 'price_desc' }));
    expect(desc).toEqual(['Vacina 01', 'Vacina 04', 'Vacina 06', 'Vacina 02', 'Vacina 03']);
    const down = facts({ sources: { stock: 'ok', prices: 'unavailable', deliveries: 'ok' }, prices: new Map() });
    expect(listCatalogVaccines(down, { order: 'price_asc' })[0]!.position.order).toBe('name');
  });
});

describe('linhas por modo (T11)', () => {
  it('o Atendimento não recebe pendência nem apresentação desativada, e as linhas seguem o contrato', () => {
    const attendance = facts({ mode: 'attendance', sources: { stock: 'ok', prices: 'ok', deliveries: 'restricted' } });
    for (const { item, match } of listCatalogVaccines(attendance, { status: 'active' })) {
      const row = CatalogVaccineRowSchema.parse(catalogVaccineRow(attendance, item, match));
      expect(row).toMatchObject({ management: null, inactiveProducts: null });
    }
    expect(listCatalogVaccines(attendance, { q: 'Marca 3' })).toEqual([]);
    expect(listCatalogVaccines(facts(), { q: 'Marca 3' })).toHaveLength(1);
    const products = listCatalogProducts(facts(), { status: 'all' });
    expect(products).toHaveLength(5);
    for (const { item } of products) CatalogProductRowSchema.parse(catalogProductRow(facts(), item));
    const uncoded = products.find((h) => h.item.product.id === uuid(1005))!;
    expect(catalogProductRow(facts(), uncoded.item).management).toMatchObject({
      sipni: 'missing',
      registrationIssues: [{ code: 'ncm_missing' }],
    });
  });

  it('saldo pendente aparece à parte, fora do disponível', () => {
    const row = catalogVaccineRow(facts(), facts().vaccines[1]!);
    expect(row.availability).toEqual({ state: 'none', doses: 0, pendingDoses: 30 });
    expect(catalogVaccineRow(facts(), facts().vaccines[5]!).elsewhere).toEqual([
      { unitId: OTHER, unitName: 'Unidade B', doses: 5 },
    ]);
  });
});

describe('consultas e entradas', () => {
  it('filtros da Gestão não valem no Atendimento', () => {
    expect(CatalogListQuerySchema.parse({ unitId: UNIT })).toMatchObject({
      mode: 'attendance',
      status: 'active',
      limit: 25,
    });
    for (const bad of [
      { status: 'all' },
      { registration: 'any' },
      { integration: 'any' },
      { presentation: 'none' },
      { presentation: 'inactive' },
    ])
      expect(CatalogListQuerySchema.safeParse({ unitId: UNIT, ...bad }).success).toBe(false);
    expect(CatalogListQuerySchema.safeParse({ unitId: UNIT, presentation: 'without' }).success).toBe(true);
    const management = { unitId: UNIT, mode: 'management', status: 'all', presentation: 'none' };
    expect(CatalogListQuerySchema.safeParse(management).success).toBe(true);
  });

  it('a comparação aceita de 2 a 4 itens, sem repetir', () => {
    const list = (...n: number[]) => n.map(uuid).join(',');
    expect(CatalogCompareQuerySchema.parse({ unitId: UNIT, products: list(1, 2) }).products).toHaveLength(2);
    expect(CatalogCompareQuerySchema.safeParse({ unitId: UNIT, products: list(1, 1) }).success).toBe(false);
    expect(CatalogCompareQuerySchema.safeParse({ unitId: UNIT, products: list(1) }).success).toBe(false);
    expect(
      CatalogCompareQuerySchema.safeParse({ unitId: UNIT, products: list(1, 2, 3), vaccines: list(4, 5) }).success,
    ).toBe(false);
    expect(CatalogCompareQuerySchema.safeParse({ unitId: UNIT, products: 'x,y' }).success).toBe(false);
  });

  it('a bula só aceita https, sem usuário no endereço, e com a conferência marcada', () => {
    const ok = { url: 'https://exemplo.com.br/bula.pdf', confirmed: true };
    expect(CatalogLeafletRequestSchema.parse({ ...ok, edition: '', documentDate: '' })).toMatchObject({
      edition: null,
      documentDate: null,
      seen: null,
    });
    for (const url of [
      'http://exemplo.com.br',
      'javascript:alert(1)',
      'https://a:b@exemplo.com',
      'https://local',
      '',
      // Nulo e inversão da direção da leitura: invisíveis na tela, trocam o que a pessoa lê.
      'https://exemplo.com.br/bula\u0000.pdf',
      'https://exemplo.com.br/\u202Efdp.alub',
    ])
      expect(CatalogLeafletRequestSchema.safeParse({ ...ok, url }).success).toBe(false);
    expect(CatalogLeafletRequestSchema.safeParse({ ...ok, documentDate: '0000-01-01' }).success).toBe(false);
    expect(CatalogLeafletRequestSchema.safeParse({ url: ok.url, confirmed: false }).success).toBe(false);
  });

  it('a ficha clínica só segue com conteúdo, fonte e data', () => {
    const content = {
      indications: null,
      ageRange: null,
      doses: null,
      intervals: null,
      administration: null,
      precautions: null,
    };
    expect(clinicalSheetGaps({ content, sourceTitle: null, sourceDate: null })).toEqual([
      'content',
      'sourceTitle',
      'sourceDate',
    ]);
    expect(
      clinicalSheetGaps({ content: { ...content, doses: 'x' }, sourceTitle: 'Bula', sourceDate: '2026-01-02' }),
    ).toEqual([]);
  });

  it('cadastro parecido: nome, sigla, GTIN e registro, sem apontar o próprio', () => {
    const vaccines = [
      vaccine(1, { name: 'Febre amarela', abbreviation: 'FA', products: [product(1, { gtin: '07891234567895' })] }),
    ];
    const find = (q: Parameters<typeof CatalogSimilarQuerySchema.parse>[0]) =>
      similarCatalogRecords(vaccines, CatalogSimilarQuerySchema.parse(q)).map((i) => i.reason);
    expect(find({ name: 'FEBRE AMARELA' })).toEqual(['same_name']);
    expect(find({ name: 'Vacina febre amarela' })).toEqual(['similar_name']);
    expect(find({ abbreviation: 'fa' })).toEqual(['same_abbreviation']);
    expect(find({ gtin: '7891234567895' })).toEqual(['same_gtin']);
    expect(find({ vaccineId: uuid(101), tradeName: 'marca 1' })).toEqual(['same_name']);
    expect(find({ name: 'Febre amarela', excludeId: uuid(101) })).toEqual([]);
    expect(find({ name: 'Raiva' })).toEqual([]);
  });
});
