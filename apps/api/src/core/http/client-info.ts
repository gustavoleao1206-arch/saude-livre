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
  const lower = value.toLowerCase();
  const ip = lower.startsWith('::ffff:') && isIP(lower.slice(7)) === 4 ? lower.slice(7) : value;
  return isIP(ip) === 0 ? null : ip;
}

/**
 * Os 8 grupos de 16 bits de um IPv6 (`::` expandido, IPv4 embutido convertido, zona `%eth0`
 * descartada); `null` se não for IPv6.
 */
export function expandIpv6(value: string): number[] | null {
  let address = value.split('%', 1)[0] ?? '';
  if (isIP(address) !== 6) return null;
  const lastColon = address.lastIndexOf(':');
  const tail = address.slice(lastColon + 1);
  if (tail.includes('.')) {
    const [a = 0, b = 0, c = 0, d = 0] = tail.split('.').map(Number);
    address = `${address.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', rest] = address.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = rest === undefined || rest === '' ? [] : rest.split(':');
  const fill = rest === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array<string>(fill).fill('0'), ...right].map((group) => parseInt(group, 16));
  return groups.length === 8 && groups.every((group) => group >= 0 && group <= 0xffff) ? groups : null;
}

/**
 * IP parcial para exibição e auditoria: IPv4 `177.12.x.x`; IPv6 com os dois primeiros grupos do
 * endereço EXPANDIDO (`2804:14c:x:x`; `::1` → `0:0:x:x`).
 */
export function ipHint(ip: string | null | undefined): string | null {
  const normalized = normalizeIp(ip);
  if (!normalized) return null;
  if (isIP(normalized) === 4) {
    const [a, b] = normalized.split('.');
    return `${a}.${b}.x.x`;
  }
  const groups = expandIpv6(normalized);
  if (!groups) return null;
  return `${groups[0]!.toString(16)}:${groups[1]!.toString(16)}:x:x`;
}

/** Chave de limites e bloqueios por IP quando o IP não é conhecido. */
export const UNKNOWN_IP_KEY = 'desconhecido';

/**
 * "Origem" de limites e bloqueios por IP: IPv4 inteiro; IPv6 agrupado pelo prefixo /64. Um
 * provedor entrega ao cliente pelo menos um /64 inteiro e o cliente escolhe livremente os 64 bits
 * finais — contar cada IPv6 separadamente daria a um único cliente 2^64 "IPs" para contornar os
 * limites.
 */
export function ipRateKey(ip: string | null | undefined): string {
  const normalized = normalizeIp(ip);
  if (!normalized) return UNKNOWN_IP_KEY;
  if (isIP(normalized) === 4) return normalized;
  const groups = expandIpv6(normalized);
  if (!groups) return UNKNOWN_IP_KEY;
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`;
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
