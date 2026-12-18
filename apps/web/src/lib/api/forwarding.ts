// ARQUIVO SENSÍVEL (segurança/integração): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// IP do cliente na topologia  proxy de borda (Traefik/Coolify) → web (Next) → API.
// Todo o tráfego chega à API vindo do web, e a API identifica o cliente por `req.ip` (limites por
// IP, `sessions.ip`, `ipHint` da auditoria e de "Sessões ativas"). Então o web informa à API o IP
// de quem conectou — e só ele:
// - `WEB_TRUSTED_PROXY_HOPS`: quantos proxies confiáveis existem NA FRENTE do web. 0 (padrão) =
//   acesso direto; 1 = um proxy de borda que ACRESCENTA o IP do cliente ao X-Forwarded-For (o
//   comportamento do Traefik). O IP confiável é a entrada de número `hops` contada da direita; o
//   que estiver à esquerda dela foi escrito pelo próprio cliente e é descartado. Com `hops` > 0 o
//   web NÃO pode ser alcançável sem passar pela borda.
// - Com 0, o proxy.ts apaga o X-Forwarded-For recebido e o servidor do Next o preenche com o
//   endereço do socket (`x-forwarded-for ??= socket.remoteAddress`, em next/dist/server/base-server).
// - X-Real-IP e Forwarded nunca seguem adiante.
// O proxy.ts (que roda em TODAS as requisições: páginas, prefetch e /api/*) deixa um único IP no
// X-Forwarded-For; o /api/* (src/app/api/[...path]/route.ts) e o serverApi só repassam esse valor.
// A API, por sua vez, precisa confiar só no salto do web (TRUST_PROXY) — ver README, "IP do cliente".
import { isIP } from "node:net";

export const FORWARDED_FOR = "x-forwarded-for";
/** Cabeçalhos de IP que o cliente pode forjar e que nunca seguem para a API. */
const SPOOFABLE_IP_HEADERS = ["forwarded", "x-real-ip"] as const;
const MAX_HOPS = 10;

/** Quantidade de proxies confiáveis na frente do web (`WEB_TRUSTED_PROXY_HOPS`, padrão 0). */
export function trustedProxyHops(value = process.env.WEB_TRUSTED_PROXY_HOPS): number {
  if (value === undefined || value.trim() === "") return 0;
  const hops = Number(value);
  if (!Number.isInteger(hops) || hops < 0 || hops > MAX_HOPS) {
    throw new Error(`WEB_TRUSTED_PROXY_HOPS deve ser um inteiro de 0 a ${MAX_HOPS}`);
  }
  return hops;
}

/** IP sem espaços; IPv4 mapeado em IPv6 vira IPv4; qualquer outra coisa (porta, nome) vira `null`. */
export function normalizeIp(value: string | null | undefined): string | null {
  const ip = value?.trim() ?? "";
  const unmapped = ip.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  return isIP(unmapped) === 0 ? null : unmapped;
}

/**
 * IP confiável do cliente a partir do X-Forwarded-For que chegou ao web, ou `null` quando ele deve
 * vir do socket (acesso direto) ou quando o cabeçalho não tem as entradas que a borda grava.
 */
export function trustedClientIp(forwardedFor: string | null, hops: number): string | null {
  if (hops === 0 || !forwardedFor) return null;
  const entries = forwardedFor
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length < hops) return null;
  return normalizeIp(entries[entries.length - hops]);
}

/**
 * Cabeçalhos da requisição com o X-Forwarded-For reduzido ao IP confiável (ou removido, para o
 * Next gravar o do socket) e sem os outros cabeçalhos de IP. Usado pelo proxy.ts.
 */
export function withTrustedClientIp(headers: Headers, hops = trustedProxyHops()): Headers {
  const result = new Headers(headers);
  const ip = trustedClientIp(headers.get(FORWARDED_FOR), hops);
  for (const name of SPOOFABLE_IP_HEADERS) result.delete(name);
  result.delete(FORWARDED_FOR);
  if (ip) result.set(FORWARDED_FOR, ip);
  return result;
}

/**
 * IP a repassar à API: o X-Forwarded-For já normalizado pelo proxy.ts (um único IP). Lista ou valor
 * inválido = a requisição não passou pela normalização, e nada é repassado.
 */
export function forwardedClientIp(headers: { get(name: string): string | null }): string | null {
  const value = headers.get(FORWARDED_FOR);
  if (!value || value.includes(",")) return null;
  return normalizeIp(value);
}
