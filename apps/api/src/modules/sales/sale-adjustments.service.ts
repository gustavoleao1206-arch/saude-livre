import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  centsToMoney,
  moneyToCents,
  type PaymentMethod,
  REFUND_METHOD_LABELS,
  type RefundMethod,
  refundDueCents,
  type SaleRefund,
  type SaleRefundExecuteRequestSchema,
  type SaleRefundListQuerySchema,
  type SaleRefundPage,
  type SaleRefundRerouteRequestSchema,
  type SaleRequest,
  type SaleRequestCreateRequestSchema,
  type SalePackageSwapRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { PaymentKeyCipher, paymentKeyHint } from '../../core/crypto/payment-key.js';
import { assertVersion } from '../../core/db/optimistic.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import { postFinance } from '../finance/finance-ledger.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { applyCancellation, cancellationOf } from './sale-cancellation.js';
import { assertInvoiceReducible, reduceInvoice } from './sale-invoice.js';
import { SalePartiesService } from './sale-parties.service.js';
import { assertSaleUnit, counterSession } from './sale-payments.service.js';
import {
  loadSale,
  personNames,
  refundViews,
  type RefundPlanJson,
  type RequestItemJson,
  SALE_INCLUDE,
  type SaleRow,
} from './sale-views.js';
import { recomputeSaleTotals, type SaleRequestApproveInput, SalesService } from './sales.service.js';

export type SaleRequestCreateInput = z.output<typeof SaleRequestCreateRequestSchema>;
/** (M09 P6) A troca de vacina do pacote chega pela rota própria e vira um pedido `package_swap`. */
export type SalePackageSwapInput = z.output<typeof SalePackageSwapRequestSchema>;
type AnyRequestInput = SaleRequestCreateInput | ({ kind: 'package_swap' } & SalePackageSwapInput);
export type SaleRefundListQueryParsed = z.output<typeof SaleRefundListQuerySchema>;
export type SaleRefundExecuteInput = z.output<typeof SaleRefundExecuteRequestSchema>;
export type SaleRefundRerouteInput = z.output<typeof SaleRefundRerouteRequestSchema>;

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);
const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(m2(v));

/** A devolução sai pela forma do pagamento (decisão 4). */
export const NATURAL_REFUND_METHOD: Readonly<Record<PaymentMethod, RefundMethod>> = {
  cash: 'cash',
  pix: 'pix',
  bank_transfer: 'bank_transfer',
  debit_card: 'card_reversal',
  credit_card: 'card_reversal',
};
const needsKey = (method: string): boolean => method === 'pix' || method === 'bank_transfer';

/** Quanto do pagamento já está comprometido com devoluções (pendentes, com o Financeiro ou feitas). */
const refundedFrom = (sale: SaleRow, paymentId: string): bigint =>
  sale.refunds
    .filter((r) => r.paymentId === paymentId && r.status !== 'rerouted')
    .reduce((a, r) => a + cents(r.amount), 0n);

/**
 * Correção de pagamento, cancelamento com devolução e devoluções (Etapa 4a, 2.4.8). Quem pede é quem
 * vende; aprova outra pessoa com `sales.approve`, na versão vista da venda. A chave PIX do pagador só
 * existe cifrada (ADR-0009) e nunca vai para o JSON, a auditoria ou as respostas.
 */
@Injectable()
export class SaleAdjustmentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly cursors: CursorCodec,
    private readonly keys: PaymentKeyCipher,
    private readonly sales: SalesService,
    private readonly parties: SalePartiesService,
  ) {}

  private canRead(auth: RequestAuth) {
    return (unitId: string) => hasAt(auth.grants, unitId, 'sales.read');
  }

  // ---------------------------------------------------------------- pedidos

  async createRequest(
    auth: RequestAuth,
    client: ClientInfo,
    saleId: string,
    input: AnyRequestInput,
  ): Promise<SaleRequest> {
    const id = await this.db.run(async (tx) => {
      const sale = await loadSale(tx, saleId, this.canRead(auth), true);
      if (!hasAt(auth.grants, sale.unitId, 'sales.write')) throw new ProblemException('access.forbidden');
      if (sale.status !== 'confirmed') throw new ProblemException('sale.invalid_transition');
      if (sale.customerKind !== 'person') {
        // Venda à empresa (2.4.9): só o cancelamento, que reduz a fatura; não há pagamento no balcão.
        if (input.kind !== 'cancellation') {
          throw new ProblemException('sale.invalid_transition', { detail: 'A venda à empresa é paga pela fatura.' });
        }
        if (!hasAt(auth.grants, sale.unitId, 'companies.read')) throw new ProblemException('access.forbidden');
      }
      assertVersion(sale, input.version);
      if (sale.requests.some((r) => r.status === 'pending')) throw new ProblemException('sale.request_pending');
      const requestId = randomUUID();
      const base = {
        tenantId: sale.tenantId,
        id: requestId,
        saleId: sale.id,
        unitId: sale.unitId,
        kind: input.kind,
        saleVersion: sale.version,
        reason: input.reason,
        requestedAt: this.clock.now(),
        requestedBy: auth.user.id,
      };
      let data: Prisma.SaleRequestUncheckedCreateInput;
      let audited: Record<string, unknown>;
      if (input.kind === 'payment_correction') {
        const payment = sale.payments.find((p) => p.id === input.paymentId && !p.correctedAt);
        if (!payment) throw fieldError('paymentId', 'Selecione um pagamento vigente desta venda');
        if (refundedFrom(sale, payment.id) > 0n) {
          throw fieldError('paymentId', 'Este pagamento já tem devolução: a correção não se aplica');
        }
        const session = await tx.cashSession.findUnique({ where: { id: payment.sessionId }, select: { status: true } });
        if (session?.status !== 'open') throw new ProblemException('cash.session_not_open');
        data = { ...base, paymentId: payment.id };
        audited = { kind: input.kind, number: sale.number, paymentId: payment.id, reason: input.reason };
      } else if (input.kind === 'package_swap') {
        // M09 (P6): a dose pendente do pacote troca por outra vacina da mesma linha do cartão, sem diferença de preço.
        const swap = await swapTarget(tx, sale, input.entitlementId, input.vaccineId);
        data = {
          ...base,
          swapEntitlementId: swap.entitlementId,
          swapFromVaccineId: swap.fromVaccineId,
          swapVaccineId: swap.toVaccineId,
        };
        audited = { kind: input.kind, number: sale.number, reason: input.reason };
      } else {
        const { lines, total: cancelled } = await cancellationOf(tx, sale, input.items, 'items');
        const newTotal = cents(sale.total) - cancelled;
        // Venda à empresa (2.4.9): sem devolução no balcão; o que já foi pago e passa do novo total vira
        // crédito à empresa na aprovação (o Financeiro paga ou compensa).
        const company = sale.customerKind === 'company';
        if (company && (input.refundPlan.length > 0 || input.pixKey)) {
          throw fieldError('refundPlan', 'Na venda à empresa, o que passar do novo total vira crédito no Financeiro');
        }
        // Revisão da 4b (N1/D4): a fatura precisa poder descer para o novo total (parcela paga em parte não).
        if (company) await assertInvoiceReducible(tx, sale.id, newTotal);
        const due = company
          ? 0n
          : refundDueCents(cents(sale.paidTotal), cents(sale.refundedTotal), cents(sale.refundPendingTotal), newTotal);
        let planned = 0n;
        const plan: RefundPlanJson[] = input.refundPlan.map((p, i) => {
          const payment = sale.payments.find((x) => x.id === p.paymentId && !x.correctedAt);
          if (!payment)
            throw fieldError(`refundPlan.${String(i)}.paymentId`, 'Selecione um pagamento vigente desta venda');
          const natural = NATURAL_REFUND_METHOD[payment.method as PaymentMethod];
          if (p.method !== natural) {
            throw fieldError(
              `refundPlan.${String(i)}.method`,
              `A devolução sai pela forma do pagamento: ${REFUND_METHOD_LABELS[natural]}`,
            );
          }
          const amount = moneyToCents(p.amount);
          if (amount <= 0n || amount > cents(payment.amount) - refundedFrom(sale, payment.id)) {
            throw fieldError(`refundPlan.${String(i)}.amount`, 'O valor passa do que resta deste pagamento');
          }
          planned += amount;
          return { paymentId: payment.id, method: p.method, amount: centsToMoney(amount) };
        });
        if (planned !== due) {
          throw new ProblemException('sale.refund_plan_mismatch', {
            detail: `A devolver: R$ ${centsToMoney(due).replace('.', ',')}.`,
          });
        }
        if (!plan.some((p) => needsKey(p.method)) && input.pixKey) {
          throw fieldError('pixKey', 'A chave PIX só vale para devolução por PIX ou transferência');
        }
        const items: RequestItemJson[] = lines.map((l) => ({
          itemId: l.item.id,
          quantity: l.quantity,
          amount: centsToMoney(l.amount),
          // M09: no pacote, as doses escolhidas (a aprovação refaz a conta com elas).
          ...(l.item.itemKind === 'package' ? { entitlementIds: l.entitlementIds } : {}),
        }));
        data = {
          ...base,
          items: items as unknown as Prisma.InputJsonValue,
          refundPlan: plan as unknown as Prisma.InputJsonValue,
          newTotal: centsToMoney(newTotal),
          refundTotal: centsToMoney(due),
          paymentKeyCiphertext: input.pixKey
            ? this.keys.seal({ tenantId: sale.tenantId, kind: 'sale_request', id: requestId }, input.pixKey)
            : null,
        };
        audited = { kind: input.kind, number: sale.number, refundTotal: centsToMoney(due), reason: input.reason };
      }
      await tx.saleRequest.create({ data });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'sale.request_created',
          entityType: 'sale_request',
          entityId: requestId,
          changes: audited,
        },
        tx,
      );
      return requestId;
    });
    return this.sales.getRequest(auth, id);
  }

  /** Aprova a correção ou o cancelamento (o desconto: `SalesService.approveDiscount`). */
  async approve(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: SaleRequestApproveInput,
  ): Promise<void> {
    const { sale, request } = await this.sales.lockDecision(tx, auth, id);
    this.sales.assertDecider(auth, sale, request);
    // Quem recebeu o pagamento não aprova a correção nem a devolução dele (decisão 22).
    const touched =
      request.kind === 'payment_correction'
        ? [request.paymentId]
        : (request.refundPlan as unknown as RefundPlanJson[]).map((p) => p.paymentId);
    if (sale.payments.some((p) => touched.includes(p.id) && p.receivedBy === auth.user.id)) {
      throw new ProblemException('sale.self_approval', {
        detail: 'Você recebeu este pagamento: a correção ou a devolução dele é decidida por outra pessoa.',
      });
    }
    if (sale.status !== 'confirmed' || sale.version !== input.saleVersion || sale.version !== request.saleVersion) {
      throw new ProblemException('resource.version_conflict');
    }
    const now = this.clock.now();
    const actor = { ...actorOf(auth, client), unitId: sale.unitId, unitName: null };
    if (request.kind === 'payment_correction') {
      const payment = sale.payments.find((p) => p.id === request.paymentId)!;
      if (payment.correctedAt) throw new ProblemException('sale.invalid_transition');
      await tx.saleRequest.update({
        where: { id },
        data: { status: 'approved', decidedAt: now, decidedBy: auth.user.id, decisionNote: input.note },
      });
      await tx.salePayment.update({
        where: { id: payment.id },
        data: {
          correctedAt: now,
          correctedBy: auth.user.id,
          correctionRequestId: request.id,
          correctionReason: request.reason ?? 'Correção aprovada',
        },
      });
      if (payment.method === 'cash') {
        await postFinance(tx, 'payment_reversal', payment.id, auth.user.id, {
          insufficient: 'cash.insufficient_balance',
        });
      } else {
        const [session] = await tx.$queryRaw<{ status: string }[]>`
          SELECT status FROM cash_sessions WHERE id = ${payment.sessionId}::uuid FOR SHARE`;
        if (session?.status !== 'open') throw new ProblemException('cash.session_not_open');
        // Títulos travados em ordem de id antes de decidir (ADR-0011 §6; revisão da 4a, D12).
        await tx.$queryRaw`SELECT id FROM finance_titles WHERE payment_id = ${payment.id}::uuid ORDER BY id FOR UPDATE`;
        const titles = await tx.financeTitle.findMany({
          where: { paymentId: payment.id, status: { not: 'cancelled' } },
          select: { status: true },
        });
        if (titles.some((t) => t.status !== 'open')) {
          throw new ProblemException('finance.invalid_transition', {
            detail: 'O Financeiro já baixou este pagamento: use o cancelamento com devolução.',
          });
        }
        await tx.financeTitle.updateMany({
          where: { paymentId: payment.id, status: 'open' },
          data: {
            status: 'cancelled',
            cancelledAt: now,
            cancelledBy: auth.user.id,
            cancelReason: `Pagamento corrigido (venda ${String(sale.number)})`,
            version: { increment: 1 },
          },
        });
      }
      await this.audit.record(
        {
          ...actor,
          action: 'sale.request_approved',
          entityType: 'sale_request',
          entityId: id,
          changes: { kind: request.kind, number: sale.number },
        },
        tx,
      );
      await this.audit.record(
        {
          ...actor,
          action: 'sale.payment_corrected',
          entityType: 'sale_payment',
          entityId: payment.id,
          changes: {
            number: sale.number,
            paymentId: payment.id,
            method: payment.method,
            amount: m2(payment.amount),
            requestId: id,
          },
        },
        tx,
      );
      return;
    }
    if (request.kind === 'package_swap') {
      // A regra vale de novo na decisão: a dose pode ter sido agendada, aplicada ou cancelada enquanto o pedido esperava.
      const swap = await swapTarget(tx, sale, request.swapEntitlementId!, request.swapVaccineId!);
      if (swap.fromVaccineId !== request.swapFromVaccineId) throw new ProblemException('resource.version_conflict');
      await tx.saleRequest.update({
        where: { id },
        data: { status: 'approved', decidedAt: now, decidedBy: auth.user.id, decisionNote: input.note },
      });
      await tx.doseEntitlement.update({ where: { id: swap.entitlementId }, data: { vaccineId: swap.toVaccineId } });
      await this.audit.record(
        {
          ...actor,
          action: 'sale.request_approved',
          entityType: 'sale_request',
          entityId: id,
          changes: { kind: request.kind, number: sale.number, refundTotal: '0.00' },
        },
        tx,
      );
      return;
    }
    if (request.kind !== 'cancellation') throw new ProblemException('sale.invalid_transition');

    const wanted = request.items as unknown as RequestItemJson[];
    const plan = request.refundPlan as unknown as RefundPlanJson[];
    const { lines } = await cancellationOf(tx, sale, wanted, 'items');
    // A chave do pedido sai na decisão: a aprovação a cifra de novo em cada devolução (revisão da 4a, S8).
    await tx.saleRequest.update({
      where: { id },
      data: {
        status: 'approved',
        decidedAt: now,
        decidedBy: auth.user.id,
        decisionNote: input.note,
        paymentKeyCiphertext: null,
      },
    });
    // Devoluções primeiro (o pendente sobe), depois o total desce: o CHECK pago − devolvido − pendente ≤ total vale a cada passo.
    const key = request.paymentKeyCiphertext
      ? this.keys.open({ tenantId: sale.tenantId, kind: 'sale_request', id }, request.paymentKeyCiphertext)
      : null;
    for (const p of plan) {
      const refundId = randomUUID();
      const withKey = needsKey(p.method) && key !== null;
      await tx.saleRefund.create({
        data: {
          tenantId: sale.tenantId,
          id: refundId,
          saleId: sale.id,
          unitId: sale.unitId,
          paymentId: p.paymentId,
          requestId: id,
          method: p.method,
          amount: p.amount,
          paymentKeyCiphertext: withKey
            ? this.keys.seal({ tenantId: sale.tenantId, kind: 'sale_refund', id: refundId }, key)
            : null,
          paymentKeyHint: withKey ? paymentKeyHint(key) : null,
          createdAt: now,
          createdBy: auth.user.id,
        },
      });
    }
    if (sale.customerKind === 'company') {
      // A fatura desce para o novo total, a partir da última parcela (2.4.9), ANTES do total da venda: o
      // crédito do que já foi pago entra como devolução pendente e o CHECK pago − devolvido − pendente ≤
      // total vale a cada passo (como as devoluções do balcão acima).
      await reduceInvoice(
        tx,
        sale.id,
        moneyToCents(m2(request.newTotal!)),
        auth.user.id,
        `Cancelamento aprovado: ${request.reason ?? 'sem motivo'}`,
        now,
      );
    }
    await applyCancellation(tx, lines, auth.user.id, now);
    await this.parties.cancelSentTerms(tx, actor, sale.id);
    await recomputeSaleTotals(tx, sale.id, auth.user.id);
    const left = await tx.saleItem.findMany({
      where: { saleId: sale.id },
      select: { quantity: true, cancelledQuantity: true },
    });
    const whole = left.every((i) => i.cancelledQuantity === i.quantity);
    if (whole) {
      await tx.sale.update({
        where: { id: sale.id },
        data: {
          status: 'cancelled',
          cancelledAt: now,
          cancelledBy: auth.user.id,
          cancelReason: request.reason ?? 'Cancelamento aprovado',
          version: { increment: 1 },
        },
      });
    }
    await this.audit.record(
      {
        ...actor,
        action: 'sale.request_approved',
        entityType: 'sale_request',
        entityId: id,
        changes: { kind: request.kind, number: sale.number, refundTotal: m2(request.refundTotal) },
      },
      tx,
    );
    if (whole) {
      await this.audit.record(
        {
          ...actor,
          action: 'sale.cancelled',
          entityType: 'sale',
          entityId: sale.id,
          changes: { number: sale.number, reason: request.reason },
        },
        tx,
      );
    }
  }

  // ---------------------------------------------------------------- devoluções

  async refunds(auth: RequestAuth, query: SaleRefundListQueryParsed): Promise<SaleRefundPage> {
    if (!unitsWith(auth.grants, auth.units, 'sales.read').includes(query.unitId)) {
      throw fieldError('unitId', 'Selecione uma unidade em que você vende');
    }
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('sale_refunds', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const rows = await tx.saleRefund.findMany({
        where: {
          unitId: query.unitId,
          ...(query.status ? { status: query.status } : {}),
          ...(after ? { id: { lt: after.id } } : {}),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('sale_refunds', owner, { name: last.id, id: last.id }),
      );
      const sales = await tx.sale.findMany({
        where: { id: { in: [...new Set(page.items.map((r) => r.saleId))] } },
        include: SALE_INCLUDE,
      });
      return { items: await refundViews(tx, sales, page.items), nextCursor: page.nextCursor };
    });
  }

  async getRefund(auth: RequestAuth, id: string): Promise<SaleRefund> {
    return this.db.run(async (tx) => {
      const head = await tx.saleRefund.findUnique({ where: { id }, select: { saleId: true } });
      if (!head) throw new ProblemException('resource.not_found');
      const sale = await loadSale(tx, head.saleId, this.canRead(auth));
      return (await refundViews(tx, [sale], [sale.refunds.find((r) => r.id === id)!]))[0]!;
    });
  }

  private async lockRefund(tx: TenantTransactionClient, auth: RequestAuth, id: string) {
    const head = await tx.saleRefund.findUnique({ where: { id }, select: { saleId: true } });
    if (!head) throw new ProblemException('resource.not_found');
    const sale = await loadSale(tx, head.saleId, this.canRead(auth), true);
    await tx.$queryRaw`SELECT id FROM sale_refunds WHERE id = ${id}::uuid FOR UPDATE`;
    const refund = await tx.saleRefund.findUniqueOrThrow({ where: { id } });
    if (refund.status !== 'pending') throw new ProblemException('sale.invalid_transition');
    return { sale, refund };
  }

  private async refundView(tx: TenantTransactionClient, saleId: string, refundId: string): Promise<SaleRefund> {
    const sale = await loadSale(tx, saleId, () => true);
    return (await refundViews(tx, [sale], [sale.refunds.find((r) => r.id === refundId)!]))[0]!;
  }

  /**
   * Executa a devolução pendente: dinheiro sai do caixa da sessão aberta de quem executa (com o
   * comprovante); cartão informa o NSU do estorno e reduz os recebíveis em aberto a partir da última
   * parcela (o que sobra vira débito do adquirente); PIX e transferência viram conta a pagar ao
   * pagador, depois da confirmação do pagamento original pelo Financeiro.
   */
  async execute(auth: RequestAuth, client: ClientInfo, id: string, input: SaleRefundExecuteInput): Promise<SaleRefund> {
    return this.db.run(async (tx) => {
      const { sale, refund } = await this.lockRefund(tx, auth, id);
      if (!hasAt(auth.grants, sale.unitId, 'sales.write')) throw new ProblemException('access.forbidden');
      assertSaleUnit(auth, sale);
      const payment = sale.payments.find((p) => p.id === refund.paymentId)!;
      const now = this.clock.now();
      const amount = cents(refund.amount);
      // Revisão da 4b (N4): o pagamento por PIX ou transferência só se devolve depois de confirmado pela baixa,
      // em qualquer forma de devolução (inclusive em dinheiro, depois de uma troca de forma).
      if (payment.method === 'pix' || payment.method === 'bank_transfer') {
        const counter = await tx.financeTitle.findMany({
          where: {
            paymentId: payment.id,
            origin: { in: ['counter_pix', 'counter_transfer'] },
            status: { not: 'cancelled' },
          },
          select: { status: true },
        });
        if (counter.length === 0 || counter.some((t) => t.status !== 'settled')) {
          throw new ProblemException('sale.payment_unconfirmed');
        }
      }
      if (refund.method === 'cash') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:refund-receipt:${sale.tenantId}:${sale.unitId}`}))`;
        const [last] = await tx.$queryRaw<{ n: number | null }[]>`
          SELECT max(receipt_number) AS n FROM sale_refunds WHERE unit_id = ${sale.unitId}::uuid`;
        const session = await counterSession(tx, auth, sale.unitId);
        await tx.saleRefund.update({ where: { id }, data: { sessionId: session.id } });
        await postFinance(tx, 'sale_refund', id, auth.user.id, { insufficient: 'cash.insufficient_balance' });
        await tx.saleRefund.update({
          where: { id },
          data: { status: 'done', executedAt: now, executedBy: auth.user.id, receiptNumber: (last?.n ?? 0) + 1 },
        });
      } else if (refund.method === 'card_reversal') {
        if (!input.reversalNsu) throw fieldError('reversalNsu', 'Informe o NSU do estorno feito na maquininha');
        await tx.$queryRaw`SELECT id FROM finance_titles WHERE payment_id = ${payment.id}::uuid ORDER BY id FOR UPDATE`;
        const titles = await tx.financeTitle.findMany({
          where: { paymentId: payment.id, origin: 'card', status: 'open' },
          orderBy: { installmentNumber: 'desc' },
        });
        let left = amount;
        const cancelled: string[] = [];
        for (const t of titles) {
          if (left < cents(t.amount)) break;
          cancelled.push(t.id);
          left -= cents(t.amount);
        }
        if (cancelled.length) {
          const done = await tx.financeTitle.updateMany({
            where: { id: { in: cancelled }, status: 'open' },
            data: {
              status: 'cancelled',
              cancelledAt: now,
              cancelledBy: auth.user.id,
              cancelReason: `Estorno no cartão (venda ${String(sale.number)}, NSU ${input.reversalNsu})`,
              version: { increment: 1 },
            },
          });
          if (done.count !== cancelled.length) throw new ProblemException('finance.invalid_transition');
        }
        if (left > 0n) {
          const acquirer = await tx.cardAcquirer.findUniqueOrThrow({ where: { id: payment.acquirerId! } });
          await tx.financeTitle.create({
            data: {
              tenantId: sale.tenantId,
              direction: 'payable',
              unitId: sale.unitId,
              legalEntityId: sale.legalEntityId,
              origin: 'acquirer_debit',
              saleId: sale.id,
              paymentId: payment.id,
              refundId: refund.id,
              counterpartyKind: 'acquirer',
              acquirerId: acquirer.id,
              counterpartyName: acquirer.name,
              documentNumber: input.reversalNsu,
              description: `Venda ${String(sale.number)} · estorno no cartão a compensar na próxima baixa`,
              expectedAccountId: acquirer.settlementAccountId,
              issuedOn: await unitToday(tx, sale.unitId),
              amount: centsToMoney(left),
              status: 'open',
              createdBy: auth.user.id,
            },
          });
        }
        await tx.saleRefund.update({
          where: { id },
          data: { status: 'done', reversalNsu: input.reversalNsu, executedAt: now, executedBy: auth.user.id },
        });
      } else {
        if (payment.method === 'pix' || payment.method === 'bank_transfer') {
          const titles = await tx.financeTitle.findMany({
            where: { paymentId: payment.id, status: { not: 'cancelled' } },
            select: { status: true },
          });
          if (titles.length === 0 || titles.some((t) => t.status !== 'settled')) {
            throw new ProblemException('sale.payment_unconfirmed');
          }
        }
        const names = await personNames(tx, [sale]);
        const category = await tx.financeCategory.findFirst({
          where: { systemKey: 'customer_refunds' },
          select: { id: true },
        });
        const today = await unitToday(tx, sale.unitId);
        const title = await tx.financeTitle.create({
          data: {
            tenantId: sale.tenantId,
            direction: 'payable',
            unitId: sale.unitId,
            legalEntityId: sale.legalEntityId,
            origin: 'refund',
            saleId: sale.id,
            refundId: refund.id,
            counterpartyKind: 'person',
            personId: sale.payerPersonId!,
            counterpartyName: names.person.get(sale.payerPersonId!) ?? 'Pagador',
            description: `Devolução da venda ${String(sale.number)} por ${refund.method === 'pix' ? 'PIX' : 'transferência'}`,
            categoryId: category?.id ?? null,
            issuedOn: today,
            dueOn: today,
            amount: m2(refund.amount),
            status: 'open',
            createdBy: auth.user.id,
          },
          select: { id: true },
        });
        await tx.saleRefund.update({ where: { id }, data: { status: 'sent_to_finance', payableTitleId: title.id } });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'sale.refund_executed',
          entityType: 'sale_refund',
          entityId: id,
          changes: { number: sale.number, refundId: id, method: refund.method, amount: m2(refund.amount) },
        },
        tx,
      );
      return this.refundView(tx, sale.id, id);
    });
  }

  /** Devolução que não sai pela forma planejada: outra pessoa com `sales.approve` troca a forma (ela nunca some). */
  async reroute(auth: RequestAuth, client: ClientInfo, id: string, input: SaleRefundRerouteInput): Promise<SaleRefund> {
    return this.db.run(async (tx) => {
      const { sale, refund } = await this.lockRefund(tx, auth, id);
      const request = sale.requests.find((r) => r.id === refund.requestId)!;
      this.sales.assertDecider(auth, sale, request);
      // Quem aprovou o cancelamento não troca a forma da devolução: é uma terceira pessoa (decisão 23).
      if (request.decidedBy === auth.user.id) {
        throw new ProblemException('sale.self_approval', {
          detail: 'Você aprovou este cancelamento: a troca da forma da devolução é feita por outra pessoa.',
        });
      }
      if (input.method === 'cash' && refund.method === 'cash') {
        throw fieldError('method', 'Escolha uma forma diferente da atual');
      }
      if (input.method === 'cash' && input.pixKey) {
        throw fieldError('pixKey', 'A chave PIX só vale para devolução por PIX ou transferência');
      }
      const now = this.clock.now();
      const newId = randomUUID();
      const withKey = needsKey(input.method) && input.pixKey !== null;
      const cipher = withKey
        ? Buffer.from(this.keys.seal({ tenantId: sale.tenantId, kind: 'sale_refund', id: newId }, input.pixKey!))
        : null;
      const hint = withKey ? paymentKeyHint(input.pixKey!) : null;
      // A troca é UM comando: os gatilhos de totais rodam no fim dele, já com a antiga trocada e a nova
      // pendente. Em dois comandos, o estado do meio fere o CHECK pago − devolvido − pendente (0 ≤ x ≤ total).
      await tx.$executeRaw`
        WITH old AS (
          UPDATE sale_refunds
             SET status = 'rerouted', rerouted_at = ${now}, rerouted_by = ${auth.user.id}::uuid,
                 reroute_reason = ${input.reason}, payment_key_ciphertext = NULL, payment_key_hint = NULL
           WHERE id = ${id}::uuid AND status = 'pending'
          RETURNING tenant_id, sale_id, unit_id, payment_id, request_id, amount
        )
        INSERT INTO sale_refunds (tenant_id, id, sale_id, unit_id, payment_id, request_id, method, amount,
                                  payment_key_ciphertext, payment_key_hint, created_at, created_by)
        SELECT tenant_id, ${newId}::uuid, sale_id, unit_id, payment_id, request_id, ${input.method}, amount,
               ${cipher}::bytea, ${hint}::text, ${now}, ${auth.user.id}::uuid
          FROM old`;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: sale.unitId,
          unitName: null,
          action: 'sale.refund_rerouted',
          entityType: 'sale_refund',
          entityId: newId,
          changes: {
            number: sale.number,
            refundId: id,
            fromMethod: refund.method,
            toMethod: input.method,
            reason: input.reason,
          },
        },
        tx,
      );
      return this.refundView(tx, sale.id, newId);
    });
  }
}

/**
 * Troca de vacina do pacote (P6; ADR-0016): a dose é desta venda, de um item de pacote e está pendente (sem
 * agendamento); a vacina nova está ativa e é da mesma linha do cartão. O preço avulso e o rateio da dose não mudam.
 */
async function swapTarget(
  tx: TenantTransactionClient,
  sale: SaleRow,
  entitlementId: string,
  vaccineId: string,
): Promise<{ entitlementId: string; fromVaccineId: string; toVaccineId: string }> {
  const dose = await tx.doseEntitlement.findFirst({
    where: { id: entitlementId, saleId: sale.id },
    select: { id: true, status: true, vaccineId: true, packageItemPosition: true },
  });
  if (!dose || dose.packageItemPosition === null) {
    throw fieldError('entitlementId', 'Selecione uma dose de pacote desta venda');
  }
  if (dose.status !== 'pending') {
    throw new ProblemException('sale.entitlement_not_cancellable', {
      errors: [{ path: 'entitlementId', message: 'Só a dose pendente (sem agendamento) troca de vacina' }],
    });
  }
  if (dose.vaccineId === vaccineId) throw fieldError('vaccineId', 'Selecione outra vacina');
  const [from, to] = await Promise.all([
    tx.vaccine.findUnique({ where: { id: dose.vaccineId }, select: { cardGroup: true } }),
    tx.vaccine.findUnique({ where: { id: vaccineId }, select: { cardGroup: true, status: true } }),
  ]);
  if (!to || to.status !== 'active') throw fieldError('vaccineId', 'Selecione uma vacina ativa');
  if (!from?.cardGroup || to.cardGroup !== from.cardGroup) throw new ProblemException('package.swap_other_line');
  return { entitlementId: dose.id, fromVaccineId: dose.vaccineId, toVaccineId: vaccineId };
}
