import { Injectable } from '@nestjs/common';
import {
  type CashCloseKind,
  type CashExpense,
  type CashExpenseCreateRequestSchema,
  type CashIncome,
  type CashIncomeCreateRequestSchema,
  type CashReversalDecisionRequestSchema,
  type CashReversalListQuerySchema,
  type CashReversalRequest,
  type CashReversalRequestCreateSchema,
  type CashReversalRequestPage,
  type CashReversalStatus,
  type CashReversalTarget,
  type CashOpeningReviewRequestSchema,
  type CashOptions,
  type CashSession,
  type CashSessionCurrent,
  type CashSessionDecisionRequestSchema,
  type CashSessionForceCloseRequestSchema,
  type CashSessionListQuerySchema,
  type CashSessionMine,
  type CashSessionOpenRequestSchema,
  type CashSessionPage,
  type CashSessionReport,
  type CashSessionStatus,
  type CashSessionSubmitRequestSchema,
  type CashTransfer,
  type CashTransferCreateRequestSchema,
  type CashTransferKind,
  type CashTransferListQuerySchema,
  type CashTransferPage,
  type CashTransferReceiveRequestSchema,
  centsToMoney,
  DEFAULT_CASH_EXPENSE_LIMIT,
  DEFAULT_CASH_INCOME_LIMIT,
  DEFAULT_CASH_TOLERANCE,
  moneyToCents,
  type PaymentMethod,
  SALE_INCOME_CATEGORY_KEYS,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import { ClockService } from '../../core/clock/clock.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import {
  CATEGORY_RULE_SELECT,
  expenseCategoryRefusal,
  fixedAssetCategories,
} from '../finance/finance-category-rules.js';
import { balanceOf, postFinance } from '../finance/finance-ledger.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';

export type CashSessionOpenInput = z.output<typeof CashSessionOpenRequestSchema>;
export type CashOpeningReviewInput = z.output<typeof CashOpeningReviewRequestSchema>;
export type CashTransferCreateInput = z.output<typeof CashTransferCreateRequestSchema>;
export type CashTransferReceiveInput = z.output<typeof CashTransferReceiveRequestSchema>;
export type CashExpenseCreateInput = z.output<typeof CashExpenseCreateRequestSchema>;
export type CashSessionSubmitInput = z.output<typeof CashSessionSubmitRequestSchema>;
export type CashSessionDecisionInput = z.output<typeof CashSessionDecisionRequestSchema>;
export type CashSessionForceCloseInput = z.output<typeof CashSessionForceCloseRequestSchema>;
export type CashSessionListQueryParsed = z.output<typeof CashSessionListQuerySchema>;
export type CashTransferListQueryParsed = z.output<typeof CashTransferListQuerySchema>;
export type CashIncomeCreateInput = z.output<typeof CashIncomeCreateRequestSchema>;
export type CashReversalCreateInput = z.output<typeof CashReversalRequestCreateSchema>;
export type CashReversalDecisionInput = z.output<typeof CashReversalDecisionRequestSchema>;
export type CashReversalListQueryParsed = z.output<typeof CashReversalListQuerySchema>;

type SessionRow = Prisma.CashSessionGetPayload<object>;
type TransferRow = Prisma.FinanceTransferGetPayload<object>;
type ReversalRow = Prisma.CashReversalRequestGetPayload<object>;
/** Despesa e receita extra têm a mesma forma (valor, categoria, descrição e comprovante). */
interface EntryRow {
  id: string;
  unitId: string;
  amount: Prisma.Decimal;
  categoryId: string;
  description: string;
  documentNumber: string;
  recordedAt: Date;
  recordedBy: string;
}

const SALE_KEYS = new Set<string>(SALE_INCOME_CATEGORY_KEYS);
/** Categoria de venda (ou filha dela): a receita extra não a aceita (decisão 36). */
const isSaleCategory = (c: { systemKey: string | null; parent: { systemKey: string | null } | null }): boolean =>
  SALE_KEYS.has(c.systemKey ?? '') || SALE_KEYS.has(c.parent?.systemKey ?? '');

/** Fechamento forçado: sem movimento há 2 horas (decisão 20). */
const IDLE_FOR_FORCED_CLOSE_MS = 2 * 3_600_000;
const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

const money = (value: { toFixed(digits: number): string } | null | undefined): string | null =>
  value === null || value === undefined ? null : value.toFixed(2);
const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

/** Dia de hoje no fuso da unidade, pelo relógio do BANCO (o mesmo da `finance_post`). */
export async function unitToday(tx: TenantTransactionClient, unitId: string): Promise<Date> {
  const [row] = await tx.$queryRaw<{ d: Date }[]>`
    SELECT (now() AT TIME ZONE u.timezone)::date AS d FROM units u WHERE u.id = ${unitId}::uuid`;
  if (!row) throw new ProblemException('resource.not_found');
  return row.d;
}

/** Tolerância e limite da despesa da unidade (padrões das decisões 6 e 19). */
async function unitCashSettings(tx: TenantTransactionClient, unitId: string) {
  const row = await tx.financeUnitSettings.findFirst({ where: { unitId } });
  return {
    tolerance: moneyToCents(row ? row.cashTolerance.toFixed(2) : DEFAULT_CASH_TOLERANCE),
    expenseLimit: row ? row.cashExpenseLimit.toFixed(2) : DEFAULT_CASH_EXPENSE_LIMIT,
    incomeLimit: row ? row.cashIncomeLimit.toFixed(2) : DEFAULT_CASH_INCOME_LIMIT,
    receivingAccountId: row?.receivingAccountId ?? null,
  };
}

/**
 * Caixa da unidade (Etapa 4a, 2.4.7; ADR-0011). O operador só troca dinheiro entre o próprio caixa e o
 * cofre da unidade; banco é com o Financeiro. Todo dinheiro entra e sai do saldo pela `finance_post`.
 * Contagem cega (S1): o operador nunca recebe o esperado da sessão aberta.
 */
@Injectable()
export class CashService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- leitura

  private async userNames(tx: TenantTransactionClient, ids: readonly (string | null)[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (wanted.length === 0) return new Map();
    const rows = await tx.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } });
    return new Map(rows.map((u) => [u.id, u.name]));
  }

  private stamp(names: Map<string, string>, at: Date | null, userId: string | null) {
    return at && userId ? { at: at.toISOString(), userId, name: names.get(userId) ?? '' } : null;
  }

  private async toTransfers(tx: TenantTransactionClient, rows: TransferRow[]): Promise<CashTransfer[]> {
    const names = await this.userNames(
      tx,
      rows.flatMap((r) => [r.recordedBy, r.receivedBy, r.cancelledBy]),
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as CashTransferKind,
      sessionId: r.sessionId!,
      unitId: r.unitId!,
      amount: r.amount.toFixed(2),
      receivedAmount: money(r.receivedAmount),
      status: r.status === 'done' || r.status === 'cancelled' ? r.status : 'pending_receipt',
      note: r.note,
      created: this.stamp(names, r.recordedAt, r.recordedBy)!,
      received: this.stamp(names, r.receivedAt, r.receivedBy),
      cancelled: this.stamp(names, r.cancelledAt, r.cancelledBy),
    }));
  }

  /** Lançamentos da sessão estornados por pedido aprovado (decisão 35). */
  private async reversedIds(tx: TenantTransactionClient, sessionId: string): Promise<Set<string>> {
    const rows = await tx.cashReversalRequest.findMany({
      where: { sessionId, status: 'approved' },
      select: { expenseId: true, incomeId: true, transferId: true },
    });
    return new Set(rows.flatMap((r) => [r.expenseId, r.incomeId, r.transferId]).filter((id): id is string => !!id));
  }

  /** Despesas ou receitas extras, com o aviso do comprovante repetido na unidade (decisão 24) e o estorno. */
  private async toEntries(
    tx: TenantTransactionClient,
    rows: EntryRow[],
    sameDocs: (unitId: string, docs: string[]) => Promise<{ documentNumber: string }[]>,
    reversed: Set<string>,
  ): Promise<CashExpense[]> {
    const [names, categories] = await Promise.all([
      this.userNames(
        tx,
        rows.map((r) => r.recordedBy),
      ),
      tx.financeCategory.findMany({
        where: { id: { in: rows.map((r) => r.categoryId) } },
        select: { id: true, name: true },
      }),
    ]);
    const category = new Map(categories.map((c) => [c.id, c.name]));
    const key = (doc: string) => doc.trim().toUpperCase();
    const sameDoc = rows.length ? await sameDocs(rows[0]!.unitId, [...new Set(rows.map((r) => r.documentNumber))]) : [];
    const seen = new Map<string, number>();
    for (const e of sameDoc) seen.set(key(e.documentNumber), (seen.get(key(e.documentNumber)) ?? 0) + 1);
    return rows.map((r) => ({
      id: r.id,
      amount: r.amount.toFixed(2),
      categoryName: category.get(r.categoryId) ?? '',
      description: r.description,
      documentNumber: r.documentNumber,
      duplicateDocument: (seen.get(key(r.documentNumber)) ?? 0) > 1,
      reversed: reversed.has(r.id),
      created: this.stamp(names, r.recordedAt, r.recordedBy)!,
    }));
  }

  private async toExpenses(
    tx: TenantTransactionClient,
    sessionId: string,
    reversed?: Set<string>,
  ): Promise<CashExpense[]> {
    const rows = await tx.cashExpense.findMany({ where: { sessionId }, orderBy: { recordedAt: 'asc' } });
    return this.toEntries(
      tx,
      rows,
      (unitId, docs) =>
        tx.cashExpense.findMany({ where: { unitId, documentNumber: { in: docs } }, select: { documentNumber: true } }),
      reversed ?? (await this.reversedIds(tx, sessionId)),
    );
  }

  private async toIncomes(
    tx: TenantTransactionClient,
    sessionId: string,
    reversed?: Set<string>,
  ): Promise<CashIncome[]> {
    const rows = await tx.cashIncome.findMany({ where: { sessionId }, orderBy: { recordedAt: 'asc' } });
    return this.toEntries(
      tx,
      rows,
      (unitId, docs) =>
        tx.cashIncome.findMany({ where: { unitId, documentNumber: { in: docs } }, select: { documentNumber: true } }),
      reversed ?? (await this.reversedIds(tx, sessionId)),
    );
  }

  /** Pedidos de estorno com o lançamento (valor e descrição) e quem pediu e decidiu. */
  private async toReversals(tx: TenantTransactionClient, rows: ReversalRow[]): Promise<CashReversalRequest[]> {
    const ids = (pick: (r: ReversalRow) => string | null) => rows.map(pick).filter((id): id is string => !!id);
    const [expenses, incomes, transfers, names] = await Promise.all([
      tx.cashExpense.findMany({
        where: { id: { in: ids((r) => r.expenseId) } },
        select: { id: true, amount: true, description: true },
      }),
      tx.cashIncome.findMany({
        where: { id: { in: ids((r) => r.incomeId) } },
        select: { id: true, amount: true, description: true },
      }),
      tx.financeTransfer.findMany({
        where: { id: { in: ids((r) => r.transferId) } },
        select: { id: true, amount: true, note: true },
      }),
      this.userNames(
        tx,
        rows.flatMap((r) => [r.requestedBy, r.decidedBy]),
      ),
    ]);
    const target = new Map<string, { amount: string; description: string }>([
      ...expenses.map((e) => [e.id, { amount: e.amount.toFixed(2), description: e.description }] as const),
      ...incomes.map((i) => [i.id, { amount: i.amount.toFixed(2), description: i.description }] as const),
      ...transfers.map((t) => [t.id, { amount: t.amount.toFixed(2), description: t.note ?? '' }] as const),
    ]);
    return rows.map((r) => {
      const targetId = (r.expenseId ?? r.incomeId ?? r.transferId)!;
      const t = target.get(targetId);
      return {
        id: r.id,
        sessionId: r.sessionId,
        unitId: r.unitId,
        operator: { userId: r.requestedBy, name: names.get(r.requestedBy) ?? '' },
        target: r.target as CashReversalTarget,
        targetId,
        amount: t?.amount ?? '0.00',
        targetDescription: t?.description ?? '',
        reason: r.reason,
        status: r.status as CashReversalStatus,
        requested: this.stamp(names, r.requestedAt, r.requestedBy)!,
        decided: this.stamp(names, r.decidedAt, r.decidedBy),
        decisionNote: r.decisionNote,
      };
    });
  }

  private async sessionReversals(tx: TenantTransactionClient, sessionId: string): Promise<CashReversalRequest[]> {
    return this.toReversals(
      tx,
      await tx.cashReversalRequest.findMany({ where: { sessionId }, orderBy: { requestedAt: 'asc' } }),
    );
  }

  private async registerOf(tx: TenantTransactionClient, accountId: string) {
    return tx.financeAccount.findUniqueOrThrow({ where: { id: accountId }, select: { id: true, name: true } });
  }

  /** A própria sessão, SEM o esperado (contagem cega). */
  private async toMine(tx: TenantTransactionClient, row: SessionRow): Promise<CashSessionMine> {
    const reversed = await this.reversedIds(tx, row.id);
    const [register, transfers, expenses, incomes, reversalRequests, today] = await Promise.all([
      this.registerOf(tx, row.accountId),
      tx.financeTransfer.findMany({ where: { sessionId: row.id }, orderBy: { recordedAt: 'asc' } }),
      this.toExpenses(tx, row.id, reversed),
      this.toIncomes(tx, row.id, reversed),
      this.sessionReversals(tx, row.id),
      unitToday(tx, row.unitId),
    ]);
    const mapped = await this.toTransfers(tx, transfers);
    return {
      id: row.id,
      unitId: row.unitId,
      register,
      businessDate: isoDay(row.businessDate),
      status: row.status as CashSessionStatus,
      openingCounted: row.openingCounted.toFixed(2),
      dayOver: isoDay(row.businessDate) < isoDay(today),
      withdrawals: mapped.filter((t) => t.kind === 'cash_withdrawal'),
      supplies: mapped.filter((t) => t.kind === 'cash_supply'),
      expenses,
      incomes,
      reversalRequests,
      closingCounted: money(row.closingCounted),
      openedAt: row.openedAt.toISOString(),
      submittedAt: row.submittedAt?.toISOString() ?? null,
      version: row.version,
    };
  }

  /** A sessão para quem confere: com o esperado (ao vivo enquanto aberta). */
  private async toSession(tx: TenantTransactionClient, row: SessionRow): Promise<CashSession> {
    const [register, names, live] = await Promise.all([
      this.registerOf(tx, row.accountId),
      this.userNames(tx, [row.operatorId, row.closedBy, row.openingReviewedBy]),
      row.status === 'closed' ? Promise.resolve(null) : balanceOf(tx, row.accountId),
    ]);
    const reviewed = this.stamp(names, row.openingReviewedAt, row.openingReviewedBy);
    const openingCounted = moneyToCents(row.openingCounted.toFixed(2));
    const openingExpected = moneyToCents(row.openingExpected.toFixed(2));
    return {
      id: row.id,
      unitId: row.unitId,
      register,
      operator: { userId: row.operatorId, name: names.get(row.operatorId) ?? '' },
      businessDate: isoDay(row.businessDate),
      status: row.status as CashSessionStatus,
      openingCounted: row.openingCounted.toFixed(2),
      openingExpected: row.openingExpected.toFixed(2),
      openingDifference: centsToMoney(openingCounted - openingExpected),
      openingReview:
        reviewed && row.openingReviewedCounted
          ? { counted: row.openingReviewedCounted.toFixed(2), note: row.openingNote, reviewed }
          : null,
      closingCounted: money(row.closingCounted),
      // Em uso (aberta ou em recontagem): o esperado fica em sigilo para todos, e o fechamento forçado é
      // às cegas (decisão 20). Ele aparece na conferência, depois da contagem.
      closingExpected: ['open', 'recount'].includes(row.status) ? null : (live ?? row.closingExpected!.toFixed(2)),
      difference: money(row.difference),
      closeKind: (row.closeKind as CashCloseKind | null) ?? null,
      confirmationNote: row.confirmationNote,
      openedAt: row.openedAt.toISOString(),
      submittedAt: row.submittedAt?.toISOString() ?? null,
      closed: this.stamp(names, row.closedAt, row.closedBy),
      version: row.version,
    };
  }

  // ---------------------------------------------------------------- acesso

  private assertUnit(auth: RequestAuth, unitId: string, codes: readonly string[], path = 'unitId'): void {
    if (!codes.some((code) => unitsWith(auth.grants, auth.units, code).includes(unitId))) {
      throw fieldError(path, 'Selecione uma unidade em que você opera o caixa');
    }
  }

  /** Sessão visível para quem confere (`sales.approve` ou `finance.read` na unidade dela). */
  private async reviewable(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    id: string,
    lock = false,
  ): Promise<SessionRow> {
    if (lock) await tx.$queryRaw`SELECT id FROM cash_sessions WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.cashSession.findUnique({ where: { id } });
    if (!row || !['sales.approve', 'finance.read'].some((c) => hasAt(auth.grants, row.unitId, c))) {
      throw new ProblemException('resource.not_found');
    }
    // Contagem cega (S1): quem confere não vê o esperado da própria sessão enquanto ela não fecha.
    if (row.operatorId === auth.user.id && row.status !== 'closed') throw new ProblemException('resource.not_found');
    return row;
  }

  /** Sessão do próprio operador (só ele a opera). */
  private async mine(tx: TenantTransactionClient, auth: RequestAuth, id: string, lock = true): Promise<SessionRow> {
    if (lock) await tx.$queryRaw`SELECT id FROM cash_sessions WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.cashSession.findUnique({ where: { id } });
    if (!row || !hasAt(auth.grants, row.unitId, 'sales.cash.operate')) throw new ProblemException('resource.not_found');
    if (row.operatorId !== auth.user.id) throw new ProblemException('cash.session_not_owner');
    return row;
  }

  private async decider(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<SessionRow> {
    await tx.$queryRaw`SELECT id FROM cash_sessions WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.cashSession.findUnique({ where: { id } });
    if (!row || !hasAt(auth.grants, row.unitId, 'sales.approve')) throw new ProblemException('resource.not_found');
    if (row.operatorId === auth.user.id) throw new ProblemException('cash.self_confirmation');
    return row;
  }

  // ---------------------------------------------------------------- balcão

  async options(auth: RequestAuth, unitId: string): Promise<CashOptions> {
    this.assertUnit(auth, unitId, ['sales.write', 'sales.cash.operate']);
    return this.db.run(async (tx) => {
      const [registers, busy, acquirers, categories, incomeCategories, settings] = await Promise.all([
        tx.financeAccount.findMany({
          where: { unitId, kind: 'cash_register', status: 'active' },
          select: { id: true, name: true },
          orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        }),
        tx.cashSession.findMany({ where: { unitId, status: { not: 'closed' } }, select: { accountId: true } }),
        tx.cardAcquirer.findMany({
          where: { status: 'active' },
          select: { id: true, name: true },
          orderBy: { nameKey: 'asc' },
        }),
        tx.financeCategory.findMany({
          where: { direction: 'expense', status: 'active' },
          include: { parent: { select: { name: true, systemKey: true } } },
          orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        }),
        tx.financeCategory.findMany({
          where: { direction: 'income', status: 'active' },
          include: { parent: { select: { name: true, systemKey: true } } },
          orderBy: [{ nameKey: 'asc' }, { id: 'asc' }],
        }),
        unitCashSettings(tx, unitId),
      ]);
      const busyIds = new Set(busy.map((b) => b.accountId));
      const assets = await fixedAssetCategories(tx);
      return {
        registers: registers.map((r) => ({ ...r, busy: busyIds.has(r.id) })),
        acquirers,
        expenseCategories: categories
          .filter((c) => expenseCategoryRefusal(c, assets) === null)
          .map((c) => ({ id: c.id, name: c.name, parentName: c.parent?.name ?? null })),
        cashExpenseLimit: settings.expenseLimit,
        incomeCategories: incomeCategories
          .filter((c) => !isSaleCategory(c))
          .map((c) => ({ id: c.id, name: c.name, parentName: c.parent?.name ?? null })),
        cashIncomeLimit: settings.incomeLimit,
        pixReceivingConfigured: settings.receivingAccountId !== null,
      };
    });
  }

  async current(auth: RequestAuth, unitId: string): Promise<CashSessionCurrent> {
    this.assertUnit(auth, unitId, ['sales.cash.operate']);
    return this.db.run(async (tx) => {
      const row = await tx.cashSession.findFirst({
        where: { unitId, operatorId: auth.user.id, status: { not: 'closed' } },
        orderBy: { openedAt: 'desc' },
      });
      return { session: row ? await this.toMine(tx, row) : null };
    });
  }

  async getMine(auth: RequestAuth, id: string): Promise<CashSessionMine> {
    return this.db.run(async (tx) => this.toMine(tx, await this.mine(tx, auth, id, false)));
  }

  async open(auth: RequestAuth, client: ClientInfo, input: CashSessionOpenInput): Promise<CashSessionMine> {
    this.assertUnit(auth, input.unitId, ['sales.cash.operate']);
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM finance_accounts WHERE id = ${input.registerId}::uuid FOR UPDATE`;
      const register = await tx.financeAccount.findUnique({ where: { id: input.registerId } });
      if (
        !register ||
        register.kind !== 'cash_register' ||
        register.unitId !== input.unitId ||
        register.status !== 'active'
      ) {
        throw fieldError('registerId', 'Selecione um caixa ativo desta unidade');
      }
      if (await tx.cashSession.count({ where: { accountId: register.id, status: { not: 'closed' } } })) {
        throw new ProblemException('cash.register_busy');
      }
      if (
        await tx.cashSession.count({
          where: {
            unitId: input.unitId,
            operatorId: auth.user.id,
            status: { in: ['opening_review', 'open', 'recount'] },
          },
        })
      ) {
        throw new ProblemException('cash.session_already_open');
      }
      const expected = await balanceOf(tx, register.id);
      const counted = moneyToCents(input.countedAmount);
      const difference = counted - moneyToCents(expected);
      let row: SessionRow;
      try {
        row = await tx.cashSession.create({
          data: {
            tenantId: auth.session.tenantId,
            accountId: register.id,
            unitId: input.unitId,
            operatorId: auth.user.id,
            businessDate: await unitToday(tx, input.unitId),
            status: difference === 0n ? 'open' : 'opening_review',
            openingCounted: input.countedAmount,
            openingExpected: expected,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error, 'cash_sessions_one_per_register'))
          throw new ProblemException('cash.register_busy');
        if (isUniqueViolation(error)) throw new ProblemException('cash.session_already_open');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: input.unitId,
          unitName: null,
          action: 'cash.session_opened',
          entityType: 'cash_session',
          entityId: row.id,
          entityLabel: register.name,
          // O esperado não vai para a auditoria visível ao operador; aqui é registro de controle.
          changes: {
            registerId: register.id,
            businessDate: isoDay(row.businessDate),
            counted: input.countedAmount,
            expected,
            difference: centsToMoney(difference),
          },
        },
        tx,
      );
      return this.toMine(tx, row);
    });
  }

  private async safeOf(tx: TenantTransactionClient, unitId: string): Promise<string> {
    const safe = await tx.financeAccount.findFirst({
      where: { unitId, kind: 'safe', status: 'active' },
      select: { id: true },
    });
    if (!safe) throw new ProblemException('cash.no_safe');
    return safe.id;
  }

  async withdraw(
    auth: RequestAuth,
    client: ClientInfo,
    sessionId: string,
    input: CashTransferCreateInput,
  ): Promise<CashSessionMine> {
    return this.moveCash(auth, client, sessionId, input, 'cash_withdrawal');
  }

  async supply(
    auth: RequestAuth,
    client: ClientInfo,
    sessionId: string,
    input: CashTransferCreateInput,
  ): Promise<CashSessionMine> {
    return this.moveCash(auth, client, sessionId, input, 'cash_supply');
  }

  private async moveCash(
    auth: RequestAuth,
    client: ClientInfo,
    sessionId: string,
    input: CashTransferCreateInput,
    kind: CashTransferKind,
  ): Promise<CashSessionMine> {
    return this.db.run(async (tx) => {
      const session = await this.mine(tx, auth, sessionId);
      if (session.status !== 'open') throw new ProblemException('cash.session_not_open');
      const withdrawal = kind === 'cash_withdrawal';
      // Depois da meia-noite, só sangria e fechamento (2.4.7, N4).
      if (!withdrawal && session.businessDate.getTime() !== (await unitToday(tx, session.unitId)).getTime()) {
        throw new ProblemException('cash.session_day_over');
      }
      const safeId = await this.safeOf(tx, session.unitId);
      // Sangria: o dinheiro sai do caixa já, e o cofre confirma a chegada. Suprimento (decisão 21): o
      // operador só pede; o dinheiro sai do cofre quando outra pessoa entrega, e o pedido não revela o
      // saldo do cofre.
      const transfer = await tx.financeTransfer.create({
        data: {
          tenantId: auth.session.tenantId,
          kind,
          fromAccountId: withdrawal ? session.accountId : safeId,
          toAccountId: withdrawal ? safeId : session.accountId,
          unitId: session.unitId,
          amount: input.amount,
          status: 'pending_receipt',
          sessionId: session.id,
          note: input.note,
          recordedBy: auth.user.id,
        },
      });
      if (withdrawal) {
        await postFinance(tx, 'transfer_dispatch', transfer.id, auth.user.id, {
          insufficient: 'cash.insufficient_balance',
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: withdrawal ? 'cash.withdrawal' : 'cash.supply',
          entityType: 'cash_transfer',
          entityId: transfer.id,
          changes: { transferId: transfer.id, amount: transfer.amount.toFixed(2) },
        },
        tx,
      );
      return this.toMine(tx, session);
    });
  }

  async expense(
    auth: RequestAuth,
    client: ClientInfo,
    sessionId: string,
    input: CashExpenseCreateInput,
  ): Promise<CashSessionMine> {
    return this.db.run(async (tx) => {
      const session = await this.mine(tx, auth, sessionId);
      if (session.status !== 'open') throw new ProblemException('cash.session_not_open');
      const settings = await unitCashSettings(tx, session.unitId);
      if (moneyToCents(input.amount) > moneyToCents(settings.expenseLimit)) {
        throw new ProblemException('cash.expense_over_limit', {
          detail: `O limite por lançamento desta unidade é R$ ${settings.expenseLimit.replace('.', ',')}.`,
        });
      }
      // Teto por sessão: 3× o limite por lançamento (decisão 24).
      const spent = await tx.cashExpense.aggregate({ where: { sessionId: session.id }, _sum: { amount: true } });
      const cap = moneyToCents(settings.expenseLimit) * 3n;
      if (moneyToCents(spent._sum.amount?.toFixed(2) ?? '0') + moneyToCents(input.amount) > cap) {
        throw new ProblemException('cash.expense_over_limit', {
          detail: `As despesas desta sessão passariam do teto de R$ ${centsToMoney(cap).replace('.', ',')} (3× o limite por lançamento).`,
        });
      }
      const category = await tx.financeCategory.findUnique({
        where: { id: input.categoryId },
        select: CATEGORY_RULE_SELECT,
      });
      const refusal = expenseCategoryRefusal(category, await fixedAssetCategories(tx));
      if (refusal) throw fieldError('categoryId', refusal);
      const expense = await tx.cashExpense.create({
        data: {
          tenantId: auth.session.tenantId,
          sessionId: session.id,
          unitId: session.unitId,
          amount: input.amount,
          categoryId: input.categoryId,
          description: input.description,
          documentNumber: input.documentNumber,
          recordedBy: auth.user.id,
        },
      });
      await postFinance(tx, 'cash_expense', expense.id, auth.user.id, { insufficient: 'cash.insufficient_balance' });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.expense',
          entityType: 'cash_session',
          entityId: session.id,
          changes: { expenseId: expense.id, amount: expense.amount.toFixed(2), categoryId: input.categoryId },
        },
        tx,
      );
      return this.toMine(tx, session);
    });
  }

  /**
   * Receita extra em dinheiro (decisão 36): só no dia da sessão aberta, até o limite da unidade, com categoria
   * de receita que não é de venda (venda entra pela venda). A sessão vai para a conferência.
   */
  async income(
    auth: RequestAuth,
    client: ClientInfo,
    sessionId: string,
    input: CashIncomeCreateInput,
  ): Promise<CashSessionMine> {
    return this.db.run(async (tx) => {
      const session = await this.mine(tx, auth, sessionId);
      if (session.status !== 'open') throw new ProblemException('cash.session_not_open');
      if (session.businessDate.getTime() !== (await unitToday(tx, session.unitId)).getTime()) {
        throw new ProblemException('cash.session_day_over');
      }
      const settings = await unitCashSettings(tx, session.unitId);
      if (moneyToCents(input.amount) > moneyToCents(settings.incomeLimit)) {
        throw new ProblemException('cash.income_over_limit', {
          detail: `O limite por lançamento desta unidade é R$ ${settings.incomeLimit.replace('.', ',')}.`,
        });
      }
      const category = await tx.financeCategory.findUnique({
        where: { id: input.categoryId },
        include: { parent: { select: { systemKey: true } } },
      });
      if (!category || category.direction !== 'income' || category.status !== 'active' || isSaleCategory(category)) {
        throw fieldError('categoryId', 'Selecione uma categoria de receita ativa que não seja de venda');
      }
      const income = await tx.cashIncome.create({
        data: {
          tenantId: auth.session.tenantId,
          sessionId: session.id,
          unitId: session.unitId,
          amount: input.amount,
          categoryId: input.categoryId,
          description: input.description,
          documentNumber: input.documentNumber,
          recordedBy: auth.user.id,
        },
      });
      await postFinance(tx, 'cash_income', income.id, auth.user.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.income',
          entityType: 'cash_session',
          entityId: session.id,
          changes: { incomeId: income.id, amount: income.amount.toFixed(2), categoryId: input.categoryId },
        },
        tx,
      );
      return this.toMine(tx, session);
    });
  }

  /**
   * Pedido de estorno (decisão 35): o operador pede, com motivo, o estorno da despesa, da receita extra ou da
   * sangria ainda a receber no cofre. Outra pessoa decide; o dinheiro só se move na aprovação.
   */
  async requestReversal(
    auth: RequestAuth,
    client: ClientInfo,
    sessionId: string,
    input: CashReversalCreateInput,
  ): Promise<CashSessionMine> {
    return this.db.run(async (tx) => {
      // Ordem das travas: a sangria antes da sessão, como no recebimento no cofre.
      if (input.target === 'withdrawal') {
        await tx.$queryRaw`SELECT id FROM finance_transfers WHERE id = ${input.targetId}::uuid FOR UPDATE`;
      }
      const session = await this.mine(tx, auth, sessionId);
      if (session.status !== 'open') throw new ProblemException('cash.session_not_open');
      const amount = await this.reversalTarget(tx, session, input.target, input.targetId);
      const ref = {
        expenseId: input.target === 'expense' ? input.targetId : null,
        incomeId: input.target === 'income' ? input.targetId : null,
        transferId: input.target === 'withdrawal' ? input.targetId : null,
      };
      const live = await tx.cashReversalRequest.findFirst({
        where: { ...ref, target: input.target, status: { in: ['pending', 'approved'] } },
        select: { status: true },
      });
      if (live?.status === 'approved') throw new ProblemException('finance.invalid_transition');
      if (live) throw new ProblemException('cash.reversal_pending');
      let row: ReversalRow;
      try {
        row = await tx.cashReversalRequest.create({
          data: {
            tenantId: auth.session.tenantId,
            sessionId: session.id,
            unitId: session.unitId,
            target: input.target,
            ...ref,
            reason: input.reason,
            requestedBy: auth.user.id,
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('cash.reversal_pending');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.reversal_requested',
          entityType: 'cash_session',
          entityId: session.id,
          changes: { requestId: row.id, target: input.target, targetId: input.targetId, amount, reason: input.reason },
        },
        tx,
      );
      return this.toMine(tx, session);
    });
  }

  /** O lançamento a estornar é da sessão; a sangria, ainda a receber no cofre. Devolve o valor. */
  private async reversalTarget(
    tx: TenantTransactionClient,
    session: SessionRow,
    target: CashReversalTarget,
    targetId: string,
  ): Promise<string> {
    if (target === 'withdrawal') {
      const transfer = await tx.financeTransfer.findUnique({ where: { id: targetId } });
      if (!transfer || transfer.kind !== 'cash_withdrawal' || transfer.sessionId !== session.id) {
        throw new ProblemException('resource.not_found');
      }
      // Já recebida no cofre: o erro fica na diferença da chegada ou do fechamento.
      if (transfer.status !== 'pending_receipt') throw new ProblemException('finance.invalid_transition');
      return transfer.amount.toFixed(2);
    }
    const entry =
      target === 'expense'
        ? await tx.cashExpense.findUnique({ where: { id: targetId }, select: { sessionId: true, amount: true } })
        : await tx.cashIncome.findUnique({ where: { id: targetId }, select: { sessionId: true, amount: true } });
    if (!entry || entry.sessionId !== session.id) throw new ProblemException('resource.not_found');
    return entry.amount.toFixed(2);
  }

  /** O próprio operador retira o pedido de estorno ainda pendente. */
  async withdrawReversal(auth: RequestAuth, client: ClientInfo, id: string): Promise<CashSessionMine> {
    return this.db.run(async (tx) => {
      const peek = await tx.cashReversalRequest.findUnique({ where: { id }, select: { sessionId: true } });
      if (!peek) throw new ProblemException('resource.not_found');
      const session = await this.mine(tx, auth, peek.sessionId);
      await tx.$queryRaw`SELECT id FROM cash_reversal_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.cashReversalRequest.findUniqueOrThrow({ where: { id } });
      if (row.status !== 'pending') throw new ProblemException('finance.invalid_transition');
      await tx.cashReversalRequest.update({
        where: { id },
        data: { status: 'withdrawn', decidedAt: this.clock.now(), decidedBy: auth.user.id },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.reversal_withdrawn',
          entityType: 'cash_session',
          entityId: session.id,
          changes: { requestId: id, target: row.target, targetId: row.expenseId ?? row.incomeId ?? row.transferId },
        },
        tx,
      );
      return this.toMine(tx, session);
    });
  }

  /** O operador retira o pedido de suprimento ainda não entregue (nada saiu do cofre). */
  async cancelSupply(auth: RequestAuth, client: ClientInfo, transferId: string): Promise<CashSessionMine> {
    return this.db.run(async (tx) => {
      // Ordem das travas: a transferência antes da sessão, como na entrega pelo cofre.
      await tx.$queryRaw`SELECT id FROM finance_transfers WHERE id = ${transferId}::uuid FOR UPDATE`;
      const transfer = await tx.financeTransfer.findUnique({ where: { id: transferId } });
      if (!transfer || transfer.kind !== 'cash_supply' || !transfer.sessionId) {
        throw new ProblemException('resource.not_found');
      }
      const session = await this.mine(tx, auth, transfer.sessionId);
      if (transfer.status !== 'pending_receipt') throw new ProblemException('finance.invalid_transition');
      await tx.financeTransfer.update({
        where: { id: transferId },
        data: { status: 'cancelled', cancelledAt: this.clock.now(), cancelledBy: auth.user.id },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.supply_cancelled',
          entityType: 'cash_transfer',
          entityId: transferId,
          changes: { transferId, amount: transfer.amount.toFixed(2) },
        },
        tx,
      );
      return this.toMine(tx, session);
    });
  }

  /**
   * Fechamento cego: grava o contado e, dentro da tolerância e sem despesa do caixa, fecha na hora
   * (a diferença vira movimento). Senão, fica submetida até a conferência de outra pessoa.
   */
  async submit(
    auth: RequestAuth,
    client: ClientInfo,
    sessionId: string,
    input: CashSessionSubmitInput,
  ): Promise<CashSessionMine> {
    return this.db.run(async (tx) => {
      const session = await this.mine(tx, auth, sessionId);
      if (session.status !== 'open' && session.status !== 'recount')
        throw new ProblemException('cash.session_not_open');
      assertVersion(session, input.version);
      await this.assertNoPendingSupply(tx, session.id);
      await this.assertNoPendingReversal(tx, session.id);
      let row = await tx.cashSession.update({
        where: { id: session.id },
        data: {
          status: 'submitted',
          closingCounted: input.countedAmount,
          submittedAt: this.clock.now(),
          version: { increment: 1 },
        },
      });
      const expected = await balanceOf(tx, session.accountId);
      const difference = moneyToCents(input.countedAmount) - moneyToCents(expected);
      const settings = await unitCashSettings(tx, session.unitId);
      // Despesa ou receita extra (decisões 19 e 36): o Gerente confere a sessão, mesmo dentro da tolerância.
      const hasEntries =
        (await tx.cashExpense.count({ where: { sessionId: session.id } })) +
          (await tx.cashIncome.count({ where: { sessionId: session.id } })) >
        0;
      const abs = difference < 0n ? -difference : difference;
      let closeKind: CashCloseKind | null = null;
      if (abs <= settings.tolerance && !hasEntries) {
        await postFinance(tx, 'session_closing_difference', session.id, auth.user.id);
        row = await tx.cashSession.update({
          where: { id: session.id },
          data: {
            status: 'closed',
            closingExpected: expected,
            difference: centsToMoney(difference),
            closeKind: 'auto',
            closedAt: this.clock.now(),
            closedBy: auth.user.id,
            version: { increment: 1 },
          },
        });
        closeKind = 'auto';
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.session_submitted',
          entityType: 'cash_session',
          entityId: session.id,
          changes: { counted: input.countedAmount, closeKind, difference: closeKind ? centsToMoney(difference) : null },
        },
        tx,
      );
      return this.toMine(tx, row);
    });
  }

  // ---------------------------------------------------------------- quem confere

  async list(auth: RequestAuth, query: CashSessionListQueryParsed): Promise<CashSessionPage> {
    this.assertUnit(auth, query.unitId, ['sales.approve', 'finance.read']);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('cash_sessions', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.cashSession.findMany({
        where: {
          unitId: query.unitId,
          ...(query.status ? { status: query.status } : {}),
          ...(query.operatorId ? { operatorId: query.operatorId } : {}),
          NOT: { operatorId: auth.user.id, status: { not: 'closed' } },
          ...(query.from || query.to
            ? {
                businessDate: {
                  ...(query.from ? { gte: new Date(`${query.from}T00:00:00Z`) } : {}),
                  ...(query.to ? { lte: new Date(`${query.to}T00:00:00Z`) } : {}),
                },
              }
            : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('cash_sessions', owner, { name: last.id, id: last.id }),
      );
      const items: CashSession[] = [];
      for (const row of page.items) items.push(await this.toSession(tx, row));
      return { items, nextCursor: page.nextCursor };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<CashSession> {
    return this.db.run(async (tx) => this.toSession(tx, await this.reviewable(tx, auth, id)));
  }

  async report(auth: RequestAuth, id: string): Promise<CashSessionReport> {
    return this.db.run(async (tx) => {
      const row = await this.reviewable(tx, auth, id);
      // O relatório soma o esperado: só depois da contagem (decisão 20).
      if (row.status === 'open' || row.status === 'recount') throw new ProblemException('cash.session_active');
      const payments = await tx.salePayment.groupBy({
        by: ['method'],
        where: { sessionId: id, correctedAt: null },
        _count: { _all: true },
        _sum: { amount: true },
      });
      const corrections = await tx.salePayment.count({ where: { sessionId: id, correctedAt: { not: null } } });
      const refunds = await tx.saleRefund.aggregate({
        where: { sessionId: id, status: 'done', method: 'cash' },
        _sum: { amount: true },
      });
      const transfers = await this.toTransfers(
        tx,
        await tx.financeTransfer.findMany({ where: { sessionId: id }, orderBy: { recordedAt: 'asc' } }),
      );
      return {
        session: await this.toSession(tx, row),
        byMethod: payments.map((p) => ({
          method: p.method as PaymentMethod,
          count: p._count._all,
          total: p._sum.amount?.toFixed(2) ?? '0.00',
        })),
        refundsCash: refunds._sum.amount?.toFixed(2) ?? '0.00',
        withdrawals: transfers.filter((t) => t.kind === 'cash_withdrawal'),
        supplies: transfers.filter((t) => t.kind === 'cash_supply'),
        expenses: await this.toExpenses(tx, id),
        incomes: await this.toIncomes(tx, id),
        reversalRequests: await this.sessionReversals(tx, id),
        corrections,
      };
    });
  }

  /** Revisão da abertura com diferença: outra pessoa reconta, a diferença vira movimento e a sessão abre. */
  async reviewOpening(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CashOpeningReviewInput,
  ): Promise<CashSession> {
    return this.db.run(async (tx) => {
      const session = await this.decider(tx, auth, id);
      if (session.status !== 'opening_review') throw new ProblemException('cash.session_not_open');
      assertVersion(session, input.version);
      await tx.cashSession.update({
        where: { id },
        data: {
          status: 'open',
          openingReviewedAt: this.clock.now(),
          openingReviewedBy: auth.user.id,
          openingReviewedCounted: input.countedAmount,
          openingNote: input.note,
          version: { increment: 1 },
        },
      });
      const expected = await balanceOf(tx, session.accountId);
      await postFinance(tx, 'session_opening_difference', id, auth.user.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.opening_reviewed',
          entityType: 'cash_session',
          entityId: id,
          changes: {
            counted: input.countedAmount,
            expected,
            difference: centsToMoney(moneyToCents(input.countedAmount) - moneyToCents(expected)),
            note: input.note,
          },
        },
        tx,
      );
      return this.toSession(tx, await tx.cashSession.findUniqueOrThrow({ where: { id } }));
    });
  }

  private async close(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    session: SessionRow,
    kind: 'confirmed' | 'forced',
    note: string,
  ): Promise<{ expected: string; difference: string }> {
    const expected = await balanceOf(tx, session.accountId);
    const counted = (await tx.cashSession.findUniqueOrThrow({ where: { id: session.id } })).closingCounted!;
    await postFinance(tx, 'session_closing_difference', session.id, auth.user.id);
    const difference = centsToMoney(moneyToCents(counted.toFixed(2)) - moneyToCents(expected));
    await tx.cashSession.update({
      where: { id: session.id },
      data: {
        status: 'closed',
        closingExpected: expected,
        difference,
        closeKind: kind,
        confirmationNote: note,
        closedAt: this.clock.now(),
        closedBy: auth.user.id,
        version: { increment: 1 },
      },
    });
    return { expected, difference };
  }

  async confirm(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CashSessionDecisionInput,
  ): Promise<CashSession> {
    return this.db.run(async (tx) => {
      const session = await this.decider(tx, auth, id);
      if (session.status !== 'submitted') throw new ProblemException('cash.session_not_open');
      assertVersion(session, input.version);
      const result = await this.close(tx, auth, session, 'confirmed', input.note);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.session_confirmed',
          entityType: 'cash_session',
          entityId: id,
          changes: { counted: session.closingCounted?.toFixed(2), ...result, note: input.note },
        },
        tx,
      );
      return this.toSession(tx, await tx.cashSession.findUniqueOrThrow({ where: { id } }));
    });
  }

  async recount(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CashSessionDecisionInput,
  ): Promise<CashSession> {
    return this.db.run(async (tx) => {
      const session = await this.decider(tx, auth, id);
      if (session.status !== 'submitted') throw new ProblemException('cash.session_not_open');
      assertVersion(session, input.version);
      // O operador já abriu outro caixa: a recontagem esperaria por ele (um caixa em andamento por pessoa).
      const other = await tx.cashSession.count({
        where: {
          operatorId: session.operatorId,
          id: { not: id },
          status: { in: ['opening_review', 'open', 'recount'] },
        },
      });
      if (other > 0) {
        throw new ProblemException('cash.session_already_open', {
          detail: 'O operador já está com outro caixa aberto. Confira este fechamento ou aguarde ele fechar o outro.',
        });
      }
      const row = await tx.cashSession.update({
        where: { id },
        data: { status: 'recount', closingCounted: null, submittedAt: null, version: { increment: 1 } },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.session_recount',
          entityType: 'cash_session',
          entityId: id,
          changes: { note: input.note },
        },
        tx,
      );
      return this.toSession(tx, row);
    });
  }

  /** Fechamento forçado: quem confere conta o caixa de quem saiu sem fechar. */
  async forceClose(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CashSessionForceCloseInput,
  ): Promise<CashSession> {
    return this.db.run(async (tx) => {
      const session = await this.decider(tx, auth, id);
      if (session.status !== 'open' && session.status !== 'recount')
        throw new ProblemException('cash.session_not_open');
      assertVersion(session, input.version);
      await this.assertIdle(tx, session);
      await this.assertNoPendingSupply(tx, session.id);
      await this.assertNoPendingReversal(tx, session.id);
      await tx.cashSession.update({
        where: { id },
        data: {
          status: 'submitted',
          closingCounted: input.countedAmount,
          submittedAt: this.clock.now(),
          version: { increment: 1 },
        },
      });
      const result = await this.close(tx, auth, session, 'forced', input.note);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: 'cash.session_forced_close',
          entityType: 'cash_session',
          entityId: id,
          changes: { counted: input.countedAmount, ...result, note: input.note },
        },
        tx,
      );
      return this.toSession(tx, await tx.cashSession.findUniqueOrThrow({ where: { id } }));
    });
  }

  /** O caixa não fecha com suprimento esperando a entrega ou a recusa (decisão 21). */
  private async assertNoPendingSupply(tx: TenantTransactionClient, sessionId: string): Promise<void> {
    const pending = await tx.financeTransfer.count({
      where: { sessionId, kind: 'cash_supply', status: 'pending_receipt' },
    });
    if (pending > 0) throw new ProblemException('cash.supply_pending');
  }

  /** Nem fechamento com pedido de estorno esperando a decisão (decisão 35): o esperado ainda vai mudar. */
  private async assertNoPendingReversal(tx: TenantTransactionClient, sessionId: string): Promise<void> {
    const pending = await tx.cashReversalRequest.count({ where: { sessionId, status: 'pending' } });
    if (pending > 0) throw new ProblemException('cash.reversal_pending');
  }

  /**
   * Fechamento forçado só tira das mãos de quem não está trabalhando (decisão 20): sessão de outro dia
   * ou sem movimento há 2 horas (abertura, recebimentos, sangrias, suprimentos, despesas e devoluções).
   */
  private async assertIdle(tx: TenantTransactionClient, session: SessionRow): Promise<void> {
    if (session.businessDate.getTime() < (await unitToday(tx, session.unitId)).getTime()) return;
    const [row] = await tx.$queryRaw<{ last: Date }[]>`
      SELECT greatest(
        cs.opened_at,
        (SELECT max(p.received_at) FROM sale_payments p WHERE p.session_id = cs.id),
        (SELECT max(t.recorded_at) FROM finance_transfers t WHERE t.session_id = cs.id),
        (SELECT max(e.recorded_at) FROM cash_expenses e WHERE e.session_id = cs.id),
        (SELECT max(i.recorded_at) FROM cash_incomes i WHERE i.session_id = cs.id),
        (SELECT max(q.requested_at) FROM cash_reversal_requests q WHERE q.session_id = cs.id),
        (SELECT max(r.executed_at) FROM sale_refunds r WHERE r.session_id = cs.id)) AS last
        FROM cash_sessions cs WHERE cs.id = ${session.id}::uuid`;
    if (row && this.clock.now().getTime() - row.last.getTime() < IDLE_FOR_FORCED_CLOSE_MS) {
      throw new ProblemException('cash.session_active');
    }
  }

  // ---------------------------------------------------------------- sangrias a receber no cofre

  async transfers(auth: RequestAuth, query: CashTransferListQueryParsed): Promise<CashTransferPage> {
    this.assertUnit(auth, query.unitId, ['sales.approve', 'finance.write']);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('cash_transfers', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.financeTransfer.findMany({
        where: {
          unitId: query.unitId,
          kind: { in: ['cash_withdrawal', 'cash_supply'] },
          ...(query.status ? { status: query.status } : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('cash_transfers', owner, { name: last.id, id: last.id }),
      );
      return { items: await this.toTransfers(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  async getTransfer(auth: RequestAuth, id: string): Promise<CashTransfer> {
    return this.db.run(async (tx) => {
      const row = await tx.financeTransfer.findUnique({ where: { id } });
      if (!row || !row.unitId || !['sales.approve', 'finance.write'].some((c) => hasAt(auth.grants, row.unitId!, c))) {
        throw new ProblemException('resource.not_found');
      }
      return (await this.toTransfers(tx, [row]))[0]!;
    });
  }

  /**
   * Confirma, por outra pessoa (`sales.approve` ou `finance.write` na unidade):
   * - a SANGRIA no cofre, com o valor que chegou (até o enviado); a diferença vira movimento;
   * - o SUPRIMENTO (decisão 21): entrega o valor pedido (o dinheiro sai do cofre para o caixa, com a
   *   sessão aberta e no dia) ou recusa com R$ 0,00 e nota (nada se move).
   */
  async receiveTransfer(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CashTransferReceiveInput,
  ): Promise<CashTransfer> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM finance_transfers WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.financeTransfer.findUnique({ where: { id } });
      if (
        !row ||
        (row.kind !== 'cash_withdrawal' && row.kind !== 'cash_supply') ||
        !row.unitId ||
        !['sales.approve', 'finance.write'].some((c) => hasAt(auth.grants, row.unitId!, c))
      ) {
        throw new ProblemException('resource.not_found');
      }
      if (row.status !== 'pending_receipt') throw new ProblemException('finance.invalid_transition');
      if (row.recordedBy === auth.user.id) throw new ProblemException('cash.self_confirmation');
      // O pedido de estorno desta sangria é decidido antes (decisão 35): a trava da sangria vem primeiro nos dois.
      if (
        row.kind === 'cash_withdrawal' &&
        (await tx.cashReversalRequest.count({ where: { transferId: id, status: 'pending' } })) > 0
      ) {
        throw new ProblemException('cash.reversal_pending');
      }
      const amount = moneyToCents(row.amount.toFixed(2));
      const received = moneyToCents(input.receivedAmount);
      const supply = row.kind === 'cash_supply';
      if (supply) {
        if (received !== amount && received !== 0n) {
          throw fieldError('receivedAmount', 'Entregue o valor pedido ou recuse com R$ 0,00');
        }
        if (received === 0n && !input.note) throw fieldError('note', 'Explique por que o suprimento foi recusado');
        if (received > 0n) {
          const [session] = await tx.$queryRaw<{ status: string; business_date: Date }[]>`
            SELECT status, business_date FROM cash_sessions WHERE id = ${row.sessionId}::uuid FOR SHARE`;
          if (session?.status !== 'open') throw new ProblemException('cash.session_not_open');
          if (session.business_date.getTime() !== (await unitToday(tx, row.unitId)).getTime()) {
            throw new ProblemException('cash.session_day_over');
          }
        }
      } else {
        // O cofre não recebe mais do que saiu do caixa (revisão da 4a, S1): um valor maior criaria saldo do
        // nada no cofre, e a falta cairia depois no caixa de quem recebesse o suprimento.
        if (received > amount)
          throw fieldError('receivedAmount', 'O valor recebido não pode passar do valor da sangria');
        if (received !== amount && !input.note) {
          throw fieldError('note', 'Explique a diferença entre o enviado e o recebido');
        }
      }
      const updated = await tx.financeTransfer.update({
        where: { id },
        data: {
          status: 'done',
          receivedAmount: input.receivedAmount,
          receivedAt: this.clock.now(),
          receivedBy: auth.user.id,
          receiveNote: input.note,
        },
      });
      if (!supply) await postFinance(tx, 'transfer_receive', id, auth.user.id);
      else if (received > 0n) {
        await postFinance(tx, 'transfer_direct', id, auth.user.id, { insufficient: 'finance.insufficient_balance' });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unitId,
          unitName: null,
          action: supply ? 'cash.supply_confirmed' : 'cash.withdrawal_received',
          entityType: 'cash_transfer',
          entityId: id,
          changes: {
            transferId: id,
            amount: row.amount.toFixed(2),
            receivedAmount: input.receivedAmount,
            ...(supply ? {} : { difference: centsToMoney(received - amount) }),
          },
        },
        tx,
      );
      return (await this.toTransfers(tx, [updated]))[0]!;
    });
  }

  // ---------------------------------------------------------------- pedidos de estorno (quem confere)

  /** Pedidos de estorno da unidade, para quem confere (`sales.approve`); os próprios ficam de fora. */
  async reversals(auth: RequestAuth, query: CashReversalListQueryParsed): Promise<CashReversalRequestPage> {
    this.assertUnit(auth, query.unitId, ['sales.approve']);
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('cash_reversal_requests', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.cashReversalRequest.findMany({
        where: {
          unitId: query.unitId,
          requestedBy: { not: auth.user.id },
          ...(query.status ? { status: query.status } : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('cash_reversal_requests', owner, { name: last.id, id: last.id }),
      );
      return { items: await this.toReversals(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  /** Um pedido: para quem confere na unidade ou para quem pediu. */
  async getReversal(auth: RequestAuth, id: string): Promise<CashReversalRequest> {
    return this.db.run(async (tx) => {
      const row = await tx.cashReversalRequest.findUnique({ where: { id } });
      if (
        !row ||
        !(
          hasAt(auth.grants, row.unitId, 'sales.approve') ||
          (row.requestedBy === auth.user.id && hasAt(auth.grants, row.unitId, 'sales.cash.operate'))
        )
      ) {
        throw new ProblemException('resource.not_found');
      }
      return (await this.toReversals(tx, [row]))[0]!;
    });
  }

  async approveReversal(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CashReversalDecisionInput,
  ): Promise<CashReversalRequest> {
    return this.decideReversal(auth, client, id, input, true);
  }

  async rejectReversal(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CashReversalDecisionInput,
  ): Promise<CashReversalRequest> {
    return this.decideReversal(auth, client, id, input, false);
  }

  /**
   * Decisão do pedido de estorno (decisão 35), por outra pessoa com `sales.approve` na unidade, que não opera a
   * sessão. A aprovação, com a sessão aberta, lança o estorno pela `finance_post`; a da sangria a cancela antes.
   */
  private async decideReversal(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: CashReversalDecisionInput,
    approve: boolean,
  ): Promise<CashReversalRequest> {
    if (!approve && !input.note) throw fieldError('note', 'Explique por que o estorno foi recusado');
    return this.db.run(async (tx) => {
      const peek = await tx.cashReversalRequest.findUnique({ where: { id } });
      if (!peek || !hasAt(auth.grants, peek.unitId, 'sales.approve')) throw new ProblemException('resource.not_found');
      // Ordem das travas: a sangria, a sessão e o pedido (a mesma do pedido e do recebimento no cofre).
      if (peek.transferId) {
        await tx.$queryRaw`SELECT id FROM finance_transfers WHERE id = ${peek.transferId}::uuid FOR UPDATE`;
      }
      const session = await this.decider(tx, auth, peek.sessionId);
      await tx.$queryRaw`SELECT id FROM cash_reversal_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.cashReversalRequest.findUniqueOrThrow({ where: { id } });
      if (row.status !== 'pending') throw new ProblemException('finance.invalid_transition');
      if (approve && session.status !== 'open') throw new ProblemException('cash.session_not_open');
      const targetId = (row.expenseId ?? row.incomeId ?? row.transferId)!;
      const amount = await this.reversalTarget(tx, session, row.target as CashReversalTarget, targetId);
      const now = this.clock.now();
      if (approve && row.transferId) {
        await tx.financeTransfer.update({
          where: { id: row.transferId },
          data: { status: 'cancelled', cancelledAt: now, cancelledBy: auth.user.id },
        });
      }
      const updated = await tx.cashReversalRequest.update({
        where: { id },
        data: {
          status: approve ? 'approved' : 'rejected',
          decidedAt: now,
          decidedBy: auth.user.id,
          decisionNote: input.note,
        },
      });
      if (approve) await postFinance(tx, 'cash_reversal', id, auth.user.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: session.unitId,
          unitName: null,
          action: approve ? 'cash.reversal_approved' : 'cash.reversal_rejected',
          entityType: 'cash_session',
          entityId: session.id,
          changes: { requestId: id, target: row.target, targetId, amount, note: input.note },
        },
        tx,
      );
      return (await this.toReversals(tx, [updated]))[0]!;
    });
  }
}
