import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  type ConsumableUnit,
  creditReversalProposal,
  type CreditForReversal,
  FISCAL_CREDIT_LOSS_LIMIT,
  type FiscalCredit,
  type FiscalCreditAmounts,
  type FiscalCreditBatchRequestSchema,
  type FiscalCreditBatchResult,
  type FiscalCreditConfirmRequestSchema,
  type FiscalCreditDetail,
  type FiscalCreditEntryKind,
  type FiscalCreditListQueryParsed,
  type FiscalCreditLoss,
  type FiscalCreditLossList,
  type FiscalCreditLossReviewRequest,
  type FiscalCreditLossSource,
  type FiscalCreditPage,
  type FiscalCreditRefuseRequest,
  type FiscalCreditReversalReason,
  type FiscalCreditReverseRequestSchema,
  type FiscalCreditRule,
  type FiscalCreditStatus,
  type FiscalCreditSuggestion,
  type FiscalCreditSummary,
  type FiscalCreditSummaryQuery,
  moneyToCents,
  type ProblemCode,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../../generated/prisma/client.js';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { databaseCodeOf, isUniqueViolation } from '../../../core/db/db-errors.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { CursorCodec, invalidCursor, pageFrom } from '../../../core/pagination/cursor.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { companyRoot, currentMonth, monthOf, monthStart } from '../../accounting/accounting-scope.js';
import { hasAt } from '../../purchases/purchase-rules.js';
import { dateColumn, dateOf, stampOf, userNames } from '../../stock/stock-views.js';
import { assessmentOpenMonth, lockAssessment } from '../assessments/assessment-figures.js';

type ConfirmInput = z.output<typeof FiscalCreditConfirmRequestSchema>;
type BatchInput = z.output<typeof FiscalCreditBatchRequestSchema>;
type ReverseInput = z.output<typeof FiscalCreditReverseRequestSchema>;

const CREDIT_SELECT = {
  id: true,
  legalEntityId: true,
  nfeDocumentId: true,
  itemNumber: true,
  distributionDocumentId: true,
  noteNumber: true,
  referenceOn: true,
  issuerCnpj: true,
  issuerName: true,
  description: true,
  ncm: true,
  serviceCode: true,
  cbsHighlighted: true,
  ibsHighlighted: true,
  suggestion: true,
  rule: true,
  status: true,
  cbsBalance: true,
  ibsBalance: true,
  version: true,
  legalEntity: { select: { cnpj: true, corporateName: true, tradeName: true } },
  distributionDocument: { select: { status: true } },
} as const satisfies Prisma.FiscalCreditSelect;
type CreditRow = Prisma.FiscalCreditGetPayload<{ select: typeof CREDIT_SELECT }>;

const money = (value: Prisma.Decimal | null): string | null => value?.toFixed(2) ?? null;
const noteCancelled = (row: Pick<CreditRow, 'distributionDocument'>): boolean =>
  row.distributionDocument !== null && row.distributionDocument.status !== 'active';

const viewOf = (row: CreditRow): FiscalCredit => ({
  id: row.id,
  legalEntity: {
    id: row.legalEntityId,
    cnpj: row.legalEntity.cnpj,
    name: row.legalEntity.tradeName ?? row.legalEntity.corporateName,
  },
  note: {
    type: row.nfeDocumentId ? 'goods' : 'service',
    id: (row.nfeDocumentId ?? row.distributionDocumentId)!,
    number: row.noteNumber,
    itemNumber: row.itemNumber,
  },
  referenceOn: dateOf(row.referenceOn),
  issuer: { cnpj: row.issuerCnpj, name: row.issuerName },
  description: row.description,
  ncm: row.ncm,
  serviceCode: row.serviceCode,
  highlighted: { cbs: money(row.cbsHighlighted), ibs: money(row.ibsHighlighted) },
  suggestion: row.suggestion as FiscalCreditSuggestion,
  rule: row.rule as FiscalCreditRule,
  status: row.status as FiscalCreditStatus,
  balance: { cbs: row.cbsBalance.toFixed(2), ibs: row.ibsBalance.toFixed(2) },
  noteCancelled: noteCancelled(row),
  version: row.version,
});

const REFUSALS: Readonly<Record<string, ProblemCode>> = {
  fiscal_credit_version: 'resource.version_conflict',
  fiscal_credit_state: 'fiscal.credit_state',
  fiscal_credit_over: 'fiscal.credit_state',
  fiscal_credit_not_found: 'resource.not_found',
  fiscal_credit_loss: 'fiscal.credit_loss_changed',
  fiscal_credit_month_closed: 'fiscal.assessment_month_closed',
};

interface CreditPost extends FiscalCreditAmounts {
  readonly creditId: string;
  readonly version: number;
  readonly kind: FiscalCreditEntryKind;
  readonly reason?: FiscalCreditReversalReason;
  readonly note?: string | null;
  readonly lossReviewId?: string;
  /** O mês da apuração (`AAAA-MM`); sem ele, o de sempre (ADR-0057 §2.3). */
  readonly month?: string | null;
  readonly recordedBy: string;
}

interface LossRow {
  readonly source: FiscalCreditLossSource;
  readonly id: string;
  readonly occurred_at: Date;
  readonly unit_id: string;
  readonly unit_name: string;
  readonly consumable_id: string;
  readonly consumable_name: string;
  readonly consumable_unit: ConsumableUnit;
  readonly quantity: number;
  readonly reason: string | null;
  readonly credits: readonly (CreditForReversal & { readonly version: number; readonly legalEntityId: string })[];
}

/**
 * Créditos de CBS e IBS das compras (ADR-0054 §14). A nota traz a sugestão pronta; aqui o Financeiro confirma, recusa, estorna e
 * decide sobre a perda de insumo. O razão e o saldo só mudam pela `fiscal_credit_post`.
 */
@Injectable()
export class FiscalCreditsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  // ================================================================ leituras

  async list(auth: RequestAuth, query: FiscalCreditListQueryParsed): Promise<FiscalCreditPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('fiscal_credits', owner, query.cursor) : null;
    if (after && !/^\d{4}-\d{2}-\d{2}$/.test(after.name)) throw invalidCursor();
    const where: Prisma.FiscalCreditWhereInput = {
      AND: [
        this.scope(auth, query),
        query.status === 'pending'
          ? { OR: [{ status: { in: ['suggested', 'review'] } }, CANCELLED_CONFIRMED] }
          : query.status
            ? { status: query.status }
            : {},
        after
          ? {
              OR: [
                { referenceOn: { lt: dateColumn(after.name) } },
                { referenceOn: dateColumn(after.name), id: { lt: after.id } },
              ],
            }
          : {},
      ],
    };
    const rows = await this.db.run((tx) =>
      tx.fiscalCredit.findMany({
        where,
        select: CREDIT_SELECT,
        orderBy: [{ referenceOn: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
      }),
    );
    const page = pageFrom(rows, query.limit, (last) =>
      this.cursors.encodeName('fiscal_credits', owner, { name: dateOf(last.referenceOn), id: last.id }),
    );
    return { items: page.items.map(viewOf), nextCursor: page.nextCursor };
  }

  async summary(auth: RequestAuth, query: FiscalCreditSummaryQuery): Promise<FiscalCreditSummary> {
    const scope = this.scope(auth, query);
    return this.db.run(async (tx) => {
      const confirmed = await tx.fiscalCredit.aggregate({
        where: { AND: [scope, { status: 'confirmed' }] },
        _sum: { cbsBalance: true, ibsBalance: true },
      });
      // A nota cancelada não se confirma: fica fora do que espera a confirmação.
      const open = {
        NOT: { distributionDocument: { status: { not: 'active' } } },
      } satisfies Prisma.FiscalCreditWhereInput;
      const suggested = await tx.fiscalCredit.aggregate({
        where: { AND: [scope, { status: 'suggested' }, open] },
        _sum: { cbsHighlighted: true, ibsHighlighted: true },
        _count: true,
      });
      const review = await tx.fiscalCredit.count({ where: { AND: [scope, { status: 'review' }, open] } });
      const cancelledToReverse = await tx.fiscalCredit.count({ where: { AND: [scope, CANCELLED_CONFIRMED] } });
      const losses = await this.pendingLosses(tx, auth, query.unitId);
      return {
        confirmed: {
          cbs: money(confirmed._sum.cbsBalance) ?? '0.00',
          ibs: money(confirmed._sum.ibsBalance) ?? '0.00',
        },
        suggested: {
          cbs: money(suggested._sum.cbsHighlighted) ?? '0.00',
          ibs: money(suggested._sum.ibsHighlighted) ?? '0.00',
          count: suggested._count,
        },
        review,
        cancelledToReverse,
        losses: losses.items.length,
      };
    });
  }

  get(auth: RequestAuth, id: string): Promise<FiscalCreditDetail> {
    return this.db.run((tx) => this.detail(tx, auth, id));
  }

  losses(auth: RequestAuth, unitId?: string): Promise<FiscalCreditLossList> {
    return this.db.run((tx) => this.pendingLosses(tx, auth, unitId));
  }

  // ================================================================ decisões

  async confirm(auth: RequestAuth, client: ClientInfo, id: string, input: ConfirmInput): Promise<FiscalCreditDetail> {
    return this.db.run(async (tx) => {
      this.assertMonth(auth, input.month);
      const credit = await this.decidable(tx, auth, id);
      if (noteCancelled(credit)) {
        throw new ProblemException('fiscal.credit_state', {
          detail: 'A nota foi cancelada: não há crédito a confirmar.',
        });
      }
      const highlighted = {
        cbs: money(credit.cbsHighlighted) ?? '0.00',
        ibs: money(credit.ibsHighlighted) ?? '0.00',
      };
      this.assertWithin(input, highlighted, 'Passa do destacado na nota');
      const differs = input.cbs !== highlighted.cbs || input.ibs !== highlighted.ibs;
      if (!input.note && (differs || credit.status === 'refused' || credit.status === 'reversed')) {
        throw new ProblemException('validation_failed', {
          errors: [
            {
              path: 'note',
              message: differs
                ? 'Explique por que o crédito é menor que o destacado'
                : 'Explique por que o crédito volta a valer',
            },
          ],
        });
      }
      await this.post(tx, {
        creditId: id,
        version: input.version,
        kind: 'confirmation',
        cbs: input.cbs,
        ibs: input.ibs,
        month: input.month,
        note: input.note,
        recordedBy: auth.user.id,
      });
      await this.record(tx, auth, client, 'fiscal.credit_confirmed', credit, {
        cbs: input.cbs,
        ibs: input.ibs,
        ...(input.month ? { month: input.month } : {}),
      });
      return this.detail(tx, auth, id);
    });
  }

  /** Os sugeridos da lista, pelo valor destacado. Ou todos, ou nenhum. */
  async confirmBatch(auth: RequestAuth, client: ClientInfo, input: BatchInput): Promise<FiscalCreditBatchResult> {
    return this.db.run(async (tx) => {
      this.assertMonth(auth, input.month);
      const rows = await tx.fiscalCredit.findMany({
        where: { AND: [this.scope(auth, {}), { id: { in: input.credits.map((c) => c.id) } }] },
        select: CREDIT_SELECT,
        // Sempre na mesma ordem: duas confirmações em lote não se travam.
        orderBy: { id: 'asc' },
      });
      if (rows.length !== input.credits.length) throw new ProblemException('resource.not_found');
      // As empresas do lote, também em ordem: a trava da apuração vem antes da do crédito.
      const roots = [...new Set(rows.map((r) => companyRoot(r.legalEntity.cnpj)))].sort();
      for (const root of roots) await lockAssessment(tx, auth.session.tenantId, root);
      const total = { cbs: 0n, ibs: 0n };
      for (const row of rows) {
        this.assertWriter(auth, row.legalEntityId);
        if (row.status !== 'suggested' || noteCancelled(row)) throw new ProblemException('resource.version_conflict');
        const amounts = { cbs: money(row.cbsHighlighted) ?? '0.00', ibs: money(row.ibsHighlighted) ?? '0.00' };
        await this.post(tx, {
          creditId: row.id,
          version: input.credits.find((c) => c.id === row.id)!.version,
          kind: 'confirmation',
          ...amounts,
          month: input.month,
          recordedBy: auth.user.id,
        });
        total.cbs += moneyToCents(amounts.cbs);
        total.ibs += moneyToCents(amounts.ibs);
      }
      const result = { count: rows.length, cbs: centsToMoney(total.cbs), ibs: centsToMoney(total.ibs) };
      const month = input.month ? { month: input.month } : {};
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.credits_confirmed',
          entityType: 'fiscal_credit',
          entityId: rows[0]!.id,
          entityLabel: `${String(rows.length)} créditos`,
          changes: { ...result, ...month, creditIds: rows.map((r) => r.id) },
        },
        tx,
      );
      return result;
    });
  }

  async refuse(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FiscalCreditRefuseRequest,
  ): Promise<FiscalCreditDetail> {
    return this.db.run(async (tx) => {
      const credit = await this.decidable(tx, auth, id);
      await this.post(tx, {
        creditId: id,
        version: input.version,
        kind: 'refusal',
        cbs: '0.00',
        ibs: '0.00',
        note: input.note,
        recordedBy: auth.user.id,
      });
      await this.record(tx, auth, client, 'fiscal.credit_refused', credit, {});
      return this.detail(tx, auth, id);
    });
  }

  async reverse(auth: RequestAuth, client: ClientInfo, id: string, input: ReverseInput): Promise<FiscalCreditDetail> {
    return this.db.run(async (tx) => {
      this.assertMonth(auth, input.month);
      const credit = await this.decidable(tx, auth, id);
      const balance = { cbs: credit.cbsBalance.toFixed(2), ibs: credit.ibsBalance.toFixed(2) };
      if (credit.status === 'confirmed') {
        this.assertWithin(input, balance, 'Passa do saldo do crédito');
        if (input.reason === 'correction' && (input.cbs !== balance.cbs || input.ibs !== balance.ibs)) {
          throw new ProblemException('validation_failed', {
            errors: [{ path: 'cbs', message: 'A correção estorna o saldo inteiro' }],
          });
        }
      }
      await this.post(tx, {
        creditId: id,
        version: input.version,
        kind: 'reversal',
        cbs: input.cbs,
        ibs: input.ibs,
        reason: input.reason,
        month: input.month,
        note: input.note,
        recordedBy: auth.user.id,
      });
      await this.record(tx, auth, client, 'fiscal.credit_reversed', credit, {
        cbs: input.cbs,
        ibs: input.ibs,
        reversalReason: input.reason,
        ...(input.month ? { month: input.month } : {}),
      });
      return this.detail(tx, auth, id);
    });
  }

  /** A decisão sobre uma perda: estorna o que a pessoa viu, ou registra por que o crédito fica. Uma vez por perda. */
  async reviewLoss(
    auth: RequestAuth,
    client: ClientInfo,
    source: FiscalCreditLossSource,
    id: string,
    input: FiscalCreditLossReviewRequest,
  ): Promise<FiscalCreditLossList> {
    return this.db.run(async (tx) => {
      const [loss] = await this.lossRows(tx, auth, { source, id });
      const proposal = loss && creditReversalProposal(loss.quantity, loss.credits);
      if (!loss || !proposal) throw new ProblemException('fiscal.credit_loss_changed');
      const used = proposal.credits.map((part) => ({
        ...part,
        credit: loss.credits.find((c) => c.creditId === part.creditId)!,
      }));
      for (const part of used) this.assertWriter(auth, part.credit.legalEntityId);
      if (
        input.outcome === 'reversed' &&
        (input.expected.cbs !== proposal.cbs || input.expected.ibs !== proposal.ibs)
      ) {
        throw new ProblemException('fiscal.credit_loss_changed');
      }
      const review = await this.createReview(tx, auth, source, id, input);
      if (input.outcome === 'reversed') {
        for (const part of [...used].sort((a, b) => a.creditId.localeCompare(b.creditId))) {
          await this.post(tx, {
            creditId: part.creditId,
            version: part.credit.version,
            kind: 'reversal',
            cbs: part.cbs,
            ibs: part.ibs,
            reason: 'lost',
            lossReviewId: review,
            recordedBy: auth.user.id,
          });
        }
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: loss.unit_id,
          unitName: loss.unit_name,
          action: 'fiscal.credit_loss_reviewed',
          entityType: 'fiscal_credit',
          entityId: used[0]!.creditId,
          entityLabel: loss.consumable_name,
          changes: {
            outcome: input.outcome,
            quantity: loss.quantity,
            ...(input.outcome === 'reversed'
              ? { cbs: proposal.cbs, ibs: proposal.ibs, creditIds: used.map((p) => p.creditId) }
              : {}),
          },
        },
        tx,
      );
      return this.pendingLosses(tx, auth);
    });
  }

  // ================================================================ apoio

  /** Os CNPJs que a pessoa acompanha; com a unidade, só o dela. */
  private entities(auth: RequestAuth, unitId?: string): string[] {
    const units = auth.units.filter(
      (u) => hasAt(auth.grants, u.id, 'fiscal.read') && (unitId === undefined || u.id === unitId),
    );
    if (unitId !== undefined && units.length === 0) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'unitId', message: 'Selecione uma unidade em que você pode ver notas' }],
      });
    }
    return [...new Set(units.map((u) => u.legalEntityId))];
  }

  private scope(auth: RequestAuth, query: FiscalCreditSummaryQuery): Prisma.FiscalCreditWhereInput {
    return {
      legalEntityId: { in: this.entities(auth, query.unitId) },
      referenceOn: {
        ...(query.from ? { gte: dateColumn(query.from) } : {}),
        ...(query.to ? { lte: dateColumn(query.to) } : {}),
      },
    };
  }

  private assertWriter(auth: RequestAuth, legalEntityId: string): void {
    const allowed = auth.units.some(
      (u) => u.legalEntityId === legalEntityId && hasAt(auth.grants, u.id, 'finance.write'),
    );
    if (!allowed) throw new ProblemException('access.forbidden');
  }

  private async visible(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<CreditRow> {
    const row = await tx.fiscalCredit.findFirst({
      where: { id, legalEntityId: { in: this.entities(auth) } },
      select: CREDIT_SELECT,
    });
    if (!row) throw new ProblemException('resource.not_found');
    return row;
  }

  private async decidable(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<CreditRow> {
    const row = await this.visible(tx, auth, id);
    this.assertWriter(auth, row.legalEntityId);
    return row;
  }

  /** O mês escolhido já começou; o banco confere o mês da nota, o ano de teste e o mês fechado. */
  private assertMonth(auth: RequestAuth, month: string | null): void {
    if (month && month > currentMonth(auth.units, this.clock.now())) {
      throw new ProblemException('validation_failed', {
        errors: [{ path: 'month', message: 'Escolha o mês atual ou um anterior' }],
      });
    }
  }

  private assertWithin(amounts: FiscalCreditAmounts, limit: FiscalCreditAmounts, message: string): void {
    const errors = (['cbs', 'ibs'] as const).flatMap((field) =>
      moneyToCents(amounts[field]) > moneyToCents(limit[field])
        ? [{ path: field, message: `${message} (R$ ${limit[field].replace('.', ',')})` }]
        : [],
    );
    if (errors.length > 0) throw new ProblemException('validation_failed', { errors });
  }

  private async detail(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<FiscalCreditDetail> {
    const row = await this.visible(tx, auth, id);
    const entries = await tx.fiscalCreditEntry.findMany({ where: { creditId: id }, orderBy: { id: 'desc' } });
    const names = await userNames(
      tx,
      entries.map((e) => e.recordedBy),
    );
    return {
      ...viewOf(row),
      entries: entries.map((e) => ({
        id: e.id,
        kind: e.kind as FiscalCreditEntryKind,
        amounts: { cbs: e.cbsAmount.toFixed(2), ibs: e.ibsAmount.toFixed(2) },
        reason: e.reason as FiscalCreditReversalReason | null,
        note: e.note,
        recorded: stampOf(names, e.recordedAt, e.recordedBy)!,
        month: e.month ? monthOf(e.month) : null,
      })),
      openMonth: await assessmentOpenMonth(tx, auth.session.tenantId, companyRoot(row.legalEntity.cnpj)),
    };
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    action: 'fiscal.credit_confirmed' | 'fiscal.credit_refused' | 'fiscal.credit_reversed',
    credit: CreditRow,
    changes: Record<string, string>,
  ): Promise<void> {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        action,
        entityType: 'fiscal_credit',
        entityId: credit.id,
        entityLabel: `NF ${credit.noteNumber}`,
        changes: { number: credit.noteNumber, itemNumber: credit.itemNumber, rule: credit.rule, ...changes },
      },
      tx,
    );
  }

  /** A única porta do razão e do saldo (SECURITY DEFINER, com a linha do crédito travada). */
  private async post(tx: TenantTransactionClient, a: CreditPost): Promise<void> {
    try {
      await tx.$queryRaw`
        SELECT fiscal_credit_post(
          ${a.creditId}::uuid, ${a.version}::int, ${a.kind}::text, ${a.cbs}::numeric, ${a.ibs}::numeric,
          ${a.reason ?? null}::text, ${a.note ?? null}::text, ${a.lossReviewId ?? null}::uuid, ${a.recordedBy}::uuid,
          ${a.month ? monthStart(a.month) : null}::date
        )::text AS id`;
    } catch (error) {
      const code = databaseCodeOf(error);
      if (code === 'fiscal_credit_month') {
        throw new ProblemException('validation_failed', {
          errors: [
            {
              path: 'month',
              message: 'Use o mês da nota ou um depois. O crédito de 2026, ano de teste, fica em 2026.',
            },
          ],
        });
      }
      const problem = code ? REFUSALS[code] : undefined;
      throw problem ? new ProblemException(problem) : error;
    }
  }

  private async createReview(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    source: FiscalCreditLossSource,
    id: string,
    input: FiscalCreditLossReviewRequest,
  ): Promise<string> {
    try {
      const row = await tx.fiscalCreditLossReview.create({
        data: {
          tenantId: auth.session.tenantId,
          ...(source === 'stock' ? { movementId: id } : { transferLineId: id }),
          outcome: input.outcome,
          note: input.outcome === 'kept' ? input.note : null,
          reviewedBy: auth.user.id,
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if (isUniqueViolation(error) || databaseCodeOf(error) === 'fiscal_credit_loss') {
        throw new ProblemException('fiscal.credit_loss_changed');
      }
      throw error;
    }
  }

  private async pendingLosses(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId?: string,
  ): Promise<FiscalCreditLossList> {
    const rows = await this.lossRows(tx, auth, null, unitId);
    const items = rows.slice(0, FISCAL_CREDIT_LOSS_LIMIT).flatMap((row): FiscalCreditLoss[] => {
      const proposal = creditReversalProposal(row.quantity, row.credits);
      return proposal
        ? [
            {
              source: row.source,
              id: row.id,
              occurredAt: row.occurred_at.toISOString(),
              unitName: row.unit_name,
              consumable: { id: row.consumable_id, name: row.consumable_name, unit: row.consumable_unit },
              quantity: row.quantity,
              reason: row.reason,
              proposal,
            },
          ]
        : [];
    });
    return { items, truncated: rows.length > FISCAL_CREDIT_LOSS_LIMIT };
  }

  /**
   * As perdas de insumo sem decisão que têm crédito confirmado, da mais antiga, com os créditos das compras feitas antes delas (da
   * mais recente). O crédito pode ser de outro CNPJ da mesma empresa: a Matriz compra e a Filial perde, e a apuração é uma só.
   */
  private lossRows(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    only: { readonly source: FiscalCreditLossSource; readonly id: string } | null,
    unitId?: string,
  ): Promise<LossRow[]> {
    return this.lossesOf(tx, this.entities(auth, unitId), this.entities(auth), only);
  }

  /** Para a apuração (ADR-0057): quantas perdas com crédito a decidir a empresa tem até o dia. */
  async pendingLossCount(tx: TenantTransactionClient, entities: readonly string[], before: string): Promise<number> {
    const rows = await this.lossesOf(tx, entities, entities, null);
    return rows.filter((r) => dateOf(r.occurred_at) < before && creditReversalProposal(r.quantity, r.credits)).length;
  }

  private lossesOf(
    tx: TenantTransactionClient,
    losing: readonly string[],
    readable: readonly string[],
    only: { readonly source: FiscalCreditLossSource; readonly id: string } | null,
  ): Promise<LossRow[]> {
    return tx.$queryRaw<LossRow[]>`
      WITH losses AS (
        SELECT 'stock' AS source, m.id, m.recorded_at AS occurred_at, m.unit_id, m.legal_entity_id, m.consumable_id,
               -m.quantity AS quantity, m.reason
          FROM consumable_movements m
         WHERE m.kind = 'loss' AND m.legal_entity_id = ANY(${[...losing]}::uuid[])
           AND NOT EXISTS (SELECT 1 FROM consumable_movements r WHERE r.tenant_id = m.tenant_id AND r.reverses_id = m.id)
        UNION ALL
        SELECT 'transfer', c.id, t.resolved_at, t.from_unit_id, t.from_legal_entity_id, c.consumable_id,
               c.quantity_sent - c.quantity_received, NULL
          FROM stock_transfer_consumables c
          JOIN stock_transfers t ON t.tenant_id = c.tenant_id AND t.id = c.transfer_id
         WHERE c.resolution = 'lost' AND t.resolved_at IS NOT NULL AND t.from_legal_entity_id = ANY(${[...losing]}::uuid[])
      ), credits AS (
        SELECT c.id, c.version, c.legal_entity_id, c.note_number, c.issuer_name, c.cbs_balance, c.ibs_balance,
               left(e.cnpj, 8) AS company, i.consumable_id, max(m.recorded_at) AS received_at,
               sum(i.accepted + i.refused)::int AS units
          FROM fiscal_credits c
          JOIN legal_entities e ON e.tenant_id = c.tenant_id AND e.id = c.legal_entity_id
          JOIN nfe_documents d ON d.tenant_id = c.tenant_id AND d.id = c.nfe_document_id
          JOIN stock_receipts r ON r.tenant_id = d.tenant_id AND r.invoice_key = d.access_key AND r.reversed_at IS NULL
          JOIN consumable_receipt_items i
            ON i.tenant_id = r.tenant_id AND i.receipt_id = r.id AND i.invoice_item_number = c.item_number
          JOIN consumable_movements m ON m.tenant_id = i.tenant_id AND m.receipt_item_id = i.id AND m.kind = 'entry'
         WHERE c.status = 'confirmed' AND c.legal_entity_id = ANY(${[...readable]}::uuid[])
         GROUP BY c.id, e.cnpj, i.consumable_id
      )
      SELECT l.source, l.id::text AS id, l.occurred_at, l.unit_id::text AS unit_id, u.name AS unit_name,
             l.consumable_id::text AS consumable_id, co.name AS consumable_name, co.unit AS consumable_unit,
             l.quantity, l.reason, k.credits
        FROM losses l
        JOIN units u ON u.id = l.unit_id
        JOIN legal_entities e ON e.id = l.legal_entity_id
        JOIN consumables co ON co.id = l.consumable_id
       CROSS JOIN LATERAL (
         SELECT jsonb_agg(jsonb_build_object(
                  'creditId', c.id, 'version', c.version, 'legalEntityId', c.legal_entity_id, 'noteNumber', c.note_number,
                  'issuerName', c.issuer_name, 'units', c.units,
                  'confirmed', jsonb_build_object('cbs', x.cbs_amount::text, 'ibs', x.ibs_amount::text),
                  'balance', jsonb_build_object('cbs', c.cbs_balance::text, 'ibs', c.ibs_balance::text))
                ORDER BY c.received_at DESC, c.id DESC) AS credits
           FROM credits c
          CROSS JOIN LATERAL (
            SELECT n.cbs_amount, n.ibs_amount FROM fiscal_credit_entries n
             WHERE n.credit_id = c.id AND n.kind = 'confirmation' ORDER BY n.id DESC LIMIT 1) x
          WHERE c.consumable_id = l.consumable_id AND c.company = left(e.cnpj, 8) AND c.received_at <= l.occurred_at
       ) k
       WHERE k.credits IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM fiscal_credit_loss_reviews v
                          WHERE v.movement_id = l.id OR v.transfer_line_id = l.id)
         AND (${only?.id ?? null}::uuid IS NULL OR (l.id = ${only?.id ?? null}::uuid AND l.source = ${only?.source ?? null}::text))
       ORDER BY l.occurred_at, l.id
       LIMIT ${FISCAL_CREDIT_LOSS_LIMIT + 1}::int`;
  }
}

/** Confirmado, mas a NFS-e foi cancelada ou substituída depois: falta estornar. */
const CANCELLED_CONFIRMED = {
  status: 'confirmed',
  distributionDocument: { status: { not: 'active' } },
} as const satisfies Prisma.FiscalCreditWhereInput;
