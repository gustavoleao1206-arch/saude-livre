// ARQUIVO SENSÍVEL (integração): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Cliente tipado da API para Server Components / Route Handlers.
// Os tipos vêm do OpenAPI gerado em @sl/contracts (pnpm contracts:openapi).
// - Repassa à API interna SOMENTE os cookies da própria API (sessão e dispositivo confiável) da
//   requisição atual; nenhum outro cookie do navegador sai do servidor.
// - Repassa o IP confiável do cliente (X-Forwarded-For já normalizado pelo proxy.ts, ver
//   forwarding.ts) e o User-Agent do navegador: sem isso a API veria todas as chamadas do servidor
//   como um único cliente (o próprio web), com `user-agent: node`.
// - Cookie, IP e navegador só são anexados no último passo, depois de conferir que o destino é a
//   API_INTERNAL_URL (origem e prefixo /api/): nem um `baseUrl` por chamada nem um middleware os
//   levam a outro host.
// - Erros HTTP viram `ProblemError` (sem redirecionar: quem decide é o chamador, ex.: o layout).
import type { paths } from "@sl/contracts/openapi";
import { cookies, headers } from "next/headers";
import createClient from "openapi-fetch";
import { problemMiddleware } from "./middleware";
import { apiCookieNames } from "./cookies";
import { FORWARDED_FOR, forwardedClientIp } from "./forwarding";

/** Endereço interno da API (não exposto ao navegador). Sem prefixo NEXT_PUBLIC_ de propósito. */
export function apiInternalUrl(value = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:3333"): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("API_INTERNAL_URL inválida");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("API_INTERNAL_URL deve ser http(s)");
  if (url.username || url.password) throw new Error("API_INTERNAL_URL não pode conter credenciais");
  return url;
}

/** O que a requisição do navegador leva para a API quando a chamada sai do servidor do web. */
export interface ForwardedRequest {
  /** Cabeçalho Cookie só com os cookies da API (`apiCookieHeader`). */
  readonly cookie: string;
  /** IP confiável do cliente (`forwardedClientIp`). */
  readonly clientIp?: string | null;
  /** User-Agent do navegador. */
  readonly userAgent?: string | null;
}

/** `fetch` que só fala com a API interna e só então anexa cookie, IP do cliente e navegador. */
export function apiOnlyFetch(api: URL, forwarded: ForwardedRequest, baseFetch: typeof fetch = globalThis.fetch) {
  return (request: Request): Promise<Response> => {
    const target = new URL(request.url);
    if (target.origin !== api.origin || !target.pathname.startsWith("/api/")) {
      return Promise.reject(new Error("Requisição recusada: destino fora da API interna"));
    }
    const headers = new Headers(request.headers);
    for (const name of ["cookie", FORWARDED_FOR, "forwarded", "x-real-ip"]) headers.delete(name);
    if (forwarded.cookie) headers.set("cookie", forwarded.cookie);
    if (forwarded.clientIp) headers.set(FORWARDED_FOR, forwarded.clientIp);
    if (forwarded.userAgent) headers.set("user-agent", forwarded.userAgent);
    return baseFetch(new Request(request, { headers }), { cache: "no-store" });
  };
}

/** Cabeçalho Cookie só com os cookies da API presentes na requisição. */
export function apiCookieHeader(read: (name: string) => string | undefined, production?: boolean): string {
  const names = apiCookieNames(production);
  return [names.session, names.trustedDevice, names.loginChoice]
    .map((name) => [name, read(name)] as const)
    .filter((entry): entry is readonly [string, string] => typeof entry[1] === "string" && entry[1] !== "")
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

export async function serverApi() {
  const api = apiInternalUrl();
  const [store, incoming] = await Promise.all([cookies(), headers()]);
  const forwarded: ForwardedRequest = {
    cookie: apiCookieHeader((name) => store.get(name)?.value),
    clientIp: forwardedClientIp(incoming),
    userAgent: incoming.get("user-agent"),
  };
  const client = createClient<paths>({
    baseUrl: api.origin,
    cache: "no-store",
    fetch: apiOnlyFetch(api, forwarded),
  });
  client.use(problemMiddleware());
  return client;
}
