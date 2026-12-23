import { isValidCpf, normalizePersonName, onlyDigits } from '@sl/contracts';
import { joinSql, type Sql, sql } from '../../../core/db/sql.js';

/** Como o texto da busca foi entendido. `impossible`: não há como achar alguém com ele (a lista volta vazia). */
export interface PersonSearch {
  /** A condição sobre o cadastro `p` de quem se procura. */
  readonly people: Sql | null;
  /** CPF ou código: acha uma pessoa, e não um grupo delas. */
  readonly single: boolean;
  readonly saleNumber: number | null;
  readonly byCpf: boolean;
  readonly impossible: boolean;
}

const NOTHING: PersonSearch = { people: null, single: false, saleNumber: null, byCpf: false, impossible: false };
const IMPOSSIBLE: PersonSearch = { ...NOTHING, impossible: true };

/**
 * O cadastro que vale para a linha `o`: o principal, quando ela é um cadastro repetido. Escrito com `CASE` porque, com o RLS, o
 * PostgreSQL não usa o índice de `patients` numa condição com `coalesce`: cada dose leria o cadastro inteiro.
 */
export const mainPatientId = (id: Sql, duplicateOfId: Sql): Sql =>
  sql`CASE WHEN ${duplicateOfId} IS NULL THEN ${id} ELSE ${duplicateOfId} END`;

/**
 * A busca da Central: nome (com ou sem acento, em qualquer ordem), código da pessoa, número da venda ou CPF completo. O CPF
 * só vale para quem lê o cadastro, e a comparação é pelo índice cego: o número nunca vai ao banco nem ao log.
 */
export function parseSearch(raw: string, cpfIndex: ((cpf: string) => Uint8Array<ArrayBuffer>) | null): PersonSearch {
  const text = raw.trim();
  if (!text) return NOTHING;
  const code = /^[0-9a-f]{8}$/i.test(text) ? sql`right(replace(p.id::text, '-', ''), 8) = ${text.toLowerCase()}` : null;
  if (/^[\d\s./-]+$/.test(text)) {
    const digits = onlyDigits(text);
    if (digits.length === 11 && isValidCpf(digits)) {
      if (!cpfIndex) return IMPOSSIBLE;
      return { ...NOTHING, byCpf: true, single: true, people: sql`p.cpf_index = ${cpfIndex(digits)}` };
    }
    if (digits.length === 0 || digits.length > 9) return IMPOSSIBLE;
    return { ...NOTHING, saleNumber: Number(digits), single: true, people: code };
  }
  // Com algarismo é código, e não nome: a normalização tiraria os números, e a letra que sobra acharia quase todo mundo.
  if (code && /\d/.test(text)) return { ...NOTHING, single: true, people: code };
  const terms = normalizePersonName(text).split(' ').filter(Boolean);
  const byName = terms.length
    ? joinSql(
        terms.map((t) => sql`p.search_name LIKE ${`%${t}%`}`),
        ' AND ',
      )
    : null;
  if (code) return { ...NOTHING, people: byName ? sql`(${code} OR (${byName}))` : code };
  return byName ? { ...NOTHING, people: byName } : IMPOSSIBLE;
}

/**
 * A página e as contagens leem o mesmo instante. A busca de pessoas também soma no contador de quem procura: com o retrato
 * fixo, duas buscas seguidas da mesma pessoa brigariam pelo contador, e a segunda daria erro.
 */
export const lookupIsolation = (search: PersonSearch): 'ReadCommitted' | 'RepeatableRead' =>
  search.people ? 'ReadCommitted' : 'RepeatableRead';

/** As pessoas que passam na condição e os cadastros repetidos já unidos a elas (as doses antigas ficam no cadastro de origem). */
const peopleFound = (match: Sql): Sql => sql`
  SELECT x.id FROM patients x WHERE EXISTS (
    SELECT 1 FROM patients p WHERE p.id IN (x.id, x.duplicate_of_id) AND ${match})`;

/**
 * O mesmo, perguntado para a pessoa de cada linha da lista. O nome pode achar a rede inteira, e o PostgreSQL não sabe disso: com
 * o RLS ele não usa a estatística do `LIKE`, supõe uma ou duas pessoas e compara todas com todas. Com 20 mil cadastros, eram
 * 9 segundos. Uma subconsulta com agregação não vira junção: lê só o cadastro da linha, pela chave. `person` entra por uma
 * tabela derivada, a primeira: a lista de fora pode chamar os pacientes de `p` ou de `x`, como aqui dentro.
 */
const personMatches = (person: Sql, match: Sql): Sql => sql`(
  SELECT bool_or(${match}) FROM (SELECT ${person} AS id) who
    JOIN patients x ON x.id = who.id JOIN patients p ON p.id IN (x.id, x.duplicate_of_id))`;

/** A condição da busca sobre a pessoa e, quando houver, o número da venda. Nula: sem busca. */
export function searchFilter(search: PersonSearch, person: Sql, saleNumber: Sql | null): Sql | null {
  if (search.impossible) return sql`false`;
  const parts: Sql[] = [];
  if (search.people) {
    parts.push(
      search.single ? sql`${person} IN (${peopleFound(search.people)})` : personMatches(person, search.people),
    );
  }
  if (search.saleNumber !== null) {
    parts.push(saleNumber ? sql`${saleNumber} = ${search.saleNumber}` : sql`false`);
  }
  return parts.length ? sql`(${joinSql(parts, ' OR ')})` : null;
}

/** O trecho do lote, sem diferenciar maiúsculas e sem caracteres com sentido especial. */
export const containsText = (column: Sql, text: string): Sql => sql`strpos(upper(${column}), upper(${text})) > 0`;
