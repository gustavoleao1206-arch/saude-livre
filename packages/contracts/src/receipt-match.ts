import { isValidGtin, normalizeCatalogName } from './catalog.js';
import { catalogTokens } from './catalog-search.js';
import { gtin14 } from './gs1.js';
import { COMMERCIAL_UNIT_LABELS, type CommercialUnit, commercialUnitFromText } from './nfe.js';

/*
 * Qual apresentação do catálogo é a de um item da nota (0.93.0, ADR-0070 §2.3). Uma regra só para a API e para a API
 * fictícia dos testes. Funções puras: recebem o catálogo e o vínculo já lidos do banco.
 *
 * - Escolhem: o código do fornecedor já confirmado, o GTIN da embalagem comercial e o registro ANVISA, quando apontam uma
 *   só apresentação ativa. Dois que discordam não escolhem.
 * - Só sugerem, com o motivo: o texto da nota e o GTIN da unidade tributável.
 * - Param e pedem confirmação (`review`): algo na nota não combina com o vínculo.
 * - Nenhuma delas diz quantas doses vêm na caixa: isso é do cadastro da apresentação.
 */

export const RECEIPT_GTIN_STATUSES = ['valid', 'missing', 'invalid'] as const;
export type ReceiptGtinStatus = (typeof RECEIPT_GTIN_STATUSES)[number];

export const RECEIPT_REVIEW_CODES = [
  /** O GTIN da nota não é o da apresentação, ou mudou desde a última confirmação. */
  'gtin_differs',
  /** O volume da descrição não é o do cadastro. */
  'volume_differs',
  /** O volume mudou desde a última confirmação do código. */
  'volume_changed',
  /** A unidade da nota mudou desde a última confirmação do código. */
  'unit_changed',
  /** A embalagem descrita (caixa com 10, 1 seringa) mudou desde a última confirmação do código. */
  'pack_changed',
  /** Uma é pediátrica e a outra, adulta. */
  'audience_differs',
] as const;
export type ReceiptReviewCode = (typeof RECEIPT_REVIEW_CODES)[number];

export interface ReceiptMatchCandidate {
  readonly id: string;
  readonly tradeName: string;
  readonly manufacturer: string;
  readonly vaccineName: string;
  /** Sigla e nomes alternativos da vacina. */
  readonly vaccineAliases: readonly string[];
  readonly gtin: string | null;
  readonly anvisaRegistration: string;
  readonly dosesPerVial: number;
  readonly volumeMl: number | null;
  /** A apresentação e a vacina dela estão ativas. */
  readonly active: boolean;
}
export interface ReceiptMatchLink {
  readonly productId: string;
  readonly commercialUnit: CommercialUnit;
  /** Como a nota veio na última confirmação; nulos nos vínculos de antes da 0.93.0. */
  readonly description: string | null;
  readonly gtin: string | null;
  readonly unitText: string | null;
}
export interface ReceiptMatchItem {
  readonly gtin: string | null;
  readonly anvisaCode: string | null;
  readonly description: string;
  readonly unitText: string | null;
  readonly taxableGtin: string | null;
}
export interface ReceiptMatchSuggestion {
  readonly productId: string;
  /** Por que aparece. */
  readonly reasons: string[];
  /** O que não combina com a nota. */
  readonly cautions: string[];
}
export interface ReceiptMatchOutcome {
  readonly productId: string | null;
  readonly matchedBy: 'supplier_code' | 'gtin' | 'anvisa' | null;
  readonly commercialUnit: CommercialUnit | null;
  readonly conflict: boolean;
  readonly suggestions: ReceiptMatchSuggestion[];
  readonly gtinStatus: ReceiptGtinStatus;
  readonly review: { code: ReceiptReviewCode; message: string }[];
  /** Apresentações desativadas que têm o mesmo código. Citadas, nunca escolhidas. */
  readonly inactive: { productId: string; matchedBy: 'supplier_code' | 'gtin' | 'anvisa' }[];
  /** Algum código aponta uma vacina ativa (mesmo em conflito). */
  readonly known: boolean;
}

// ---------------------------------------------------------------- leitura do texto

/** "SEM GTIN", vazio e só zeros: a nota não informa. Outro texto que não fecha o dígito: inválido. */
export function readReceiptGtin(value: string | null | undefined): { status: ReceiptGtinStatus; gtin: string | null } {
  const text = (value ?? '').trim();
  if (!text || /^sem\s*gtin$/i.test(text) || /^0+$/.test(text)) return { status: 'missing', gtin: null };
  return isValidGtin(text) ? { status: 'valid', gtin: gtin14(text) } : { status: 'invalid', gtin: null };
}

/** Os volumes escritos no texto: "0,5ML", "0.5 ML" e ",5 ml" são o mesmo 0,5. */
export function volumesInText(text: string): number[] {
  const found = [...text.matchAll(/(?<![\d.,])(\d{0,3})(?:[.,](\d{1,3}))?\s*ml\b/giu)]
    .map((m) => Number(`${m[1] || '0'}.${m[2] ?? '0'}`))
    .filter((v) => v > 0);
  return [...new Set(found)].sort((a, b) => a - b);
}
export const volumeLabel = (ml: number): string =>
  `${ml.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 3 })} mL`;
const sameVolume = (a: number, b: number) => Math.abs(a - b) < 0.0005;

/** Quantas unidades a descrição diz que vêm na embalagem ("CX 10", "CX 1SERP", "C/ 5 FR"). Só para notar mudança. */
function packHints(text: string): string {
  const key = normalizeCatalogName(text.replace(/\d*[.,]?\d+\s*ml\b/giu, ' '));
  const counts = [
    ...key.matchAll(/\b(?:cx|caixa|c|com|emb)\s*(?:c\s+|com\s+)?(\d{1,3})\b/g),
    ...key.matchAll(/\b(\d{1,3})\s*(?:serp?|seringas?|fr|frascos?|amp|ampolas?|doses?|ds)\b/g),
  ].map((m) => Number(m[1]));
  return [...new Set(counts)].sort((a, b) => a - b).join('+');
}

type Audience = 'pediatric' | 'adult';
function audienceOf(text: string): Audience | null {
  const key = ` ${normalizeCatalogName(text)} `;
  const pediatric = / (?:ped|pedia\w*|infantil|junior|jr|crianca\w*) /.test(key);
  const adult = / adult\w* /.test(key);
  return pediatric === adult ? null : pediatric ? 'pediatric' : 'adult';
}
const AUDIENCE_LABELS: Record<Audience, string> = { pediatric: 'pediátrica', adult: 'adulta' };

/** Palavras de embalagem, forma e unidade: não dizem qual é a vacina. */
const PACKING = new Set(
  (
    'a ag agulha agulhas amp ampola ampolas aplic aplicador c caixa com cx d da das de do dos dose doses ds e em emb ' +
    'embalagem fr frasco frascos g im inj injetavel kit lab lss mcg mg ml p para po pre s sem ser serp seringa seringas ' +
    'sist sol solucao susp suspensao sus un und unid unidade unidades vac vacina vacinas x contra'
  ).split(' '),
);
/** Palavras que se repetem em razões sociais. */
const COMPANY = new Set(
  (
    'biologicals biologicos brasil brazil cia comercio de do da e farma farmaceutica farmaceuticos ind industria ' +
    'instituto lab laboratorio laboratorios ltda me medicamentos pharma pharmaceuticals produtos quimica s a sa vaccines'
  ).split(' '),
);
const letters = (tokens: readonly string[], skip: ReadonlySet<string>) =>
  tokens.filter((t) => /^\p{L}{2,}$/u.test(t) && !skip.has(t));
const digits = (tokens: readonly string[]) => tokens.filter((t) => /^\d+$/.test(t));
const withoutVolume = (text: string) => text.replace(/\d*[.,]?\d+\s*ml\b/giu, ' ');

/** A palavra está na nota, inteira ou abreviada (4 letras ou mais: "HEPAT" é "hepatite"). */
const inNote = (note: readonly string[], word: string) =>
  note.some((n) => n === word || (Math.min(n.length, word.length) >= 4 && (n.startsWith(word) || word.startsWith(n))));
const share = (note: readonly string[], words: readonly string[]) =>
  words.length === 0 ? 0 : words.filter((w) => inNote(note, w)).length / words.length;

/** O volume da nota não bate com o do cadastro (nem com o de uma dose dele). */
function volumeConflict(noted: readonly number[], product: ReceiptMatchCandidate): string | null {
  const { volumeMl } = product;
  if (volumeMl === null || noted.length === 0) return null;
  if (noted.some((v) => sameVolume(v, volumeMl) || sameVolume(v, volumeMl / product.dosesPerVial))) return null;
  return `A nota diz ${noted.map(volumeLabel).join(' e ')}, e o cadastro, ${volumeLabel(volumeMl)}.`;
}
const audienceConflict = (description: string, product: ReceiptMatchCandidate): string | null => {
  const noted = audienceOf(description);
  const registered = audienceOf(`${product.tradeName} ${product.vaccineName}`);
  return noted && registered && noted !== registered
    ? `A nota diz ${AUDIENCE_LABELS[noted]}, e o cadastro, ${AUDIENCE_LABELS[registered]}.`
    : null;
};

/** As apresentações ativas parecidas com o texto da nota, com o motivo. Nunca escolhe. */
export function suggestReceiptProducts(
  description: string,
  products: readonly ReceiptMatchCandidate[],
  limit = 5,
): ReceiptMatchSuggestion[] {
  const tokens = catalogTokens(withoutVolume(description));
  const noted = volumesInText(description);
  return products
    .filter((p) => p.active)
    .map((product) => {
      const reasons: string[] = [];
      const cautions: string[] = [];
      const brandTokens = catalogTokens(withoutVolume(product.tradeName));
      const brand = share(tokens, letters(brandTokens, PACKING));
      const vaccine = Math.max(
        ...[product.vaccineName, ...product.vaccineAliases].map((name) =>
          share(tokens, letters(catalogTokens(name), PACKING)),
        ),
      );
      let score = brand * 6 + (vaccine >= 0.5 ? vaccine * 3 : 0);
      if (brand >= 0.5) reasons.push('nome comercial na descrição');
      if (vaccine >= 0.5) reasons.push('vacina na descrição');
      if (reasons.length === 0) return { product, score: 0, reasons, cautions };
      if (letters(catalogTokens(product.manufacturer), COMPANY).some((w) => inNote(tokens, w))) {
        score += 2;
        reasons.push('fabricante na descrição');
      }
      const volume = volumeConflict(noted, product);
      if (volume) {
        score -= 2;
        cautions.push(volume);
      } else if (product.volumeMl !== null && noted.length > 0) {
        score += 1;
        reasons.push(`mesmo volume (${volumeLabel(product.volumeMl)})`);
      }
      // "Marca 13" e "Marca 20" são produtos diferentes: o número do nome precisa estar na nota.
      const missing = digits(brandTokens).filter((n) => !tokens.includes(n));
      if (brand > 0 && missing.length > 0) {
        score -= 3;
        cautions.push(`A nota não traz "${missing.join(' ')}" do nome comercial.`);
      }
      const audience = audienceConflict(description, product);
      if (audience) {
        score -= 4;
        cautions.push(audience);
      }
      return { product, score, reasons, cautions };
    })
    .filter((s) => s.score >= 1.5)
    .sort((a, b) => b.score - a.score || a.product.tradeName.localeCompare(b.product.tradeName, 'pt-BR'))
    .slice(0, limit)
    .map(({ product, reasons, cautions }) => ({ productId: product.id, reasons, cautions }));
}

// ---------------------------------------------------------------- a decisão

function reviewOf(
  item: ReceiptMatchItem,
  product: ReceiptMatchCandidate,
  noted: string | null,
  link: ReceiptMatchLink | null,
): ReceiptMatchOutcome['review'] {
  const review: ReceiptMatchOutcome['review'] = [];
  const add = (code: ReceiptReviewCode, message: string | null) => message && review.push({ code, message });
  const registered = gtin14(product.gtin);
  const last = gtin14(link?.gtin);
  if (noted && registered && noted !== registered)
    add('gtin_differs', 'O GTIN da nota não é o desta apresentação no catálogo.');
  else if (noted && !registered && last && noted !== last)
    add('gtin_differs', 'O GTIN deste código mudou desde a última nota.');
  const volumes = volumesInText(item.description);
  add('volume_differs', volumeConflict(volumes, product));
  add('audience_differs', audienceConflict(item.description, product));
  if (!link) return review;
  const before = volumesInText(link.description ?? '');
  if (volumes.length && before.length && !volumes.some((v) => before.some((b) => sameVolume(v, b))))
    add(
      'volume_changed',
      `Na última nota este código era de ${before.map(volumeLabel).join(' e ')}; agora, ${volumes.map(volumeLabel).join(' e ')}.`,
    );
  const unit = commercialUnitFromText(item.unitText ?? '');
  const texts = [link.unitText, item.unitText].map((t) => normalizeCatalogName(t ?? ''));
  if (unit && unit !== link.commercialUnit)
    add(
      'unit_changed',
      `A nota veio em ${COMMERCIAL_UNIT_LABELS[unit].toLowerCase()}, e este código foi confirmado em ${COMMERCIAL_UNIT_LABELS[link.commercialUnit].toLowerCase()}.`,
    );
  else if (texts[0] && texts[1] && texts[0] !== texts[1])
    add('unit_changed', `A unidade da nota mudou de ${link.unitText!} para ${item.unitText!}.`);
  if (link.description) {
    const [then, now] = [packHints(link.description), packHints(item.description)];
    if (then && now && then !== now)
      add('pack_changed', 'A embalagem descrita na nota mudou desde a última vez que este código foi confirmado.');
  }
  return review;
}

/** Decide um item da nota contra o catálogo inteiro (ativas e desativadas). */
export function matchReceiptItem(
  item: ReceiptMatchItem,
  products: readonly ReceiptMatchCandidate[],
  link: ReceiptMatchLink | null,
): ReceiptMatchOutcome {
  const { status: gtinStatus, gtin } = readReceiptGtin(item.gtin);
  const anvisa = (item.anvisaCode ?? '').replace(/\D/g, '');
  const found = {
    supplier_code: link ? products.filter((p) => p.id === link.productId) : [],
    gtin: gtin ? products.filter((p) => gtin14(p.gtin) === gtin) : [],
    anvisa: anvisa ? products.filter((p) => p.anvisaRegistration === anvisa) : [],
  };
  const methods = ['supplier_code', 'gtin', 'anvisa'] as const;
  const inactive: ReceiptMatchOutcome['inactive'] = [];
  for (const matchedBy of methods)
    for (const p of found[matchedBy])
      if (!p.active && !inactive.some((x) => x.productId === p.id)) inactive.push({ productId: p.id, matchedBy });

  // Cada método que aponta uma só apresentação ativa vota; dois votos diferentes não escolhem.
  const votes = methods.flatMap((method) => {
    const active = found[method].filter((p) => p.active);
    return active.length === 1 ? [{ method, product: active[0]! }] : [];
  });
  const voted = [...new Map(votes.map((v) => [v.product.id, v])).values()];
  const base = { gtinStatus, inactive, known: votes.length > 0 };
  const none = { productId: null, matchedBy: null, commercialUnit: null, conflict: false, review: [] };
  const LABELS = {
    supplier_code: 'código do fornecedor, já usado antes',
    gtin: 'mesmo GTIN da nota',
    anvisa: 'mesmo registro ANVISA da nota',
  };
  if (voted.length === 1) {
    const { method, product } = votes[0]!;
    const known = method === 'supplier_code' ? link : null;
    return {
      ...base,
      productId: product.id,
      matchedBy: method,
      commercialUnit: known?.commercialUnit ?? null,
      conflict: false,
      suggestions: [],
      review: reviewOf(item, product, gtin, known),
    };
  }
  if (voted.length > 1) {
    return {
      ...base,
      ...none,
      conflict: true,
      suggestions: voted.map(({ product }) => ({
        productId: product.id,
        reasons: votes.filter((v) => v.product.id === product.id).map((v) => LABELS[v.method]),
        cautions: [],
      })),
    };
  }
  // GTIN ou registro repetido em mais de uma apresentação: as candidatas viram sugestão.
  const suggestions = new Map<string, ReceiptMatchSuggestion>();
  for (const method of ['gtin', 'anvisa'] as const)
    for (const p of found[method])
      if (p.active && !suggestions.has(p.id))
        suggestions.set(p.id, { productId: p.id, reasons: [LABELS[method]], cautions: [] });
  if (suggestions.size > 0) return { ...base, ...none, suggestions: [...suggestions.values()] };
  const taxable = readReceiptGtin(item.taxableGtin).gtin;
  const byTaxable = taxable ? products.filter((p) => p.active && gtin14(p.gtin) === taxable) : [];
  for (const p of byTaxable)
    suggestions.set(p.id, {
      productId: p.id,
      reasons: ['mesmo GTIN da unidade tributável'],
      cautions: ['O código é da unidade tributável, e não da embalagem vendida.'],
    });
  for (const s of suggestReceiptProducts(item.description, products))
    if (!suggestions.has(s.productId)) suggestions.set(s.productId, s);
  return { ...base, ...none, suggestions: [...suggestions.values()].slice(0, 5) };
}
