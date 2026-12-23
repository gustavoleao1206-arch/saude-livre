// ARQUIVO SENSÍVEL (integração): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Middlewares do openapi-fetch compartilhados pelos clientes do navegador e do servidor.
import { CSRF_HEADER, CSRF_HEADER_VALUE } from "@sl/contracts";
import type { Middleware } from "openapi-fetch";
import { ProblemError, problemFromCode, toProblemError } from "./problem";
import { sessionRedirectFor } from "./session-redirect";

/**
 * Cabeçalho CSRF em TODA requisição: obrigatório nos métodos que alteram estado e, desde o M02 (3.5),
 * também nas leituras de paciente com efeito (abrir um cadastro grava quem abriu e conta no limite).
 * Mesma origem: um cabeçalho próprio no GET não provoca preflight.
 */
export const csrfMiddleware: Middleware = {
  onRequest({ request }) {
    request.headers.set(CSRF_HEADER, CSRF_HEADER_VALUE);
    return request;
  },
};

/** Corpo de erro (JSON do Problem, ou nada se não for JSON). */
export async function readErrorBody(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "");
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export interface ProblemMiddlewareOptions {
  /** Navegação ao receber erro de sessão; omitido = sem redirecionamento (ex.: servidor). */
  readonly navigate?: (href: string) => void;
  /** Caminho atual, para não recarregar a própria tela do passo. */
  readonly currentPath?: () => string;
}

/** Respostas de erro viram `ProblemError`; erros de sessão levam ao login ou ao passo pendente. */
export function problemMiddleware(options: ProblemMiddlewareOptions = {}): Middleware {
  return {
    async onResponse({ response }) {
      if (response.ok) return undefined;
      const error = toProblemError(await readErrorBody(response), response.status);
      const target = sessionRedirectFor(error.code);
      // Compara só o caminho: `/login?expirada=1` vale como a própria tela de login.
      if (target && options.navigate && options.currentPath?.() !== target.split("?")[0]) options.navigate(target);
      throw error;
    },
    onError({ error }) {
      return error instanceof ProblemError ? error : new ProblemError(problemFromCode("internal_error"));
    },
  };
}

/**
 * Rotas que trocam o token de uma sessão JÁ aberta (`SessionService.rotate`, na API). O token anterior deixa de valer
 * na hora, sem tolerância.
 */
const TOKEN_ROTATIONS: ReadonlySet<string> = new Set([
  "PUT /api/v1/me/active-unit",
  "PUT /api/v1/me/password",
  "POST /api/v1/auth/mfa/enroll/confirm",
]);
const STALE_WRITE_DETAIL = "Sua sessão foi atualizada durante o envio. Nada foi gravado: tente de novo.";

/**
 * O 401 `auth.unauthenticated` fala do token que o pedido LEVOU, que pode ser o de antes de uma troca (unidade ativa,
 * senha, MFA): o pedido já estava no ar, e o navegador já tem o token novo. Só o cookie ATUAL diz se a sessão acabou:
 * - leitura (GET): espera a troca em andamento nesta aba, se houver, e refaz o pedido UMA vez com o cookie atual. A
 *   segunda resposta vale: se também recusar, o `problemMiddleware` leva ao login, como sempre;
 * - gravação: NUNCA é refeita (sem o `X-Unit-Id`, valeria para a unidade nova). A recusa é do SessionGuard, antes de
 *   qualquer efeito. Confere a sessão com GET /me: se ela vale, o chamador recebe o erro, com o aviso de que nada foi
 *   gravado, e a página fica; se não, segue para o login.
 * `auth.session_expired` e `auth.tenant_suspended` são o fim da sessão dito pela API: não passam por aqui.
 */
export function currentSessionMiddleware(): Middleware {
  /** Trocas no ar nesta aba: a promessa cumpre quando a resposta (ou a falha) da troca chega. */
  const rotations = new Map<string, { readonly answered: Promise<void>; readonly resolve: () => void }>();
  const settle = (id: string) => {
    rotations.get(id)?.resolve();
    rotations.delete(id);
  };
  return {
    onRequest({ request, schemaPath, id }) {
      if (!TOKEN_ROTATIONS.has(`${request.method} ${schemaPath}`)) return undefined;
      let resolve = () => {};
      const answered = new Promise<void>((done) => (resolve = done));
      rotations.set(id, { answered, resolve });
      return undefined;
    },
    async onResponse({ request, response, options, id }) {
      // Com a resposta aqui, o navegador já guardou o cookie dela. Antes da espera abaixo: a troca não espera por si.
      settle(id);
      if (response.status !== 401) return undefined;
      const code = ((await readErrorBody(response.clone())) as { code?: unknown } | undefined)?.code;
      if (code !== "auth.unauthenticated") return undefined;
      await Promise.all([...rotations.values()].map(({ answered }) => answered));

      if (request.method === "GET") {
        try {
          return await options.fetch(request);
        } catch {
          // Sem rede não dá para concluir que a sessão acabou: é erro de rede, e o próximo pedido decide.
          throw new ProblemError(problemFromCode("internal_error"));
        }
      }
      const me = new Request(new URL("/api/v1/me", request.url), {
        credentials: request.credentials,
        headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE },
      });
      const alive = await options.fetch(me).then(
        (current) => current.ok,
        () => false,
      );
      if (!alive) return undefined;
      throw new ProblemError(problemFromCode("auth.unauthenticated", { detail: STALE_WRITE_DETAIL }));
    },
    onError({ id }) {
      settle(id);
      return undefined;
    },
  };
}

/** Depois disso, o reenvio de um corpo igual é uma operação nova (o servidor guarda a chave por 24 h). */
export const INTENT_TTL_MS = 10 * 60_000;
const IDEMPOTENCY_HEADER = "Idempotency-Key";

/**
 * A `Idempotency-Key` vale pela INTENÇÃO, não pelo clique (revisão da 4a, D2/S9): o reenvio do MESMO
 * método, rota e corpo, sem resposta definitiva, sai com a mesma chave. Assim, a resposta perdida
 * (rede caiu, tempo esgotado, erro 5xx) e o "clicar de novo" não lançam o pagamento duas vezes: o
 * servidor devolve o resultado da primeira execução.
 * - Resposta definitiva (2xx, ou 4xx que não seja `conflict.idempotency`): a intenção termina e o
 *   próximo envio igual é uma operação nova (dois recebimentos iguais de propósito, um depois do outro);
 * - a chave só é reaproveitada por `INTENT_TTL_MS` e só nas requisições que já a mandam (as fachadas
 *   decidem quais rotas a exigem).
 */
export function intentKeyMiddleware(now: () => number = () => Date.now()): Middleware {
  const intents = new Map<string, { key: string; at: number }>();
  const inFlight = new Map<string, string>();
  return {
    async onRequest({ request, id }) {
      const sent = request.headers.get(IDEMPOTENCY_HEADER);
      if (!sent) return undefined;
      // O corpo é lido uma vez e a requisição é refeita com o TEXTO: com `clone()`, o navegador passaria
      // a enviar o corpo como fluxo (upload em streaming), que nem todo navegador aceita.
      const body = await request.text();
      const intent = `${request.method} ${new URL(request.url).pathname} ${body}`;
      const previous = intents.get(intent);
      const headers = new Headers(request.headers);
      if (previous && now() - previous.at < INTENT_TTL_MS) {
        headers.set(IDEMPOTENCY_HEADER, previous.key);
      } else {
        intents.set(intent, { key: sent, at: now() });
      }
      inFlight.set(id, intent);
      return new Request(request, { headers, body: body === "" ? null : body });
    },
    async onResponse({ response, id }) {
      const intent = inFlight.get(id);
      inFlight.delete(id);
      if (!intent) return undefined;
      if (response.ok) {
        intents.delete(intent);
      } else if (response.status < 500 && response.status !== 408 && response.status !== 429) {
        const code = ((await readErrorBody(response.clone())) as { code?: unknown } | undefined)?.code;
        if (code !== "conflict.idempotency") intents.delete(intent);
      }
      return undefined;
    },
    onError({ id }) {
      // Sem resposta (rede): a intenção continua, e o reenvio igual usa a mesma chave.
      inFlight.delete(id);
      return undefined;
    },
  };
}
