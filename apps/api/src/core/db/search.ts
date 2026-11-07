/**
 * Escapa os curingas do LIKE/ILIKE (`%`, `_`) e o caractere de escape padrão (`\`).
 *
 * O filtro `contains` do Prisma monta `ILIKE '%' || valor || '%'` SEM escapar o valor: sem isto,
 * buscar "100%" ou "a_b" casaria com qualquer texto (M01 3.4). Use sempre com `contains`,
 * `startsWith` e `endsWith`.
 */
export const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (char) => `\\${char}`);

/** Filtro de texto livre: `contains` sem diferenciar maiúsculas, com os curingas escapados. */
export const ilike = (value: string) => ({ contains: escapeLike(value), mode: 'insensitive' as const });
