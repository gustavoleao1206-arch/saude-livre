// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (integração). O Codex pode IMPORTAR, não editar.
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
