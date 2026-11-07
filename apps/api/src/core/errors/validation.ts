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

/** O que `canonicalUuids` lê da definição interna de um esquema do Zod 4 (`schema._zod.def`). */
interface SchemaDef {
  readonly type?: string;
  readonly format?: string;
  readonly shape?: Readonly<Record<string, unknown>>;
  readonly element?: unknown;
  readonly innerType?: unknown;
  readonly out?: unknown;
}

const defOf = (schema: unknown): SchemaDef | undefined =>
  (schema as { _zod?: { def?: SchemaDef } } | null | undefined)?._zod?.def;

/** Invólucros que entregam o valor do esquema interno (`.optional()`, `.nullable()`, `.default()`...). */
const WRAPPERS = new Set(['optional', 'nullable', 'default', 'prefault', 'nonoptional', 'readonly', 'catch']);

/**
 * UUIDs da entrada já validada na forma canônica (minúsculas), guiado pelo esquema: só os campos
 * declarados como UUID (`z.uuid()`) mudam; texto livre que pareça um UUID fica como veio.
 *
 * O Postgres compara `uuid` sem diferenciar maiúsculas, mas a API compara ids como texto (regra
 * da própria conta, último administrador, vínculos repetidos, unidade do `X-Unit-Id`) e grava ids
 * como texto na auditoria: sem a forma canônica, `/users/<PRÓPRIO-ID-EM-MAIÚSCULAS>` contornaria
 * a regra 3.6.3. Percorre objetos, arrays, invólucros e o lado de saída dos pipes
 * (`z.preprocess`); a saída de um `.transform()` é arbitrária e fica intacta.
 */
export function canonicalUuids(schema: unknown, value: unknown): unknown {
  const def = defOf(schema);
  if (!def || value === null || value === undefined) return value;
  if (def.type === 'string') return def.format === 'uuid' && typeof value === 'string' ? value.toLowerCase() : value;
  if (def.type !== undefined && WRAPPERS.has(def.type)) return canonicalUuids(def.innerType, value);
  if (def.type === 'pipe') return canonicalUuids(def.out, value);
  if (def.type === 'array')
    return Array.isArray(value) ? value.map((item) => canonicalUuids(def.element, item)) : value;
  if (def.type === 'object' && def.shape && typeof value === 'object' && !Array.isArray(value)) {
    const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const [key, field] of Object.entries(def.shape)) {
      if (Object.hasOwn(out, key)) out[key] = canonicalUuids(field, out[key]);
    }
    return out;
  }
  return value;
}

/**
 * Pipe global de validação: os esquemas dos contratos (`@Body({ schema })`, `@Query({ schema })`,
 * `@Param('id', { schema })`) e erros no formato `Problem` (`validation_failed`). Em parâmetros
 * nomeados (ex.: `:id`), o caminho do erro começa pelo nome do parâmetro. Os UUIDs do valor
 * validado saem em minúsculas (`canonicalUuids`).
 */
export class ContractValidationPipe extends StandardSchemaValidationPipe {
  constructor() {
    super({ exceptionFactory: (issues) => new SchemaIssuesError(issues) });
  }

  override async transform<T = unknown>(value: T, metadata: ArgumentMetadata): Promise<T> {
    try {
      const valid = await super.transform(value, metadata);
      const schema = (metadata as { schema?: unknown }).schema;
      return schema && metadata.type !== 'custom' ? (canonicalUuids(schema, valid) as T) : valid;
    } catch (error) {
      if (error instanceof SchemaIssuesError) {
        const named = (metadata.type === 'param' || metadata.type === 'query') && typeof metadata.data === 'string';
        throw validationProblem(error.issues, named ? metadata.data : undefined);
      }
      throw error;
    }
  }
}
