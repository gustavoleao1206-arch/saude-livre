import type { ContractPriceKind, ImportPriceCandidate } from '@sl/contracts';
import { plain } from './contract-import-parties.js';
import { dosesOf } from './contract-prices.js';

/** Um item ativo do cadastro, com os outros nomes pelos quais é conhecido. */
export interface CatalogItem {
  readonly itemKind: ContractPriceKind;
  readonly itemId: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly composition?: readonly { readonly vaccineId: string; readonly doses: number }[];
}
export interface ItemMatch {
  readonly item: CatalogItem | null;
  readonly candidates: readonly ImportPriceCandidate[];
  /** Por que uma pessoa precisa confirmar. */
  readonly issue: string | null;
}

const NOISE = new Set(
  (
    'vacina vacinas vacinacao imunizante contra de da do das dos e em para com por dose doses avulsa avulso unitaria unidade ' +
    'pacote pacotes combo combos esquema completo completa vacinal'
  ).split(' '),
);
/** Palavras que distinguem apresentações da mesma vacina, não vacinas diferentes. */
const VARIANTS = new Set(
  'adulto adultos adulta pediatrica pediatrico infantil junior crianca criancas adolescente idoso idosos alta dosagem'.split(
    ' ',
  ),
);
const MAX_CANDIDATES = 6;

const tokensOf = (text: string): string[] => [
  ...new Set(
    plain(text)
      .replace(/\b\d{1,2}\s*(?:a|o)?\s*doses?\b/g, ' ')
      // "Contra a febre amarela": aqui o "a" é artigo. Sozinho ele fica, por causa da hepatite A.
      .replace(/\bcontra\s+[ao]s?\b/g, ' ')
      .split(' ')
      .filter((w) => w !== '' && !NOISE.has(w)),
  ),
];
const within = (a: readonly string[], b: readonly string[]): boolean => a.every((w) => b.includes(w));
const candidate = ({ itemKind, itemId, name }: CatalogItem): ImportPriceCandidate => ({ itemKind, itemId, name });

/** O item do cadastro pela descrição do PDF. Só casa sozinho quando não resta dúvida; o resto vira escolha da pessoa. */
export function matchItem(
  row: { readonly description: string; readonly itemKind: ContractPriceKind | null; readonly quantity: number },
  catalog: readonly CatalogItem[],
): ItemMatch {
  const wanted = tokensOf(row.description);
  const names = (i: CatalogItem): string[][] => [i.name, ...i.aliases].map(tokensOf);
  const pool = row.itemKind ? catalog.filter((i) => i.itemKind === row.itemKind) : catalog;
  const exactIn = (list: readonly CatalogItem[]): CatalogItem[] =>
    wanted.length === 0
      ? []
      : list.filter((i) => names(i).some((n) => n.length === wanted.length && within(n, wanted)));
  const answer = (item: CatalogItem | null, list: readonly CatalogItem[], issue: string | null): ItemMatch => ({
    item,
    candidates: [...new Set(list)].slice(0, MAX_CANDIDATES).map(candidate),
    issue,
  });

  if (row.itemKind === 'package') {
    // O pacote de uma vacina só casa pela vacina e pelo número de doses, seja qual for o nome dele no cadastro.
    const vaccines = new Set(exactIn(catalog.filter((i) => i.itemKind === 'vaccine')).map((v) => v.itemId));
    const same = pool.filter(
      (p) =>
        p.composition?.length === 1 &&
        vaccines.has(p.composition[0]!.vaccineId) &&
        dosesOf(p.composition) === row.quantity,
    );
    const named = exactIn(pool).filter((p) => row.quantity === 1 || dosesOf(p.composition) === row.quantity);
    const found = [...new Set([...named, ...same])];
    if (found.length === 1) return answer(found[0]!, [], null);
    if (found.length > 1) return answer(null, found, 'Há mais de um pacote parecido no cadastro. Escolha qual é.');
    return answer(
      null,
      close(pool, wanted, names),
      'Não achei este pacote em Pacotes e planos. Escolha outro, cadastre o pacote ou deixe a linha de fora.',
    );
  }

  let exact = exactIn(pool);
  // A coluna diz "vacinas", mas a linha pode ser um serviço, como a taxa de aplicação em casa.
  if (exact.length === 0 && row.itemKind) exact = exactIn(catalog.filter((i) => i.itemKind !== 'package'));
  if (exact.length === 1) {
    const [item] = exact;
    const variants = pool.filter(
      (i) =>
        i !== item &&
        names(i).some(
          (n) => n.length > wanted.length && within(wanted, n) && n.every((w) => wanted.includes(w) || VARIANTS.has(w)),
        ),
    );
    return variants.length === 0
      ? answer(item!, [], null)
      : answer(item!, [item!, ...variants], 'Há mais de uma apresentação no catálogo. Confirme qual é.');
  }
  if (exact.length > 1) {
    // O nome escrito por inteiro já vem sugerido ("Hepatite B" e "Pacote Hepatite B"), mas a pessoa ainda confirma.
    const literal = exact.filter((i) => [i.name, ...i.aliases].some((n) => plain(n) === plain(row.description)));
    return answer(
      literal.length === 1 ? literal[0]! : null,
      exact,
      'Há mais de um item com este nome no catálogo. Escolha qual é.',
    );
  }
  const near = close(pool, wanted, names);
  return answer(
    null,
    near,
    near.length > 0
      ? 'O nome do PDF não é igual ao do catálogo. Escolha o item.'
      : 'Não achei este item no catálogo. Escolha o item ou deixe a linha de fora.',
  );
}

/** Os mais parecidos, do mais para o menos. */
function close(
  pool: readonly CatalogItem[],
  wanted: readonly string[],
  names: (i: CatalogItem) => string[][],
): CatalogItem[] {
  return pool
    .map((item) => ({
      item,
      score: Math.max(
        0,
        ...names(item).map((n) => {
          const common = n.filter((w) => wanted.includes(w)).length;
          return common === 0 ? 0 : common / Math.max(n.length, wanted.length);
        }),
      ),
    }))
    .filter((x) => x.score >= 0.34)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name, 'pt-BR'))
    .slice(0, MAX_CANDIDATES)
    .map((x) => x.item);
}
