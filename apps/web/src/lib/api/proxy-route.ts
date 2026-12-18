// ARQUIVO SENSÍVEL (integração/segurança): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Repasse /api/* do navegador para a API interna (src/app/api/[...path]/route.ts). Substitui o
// rewrite do next.config (ADR-0005, revisão da C-04a): o rewrite do Next repassava o
// X-Forwarded-For escrito pelo navegador sem alterar e não informava o IP de quem conectou, então a
// API via todo mundo como o próprio web (limites por IP de toda a rede num balde só) ou aceitava um
// IP forjado. Aqui:
// - o X-Forwarded-For enviado à API é SÓ o IP confiável normalizado pelo proxy.ts (forwarding.ts);
//   os demais X-Forwarded-*, Forwarded e X-Real-IP do navegador são descartados;
// - X-Request-Id do navegador também é descartado (revisão final do M01, S4): o identificador vai
//   para os logs e para a auditoria e é sempre gerado pela API;
// - só os cookies da própria API seguem (sessão e dispositivo confiável), como no serverApi;
// - Origin, Sec-Fetch-*, o cabeçalho CSRF e o User-Agent seguem intactos (a API decide o CSRF);
// - respostas voltam como vieram (status, corpo, Set-Cookie), sem cabeçalhos de conexão;
// - API fora do ar → 502 com o Problem `internal_error` (o cliente do navegador mostra a mensagem).
import type { NextRequest } from "next/server";
import { FORWARDED_FOR, forwardedClientIp } from "./forwarding";
import { problemFromCode } from "./problem";
import { apiCookieHeader, apiInternalUrl } from "./server";

/**
 * Espera máxima pelo INÍCIO da resposta da API (status e cabeçalhos), o mesmo limite do rewrite que este repasse
 * substitui. O corpo segue sem limite próprio: um download grande (a exportação da rede, ADR-0027) leva mais que isso
 * numa conexão lenta, e para quando o navegador desiste (o sinal da requisição).
 */
const UPSTREAM_TIMEOUT_MS = 30_000;

const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];
/** Cabeçalhos do navegador (ou do próprio Next) que não seguem para a API. */
const DROPPED_REQUEST_HEADERS = new Set([
  ...HOP_BY_HOP,
  "host",
  "cookie",
  "content-length",
  "accept-encoding",
  "forwarded",
  "x-real-ip",
  "x-request-id",
  "x-nonce",
  "content-security-policy",
  "rsc",
  "purpose",
]);
const DROPPED_REQUEST_PREFIXES = ["x-forwarded-", "x-middleware-", "x-invoke-", "next-"];
/** O corpo chega já decodificado pelo fetch: tamanho e codificação originais não valem mais. */
const DROPPED_RESPONSE_HEADERS = new Set([...HOP_BY_HOP, "content-encoding", "content-length", "set-cookie"]);
const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

function forwardedHeaders(request: NextRequest): Headers {
  const headers = new Headers();
  request.headers.forEach((value, name) => {
    if (DROPPED_REQUEST_HEADERS.has(name) || DROPPED_REQUEST_PREFIXES.some((prefix) => name.startsWith(prefix))) return;
    headers.set(name, value);
  });
  const cookie = apiCookieHeader((name) => request.cookies.get(name)?.value);
  if (cookie) headers.set("cookie", cookie);
  const ip = forwardedClientIp(request.headers);
  if (ip) headers.set(FORWARDED_FOR, ip);
  // Sem compressão no trecho interno: a resposta é repassada byte a byte.
  headers.set("accept-encoding", "identity");
  return headers;
}

function responseHeaders(upstream: Response): Headers {
  const headers = new Headers();
  upstream.headers.forEach((value, name) => {
    if (!DROPPED_RESPONSE_HEADERS.has(name)) headers.set(name, value);
  });
  // Um Set-Cookie por cookie (o forEach não os separa de forma confiável).
  for (const cookie of upstream.headers.getSetCookie()) headers.append("set-cookie", cookie);
  return headers;
}

function unavailable(): Response {
  const problem = problemFromCode("internal_error", { status: 502 });
  return Response.json(problem, {
    status: 502,
    headers: { "content-type": "application/problem+json", "cache-control": "no-store" },
  });
}

/** Repassa a requisição /api/* à API interna (route handler de todos os métodos). */
export async function forwardToApi(
  request: NextRequest,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Response> {
  const incoming = new URL(request.url);
  if (!incoming.pathname.startsWith("/api/"))
    return Response.json(problemFromCode("resource.not_found"), { status: 404 });
  const api = apiInternalUrl();
  const target = new URL(`${incoming.pathname}${incoming.search}`, api.origin);
  const method = request.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();

  let upstream: Response;
  const headersTimeout = new AbortController();
  const timer = setTimeout(() => headersTimeout.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    upstream = await fetchImpl(target, {
      method,
      headers: forwardedHeaders(request),
      body: body && body.byteLength > 0 ? body : undefined,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, headersTimeout.signal]),
    });
  } catch {
    return unavailable();
  } finally {
    clearTimeout(timer);
  }
  const nullBody = method === "HEAD" || NULL_BODY_STATUS.has(upstream.status);
  return new Response(nullBody ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders(upstream),
  });
}
