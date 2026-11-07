import { isIP } from 'node:net';
import type { Request } from 'express';

/** Dados do cliente gravados em sessões e eventos de auditoria. */
export interface ClientInfo {
  /** IP completo (só vai para `sessions.ip`; a auditoria grava `ipHint`). */
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly requestId: string | null;
}

const USER_AGENT_MAX = 512;
const REQUEST_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex -- intencional: remover caracteres de controle
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

/** IP normalizado (IPv4 mapeado em IPv6 vira IPv4); valor inválido vira `null`. */
export function normalizeIp(value: string | undefined | null): string | null {
  if (!value) return null;
  const ip = value.startsWith('::ffff:') && isIP(value.slice(7)) === 4 ? value.slice(7) : value;
  return isIP(ip) === 0 ? null : ip;
}

/**
 * IP parcial para exibição e auditoria: IPv4 `177.12.x.x`; IPv6 com os dois primeiros grupos
 * (`2804:14c:x:x`).
 */
export function ipHint(ip: string | null | undefined): string | null {
  const normalized = normalizeIp(ip);
  if (!normalized) return null;
  if (isIP(normalized) === 4) {
    const [a, b] = normalized.split('.');
    return `${a}.${b}.x.x`;
  }
  const groups = normalized.split(':').filter((g) => g !== '');
  return `${groups[0] ?? '0'}:${groups[1] ?? '0'}:x:x`;
}

/** User-Agent sem caracteres de controle e com no máximo 512 caracteres (limite do banco). */
export function cleanUserAgent(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(CONTROL_CHARS, '').trim().slice(0, USER_AGENT_MAX);
  return clean === '' ? null : clean;
}

export function clientInfo(req: Request): ClientInfo {
  const id = (req as { id?: unknown }).id;
  return {
    ip: normalizeIp(req.ip),
    userAgent: cleanUserAgent(req.headers['user-agent']),
    requestId: typeof id === 'string' && REQUEST_ID_RE.test(id) ? id : null,
  };
}
