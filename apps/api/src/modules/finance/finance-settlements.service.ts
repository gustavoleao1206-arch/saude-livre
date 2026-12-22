import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  FINANCE_MOVEMENT_KIND_LABELS,
  type FinanceAccountKind,
  type FinanceDepositConfirmRequestSchema,
  type FinanceMovement,
  type FinanceMovementKind,
  type FinanceMovementListQueryParsed,
  type FinanceStatement,
  type FinanceTitleDirection,
  type FinanceTransfer,
  type FinanceTransferCreateRequestSchema,
  type FinanceTransferKind,
  type FinanceTransferListQueryParsed,
  type FinanceTransferPage,
  type FinanceTransferStatus,
  moneyToCents,
  type SettlementBatch,
  type SettlementBatchCreateRequestSchema,
  type SettlementLinkKind,
  settlementLineCents,
  settlementTitleChargesCents,
  SETTLEMENT_ADJUSTMENT_NOTE_FROM,
  type Withholding,
  WITHHOLDING_TAX_LABELS,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { networkPermissions } from '../../core/access/effective-permissions.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { databaseCodeOf, isCheckViolation, violatedConstraintOf } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { CATEGORY_RULE_SELECT, expenseCategoryRefusal, fixedAssetCategories } from './finance-category-rules.js';
import { settledTitles } from './finance-counterparty.js';
import { balanceOf, postFinance } from './finance-ledger.js';
import { storedWithholdings, withholdingItems, withholdingsLeft } from './withholdings.js';

export type SettlementBatchCreateInput = z.output<typeof SettlementBatchCreateRequestSchema>;
export type FinanceTransferCreateInput = z.output<typeof FinanceTransferCreateRequestSchema>;
export type FinanceDepositConfirmInput = z.output<typeof FinanceDepositConfirmRequestSchema>;
/** (ADR-0064) O outro lado da baixa: as duas têm o mesmo id e se estornam juntas. */
export interface SettlementLink {
  readonly id: string;
  readonly kind: SettlementLinkKind;
}
type MovementRow = Prisma.FinanceMovementGetPayload<object>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);
/** Títulos cuja baixa mexe na venda (e trava a venda antes do título). */
const SALE_LINKED = new Set<string>(['sale_invoice', 'sale_credit', 'refund', 'counter_pix', 'counter_transfer']);
type Money = { toFixed(d: number): string };
const cents = (v: Money): bigint => moneyToCents(m2(v));
const dateOf = (d: Date): string => d.toISOString().slice(0, 10);
const dateColumn = (day: string): Date => new Date(`${day}T00:00:00Z`);
const brDay = (day: string): string => day.split('-').reverse().join('/');
// M10c (ADR-0030): o título a pagar do acerto entre CNPJs também só é baixado depois da aprovação.
/** Contas a pagar que só se baixam depois da aprovação de outra pessoa (decisão 12). */
export const TITLES_NEEDING_APPROVAL: ReadonlySet<string> = new Set([
  'manual',
  'stock_receipt',
  'legacy',
  'intercompany',
  'received_note',
  'tax_assessment',
]);

/**
 * Baixas, transferências e extrato (M06 2.4.10 a 2.4.12, Etapa 4b). Ordem das travas (ADR-0011 §6):
 * vendas dos títulos → títulos → saldo da conta (na `finance_post`). As regras valem de novo no banco
 * (`finance_settlements_line_check`, `finance_settlement_batches_check`, `finance_settlements_apply`).
 */
@Injectable()
export class FinanceSettlementsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
  ) {}

  private readable(auth: RequestAuth): string[] {
    return unitsWith(auth.grants, auth.units, 'finance.read');
  }

  private networkReader(auth: RequestAuth): boolean {
    return networkPermissions(auth.grants).includes('finance.read');
  }

  private networkWriter(auth: RequestAuth): boolean {
    return networkPermissions(auth.grants).includes('finance.write');
  }

  // ---------------------------------------------------------------- baixas

  private async batchView(tx: TenantTransactionClient, batchId: string): Promise<SettlementBatch> {
    const batch = await tx.financeSettlementBatch.findUniqueOrThrow({ where: { id: batchId } });
    const lines = await tx.financeSettlement.findMany({ where: { batchId }, orderBy: { recordedAt: 'asc' } });
    const [account, category, titles, users] = await Promise.all([
      tx.financeAccount.findUniqueOrThrow({ where: { id: batch.accountId }, select: { id: true, name: true } }),
      batch.adjustmentCategoryId
        ? tx.financeCategory.findUnique({ where: { id: batch.adjustmentCategoryId }, select: { id: true, name: true } })
        : null,
      tx.financeTitle.findMany({
        where: { id: { in: lines.map((l) => l.titleId) } },
        select: { id: true, description: true, direction: true },
      }),
      tx.user.findMany({
        where: { id: { in: [batch.recordedBy, ...lines.flatMap((l) => (l.reversedBy ? [l.reversedBy] : []))] } },
        select: { id: true, name: true },
      }),
    ]);
    const title = new Map(titles.map((t) => [t.id, t]));
    const userName = new Map(users.map((u) => [u.id, u.name]));
    const other = batch.linkId
      ? await tx.financeSettlementBatch.findFirst({
          where: { linkId: batch.linkId, id: { not: batch.id } },
          select: { id: true },
        })
      : null;
    return {
      id: batch.id,
      link: other ? { kind: batch.linkKind as SettlementLinkKind, batchId: other.id } : null,
      direction: batch.direction as FinanceTitleDirection,
      account,
      settledOn: dateOf(batch.settledOn),
      amount: m2(batch.amount),
      adjustment:
        batch.adjustmentAmount && category
          ? { amount: m2(batch.adjustmentAmount), category, note: batch.adjustmentNote }
          : null,
      reference: batch.reference,
      lines: lines.map((l) => ({
        id: l.id,
        titleId: l.titleId,
        titleDescription: title.get(l.titleId)?.description ?? '',
        direction: (title.get(l.titleId)?.direction ?? batch.direction) as FinanceTitleDirection,
        principal: m2(l.principal),
        interest: m2(l.interest),
        fine: m2(l.fine),
        discount: m2(l.discount),
        withheld: m2(l.withheld),
        withholdings: withholdingItems(l.withholdings),
        amount: m2(l.amount),
        reversed:
          l.reversedAt && l.reversedBy
            ? {
                at: l.reversedAt.toISOString(),
                userId: l.reversedBy,
                name: userName.get(l.reversedBy) ?? '',
                reason: l.reverseReason ?? '',
              }
            : null,
      })),
      recorded: {
        at: batch.recordedAt.toISOString(),
        userId: batch.recordedBy,
        name: userName.get(batch.recordedBy) ?? '',
      },
    };
  }

  /** Lote visível quando todos os títulos são de unidades com `finance.read`. */
  async getBatch(auth: RequestAuth, id: string): Promise<SettlementBatch> {
    const readable = new Set(this.readable(auth));
    return this.db.run(async (tx) => {
      const batch = await tx.financeSettlementBatch.findUnique({ where: { id }, select: { id: true } });
      if (!batch) throw new ProblemException('resource.not_found');
      const lines = await tx.financeSettlement.findMany({ where: { batchId: id }, select: { titleId: true } });
      const units = await tx.financeTitle.findMany({
        where: { id: { in: lines.map((l) => l.titleId) } },
        select: { unitId: true },
      });
      if (units.some((u) => !readable.has(u.unitId))) throw new ProblemException('resource.not_found');
      return this.batchView(tx, id);
    });
  }

  /**
   * Baixa simples ou agrupada (2.4.10, N6, N11): um movimento na conta e as linhas. Agrupada só de uma
   * empresa, fornecedor ou adquirente; na do adquirente, os débitos dele entram negativos e a diferença do
   * depósito vira a linha de ajuste (com categoria e, acima de R$ 1,00, justificativa).
   */
  async createBatch(
    auth: RequestAuth,
    client: ClientInfo,
    input: SettlementBatchCreateInput,
  ): Promise<SettlementBatch> {
    return this.db.run((tx) => this.recordBatch(tx, auth, client, input));
  }

  /**
   * A baixa dentro de uma transação já aberta (0.16.1): a receita recebida e a despesa já paga lançam o título e
   * a baixa juntos (`FinanceTitlesService.createSettled`), com as mesmas regras e travas da baixa comum.
   */
  async recordBatch(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    input: SettlementBatchCreateInput,
    link: SettlementLink | null = null,
  ): Promise<SettlementBatch> {
    const readable = new Set(this.readable(auth));
    {
      const account = await tx.financeAccount.findUnique({ where: { id: input.accountId } });
      // Revisão da 4b (S4/N8): a conta da unidade com `finance.write` nela; a bancária sem unidade, só de rede.
      // Sem permissão, a mesma resposta da conta inexistente.
      // ADR-0064: o encontro de contas não tem dinheiro. Os dois lados passam pela conta em trânsito do CNPJ, que volta a zero.
      const usable =
        link?.kind === 'credit_offset'
          ? account?.kind === 'transit'
          : account !== null && ['bank', 'safe'].includes(account.kind) && this.canWrite(auth, account);
      if (account?.status !== 'active' || !usable) {
        throw fieldError('accountId', 'Selecione uma conta bancária ou um cofre ativo');
      }
      const ids = input.lines.map((l) => l.titleId);
      // Travas: as vendas dos títulos primeiro, depois os títulos (em ordem de id).
      const refs = await tx.financeTitle.findMany({
        where: { id: { in: ids } },
        select: { id: true, saleId: true, origin: true },
      });
      // Revisão da 4b (N14/D9): a baixa do adquirente não trava vendas; só a fatura, o crédito e a devolução
      // (e o PIX do balcão, que confirma o pagamento) mexem na venda.
      const saleIds = [
        ...new Set(refs.flatMap((r) => (r.saleId && SALE_LINKED.has(r.origin) ? [r.saleId] : []))),
      ].sort();
      for (const saleId of saleIds) await tx.$queryRaw`SELECT id FROM sales WHERE id = ${saleId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM finance_titles WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
      const titles = new Map((await tx.financeTitle.findMany({ where: { id: { in: ids } } })).map((t) => [t.id, t]));

      const lines = input.lines.map((line, i) => {
        const title = titles.get(line.titleId);
        const path = `lines.${String(i)}`;
        if (!title || !readable.has(title.unitId)) throw fieldError(`${path}.titleId`, 'Selecione um título em aberto');
        if (!hasAt(auth.grants, title.unitId, 'finance.write')) {
          throw fieldError(`${path}.titleId`, 'Este título é de uma unidade em que você não baixa');
        }
        if (!['open', 'approved', 'partially_settled'].includes(title.status)) {
          throw new ProblemException('finance.invalid_transition', {
            errors: [{ path: `${path}.titleId`, message: 'O título não está em aberto (confira, ou já foi baixado)' }],
          });
        }
        if (title.direction === 'payable' && TITLES_NEEDING_APPROVAL.has(title.origin) && title.status === 'open') {
          throw new ProblemException('finance.title_not_approved', {
            errors: [{ path: `${path}.titleId`, message: 'Conta a pagar sem aprovação' }],
          });
        }
        const open = cents(title.netAmount ?? title.amount) - cents(title.settledAmount);
        if (moneyToCents(line.principal) > open) {
          throw new ProblemException('finance.settlement_exceeds_open', {
            errors: [{ path: `${path}.principal`, message: `Falta baixar R$ ${centsToMoney(open).replace('.', ',')}` }],
          });
        }
        return { line, title, path };
      });

      // Direção do lote: a dos títulos que não são débito do adquirente (todos a mesma).
      const main = lines.filter((l) => l.title.origin !== 'acquirer_debit');
      if (main.length === 0) throw fieldError('lines', 'Inclua ao menos um título a receber ou a pagar');
      const direction = main[0]!.title.direction as FinanceTitleDirection;
      if (main.some((l) => l.title.direction !== direction)) {
        throw fieldError('lines', 'A baixa é só a receber ou só a pagar');
      }
      const debits = lines.filter((l) => l.title.origin === 'acquirer_debit');
      const sameAcquirer =
        lines.every((l) => l.title.acquirerId !== null) && new Set(lines.map((l) => l.title.acquirerId)).size === 1;
      if (debits.length > 0 && (direction !== 'receivable' || !sameAcquirer)) {
        throw fieldError('lines', 'O débito do adquirente entra só na baixa dos recebíveis do mesmo adquirente');
      }
      if (lines.length > 1) {
        const same = (pick: (t: (typeof lines)[number]['title']) => string | null) =>
          lines.every((l) => pick(l.title) !== null) && new Set(lines.map((l) => pick(l.title))).size === 1;
        if (!same((t) => t.companyId) && !same((t) => t.supplierId) && !sameAcquirer) {
          throw fieldError('lines', 'Baixa agrupada só de uma mesma empresa, fornecedor ou adquirente');
        }
      }
      for (const { line, title, path } of lines) {
        if (title.legalEntityId !== account.legalEntityId) {
          throw fieldError('accountId', 'Selecione uma conta do mesmo CNPJ dos títulos');
        }
        if (account.unitId !== null && title.unitId !== account.unitId) {
          throw fieldError('accountId', 'O cofre é da unidade: baixe pela conta bancária');
        }
        if (
          title.origin === 'acquirer_debit' &&
          [line.interest, line.fine, line.discount, line.withheld].some((v) => moneyToCents(v) > 0n)
        ) {
          throw fieldError(`${path}.principal`, 'O débito do adquirente entra só com o principal');
        }
        // Revisão da 4b (N10): a devolução e o crédito à empresa saem pelo valor, sem juros, multa nem desconto.
        if (
          (title.origin === 'refund' || title.origin === 'sale_credit') &&
          [line.interest, line.fine, line.discount].some((v) => moneyToCents(v) > 0n)
        ) {
          throw fieldError(
            `${path}.discount`,
            'A devolução e o crédito saem pelo valor, sem juros, multa nem desconto',
          );
        }
      }
      // Revisão da 4b (N3): a devolução por PIX ou transferência só se paga com o pagamento de origem confirmado.
      const refundIds = lines.flatMap(({ title }) =>
        title.origin === 'refund' && title.refundId ? [title.refundId] : [],
      );
      if (refundIds.length) {
        const refunds = await tx.saleRefund.findMany({
          where: { id: { in: refundIds } },
          select: { id: true, paymentId: true },
        });
        const unconfirmed = await tx.financeTitle.findMany({
          where: {
            paymentId: { in: refunds.map((r) => r.paymentId) },
            origin: { in: ['counter_pix', 'counter_transfer'] },
            status: { not: 'settled' },
          },
          select: { paymentId: true },
        });
        const pending = new Set(unconfirmed.map((t) => t.paymentId));
        lines.forEach(({ title, path }) => {
          const refund = refunds.find((r) => r.id === title.refundId);
          if (refund && pending.has(refund.paymentId)) {
            throw new ProblemException('finance.invalid_transition', {
              errors: [
                {
                  path: `${path}.titleId`,
                  message: 'O PIX ou a transferência de origem ainda não foi confirmado pela baixa',
                },
              ],
            });
          }
        });
      }
      // Ajuste: só na baixa do adquirente; categoria pelo sinal; nota acima de R$ 1,00.
      let adjustment = 0n;
      if (input.adjustment) {
        if (!sameAcquirer || direction !== 'receivable') {
          throw fieldError('adjustment', 'A linha de ajuste é só da baixa do adquirente');
        }
        adjustment = moneyToCents(input.adjustment.amount);
        const category = await tx.financeCategory.findUnique({
          where: { id: input.adjustment.categoryId },
          select: CATEGORY_RULE_SELECT,
        });
        if (adjustment < 0n) {
          const refusal = expenseCategoryRefusal(category, await fixedAssetCategories(tx));
          if (refusal) throw fieldError('adjustment.categoryId', refusal);
        } else if (category?.status !== 'active' || category.direction !== 'income') {
          throw fieldError('adjustment.categoryId', 'Selecione uma categoria de receita ativa');
        }
        const abs = adjustment < 0n ? -adjustment : adjustment;
        if (abs > moneyToCents(SETTLEMENT_ADJUSTMENT_NOTE_FROM) && !input.adjustment.note) {
          throw fieldError('adjustment.note', 'Justifique o ajuste acima de R$ 1,00');
        }
      }
      const lineCents = lines.map(({ line, title }) => settlementLineCents(line, title.origin === 'acquirer_debit'));
      // Só o débito do adquirente entra negativo, e nenhuma linha é zero (revisão da 4b, D3).
      lineCents.forEach((cents, i) => {
        if (cents <= 0n && lines[i]!.title.origin !== 'acquirer_debit') {
          throw fieldError(`lines.${i}.discount`, 'Desconto e retenções não podem passar do valor da linha');
        }
      });
      // Decisão 29 (revisão final da 4b, F6): o teto vale para o título inteiro, somando as linhas não estornadas
      // das baixas anteriores com a nova (o título está travado acima).
      const previous = await tx.financeSettlement.findMany({
        where: { titleId: { in: ids }, reversedAt: null },
        select: {
          titleId: true,
          principal: true,
          interest: true,
          fine: true,
          discount: true,
          withheld: true,
          withholdings: true,
        },
      });
      for (const { line, title, path } of lines) {
        // ADR-0057 §5: do fornecedor só se retém o previsto e aprovado na conta, tributo a tributo.
        if (title.direction === 'payable' && line.withholdings.length > 0) {
          const left = withholdingsLeft(
            title.withholdings,
            previous.filter((r) => r.titleId === title.id).map((r) => r.withholdings),
          );
          this.assertPlanned(line.withholdings, left, path);
        }
        // Decisão 29: acima do livre, só com a autorização no título, de outra pessoa que não quem registra.
        if (title.origin !== 'acquirer_debit') {
          const direction = title.direction as FinanceTitleDirection;
          const { used, free } = settlementTitleChargesCents(direction, [
            ...previous
              .filter((r) => r.titleId === title.id)
              .map((p) => ({
                principal: m2(p.principal),
                interest: m2(p.interest),
                fine: m2(p.fine),
                discount: m2(p.discount),
                withheld: m2(p.withheld),
              })),
            line,
          ]);
          const authorized = title.chargesAuthorizedAmount ? cents(title.chargesAuthorizedAmount) : null;
          if (used > free && (authorized === null || used > authorized || title.chargesAuthorizedBy === auth.user.id)) {
            // A pagar, o campo é o dos juros quando a linha os tem; senão, o do desconto (F7).
            const field =
              direction === 'payable' && moneyToCents(line.interest) + moneyToCents(line.fine) > 0n
                ? 'interest'
                : 'discount';
            throw new ProblemException('finance.charges_not_authorized', {
              errors: [
                {
                  path: `${path}.${field}`,
                  message:
                    title.chargesAuthorizedBy === auth.user.id
                      ? 'Quem autorizou não registra esta baixa'
                      : 'Passa do que foi autorizado para este título',
                },
              ],
            });
          }
        }
      }
      const total = lineCents.reduce((a, b) => a + b, 0n) + adjustment;
      if (total <= 0n) throw fieldError('lines', 'O total da baixa precisa ser maior que zero');
      const today = dateOf(await unitToday(tx, lines[0]!.title.unitId));
      if (input.settledOn > today) throw fieldError('settledOn', 'A data da baixa não pode ser no futuro');

      const batch = await tx.financeSettlementBatch.create({
        data: {
          tenantId: auth.session.tenantId,
          direction,
          accountId: account.id,
          legalEntityId: account.legalEntityId,
          settledOn: new Date(`${input.settledOn}T00:00:00Z`),
          amount: centsToMoney(total),
          adjustmentAmount: input.adjustment ? centsToMoney(adjustment) : null,
          adjustmentCategoryId: input.adjustment?.categoryId ?? null,
          adjustmentNote: input.adjustment?.note ?? null,
          reference: input.reference,
          recordedBy: auth.user.id,
          linkId: link?.id ?? null,
          linkKind: link?.kind ?? null,
        },
      });
      try {
        for (const [i, { line, title }] of lines.entries()) {
          await tx.financeSettlement.create({
            data: {
              tenantId: auth.session.tenantId,
              batchId: batch.id,
              titleId: title.id,
              principal: centsToMoney(moneyToCents(line.principal)),
              interest: centsToMoney(moneyToCents(line.interest)),
              fine: centsToMoney(moneyToCents(line.fine)),
              discount: centsToMoney(moneyToCents(line.discount)),
              withheld: centsToMoney(moneyToCents(line.withheld)),
              withholdings: storedWithholdings(line.withholdings),
              amount: centsToMoney(lineCents[i]!),
              recordedBy: auth.user.id,
            },
          });
        }
        await postFinance(tx, 'settlement', batch.id, auth.user.id);
      } catch (error) {
        const code = databaseCodeOf(error);
        if (code === 'finance_settlement_exceeds_open') throw new ProblemException('finance.settlement_exceeds_open');
        if (code === 'finance_withholding_exceeds') throw new ProblemException('finance.withholding_exceeds');
        throw error;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: lines[0]!.title.unitId,
          unitName: null,
          action: 'finance.settlement_recorded',
          entityType: 'settlement_batch',
          entityId: batch.id,
          entityLabel: `Baixa de ${String(lines.length)} título(s)`,
          changes: {
            direction,
            accountId: account.id,
            amount: centsToMoney(total),
            adjustment: input.adjustment ? centsToMoney(adjustment) : null,
            // Revisão da 4b (S3): os encargos e os descontos da baixa entram na trilha.
            charges: {
              interest: centsToMoney(lines.reduce((a, { line }) => a + moneyToCents(line.interest), 0n)),
              fine: centsToMoney(lines.reduce((a, { line }) => a + moneyToCents(line.fine), 0n)),
              discount: centsToMoney(lines.reduce((a, { line }) => a + moneyToCents(line.discount), 0n)),
              withheld: centsToMoney(lines.reduce((a, { line }) => a + moneyToCents(line.withheld), 0n)),
            },
            titleIds: ids,
          },
        },
        tx,
      );
      return this.batchView(tx, batch.id);
    }
  }

  private assertPlanned(items: readonly Withholding[], left: readonly Withholding[], path: string): void {
    const over = items.find(
      (w) => moneyToCents(w.amount) > moneyToCents(left.find((x) => x.tax === w.tax)?.amount ?? '0'),
    );
    if (!over) return;
    const planned = left.find((x) => x.tax === over.tax)?.amount ?? '0.00';
    throw new ProblemException('finance.withholding_exceeds', {
      errors: [
        {
          path: `${path}.withheld`,
          message: `${WITHHOLDING_TAX_LABELS[over.tax]}: o previsto na conta ainda a reter é R$ ${planned.replace('.', ',')}`,
        },
      ],
    });
  }

  /**
   * Estorno de uma linha da baixa (2.4.10): outra pessoa com `finance.approve`, que não registrou a baixa,
   * com motivo; o dinheiro volta por movimento novo e o título reabre. A devolução já paga não se estorna.
   */
  async reverse(auth: RequestAuth, client: ClientInfo, id: string, reason: string): Promise<SettlementBatch> {
    const readable = new Set(this.readable(auth));
    return this.db.run(async (tx) => {
      const line = await tx.financeSettlement.findUnique({ where: { id } });
      if (!line) throw new ProblemException('resource.not_found');
      const batch = await tx.financeSettlementBatch.findUniqueOrThrow({
        where: { id: line.batchId },
        select: { linkId: true },
      });
      // ADR-0064: a baixa ligada se estorna com a outra, na mesma transação. A saída volta antes da entrada, para a conta por
      // onde as duas passaram nunca ficar sem saldo no meio do caminho.
      const linked = batch.linkId
        ? await tx.financeSettlementBatch.findMany({
            where: { linkId: batch.linkId },
            select: { id: true },
            orderBy: { direction: 'asc' },
          })
        : [{ id: line.batchId }];
      const lines = batch.linkId
        ? await tx.financeSettlement.findMany({ where: { batchId: { in: linked.map((b) => b.id) } } })
        : [line];
      lines.sort((x, y) => linked.findIndex((b) => b.id === x.batchId) - linked.findIndex((b) => b.id === y.batchId));
      const titles = await tx.financeTitle.findMany({
        where: { id: { in: lines.map((l) => l.titleId) } },
        select: { id: true, saleId: true, unitId: true, origin: true },
      });
      const title = new Map(titles.map((t) => [t.id, t]));
      if (!readable.has(title.get(line.titleId)!.unitId)) throw new ProblemException('resource.not_found');
      if (titles.some((t) => !readable.has(t.unitId))) throw new ProblemException('access.forbidden');
      const saleIds = [...new Set(titles.flatMap((t) => (t.saleId ? [t.saleId] : [])))].sort();
      for (const saleId of saleIds) await tx.$queryRaw`SELECT id FROM sales WHERE id = ${saleId}::uuid FOR UPDATE`;
      await tx.$queryRaw`
        SELECT id FROM finance_titles WHERE id = ANY(${titles.map((t) => t.id)}::uuid[]) ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`
        SELECT id FROM finance_settlements WHERE id = ANY(${lines.map((l) => l.id)}::uuid[]) ORDER BY id FOR UPDATE`;
      for (const l of lines) await this.reverseLine(tx, auth, client, l.id, title.get(l.titleId)!, reason);
      return this.batchView(tx, line.batchId);
    });
  }

  /** O estorno de uma linha, com a venda, o título e a linha já travados. */
  private async reverseLine(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    title: { id: string; saleId: string | null; unitId: string; origin: string },
    reason: string,
  ): Promise<void> {
    const current = await tx.financeSettlement.findUniqueOrThrow({ where: { id } });
    if (current.reversedAt) throw new ProblemException('finance.invalid_transition');
    if (title.origin === 'refund') {
      throw new ProblemException('finance.invalid_transition', { detail: 'A devolução já paga não se estorna.' });
    }
    if (current.recordedBy === auth.user.id) throw new ProblemException('finance.self_approval');
    // Decisão 31: o título abatido não reabre.
    const written = await tx.financeTitle.findUniqueOrThrow({
      where: { id: title.id },
      select: { writtenOffAt: true },
    });
    if (written.writtenOffAt) {
      throw new ProblemException('finance.invalid_transition', {
        detail: 'O título teve o saldo abatido: a baixa não se estorna.',
      });
    }
    // Revisão da 4b (N3): a baixa do PIX ou da transferência do balcão não se estorna depois que a devolução
    // sobre esse pagamento foi paga ao cliente.
    if (title.origin === 'counter_pix' || title.origin === 'counter_transfer') {
      const full = await tx.financeTitle.findUniqueOrThrow({ where: { id: title.id }, select: { paymentId: true } });
      if (full.paymentId && (await tx.saleRefund.count({ where: { paymentId: full.paymentId, status: 'done' } }))) {
        throw new ProblemException('finance.invalid_transition', {
          detail: 'A devolução sobre este pagamento já foi paga ao cliente: a confirmação não se estorna.',
        });
      }
    }
    try {
      await tx.financeSettlement.update({
        where: { id },
        data: { reversedAt: this.clock.now(), reversedBy: auth.user.id, reverseReason: reason },
      });
      await postFinance(tx, 'settlement_reversal', id, auth.user.id);
    } catch (error) {
      // A venda já foi reduzida depois desta baixa (crédito à empresa ou devolução): o pago não pode ficar
      // abaixo do devolvido e do pendente (CHECK `sales_totals_check`).
      if (isCheckViolation(error) && violatedConstraintOf(error) === 'sales_totals_check') {
        throw new ProblemException('finance.invalid_transition', {
          detail: 'A venda já tem crédito ou devolução sobre este valor; resolva-os antes de estornar a baixa.',
        });
      }
      throw error;
    }
    // Revisão da 4b (N16): o título da nota cujo recebimento foi estornado não volta a ficar pagável.
    const reopened = await tx.financeTitle.findUniqueOrThrow({
      where: { id: title.id },
      select: { flags: true, settledAmount: true, status: true },
    });
    if (
      reopened.flags.includes('receipt_reversed_paid') &&
      cents(reopened.settledAmount) === 0n &&
      reopened.status !== 'cancelled'
    ) {
      await tx.financeTitle.update({
        where: { id: title.id },
        data: {
          status: 'cancelled',
          cancelledAt: this.clock.now(),
          cancelledBy: auth.user.id,
          cancelReason: 'Recebimento da nota estornado: o título sai com o estorno da baixa',
          version: { increment: 1 },
        },
      });
    }
    await this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: title.unitId,
        unitName: null,
        action: 'finance.settlement_reversed',
        entityType: 'settlement_batch',
        entityId: current.batchId,
        changes: { settlementId: id, titleId: title.id, amount: m2(current.amount), reason },
      },
      tx,
    );
  }

  // ---------------------------------------------------------------- transferências e depósitos

  private async transferView(tx: TenantTransactionClient, id: string): Promise<FinanceTransfer> {
    const t = await tx.financeTransfer.findUniqueOrThrow({ where: { id } });
    const [accounts, users] = await Promise.all([
      tx.financeAccount.findMany({
        where: { id: { in: [t.fromAccountId, t.toAccountId] } },
        select: { id: true, name: true, kind: true },
      }),
      tx.user.findMany({
        where: {
          id: { in: [t.recordedBy, ...(t.receivedBy ? [t.receivedBy] : []), ...(t.reversedBy ? [t.reversedBy] : [])] },
        },
        select: { id: true, name: true },
      }),
    ]);
    const days = await tx.financeMovement.findMany({
      where: { transferId: id, kind: { in: ['transfer_out', 'transfer_in'] } },
      select: { accountId: true, businessDate: true },
    });
    const fee = t.feeTitleId
      ? await tx.financeTitle.findUnique({ where: { id: t.feeTitleId }, select: { id: true, amount: true } })
      : null;
    const dayAt = (accountId: string) => {
      const found = days.find((d) => d.accountId === accountId);
      return found ? dateOf(found.businessDate) : null;
    };
    const account = new Map(accounts.map((a) => [a.id, { ...a, kind: a.kind as FinanceAccountKind }]));
    const userName = new Map(users.map((u) => [u.id, u.name]));
    return {
      id: t.id,
      kind: t.kind as FinanceTransferKind,
      status: t.status as FinanceTransferStatus,
      from: account.get(t.fromAccountId)!,
      to: account.get(t.toAccountId)!,
      amount: m2(t.amount),
      receivedAmount: t.receivedAmount ? m2(t.receivedAmount) : null,
      note: t.note,
      receiveNote: t.receiveNote,
      fee: fee ? { titleId: fee.id, amount: m2(fee.amount) } : null,
      movedOn: dayAt(t.fromAccountId) ?? dateOf(t.recordedAt),
      // Sem valor recebido não há lançamento de chegada: vale o dia da confirmação.
      receivedOn: dayAt(t.toAccountId) ?? (t.receivedAt ? dateOf(t.receivedOn ?? t.receivedAt) : null),
      recorded: { at: t.recordedAt.toISOString(), userId: t.recordedBy, name: userName.get(t.recordedBy) ?? '' },
      received:
        t.receivedAt && t.receivedBy
          ? { at: t.receivedAt.toISOString(), userId: t.receivedBy, name: userName.get(t.receivedBy) ?? '' }
          : null,
      reversed:
        t.reversedAt && t.reversedBy && t.reverseReason
          ? {
              at: t.reversedAt.toISOString(),
              userId: t.reversedBy,
              name: userName.get(t.reversedBy) ?? '',
              reason: t.reverseReason,
            }
          : null,
    };
  }

  /** Escrever numa conta: a da unidade com `finance.write` nela; a bancária sem unidade, só de rede. */
  private canWrite(auth: RequestAuth, account: { unitId: string | null }): boolean {
    return account.unitId ? hasAt(auth.grants, account.unitId, 'finance.write') : this.networkWriter(auth);
  }

  /**
   * Transferência entre contas do mesmo CNPJ (banco e cofre), na hora; depósito do cofre no banco pela conta
   * de trânsito (entra quando o Financeiro confirma no extrato). O caixa só se movimenta pela sessão. Sempre dentro de
   * uma transação já aberta: a conciliação (0.78.0) a liga ao extrato, e a tela (0.86.0) lança a tarifa junto.
   */
  async recordTransfer(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    input: Omit<FinanceTransferCreateInput, 'fee'>,
    fee: { titleId: string; amount: string } | null = null,
  ): Promise<FinanceTransfer> {
    {
      const [from, to] = await Promise.all([
        tx.financeAccount.findUnique({ where: { id: input.fromAccountId } }),
        tx.financeAccount.findUnique({ where: { id: input.toAccountId } }),
      ]);
      const usable = (a: typeof from) => a?.status === 'active' && (a.kind === 'bank' || a.kind === 'safe');
      if (!usable(from) || !this.canWrite(auth, from!)) {
        throw fieldError('fromAccountId', 'Selecione uma conta bancária ou um cofre ativo em que você lança');
      }
      if (!usable(to) || !this.canWrite(auth, to!)) {
        throw fieldError('toAccountId', 'Selecione uma conta bancária ou um cofre ativo em que você lança');
      }
      if (from!.legalEntityId !== to!.legalEntityId) throw new ProblemException('finance.entity_mismatch');
      if (input.kind === 'deposit' && (from!.kind !== 'safe' || to!.kind !== 'bank')) {
        throw fieldError('kind', 'O depósito é do cofre para a conta bancária');
      }
      // Revisão da 4b (N13): do cofre para o banco, só pelo depósito (passa pelo trânsito e o Financeiro confirma).
      if (input.kind === 'transfer' && from!.kind === 'safe' && to!.kind === 'bank') {
        throw fieldError('kind', 'Do cofre para a conta bancária, use o depósito');
      }
      const unitId =
        from!.kind === 'safe' ? from!.unitId : to!.kind === 'safe' ? to!.unitId : (from!.unitId ?? to!.unitId);
      await this.assertMoneyDay(tx, 'movedOn', input.movedOn, unitId, [from!.id, to!.id]);
      const transfer = await tx.financeTransfer.create({
        data: {
          tenantId: auth.session.tenantId,
          kind: input.kind,
          fromAccountId: from!.id,
          toAccountId: to!.id,
          unitId,
          amount: centsToMoney(moneyToCents(input.amount)),
          status: input.kind === 'transfer' ? 'done' : 'in_transit',
          note: input.note,
          movedOn: input.movedOn ? dateColumn(input.movedOn) : null,
          recordedBy: auth.user.id,
          feeTitleId: fee?.titleId ?? null,
        },
      });
      await postFinance(
        tx,
        input.kind === 'transfer' ? 'transfer_direct' : 'transfer_dispatch',
        transfer.id,
        auth.user.id,
      );
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId,
          unitName: null,
          action: 'finance.transfer_recorded',
          entityType: 'finance_transfer',
          entityId: transfer.id,
          changes: {
            kind: input.kind,
            fromAccountId: from!.id,
            toAccountId: to!.id,
            amount: m2(transfer.amount),
            movedOn: input.movedOn,
            ...(fee ? { feeTitleId: fee.titleId, fee: fee.amount } : {}),
          },
        },
        tx,
      );
      return this.transferView(tx, transfer.id);
    }
  }

  /** O dia em que o dinheiro andou (0.78.0, ADR-0059 §6): nem no futuro, nem antes do saldo inicial das contas. */
  private async assertMoneyDay(
    tx: TenantTransactionClient,
    path: string,
    day: string | null,
    unitId: string | null,
    accountIds: string[],
  ): Promise<void> {
    if (!day) return;
    if (day > (await this.today(tx, unitId))) throw fieldError(path, 'A data não pode ser no futuro');
    const [opening] = await tx.$queryRaw<{ day: Date | null }[]>`
      SELECT max(m.business_date) AS day FROM finance_movements m
       WHERE m.account_id = ANY(${accountIds}::uuid[]) AND m.kind = 'opening'`;
    if (opening?.day && day < dateOf(opening.day)) {
      throw fieldError(
        path,
        `A data não pode ser anterior ao saldo inicial das contas (${brDay(dateOf(opening.day))})`,
      );
    }
  }

  private async today(tx: TenantTransactionClient, unitId: string | null): Promise<string> {
    if (unitId) return dateOf(await unitToday(tx, unitId));
    return this.clock.now().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  }

  /** Confirmação do depósito no extrato: o que chegou (diferente do enviado, só com nota). */
  async confirmDeposit(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceDepositConfirmInput,
  ): Promise<FinanceTransfer> {
    return this.db.run((tx) => this.receiveDeposit(tx, auth, client, id, input));
  }

  /** A confirmação dentro de uma transação já aberta (0.78.0): a conciliação confirma e já liga ao extrato. */
  async receiveDeposit(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: FinanceDepositConfirmInput,
  ): Promise<FinanceTransfer> {
    {
      await tx.$queryRaw`SELECT id FROM finance_transfers WHERE id = ${id}::uuid FOR UPDATE`;
      const transfer = await tx.financeTransfer.findUnique({ where: { id } });
      if (!transfer || transfer.kind !== 'deposit') throw new ProblemException('resource.not_found');
      const to = await tx.financeAccount.findUniqueOrThrow({ where: { id: transfer.toAccountId } });
      if (!this.canWrite(auth, to) && !(transfer.unitId && hasAt(auth.grants, transfer.unitId, 'finance.write'))) {
        throw new ProblemException('resource.not_found');
      }
      if (transfer.status !== 'in_transit') throw new ProblemException('finance.invalid_transition');
      const received = moneyToCents(input.receivedAmount);
      if (received !== cents(transfer.amount) && !input.note) {
        throw fieldError('note', 'Explique a diferença entre o depositado e o que chegou');
      }
      // Decisão 30: o depósito com diferença é confirmado por outra pessoa, que não o registrou.
      if (received !== cents(transfer.amount) && transfer.recordedBy === auth.user.id) {
        throw new ProblemException('finance.self_approval', {
          detail: 'O depósito com diferença é confirmado por outra pessoa, que não o registrou.',
        });
      }
      if (input.receivedOn) {
        await this.assertMoneyDay(tx, 'receivedOn', input.receivedOn, transfer.unitId, [to.id]);
        const sent = await tx.financeMovement.findFirst({
          where: { transferId: id, accountId: transfer.fromAccountId, kind: 'transfer_out' },
          select: { businessDate: true },
        });
        if (sent && input.receivedOn < dateOf(sent.businessDate)) {
          throw fieldError('receivedOn', `O depósito saiu do cofre em ${brDay(dateOf(sent.businessDate))}`);
        }
      }
      await tx.financeTransfer.update({
        where: { id },
        data: {
          status: 'done',
          receivedAmount: centsToMoney(received),
          receivedAt: this.clock.now(),
          receivedBy: auth.user.id,
          receiveNote: input.note,
          receivedOn: input.receivedOn ? dateColumn(input.receivedOn) : null,
        },
      });
      await postFinance(tx, 'transfer_receive', id, auth.user.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: transfer.unitId,
          unitName: null,
          action: 'finance.deposit_confirmed',
          entityType: 'finance_transfer',
          entityId: id,
          changes: {
            amount: m2(transfer.amount),
            receivedAmount: centsToMoney(received),
            receivedOn: input.receivedOn,
          },
        },
        tx,
      );
      return this.transferView(tx, id);
    }
  }

  /**
   * Estorno da transferência entre contas ou do depósito (0.23.0, C-23, G6): `finance.approve` nas duas contas
   * (a bancária sem unidade, só de rede), outra pessoa que não registrou nem confirmou, com motivo. A
   * `finance_post` estorna todos os lançamentos, do último ao primeiro; o cofre que ficaria negativo recusa.
   */
  async reverseTransfer(auth: RequestAuth, client: ClientInfo, id: string, reason: string): Promise<FinanceTransfer> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM finance_transfers WHERE id = ${id}::uuid FOR UPDATE`;
      const transfer = await tx.financeTransfer.findUnique({ where: { id } });
      if (!transfer || !['transfer', 'deposit'].includes(transfer.kind)) {
        throw new ProblemException('resource.not_found');
      }
      const accounts = await tx.financeAccount.findMany({
        where: { id: { in: [transfer.fromAccountId, transfer.toAccountId] } },
        select: { unitId: true },
      });
      const approver = (a: { unitId: string | null }) =>
        a.unitId
          ? hasAt(auth.grants, a.unitId, 'finance.approve')
          : networkPermissions(auth.grants).includes('finance.approve');
      if (accounts.length !== 2 || !accounts.every(approver)) throw new ProblemException('resource.not_found');
      if (transfer.status !== 'done' && !(transfer.kind === 'deposit' && transfer.status === 'in_transit')) {
        throw new ProblemException('finance.invalid_transition');
      }
      if (transfer.recordedBy === auth.user.id || transfer.receivedBy === auth.user.id) {
        throw new ProblemException('finance.self_approval', {
          detail: 'O estorno é feito por outra pessoa, que não registrou nem confirmou a transferência.',
        });
      }
      await tx.financeTransfer.update({
        where: { id },
        data: { status: 'reversed', reversedAt: this.clock.now(), reversedBy: auth.user.id, reverseReason: reason },
      });
      await postFinance(tx, 'transfer_reversal', id, auth.user.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: transfer.unitId,
          unitName: null,
          action: 'finance.transfer_reversed',
          entityType: 'finance_transfer',
          entityId: id,
          changes: { kind: transfer.kind, previousStatus: transfer.status, amount: m2(transfer.amount), reason },
        },
        tx,
      );
      return this.transferView(tx, id);
    });
  }

  /** Transferências e depósitos das unidades com `finance.read` (as entre bancos sem unidade, só a rede). */
  /** Releitura da transferência para a idempotência (revisão da 4b, S7): só o id fica guardado. */
  async getTransfer(auth: RequestAuth, id: string): Promise<FinanceTransfer> {
    const readable = this.readable(auth);
    return this.db.run(async (tx) => {
      const row = await tx.financeTransfer.findUnique({ where: { id }, select: { unitId: true, kind: true } });
      if (
        !row ||
        !['transfer', 'deposit'].includes(row.kind) ||
        (!this.networkReader(auth) && !(row.unitId && readable.includes(row.unitId)))
      ) {
        throw new ProblemException('resource.not_found');
      }
      return this.transferView(tx, id);
    });
  }

  async listTransfers(auth: RequestAuth, query: FinanceTransferListQueryParsed): Promise<FinanceTransferPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('finance_transfers', owner, query.cursor) : null;
    const readable = this.readable(auth);
    return this.db.run(async (tx) => {
      const filters: Prisma.FinanceTransferWhereInput[] = [
        { kind: { in: query.kind ? [query.kind] : ['transfer', 'deposit'] } },
        this.networkReader(auth) ? {} : { unitId: { in: readable } },
      ];
      if (query.status) filters.push({ status: query.status });
      if (query.accountId) filters.push({ OR: [{ fromAccountId: query.accountId }, { toAccountId: query.accountId }] });
      if (query.from || query.to) {
        const day = {
          ...(query.from ? { gte: dateColumn(query.from) } : {}),
          ...(query.to ? { lte: dateColumn(query.to) } : {}),
        };
        // Sem o dia informado, vale o do registro, no horário do Brasil (o mesmo dia do movimento).
        const recorded = {
          ...(query.from ? { gte: new Date(`${query.from}T00:00:00-03:00`) } : {}),
          ...(query.to ? { lt: new Date(Date.parse(`${query.to}T00:00:00-03:00`) + 86_400_000) } : {}),
        };
        filters.push({ OR: [{ movedOn: day }, { movedOn: null, recordedAt: recorded }] });
      }
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.financeTransfer.findMany({
        where: { AND: filters },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
        select: { id: true },
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('finance_transfers', owner, { name: last.id, id: last.id }),
      );
      const items: FinanceTransfer[] = [];
      for (const row of page.items) items.push(await this.transferView(tx, row.id));
      return { items, nextCursor: page.nextCursor };
    });
  }

  // ---------------------------------------------------------------- extrato

  /**
   * Extrato da conta (2.4.12, S11): quem lê de uma unidade vê só os movimentos dela; o saldo da conta
   * bancária, só a rede (o do caixa e do cofre, quem lê a unidade).
   */
  async statement(
    auth: RequestAuth,
    accountId: string,
    query: FinanceMovementListQueryParsed,
  ): Promise<FinanceStatement> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('finance_movements', owner, query.cursor) : null;
    const readable = this.readable(auth);
    const network = this.networkReader(auth);
    return this.db.run(async (tx) => {
      const account = await tx.financeAccount.findUnique({ where: { id: accountId } });
      if (!account || (!network && !(account.unitId ? readable.includes(account.unitId) : readable.length > 0))) {
        throw new ProblemException('resource.not_found');
      }
      // Revisão da 4b (S1, decisão 20): o caixa em uso não tem extrato (o esperado é cego), nem para o operador
      // na própria sessão ainda não fechada.
      if (account.kind === 'cash_register') {
        const inUse = await tx.cashSession.count({
          where: {
            accountId,
            OR: [{ status: { in: ['open', 'recount'] } }, { operatorId: auth.user.id, status: { not: 'closed' } }],
          },
        });
        if (inUse) throw new ProblemException('cash.session_active');
      }
      const filters: Prisma.FinanceMovementWhereInput[] = [{ accountId }];
      if (!network) filters.push({ unitId: { in: readable } });
      if (query.from) filters.push({ businessDate: { gte: new Date(`${query.from}T00:00:00Z`) } });
      if (query.to) filters.push({ businessDate: { lte: new Date(`${query.to}T00:00:00Z`) } });
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.financeMovement.findMany({
        where: { AND: filters },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('finance_movements', owner, { name: last.id, id: last.id }),
      );
      // O saldo da conta bancária e o do trânsito (do CNPJ inteiro) só para a rede (S11; revisão da 4b, S5).
      const showBalance = network || (account.unitId !== null && account.kind !== 'bank');
      const balance = showBalance ? await balanceOf(tx, accountId) : null;
      const [views, titles] = await Promise.all([
        this.movementViews(tx, page.items),
        settledTitles(
          tx,
          auth,
          page.items.map((r) => r.settlementBatchId),
        ),
      ]);
      return {
        items: views.map((v) => {
          const settled = v.settlementBatchId ? (titles.get(v.settlementBatchId) ?? []) : [];
          return { ...v, titles: settled.slice(0, 3), titlesCount: settled.length };
        }),
        nextCursor: page.nextCursor,
        balance,
        period: showBalance ? await this.period(tx, accountId, query) : null,
        asOf: this.clock.now().toISOString(),
      };
    });
  }

  /** O período do extrato (ADR-0064): saldo inicial + entradas − saídas = saldo final. O saldo da conta é a soma do razão. */
  private async period(
    tx: TenantTransactionClient,
    accountId: string,
    query: Pick<FinanceMovementListQueryParsed, 'from' | 'to'>,
  ): Promise<FinanceStatement['period']> {
    const from = query.from ? dateColumn(query.from) : null;
    const to = query.to ? dateColumn(query.to) : null;
    const [row] = await tx.$queryRaw<{ opening: Money; inflow: Money; outflow: Money }[]>`
      SELECT coalesce(sum(m.amount) FILTER (WHERE m.business_date < ${from}::date), 0) AS opening,
             coalesce(sum(m.amount) FILTER (WHERE m.amount > 0
               AND (${from}::date IS NULL OR m.business_date >= ${from}::date)), 0) AS inflow,
             coalesce(-sum(m.amount) FILTER (WHERE m.amount < 0
               AND (${from}::date IS NULL OR m.business_date >= ${from}::date)), 0) AS outflow
        FROM finance_movements m
       WHERE m.account_id = ${accountId}::uuid AND (${to}::date IS NULL OR m.business_date <= ${to}::date)`;
    const [opening, inflow, outflow] = [cents(row!.opening), cents(row!.inflow), cents(row!.outflow)];
    return {
      from: query.from ?? null,
      to: query.to ?? null,
      opening: centsToMoney(opening),
      inflow: centsToMoney(inflow),
      outflow: centsToMoney(outflow),
      closing: centsToMoney(opening + inflow - outflow),
    };
  }

  /** Os movimentos como no extrato: o texto diz a venda ou a outra conta, nunca a pessoa. */
  async movementViews(tx: TenantTransactionClient, rows: readonly MovementRow[]): Promise<FinanceMovement[]> {
    if (rows.length === 0) return [];
    const ids = (pick: (r: MovementRow) => string | null) => [
      ...new Set(rows.map(pick).filter((x): x is string => !!x)),
    ];
    const [units, users, transfers, payments, refunds] = await Promise.all([
      tx.unit.findMany({ where: { id: { in: ids((r) => r.unitId) } }, select: { id: true, name: true } }),
      tx.user.findMany({ where: { id: { in: ids((r) => r.recordedBy) } }, select: { id: true, name: true } }),
      tx.financeTransfer.findMany({
        where: { id: { in: ids((r) => r.transferId) } },
        select: { id: true, fromAccountId: true, toAccountId: true },
      }),
      tx.salePayment.findMany({ where: { id: { in: ids((r) => r.paymentId) } }, select: { id: true, saleId: true } }),
      tx.saleRefund.findMany({ where: { id: { in: ids((r) => r.refundId) } }, select: { id: true, saleId: true } }),
    ]);
    const sales = await tx.sale.findMany({
      where: { id: { in: [...payments.map((p) => p.saleId), ...refunds.map((r) => r.saleId)] } },
      select: { id: true, number: true },
    });
    const otherAccounts = await tx.financeAccount.findMany({
      where: { id: { in: transfers.flatMap((t) => [t.fromAccountId, t.toAccountId]) } },
      select: { id: true, name: true },
    });
    const unitName = new Map(units.map((u) => [u.id, u.name]));
    const userName = new Map(users.map((u) => [u.id, u.name]));
    const transfer = new Map(transfers.map((t) => [t.id, t]));
    const accountName = new Map(otherAccounts.map((a) => [a.id, a.name]));
    const saleNumber = new Map(sales.map((s) => [s.id, s.number]));
    const paymentSale = new Map(payments.map((p) => [p.id, p.saleId]));
    const refundSale = new Map(refunds.map((r) => [r.id, r.saleId]));
    const describe = (r: MovementRow): string => {
      const kind = r.kind as FinanceMovementKind;
      const base = FINANCE_MOVEMENT_KIND_LABELS[kind];
      if (r.transferId) {
        const t = transfer.get(r.transferId);
        const other = t ? (t.fromAccountId === r.accountId ? t.toAccountId : t.fromAccountId) : null;
        return other ? `${base} · ${accountName.get(other) ?? ''}` : base;
      }
      const saleId = r.paymentId ? paymentSale.get(r.paymentId) : r.refundId ? refundSale.get(r.refundId) : null;
      if (saleId) return `${base} · venda nº ${String(saleNumber.get(saleId) ?? '')}`;
      return base;
    };
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as FinanceMovementKind,
      amount: m2(r.amount),
      businessDate: dateOf(r.businessDate),
      unitId: r.unitId,
      unitName: r.unitId ? (unitName.get(r.unitId) ?? null) : null,
      description: describe(r),
      settlementBatchId: r.settlementBatchId,
      transferId: r.transferId,
      sessionId: r.sessionId,
      recorded: {
        at: r.recordedAt.toISOString(),
        userId: r.recordedBy,
        name: r.recordedBy ? (userName.get(r.recordedBy) ?? '') : '',
      },
    }));
  }
}
