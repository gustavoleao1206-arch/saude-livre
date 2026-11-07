// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (integração). O Codex pode IMPORTAR, não editar.
//
// Cliente tipado da API para Server Components / Route Handlers.
// Os tipos vêm do OpenAPI gerado em @sl/contracts (pnpm contracts:openapi).
// - Repassa à API interna SOMENTE os cookies da própria API (sessão e dispositivo confiável) da
//   requisição atual; nenhum outro cookie do navegador sai do servidor.
// - O cookie só é anexado no último passo, depois de conferir que o destino é a API_INTERNAL_URL
//   (origem e prefixo /api/): nem um `baseUrl` por chamada nem um middleware o levam a outro host.
// - Erros HTTP viram `ProblemError` (sem redirecionar: quem decide é o chamador, ex.: o layout).
import type { paths } from "@sl/contracts/openapi";
import { cookies } from "next/headers";
import createClient from "openapi-fetch";
import { problemMiddleware } from "./middleware";
import { apiCookieNames } from "./cookies";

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

/** `fetch` que só fala com a API interna e só então anexa o cabeçalho Cookie. */
export function apiOnlyFetch(api: URL, cookieHeader: string, baseFetch: typeof fetch = globalThis.fetch) {
  return (request: Request): Promise<Response> => {
    const target = new URL(request.url);
    if (target.origin !== api.origin || !target.pathname.startsWith("/api/")) {
      return Promise.reject(new Error("Requisição recusada: destino fora da API interna"));
    }
    const headers = new Headers(request.headers);
    headers.delete("cookie");
    if (cookieHeader) headers.set("cookie", cookieHeader);
    return baseFetch(new Request(request, { headers }), { cache: "no-store" });
  };
}

/** Cabeçalho Cookie só com os cookies da API presentes na requisição. */
export function apiCookieHeader(read: (name: string) => string | undefined, production?: boolean): string {
  const names = apiCookieNames(production);
  return [names.session, names.trustedDevice]
    .map((name) => [name, read(name)] as const)
    .filter((entry): entry is readonly [string, string] => typeof entry[1] === "string" && entry[1] !== "")
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

export async function serverApi() {
  const api = apiInternalUrl();
  const store = await cookies();
  const cookieHeader = apiCookieHeader((name) => store.get(name)?.value);
  const client = createClient<paths>({
    baseUrl: api.origin,
    cache: "no-store",
    fetch: apiOnlyFetch(api, cookieHeader),
  });
  client.use(problemMiddleware());
  return client;
}
