import type { RequestAuth } from '../auth/request-auth.js';
import type { ClientInfo } from '../http/client-info.js';
import type { AuditEntry } from './audit.service.js';

/**
 * Campos comuns de um evento de auditoria feito pelo operador da requisição: tenant, autor,
 * sessão, cliente e a unidade da requisição (com o nome, sem nova consulta).
 */
export function actorOf(
  auth: RequestAuth,
  client: ClientInfo,
): Pick<AuditEntry, 'tenantId' | 'actorUserId' | 'actorSessionId' | 'unitId' | 'unitName' | 'client' | 'outcome'> {
  const unitId = auth.requestUnitId ?? auth.activeUnitId;
  return {
    tenantId: auth.session.tenantId,
    outcome: 'success',
    actorUserId: auth.user.id,
    actorSessionId: auth.session.id,
    unitId,
    unitName: auth.units.find((u) => u.id === unitId)?.name ?? null,
    client,
  };
}

/** Só os campos que mudaram, como `{ before, after }` (nulo se nada mudou). */
export function diffFields<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
): { before: Partial<T>; after: Partial<T> } | null {
  const changedBefore: Partial<T> = {};
  const changedAfter: Partial<T> = {};
  for (const key of Object.keys(after) as (keyof T)[]) {
    const value = after[key];
    if (value === undefined || value === before[key]) continue;
    changedBefore[key] = before[key];
    changedAfter[key] = value;
  }
  return Object.keys(changedAfter).length === 0 ? null : { before: changedBefore, after: changedAfter };
}
