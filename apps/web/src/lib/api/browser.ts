// ARQUIVO SENSÍVEL (integração): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Cliente tipado da API para Client Components. Usa a MESMA origem do frontend
// (/api/* é repassado pelo Next à API), então cookies de sessão seguem first-party.
// - CSRF (ADR-0005): `x-sl-requested-with: fetch` em POST/PUT/PATCH/DELETE;
// - erro HTTP → `ProblemError` (catálogo PROBLEM_CODES); falha de rede → `internal_error`;
// - `Idempotency-Key` pela intenção: o reenvio igual sem resposta definitiva repete a chave;
// - sessão recusada (`auth.unauthenticated`, `auth.session_expired`, `auth.tenant_suspended` ou passo
//   pendente do login) leva à tela correspondente (M01 3.5). O chamador ainda recebe o `ProblemError`;
// - `auth.unauthenticated` só leva ao login depois de conferido com o cookie ATUAL: o pedido recusado pode ter
//   saído antes da troca do token (unidade ativa, senha, MFA).
import type { paths } from "@sl/contracts/openapi";
import createClient from "openapi-fetch";
import {
  csrfMiddleware,
  currentSessionMiddleware,
  intentKeyMiddleware,
  problemMiddleware,
  type ProblemMiddlewareOptions,
} from "./middleware";

export interface BrowserApiOptions extends ProblemMiddlewareOptions {
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
}

export function createBrowserApi(options: BrowserApiOptions = {}) {
  const client = createClient<paths>({
    baseUrl: options.baseUrl ?? "",
    credentials: "same-origin",
    // Resolvido a cada chamada (permite trocar o fetch global nos testes).
    fetch: options.fetch ?? ((input: Request) => globalThis.fetch(input)),
  });
  // As respostas passam na ordem inversa: a chave da intenção, a conferência da sessão atual (que pode trocar a
  // resposta pela do pedido refeito) e só então o Problem, que decide a ida ao login.
  client.use(csrfMiddleware, problemMiddleware(options), currentSessionMiddleware(), intentKeyMiddleware());
  return client;
}

const inBrowser = typeof window !== "undefined";

export const browserApi = createBrowserApi({
  // No navegador, a própria origem (equivale a caminho relativo); no servidor não há chamadas.
  baseUrl: inBrowser ? window.location.origin : "",
  navigate: inBrowser ? (href) => window.location.assign(href) : undefined,
  currentPath: inBrowser ? () => window.location.pathname : undefined,
});
