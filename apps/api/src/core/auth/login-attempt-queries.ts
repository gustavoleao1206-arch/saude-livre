import type { TenantTransactionClient } from '../tenancy/tenant-transaction.js';

/** Cliente que executa SQL: uma transação (de tenant ou não) ou o Prisma. */
type SqlClient = Pick<TenantTransactionClient, '$executeRaw' | '$queryRaw'>;

/*
 * Consultas a `login_attempts` por CONTA (`user_id`), sem o HMAC das chaves — usadas pela API
 * (nova senha provisória, painel) e pelo `admin:recover`, que não tem o `SESSION_PEPPER` à mão.
 * A tabela é global (sem RLS): o id vem sempre de um usuário já lido na transação do tenant.
 */

/**
 * Apaga TODOS os contadores de login de uma conta (bloqueios por origem e a contagem por e-mail):
 * nova senha provisória e `admin:recover`. Na transação dada, para valer junto com a operação.
 */
export function clearLoginAttemptsOf(client: SqlClient, userId: string): Promise<number> {
  return client.$executeRaw`DELETE FROM login_attempts WHERE user_id = ${userId}::uuid`;
}

/** Fim do bloqueio por origem mais longo ainda vigente, por conta (painel e `admin:recover`). */
export async function originLocksOf(
  client: SqlClient,
  userIds: readonly string[],
  now: Date,
): Promise<Map<string, Date>> {
  if (userIds.length === 0) return new Map();
  const rows = await client.$queryRaw<{ user_id: string; locked_until: Date }[]>`
    SELECT user_id::text AS user_id, max(locked_until) AS locked_until FROM login_attempts
    WHERE user_id = ANY(${[...userIds]}::uuid[]) AND locked_until > ${now}
    GROUP BY user_id`;
  return new Map(rows.map((row) => [row.user_id, row.locked_until]));
}
