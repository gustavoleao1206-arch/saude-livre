import { ProblemException } from '../errors/problem.exception.js';
import { isUuid } from '../tenancy/tenant-context.js';

/**
 * Cursores opacos (base64url de um JSON `[tipo, ...valores]`) da paginação por chave
 * (keyset), M01 4: `?cursor=&limit=` → `{ items, nextCursor }`.
 *
 * - Listas ordenadas por nome (CNPJs, unidades, usuários): o cursor guarda só o `id` do último
 *   item; a API relê a chave de ordenação (nome, id) desse registro no banco. Nomes não entram no
 *   cursor (cabem no limite de 512 caracteres do contrato e não expõem dados na URL).
 * - Auditoria: guarda `occurred_at` com microssegundos (texto do Postgres) e o `id` — a página
 *   seguinte é exata mesmo para eventos no mesmo milissegundo, e o livro-razão é imutável.
 *
 * Cursor malformado, de outro tipo ou de registro inexistente → `validation_failed` em `cursor`.
 */
export type CursorKind = 'id' | 'audit';

const INVALID = 'Cursor inválido';
/** `occurred_at` em UTC como o Postgres formata (`to_char(... 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`). */
const MICRO_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

export const invalidCursor = (): ProblemException =>
  new ProblemException('validation_failed', { errors: [{ path: 'cursor', message: INVALID }] });

export function encodeCursor(kind: CursorKind, values: readonly string[]): string {
  return Buffer.from(JSON.stringify([kind, ...values]), 'utf8').toString('base64url');
}

function decode(cursor: string, kind: CursorKind, arity: number): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (!Array.isArray(parsed) || parsed.length !== arity + 1 || parsed[0] !== kind) throw invalidCursor();
  const values = parsed.slice(1);
  if (!values.every((v): v is string => typeof v === 'string')) throw invalidCursor();
  return values;
}

/** Cursor de lista ordenada por nome: o `id` do último item da página anterior. */
export function decodeIdCursor(cursor: string): string {
  const [id] = decode(cursor, 'id', 1);
  if (!isUuid(id)) throw invalidCursor();
  return id;
}

/** Cursor da auditoria: `occurred_at` (microssegundos, UTC) e `id` do último evento. */
export function decodeAuditCursor(cursor: string): { occurredAt: string; id: string } {
  const [occurredAt, id] = decode(cursor, 'audit', 2);
  if (!occurredAt || !MICRO_ISO.test(occurredAt) || Number.isNaN(Date.parse(occurredAt)) || !isUuid(id)) {
    throw invalidCursor();
  }
  return { occurredAt, id };
}

/**
 * Corta a página: a consulta busca `limit + 1` linhas; se veio a linha extra, há próxima página
 * e o cursor aponta para o último item devolvido.
 */
export function pageFrom<T>(
  rows: readonly T[],
  limit: number,
  cursorOf: (last: T) => string,
): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last !== undefined ? cursorOf(last) : null };
}
