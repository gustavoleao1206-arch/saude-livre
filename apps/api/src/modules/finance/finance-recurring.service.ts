import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  FINANCE_RECURRING_LEAD_DAYS,
  type FinanceCounterpartyKind,
  type FinanceRecurringCreateRequestSchema,
  type FinanceRecurringListQuerySchema,
  type FinanceRecurringPayable,
  type FinanceRecurringPayablePage,
  type FinanceRecurringReasonRequestSchema,
  type FinanceRecurringStatus,
  type FinanceRecurringUpdateRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { APP_ENV } from '../../core/config/config.module.js';
import type { Env } from '../../core/config/env.js';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { JobTenantsService } from '../../core/maintenance/job-tenants.service.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { addMonthsClamped } from '../sales/sale-invoice.js';
import { RECONCILIATION_FIRST_RUN_MS, RECONCILIATION_INTERVAL_MS } from '../stock/stock-reconciliation.service.js';
import { CATEGORY_RULE_SELECT, expenseCategoryRefusal } from './finance-category-rules.js';
import { manualCounterparty } from './finance-titles.service.js';

export type FinanceRecurringCreateInput = z.output<typeof FinanceRecurringCreateRequestSchema>;
export type FinanceRecurringUpdateInput = z.output<typeof FinanceRecurringUpdateRequestSchema>;
export type FinanceRecurringReasonInput = z.output<typeof FinanceRecurringReasonRequestSchema>;
export type FinanceRecurringListQueryParsed = z.output<typeof FinanceRecurringListQuerySchema>;
type Row = Prisma.FinanceRecurringPayableGetPayload<object>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const day = (v: string): Date => new Date(`${v}T00:00:00Z`);
const MONTHS_LIMIT = 600;
const firstOfMonth = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
/** O mês do modelo que o título cobre; no título antigo, o do vencimento. */
const monthCovered = (t: { recurringMonth: Date | null; dueOn: Date | null }): string =>
  (t.recurringMonth ?? t.dueOn)?.toISOString().slice(0, 7) ?? '';
const MONTH_LABEL = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCFullYear())}`;
const DATABASE_PROBLEMS: Record<string, 'finance.invalid_transition'> = {
  finance_invalid_transition: 'finance.invalid_transition',
  finance_recurring_locked: 'finance.invalid_transition',
};

/** Vencimentos do modelo, do primeiro ao último (ou ao limite), no mesmo dia de cada mês (ou no último). */
function* dueDates(row: Pick<Row, 'firstDueOn' | 'lastDueOn'>, until: Date): Generator<Date> {
  for (let i = 0; i < MONTHS_LIMIT; i++) {
    const due = addMonthsClamped(row.firstDueOn, i);
    if (due > until || (row.lastDueOn && due > row.lastDueOn)) return;
    yield due;
  }
}

/**
 * Despesa fixa mensal (decisão 37; `.ai/architecture/M06-revisao-financeiro.md` 4.5). O modelo é aprovado uma vez
 * por outra pessoa com `finance.approve`; ativo, gera o título a pagar de cada mês 30 dias antes do vencimento, já
 * aprovado até o valor do modelo (`approval_waived`), com a origem `manual` e o id do modelo. A geração roda na
 * aprovação e no job diário (15 minutos depois de subir e, então, a cada 24 h); nos testes, só por `runOnce`.
 */
@Injectable()
export class FinanceRecurringService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('FinanceRecurring');
  private timer: NodeJS.Timeout | undefined;
  private first: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly jobTenants: JobTenantsService,
    @Inject(APP_ENV) private readonly env: Pick<Env, 'NODE_ENV'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test') return;
    const tick = () => void this.runOnce().catch(() => undefined);
    this.first = setTimeout(() => {
      tick();
      this.timer = setInterval(tick, RECONCILIATION_INTERVAL_MS);
      this.timer.unref();
    }, RECONCILIATION_FIRST_RUN_MS);
    this.first.unref();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  // ---------------------------------------------------------------- leitura

  private readable(auth: RequestAuth): string[] {
    return unitsWith(auth.grants, auth.units, 'finance.read');
  }

  private async views(tx: TenantTransactionClient, rows: readonly Row[]): Promise<FinanceRecurringPayable[]> {
    if (rows.length === 0) return [];
    const ids = (pick: (r: Row) => string | null) => [...new Set(rows.map(pick).filter((x): x is string => !!x))];
    const [units, categories, accounts, users, titles] = await Promise.all([
      tx.unit.findMany({ where: { id: { in: ids((r) => r.unitId) } }, select: { id: true, name: true } }),
      tx.financeCategory.findMany({
        where: { id: { in: ids((r) => r.categoryId) } },
        select: { id: true, name: true },
      }),
      tx.financeAccount.findMany({
        where: { id: { in: ids((r) => r.expectedAccountId) } },
        select: { id: true, name: true },
      }),
      tx.user.findMany({
        where: {
          id: {
            in: [
              ...ids((r) => r.createdBy),
              ...ids((r) => r.updatedBy),
              ...ids((r) => r.approvedBy),
              ...ids((r) => r.rejectedBy),
              ...ids((r) => r.endedBy),
              ...ids((r) => r.cancelledBy),
              ...ids((r) => r.pausedBy),
              ...ids((r) => r.resumedBy),
            ],
          },
        },
        select: { id: true, name: true },
      }),
      tx.financeTitle.findMany({
        where: { recurringId: { in: rows.map((r) => r.id) } },
        select: { recurringId: true, recurringMonth: true, dueOn: true },
      }),
    ]);
    const unit = new Map(units.map((u) => [u.id, u.name]));
    const category = new Map(categories.map((c) => [c.id, c.name]));
    const account = new Map(accounts.map((a) => [a.id, a]));
    const name = new Map(users.map((u) => [u.id, u.name]));
    const stamp = (at: Date | null, by: string | null) =>
      at && by ? { at: at.toISOString(), userId: by, name: name.get(by) ?? '' } : null;
    const reason = (at: Date | null, by: string | null, why: string | null) => {
      const s = stamp(at, by);
      return s ? { ...s, reason: why ?? '' } : null;
    };
    const generated = new Map<string, Set<string>>();
    for (const t of titles) {
      if (!t.recurringId) continue;
      const set = generated.get(t.recurringId) ?? new Set<string>();
      set.add(monthCovered(t));
      generated.set(t.recurringId, set);
    }
    const today = day(iso(this.clock.now()));
    return rows.map((r) => {
      const done = generated.get(r.id) ?? new Set<string>();
      let next: string | null = null;
      if (!['ended', 'cancelled'].includes(r.status)) {
        for (const due of dueDates(r, new Date(Date.UTC(9999, 0, 1)))) {
          if (due >= today && !done.has(iso(due).slice(0, 7))) {
            next = iso(due);
            break;
          }
        }
      }
      return {
        id: r.id,
        unitId: r.unitId,
        unitName: unit.get(r.unitId) ?? '',
        counterparty: {
          kind: r.counterpartyKind as FinanceCounterpartyKind,
          id: r.supplierId ?? r.companyId,
          name: r.counterpartyName,
        },
        category: { id: r.categoryId, name: category.get(r.categoryId) ?? '' },
        description: r.description,
        documentNumber: r.documentNumber,
        amount: r.amount.toFixed(2),
        firstDueOn: iso(r.firstDueOn),
        lastDueOn: r.lastDueOn ? iso(r.lastDueOn) : null,
        expectedAccount: r.expectedAccountId ? (account.get(r.expectedAccountId) ?? null) : null,
        status: r.status as FinanceRecurringStatus,
        nextDueOn: next,
        generatedCount: done.size,
        created: stamp(r.createdAt, r.createdBy)!,
        updated: stamp(r.updatedAt, r.updatedBy),
        approved: stamp(r.approvedAt, r.approvedBy),
        rejected: reason(r.rejectedAt, r.rejectedBy, r.rejectReason),
        ended: reason(r.endedAt, r.endedBy, r.endReason),
        cancelled: reason(r.cancelledAt, r.cancelledBy, r.cancelReason),
        paused: reason(r.pausedAt, r.pausedBy, r.pauseReason),
        resumed: stamp(r.resumedAt, r.resumedBy),
        version: r.version,
      };
    });
  }

  private async view(tx: TenantTransactionClient, id: string): Promise<FinanceRecurringPayable> {
    return (await this.views(tx, [await tx.financeRecurringPayable.findUniqueOrThrow({ where: { id } })]))[0]!;
  }

  async list(auth: RequestAuth, query: FinanceRecurringListQueryParsed): Promise<FinanceRecurringPayablePage> {
    const readable = this.readable(auth);
    if (query.unitId && !readable.includes(query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você lê o financeiro');
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('finance_recurring_payables', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.financeRecurringPayable.findMany({
        where: {
          unitId: query.unitId ? query.unitId : { in: readable },
          ...(query.status ? { status: query.status } : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('finance_recurring_payables', owner, { name: last.id, id: last.id }),
      );
      return { items: await this.views(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<FinanceRecurringPayable> {
    return this.db.run(async (tx) => {
      const row = await tx.financeRecurringPayable.findUnique({ where: { id } });
      if (!row || !this.readable(auth).includes(row.unitId)) throw new ProblemException('resource.not_found');
      return (await this.views(tx, [row]))[0]!;
    });
  }

  // ---------------------------------------------------------------- escrita

  /** Trava o modelo visível; `code` na unidade dele (a aprovação, de rede, já foi conferida na rota). */
  private async lock(tx: TenantTransactionClient, auth: RequestAuth, id: string, code: string): Promise<Row> {
    await tx.$queryRaw`SELECT id FROM finance_recurring_payables WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.financeRecurringPayable.findUnique({ where: { id } });
    if (!row || !this.readable(auth).includes(row.unitId)) throw new ProblemException('resource.not_found');
    if (code !== 'finance.approve' && !hasAt(auth.grants, row.unitId, code)) {
      throw new ProblemException('access.forbidden');
    }
    return row;
  }

  private async write(tx: TenantTransactionClient, id: string, data: Prisma.FinanceRecurringPayableUpdateInput) {
    try {
      await tx.financeRecurringPayable.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
    } catch (error) {
      const problem = DATABASE_PROBLEMS[databaseCodeOf(error) ?? ''];
      if (problem) throw new ProblemException(problem);
      throw error;
    }
  }

  private async assertCategory(tx: TenantTransactionClient, categoryId: string): Promise<void> {
    const c = await tx.financeCategory.findUnique({
      where: { id: categoryId },
      select: CATEGORY_RULE_SELECT,
    });
    const refusal = expenseCategoryRefusal(c);
    if (refusal) throw fieldError('categoryId', refusal);
  }

  private async assertAccount(
    tx: TenantTransactionClient,
    accountId: string,
    row: Pick<Row, 'legalEntityId' | 'unitId'>,
  ) {
    const a = await tx.financeAccount.findUnique({
      where: { id: accountId },
      select: { status: true, legalEntityId: true, unitId: true, kind: true },
    });
    if (
      a?.status !== 'active' ||
      !['bank', 'safe'].includes(a.kind) ||
      a.legalEntityId !== row.legalEntityId ||
      (a.unitId !== null && a.unitId !== row.unitId)
    ) {
      throw fieldError('expectedAccountId', 'Selecione uma conta ativa do mesmo CNPJ e da mesma unidade');
    }
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: Pick<Row, 'id' | 'unitId'>,
    action:
      | 'finance.recurring_created'
      | 'finance.recurring_updated'
      | 'finance.recurring_submitted'
      | 'finance.recurring_approved'
      | 'finance.recurring_rejected'
      | 'finance.recurring_paused'
      | 'finance.recurring_resumed'
      | 'finance.recurring_ended'
      | 'finance.recurring_cancelled',
    changes: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: row.unitId,
        unitName: null,
        action,
        entityType: 'finance_recurring_payable',
        entityId: row.id,
        entityLabel: 'Despesa fixa mensal',
        changes,
      },
      tx,
    );
  }

  async create(
    auth: RequestAuth,
    client: ClientInfo,
    input: FinanceRecurringCreateInput,
  ): Promise<FinanceRecurringPayable> {
    if (!unitsWith(auth.grants, auth.units, 'finance.write').includes(input.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você lança no financeiro');
    }
    return this.db.run(async (tx) => {
      const unit = await tx.unit.findUnique({
        where: { id: input.unitId },
        select: { status: true, legalEntityId: true },
      });
      if (unit?.status !== 'active') throw fieldError('unitId', 'Selecione uma unidade ativa');
      await this.assertCategory(tx, input.categoryId);
      const target = { legalEntityId: unit.legalEntityId, unitId: input.unitId };
      if (input.expectedAccountId) await this.assertAccount(tx, input.expectedAccountId, target);
      const counterparty = await manualCounterparty(tx, input.counterparty);
      const row = await tx.financeRecurringPayable.create({
        data: {
          tenantId: auth.session.tenantId,
          ...target,
          counterpartyKind: counterparty.counterpartyKind,
          supplierId: counterparty.supplierId ?? null,
          companyId: counterparty.companyId ?? null,
          counterpartyName: counterparty.counterpartyName,
          categoryId: input.categoryId,
          description: input.description,
          documentNumber: input.documentNumber,
          amount: input.amount,
          firstDueOn: day(input.firstDueOn),
          lastDueOn: input.lastDueOn ? day(input.lastDueOn) : null,
          expectedAccountId: input.expectedAccountId,
          createdBy: auth.user.id,
        },
      });
      await this.record(tx, auth, client, row, 'finance.recurring_created', {
        unitId: row.unitId,
        amount: row.amount.toFixed(2),
        categoryId: row.categoryId,
        counterpartyKind: row.counterpartyKind,
        firstDueOn: input.firstDueOn,
        lastDueOn: input.lastDueOn,
      });
      return this.view(tx, row.id);
    });
  }

  /** Alteração: o modelo ativo ou pausado volta para "a aprovar" (os títulos já gerados não mudam). */
  async update(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceRecurringUpdateInput,
  ): Promise<FinanceRecurringPayable> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.write');
      assertVersion(row, input.version);
      if (!['draft', 'pending_approval', 'active', 'paused'].includes(row.status)) {
        throw new ProblemException('finance.invalid_transition');
      }
      if (input.categoryId) await this.assertCategory(tx, input.categoryId);
      if (input.expectedAccountId) await this.assertAccount(tx, input.expectedAccountId, row);
      const firstDueOn = input.firstDueOn ?? iso(row.firstDueOn);
      const lastDueOn = input.lastDueOn === undefined ? (row.lastDueOn ? iso(row.lastDueOn) : null) : input.lastDueOn;
      if (lastDueOn && lastDueOn < firstDueOn) {
        throw fieldError('lastDueOn', 'O último vencimento é igual ou posterior ao primeiro');
      }
      const counterparty = input.counterparty ? await manualCounterparty(tx, input.counterparty) : null;
      const before = await this.view(tx, id);
      await this.write(tx, id, {
        ...(counterparty
          ? {
              counterpartyKind: counterparty.counterpartyKind,
              supplierId: counterparty.supplierId ?? null,
              companyId: counterparty.companyId ?? null,
              counterpartyName: counterparty.counterpartyName,
            }
          : {}),
        ...(input.categoryId ? { categoryId: input.categoryId } : {}),
        ...(input.description ? { description: input.description } : {}),
        ...(input.documentNumber !== undefined ? { documentNumber: input.documentNumber } : {}),
        ...(input.amount ? { amount: input.amount } : {}),
        firstDueOn: day(firstDueOn),
        lastDueOn: lastDueOn ? day(lastDueOn) : null,
        ...(input.expectedAccountId !== undefined ? { expectedAccountId: input.expectedAccountId } : {}),
        // O ativo e o pausado voltam para a aprovação: a aprovação anterior deixa de valer.
        ...(['active', 'paused'].includes(row.status)
          ? { status: 'pending_approval', approvedAt: null, approvedBy: null }
          : {}),
        updatedAt: this.clock.now(),
        updatedBy: auth.user.id,
      });
      const after = await this.view(tx, id);
      const pick = (v: FinanceRecurringPayable) => ({
        amount: v.amount,
        categoryId: v.category.id,
        firstDueOn: v.firstDueOn,
        lastDueOn: v.lastDueOn,
        expectedAccountId: v.expectedAccount?.id ?? null,
      });
      await this.record(tx, auth, client, row, 'finance.recurring_updated', {
        before: pick(before),
        after: pick(after),
      });
      return after;
    });
  }

  async submit(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<FinanceRecurringPayable> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.write');
      assertVersion(row, version);
      if (row.status !== 'draft') throw new ProblemException('finance.invalid_transition');
      await this.write(tx, id, { status: 'pending_approval' });
      await this.record(tx, auth, client, row, 'finance.recurring_submitted', { amount: row.amount.toFixed(2) });
      return this.view(tx, id);
    });
  }

  /** Aprovação (decisão 37): outra pessoa, que não criou nem alterou por último; gera os títulos dos próximos 30 dias. */
  async approve(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<FinanceRecurringPayable> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.approve');
      assertVersion(row, version);
      if (row.status !== 'pending_approval') throw new ProblemException('finance.invalid_transition');
      if (row.createdBy === auth.user.id || row.updatedBy === auth.user.id) {
        throw new ProblemException('finance.self_approval');
      }
      await this.write(tx, id, {
        status: 'active',
        approvedAt: this.clock.now(),
        approvedBy: auth.user.id,
        rejectedAt: null,
        rejectedBy: null,
        rejectReason: null,
      });
      await this.record(tx, auth, client, row, 'finance.recurring_approved', { amount: row.amount.toFixed(2) });
      await this.generate(tx, auth.session.tenantId, id, auth.user.id);
      return this.view(tx, id);
    });
  }

  async reject(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceRecurringReasonInput,
  ): Promise<FinanceRecurringPayable> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.approve');
      assertVersion(row, input.version);
      if (row.status !== 'pending_approval') throw new ProblemException('finance.invalid_transition');
      if (row.createdBy === auth.user.id || row.updatedBy === auth.user.id) {
        throw new ProblemException('finance.self_approval');
      }
      await this.write(tx, id, {
        status: 'draft',
        rejectedAt: this.clock.now(),
        rejectedBy: auth.user.id,
        rejectReason: input.reason,
      });
      await this.record(tx, auth, client, row, 'finance.recurring_rejected', { reason: input.reason });
      return this.view(tx, id);
    });
  }

  /** (ADR-0064) Pausar: não gera títulos até retomar. Os títulos já gerados não mudam. */
  async pause(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceRecurringReasonInput,
  ): Promise<FinanceRecurringPayable> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.write');
      assertVersion(row, input.version);
      if (row.status !== 'active') throw new ProblemException('finance.invalid_transition');
      await this.write(tx, id, {
        status: 'paused',
        pausedAt: this.clock.now(),
        pausedBy: auth.user.id,
        pauseReason: input.reason,
        resumedAt: null,
        resumedBy: null,
      });
      await this.record(tx, auth, client, row, 'finance.recurring_paused', { reason: input.reason });
      return this.view(tx, id);
    });
  }

  /** (ADR-0064) Retomar: volta a gerar do dia da retomada em diante. Os vencimentos do tempo parado não são gerados. */
  async resume(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<FinanceRecurringPayable> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.write');
      assertVersion(row, version);
      if (row.status !== 'paused') throw new ProblemException('finance.invalid_transition');
      await this.write(tx, id, { status: 'active', resumedAt: this.clock.now(), resumedBy: auth.user.id });
      await this.record(tx, auth, client, row, 'finance.recurring_resumed', {
        pausedAt: row.pausedAt?.toISOString() ?? null,
      });
      await this.generate(tx, auth.session.tenantId, id, auth.user.id);
      return this.view(tx, id);
    });
  }

  /** Encerrar ("Excluir" do modelo ativo): não gera mais; os títulos já gerados ficam e se cancelam um a um. */
  async end(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceRecurringReasonInput,
  ): Promise<FinanceRecurringPayable> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.write');
      assertVersion(row, input.version);
      if (!['active', 'paused'].includes(row.status)) throw new ProblemException('finance.invalid_transition');
      await this.write(tx, id, {
        status: 'ended',
        endedAt: this.clock.now(),
        endedBy: auth.user.id,
        endReason: input.reason,
      });
      await this.record(tx, auth, client, row, 'finance.recurring_ended', { reason: input.reason });
      return this.view(tx, id);
    });
  }

  /** Cancelar ("Excluir" do rascunho ou do modelo a aprovar): nunca gerou título. */
  async cancel(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceRecurringReasonInput,
  ): Promise<FinanceRecurringPayable> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.write');
      assertVersion(row, input.version);
      if (!['draft', 'pending_approval'].includes(row.status)) throw new ProblemException('finance.invalid_transition');
      await this.write(tx, id, {
        status: 'cancelled',
        cancelledAt: this.clock.now(),
        cancelledBy: auth.user.id,
        cancelReason: input.reason,
      });
      await this.record(tx, auth, client, row, 'finance.recurring_cancelled', { reason: input.reason });
      return this.view(tx, id);
    });
  }

  // ---------------------------------------------------------------- geração

  /**
   * Gera os títulos que faltam do modelo ativo: vencimentos a partir da aprovação ou da última retomada (e do primeiro vencimento) até
   * hoje + 30 dias, no fuso da unidade. Um título por mês do modelo (índice único): rodar de novo não duplica, nem com o
   * vencimento adiado. A competência é o mês do modelo (ADR-0056).
   * Devolve os ids criados.
   */
  private async generate(
    tx: TenantTransactionClient,
    tenantId: string,
    id: string,
    actorUserId: string | null,
  ): Promise<string[]> {
    const row = await tx.financeRecurringPayable.findUniqueOrThrow({ where: { id } });
    if (row.status !== 'active' || !row.approvedAt) return [];
    const [since] = await tx.$queryRaw<{ d: Date }[]>`
      SELECT (greatest(${row.approvedAt}::timestamptz, ${row.resumedAt}::timestamptz) AT TIME ZONE u.timezone)::date AS d FROM units u WHERE u.id = ${row.unitId}::uuid`;
    const today = await unitToday(tx, row.unitId);
    const until = new Date(today.getTime() + FINANCE_RECURRING_LEAD_DAYS * 86_400_000);
    const existing = new Set(
      (
        await tx.financeTitle.findMany({ where: { recurringId: id }, select: { recurringMonth: true, dueOn: true } })
      ).map(monthCovered),
    );
    const created: string[] = [];
    for (const due of dueDates(row, until)) {
      if (due < since!.d || existing.has(iso(due).slice(0, 7))) continue;
      const title = await tx.financeTitle.create({
        data: {
          tenantId,
          direction: 'payable',
          unitId: row.unitId,
          legalEntityId: row.legalEntityId,
          origin: 'manual',
          counterpartyKind: row.counterpartyKind,
          supplierId: row.supplierId,
          companyId: row.companyId,
          counterpartyName: row.counterpartyName,
          documentNumber: row.documentNumber,
          description: `${row.description} · ${MONTH_LABEL(due)}`.slice(0, 300),
          categoryId: row.categoryId,
          expectedAccountId: row.expectedAccountId,
          issuedOn: today,
          dueOn: due,
          amount: row.amount,
          installmentNumber: 1,
          installmentCount: 1,
          status: 'approved',
          flags: ['approval_waived'],
          recurringId: id,
          recurringMonth: firstOfMonth(due),
          competenceOn: firstOfMonth(due),
        },
        select: { id: true },
      });
      created.push(title.id);
    }
    if (created.length > 0) {
      await this.audit.record(
        {
          tenantId,
          action: 'finance.recurring_generated',
          outcome: 'success',
          actorUserId,
          unitId: row.unitId,
          unitName: null,
          entityType: 'finance_recurring_payable',
          entityId: id,
          entityLabel: 'Despesa fixa mensal',
          changes: { recurringId: id, titleIds: created },
        },
        tx,
      );
    }
    return created;
  }

  /** Passada do job: os modelos ativos de cada rede. Devolve quantos títulos foram gerados. */
  async runOnce(): Promise<{ tenants: number; generated: number }> {
    const result = { tenants: 0, generated: 0 };
    try {
      for (const tenantId of await this.jobTenants.activeTenantIds()) {
        result.tenants += 1;
        await this.db.runAs({ tenantId, userId: null }, async (tx) => {
          // A lista da rodada envelhece: a rede suspensa no meio dela não ganha despesa nenhuma.
          if (!(await this.jobTenants.stillActive(tx, tenantId))) return;
          const active = await tx.financeRecurringPayable.findMany({
            where: { status: 'active' },
            select: { id: true },
          });
          for (const { id } of active) result.generated += (await this.generate(tx, tenantId, id, null)).length;
        });
      }
      return result;
    } catch (error) {
      this.logger.warn({ err: (error as Error).name }, 'Falha na geração das despesas fixas');
      throw error;
    }
  }
}
