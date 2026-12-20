import type { VaccineCardGroup, ImmunizerType, VaccineRoute } from './catalog.js';
import { normalizeCatalogName } from './catalog.js';
import {
  catalogSearchDocument,
  matchCatalog,
  parseCatalogQuery,
  similarCatalogNames,
  type CatalogMatch,
} from './catalog-search.js';
import {
  CATALOG_ROW_PRODUCTS,
  type CatalogAvailability,
  type CatalogIndicators,
  type CatalogIntegrationIssue,
  type CatalogListQueryParsed,
  type CatalogMode,
  type CatalogOrder,
  type CatalogPrice,
  type CatalogProductBrief,
  type CatalogProductRow,
  type CatalogRegistrationIssue,
  type CatalogSimilar,
  type CatalogSimilarQueryParsed,
  type CatalogSource,
  type CatalogSources,
  type CatalogUnitDoses,
  type CatalogVaccineRow,
} from './catalog-workspace.js';
import type { ActiveStatus } from './common.js';
import { moneyToCents } from './money.js';

/*
 * As regras do catálogo (ADR-0060 §2.2 e §2.7, contratos 0.79.0): pendências, disponibilidade, filtros, ordem e
 * indicadores, sobre os FATOS que a API lê de uma vez. A lista e o indicador passam pela mesma função, então o número
 * do cartão é o tamanho da lista que ele abre. Nada aqui consulta nem grava.
 */

export interface CatalogProductFact {
  readonly id: string;
  readonly tradeName: string;
  readonly manufacturer: string;
  readonly anvisaRegistration: string;
  readonly gtin: string | null;
  readonly sipniCode: string | null;
  readonly rndsManufacturerCode: string | null;
  readonly ncm: string | null;
  readonly dosesPerVial: number;
  readonly vialsPerPack: number;
  readonly imageUrl: string | null;
  readonly hasLeaflet: boolean;
  readonly status: ActiveStatus;
  readonly version: number;
  readonly updatedAt: string;
}
export interface CatalogVaccineFact {
  readonly id: string;
  readonly name: string;
  readonly abbreviation: string | null;
  readonly route: VaccineRoute;
  readonly immunizerType: ImmunizerType | null;
  readonly cardGroup: VaccineCardGroup | null;
  readonly alsoCovers: readonly VaccineCardGroup[];
  readonly sipniCode: string | null;
  readonly status: ActiveStatus;
  readonly version: number;
  readonly updatedAt: string;
  readonly aliases: readonly string[];
  readonly products: readonly CatalogProductFact[];
}
export interface CatalogPriceFact {
  readonly amount: string;
  readonly source: 'unit' | 'network' | 'contract';
  readonly validFrom: string | null;
}
export interface CatalogFacts {
  /** A unidade da consulta. */
  readonly unitId: string;
  readonly mode: CatalogMode;
  readonly sources: CatalogSources;
  readonly vaccines: readonly CatalogVaccineFact[];
  /** As unidades em que a pessoa pode ver a disponibilidade, incluída a da consulta, em ordem de nome. */
  readonly units: readonly { readonly id: string; readonly name: string }[];
  /** Doses disponíveis: unidade → apresentação. Vazio quando a fonte não respondeu. */
  readonly doses: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** Doses do saldo inicial sem apresentação, na unidade da consulta: por vacina. */
  readonly pendingDoses: ReadonlyMap<string, number>;
  /** O preço vigente por vacina, na unidade ou no contrato da consulta. */
  readonly prices: ReadonlyMap<string, CatalogPriceFact>;
  /** Envios ao DataSUS com erro, por apresentação. */
  readonly failedDeliveries: ReadonlyMap<string, number>;
}

export const activeProducts = (vaccine: CatalogVaccineFact): CatalogProductFact[] =>
  vaccine.products.filter((p) => p.status === 'active');

// ---------------------------------------------------------------- pendências

/**
 * O que falta no cadastro. A vacina desativada não tem pendência. A lista é só o que o CRM já cobra: sem apresentação
 * ativa não há pedido, recebimento nem lote; sem NCM, o catálogo já avisava (ADR-0054).
 */
export function catalogRegistrationIssues(vaccine: CatalogVaccineFact): CatalogRegistrationIssue[] {
  if (vaccine.status !== 'active') return [];
  const active = activeProducts(vaccine);
  if (!active.length) {
    const code = vaccine.products.length ? 'presentations_inactive' : 'no_presentation';
    return [{ code, productId: null, productName: null, count: null }];
  }
  return active
    .filter((p) => !p.ncm)
    .map((p) => ({ code: 'ncm_missing', productId: p.id, productName: p.tradeName, count: null }));
}

/** De onde sai o código do SI-PNI: o da apresentação vale antes do da vacina, como no envio. */
export function catalogSipniState(vaccine: CatalogVaccineFact): 'vaccine' | 'products' | 'partial' | 'missing' {
  if (vaccine.sipniCode) return 'vaccine';
  const active = activeProducts(vaccine);
  const coded = active.filter((p) => p.sipniCode).length;
  if (!coded) return 'missing';
  return coded === active.length ? 'products' : 'partial';
}

/** O que falta ou falhou para o envio ao DataSUS. `failed` nulo = a pessoa não vê os envios, ou a leitura falhou. */
export function catalogIntegrationIssues(
  vaccine: CatalogVaccineFact,
  failed: ReadonlyMap<string, number> | null,
): CatalogIntegrationIssue[] {
  const issues: CatalogIntegrationIssue[] = [];
  const active = activeProducts(vaccine);
  if (vaccine.status === 'active') {
    if (!vaccine.sipniCode) {
      const uncoded = active.filter((p) => !p.sipniCode);
      if (!active.length) issues.push({ code: 'sipni_missing', productId: null, productName: null, count: null });
      for (const p of uncoded)
        issues.push({ code: 'sipni_missing', productId: p.id, productName: p.tradeName, count: null });
    }
    for (const p of active)
      if (!p.rndsManufacturerCode)
        issues.push({ code: 'manufacturer_missing', productId: p.id, productName: p.tradeName, count: null });
  }
  // O erro registrado continua pendente mesmo depois de desativar a apresentação ou a vacina.
  for (const p of vaccine.products) {
    const count = failed?.get(p.id) ?? 0;
    if (count) issues.push({ code: 'delivery_failed', productId: p.id, productName: p.tradeName, count });
  }
  return issues;
}

// ---------------------------------------------------------------- disponibilidade e preço

const dosesAt = (facts: CatalogFacts, unitId: string, products: readonly CatalogProductFact[]): number => {
  const unit = facts.doses.get(unitId);
  return products.reduce((sum, p) => sum + (unit?.get(p.id) ?? 0), 0);
};

export function catalogAvailability(
  facts: CatalogFacts,
  products: readonly CatalogProductFact[],
  vaccineId: string | null = null,
  unitId = facts.unitId,
): CatalogAvailability {
  const state = facts.sources.stock;
  if (state !== 'ok') return { state, doses: null, pendingDoses: null };
  const doses = dosesAt(facts, unitId, products);
  const pendingDoses = vaccineId && unitId === facts.unitId ? (facts.pendingDoses.get(vaccineId) ?? 0) : null;
  return { state: doses > 0 ? 'available' : 'none', doses, pendingDoses };
}

/** As outras unidades da pessoa com doses disponíveis. Nunca traz unidade fora do acesso dela. */
export const catalogElsewhere = (facts: CatalogFacts, products: readonly CatalogProductFact[]): CatalogUnitDoses[] =>
  facts.sources.stock === 'ok'
    ? facts.units
        .filter((u) => u.id !== facts.unitId)
        .map((u) => ({ unitId: u.id, unitName: u.name, doses: dosesAt(facts, u.id, products) }))
        .filter((u) => u.doses > 0)
    : [];

export function catalogPrice(state: CatalogSources['prices'], price: CatalogPriceFact | undefined): CatalogPrice {
  if (state !== 'ok') return { state, amount: null, source: null, validFrom: null };
  return price
    ? { state: 'set', amount: price.amount, source: price.source, validFrom: price.validFrom }
    : { state: 'missing', amount: null, source: null, validFrom: null };
}

// ---------------------------------------------------------------- filtros

export type CatalogFilters = Pick<
  CatalogListQueryParsed,
  | 'q'
  | 'status'
  | 'route'
  | 'manufacturer'
  | 'immunizerType'
  | 'presentation'
  | 'stock'
  | 'price'
  | 'integration'
  | 'registration'
>;

/** As fontes de que os filtros dependem e que não responderam. Com alguma, não há lista parcial: avisa-se. */
export function catalogBlockedBy(facts: CatalogFacts, filters: Partial<CatalogFilters>): CatalogSource[] {
  const { stock, prices, deliveries } = facts.sources;
  const blocked: CatalogSource[] = [];
  if (filters.stock && stock !== 'ok') blocked.push('stock');
  if (filters.price && prices !== 'ok') blocked.push('prices');
  // "Qualquer pendência" de quem não pode ver os envios fica com as do cadastro; quando a leitura FALHA, avisa.
  if (
    (filters.integration === 'delivery_failed' && deliveries !== 'ok') ||
    (filters.integration === 'any' && deliveries === 'unavailable')
  )
    blocked.push('deliveries');
  return blocked;
}

const failedOf = (facts: CatalogFacts) => (facts.sources.deliveries === 'ok' ? facts.failedDeliveries : null);

function stockMatches(facts: CatalogFacts, products: readonly CatalogProductFact[], filter: CatalogFilters['stock']) {
  if (!filter) return true;
  const here = dosesAt(facts, facts.unitId, products);
  if (filter === 'available') return here > 0;
  return here === 0 && (filter === 'none' || catalogElsewhere(facts, products).length > 0);
}
const commonMatches = (facts: CatalogFacts, vaccine: CatalogVaccineFact, f: Partial<CatalogFilters>): boolean => {
  if (f.route && vaccine.route !== f.route) return false;
  if (f.immunizerType && (vaccine.immunizerType ?? 'unset') !== f.immunizerType) return false;
  // Sem preço só interessa no que se vende: a vacina ativa.
  if (f.price === 'set' && !facts.prices.has(vaccine.id)) return false;
  return !(f.price === 'missing' && (facts.prices.has(vaccine.id) || vaccine.status !== 'active'));
};
const issueMatches = (codes: readonly { code: string }[], filter: string | undefined): boolean =>
  !filter || (filter === 'any' ? codes.length > 0 : codes.some((i) => i.code === filter));
const sameManufacturer = (product: CatalogProductFact, name: string) =>
  normalizeCatalogName(product.manufacturer) === normalizeCatalogName(name);

function vaccineMatches(facts: CatalogFacts, vaccine: CatalogVaccineFact, f: Partial<CatalogFilters>): boolean {
  if (f.status && f.status !== 'all' && vaccine.status !== f.status) return false;
  if (!commonMatches(facts, vaccine, f)) return false;
  const active = activeProducts(vaccine);
  if (f.manufacturer && !active.some((p) => sameManufacturer(p, f.manufacturer!))) return false;
  switch (f.presentation) {
    case 'with':
      if (!active.length) return false;
      break;
    case 'without':
      if (active.length) return false;
      break;
    case 'none':
      if (vaccine.products.length) return false;
      break;
    case 'inactive':
      if (active.length || !vaccine.products.length) return false;
      break;
    default:
      break;
  }
  return (
    stockMatches(facts, vaccine.products, f.stock) &&
    (!f.registration || issueMatches(catalogRegistrationIssues(vaccine), f.registration)) &&
    (!f.integration || issueMatches(catalogIntegrationIssues(vaccine, failedOf(facts)), f.integration))
  );
}

function productMatches(
  facts: CatalogFacts,
  vaccine: CatalogVaccineFact,
  product: CatalogProductFact,
  f: Partial<CatalogFilters>,
): boolean {
  if (f.status && f.status !== 'all' && product.status !== f.status) return false;
  if (facts.mode === 'attendance' && vaccine.status !== 'active') return false;
  if (!commonMatches(facts, vaccine, f)) return false;
  if (f.manufacturer && !sameManufacturer(product, f.manufacturer)) return false;
  const own = (issues: readonly { code: string; productId: string | null }[]) =>
    issues.filter((i) => i.productId === product.id);
  return (
    stockMatches(facts, [product], f.stock) &&
    (!f.registration || issueMatches(own(catalogRegistrationIssues(vaccine)), f.registration)) &&
    (!f.integration || issueMatches(own(catalogIntegrationIssues(vaccine, failedOf(facts))), f.integration))
  );
}

// ---------------------------------------------------------------- ordem e página

/** A posição de um item na lista ordenada. Vale só para a mesma ordem. */
export interface CatalogPosition {
  readonly order: CatalogOrder;
  /** Relevância, doses, centavos ou instante, já no sentido da ordem; nulo fica por último. */
  readonly primary: number | null;
  readonly name: string;
  readonly id: string;
}
export interface CatalogHit<T> {
  readonly item: T;
  readonly match: CatalogMatch | null;
  readonly position: CatalogPosition;
}
const text = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);
export function compareCatalogPositions(a: CatalogPosition, b: CatalogPosition): number {
  if (a.primary !== b.primary) {
    if (a.primary === null) return 1;
    if (b.primary === null) return -1;
    return a.primary - b.primary;
  }
  const byName = text(a.name, b.name);
  return (a.order === 'name_desc' ? -byName : byName) || text(a.id, b.id);
}
/** Sem busca não há relevância; sem a fonte, a ordem por doses ou preço volta para o nome. */
export function effectiveCatalogOrder(facts: CatalogFacts, query: { q?: string; order?: CatalogOrder }): CatalogOrder {
  const searching = parseCatalogQuery(query.q) !== null;
  const order = query.order ?? (searching ? 'relevance' : 'name');
  if (order === 'relevance' && !searching) return 'name';
  if (order === 'doses_desc' && facts.sources.stock !== 'ok') return 'name';
  if ((order === 'price_asc' || order === 'price_desc') && facts.sources.prices !== 'ok') return 'name';
  return order;
}
function primaryOf(
  facts: CatalogFacts,
  order: CatalogOrder,
  vaccineId: string,
  products: readonly CatalogProductFact[],
  updatedAt: string,
  match: CatalogMatch | null,
): number | null {
  const price = facts.prices.get(vaccineId);
  switch (order) {
    case 'relevance':
      return match?.rank ?? null;
    case 'doses_desc':
      return -dosesAt(facts, facts.unitId, products);
    case 'price_asc':
      return price ? Number(moneyToCents(price.amount)) : null;
    case 'price_desc':
      return price ? -Number(moneyToCents(price.amount)) : null;
    case 'updated_desc':
      return -Date.parse(updatedAt);
    default:
      return 0;
  }
}

type ListQuery = Partial<CatalogFilters> & { order?: CatalogOrder };
const sorted = <T>(hits: CatalogHit<T>[]) => hits.sort((a, b) => compareCatalogPositions(a.position, b.position));

/** No Atendimento, a busca e a resposta não olham o que está desativado. */
const visibleProducts = (facts: CatalogFacts, vaccine: CatalogVaccineFact) =>
  facts.mode === 'attendance' ? activeProducts(vaccine) : vaccine.products;

/** As vacinas do filtro, em ordem. Quando `catalogBlockedBy` não é vazio, quem chama não deve mostrar a lista. */
export function listCatalogVaccines(facts: CatalogFacts, query: ListQuery): CatalogHit<CatalogVaccineFact>[] {
  const search = parseCatalogQuery(query.q);
  const order = effectiveCatalogOrder(facts, query);
  const hits: CatalogHit<CatalogVaccineFact>[] = [];
  for (const vaccine of facts.vaccines) {
    if (!vaccineMatches(facts, vaccine, query)) continue;
    const products = visibleProducts(facts, vaccine);
    const match = search ? matchCatalog(search, catalogSearchDocument(vaccine, products)) : null;
    if (search && !match) continue;
    const primary = primaryOf(facts, order, vaccine.id, vaccine.products, vaccine.updatedAt, match);
    hits.push({
      item: vaccine,
      match,
      position: { order, primary, name: normalizeCatalogName(vaccine.name), id: vaccine.id },
    });
  }
  return sorted(hits);
}

export interface CatalogProductHit {
  readonly vaccine: CatalogVaccineFact;
  readonly product: CatalogProductFact;
}
export function listCatalogProducts(facts: CatalogFacts, query: ListQuery): CatalogHit<CatalogProductHit>[] {
  const search = parseCatalogQuery(query.q);
  const order = effectiveCatalogOrder(facts, query);
  const hits: CatalogHit<CatalogProductHit>[] = [];
  for (const vaccine of facts.vaccines)
    for (const product of vaccine.products) {
      if (!productMatches(facts, vaccine, product, query)) continue;
      const match = search ? matchCatalog(search, catalogSearchDocument(vaccine, [product])) : null;
      if (search && !match) continue;
      const primary = primaryOf(facts, order, vaccine.id, [product], product.updatedAt, match);
      hits.push({
        item: { vaccine, product },
        match,
        position: { order, primary, name: normalizeCatalogName(product.tradeName), id: product.id },
      });
    }
  return sorted(hits);
}

export const catalogManufacturers = (facts: CatalogFacts): string[] => {
  const names = new Map<string, string>();
  for (const vaccine of facts.vaccines) {
    if (facts.mode === 'attendance' && vaccine.status !== 'active') continue;
    for (const p of visibleProducts(facts, vaccine)) {
      const key = normalizeCatalogName(p.manufacturer);
      if (!names.has(key)) names.set(key, p.manufacturer);
    }
  }
  return [...names].sort(([a], [b]) => text(a, b)).map(([, name]) => name);
};

// ---------------------------------------------------------------- linhas

const managementOf = (facts: CatalogFacts, vaccine: CatalogVaccineFact): CatalogVaccineRow['management'] =>
  facts.mode === 'management'
    ? {
        sipni: catalogSipniState(vaccine),
        registrationIssues: catalogRegistrationIssues(vaccine),
        integrationIssues: catalogIntegrationIssues(vaccine, failedOf(facts)),
      }
    : null;

export const catalogProductBrief = (facts: CatalogFacts, product: CatalogProductFact): CatalogProductBrief => ({
  id: product.id,
  tradeName: product.tradeName,
  manufacturer: product.manufacturer,
  dosesPerVial: product.dosesPerVial,
  vialsPerPack: product.vialsPerPack,
  imageUrl: product.imageUrl,
  availability: catalogAvailability(facts, [product]),
});

export function catalogVaccineRow(
  facts: CatalogFacts,
  vaccine: CatalogVaccineFact,
  match: CatalogMatch | null = null,
): CatalogVaccineRow {
  const active = activeProducts(vaccine).sort(
    (a, b) => text(normalizeCatalogName(a.tradeName), normalizeCatalogName(b.tradeName)) || text(a.id, b.id),
  );
  return {
    id: vaccine.id,
    name: vaccine.name,
    abbreviation: vaccine.abbreviation,
    route: vaccine.route,
    immunizerType: vaccine.immunizerType,
    alsoCovers: [...vaccine.alsoCovers],
    status: vaccine.status,
    version: vaccine.version,
    activeProducts: active.length,
    inactiveProducts: facts.mode === 'management' ? vaccine.products.length - active.length : null,
    products: active.slice(0, CATALOG_ROW_PRODUCTS).map((p) => catalogProductBrief(facts, p)),
    availability: catalogAvailability(facts, vaccine.products, vaccine.id),
    elsewhere: catalogElsewhere(facts, vaccine.products),
    price: catalogPrice(facts.sources.prices, facts.prices.get(vaccine.id)),
    match,
    management: managementOf(facts, vaccine),
  };
}

export function catalogProductRow(
  facts: CatalogFacts,
  { vaccine, product }: CatalogProductHit,
  match: CatalogMatch | null = null,
): CatalogProductRow {
  const management = managementOf(facts, vaccine);
  return {
    id: product.id,
    tradeName: product.tradeName,
    manufacturer: product.manufacturer,
    anvisaRegistration: product.anvisaRegistration,
    gtin: product.gtin,
    dosesPerVial: product.dosesPerVial,
    vialsPerPack: product.vialsPerPack,
    imageUrl: product.imageUrl,
    hasLeaflet: product.hasLeaflet,
    status: product.status,
    version: product.version,
    vaccine: {
      id: vaccine.id,
      name: vaccine.name,
      abbreviation: vaccine.abbreviation,
      route: vaccine.route,
      immunizerType: vaccine.immunizerType,
      status: vaccine.status,
    },
    availability: catalogAvailability(facts, [product]),
    elsewhere: catalogElsewhere(facts, [product]),
    price: catalogPrice(facts.sources.prices, facts.prices.get(vaccine.id)),
    match,
    management: management && {
      sipni: product.sipniCode ? 'products' : vaccine.sipniCode ? 'vaccine' : 'missing',
      registrationIssues: management.registrationIssues.filter((i) => i.productId === product.id),
      integrationIssues: management.integrationIssues.filter((i) => i.productId === product.id),
    },
  };
}

// ---------------------------------------------------------------- indicadores

/** O filtro que cada indicador abre. A tela e a conta usam este mesmo mapa. */
export const CATALOG_INDICATOR_FILTERS = {
  registered: {},
  inStock: { stock: 'available' },
  withoutActivePresentation: { presentation: 'without' },
  integration: { integration: 'any' },
  withoutPrice: { price: 'missing' },
  incomplete: { registration: 'any' },
} as const satisfies Record<string, Partial<CatalogFilters>>;
export type CatalogIndicatorKey = keyof typeof CATALOG_INDICATOR_FILTERS;

export function catalogIndicators(
  facts: CatalogFacts,
  status: CatalogFilters['status'],
  checkedAt: string,
): CatalogIndicators {
  const scope = facts.vaccines.filter((v) => status === 'all' || v.status === status);
  const of = (filters: Partial<CatalogFilters>) =>
    scope.reduce((n, v) => n + (vaccineMatches(facts, v, filters) ? 1 : 0), 0);
  const countOf = (filters: Partial<CatalogFilters>): number | null =>
    catalogBlockedBy(facts, filters).length ? null : of(filters);
  const F = CATALOG_INDICATOR_FILTERS;
  return {
    unitId: facts.unitId,
    status,
    sources: facts.sources,
    registered: {
      total: scope.length,
      // Da rede toda: com "Só as ativas", as desativadas não podem aparecer como zero.
      active: facts.vaccines.filter((v) => v.status === 'active').length,
      inactive: facts.vaccines.filter((v) => v.status === 'inactive').length,
    },
    inStock: countOf(F.inStock),
    withoutActivePresentation: {
      total: of(F.withoutActivePresentation),
      none: of({ presentation: 'none' }),
      inactive: of({ presentation: 'inactive' }),
    },
    integration: {
      total: countOf(F.integration),
      sipniMissing: of({ integration: 'sipni_missing' }),
      manufacturerMissing: of({ integration: 'manufacturer_missing' }),
      deliveryFailed: countOf({ integration: 'delivery_failed' }),
    },
    withoutPrice: countOf(F.withoutPrice),
    incomplete: {
      total: of(F.incomplete),
      withoutPresentation: scope.filter((v) => catalogRegistrationIssues(v).some((i) => i.productId === null)).length,
      ncmMissing: of({ registration: 'ncm_missing' }),
    },
    checkedAt,
  };
}

// ---------------------------------------------------------------- cadastro parecido

/** Cadastros para conferir antes de salvar. Semelhança não prova duplicidade: nada é unido nem bloqueado. */
export function similarCatalogRecords(
  vaccines: readonly CatalogVaccineFact[],
  query: CatalogSimilarQueryParsed,
): CatalogSimilar['items'] {
  const items: CatalogSimilar['items'] = [];
  const key = (v: string | undefined) => normalizeCatalogName(v ?? '');
  const digits = (v: string | undefined) => (v ?? '').replace(/\D/g, '');
  const [name, abbreviation, tradeName, manufacturer] = [
    key(query.name),
    key(query.abbreviation),
    key(query.tradeName),
    key(query.manufacturer),
  ];
  const [gtin, registration] = [digits(query.gtin), digits(query.anvisaRegistration)];
  for (const vaccine of vaccines) {
    if (vaccine.id !== query.excludeId && (name || abbreviation)) {
      const same = name && key(vaccine.name) === name;
      const reason = same
        ? 'same_name'
        : name && [vaccine.name, ...vaccine.aliases].some((n) => similarCatalogNames(n, query.name!))
          ? 'similar_name'
          : abbreviation && key(vaccine.abbreviation ?? undefined) === abbreviation
            ? 'same_abbreviation'
            : null;
      if (reason)
        items.push({
          kind: 'vaccine',
          id: vaccine.id,
          vaccineId: vaccine.id,
          label: vaccine.name,
          status: vaccine.status,
          reason,
        });
    }
    for (const p of vaccine.products) {
      if (p.id === query.excludeId) continue;
      const reason =
        gtin && p.gtin && digits(p.gtin).padStart(14, '0') === gtin.padStart(14, '0')
          ? 'same_gtin'
          : registration.length >= 9 && p.anvisaRegistration === registration
            ? 'same_registration'
            : tradeName && vaccine.id === query.vaccineId && key(p.tradeName) === tradeName
              ? 'same_name'
              : tradeName &&
                  manufacturer &&
                  key(p.manufacturer) === manufacturer &&
                  similarCatalogNames(p.tradeName, query.tradeName!)
                ? 'similar_name'
                : null;
      if (reason)
        items.push({
          kind: 'product',
          id: p.id,
          vaccineId: vaccine.id,
          label: `${p.tradeName} (${p.manufacturer}), ${vaccine.name}`,
          status: p.status,
          reason,
        });
    }
  }
  return items.slice(0, 10);
}
