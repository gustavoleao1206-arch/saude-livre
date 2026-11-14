/**
 * Leitura segura dos erros do Prisma 7 com o adaptador `pg` (sem depender da classe do erro,
 * que fica no cliente gerado): o código do Prisma (`P2002`...), o SQLSTATE original do Postgres
 * e o nome da restrição violada. Nunca devolve valores de linha (a mensagem do driver pode
 * trazê-los em `detail`).
 */

interface DriverCause {
  readonly originalCode?: unknown;
  readonly originalMessage?: unknown;
  readonly code?: unknown;
  readonly constraint?: unknown;
}

function causeOf(error: unknown): DriverCause | undefined {
  const meta = (error as { meta?: { driverAdapterError?: { cause?: DriverCause } } } | null)?.meta;
  return meta?.driverAdapterError?.cause;
}

/** SQLSTATE do Postgres (ex.: `23505` único, `23503`/`23001` FK, `23514` CHECK/gatilho). */
export function sqlStateOf(error: unknown): string | undefined {
  const cause = causeOf(error);
  const code = cause?.originalCode ?? cause?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Nome da restrição violada (só o nome; extraído da mensagem do Postgres ou de `meta.target`). */
export function violatedConstraintOf(error: unknown): string | undefined {
  const cause = causeOf(error);
  if (typeof cause?.constraint === 'string') return cause.constraint;
  const message = typeof cause?.originalMessage === 'string' ? cause.originalMessage : '';
  const match = /constraint "([^"]+)"/.exec(message);
  if (match?.[1]) return match[1];
  const target = (error as { meta?: { target?: unknown } } | null)?.meta?.target;
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) return target.join(',');
  return undefined;
}

/** Violação de unicidade (P2002 / 23505), opcionalmente de uma restrição específica. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code !== 'P2002' && sqlStateOf(error) !== '23505') return false;
  return constraint === undefined || violatedConstraintOf(error) === constraint;
}

/** Violação de chave estrangeira (registro ainda referenciado ou referência inexistente). */
export function isForeignKeyViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  const state = sqlStateOf(error);
  return code === 'P2003' || state === '23503' || state === '23001';
}

/** Violação de CHECK ou recusa de gatilho com `ERRCODE = 'check_violation'`. */
export function isCheckViolation(error: unknown): boolean {
  return sqlStateOf(error) === '23514';
}

/**
 * Código estável que as funções e gatilhos do banco põem no INÍCIO da mensagem (M03/M04: "stock_…:
 * texto"). O adaptador do driver não repassa o CONSTRAINT do RAISE; a mensagem sim.
 */
export function databaseCodeOf(error: unknown): string | undefined {
  const cause = causeOf(error);
  const message = typeof cause?.originalMessage === 'string' ? cause.originalMessage : '';
  return /^([a-z][a-z0-9_]*):/.exec(message)?.[1];
}
