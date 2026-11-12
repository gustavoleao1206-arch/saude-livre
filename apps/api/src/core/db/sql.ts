import { Prisma } from '../../generated/prisma/client.js';

/**
 * Fragmentos de SQL parametrizados para consultas cruas dos módulos (`tx.$queryRaw`), sem expor o
 * cliente do Prisma (regra de lint): os valores sempre viram parâmetros, nunca texto da consulta.
 */
export type Sql = Prisma.Sql;
export const sql = (strings: readonly string[], ...values: unknown[]): Sql => Prisma.sql(strings, ...values);
export const joinSql = (parts: readonly Sql[], separator: string): Sql => Prisma.join(parts, separator);
