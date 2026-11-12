import { HttpException } from '@nestjs/common';
import { type PatientDuplicateCandidate, type Problem, type ProblemCode, problemCodeInfo } from '@sl/contracts';

export interface ProblemFieldError {
  readonly path: string;
  readonly message: string;
}

export interface ProblemOptions {
  /** Complemento específico (ex.: quando a conta libera). Nunca dados internos. */
  readonly detail?: string;
  /** Erros por campo; sem eles, códigos com `field` no catálogo preenchem o campo padrão. */
  readonly errors?: readonly ProblemFieldError[];
  /** Em `auth.rate_limited` e `auth.account_locked` (também vai no cabeçalho Retry-After). */
  readonly retryAfterSeconds?: number;
  /** Status HTTP diferente do catálogo (só para mapear exceções genéricas do framework). */
  readonly status?: number;
  /** (M02) O cadastro que já tem o identificador (`patient.*_duplicate`). */
  readonly existingId?: string;
  /** (M02) Candidatos de `patient.possible_duplicate` (só nome exibido, nascimento, máscara e unidade). */
  readonly duplicates?: readonly PatientDuplicateCandidate[];
}

/**
 * Erro de negócio com código do catálogo `PROBLEM_CODES` (@sl/contracts). O filtro global
 * converte em `application/problem+json` (RFC 9457) com a mensagem pt-BR do catálogo em `title`.
 */
export class ProblemException extends HttpException {
  readonly code: ProblemCode;
  readonly detail: string | undefined;
  readonly errors: readonly ProblemFieldError[] | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly existingId: string | undefined;
  readonly duplicates: readonly PatientDuplicateCandidate[] | undefined;

  constructor(code: ProblemCode, options: ProblemOptions = {}) {
    const info = problemCodeInfo(code);
    super(info.message, options.status ?? info.status);
    this.code = code;
    this.detail = options.detail;
    this.errors = options.errors;
    this.retryAfterSeconds =
      options.retryAfterSeconds === undefined ? undefined : Math.max(0, Math.ceil(options.retryAfterSeconds));
    this.existingId = options.existingId;
    this.duplicates = options.duplicates;
  }

  toProblem(): Problem {
    const info = problemCodeInfo(this.code);
    const fallbackErrors = 'field' in info ? [{ path: info.field, message: info.message }] : undefined;
    const errors = this.errors ?? fallbackErrors;
    return {
      type: 'about:blank',
      title: info.message,
      status: this.getStatus(),
      code: this.code,
      ...(this.detail === undefined ? {} : { detail: this.detail }),
      ...(this.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: this.retryAfterSeconds }),
      ...(errors === undefined || errors.length === 0 ? {} : { errors: errors.map((e) => ({ ...e })) }),
      ...(this.existingId === undefined ? {} : { existingId: this.existingId }),
      ...(this.duplicates === undefined ? {} : { duplicates: this.duplicates.map((d) => ({ ...d })) }),
    };
  }
}
