import type { ContractPartyRole } from '@sl/contracts';
import type { ContractReading } from '../../core/documents/contract-reading.js';
import type { Found, PartyFieldKey, PartyFound } from '../../core/documents/contract-parties.js';
import { type Excerpt, fold } from '../../core/documents/contract-text.js';

/** Um valor lido, com o documento de onde veio. */
export interface Located extends Found {
  readonly documentId: string;
}
export interface OwnEntity {
  readonly cnpj: string;
  readonly corporateName: string;
  readonly tradeName: string | null;
}
export interface ReviewParty {
  readonly cnpj: string | null;
  readonly name: string;
  readonly roleText: string | null;
  readonly hint: PartyFound['hint'];
  /** Um CNPJ da própria rede. */
  readonly ours: boolean;
  readonly role: ContractPartyRole;
  readonly documentId: string;
  readonly source: Excerpt;
  readonly fields: Partial<Record<PartyFieldKey, readonly Located[]>>;
}
export interface Identified {
  readonly parties: readonly ReviewParty[];
  /** A empresa conveniada, entre as partes do documento. */
  readonly client: ReviewParty | null;
  readonly cnpj: string | null;
  /** Por que uma pessoa precisa escolher. */
  readonly issue: string | null;
}

export const plain = (text: string): string =>
  fold(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const bareName = (text: string): string => plain(text).replace(/\s(?:ltda|s a|sa|me|epp|eireli)(?:\s.*)?$/, '');

type Merged = Omit<ReviewParty, 'role' | 'fields'> & { fields: Partial<Record<PartyFieldKey, Located[]>> };

/** As partes de todos os documentos, sem repetir a mesma pessoa jurídica. */
function mergeParties(
  documents: readonly { id: string; reading: Pick<ContractReading, 'parties'> }[],
  own: readonly OwnEntity[],
): Merged[] {
  const out: Merged[] = [];
  for (const { id, reading } of documents) {
    for (const party of reading.parties) {
      const name = bareName(party.name);
      let known = out.find((p) =>
        p.cnpj && party.cnpj ? p.cnpj === party.cnpj : name !== '' && bareName(p.name) === name,
      );
      if (!known) {
        const ours = party.cnpj
          ? // Matriz e filial têm a mesma raiz: a filial que ainda não foi cadastrada também é da rede.
            own.some((e) => e.cnpj.slice(0, 8) === party.cnpj!.slice(0, 8))
          : own.some((e) => [e.corporateName, e.tradeName].some((n) => n && bareName(n) === name));
        known = { ...party, ours, documentId: id, fields: {} };
        out.push(known);
      } else if (!known.cnpj && party.cnpj) {
        Object.assign(known, { cnpj: party.cnpj, documentId: id, source: party.source });
      }
      for (const [key, found] of Object.entries(party.fields) as [PartyFieldKey, Found][]) {
        const list = (known.fields[key] ??= []);
        if (!list.some((f) => plain(f.value) === plain(found.value))) list.push({ ...found, documentId: id });
      }
    }
  }
  return out;
}

/**
 * Quem é a empresa conveniada. Nunca o primeiro CNPJ do texto: com um CNPJ da rede no documento, é a outra parte; sem ele,
 * é a que o texto chama de contratante, e uma pessoa confirma.
 */
export function identifyParties(
  documents: readonly { id: string; reading: Pick<ContractReading, 'parties'> }[],
  own: readonly OwnEntity[],
  chosen: string | null,
  expected: string | null,
): Identified {
  const merged = mergeParties(documents, own);
  const others = merged.filter((p) => !p.ours && p.hint !== 'payer' && p.hint !== 'intermediary');
  const clients = others.filter((p) => p.hint === 'client');
  const oursIn = merged.some((p) => p.ours);
  let auto: Merged | null = null;
  let issue: string | null = null;
  const wanted = expected ? others.find((p) => p.cnpj === expected) : undefined;
  if (wanted) auto = wanted;
  else if (others.length === 1) auto = others[0]!;
  else if (clients.length === 1) auto = clients[0]!;
  if (!auto && others.length > 1) issue = 'O documento cita mais de uma empresa. Escolha a conveniada.';
  else if (auto && !oursIn) issue = 'O CNPJ da clínica não está no documento. Confirme se esta é a empresa conveniada.';
  else if (auto && expected && auto.cnpj && auto.cnpj !== expected)
    issue =
      'O CNPJ do documento é de outra empresa, diferente da ficha em que você começou. Confirme qual é a conveniada.';
  // O CNPJ digitado que o texto não traz: a qualificação continua sendo a da parte encontrada.
  const client = chosen ? (merged.find((p) => p.cnpj === chosen) ?? auto) : auto;
  if (chosen) issue = null;
  const roleOf = (p: Merged): ContractPartyRole => {
    if (p === client) return 'client';
    if (p.ours) return 'provider';
    return p.hint === 'payer' || p.hint === 'intermediary' ? p.hint : 'unknown';
  };
  const parties = merged.map((p): ReviewParty => ({ ...p, role: roleOf(p) }));
  return {
    parties,
    client: client ? parties[merged.indexOf(client)]! : null,
    cnpj: chosen ?? auto?.cnpj ?? null,
    issue,
  };
}

// ---------------------------------------------------------------- unidades citadas

export interface OwnUnit {
  readonly id: string;
  readonly name: string;
  readonly district: string | null;
  readonly city: string;
  readonly active: boolean;
  readonly cnpj: string;
}

const GENERIC = new Set(
  'clinica unidade filial matriz centro saude vacina vacinas vacinacao imunizacao de da do das dos e a o cca posto'.split(
    ' ',
  ),
);
/** A matriz é o estabelecimento 0001 do CNPJ. */
const isHead = (cnpj: string): boolean => cnpj.slice(8, 12) === '0001';

/** As unidades que a frase cita, pelo nome, bairro, CNPJ, ou como "matriz", "filial" e "todas as unidades". */
export function unitsIn(text: string, units: readonly OwnUnit[], acceptAll: boolean): string[] {
  const flat = ` ${plain(text)} `;
  const digits = text.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  const words = (value: string): string[] =>
    plain(value)
      .split(' ')
      .filter((w) => w !== '' && !GENERIC.has(w));
  const active = units.filter((u) => u.active);
  const shared = (word: string): boolean => active.length > 1 && active.every((u) => words(u.name).includes(word));
  const named = active.filter((u) => {
    const own = words(u.name).filter((w) => !shared(w));
    if (own.length > 0 && flat.includes(` ${own.join(' ')} `)) return true;
    const district = u.district ? plain(u.district) : '';
    if (
      district &&
      flat.includes(` ${district} `) &&
      active.filter((x) => x.district && plain(x.district) === district).length === 1
    )
      return true;
    return digits.includes(u.cnpj);
  });
  if (named.length > 0) return named.map((u) => u.id);
  if (
    acceptAll &&
    /\b(todas\s+as|ambas\s+as|qualquer(?:\s+das|\s+uma\s+das)?|duas)\s+(?:suas\s+)?(?:unidades|clinicas|filiais)\b/.test(
      flat,
    )
  )
    return active.map((u) => u.id);
  const found: string[] = [];
  const only = (list: readonly OwnUnit[]): void => {
    if (list.length === 1) found.push(list[0]!.id);
  };
  if (/\bmatriz\b/.test(flat)) only(active.filter((u) => isHead(u.cnpj)));
  if (/\bfilial\b/.test(flat)) only(active.filter((u) => !isHead(u.cnpj)));
  return found;
}
