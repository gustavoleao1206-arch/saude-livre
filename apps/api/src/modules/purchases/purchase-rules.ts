import {
  canApplyPurchaseAction,
  PURCHASE_ORDER_ACTIONS,
  type PurchaseOrderAction,
  type PurchaseOrderStatus,
} from '@sl/contracts';
import { effectivePermissions } from '../../core/access/effective-permissions.js';
import type { AccessGrant, AccessibleUnit } from '../../core/auth/request-auth.js';

/** Unidades da sessão em que o usuário tem a permissão (vínculo da unidade ou de rede, M01 3.6.1). */
export function unitsWith(grants: readonly AccessGrant[], units: readonly AccessibleUnit[], code: string): string[] {
  return units.filter((u) => effectivePermissions(grants, u.id).includes(code as never)).map((u) => u.id);
}

export const hasAt = (grants: readonly AccessGrant[], unitId: string, code: string): boolean =>
  effectivePermissions(grants, unitId).includes(code as never);

/**
 * Alçada do usuário numa unidade (decisão 4): entre os vínculos que valem ali (da unidade ou de
 * rede) e dão `purchases.approve`, vale o MAIOR limite; uma alçada sem limite vence todas. Sem
 * alçada configurada em nenhum desses papéis, o usuário não aprova.
 */
export type ApprovalLimit = { kind: 'none' } | { kind: 'unlimited' } | { kind: 'max'; cents: bigint };

export function approvalLimitAt(
  grants: readonly AccessGrant[],
  unitId: string,
  limits: ReadonlyMap<string, bigint | null>,
): ApprovalLimit {
  let best: bigint | null = null;
  let configured = false;
  for (const grant of grants) {
    if (grant.unitId !== null && grant.unitId !== unitId) continue;
    if (!grant.permissions.includes('purchases.approve')) continue;
    if (!limits.has(grant.roleId)) continue;
    configured = true;
    const value = limits.get(grant.roleId) ?? null;
    if (value === null) return { kind: 'unlimited' };
    if (best === null || value > best) best = value;
  }
  if (!configured || best === null) return { kind: 'none' };
  return { kind: 'max', cents: best };
}

export const withinLimit = (limit: ApprovalLimit, totalCents: bigint): boolean =>
  limit.kind === 'unlimited' || (limit.kind === 'max' && totalCents <= limit.cents);

/** Quem criou, editou (lista que só cresce) ou submeteu o pedido não aprova (2.4.4). */
export const isAuthor = (
  order: { createdBy: string; submittedBy: string | null; editorIds: readonly string[] },
  userId: string,
): boolean => order.createdBy === userId || order.submittedBy === userId || order.editorIds.includes(userId);

export type ApprovalBlock = 'author' | 'over_limit' | 'no_limit_configured' | 'no_permission';

export interface ViewerContext {
  readonly userId: string;
  readonly canWrite: boolean;
  readonly canApprove: boolean;
  readonly limit: ApprovalLimit;
}

/** Por que o usuário não aprova este pedido submetido (nulo se aprova ou se não está submetido). */
export function approvalBlock(
  order: { status: PurchaseOrderStatus; createdBy: string; submittedBy: string | null; editorIds: readonly string[] },
  totalCents: bigint,
  viewer: ViewerContext,
): ApprovalBlock | null {
  if (order.status !== 'submitted') return null;
  if (!viewer.canApprove) return 'no_permission';
  if (isAuthor(order, viewer.userId)) return 'author';
  if (viewer.limit.kind === 'none') return 'no_limit_configured';
  if (!withinLimit(viewer.limit, totalCents)) return 'over_limit';
  return null;
}

/** Ações que o usuário pode fazer agora (tabela de transições + permissões + aprovação). */
export function allowedActions(
  order: { status: PurchaseOrderStatus; createdBy: string; submittedBy: string | null; editorIds: readonly string[] },
  totalCents: bigint,
  viewer: ViewerContext,
): PurchaseOrderAction[] {
  return PURCHASE_ORDER_ACTIONS.filter((action) => {
    if (!canApplyPurchaseAction(order.status, action)) return false;
    if (action === 'approve') return viewer.canApprove && approvalBlock(order, totalCents, viewer) === null;
    if (action === 'reject') return viewer.canApprove && !isAuthor(order, viewer.userId);
    return viewer.canWrite;
  });
}

/**
 * Pedido fracionado (2.4.4): para quem vai aprovar um pedido submetido dentro da sua alçada, avisa
 * quando a soma dos pedidos do mesmo fornecedor e unidade nos últimos 30 dias passa dela.
 */
export function splitOrderWarning(
  status: PurchaseOrderStatus,
  totalCents: bigint,
  windowSumCents: bigint,
  limit: ApprovalLimit,
): boolean {
  return status === 'submitted' && limit.kind === 'max' && totalCents <= limit.cents && windowSumCents > limit.cents;
}

/** Início do dia `date` (AAAA-MM-DD) no fuso `timezone`, como instante UTC. */
export function startOfDayIn(timezone: string, date: string): Date {
  const utcMidnight = new Date(`${date}T00:00:00Z`);
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longOffset' })
    .formatToParts(utcMidnight)
    .find((p) => p.type === 'timeZoneName')?.value;
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(offset ?? '');
  if (!match) return utcMidnight;
  const minutes = (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '-' ? -1 : 1);
  return new Date(utcMidnight.getTime() - minutes * 60_000);
}
