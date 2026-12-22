import { type Sql, sql } from '../../core/tenancy/sql.js';

/** Sem acento e em minúscula: a mesma conta no texto digitado e na coluna (o banco não tem a extensão `unaccent`). */
export const plainText = (value: string): string =>
  value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

const ACCENTED = 'áàâãäéèêëíìîïóòôõöúùûüçñ';
const PLAIN = 'aaaaaeeeeiiiiooooouuuucn';

/** A coluna no mesmo formato de `plainText`. Nula vira vazio. */
export const plainSql = (column: Sql): Sql =>
  sql`translate(lower(coalesce(${column}, '')), ${ACCENTED}::text, ${PLAIN}::text)`;
