import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { type TenantScope, TenantContextError, toTenantScope } from './tenant-context.js';

/** Cliente de transação entregue ao trabalho de tenant (mesma API do PrismaClient, sem $transaction). */
export type TenantTransactionClient = Prisma.TransactionClient;

export interface TenantTransactionOptions {
  isolationLevel?: Prisma.TransactionIsolationLevel;
  /** Espera máxima por uma conexão do pool (ms). */
  maxWait?: number;
  /** Duração máxima da transação (ms). */
  timeout?: number;
}

interface ActiveTransaction {
  readonly client: PrismaClient;
  readonly tenantId: string;
  readonly tx: TenantTransactionClient;
}

const activeTransaction = new AsyncLocalStorage<ActiveTransaction>();

/**
 * ÚNICO caminho de acesso às tabelas de tenant (ADR-0004).
 *
 * Abre uma transação interativa, define `app.tenant_id` e `app.user_id` com
 * `set_config(..., true)` (equivale a SET LOCAL: valem só nesta transação e voltam ao
 * normal no COMMIT/ROLLBACK, inclusive na conexão devolvida ao pool) e executa `fn`.
 * As políticas RLS filtram tudo por `app.tenant_id`; sem ele, nada é visível.
 *
 * Chamadas aninhadas para o mesmo cliente e tenant reaproveitam a transação aberta;
 * aninhar um tenant diferente é erro de programação.
 */
export async function runInTenantTransaction<T>(
  client: PrismaClient,
  scope: TenantScope | Parameters<typeof toTenantScope>[0],
  fn: (tx: TenantTransactionClient) => Promise<T>,
  options: TenantTransactionOptions = {},
): Promise<T> {
  const checked = toTenantScope(scope);
  const current = activeTransaction.getStore();
  if (current && current.client === client) {
    if (current.tenantId !== checked.tenantId) {
      throw new TenantContextError('Transação de outro tenant já está aberta neste contexto');
    }
    return fn(current.tx);
  }
  return client.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${checked.tenantId}, true),
                                  set_config('app.user_id', ${checked.userId ?? ''}, true)`;
      return activeTransaction.run({ client, tenantId: checked.tenantId, tx }, () => fn(tx));
    },
    { maxWait: options.maxWait ?? 5_000, timeout: options.timeout ?? 15_000, isolationLevel: options.isolationLevel },
  );
}
