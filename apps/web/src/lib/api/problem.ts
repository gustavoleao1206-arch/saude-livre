// ARQUIVO SENSÍVEL (integração): toda mudança pede revisão de segurança (CLAUDE.md, seção 2).
//
// Erro padronizado da API (RFC 9457 + catálogo PROBLEM_CODES de @sl/contracts).
// As camadas de dados (src/features/<módulo>/data.ts) lançam ProblemError; as telas usam
// problemMessage() para o texto e problemFieldErrors() para marcar campos do formulário.
import { type Problem, type ProblemCode, problemCodeInfo, ProblemSchema } from "@sl/contracts";

export class ProblemError extends Error {
  readonly problem: Problem;
  /** Quando a resposta chegou (ms): base do horário de liberação de `retryAfterSeconds`. */
  readonly receivedAt: number;

  constructor(problem: Problem, receivedAt = Date.now()) {
    super(problem.detail ?? problem.title);
    this.name = "ProblemError";
    this.problem = problem;
    this.receivedAt = receivedAt;
  }

  get code(): ProblemCode {
    return this.problem.code;
  }

  get status(): number {
    return this.problem.status;
  }
}

/** Monta um Problem a partir de um código do catálogo (útil em mocks e testes). */
export function problemFromCode(code: ProblemCode, extra: Partial<Omit<Problem, "code" | "title">> = {}): Problem {
  const info = problemCodeInfo(code);
  return { type: "about:blank", title: info.message, status: info.status, code, ...extra };
}

/** Converte um corpo de resposta desconhecido em ProblemError (ou erro genérico). */
export function toProblemError(body: unknown, status: number): ProblemError {
  const parsed = ProblemSchema.safeParse(body);
  if (parsed.success) return new ProblemError(parsed.data);
  return new ProblemError(problemFromCode(status === 404 ? "resource.not_found" : "internal_error", { status }));
}

/** Quando um bloqueio temporário termina (`retryAfterSeconds` contado da chegada da resposta). */
export function problemRetryAt(error: ProblemError): Date | null {
  const seconds = error.problem.retryAfterSeconds;
  return seconds === undefined || seconds <= 0 ? null : new Date(error.receivedAt + seconds * 1000);
}

const clock = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

/**
 * Texto para exibir ao usuário (pt-BR), a partir do catálogo.
 *
 * `auth.account_locked`: título do catálogo + horário de liberação (no relógio de quem usa). O
 * `detail` da API ("Tente novamente em cerca de N minutos") é ignorado: a contagem regressiva
 * quem mostra é a tela, a partir de `retryAfterSeconds` — uma só contagem.
 */
export function problemMessage(error: unknown): string {
  if (error instanceof ProblemError) {
    const catalog = problemCodeInfo(error.problem.code).message;
    if (error.problem.code === "auth.account_locked") {
      const at = problemRetryAt(error);
      // Arredonda para o minuto seguinte: nunca anuncia um horário em que ainda estaria bloqueado.
      return at ? `${catalog} Liberação às ${clock.format(Math.ceil(at.getTime() / 60_000) * 60_000)}.` : catalog;
    }
    return error.problem.detail ?? catalog;
  }
  return problemCodeInfo("internal_error").message;
}

/**
 * Erros por campo (`errors[].path` com pontos), prontos para `form.setError(path, { message })`.
 * Sem `errors[]`, o campo padrão do catálogo (`PROBLEM_CODES[].field`) recebe a mensagem. Com
 * `errors[]`, vale só o que a API apontou: o campo do catálogo é o caso típico do código, não o
 * desta resposta (ex.: `access.cannot_grant_permission` aponta `memberships` no catálogo, mas no
 * `PATCH /roles` a API responde em `permissions`).
 */
export function problemFieldErrors(error: unknown): Array<{ path: string; message: string }> {
  if (!(error instanceof ProblemError)) return [];
  const fieldErrors = [...(error.problem.errors ?? [])];
  const info = problemCodeInfo(error.problem.code);
  const field = "field" in info ? info.field : undefined;
  if (field && fieldErrors.length === 0) fieldErrors.push({ path: field, message: problemMessage(error) });
  return fieldErrors;
}
