import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID_RE.test(value);

/**
 * Escopo de tenant da requisição (ou do comando) em andamento.
 * O tenant vem SEMPRE do servidor: da sessão validada (C-02) ou de uma consulta de login
 * (AuthLookupService). Nunca de cabeçalho, corpo ou URL enviados pelo cliente.
 */
export interface TenantScope {
  readonly tenantId: string;
  /** Usuário autenticado (nulo em comandos locais e antes do login). */
  readonly userId: string | null;
  /** Unidade ativa já validada contra os vínculos do usuário. */
  readonly unitId: string | null;
  readonly requestId: string | null;
}

export class TenantContextError extends Error {
  override readonly name = 'TenantContextError';
}

const storage = new AsyncLocalStorage<TenantScope>();

/** Valida e congela o escopo (ids precisam ser UUID: vão para o banco via set_config). */
export function toTenantScope(input: {
  tenantId: string;
  userId?: string | null;
  unitId?: string | null;
  requestId?: string | null;
}): TenantScope {
  if (!isUuid(input.tenantId)) throw new TenantContextError('tenantId inválido no contexto de tenant');
  const userId = input.userId ?? null;
  const unitId = input.unitId ?? null;
  if (userId !== null && !isUuid(userId)) throw new TenantContextError('userId inválido no contexto de tenant');
  if (unitId !== null && !isUuid(unitId)) throw new TenantContextError('unitId inválido no contexto de tenant');
  return Object.freeze({ tenantId: input.tenantId, userId, unitId, requestId: input.requestId ?? null });
}

/**
 * Contexto de tenant por requisição (AsyncLocalStorage). O SessionGuard (C-02) abre o contexto
 * com `run()` depois de validar a sessão; serviços leem com `require()`.
 */
@Injectable()
export class TenantContext {
  /** Executa `fn` com o escopo informado (substitui qualquer escopo externo). */
  run<T>(scope: Parameters<typeof toTenantScope>[0], fn: () => T): T {
    return storage.run(toTenantScope(scope), fn);
  }

  /** Escopo atual ou `undefined` fora de um contexto de tenant. */
  get(): TenantScope | undefined {
    return storage.getStore();
  }

  /** Escopo atual; falha se não houver contexto (erro de programação, nunca do cliente). */
  require(): TenantScope {
    const scope = storage.getStore();
    if (!scope) throw new TenantContextError('Acesso a dados de tenant fora de um contexto de tenant');
    return scope;
  }
}
