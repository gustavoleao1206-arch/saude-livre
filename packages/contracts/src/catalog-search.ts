import { normalizeCatalogName, VACCINE_CARD_GROUP_LABELS, type VaccineCardGroup } from './catalog.js';
import { rndsImmunobiological } from './rnds-terminology.js';

/*
 * Busca do catálogo (ADR-0060 §2.8, contratos 0.79.0). Uma regra só para a API, a tela e a API fictícia dos testes.
 *
 * Ignora acento, maiúscula, espaço e hífen, e separa letra de número ("VPC-20" = "vpc20" = "VPC 20"). Cada resultado
 * diz por que apareceu. Nada aqui é conteúdo clínico: as equivalências saem do que já está no cadastro (a linha do
 * cartão de vacinas e o nome oficial do código do SI-PNI) e dos nomes alternativos que a equipe registrou.
 */

export const CATALOG_MATCH_FIELDS = [
  'id',
  'sipni_code',
  'gtin',
  'anvisa',
  'abbreviation',
  'name',
  'alias',
  'trade_name',
  'manufacturer',
  'equivalent',
] as const;
export type CatalogMatchField = (typeof CATALOG_MATCH_FIELDS)[number];
export const CATALOG_MATCH_FIELD_LABELS: Record<CatalogMatchField, string> = {
  id: 'identificador',
  sipni_code: 'código do SI-PNI',
  gtin: 'GTIN',
  anvisa: 'registro ANVISA',
  abbreviation: 'sigla',
  name: 'nome',
  alias: 'nome alternativo',
  trade_name: 'nome comercial',
  manufacturer: 'fabricante',
  equivalent: 'equivalência',
};

/** Do mais ao menos exato. A ordem por relevância usa este número e depois o nome. */
export const CATALOG_MATCH_RANKS = {
  code: 0,
  exactName: 1,
  exactAbbreviation: 2,
  exactAlias: 3,
  exactTradeName: 4,
  equivalent: 5,
  namePrefix: 6,
  otherPrefix: 7,
  acrossFields: 8,
  contains: 9,
} as const;

export interface CatalogSearchTerm {
  readonly field: CatalogMatchField;
  readonly text: string;
  readonly key: string;
  readonly tokens: readonly string[];
  readonly compact: string;
}
export interface CatalogSearchDocument {
  readonly codes: readonly { readonly field: CatalogMatchField; readonly value: string }[];
  readonly terms: readonly CatalogSearchTerm[];
}
export interface CatalogSearchQuery {
  readonly raw: string;
  readonly key: string;
  readonly tokens: readonly string[];
  readonly compact: string;
  /** Só quando a pessoa digitou apenas números (com ou sem pontos, barras e traços). */
  readonly digits: string | null;
}
export interface CatalogMatch {
  readonly rank: number;
  readonly field: CatalogMatchField;
  readonly text: string;
}

/** As palavras do texto, com letra e número separados: "HPV9" vira "hpv" e "9". */
export const catalogTokens = (value: string): string[] =>
  normalizeCatalogName(value)
    .replace(/(\p{L})(\p{N})/gu, '$1 $2')
    .replace(/(\p{N})(\p{L})/gu, '$1 $2')
    .split(' ')
    .filter(Boolean);

const termOf = (field: CatalogMatchField, text: string): CatalogSearchTerm => {
  const key = normalizeCatalogName(text);
  return { field, text, key, tokens: catalogTokens(text), compact: key.replaceAll(' ', '') };
};

/**
 * A linha do cartão só vale como equivalência quando é de uma vacina só. "Hexavalente / Pentavalente" e "DTPa + IPV"
 * juntam produtos diferentes: buscar um não pode trazer o outro como se fosse igual.
 */
const cardGroupTerm = (group: VaccineCardGroup | null): CatalogSearchTerm[] => {
  if (!group || group === 'campaign') return [];
  const label = VACCINE_CARD_GROUP_LABELS[group];
  return /[/+]/.test(label) ? [] : [termOf('equivalent', label)];
};
const officialTerms = (code: string | null): CatalogSearchTerm[] => {
  const official = code ? rndsImmunobiological(code) : undefined;
  if (!official) return [];
  return [termOf('equivalent', official.abbreviation), termOf('equivalent', official.name.replace(/^vacina\s+/i, ''))];
};

export interface CatalogSearchVaccine {
  readonly id: string;
  readonly name: string;
  readonly abbreviation: string | null;
  readonly cardGroup: VaccineCardGroup | null;
  readonly sipniCode: string | null;
  readonly aliases: readonly string[];
}
export interface CatalogSearchProduct {
  readonly id: string;
  readonly tradeName: string;
  readonly manufacturer: string;
  readonly gtin: string | null;
  readonly anvisaRegistration: string;
  readonly sipniCode: string | null;
}

/** O que se pesquisa de uma vacina com as apresentações dela (ou com uma só, na visão por apresentação). */
export function catalogSearchDocument(
  vaccine: CatalogSearchVaccine,
  products: readonly CatalogSearchProduct[],
): CatalogSearchDocument {
  const codes: { field: CatalogMatchField; value: string }[] = [{ field: 'id', value: vaccine.id }];
  if (vaccine.sipniCode) codes.push({ field: 'sipni_code', value: vaccine.sipniCode });
  const terms = [termOf('name', vaccine.name)];
  if (vaccine.abbreviation) terms.push(termOf('abbreviation', vaccine.abbreviation));
  for (const alias of vaccine.aliases) terms.push(termOf('alias', alias));
  for (const product of products) {
    codes.push({ field: 'id', value: product.id }, { field: 'anvisa', value: product.anvisaRegistration });
    if (product.gtin) codes.push({ field: 'gtin', value: product.gtin });
    if (product.sipniCode) codes.push({ field: 'sipni_code', value: product.sipniCode });
    terms.push(termOf('trade_name', product.tradeName), termOf('manufacturer', product.manufacturer));
  }
  terms.push(...cardGroupTerm(vaccine.cardGroup));
  const official = new Set([vaccine.sipniCode, ...products.map((p) => p.sipniCode)]);
  for (const code of official) terms.push(...officialTerms(code));
  return { codes, terms };
}

/** Nulo quando o texto não tem letra nem número: não filtra nada. */
export function parseCatalogQuery(value: string | undefined): CatalogSearchQuery | null {
  const raw = (value ?? '').trim();
  const key = normalizeCatalogName(raw);
  if (!key) return null;
  return {
    raw,
    key,
    tokens: catalogTokens(raw),
    compact: key.replaceAll(' ', ''),
    digits: /^[\d\s./-]+$/.test(raw) ? raw.replace(/\D/g, '') : null,
  };
}

const everyPrefix = (tokens: readonly string[], target: readonly string[]): boolean =>
  tokens.every((t) => target.some((word) => word.startsWith(t)));

function matchTerm(query: CatalogSearchQuery, term: CatalogSearchTerm): number | null {
  const r = CATALOG_MATCH_RANKS;
  const exact = term.key === query.key || term.compact === query.compact;
  switch (term.field) {
    case 'name':
      if (exact) return r.exactName;
      break;
    case 'abbreviation':
      // "dTpa" e "DTPa" são produtos diferentes: a grafia idêntica vem primeiro, e as duas aparecem.
      if (term.text === query.raw) return r.exactName;
      if (exact) return r.exactAbbreviation;
      break;
    case 'alias':
      if (exact) return r.exactAlias;
      break;
    case 'trade_name':
      if (exact) return r.exactTradeName;
      break;
    default:
      break;
  }
  if (everyPrefix(query.tokens, term.tokens)) {
    if (term.field === 'equivalent') return r.equivalent;
    return term.field === 'name' ? r.namePrefix : r.otherPrefix;
  }
  if (term.field !== 'equivalent' && query.compact.length >= 3 && term.compact.includes(query.compact)) {
    return r.contains;
  }
  return null;
}

/** O melhor motivo de a vacina aparecer na busca, ou nulo quando ela não corresponde. */
export function matchCatalog(query: CatalogSearchQuery, document: CatalogSearchDocument): CatalogMatch | null {
  const { digits } = query;
  let best: CatalogMatch | null = null;
  const consider = (match: CatalogMatch) => {
    if (!best || match.rank < best.rank) best = match;
  };
  for (const code of document.codes) {
    const same =
      code.field === 'id' ? code.value === query.raw.toLowerCase() : digits !== null && code.value === digits;
    if (same) return { rank: CATALOG_MATCH_RANKS.code, field: code.field, text: code.value };
    // Parte do GTIN ou do registro ANVISA, como na busca de antes. O código do SI-PNI só vale inteiro.
    if (digits !== null && digits.length >= 4 && (code.field === 'gtin' || code.field === 'anvisa')) {
      if (code.value.includes(digits))
        consider({ rank: CATALOG_MATCH_RANKS.contains, field: code.field, text: code.value });
    }
  }
  for (const term of document.terms) {
    const rank = matchTerm(query, term);
    if (rank !== null) consider({ rank, field: term.field, text: term.text });
  }
  if (best) return best;
  // Palavras em campos diferentes ("influenza" no nome e o fabricante na apresentação).
  const direct = document.terms.filter((t) => t.field !== 'equivalent');
  if (query.tokens.length > 1 && query.tokens.every((t) => direct.some((d) => everyPrefix([t], d.tokens)))) {
    const first = direct.find((d) => everyPrefix([query.tokens[0]!], d.tokens))!;
    return { rank: CATALOG_MATCH_RANKS.acrossFields, field: first.field, text: first.text };
  }
  return null;
}

// ---------------------------------------------------------------- cadastro parecido

const isNumber = (token: string) => /^\p{N}+$/u.test(token);
/** Palavras que não distinguem uma vacina de outra. */
const FILLERS = new Set(['de', 'da', 'do', 'com', 'contra', 'vacina', 'tipo']);

/**
 * Nomes que valem uma conferência antes de criar outro cadastro. É só um aviso: semelhança não prova duplicidade.
 * Números diferentes separam ("15-valente" e "20-valente"); a palavra de uma letra também ("Hepatite A" e "Hepatite B").
 */
export function similarCatalogNames(a: string, b: string): boolean {
  const left = catalogTokens(a);
  const right = catalogTokens(b);
  if (!left.length || !right.length) return false;
  if (normalizeCatalogName(a) === normalizeCatalogName(b)) return true;
  const marks = (tokens: string[]) =>
    tokens
      .filter((t) => isNumber(t) || (t.length === 1 && t !== 'e' && t !== 'o'))
      .sort()
      .join(' ');
  if (marks(left) !== marks(right)) return false;
  const words = (tokens: string[]) => new Set(tokens.filter((t) => t.length > 1 && !FILLERS.has(t)));
  const x = words(left);
  const y = words(right);
  const shared = [...x].filter((t) => y.has(t)).length;
  const smaller = Math.min(x.size, y.size);
  return shared > 0 && (shared === smaller || shared / (x.size + y.size - shared) >= 0.6);
}
