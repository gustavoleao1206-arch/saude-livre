import { describe, expect, it } from 'vitest';
import type { AccessGrant } from '../../core/auth/request-auth.js';
import { allowedActions, approvalBlock, approvalLimitAt, splitOrderWarning, startOfDayIn } from './purchase-rules.js';

const grant = (roleId: string, unitId: string | null, permissions: string[]): AccessGrant => ({
  membershipId: `m-${roleId}`,
  roleId,
  roleName: roleId,
  roleScope: unitId === null ? 'network' : 'unit',
  unitId,
  permissions,
});
const APPROVE = ['purchases.read', 'purchases.write', 'purchases.approve'];

describe('regras de compras (M03 2.4.4)', () => {
  it('alçada: vale o maior limite dos papéis que valem na unidade; sem limite vence; sem linha não aprova', () => {
    const grants = [
      grant('gerente', 'u1', APPROVE),
      grant('outro', 'u2', APPROVE),
      grant('auditor', null, ['purchases.read']),
    ];
    const limits = new Map<string, bigint | null>([
      ['gerente', 2_000_000n],
      ['outro', 9_000_000n],
    ]);
    expect(approvalLimitAt(grants, 'u1', limits)).toEqual({ kind: 'max', cents: 2_000_000n });
    expect(
      approvalLimitAt([...grants, grant('fin', null, APPROVE)], 'u1', new Map([...limits, ['fin', null]])),
    ).toEqual({
      kind: 'unlimited',
    });
    expect(approvalLimitAt(grants, 'u3', limits)).toEqual({ kind: 'none' });
    expect(approvalLimitAt([grant('sem', 'u1', APPROVE)], 'u1', limits)).toEqual({ kind: 'none' });
  });

  it('bloqueio da aprovação na ordem: permissão, autor, sem alçada, acima da alçada', () => {
    const order = { status: 'submitted' as const, createdBy: 'a', submittedBy: 'b', editorIds: ['c'] };
    const viewer = (userId: string, limit: Parameters<typeof approvalBlock>[2]['limit'], canApprove = true) => ({
      userId,
      canWrite: true,
      canApprove,
      limit,
    });
    expect(approvalBlock(order, 100n, viewer('x', { kind: 'unlimited' }, false))).toBe('no_permission');
    for (const author of ['a', 'b', 'c'])
      expect(approvalBlock(order, 100n, viewer(author, { kind: 'unlimited' }))).toBe('author');
    expect(approvalBlock(order, 100n, viewer('x', { kind: 'none' }))).toBe('no_limit_configured');
    expect(approvalBlock(order, 100n, viewer('x', { kind: 'max', cents: 99n }))).toBe('over_limit');
    expect(approvalBlock(order, 99n, viewer('x', { kind: 'max', cents: 99n }))).toBeNull();
    expect(allowedActions(order, 99n, viewer('x', { kind: 'max', cents: 99n }))).toEqual([
      'approve',
      'reject',
      'cancel',
    ]);
    expect(allowedActions(order, 100n, viewer('b', { kind: 'unlimited' }))).toEqual(['cancel']);
    expect(allowedActions({ ...order, status: 'draft' }, 1n, viewer('x', { kind: 'none' }))).toEqual([
      'submit',
      'cancel',
    ]);
  });

  it('pedido fracionado só para quem aprova dentro da alçada e a soma passa dela', () => {
    const limit = { kind: 'max' as const, cents: 30_000n };
    expect(splitOrderWarning('submitted', 26_972n, 53_944n, limit)).toBe(true);
    expect(splitOrderWarning('submitted', 26_972n, 26_972n, limit)).toBe(false);
    expect(splitOrderWarning('submitted', 40_000n, 80_000n, limit)).toBe(false);
    expect(splitOrderWarning('approved', 26_972n, 53_944n, limit)).toBe(false);
    expect(splitOrderWarning('submitted', 1n, 99_999n, { kind: 'unlimited' })).toBe(false);
  });

  it('início do dia no fuso da unidade', () => {
    expect(startOfDayIn('America/Maceio', '2026-11-12').toISOString()).toBe('2026-11-12T03:00:00.000Z');
    expect(startOfDayIn('America/Noronha', '2026-11-12').toISOString()).toBe('2026-11-12T02:00:00.000Z');
    expect(startOfDayIn('America/Manaus', '2026-11-12').toISOString()).toBe('2026-11-12T04:00:00.000Z');
  });
});
