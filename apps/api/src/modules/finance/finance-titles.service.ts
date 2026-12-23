import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  FINANCE_TITLE_CANCELLABLE_ORIGINS,
  FINANCE_TITLE_EDITABLE_ORIGINS,
  FINANCE_TITLE_OPEN_STATUSES,
  FINANCE_TITLE_PAYMENT_ONLY_ORIGINS,
  FINANCE_TITLE_DIRECTION_LABELS,
  INVOICE_TOTAL_TOLERANCE_CENTS,
  FINANCE_TITLE_ORIGIN_LABELS,
  type FinanceDueWindow,
  type FinanceTitle,
  type FinanceTitleCreateRequestSchema,
  type FinanceTitleDirection,
  type FinanceTitleFlag,
  type FinanceTitleList,
  type FinanceTitleListItem,
  type FinanceTitleListQueryParsed,
  type FinanceTitleOrder,
  type FinanceTitleOrigin,
  type FinanceTitlePage,
  type FinanceTitlePaymentKey,
  type FinanceTitleSearchInput,
  type FinanceTitleSettledCreateRequestSchema,
  type FinanceTitleStatus,
  type FinanceTitleSettlement,
  type FinanceTitleSummary,
  type FinanceTitleSummaryQuery,
  type FinanceTitleUpdateRequestSchema,
  type FinanceTransfer,
  moneyToCents,
  type ProblemCode,
  SALE_INCOME_CATEGORY_KEYS,
  SettlementBatchCreateRequestSchema,
  type SettlementLinkKind,
  splitInstallments,
  suggestWithholdings,
  type TitleWithholdings,
  withholdingsCents,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { PaymentKeyCipher } from '../../core/crypto/payment-key.js';
import { databaseCodeOf } from '../../core/db/db-errors.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { sql } from '../../core/tenancy/sql.js';
import { TenantContext } from '../../core/tenancy/tenant-context.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { noChanges } from '../catalog/catalog.service.js';
import { unitToday } from '../cash/cash.service.js';
import { CONTRACT_SELECT, contractStates, valuesAtIssue } from '../companies/contract-state.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { addMonthsClamped } from '../sales/sale-invoice.js';
import { contractWithholdings } from '../companies/contract-withholdings.js';
import { CATEGORY_RULE_SELECT, expenseCategoryRefusal } from './finance-category-rules.js';
import { counterpartyOf } from './finance-counterparty.js';
import { assertNotDuplicated } from './finance-duplicates.js';
import {
  FinanceSettlementsService,
  type FinanceTransferCreateInput,
  TITLES_NEEDING_APPROVAL,
} from './finance-settlements.service.js';
import { assertPaymentCodesFree } from './payment-codes.js';
import { plainSql, plainText } from './plain-text.js';
import { storedWithholdings, withholdingItems, withholdingsLeft } from './withholdings.js';

export type FinanceTitleCreateInput = z.output<typeof FinanceTitleCreateRequestSchema>;
export type FinanceTitleUpdateInput = z.output<typeof FinanceTitleUpdateRequestSchema>;
export type FinanceTitleSettledCreateInput = z.output<typeof FinanceTitleSettledCreateRequestSchema>;
type TitleRow = Prisma.FinanceTitleGetPayload<object>;
type ManualCounterparty = Pick<
  Prisma.FinanceTitleUncheckedCreateInput,
  'counterpartyKind' | 'counterpartyName' | 'supplierId' | 'companyId'
>;

/** Contraparte do lançamento manual (2.4.11): fornecedor ou empresa ativos, ou texto; o nome fica gravado. */
export async function manualCounterparty(
  tx: TenantTransactionClient,
  counterparty: FinanceTitleCreateInput['counterparty'],
): Promise<ManualCounterparty> {
  if (counterparty.kind === 'supplier') {
    const supplier = await tx.supplier.findUnique({
      where: { id: counterparty.supplierId },
      select: { id: true, corporateName: true, status: true },
    });
    if (supplier?.status !== 'active') throw fieldError('counterparty.supplierId', 'Selecione um fornecedor ativo');
    return { counterpartyKind: 'supplier', supplierId: supplier.id, counterpartyName: supplier.corporateName };
  }
  if (counterparty.kind === 'company') {
    const company = await tx.clientCompany.findUnique({
      where: { id: counterparty.companyId },
      select: { id: true, corporateName: true, status: true },
    });
    if (company?.status !== 'active') throw fieldError('counterparty.companyId', 'Selecione uma empresa ativa');
    return { counterpartyKind: 'company', companyId: company.id, counterpartyName: company.corporateName };
  }
  return { counterpartyKind: 'other', counterpartyName: counterparty.name };
}

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);
/**
 * Rótulo do título na auditoria, gerado pelo servidor (revisão da 4b, S8): a descrição do lançamento manual
 * é texto livre e pode trazer um nome.
 */
export const titleLabel = (row: {
  direction: string;
  origin: string;
  installmentNumber: number;
  installmentCount: number;
}) =>
  `${FINANCE_TITLE_DIRECTION_LABELS[row.direction as FinanceTitleDirection]} · ${
    FINANCE_TITLE_ORIGIN_LABELS[row.origin as FinanceTitleOrigin]
  } · parcela ${String(row.installmentNumber)}/${String(row.installmentCount)}`;
const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(m2(v));
const dateOf = (d: Date): string => d.toISOString().slice(0, 10);
const dateColumn = (v: string): Date => new Date(`${v}T00:00:00Z`);
const monthColumn = (month: string | null): Date | null => (month ? dateColumn(`${month}-01`) : null);
/** ADR-0056: o mês em que a conta entra no resultado (a mesma regra de `accounting_title_date`). */
const competenceOf = (r: Pick<TitleRow, 'competenceOn' | 'recurringId' | 'dueOn' | 'issuedOn'>): string =>
  dateOf(r.competenceOn ?? (r.recurringId ? r.dueOn : null) ?? r.issuedOn).slice(0, 7);
/** ADR-0064: a janela "Próximos 7 dias" e o teto de títulos que uma busca por texto alcança. */
const DUE_SOON_DAYS = 7;
const SEARCH_LIMIT = 5000;
/** Fim da ordem por vencimento (os sem vencimento vêm por último). */
const NO_DUE = '9999-12-31';

const EDITABLE = new Set<string>(FINANCE_TITLE_EDITABLE_ORIGINS);
const CANCELLABLE = new Set<string>(FINANCE_TITLE_CANCELLABLE_ORIGINS);
const OPEN = new Set<string>(FINANCE_TITLE_OPEN_STATUSES);
/** ADR-0057: a conta da apuração só muda no vencimento, na conta prevista, no documento e no código de pagamento. */
const PAYMENT_ONLY = new Set<string>(FINANCE_TITLE_PAYMENT_ONLY_ORIGINS);
const PAYMENT_FIELDS = new Set(['dueOn', 'expectedAccountId', 'documentNumber']);

const DATABASE_PROBLEMS: Record<string, ProblemCode> = {
  finance_invalid_transition: 'finance.invalid_transition',
  finance_title_locked: 'finance.invalid_transition',
  finance_post_review: 'finance.invalid_transition',
  finance_schedule_version: 'finance.preview_changed',
  finance_schedule_locked: 'finance.schedule_locked',
  finance_schedule_total: 'finance.schedule_total',
};

/** A pagar que ainda espera a aprovação de outra pessoa antes da baixa (decisão 12). */
export const needsApproval = (r: TitleRow): boolean =>
  r.direction === 'payable' &&
  TITLES_NEEDING_APPROVAL.has(r.origin) &&
  !r.flags.includes('approval_waived') &&
  (r.status === 'to_review' || r.status === 'open');

/**
 * Títulos a receber e a pagar (M06 2.4.10 e 2.4.11, Etapa 4b). Ler com `finance.read` nas unidades do
 * título; lançar, editar, conferir e ver a chave da devolução com `finance.write` na unidade; aprovar e
 * cancelar com `finance.approve` (rede), sempre outra pessoa. Regras de novo no gatilho `finance_titles_guard`.
 */
@Injectable()
export class FinanceTitlesService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly keys: PaymentKeyCipher,
    private readonly settlements: FinanceSettlementsService,
    private readonly context: TenantContext,
  ) {}

  private readable(auth: RequestAuth): string[] {
    return unitsWith(auth.grants, auth.units, 'finance.read');
  }

  /** Dia de hoje em cada unidade (o vencido é pelo dia da unidade). */
  private async todays(tx: TenantTransactionClient): Promise<Map<string, string>> {
    const rows = await tx.$queryRaw<{ id: string; d: Date }[]>`
      SELECT id::text, (now() AT TIME ZONE timezone)::date AS d FROM units`;
    return new Map(rows.map((r) => [r.id, dateOf(r.d)]));
  }

  /**
   * As contas que esta pessoa não aprova (decisão 12): lançou, conferiu ou mudou o valor. Nas parcelas da mesma conta, quem lançou
   * ou mudou o valor de uma não aprova as outras (ADR-0064). A regra é uma só para recusar a aprovação e para avisar na tela.
   */
  private async involvedIn(
    tx: TenantTransactionClient,
    userId: string | null,
    rows: readonly TitleRow[],
  ): Promise<Set<string>> {
    if (!userId) return new Set();
    const groups = [...new Set(rows.map((r) => r.groupId).filter((x): x is string => !!x))];
    const mine = groups.length
      ? await tx.financeTitle.findMany({
          where: { groupId: { in: groups }, OR: [{ createdBy: userId }, { amountChangedBy: userId }] },
          select: { groupId: true },
          distinct: ['groupId'],
        })
      : [];
    const involved = new Set(mine.map((r) => r.groupId));
    return new Set(
      rows
        .filter(
          (r) =>
            [r.createdBy, r.reviewedBy, r.amountChangedBy].includes(userId) ||
            (r.groupId !== null && involved.has(r.groupId)),
        )
        .map((r) => r.id),
    );
  }

  // ---------------------------------------------------------------- visão

  async views(tx: TenantTransactionClient, rows: readonly TitleRow[], detail = true): Promise<FinanceTitle[]> {
    if (rows.length === 0) return [];
    const extras = detail ? await this.detailExtras(tx, rows) : null;
    const ids = (pick: (r: TitleRow) => string | null) => [...new Set(rows.map(pick).filter((x): x is string => !!x))];
    const [units, sales, categories, accounts, users, refunds, today, involved] = await Promise.all([
      tx.unit.findMany({ where: { id: { in: ids((r) => r.unitId) } }, select: { id: true, name: true } }),
      tx.sale.findMany({ where: { id: { in: ids((r) => r.saleId) } }, select: { id: true, number: true } }),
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
              ...ids((r) => r.reviewedBy),
              ...ids((r) => r.approvedBy),
              ...ids((r) => r.cancelledBy),
              ...ids((r) => r.writtenOffBy),
              ...ids((r) => r.amountChangedBy),
              ...ids((r) => r.chargesAuthorizedBy),
              ...ids((r) => r.postReviewedBy),
            ],
          },
        },
        select: { id: true, name: true },
      }),
      tx.saleRefund.findMany({
        where: { id: { in: ids((r) => r.refundId) } },
        select: { id: true, paymentKeyHint: true },
      }),
      this.todays(tx),
      this.involvedIn(tx, this.context.get()?.userId ?? null, rows.filter(needsApproval)),
    ]);
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    const saleNumber = new Map(sales.map((s) => [s.id, s.number]));
    const category = new Map(categories.map((c) => [c.id, c]));
    const account = new Map(accounts.map((a) => [a.id, a]));
    const userName = new Map(users.map((u) => [u.id, u.name]));
    const keyHint = new Map(refunds.map((r) => [r.id, r.paymentKeyHint]));
    const stamp = (at: Date | null, by: string | null) =>
      at ? { at: at.toISOString(), userId: by, name: by ? (userName.get(by) ?? '') : '' } : null;
    return rows.map((r) => {
      const status = r.status as FinanceTitleStatus;
      // Decisão 31: o abatido sai do que falta baixar.
      const open = cents(r.netAmount ?? r.amount) - cents(r.settledAmount) - cents(r.writtenOffAmount);
      const dueOn = r.dueOn ? dateOf(r.dueOn) : null;
      const hint = r.refundId ? keyHint.get(r.refundId) : null;
      return {
        id: r.id,
        direction: r.direction as FinanceTitleDirection,
        origin: r.origin as FinanceTitleOrigin,
        status,
        unitId: r.unitId,
        unitName: unitName.get(r.unitId) ?? '',
        legalEntityId: r.legalEntityId,
        saleId: r.saleId,
        saleNumber: r.saleId ? (saleNumber.get(r.saleId) ?? null) : null,
        counterparty: counterpartyOf(r),
        documentNumber: r.documentNumber,
        description: r.description,
        category: r.categoryId ? (category.get(r.categoryId) ?? null) : null,
        expectedAccount: r.expectedAccountId ? (account.get(r.expectedAccountId) ?? null) : null,
        issuedOn: dateOf(r.issuedOn),
        competence: competenceOf(r),
        dueOn,
        amount: m2(r.amount),
        feeAmount: r.feeAmount ? m2(r.feeAmount) : null,
        netAmount: r.netAmount ? m2(r.netAmount) : null,
        settledAmount: m2(r.settledAmount),
        openAmount: centsToMoney(status === 'cancelled' || open < 0n ? 0n : open),
        withholdingAmount: centsToMoney(withholdingsCents(withholdingItems(r.withholdings))),
        installment: r.installmentNumber,
        installments: r.installmentCount,
        groupId: r.groupId,
        flags: r.flags as FinanceTitleFlag[],
        overdue: OPEN.has(status) && dueOn !== null && open > 0n && dueOn < (today.get(r.unitId) ?? dueOn),
        approvalRequired: needsApproval(r),
        approvalNeedsOther: involved.has(r.id),
        version: r.version,
        createdAt: r.createdAt.toISOString(),
        paymentKeyMasked: hint ? `•••• ${hint}` : null,
        paymentCode: r.paymentCode,
        created: stamp(r.createdAt, r.createdBy),
        reviewed: stamp(r.reviewedAt, r.reviewedBy),
        approved: stamp(r.approvedAt, r.approvedBy),
        cancelled: r.cancelledAt ? { ...stamp(r.cancelledAt, r.cancelledBy)!, reason: r.cancelReason ?? '' } : null,
        settlements: extras?.settlements.get(r.id) ?? [],
        amountChangedBy: r.amountChangedBy
          ? { userId: r.amountChangedBy, name: userName.get(r.amountChangedBy) ?? '' }
          : null,
        writtenOff: r.writtenOffAt
          ? {
              ...stamp(r.writtenOffAt, r.writtenOffBy)!,
              reason: r.writeOffReason ?? '',
              amount: m2(r.writtenOffAmount),
            }
          : null,
        chargesAuthorization:
          r.chargesAuthorizedAt && r.chargesAuthorizedAmount
            ? {
                ...stamp(r.chargesAuthorizedAt, r.chargesAuthorizedBy)!,
                reason: r.chargesAuthorizationReason ?? '',
                amount: m2(r.chargesAuthorizedAmount),
              }
            : null,
        lateCharges: extras?.lateCharges.get(r.id) ?? null,
        withholdings:
          extras && OPEN.has(status) && open > 0n
            ? this.withholdings(r, centsToMoney(open), extras, today.get(r.unitId) ?? dateOf(this.clock.now()))
            : null,
        postReviewed: stamp(r.postReviewedAt, r.postReviewedBy),
        recurringPayableId: r.recurringId,
        note: r.distributionDocumentId
          ? { kind: 'service' as const, id: r.distributionDocumentId }
          : r.nfeDocumentId
            ? { kind: 'goods' as const, id: r.nfeDocumentId }
            : null,
      };
    });
  }

  /** ADR-0057: o que falta reter na conta a pagar, ou a sugestão do contrato sobre o saldo da fatura da empresa. */
  private withholdings(
    row: TitleRow,
    open: string,
    extras: Awaited<ReturnType<FinanceTitlesService['detailExtras']>>,
    today: string,
  ): TitleWithholdings | null {
    if (row.direction === 'payable') {
      const items = withholdingsLeft(row.withholdings, extras.withheld.get(row.id) ?? []);
      return items.length > 0 ? { source: 'title', items } : null;
    }
    const rates = row.contractId ? extras.contractWithholdings.get(row.contractId)?.rates : undefined;
    const items = rates ? suggestWithholdings(open, rates, today) : [];
    return items.length > 0 ? { source: 'contract', items } : null;
  }

  /**
   * (0.6.1) Só no detalhe: as linhas de baixa do título (com o estorno; da mais antiga à mais nova) e, na
   * fatura de empresa, a multa e os juros do contrato, sugeridos na baixa (N24).
   */
  private async detailExtras(tx: TenantTransactionClient, rows: readonly TitleRow[]) {
    const titleIds = rows.map((r) => r.id);
    const contractIds = [...new Set(rows.map((r) => r.contractId).filter((x): x is string => !!x))];
    const [lines, contracts, withholding] = await Promise.all([
      tx.financeSettlement.findMany({
        where: { titleId: { in: titleIds } },
        orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      }),
      contractIds.length
        ? tx.companyContract.findMany({ where: { id: { in: contractIds } }, select: CONTRACT_SELECT })
        : Promise.resolve([]),
      contractWithholdings(tx, contractIds),
    ]);
    const batches = lines.length
      ? await tx.financeSettlementBatch.findMany({
          where: { id: { in: [...new Set(lines.map((l) => l.batchId))] } },
          select: { id: true, settledOn: true, accountId: true, linkKind: true },
        })
      : [];
    const [accounts, users] = await Promise.all([
      tx.financeAccount.findMany({
        where: { id: { in: [...new Set(batches.map((b) => b.accountId))] } },
        select: { id: true, name: true },
      }),
      tx.user.findMany({
        where: {
          id: {
            in: [...new Set(lines.flatMap((l) => [l.recordedBy, ...(l.reversedBy ? [l.reversedBy] : [])]))],
          },
        },
        select: { id: true, name: true },
      }),
    ]);
    const batch = new Map(batches.map((b) => [b.id, b]));
    const account = new Map(accounts.map((a) => [a.id, a]));
    const userName = new Map(users.map((u) => [u.id, u.name]));
    const settlements = new Map<string, FinanceTitleSettlement[]>();
    for (const l of lines) {
      const b = batch.get(l.batchId)!;
      const list = settlements.get(l.titleId) ?? [];
      list.push({
        id: l.id,
        batchId: l.batchId,
        settledOn: dateOf(b.settledOn),
        account: account.get(b.accountId) ?? { id: b.accountId, name: '' },
        principal: m2(l.principal),
        interest: m2(l.interest),
        fine: m2(l.fine),
        discount: m2(l.discount),
        withheld: m2(l.withheld),
        withholdings: withholdingItems(l.withholdings),
        amount: m2(l.amount),
        linkKind: b.linkKind as SettlementLinkKind | null,
        recorded: { at: l.recordedAt.toISOString(), userId: l.recordedBy, name: userName.get(l.recordedBy) ?? '' },
        reversed: l.reversedAt
          ? {
              at: l.reversedAt.toISOString(),
              userId: l.reversedBy,
              name: l.reversedBy ? (userName.get(l.reversedBy) ?? '') : '',
              reason: l.reverseReason ?? '',
            }
          : null,
      });
      settlements.set(l.titleId, list);
    }
    // A multa e os juros são os do dia da fatura (ADR-0067): o aditivo de depois não muda a conta já lançada.
    // O dia é o de cada conta, em `valuesAtIssue`.
    const states = await contractStates(tx, contracts, () => '');
    const lateCharges = new Map<string, { finePercent: string; interestPercentPerMonth: string }>();
    for (const title of rows) {
      const contract = contracts.find((c) => c.id === title.contractId);
      if (!contract) continue;
      const values = valuesAtIssue(states.get(contract.id)!, dateOf(title.issuedOn), title.createdAt);
      lateCharges.set(title.id, {
        finePercent: values.lateFinePercent!,
        interestPercentPerMonth: values.lateInterestPercent!,
      });
    }
    const withheld = new Map<string, unknown[]>();
    for (const l of lines) {
      if (!l.reversedAt) withheld.set(l.titleId, [...(withheld.get(l.titleId) ?? []), l.withholdings]);
    }
    return { settlements, lateCharges, withheld, contractWithholdings: withholding };
  }

  private async view(tx: TenantTransactionClient, id: string): Promise<FinanceTitle> {
    const row = await tx.financeTitle.findUniqueOrThrow({ where: { id } });
    return (await this.views(tx, [row]))[0]!;
  }

  /** Os títulos como na lista: sem as pessoas, a chave nem o código de pagamento. */
  async items(tx: TenantTransactionClient, rows: readonly TitleRow[]): Promise<FinanceTitleListItem[]> {
    return (await this.views(tx, rows, false)).map(
      ({
        paymentKeyMasked: _k,
        paymentCode: _pc,
        created: _c,
        reviewed: _r,
        approved: _a,
        cancelled: _x,
        settlements: _s,
        amountChangedBy: _acb,
        lateCharges: _l,
        writtenOff: _w,
        chargesAuthorization: _ca,
        note: _n,
        withholdings: _wh,
        ...item
      }): FinanceTitleListItem => item,
    );
  }

  // ---------------------------------------------------------------- leitura

  async list(auth: RequestAuth, query: FinanceTitleListQueryParsed): Promise<FinanceTitlePage> {
    const readable = this.readable(auth);
    return this.db.run(async (tx) => {
      const filters: Prisma.FinanceTitleWhereInput[] = [{ unitId: { in: readable } }];
      if (query.unitId) filters.push({ unitId: query.unitId });
      if (query.direction) filters.push({ direction: query.direction });
      if (query.status) filters.push({ status: query.status });
      if (query.openOnly === 'true' || query.overdue === 'true') {
        filters.push({ status: { in: [...FINANCE_TITLE_OPEN_STATUSES] } });
      }
      if (query.overdue === 'true') {
        // Vencido pelo dia de cada unidade.
        const today = await this.todays(tx);
        filters.push({
          OR: readable.map((unitId) => ({ unitId, dueOn: { lt: dateColumn(today.get(unitId) ?? NO_DUE) } })),
        });
      }
      if (query.origin) filters.push({ origin: query.origin });
      if (query.dueFrom) filters.push({ dueOn: { gte: dateColumn(query.dueFrom) } });
      if (query.dueTo) filters.push({ dueOn: { lte: dateColumn(query.dueTo) } });
      if (query.companyId) filters.push({ companyId: query.companyId });
      if (query.supplierId) filters.push({ supplierId: query.supplierId });
      if (query.acquirerId) filters.push({ acquirerId: query.acquirerId });
      if (query.saleId) filters.push({ saleId: query.saleId });
      if (query.postReviewPending === 'true') {
        filters.push({ flags: { has: 'paid_upfront' }, postReviewedAt: null, status: { not: 'cancelled' } });
      }
      if (query.recurringPayableId) filters.push({ recurringId: query.recurringPayableId });
      return this.page(tx, auth, filters, query);
    });
  }

  /** Uma página por vencimento (os sem vencimento por último, nas duas ordens). */
  private async page(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    filters: Prisma.FinanceTitleWhereInput[],
    query: { cursor?: string | undefined; limit: number; order?: FinanceTitleOrder },
  ): Promise<FinanceTitlePage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('finance_titles', owner, query.cursor) : null;
    const desc = query.order === 'due_desc';
    const next = <T>(value: T) => (desc ? { lt: value } : { gt: value });
    if (after) {
      filters.push(
        after.name === NO_DUE
          ? { dueOn: null, id: next(after.id) }
          : {
              OR: [
                { dueOn: next(dateColumn(after.name)) },
                { dueOn: dateColumn(after.name), id: next(after.id) },
                { dueOn: null },
              ],
            },
      );
    }
    const sort = desc ? 'desc' : 'asc';
    const rows = await tx.financeTitle.findMany({
      where: { AND: filters },
      orderBy: [{ dueOn: { sort, nulls: 'last' } }, { id: sort }],
      take: query.limit + 1,
    });
    const page = pageFrom(rows, query.limit, (last) =>
      this.cursors.encodeName('finance_titles', owner, {
        name: last.dueOn ? dateOf(last.dueOn) : NO_DUE,
        id: last.id,
      }),
    );
    return { items: await this.items(tx, page.items), nextCursor: page.nextCursor };
  }

  /**
   * (0.86.0, ADR-0064) A lista da tela nova. O texto procura na contraparte, no documento, na descrição e no número da venda, sem
   * acento nem maiúscula; as janelas de vencimento são pelo dia de cada unidade e não se sobrepõem.
   */
  async search(auth: RequestAuth, query: FinanceTitleSearchInput): Promise<FinanceTitlePage> {
    const readable = this.readable(auth);
    if (query.unitId && !readable.includes(query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você lê o financeiro');
    }
    const units = query.unitId ? [query.unitId] : readable;
    return this.db.run(async (tx) => {
      const filters: Prisma.FinanceTitleWhereInput[] = [{ direction: query.direction, unitId: { in: units } }];
      if (query.status) filters.push({ status: query.status });
      if (query.openOnly || query.due) filters.push({ status: { in: [...FINANCE_TITLE_OPEN_STATUSES] } });
      if (query.due) {
        const today = await this.todays(tx);
        const window = query.due;
        filters.push({
          OR: units.map((unitId) => {
            const day = dateColumn(today.get(unitId) ?? dateOf(this.clock.now()));
            const limit = new Date(day.getTime() + DUE_SOON_DAYS * 86_400_000);
            const dueOn = {
              overdue: { lt: day },
              today: { equals: day },
              next7: { gt: day, lte: limit },
              later: { gt: limit },
              no_due: null,
            }[window];
            return { unitId, dueOn };
          }),
        });
      }
      if (query.dueFrom) filters.push({ dueOn: { gte: dateColumn(query.dueFrom) } });
      if (query.dueTo) filters.push({ dueOn: { lte: dateColumn(query.dueTo) } });
      if (query.origin) filters.push({ origin: query.origin });
      if (query.companyId) filters.push({ companyId: query.companyId });
      if (query.supplierId) filters.push({ supplierId: query.supplierId });
      if (query.acquirerId) filters.push({ acquirerId: query.acquirerId });
      if (query.recurringPayableId) filters.push({ recurringId: query.recurringPayableId });
      if (query.approvalPending) {
        filters.push({
          direction: 'payable',
          status: 'open',
          origin: { in: [...TITLES_NEEDING_APPROVAL] },
          NOT: { flags: { has: 'approval_waived' } },
        });
      }
      if (query.postReviewPending) {
        filters.push({ flags: { has: 'paid_upfront' }, postReviewedAt: null, status: { not: 'cancelled' } });
      }
      if (query.search) {
        const text = plainText(query.search);
        const number = /^\d{1,9}$/.test(text) ? Number(text) : null;
        const found = await tx.$queryRaw<{ id: string }[]>`
          SELECT t.id FROM finance_titles t LEFT JOIN sales s ON s.id = t.sale_id
           WHERE t.direction = ${query.direction} AND t.unit_id = ANY(${units}::uuid[])
             AND (position(${text} in ${plainSql(sql`t.counterparty_name`)}) > 0
                  OR position(${text} in ${plainSql(sql`t.description`)}) > 0
                  OR position(${text} in ${plainSql(sql`t.document_number`)}) > 0
                  OR s.number = ${number}::int)
           ORDER BY t.id DESC LIMIT ${SEARCH_LIMIT}`;
        filters.push({ id: { in: found.map((r) => r.id) } });
      }
      return this.page(tx, auth, filters, query);
    });
  }

  /** (0.86.0, ADR-0064) O saldo em aberto em cada janela de vencimento, com a mesma regra da busca. */
  async summary(auth: RequestAuth, query: FinanceTitleSummaryQuery): Promise<FinanceTitleSummary> {
    const readable = this.readable(auth);
    if (query.unitId && !readable.includes(query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você lê o financeiro');
    }
    const units = query.unitId ? [query.unitId] : readable;
    return this.db.run(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          due: FinanceDueWindow;
          n: number;
          purchases: string[];
          amount: { toFixed(d: number): string };
          review_n: number;
          review: { toFixed(d: number): string } | null;
          approve_n: number;
          approve: { toFixed(d: number): string } | null;
        }[]
      >`
        SELECT x.due, count(*)::int AS n, array_agg(DISTINCT x.purchase) AS purchases, sum(x.open) AS amount,
               count(*) FILTER (WHERE x.status = 'to_review')::int AS review_n,
               sum(x.open) FILTER (WHERE x.status = 'to_review') AS review,
               count(*) FILTER (WHERE x.approve)::int AS approve_n, sum(x.open) FILTER (WHERE x.approve) AS approve
          FROM (SELECT t.status, coalesce(t.group_id, t.id)::text AS purchase, coalesce(t.net_amount, t.amount) - t.settled_amount - t.written_off_amount AS open,
                       t.direction = 'payable' AND t.status = 'open'
                         AND t.origin = ANY(${[...TITLES_NEEDING_APPROVAL]}::text[])
                         AND NOT ('approval_waived' = ANY(t.flags)) AS approve,
                       CASE WHEN t.due_on IS NULL THEN 'no_due'
                            WHEN t.due_on < d.today THEN 'overdue'
                            WHEN t.due_on = d.today THEN 'today'
                            WHEN t.due_on <= d.today + ${DUE_SOON_DAYS}::int THEN 'next7'
                            ELSE 'later' END AS due
                  FROM finance_titles t
                  JOIN (SELECT u.id, (now() AT TIME ZONE u.timezone)::date AS today FROM units u) d ON d.id = t.unit_id
                 WHERE t.direction = ${query.direction} AND t.unit_id = ANY(${units}::uuid[])
                   AND t.status = ANY(${[...FINANCE_TITLE_OPEN_STATUSES]}::text[])) x
         GROUP BY x.due`;
      const total = (count: (r: (typeof rows)[number]) => number, amount: (r: (typeof rows)[number]) => bigint) => ({
        count: rows.reduce((a, r) => a + count(r), 0),
        amount: centsToMoney(rows.reduce((a, r) => a + amount(r), 0n)),
      });
      const bucket = (due: FinanceDueWindow) => {
        const row = rows.find((r) => r.due === due);
        return { count: row?.n ?? 0, amount: row ? m2(row.amount) : '0.00' };
      };
      const today = await this.todays(tx);
      return {
        direction: query.direction,
        unitId: query.unitId ?? null,
        today: today.get(units[0] ?? '') ?? dateOf(this.clock.now()),
        open: total(
          (r) => r.n,
          (r) => cents(r.amount),
        ),
        // ADR-0071: a nota com três parcelas é uma conta só.
        accounts: new Set(rows.flatMap((r) => r.purchases)).size,
        due: {
          overdue: bucket('overdue'),
          today: bucket('today'),
          next7: bucket('next7'),
          later: bucket('later'),
          no_due: bucket('no_due'),
        },
        toReview: total(
          (r) => r.review_n,
          (r) => (r.review ? cents(r.review) : 0n),
        ),
        toApprove: total(
          (r) => r.approve_n,
          (r) => (r.approve ? cents(r.approve) : 0n),
        ),
      };
    });
  }

  /** Título fora das unidades com `finance.read` responde como inexistente. */
  async get(auth: RequestAuth, id: string): Promise<FinanceTitle> {
    const readable = this.readable(auth);
    return this.db.run(async (tx) => {
      const row = await tx.financeTitle.findUnique({ where: { id } });
      if (!row || !readable.includes(row.unitId)) throw new ProblemException('resource.not_found');
      return (await this.views(tx, [row]))[0]!;
    });
  }

  /** Lançamento com as parcelas (a releitura da idempotência do lançamento manual). */
  async getGroup(auth: RequestAuth, id: string): Promise<FinanceTitleList> {
    const readable = this.readable(auth);
    return this.db.run(async (tx) => {
      const first = await tx.financeTitle.findUnique({ where: { id } });
      if (!first || !readable.includes(first.unitId)) throw new ProblemException('resource.not_found');
      const rows = first.groupId
        ? await tx.financeTitle.findMany({ where: { groupId: first.groupId }, orderBy: { installmentNumber: 'asc' } })
        : [first];
      return { items: await this.views(tx, rows) };
    });
  }

  // ---------------------------------------------------------------- apoio da escrita

  /** Trava o título (visível e com `code` na unidade dele). */
  async lock(tx: TenantTransactionClient, auth: RequestAuth, id: string, code: string): Promise<TitleRow> {
    await tx.$queryRaw`SELECT id FROM finance_titles WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.financeTitle.findUnique({ where: { id } });
    if (!row || !this.readable(auth).includes(row.unitId)) throw new ProblemException('resource.not_found');
    if (code !== 'finance.approve' && !hasAt(auth.grants, row.unitId, code)) {
      throw new ProblemException('access.forbidden');
    }
    return row;
  }

  /** Categoria ativa do tipo do título (a receber: receita; a pagar: despesa). */
  private async assertCategory(
    tx: TenantTransactionClient,
    categoryId: string,
    direction: FinanceTitleDirection,
  ): Promise<void> {
    const category = await tx.financeCategory.findUnique({
      where: { id: categoryId },
      select: CATEGORY_RULE_SELECT,
    });
    if (direction === 'payable') {
      const refusal = expenseCategoryRefusal(category);
      if (refusal) throw fieldError('categoryId', refusal);
    } else if (category?.status !== 'active' || category.direction !== 'income') {
      throw fieldError('categoryId', 'Selecione uma categoria de receita ativa');
    }
  }

  /** Conta prevista: ativa, do CNPJ do título e, se for de unidade, da mesma unidade. */
  private async assertAccount(
    tx: TenantTransactionClient,
    accountId: string,
    legalEntityId: string,
    unitId: string,
  ): Promise<void> {
    const account = await tx.financeAccount.findUnique({
      where: { id: accountId },
      select: { status: true, legalEntityId: true, unitId: true, kind: true },
    });
    if (
      account?.status !== 'active' ||
      account.legalEntityId !== legalEntityId ||
      account.kind === 'transit' ||
      (account.unitId !== null && account.unitId !== unitId)
    ) {
      throw fieldError('expectedAccountId', 'Selecione uma conta ativa do mesmo CNPJ e da mesma unidade');
    }
  }

  /** Grava e traduz a recusa dos gatilhos. */
  async write(tx: TenantTransactionClient, id: string, data: Prisma.FinanceTitleUpdateInput): Promise<void> {
    await this.refusing(() => tx.financeTitle.update({ where: { id }, data }));
  }

  /** Traduz a recusa dos gatilhos e da função que distribui o saldo (ADR-0071). */
  async refusing<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const code = databaseCodeOf(error) ?? '';
      if (code === 'finance_title_month_closed') {
        throw new ProblemException('accounting.month_closed', {
          detail: 'Esta conta já entrou num mês fechado do Contábil. Para mudar a competência, reabra o mês.',
        });
      }
      const problem = DATABASE_PROBLEMS[code];
      if (problem) throw new ProblemException(problem);
      throw error;
    }
  }

  private async record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    row: TitleRow,
    action:
      | 'finance.title_created'
      | 'finance.title_updated'
      | 'finance.title_reviewed'
      | 'finance.title_approved'
      | 'finance.title_cancelled'
      | 'finance.title_written_off'
      | 'finance.title_charges_authorized'
      | 'finance.title_post_reviewed',
    changes: Record<string, unknown> | null,
  ): Promise<void> {
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: row.unitId,
        unitName: null,
        action,
        entityType: 'finance_title',
        entityId: row.id,
        entityLabel: titleLabel(row),
        ...(changes ? { changes } : {}),
      },
      tx,
    );
  }

  // ---------------------------------------------------------------- escrita

  /**
   * Lançamento manual (2.4.11): a receber ou a pagar, nas parcelas pedidas (os centavos que sobram na
   * primeira; vencimentos mês a mês). A pagar fica "em aberto" esperando a aprovação de outra pessoa.
   */
  async create(auth: RequestAuth, client: ClientInfo, input: FinanceTitleCreateInput): Promise<FinanceTitleList> {
    if (!unitsWith(auth.grants, auth.units, 'finance.write').includes(input.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você lança no financeiro');
    }
    return this.db.run(async (tx) => {
      const unit = await tx.unit.findUnique({
        where: { id: input.unitId },
        select: { status: true, legalEntityId: true },
      });
      if (unit?.status !== 'active') throw fieldError('unitId', 'Selecione uma unidade ativa');
      await this.assertCategory(tx, input.categoryId, input.direction);
      if (input.expectedAccountId) {
        await this.assertAccount(tx, input.expectedAccountId, unit.legalEntityId, input.unitId);
      }
      const counterparty = await manualCounterparty(tx, input.counterparty);
      // (ADR-0064) As parcelas do documento, cada uma com o vencimento, o valor e o código; sem elas, partes iguais.
      const parts =
        input.parcels.length > 0
          ? input.parcels.map((p) => moneyToCents(p.amount))
          : splitInstallments(moneyToCents(input.amount), input.installments);
      if (parts.some((p) => p <= 0n)) throw fieldError('installments', 'Cada parcela precisa de ao menos R$ 0,01');
      const today = await unitToday(tx, input.unitId);
      if (input.issuedOn && input.issuedOn > dateOf(today)) {
        throw fieldError('issuedOn', 'A emissão não pode ser no futuro');
      }
      const issuedOn = input.issuedOn ? dateColumn(input.issuedOn) : today;
      await assertPaymentCodesFree(tx, auth.session.tenantId, [
        input.paymentCode,
        ...input.parcels.map((p) => p.paymentCode),
      ]);
      if (input.direction === 'payable' && !input.acknowledgeDuplicate) {
        await assertNotDuplicated(tx, auth.session.tenantId, this.readable(auth), {
          ...counterparty,
          legalEntityId: unit.legalEntityId,
          documentNumber: input.documentNumber,
          amount: input.amount,
        });
      }
      const firstDue = dateColumn(input.dueOn);
      const groupId = input.installments > 1 ? randomUUID() : null;
      const ids: string[] = [];
      for (const [i, amount] of parts.entries()) {
        const row = await tx.financeTitle.create({
          data: {
            tenantId: auth.session.tenantId,
            direction: input.direction,
            unitId: input.unitId,
            legalEntityId: unit.legalEntityId,
            origin: 'manual',
            ...counterparty,
            documentNumber: input.documentNumber,
            description:
              input.installments > 1
                ? `${input.description} · parcela ${String(i + 1)}/${String(input.installments)}`.slice(0, 300)
                : input.description,
            categoryId: input.categoryId,
            expectedAccountId: input.expectedAccountId,
            // (ADR-0037) Só a conta a pagar traz o código: o da conta única ou o de cada parcela (o contrato confere).
            paymentCode: input.parcels[i]?.paymentCode ?? input.paymentCode,
            issuedOn,
            competenceOn: monthColumn(input.competence),
            dueOn: input.parcels[i] ? dateColumn(input.parcels[i].dueOn) : addMonthsClamped(firstDue, i),
            amount: centsToMoney(amount),
            withholdings: storedWithholdings(input.withholdings),
            installmentNumber: i + 1,
            installmentCount: input.installments,
            groupId,
            status: 'open',
            createdBy: auth.user.id,
          },
          select: { id: true },
        });
        ids.push(row.id);
      }
      const rows = await tx.financeTitle.findMany({
        where: { id: { in: ids } },
        orderBy: { installmentNumber: 'asc' },
      });
      await this.record(tx, auth, client, rows[0]!, 'finance.title_created', {
        direction: input.direction,
        origin: 'manual',
        unitId: input.unitId,
        amount: centsToMoney(moneyToCents(input.amount)),
        installments: input.installments,
        categoryId: input.categoryId,
        counterpartyKind: input.counterparty.kind,
        titleIds: ids,
        // (ADR-0037) Só se veio o código, nunca o código.
        paymentCode: input.paymentCode !== null || input.parcels.some((p) => p.paymentCode !== null),
        ...(input.issuedOn ? { issuedOn: input.issuedOn } : {}),
        ...(input.competence ? { competence: input.competence } : {}),
        ...(input.withholdings.length > 0 ? { withholdings: storedWithholdings(input.withholdings) } : {}),
      });
      return { items: await this.views(tx, rows) };
    });
  }

  /**
   * Receita recebida e despesa já paga, num passo só (decisões 36 e 37): o título manual (uma parcela) e a baixa na
   * conta informada, na mesma transação e pelas regras da baixa comum. A despesa já paga não espera a aprovação
   * (decisão 12): nasce com a dispensa e `paid_upfront`, e vai para a conferência posterior de outra pessoa.
   */
  async createSettled(
    auth: RequestAuth,
    client: ClientInfo,
    direction: FinanceTitleDirection,
    input: FinanceTitleSettledCreateInput,
  ): Promise<FinanceTitle> {
    return this.db.run((tx) => this.recordSettled(tx, auth, client, direction, input));
  }

  /** O mesmo dentro de uma transação já aberta (0.78.0): a conciliação lança a tarifa ou o rendimento e já liga ao extrato. */
  async recordSettled(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    direction: FinanceTitleDirection,
    input: FinanceTitleSettledCreateInput,
  ): Promise<FinanceTitle> {
    if (!unitsWith(auth.grants, auth.units, 'finance.write').includes(input.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você lança no financeiro');
    }
    const paid = direction === 'payable';
    {
      const unit = await tx.unit.findUnique({
        where: { id: input.unitId },
        select: { status: true, legalEntityId: true },
      });
      if (unit?.status !== 'active') throw fieldError('unitId', 'Selecione uma unidade ativa');
      await this.assertCategory(tx, input.categoryId, direction);
      if (!paid) {
        // Venda entra pela venda (com direito de dose, recibo e nota): a receita recebida não usa as categorias dela.
        const category = await tx.financeCategory.findUniqueOrThrow({
          where: { id: input.categoryId },
          select: { systemKey: true, parent: { select: { systemKey: true } } },
        });
        const sale = new Set<string>(SALE_INCOME_CATEGORY_KEYS);
        if (sale.has(category.systemKey ?? '') || sale.has(category.parent?.systemKey ?? '')) {
          throw fieldError('categoryId', 'Selecione uma categoria de receita que não seja de venda');
        }
      }
      // A conta antes do título (a conta de outra rede some como inexistente, sem chegar na chave estrangeira).
      const account = await tx.financeAccount.findUnique({
        where: { id: input.accountId },
        select: { status: true, kind: true, legalEntityId: true, unitId: true },
      });
      if (
        account?.status !== 'active' ||
        !['bank', 'safe'].includes(account.kind) ||
        account.legalEntityId !== unit.legalEntityId ||
        (account.unitId !== null && account.unitId !== input.unitId)
      ) {
        throw fieldError('accountId', 'Selecione uma conta bancária ou um cofre ativo do CNPJ e da unidade');
      }
      const today = dateOf(await unitToday(tx, input.unitId));
      if (input.settledOn > today) throw fieldError('settledOn', 'A data do dinheiro não pode ser no futuro');
      const counterparty = await manualCounterparty(tx, input.counterparty);
      if (paid && !input.acknowledgeDuplicate) {
        await assertNotDuplicated(tx, auth.session.tenantId, this.readable(auth), {
          ...counterparty,
          legalEntityId: unit.legalEntityId,
          documentNumber: input.documentNumber,
          amount: input.amount,
        });
      }
      const row = await tx.financeTitle.create({
        data: {
          tenantId: auth.session.tenantId,
          direction,
          unitId: input.unitId,
          legalEntityId: unit.legalEntityId,
          origin: 'manual',
          ...counterparty,
          documentNumber: input.documentNumber,
          description: input.description,
          categoryId: input.categoryId,
          expectedAccountId: input.accountId,
          issuedOn: dateColumn(today),
          // Sem a competência, vale o mês em que o dinheiro andou.
          competenceOn: monthColumn(input.competence ?? input.settledOn.slice(0, 7)),
          dueOn: dateColumn(input.settledOn),
          amount: input.amount,
          installmentNumber: 1,
          installmentCount: 1,
          // A despesa já paga nasce aprovada pela dispensa (sem `approved_at`); a receita, em aberto.
          status: paid ? 'approved' : 'open',
          flags: paid ? ['approval_waived', 'paid_upfront'] : [],
          createdBy: auth.user.id,
        },
      });
      await this.record(tx, auth, client, row, 'finance.title_created', {
        direction,
        origin: 'manual',
        mode: paid ? 'paid' : 'received',
        unitId: input.unitId,
        amount: m2(row.amount),
        installments: 1,
        categoryId: input.categoryId,
        counterpartyKind: input.counterparty.kind,
        titleIds: [row.id],
        competence: competenceOf(row),
      });
      await this.settlements.recordBatch(
        tx,
        auth,
        client,
        SettlementBatchCreateRequestSchema.parse({
          accountId: input.accountId,
          settledOn: input.settledOn,
          lines: [{ titleId: row.id, principal: input.amount }],
          reference: input.documentNumber,
        }),
      );
      return this.view(tx, row.id);
    }
  }

  /**
   * (0.86.0, ADR-0064) A transferência com a tarifa do banco: a despesa já paga e a transferência nascem juntas ou nenhuma nasce.
   * A tarifa sai da conta de quem a pagou, na unidade que a pessoa escolheu, e espera a conferência posterior de outra pessoa.
   */
  async createTransfer(
    auth: RequestAuth,
    client: ClientInfo,
    { fee, ...input }: FinanceTransferCreateInput,
  ): Promise<FinanceTransfer> {
    return this.db.run(async (tx) => {
      if (!fee) return this.settlements.recordTransfer(tx, auth, client, input);
      const accountId = fee.side === 'from' ? input.fromAccountId : input.toAccountId;
      const [account, today] = await Promise.all([
        tx.financeAccount.findUnique({ where: { id: accountId }, select: { name: true, kind: true } }),
        unitToday(tx, fee.unitId),
      ]);
      if (account?.kind !== 'bank') throw fieldError('fee.side', 'A tarifa sai de uma conta bancária');
      const title = await this.settledFee(tx, auth, client, {
        // A tarifa de duas transferências iguais não é duplicidade.
        acknowledgeDuplicate: true,
        unitId: fee.unitId,
        counterparty: { kind: 'other', name: account.name },
        categoryId: fee.categoryId,
        documentNumber: null,
        description: 'Tarifa bancária da transferência entre contas',
        amount: fee.amount,
        accountId,
        settledOn: input.movedOn ?? dateOf(today),
        competence: null,
      });
      return this.settlements.recordTransfer(tx, auth, client, input, { titleId: title.id, amount: title.amount });
    });
  }

  /** A recusa da despesa aponta para o campo da tarifa na tela da transferência. */
  private async settledFee(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    input: FinanceTitleSettledCreateInput,
  ): Promise<FinanceTitle> {
    try {
      return await this.recordSettled(tx, auth, client, 'payable', input);
    } catch (error) {
      if (error instanceof ProblemException && error.code === 'validation_failed') {
        const path: Record<string, string> = {
          unitId: 'fee.unitId',
          categoryId: 'fee.categoryId',
          accountId: 'fee.side',
          settledOn: 'movedOn',
        };
        const errors = error.errors?.map((e) => ({ ...e, path: path[e.path] ?? 'fee.amount' }));
        throw new ProblemException('validation_failed', { errors: errors ?? [] });
      }
      throw error;
    }
  }

  /** Conferência posterior da despesa já paga (decisão 37): outra pessoa com `finance.approve`, uma vez. */
  async postReview(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<FinanceTitle> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.approve');
      assertVersion(row, version);
      if (!row.flags.includes('paid_upfront') || row.postReviewedAt || row.status === 'cancelled') {
        throw new ProblemException('finance.invalid_transition');
      }
      if (row.createdBy === auth.user.id) throw new ProblemException('finance.self_approval');
      await this.write(tx, id, {
        postReviewedAt: this.clock.now(),
        postReviewedBy: auth.user.id,
        version: { increment: 1 },
      });
      await this.record(tx, auth, client, row, 'finance.title_post_reviewed', { amount: m2(row.amount) });
      return this.view(tx, id);
    });
  }

  /** Edição dos títulos do Financeiro (manual, nota, sistema anterior): o valor só "a conferir". */
  async update(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceTitleUpdateInput,
  ): Promise<FinanceTitle> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.write');
      assertVersion(row, input.version);
      if ((!EDITABLE.has(row.origin) && !PAYMENT_ONLY.has(row.origin)) || row.status === 'cancelled') {
        throw new ProblemException('finance.invalid_transition', {
          detail: 'Este título muda pela origem (venda, devolução ou cartão).',
        });
      }
      if (
        input.amount !== undefined &&
        row.status !== 'to_review' &&
        moneyToCents(input.amount) !== cents(row.amount)
      ) {
        throw new ProblemException('finance.invalid_transition', { detail: 'O valor só muda na conferência.' });
      }
      const current = {
        description: row.description,
        documentNumber: row.documentNumber,
        categoryId: row.categoryId,
        dueOn: row.dueOn ? dateOf(row.dueOn) : null,
        expectedAccountId: row.expectedAccountId,
        amount: m2(row.amount),
        competence: competenceOf(row),
      };
      const next = {
        ...input,
        amount: input.amount === undefined ? undefined : centsToMoney(moneyToCents(input.amount)),
      };
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const key of Object.keys(current) as (keyof typeof current)[]) {
        const value = next[key];
        if (value === undefined || value === current[key]) continue;
        before[key] = current[key];
        after[key] = value;
      }
      // (ADR-0037) O código de pagamento: só na conta a pagar. A auditoria diz só se foi lançado ou apagado.
      const codeChanged = input.paymentCode !== undefined && input.paymentCode !== row.paymentCode;
      if (codeChanged && input.paymentCode !== null && row.direction !== 'payable') {
        throw fieldError('paymentCode', 'O código de pagamento é só da conta a pagar');
      }
      if (codeChanged) {
        await this.assertCodeChange(tx, auth, row);
        await assertPaymentCodesFree(tx, auth.session.tenantId, [input.paymentCode], [id]);
      }
      const withheld = input.withholdings === undefined ? undefined : storedWithholdings(input.withholdings);
      const withheldChanged = withheld !== undefined && JSON.stringify(withheld) !== JSON.stringify(this.storedOf(row));
      if (withheldChanged) {
        before.withholdings = this.storedOf(row);
        after.withholdings = withheld;
      }
      if (Object.keys(after).length === 0 && !codeChanged) throw noChanges();
      if (PAYMENT_ONLY.has(row.origin) && Object.keys(after).some((k) => !PAYMENT_FIELDS.has(k))) {
        throw new ProblemException('finance.invalid_transition', {
          detail:
            'A conta da apuração só muda no vencimento, na conta prevista, no documento e no código de pagamento.',
        });
      }
      if (withheldChanged || (after.amount !== undefined && row.direction === 'payable')) {
        this.assertWithholdings(row, input.withholdings ?? withholdingItems(row.withholdings), next.amount);
      }
      // ADR-0056: depois da baixa, só a competência e o número do documento que faltava (o fechamento contábil cobra).
      if (
        cents(row.settledAmount) > 0n &&
        (codeChanged ||
          Object.keys(after).some(
            (k) => k !== 'competence' && !(k === 'documentNumber' && row.documentNumber === null),
          ))
      ) {
        throw new ProblemException('finance.invalid_transition', {
          detail: 'Este título já tem baixa: só a competência e o número do documento que falta podem mudar.',
        });
      }
      // Revisão da 4b (N2, 2.4.11): os títulos da nota não passam do total dela (tolerância do M04).
      if (after.amount !== undefined && row.origin === 'stock_receipt' && row.stockReceiptId) {
        const [receipt, siblings] = await Promise.all([
          tx.stockReceipt.findUniqueOrThrow({ where: { id: row.stockReceiptId }, select: { invoiceTotal: true } }),
          tx.financeTitle.findMany({
            where: { stockReceiptId: row.stockReceiptId, status: { not: 'cancelled' }, id: { not: row.id } },
            select: { amount: true },
          }),
        ]);
        const sum = siblings.reduce((acc, t) => acc + cents(t.amount), moneyToCents(after.amount as string));
        if (sum > cents(receipt.invoiceTotal) + INVOICE_TOTAL_TOLERANCE_CENTS) {
          throw new ProblemException('finance.installments_mismatch', {
            errors: [{ path: 'amount', message: 'Os títulos da nota passariam do total dela' }],
          });
        }
      }
      if (after.categoryId)
        await this.assertCategory(tx, after.categoryId as string, row.direction as FinanceTitleDirection);
      if (after.expectedAccountId) {
        await this.assertAccount(tx, after.expectedAccountId as string, row.legalEntityId, row.unitId);
      }
      await this.write(tx, id, {
        ...(after.description !== undefined ? { description: after.description as string } : {}),
        ...('documentNumber' in after ? { documentNumber: after.documentNumber as string | null } : {}),
        ...(after.categoryId !== undefined ? { categoryId: after.categoryId } : {}),
        ...(after.dueOn !== undefined ? { dueOn: dateColumn(after.dueOn as string) } : {}),
        ...('expectedAccountId' in after ? { expectedAccountId: after.expectedAccountId as string | null } : {}),
        ...(after.competence !== undefined ? { competenceOn: monthColumn(after.competence as string) } : {}),
        ...(codeChanged ? { paymentCode: input.paymentCode ?? null } : {}),
        ...(after.amount !== undefined ? { amount: after.amount as string } : {}),
        ...(withheldChanged ? { withholdings: withheld } : {}),
        // Revisão da 4b (decisão 12): quem muda o valor ou a retenção não aprova, e a dispensa da aprovação cai.
        ...(after.amount !== undefined || withheldChanged
          ? {
              amountChangedBy: auth.user.id,
              flags: row.flags.filter((f) => f !== 'approval_waived'),
            }
          : {}),
        version: { increment: 1 },
      });
      await this.record(tx, auth, client, row, 'finance.title_updated', {
        before,
        after,
        ...(codeChanged ? { paymentCode: input.paymentCode === null ? 'removed' : 'set' } : {}),
      });
      return this.view(tx, id);
    });
  }

  /** (ADR-0071) O boleto vinculado de uma conta já aprovada só muda por quem aprova, por qualquer tela. */
  async assertCodeChange(tx: TenantTransactionClient, auth: RequestAuth, row: TitleRow): Promise<void> {
    if (row.approvedAt === null || hasAt(auth.grants, row.unitId, 'finance.approve')) return;
    if ((await tx.financeBoleto.count({ where: { titleId: row.id, status: 'active' } })) === 0) return;
    throw new ProblemException('access.forbidden', {
      detail: 'Esta conta já foi aprovada com este boleto. Peça a quem aprova contas para mudar.',
    });
  }

  /** Na ordem dos tributos, para comparar com o que veio. */
  private storedOf(row: TitleRow) {
    return storedWithholdings(withholdingItems(row.withholdings));
  }

  /** ADR-0057 §5: a retenção se informa antes da aprovação, porque quem aprova vê o líquido. */
  private assertWithholdings(row: TitleRow, items: readonly { amount: string }[], amount: string | undefined): void {
    if (items.length === 0) return;
    if (row.direction !== 'payable') {
      throw fieldError('withholdings', 'A retenção prevista é só da conta a pagar');
    }
    if (!['to_review', 'open'].includes(row.status)) {
      throw new ProblemException('finance.invalid_transition', {
        detail: 'A retenção se informa antes da aprovação da conta.',
      });
    }
    if (withholdingsCents(items) >= moneyToCents(amount ?? m2(row.amount))) {
      throw fieldError('withholdings', 'As retenções precisam ser menores que o valor da conta');
    }
  }

  /**
   * Conferência da nota de vacina: "a conferir" → "em aberto" (ou "aprovado", com a aprovação dispensada pela
   * decisão 12), com a categoria.
   */
  async review(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<FinanceTitle> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.write');
      assertVersion(row, version);
      if (row.status !== 'to_review') throw new ProblemException('finance.invalid_transition');
      if (!row.categoryId) throw new ProblemException('finance.category_required');
      // Nota com pedido aprovado dentro do preço + 5 %: a aprovação é dispensada (decisão 12).
      const waived = row.flags.includes('approval_waived');
      await this.write(tx, id, {
        status: waived ? 'approved' : 'open',
        reviewedAt: this.clock.now(),
        reviewedBy: auth.user.id,
        version: { increment: 1 },
      });
      await this.record(tx, auth, client, row, 'finance.title_reviewed', { amount: m2(row.amount) });
      return this.view(tx, id);
    });
  }

  /** Aprovação da conta a pagar (decisão 12): outra pessoa, que não lançou nem conferiu. */
  async approve(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<FinanceTitle> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.approve');
      assertVersion(row, version);
      if (row.direction !== 'payable' || !TITLES_NEEDING_APPROVAL.has(row.origin) || row.status !== 'open') {
        throw new ProblemException('finance.invalid_transition');
      }
      if ((await this.involvedIn(tx, auth.user.id, [row])).has(id)) {
        throw new ProblemException('finance.self_approval');
      }
      await this.write(tx, id, {
        status: 'approved',
        approvedAt: this.clock.now(),
        approvedBy: auth.user.id,
        version: { increment: 1 },
      });
      await this.record(tx, auth, client, row, 'finance.title_approved', { amount: m2(row.amount) });
      return this.view(tx, id);
    });
  }

  /**
   * Cancelamento (2.4.10): título manual ou do sistema anterior, sem baixa, por outra pessoa com
   * `finance.approve` e com motivo. Título de venda, devolução ou nota só se cancela pela origem.
   */
  async cancel(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    reason: string,
  ): Promise<FinanceTitle> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.approve');
      assertVersion(row, version);
      if (!CANCELLABLE.has(row.origin)) {
        throw new ProblemException('finance.invalid_transition', {
          detail: 'Título de venda, devolução, cartão ou nota se cancela pela origem.',
        });
      }
      if (!['to_review', 'open', 'approved'].includes(row.status) || cents(row.settledAmount) > 0n) {
        throw new ProblemException('finance.invalid_transition');
      }
      if (row.createdBy === auth.user.id) throw new ProblemException('finance.self_approval');
      await this.write(tx, id, {
        status: 'cancelled',
        cancelledAt: this.clock.now(),
        cancelledBy: auth.user.id,
        cancelReason: reason,
        version: { increment: 1 },
      });
      await this.record(tx, auth, client, row, 'finance.title_cancelled', { amount: m2(row.amount), reason });
      return this.view(tx, id);
    });
  }

  /**
   * Decisão 31: abatimento do saldo que sobrou de um título pago em parte, sem dinheiro, com motivo. Outra
   * pessoa com `finance.approve`, que não lançou o título nem registrou as baixas dele; só nos títulos do
   * Financeiro (manual, nota e sistema anterior). O título fica baixado; o banco confere de novo.
   */
  async writeOff(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    reason: string,
  ): Promise<FinanceTitle> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.approve');
      assertVersion(row, version);
      if (!EDITABLE.has(row.origin)) {
        throw new ProblemException('finance.invalid_transition', {
          detail: 'O abatimento vale para os títulos do Financeiro (manual, nota e sistema anterior).',
        });
      }
      const open = cents(row.netAmount ?? row.amount) - cents(row.settledAmount) - cents(row.writtenOffAmount);
      if (row.status !== 'partially_settled' || open <= 0n) {
        throw new ProblemException('finance.invalid_transition', {
          detail: 'O abatimento encerra o saldo de um título pago em parte.',
        });
      }
      const recorders = await tx.financeSettlement.count({
        where: { titleId: id, reversedAt: null, recordedBy: auth.user.id },
      });
      if (row.createdBy === auth.user.id || recorders > 0) throw new ProblemException('finance.self_approval');
      await this.write(tx, id, {
        status: 'settled',
        writtenOffAmount: centsToMoney(open),
        writtenOffAt: this.clock.now(),
        writtenOffBy: auth.user.id,
        writeOffReason: reason,
        version: { increment: 1 },
      });
      await this.record(tx, auth, client, row, 'finance.title_written_off', { amount: centsToMoney(open), reason });
      return this.view(tx, id);
    });
  }

  /**
   * Decisão 29: autorização para a baixa passar do teto (a pagar, juros + multa; a receber, desconto +
   * retenções acima de 5 % do principal), dada por outra pessoa com `finance.approve`. Quem registra a baixa
   * não pode ser quem autorizou (conferido na baixa e no banco).
   */
  async authorizeCharges(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: { version: number; amount: string; reason: string },
  ): Promise<FinanceTitle> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.approve');
      assertVersion(row, input.version);
      if (!['open', 'approved', 'partially_settled'].includes(row.status) || row.origin === 'acquirer_debit') {
        throw new ProblemException('finance.invalid_transition');
      }
      if (row.origin === 'refund' || row.origin === 'sale_credit') {
        throw new ProblemException('finance.invalid_transition', {
          detail: 'A devolução e o crédito saem pelo valor, sem encargos nem descontos.',
        });
      }
      const amount = centsToMoney(moneyToCents(input.amount));
      await this.write(tx, id, {
        chargesAuthorizedAmount: amount,
        chargesAuthorizedAt: this.clock.now(),
        chargesAuthorizedBy: auth.user.id,
        chargesAuthorizationReason: input.reason,
        version: { increment: 1 },
      });
      await this.record(tx, auth, client, row, 'finance.title_charges_authorized', { amount, reason: input.reason });
      return this.view(tx, id);
    });
  }

  /**
   * PIX ou transferência do balcão que nunca chegou (decisão 28, N2): outra pessoa com `finance.approve`, que
   * não recebeu o pagamento, marca o título como "não recebido". Na mesma transação (venda → título →
   * pagamento): o título é cancelado com a marca `not_received`; a devolução pendente sobre o pagamento é
   * cancelada (com a chave apagada) e o pagamento é anulado como uma correção, num comando só (os totais da
   * venda são recalculados com as duas mudanças). A venda volta a ter saldo em aberto.
   */
  async notReceived(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    version: number,
    reason: string,
  ): Promise<FinanceTitle> {
    return this.db.run(async (tx) => {
      const ref = await tx.financeTitle.findUnique({ where: { id }, select: { saleId: true, unitId: true } });
      if (!ref || !this.readable(auth).includes(ref.unitId)) throw new ProblemException('resource.not_found');
      if (ref.saleId) await tx.$queryRaw`SELECT id FROM sales WHERE id = ${ref.saleId}::uuid FOR UPDATE`;
      const row = await this.lock(tx, auth, id, 'finance.approve');
      assertVersion(row, version);
      if (
        !['counter_pix', 'counter_transfer'].includes(row.origin) ||
        row.status !== 'open' ||
        cents(row.settledAmount) > 0n ||
        !row.paymentId
      ) {
        throw new ProblemException('finance.invalid_transition', {
          detail: 'Só o PIX ou a transferência do balcão ainda sem baixa pode ser marcado como não recebido.',
        });
      }
      const payment = await tx.salePayment.findUniqueOrThrow({
        where: { id: row.paymentId },
        select: { id: true, saleId: true, amount: true, receivedBy: true, correctedAt: true },
      });
      if (payment.correctedAt) throw new ProblemException('finance.invalid_transition');
      if (payment.receivedBy === auth.user.id) throw new ProblemException('finance.self_approval');
      // Decisão 28 estendida (15/11/2026): a devolução sobre o pagamento que ainda não foi paga cai junto; a já
      // paga (feita, ou com o título a pagar baixado em parte) impede a marcação.
      const refunds = await tx.saleRefund.findMany({
        where: { paymentId: payment.id, status: { in: ['pending', 'sent_to_finance', 'done'] } },
        select: { id: true, status: true, payableTitleId: true },
      });
      const withFinance = refunds.filter((r) => r.status === 'sent_to_finance' && r.payableTitleId);
      const refundTitles = withFinance.length
        ? await tx.financeTitle.findMany({
            where: { id: { in: withFinance.map((r) => r.payableTitleId!) } },
            select: { id: true, status: true, settledAmount: true, flags: true },
          })
        : [];
      if (refunds.some((r) => r.status === 'done') || refundTitles.some((t) => cents(t.settledAmount) > 0n)) {
        throw new ProblemException('finance.invalid_transition', {
          detail:
            'A devolução sobre este pagamento já foi paga ao cliente. O pagamento não pode ser anulado; registre a cobrança como conta a receber.',
        });
      }
      const now = this.clock.now();
      await this.write(tx, id, {
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: auth.user.id,
        cancelReason: `Não recebido: ${reason}`.slice(0, 300),
        flags: [...row.flags, 'not_received'],
        version: { increment: 1 },
      });
      const correction = `PIX ou transferência não recebido: ${reason}`.slice(0, 300);
      // O título a pagar da devolução com o Financeiro sai antes dela (o banco confere a ordem).
      for (const t of refundTitles) {
        if (t.status === 'cancelled') continue;
        await this.write(tx, t.id, {
          status: 'cancelled',
          cancelledAt: now,
          cancelledBy: auth.user.id,
          cancelReason: `Não recebido: ${reason}`.slice(0, 300),
          flags: [...t.flags, 'not_received'],
          version: { increment: 1 },
        });
      }
      await tx.$executeRaw`
        WITH cancelled AS (
          UPDATE sale_refunds
             SET status = 'cancelled', cancelled_at = ${now}, cancelled_by = ${auth.user.id}::uuid,
                 cancel_reason = ${correction}, payment_key_ciphertext = NULL, payment_key_hint = NULL
           WHERE payment_id = ${payment.id}::uuid AND status IN ('pending', 'sent_to_finance')
          RETURNING id)
        UPDATE sale_payments
           SET corrected_at = ${now}, corrected_by = ${auth.user.id}::uuid, correction_reason = ${correction},
               not_received_title_id = ${id}::uuid
         WHERE id = ${payment.id}::uuid`;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unitId,
          unitName: null,
          action: 'finance.payment_not_received',
          entityType: 'finance_title',
          entityId: row.id,
          entityLabel: titleLabel(row),
          changes: {
            saleId: payment.saleId,
            paymentId: payment.id,
            amount: m2(payment.amount),
            reason,
            ...(refunds.length ? { refundsCancelled: refunds.map((r) => r.id) } : {}),
          },
        },
        tx,
      );
      return this.view(tx, id);
    });
  }

  /**
   * Chave PIX da devolução (S7): só no título da devolução por PIX ou transferência, para quem paga
   * (`finance.write` na unidade), com o nome de quem deve recebê-la (S5: o Financeiro confere o titular).
   * A leitura fica na auditoria; a chave nunca vai para a trilha.
   */
  async paymentKey(auth: RequestAuth, client: ClientInfo, id: string): Promise<FinanceTitlePaymentKey> {
    return this.db.run(async (tx) => {
      const row = await this.lock(tx, auth, id, 'finance.write');
      if (row.origin !== 'refund' || !row.refundId) throw new ProblemException('finance.invalid_transition');
      const refund = await tx.saleRefund.findUnique({
        where: { id: row.refundId },
        select: { paymentKeyCiphertext: true },
      });
      if (!refund?.paymentKeyCiphertext) {
        throw new ProblemException('finance.invalid_transition', { detail: 'Esta devolução não tem chave PIX.' });
      }
      const pixKey = this.keys.open(
        { tenantId: auth.session.tenantId, kind: 'sale_refund', id: row.refundId },
        refund.paymentKeyCiphertext,
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unitId,
          unitName: null,
          action: 'finance.payment_key_viewed',
          entityType: 'finance_title',
          entityId: row.id,
          entityLabel: titleLabel(row),
          changes: { refundId: row.refundId },
        },
        tx,
      );
      return { titleId: row.id, pixKey, holderName: row.counterpartyName };
    });
  }
}
