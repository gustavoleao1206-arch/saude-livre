// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (integração). O Codex pode IMPORTAR, não editar.
//
// Erro padronizado da API (RFC 9457 + catálogo PROBLEM_CODES de @sl/contracts).
// As camadas de dados (src/features/<módulo>/data.ts) lançam ProblemError; as telas usam
// problemMessage() para o texto e problemFieldErrors() para marcar campos do formulário.
import { type Problem, type ProblemCode, problemCodeInfo, ProblemSchema } from "@sl/contracts";

export class ProblemError extends Error {
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.detail ?? problem.title);
    this.name = "ProblemError";
    this.problem = problem;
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

/** Texto para exibir ao usuário (pt-BR), a partir do catálogo. */
export function problemMessage(error: unknown): string {
  if (error instanceof ProblemError) {
    return error.problem.detail ?? problemCodeInfo(error.problem.code).message;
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
