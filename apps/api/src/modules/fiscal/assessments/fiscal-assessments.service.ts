import { Injectable } from '@nestjs/common';
import {
  type AssessmentAdjustmentCreateRequestSchema,
  type AssessmentClosing,
  type AssessmentCloseRequestSchema,
  type AssessmentEntity,
  ASSESSMENT_ISSUES,
  type AssessmentIssue,
  type AssessmentIssueKey,
  type AssessmentOfficial,
  type AssessmentOfficialUpdateRequestSchema,
  type AssessmentSplit,
  type AssessmentSplitQuery,
  type AssessmentTax,
  ASSESSMENT_TAX_LABELS,
  ASSESSMENT_TAX_PAYEES,
  ASSESSMENT_TAXES,
  type AssessmentTaxFigures,
  type AssessmentTitle,
  assessmentBalance,
  assessTax,
  centsToMoney,
  type FinanceTitleStatus,
  FISCAL_ASSESSMENT_START,
  type FiscalAssessment,
  type FiscalAssessmentQuery,
  moneyToCents,
  type ProblemCode,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../../generated/prisma/client.js';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { databaseCodeOf, sqlStateOf } from '../../../core/db/db-errors.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import {
  companyRoot,
  currentMonth,
  legalEntityView,
  monthOf,
  monthStart,
  nextMonth,
} from '../../accounting/accounting-scope.js';
import { dateColumn, dateOf, dateOrNull, stampOf, todayIn, userNames } from '../../stock/stock-views.js';
import { saleTaxRules } from '../advance-taxes/sale-taxes.js';
import { FiscalCreditsService } from '../credits/fiscal-credits.service.js';
import {
  assessmentCredits,
  assessmentDebits,
  assessmentOpenMonth,
  centsOf,
  lockAssessment,
  type MonthDebits,
  noTax,
  sumTaxes,
  type TaxCents,
  taxFigures,
  type TaxParts,
} from './assessment-figures.js';

type CloseInput = z.output<typeof AssessmentCloseRequestSchema>;
type AdjustmentInput = z.output<typeof AssessmentAdjustmentCreateRequestSchema>;
type OfficialInput = z.output<typeof AssessmentOfficialUpdateRequestSchema>;
type ClosingRow = Prisma.FiscalAssessmentGetPayload<{ include: { lines: { include: { entities: true } } } }>;

/** A leitura soma todas as vendas da empresa; o fechamento lê de novo antes de gravar. */
const TIMEOUT_MS = 60_000;
/** Quantos meses fechados, para trás, a tela confere se mudaram depois. */
const CHECKED_MONTHS = 12;

const REFUSALS: Readonly<Record<string, ProblemCode>> = {
  fiscal_assessment_order: 'fiscal.assessment_blocked',
  fiscal_assessment_changed: 'fiscal.assessment_changed',
  fiscal_assessment_company: 'resource.not_found',
  fiscal_assessment_month_closed: 'fiscal.assessment_month_closed',
  fiscal_assessment_not_last: 'fiscal.assessment_not_last',
  fiscal_assessment_titles: 'fiscal.assessment_title_partial',
  fiscal_assessment_immutable: 'resource.not_found',
};

const invalidMonth = (message: string) =>
  new ProblemException('validation_failed', { errors: [{ path: 'month', message }] });
const monthEnd = (month: string): string =>
  dateOf(new Date(new Date(`${monthStart(nextMonth(month))}T00:00:00Z`).getTime() - 86_400_000));
const monthsBack = (month: string, count: number): string => {
  const [year = 0, mon = 0] = month.split('-').map(Number);
  return new Date(Date.UTC(year, mon - 1 - count, 1)).toISOString().slice(0, 7);
};
const absolute = (cents: bigint): bigint => (cents < 0n ? -cents : cents);
const perTax = <T>(of: (tax: AssessmentTax) => T): Record<AssessmentTax, T> => ({ cbs: of('cbs'), ibs: of('ibs') });

/**
 * ADR-0057 §2 e §3 — a apuração mensal de CBS e IBS da empresa (Matriz e filiais juntas): o mês aberto é calculado na hora, e o
 * fechado vem do que foi gravado.
 */
@Injectable()
export class FiscalAssessmentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly credits: FiscalCreditsService,
  ) {}

  get(auth: RequestAuth, query: FiscalAssessmentQuery): Promise<FiscalAssessment> {
    return this.db.run((tx) => this.read(tx, auth, query), { timeout: TIMEOUT_MS });
  }

  /** A apuração do mês de um fechamento ou de um ajuste, para a repetição da mesma chave. */
  getOf(auth: RequestAuth, kind: 'closing' | 'adjustment', id: string): Promise<FiscalAssessment> {
    return this.db.run(
      async (tx) => {
        const select = { companyRoot: true, month: true } as const;
        const row =
          kind === 'closing'
            ? await tx.fiscalAssessment.findUnique({ where: { id }, select })
            : await tx.fiscalAssessmentAdjustment.findUnique({ where: { id }, select });
        if (!row) throw new ProblemException('resource.not_found');
        return this.read(tx, auth, { company: row.companyRoot, month: monthOf(row.month) });
      },
      { timeout: TIMEOUT_MS },
    );
  }

  // ================================================================ leitura

  private async companies(tx: TenantTransactionClient) {
    const rows = await tx.legalEntity.findMany({
      select: { id: true, cnpj: true, corporateName: true, tradeName: true },
      orderBy: { cnpj: 'asc' },
    });
    const companies = new Map<string, { root: string; name: string; entities: typeof rows }>();
    for (const row of rows) {
      const root = companyRoot(row.cnpj);
      const company = companies.get(root) ?? { root, name: row.corporateName, entities: [] };
      company.entities.push(row);
      companies.set(root, company);
    }
    return [...companies.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  private async read(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    query: FiscalAssessmentQuery,
  ): Promise<FiscalAssessment> {
    const companies = await this.companies(tx);
    const company = query.company ? companies.find((c) => c.root === query.company) : companies[0];
    if (!company) throw new ProblemException('resource.not_found');
    const now = currentMonth(auth.units, this.clock.now());
    const openMonth = await assessmentOpenMonth(tx, auth.session.tenantId, company.root);
    const month = query.month ?? (openMonth < now && now >= FISCAL_ASSESSMENT_START ? openMonth : now);
    if (month > now) throw invalidMonth('Escolha o mês atual ou um anterior');

    const ids = company.entities.map((e) => e.id);
    const closings = await tx.fiscalAssessment.findMany({
      where: { companyRoot: company.root },
      include: { lines: { include: { entities: true } } },
      orderBy: [{ month: 'desc' }, { id: 'desc' }],
    });
    const valid = closings.filter((c) => c.reopenedAt === null);
    const closing = valid.find((c) => monthOf(c.month) === month);
    const test = month < FISCAL_ASSESSMENT_START;
    // O saldo a recuperar vem do último mês fechado, passando pelos meses abertos até o pedido.
    const chainFrom = test || closing ? month : openMonth;
    const earliest = monthsBack(month, CHECKED_MONTHS);
    const checked = closing ? [closing] : test ? [] : valid.filter((c) => monthOf(c.month) >= earliest);
    const from = [chainFrom, ...checked.map((c) => monthOf(c.month))].sort()[0]!;
    const debits = await assessmentDebits(tx, ids, from, monthEnd(month));
    const adjustments = await tx.fiscalAssessmentAdjustment.findMany({
      where: {
        companyRoot: company.root,
        month: { gte: dateColumn(monthStart(chainFrom)), lte: dateColumn(monthStart(month)) },
        revokedAt: null,
      },
      orderBy: { id: 'asc' },
    });

    const computed = closing
      ? closedFigures(closing)
      : openFigures(month, chainFrom, {
          carried: test ? noTax() : carriedFrom(valid[0]),
          debits,
          credits: await assessmentCredits(tx, ids, chainFrom, month),
          adjustments,
        });
    const ended = month < now;
    const reference = await tx.fiscalAssessmentReference.findFirst({
      where: { companyRoot: company.root, month: dateColumn(monthStart(month)) },
      orderBy: { id: 'desc' },
    });
    const ofMonth = closings.filter((c) => monthOf(c.month) === month);
    const titles = await tx.financeTitle.findMany({
      where: { fiscalAssessmentId: { in: ofMonth.map((c) => c.id) }, status: { not: 'cancelled' } },
      select: {
        id: true,
        fiscalAssessmentId: true,
        assessmentTax: true,
        status: true,
        amount: true,
        settledAmount: true,
        dueOn: true,
      },
      orderBy: { id: 'asc' },
    });

    const found: AssessmentIssue[] = [];
    const add = (
      key: AssessmentIssueKey,
      detail: { count?: number | null; amount?: bigint | null; month?: string } = {},
    ) => {
      const { severity, label } = ASSESSMENT_ISSUES.find((i) => i.key === key)!;
      const amount = detail.amount ?? null;
      found.push({
        key,
        severity,
        label,
        count: detail.count ? detail.count : null,
        amount: amount === null ? null : centsToMoney(amount),
        month: detail.month ?? null,
      });
    };
    if (!closing) {
      const withoutRule = [...(debits.get(month)?.values() ?? [])].reduce((sum, d) => sum + d.withoutRule, 0n);
      if (withoutRule > 0n) add('without_rule', { amount: withoutRule });
    }
    if (!closing && !test) {
      const credit = await this.creditIssues(tx, ids, monthEnd(month));
      if (credit.cancelled > 0) add('credits_to_reverse', { count: credit.cancelled, amount: credit.cancelled_amount });
      if (credit.pending > 0) add('credits_pending', { count: credit.pending, amount: credit.pending_amount });
      const losses = await this.credits.pendingLossCount(tx, ids, monthStart(nextMonth(month)));
      if (losses > 0) add('losses_pending', { count: losses });
    }
    if (!test && ended) {
      if (!reference) add('official_missing');
      else {
        const difference = officialDifference(reference, computed.figures);
        if (difference !== null) add('official_mismatch', { amount: difference });
      }
    }
    for (const c of checked) {
      const at = monthOf(c.month);
      const current = sumTaxes(debits.get(at)?.values() ?? []);
      const change = c.lines.reduce(
        (sum, l) => sum + absolute(current[l.tax as AssessmentTax] - centsOf(l.debits)),
        0n,
      );
      if (change > 0n) add('closed_changed', { amount: change, month: at });
    }
    // O que foi pago por um fechamento reaberto continua pago.
    const excess = ASSESSMENT_TAXES.reduce((sum, tax) => {
      const over = paidBefore(titles, ofMonth, tax) - moneyToCents(computed.figures[tax].payable);
      return over > 0n ? sum + over : sum;
    }, 0n);
    if (excess > 0n) add('overpaid', { amount: excess });

    const names = await userNames(tx, [
      ...closings.flatMap((c) => [c.closedBy, c.reopenedBy]),
      ...adjustments.map((a) => a.recordedBy),
      reference?.recordedBy,
    ]);
    const order = ASSESSMENT_ISSUES.map((i) => i.key);
    return {
      companies: companies.map(({ root, name }) => ({ root, name })),
      company: { root: company.root, name: company.name },
      month,
      openMonth,
      state: test
        ? 'test'
        : closing
          ? 'closed'
          : !ended
            ? 'running'
            : month > openMonth
              ? 'later'
              : found.some((i) => i.severity === 'blocking')
                ? 'blocked'
                : 'ready',
      cbs: computed.figures.cbs,
      ibs: computed.figures.ibs,
      entities: company.entities.map((e): AssessmentEntity => ({
        legalEntity: legalEntityView(e),
        ...perTax((tax) => ({
          debits: centsToMoney(computed.debits.get(e.id)?.[tax] ?? 0n),
          credits: centsToMoney(computed.credits.get(e.id)?.[tax] ?? 0n),
        })),
      })),
      adjustments: adjustments
        .filter((a) => monthOf(a.month) === month)
        .map((a) => ({
          id: a.id,
          tax: a.tax as AssessmentTax,
          amount: a.amount.toFixed(2),
          reason: a.reason,
          recorded: stampOf(names, a.recordedAt, a.recordedBy)!,
        })),
      official: reference && {
        ...officialView(reference),
        informed: stampOf(names, reference.recordedAt, reference.recordedBy)!,
      },
      issues: found.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)),
      titles: titles.map((t): AssessmentTitle => ({
        id: t.id,
        tax: t.assessmentTax as AssessmentTax,
        status: t.status as FinanceTitleStatus,
        amount: t.amount.toFixed(2),
        dueOn: dateOrNull(t.dueOn),
      })),
      closings: closings.map((c): AssessmentClosing => ({
        id: c.id,
        month: monthOf(c.month),
        closed: stampOf(names, c.closedAt, c.closedBy)!,
        note: c.note,
        ...perTax((tax) => {
          const line = c.lines.find((l) => l.tax === tax)!;
          return { payable: line.payable.toFixed(2), carriedOut: line.carriedOut.toFixed(2) };
        }),
        warnings: c.warnings as AssessmentIssueKey[],
        reopened: c.reopenedAt
          ? { ...stampOf(names, c.reopenedAt, c.reopenedBy)!, reason: c.reopenReason ?? '' }
          : null,
        canReopen: c.id === valid[0]?.id,
      })),
    };
  }

  /** Só as notas de 2027 em diante: o crédito do ano de teste não entra em apuração com recolhimento. */
  private async creditIssues(tx: TenantTransactionClient, entities: readonly string[], until: string) {
    const [row] = await tx.$queryRaw<
      { pending: number; pending_amount: bigint; cancelled: number; cancelled_amount: bigint }[]
    >`
      SELECT count(*) FILTER (WHERE x.pending)::int AS pending,
             coalesce(sum(x.highlighted) FILTER (WHERE x.pending) * 100, 0)::bigint AS pending_amount,
             count(*) FILTER (WHERE x.cancelled)::int AS cancelled,
             coalesce(sum(x.balance) FILTER (WHERE x.cancelled) * 100, 0)::bigint AS cancelled_amount
        FROM (SELECT c.status IN ('suggested', 'review') AND coalesce(d.status, 'active') = 'active' AS pending,
                     c.status = 'confirmed' AND coalesce(d.status, 'active') <> 'active' AS cancelled,
                     coalesce(c.cbs_highlighted, 0) + coalesce(c.ibs_highlighted, 0) AS highlighted,
                     c.cbs_balance + c.ibs_balance AS balance
                FROM fiscal_credits c
                LEFT JOIN fiscal_distribution_documents d ON d.tenant_id = c.tenant_id AND d.id = c.distribution_document_id
               WHERE c.legal_entity_id = ANY(${[...entities]}::uuid[])
                 AND c.reference_on BETWEEN ${monthStart(FISCAL_ASSESSMENT_START)}::date AND ${until}::date) x`;
    return row!;
  }

  // ================================================================ fechar e reabrir

  close(auth: RequestAuth, client: ClientInfo, input: CloseInput): Promise<FiscalAssessment> {
    return this.refusing(() =>
      this.db.run(
        async (tx) => {
          await lockAssessment(tx, auth.session.tenantId, input.company);
          const before = await this.read(tx, auth, input);
          if (before.state !== 'ready') throw new ProblemException('fiscal.assessment_blocked');
          const warnings = [...new Set(before.issues.map((i) => i.key))];
          const seen = new Set(input.acknowledged);
          const balance = perTax((tax) => assessmentBalance(before[tax]));
          if (
            seen.size !== warnings.length ||
            warnings.some((key) => !seen.has(key)) ||
            ASSESSMENT_TAXES.some((tax) => moneyToCents(balance[tax]) !== moneyToCents(input.expected[tax]))
          ) {
            throw new ProblemException('fiscal.assessment_changed');
          }
          const debits = before.entities.map((e) => ({
            legalEntityId: e.legalEntity.id,
            cbs: e.cbs.debits,
            ibs: e.ibs.debits,
          }));
          const due = perTax((tax) => ({ due: before[tax].dueOn, estimate: before[tax].estimateDueOn }));
          const [row] = await tx.$queryRaw<{ id: string }[]>`
            SELECT fiscal_assessment_close(${input.company}::text, ${monthStart(input.month)}::date, ${JSON.stringify(debits)}::jsonb,
                                           ${JSON.stringify(due)}::jsonb, ${balance.cbs}::numeric, ${balance.ibs}::numeric,
                                           ${input.note}::text, ${warnings}::text[], ${auth.user.id}::uuid)::text AS id`;
          const month = { companyRoot: input.company, month: dateColumn(monthStart(input.month)) };
          const cancelledTitleIds = await this.cancelUnpaidTitles(
            tx,
            auth,
            month,
            `Apuração de ${monthName(input.month)} fechada de novo`,
          );
          const titleIds = await this.createTitles(tx, auth, row!.id);
          await this.audit.record(
            {
              ...actorOf(auth, client),
              action: 'fiscal.assessment_closed',
              entityType: 'fiscal_assessment',
              entityId: row!.id,
              entityLabel: input.month,
              changes: {
                company: input.company,
                month: input.month,
                ...balance,
                titleIds,
                cancelledTitleIds,
                warnings,
              },
            },
            tx,
          );
          return this.read(tx, auth, input);
        },
        { timeout: TIMEOUT_MS },
      ),
    );
  }

  /**
   * Cancela as contas do mês ainda sem baixa, também as de um fechamento reaberto cuja baixa foi estornada depois. A travada
   * aqui não é paga nem estornada até o fim. Conta paga em parte impede: o resto dela continuaria a pagar ao lado da nova.
   */
  private async cancelUnpaidTitles(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    of: { companyRoot: string; month: Date },
    reason: string,
  ): Promise<string[]> {
    const titles = await tx.$queryRaw<{ id: string; status: string }[]>`
      SELECT t.id, t.status FROM finance_titles t
        JOIN fiscal_assessments a ON a.tenant_id = t.tenant_id AND a.id = t.fiscal_assessment_id
       WHERE a.company_root = ${of.companyRoot} AND a.month = ${of.month}::date AND t.status <> 'cancelled'
       ORDER BY t.id FOR UPDATE OF t`;
    if (titles.some((t) => t.status === 'partially_settled')) {
      throw new ProblemException('fiscal.assessment_title_partial');
    }
    const ids = titles.filter((t) => t.status !== 'settled').map((t) => t.id);
    for (const id of ids) {
      await tx.financeTitle.update({
        where: { id },
        data: {
          status: 'cancelled',
          cancelledAt: this.clock.now(),
          cancelledBy: auth.user.id,
          cancelReason: reason.slice(0, 300),
          version: { increment: 1 },
        },
      });
    }
    return ids;
  }

  /** Uma conta por imposto com saldo, menos o que um fechamento reaberto do mesmo mês já pagou. */
  private async createTitles(tx: TenantTransactionClient, auth: RequestAuth, assessmentId: string): Promise<string[]> {
    const closing = await tx.fiscalAssessment.findUniqueOrThrow({
      where: { id: assessmentId },
      include: { lines: true },
    });
    const earlier = await tx.fiscalAssessment.findMany({
      where: { companyRoot: closing.companyRoot, month: closing.month, reopenedAt: { not: null } },
      select: { id: true, reopenedAt: true },
    });
    const paid = await tx.financeTitle.findMany({
      where: { fiscalAssessmentId: { in: earlier.map((c) => c.id) }, status: 'settled' },
      select: { fiscalAssessmentId: true, assessmentTax: true, settledAmount: true },
    });
    const unit = await tx.unit.findFirst({
      where: { legalEntityId: closing.headLegalEntityId, status: 'active' },
      select: { id: true, timezone: true },
      orderBy: { createdAt: 'asc' },
    });
    const category = await tx.financeCategory.findFirst({
      where: { systemKey: 'consumption_taxes' },
      select: { id: true },
    });
    const month = monthOf(closing.month);
    const today = unit && todayIn(unit.timezone, this.clock.now());
    const ids: string[] = [];
    for (const tax of ASSESSMENT_TAXES) {
      const line = closing.lines.find((l) => l.tax === tax)!;
      const amount = centsOf(line.payable) - paidBefore(paid, earlier, tax);
      if (amount <= 0n) continue;
      if (!unit || !today) {
        throw new ProblemException('fiscal.assessment_blocked', {
          detail: 'A empresa não tem unidade ativa para receber a conta a pagar. Cadastre a unidade e feche de novo.',
        });
      }
      const { id } = await tx.financeTitle.create({
        data: {
          tenantId: auth.session.tenantId,
          direction: 'payable',
          unitId: unit.id,
          legalEntityId: closing.headLegalEntityId,
          origin: 'tax_assessment',
          fiscalAssessmentId: closing.id,
          assessmentTax: tax,
          counterpartyKind: 'other',
          counterpartyName: ASSESSMENT_TAX_PAYEES[tax],
          description: `${ASSESSMENT_TAX_LABELS[tax]} de ${monthName(month)}`,
          categoryId: category?.id ?? null,
          issuedOn: dateColumn(today),
          competenceOn: closing.month,
          // Pagar tudo até a data da estimativa dispensa a estimativa (Ato Conjunto RFB/CGIBS 15/2026, art. 4º, § 8º). Passada
          // a data, vale o vencimento do saldo.
          dueOn: line.estimateDueOn && dateOf(line.estimateDueOn) >= today ? line.estimateDueOn : line.dueOn,
          amount: centsToMoney(amount),
          status: 'open',
          createdBy: auth.user.id,
        },
        select: { id: true },
      });
      ids.push(id);
    }
    return ids;
  }

  reopen(auth: RequestAuth, client: ClientInfo, id: string, reason: string): Promise<FiscalAssessment> {
    return this.refusing(() =>
      this.db.run(
        async (tx) => {
          const closing = await tx.fiscalAssessment.findUnique({ where: { id } });
          if (!closing) throw new ProblemException('resource.not_found');
          await lockAssessment(tx, auth.session.tenantId, closing.companyRoot);
          const month = monthOf(closing.month);
          const cancelledTitleIds = await this.cancelUnpaidTitles(
            tx,
            auth,
            closing,
            `Apuração de ${monthName(month)} reaberta: ${reason}`,
          );
          await tx.$executeRaw`SELECT fiscal_assessment_reopen(${id}::uuid, ${reason}::text, ${auth.user.id}::uuid)`;
          await this.audit.record(
            {
              ...actorOf(auth, client),
              action: 'fiscal.assessment_reopened',
              entityType: 'fiscal_assessment',
              entityId: id,
              entityLabel: month,
              changes: { company: closing.companyRoot, month, cancelledTitleIds },
            },
            tx,
          );
          return this.read(tx, auth, { company: closing.companyRoot, month });
        },
        { timeout: TIMEOUT_MS },
      ),
    );
  }

  // ================================================================ ajustes e valores da Receita

  adjust(auth: RequestAuth, client: ClientInfo, input: AdjustmentInput): Promise<FiscalAssessment> {
    return this.refusing(() =>
      this.db.run(
        async (tx) => {
          this.assertCollected(auth, input.month);
          const { id } = await tx.fiscalAssessmentAdjustment.create({
            data: {
              tenantId: auth.session.tenantId,
              companyRoot: input.company,
              month: dateColumn(monthStart(input.month)),
              tax: input.tax,
              amount: input.amount,
              reason: input.reason,
              recordedAt: this.clock.now(),
              recordedBy: auth.user.id,
            },
            select: { id: true },
          });
          await this.recordAdjustment(tx, auth, client, id, 'fiscal.assessment_adjusted', input);
          return this.read(tx, auth, input);
        },
        { timeout: TIMEOUT_MS },
      ),
    );
  }

  revoke(auth: RequestAuth, client: ClientInfo, id: string, reason: string): Promise<FiscalAssessment> {
    return this.refusing(() =>
      this.db.run(
        async (tx) => {
          const row = await tx.fiscalAssessmentAdjustment.findUnique({ where: { id } });
          if (!row || row.revokedAt) throw new ProblemException('resource.not_found');
          await tx.fiscalAssessmentAdjustment.update({
            where: { id },
            data: { revokedAt: this.clock.now(), revokedBy: auth.user.id, revokeReason: reason },
          });
          const target = { company: row.companyRoot, month: monthOf(row.month) };
          await this.recordAdjustment(tx, auth, client, id, 'fiscal.assessment_adjustment_revoked', {
            ...target,
            tax: row.tax as AssessmentTax,
            amount: row.amount.toFixed(2),
          });
          return this.read(tx, auth, target);
        },
        { timeout: TIMEOUT_MS },
      ),
    );
  }

  private recordAdjustment(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    action: 'fiscal.assessment_adjusted' | 'fiscal.assessment_adjustment_revoked',
    input: Pick<AdjustmentInput, 'company' | 'month' | 'tax' | 'amount'>,
  ): Promise<void> {
    return this.audit.record(
      {
        ...actorOf(auth, client),
        action,
        entityType: 'fiscal_assessment_adjustment',
        entityId: id,
        entityLabel: input.month,
        changes: { company: input.company, month: input.month, tax: input.tax, amount: input.amount },
      },
      tx,
    );
  }

  /** O que a Receita mostrou: vale o último informado, também depois do fechamento. */
  informOfficial(auth: RequestAuth, client: ClientInfo, input: OfficialInput): Promise<FiscalAssessment> {
    return this.db.run(
      async (tx) => {
        this.assertCollected(auth, input.month);
        const entity = await tx.legalEntity.findFirst({
          where: { cnpj: { startsWith: input.company } },
          select: { id: true },
        });
        if (!entity) throw new ProblemException('resource.not_found');
        const { id } = await tx.fiscalAssessmentReference.create({
          data: {
            tenantId: auth.session.tenantId,
            companyRoot: input.company,
            month: dateColumn(monthStart(input.month)),
            cbsDebits: input.cbs.debits,
            cbsCredits: input.cbs.credits,
            cbsBalance: input.cbs.balance,
            ibsDebits: input.ibs.debits,
            ibsCredits: input.ibs.credits,
            ibsBalance: input.ibs.balance,
            recordedAt: this.clock.now(),
            recordedBy: auth.user.id,
          },
          select: { id: true },
        });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            action: 'fiscal.assessment_official_informed',
            entityType: 'fiscal_assessment',
            entityId: id,
            entityLabel: input.month,
            changes: {
              company: input.company,
              month: input.month,
              cbs: input.cbs.balance,
              ibs: input.ibs.balance,
            },
          },
          tx,
        );
        return this.read(tx, auth, input);
      },
      { timeout: TIMEOUT_MS },
    );
  }

  private assertCollected(auth: RequestAuth, month: string): void {
    if (month < FISCAL_ASSESSMENT_START) throw invalidMonth('Os meses de 2026 são de teste e só se consultam');
    if (month > currentMonth(auth.units, this.clock.now())) throw invalidMonth('Escolha o mês atual ou um anterior');
  }

  // ================================================================ vacina e aplicação separadas

  /**
   * ADR-0057 §7, só comparação, sobre as doses e os serviços do mês: hoje o preço inteiro é serviço; separadas, só a aplicação
   * seria tributada, e a vacina teria alíquota zero.
   */
  split(auth: RequestAuth, query: AssessmentSplitQuery): Promise<AssessmentSplit> {
    return this.db.run(
      async (tx) => {
        if (query.month > currentMonth(auth.units, this.clock.now())) {
          throw invalidMonth('Escolha o mês atual ou um anterior');
        }
        const company = (await this.companies(tx)).find((c) => c.root === query.company);
        if (!company) throw new ProblemException('resource.not_found');
        const ids = company.entities.map((e) => e.id);
        // Por dose: o ajuste posterior do preço cai na vacina, e o estorno desfaz a aplicação inteira.
        const rows = await tx.$queryRaw<
          { legal_entity_id: string; tax_on: string; doses: number; whole: bigint; fee: bigint }[]
        >`
          SELECT x.legal_entity_id, x.origin_on::text AS tax_on, sum(x.doses)::int AS doses,
                 (sum(x.amount) * 100)::bigint AS whole,
                 (sum(CASE WHEN x.application_id IS NULL THEN x.amount
                           ELSE sign(x.doses) * least(abs(x.amount), ${query.applicationFee}::numeric) END) * 100)::bigint AS fee
            FROM (SELECT r.legal_entity_id, r.origin_on, r.application_id, CASE WHEN r.application_id IS NULL THEN r.id END AS service,
                         sum(r.doses) AS doses, sum(r.amount) AS amount
                    FROM sale_revenue_entries r
                   WHERE r.legal_entity_id = ANY(${ids}::uuid[])
                     AND r.recognized_on BETWEEN ${monthStart(query.month)}::date AND ${monthEnd(query.month)}::date
                   GROUP BY 1, 2, 3, 4) x
           GROUP BY 1, 2`;
        const taxOf = await saleTaxRules(tx, ids);
        const sides = { whole: { base: 0n, ...noTax() }, fee: { base: 0n, ...noTax() } };
        let withoutRule = 0n;
        for (const row of rows) {
          for (const key of ['whole', 'fee'] as const) {
            const cents = row[key];
            const tax = taxOf.get(row.legal_entity_id)!(absolute(cents), row.tax_on);
            if (!tax) {
              if (key === 'whole') withoutRule += absolute(cents);
              continue;
            }
            const sign = cents < 0n ? -1n : 1n;
            sides[key].base += cents;
            sides[key].cbs += sign * tax.cbsCents;
            sides[key].ibs += sign * tax.ibsCents;
          }
        }
        const view = (side: TaxCents & { base: bigint }) => {
          const positive = (cents: bigint) => centsToMoney(cents > 0n ? cents : 0n);
          return { base: positive(side.base), cbs: positive(side.cbs), ibs: positive(side.ibs) };
        };
        return {
          month: query.month,
          applicationFee: centsToMoney(moneyToCents(query.applicationFee)),
          doses: Math.max(
            0,
            rows.reduce((sum, r) => sum + r.doses, 0),
          ),
          together: view(sides.whole),
          separate: view(sides.fee),
          withoutRule: centsToMoney(withoutRule),
        };
      },
      { timeout: TIMEOUT_MS },
    );
  }

  private async refusing<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const problem = REFUSALS[databaseCodeOf(error) ?? ''];
      if (problem) throw new ProblemException(problem);
      if (['40001', '40P01'].includes(sqlStateOf(error) ?? '')) {
        throw new ProblemException('fiscal.assessment_changed');
      }
      throw error;
    }
  }
}

// ==================================================================== contas

interface Figures {
  readonly figures: Record<AssessmentTax, AssessmentTaxFigures>;
  /** Por CNPJ. */
  readonly debits: ReadonlyMap<string, TaxCents>;
  readonly credits: ReadonlyMap<string, TaxCents>;
}

const carriedFrom = (closing: ClosingRow | undefined): TaxCents => ({
  ...noTax(),
  ...Object.fromEntries((closing?.lines ?? []).map((l) => [l.tax, centsOf(l.carriedOut)])),
});

/** Mês a mês, do primeiro aberto ao pedido: o saldo a recuperar de um entra no seguinte. */
function openFigures(
  month: string,
  from: string,
  input: {
    readonly carried: TaxCents;
    readonly debits: ReadonlyMap<string, ReadonlyMap<string, MonthDebits>>;
    readonly credits: ReadonlyMap<string, ReadonlyMap<string, TaxCents>>;
    readonly adjustments: readonly { month: Date; tax: string; amount: { toFixed(d: number): string } }[];
  },
): Figures {
  const partsOf = (at: string, tax: AssessmentTax, carriedIn: bigint): TaxParts => ({
    carriedIn,
    debits: sumTaxes(input.debits.get(at)?.values() ?? [])[tax],
    credits: sumTaxes(input.credits.get(at)?.values() ?? [])[tax],
    adjustments: input.adjustments
      .filter((a) => monthOf(a.month) === at && a.tax === tax)
      .reduce((sum, a) => sum + centsOf(a.amount), 0n),
  });
  const figures = perTax((tax) => {
    let carried = input.carried[tax];
    for (let at = from; at < month; at = nextMonth(at)) carried = assessTax(partsOf(at, tax, carried)).carriedOut;
    return taxFigures(tax, month, partsOf(month, tax, carried));
  });
  return {
    figures,
    debits: input.debits.get(month) ?? new Map<string, TaxCents>(),
    credits: input.credits.get(month) ?? new Map<string, TaxCents>(),
  };
}

function closedFigures(closing: ClosingRow): Figures {
  const debits = new Map<string, TaxCents>();
  const credits = new Map<string, TaxCents>();
  const put = (map: Map<string, TaxCents>, id: string, tax: AssessmentTax, cents: bigint) =>
    map.set(id, { ...(map.get(id) ?? noTax()), [tax]: cents });
  const figures = perTax((tax) => {
    const line = closing.lines.find((l) => l.tax === tax)!;
    for (const e of line.entities) {
      put(debits, e.legalEntityId, tax, centsOf(e.debits));
      put(credits, e.legalEntityId, tax, centsOf(e.credits));
    }
    return {
      carriedIn: line.carriedIn.toFixed(2),
      debits: line.debits.toFixed(2),
      credits: line.credits.toFixed(2),
      adjustments: line.adjustments.toFixed(2),
      payable: line.payable.toFixed(2),
      carriedOut: line.carriedOut.toFixed(2),
      dueOn: dateOf(line.dueOn),
      estimateDueOn: dateOrNull(line.estimateDueOn),
    };
  });
  return { figures, debits, credits };
}

/** "2027-01" vira "01/2027". */
const monthName = (month: string): string => `${month.slice(5)}/${month.slice(0, 4)}`;

const paidBefore = (
  titles: readonly {
    fiscalAssessmentId: string | null;
    assessmentTax: string | null;
    settledAmount: { toFixed(d: number): string };
  }[],
  closings: readonly { id: string; reopenedAt: Date | null }[],
  tax: AssessmentTax,
): bigint => {
  const reopened = new Set(closings.filter((c) => c.reopenedAt !== null).map((c) => c.id));
  return titles
    .filter((t) => t.assessmentTax === tax && reopened.has(t.fiscalAssessmentId ?? ''))
    .reduce((sum, t) => sum + centsOf(t.settledAmount), 0n);
};

type ReferenceRow = Prisma.FiscalAssessmentReferenceGetPayload<object>;
const officialView = (r: ReferenceRow): Pick<AssessmentOfficial, AssessmentTax> => ({
  cbs: { debits: r.cbsDebits.toFixed(2), credits: r.cbsCredits.toFixed(2), balance: r.cbsBalance.toFixed(2) },
  ibs: { debits: r.ibsDebits.toFixed(2), credits: r.ibsCredits.toFixed(2), balance: r.ibsBalance.toFixed(2) },
});

/** A diferença dos saldos; nula quando débitos, créditos e saldos conferem. */
function officialDifference(
  reference: ReferenceRow,
  figures: Record<AssessmentTax, AssessmentTaxFigures>,
): bigint | null {
  const official = officialView(reference);
  let difference = 0n;
  let same = true;
  for (const tax of ASSESSMENT_TAXES) {
    const gap = (a: string, b: string) => absolute(moneyToCents(a) - moneyToCents(b));
    const balance = gap(official[tax].balance, assessmentBalance(figures[tax]));
    difference += balance;
    if (
      balance > 0n ||
      gap(official[tax].debits, figures[tax].debits) > 0n ||
      gap(official[tax].credits, figures[tax].credits) > 0n
    ) {
      same = false;
    }
  }
  return same ? null : difference;
}
