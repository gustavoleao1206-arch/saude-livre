import { type ArgumentMetadata, StandardSchemaValidationPipe } from '@nestjs/common';
import { type ProblemFieldError, ProblemException } from './problem.exception.js';

/** Issue do Standard Schema (mesma forma de `StandardSchemaV1.Issue`). */
export interface SchemaIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
}

/** Caminho com pontos, igual a `issue.path.join('.')` do Zod (ex.: `memberships.0.unitId`). */
export function issuePath(issue: SchemaIssue, prefix?: string): string {
  const segments = (issue.path ?? []).map((segment) =>
    String(typeof segment === 'object' && segment !== null ? segment.key : segment),
  );
  return [prefix, ...segments].filter((s): s is string => s !== undefined && s !== '').join('.');
}

export function issuesToFieldErrors(issues: readonly SchemaIssue[], prefix?: string): ProblemFieldError[] {
  return issues.map((issue) => ({ path: issuePath(issue, prefix), message: issue.message }));
}

/** `validation_failed` (400) com `errors[].path` em pontos. */
export function validationProblem(issues: readonly SchemaIssue[], prefix?: string): ProblemException {
  return new ProblemException('validation_failed', { errors: issuesToFieldErrors(issues, prefix) });
}

/** Erro intermediário: guarda as issues até o pipe saber de qual parâmetro elas vieram. */
class SchemaIssuesError extends Error {
  constructor(readonly issues: readonly SchemaIssue[]) {
    super('validation_failed');
  }
}

/**
 * Pipe global de validação: os esquemas dos contratos (`@Body({ schema })`, `@Query({ schema })`,
 * `@Param('id', { schema })`) e erros no formato `Problem` (`validation_failed`). Em parâmetros
 * nomeados (ex.: `:id`), o caminho do erro começa pelo nome do parâmetro.
 */
export class ContractValidationPipe extends StandardSchemaValidationPipe {
  constructor() {
    super({ exceptionFactory: (issues) => new SchemaIssuesError(issues) });
  }

  override async transform<T = unknown>(value: T, metadata: ArgumentMetadata): Promise<T> {
    try {
      return await super.transform(value, metadata);
    } catch (error) {
      if (error instanceof SchemaIssuesError) {
        const named = (metadata.type === 'param' || metadata.type === 'query') && typeof metadata.data === 'string';
        throw validationProblem(error.issues, named ? metadata.data : undefined);
      }
      throw error;
    }
  }
}
