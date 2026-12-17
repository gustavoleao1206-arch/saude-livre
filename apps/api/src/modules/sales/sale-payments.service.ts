import { assertVersion } from '../../core/db/optimistic.js';
import { Injectable } from '@nestjs/common';
import {
  CARD_BRAND_LABELS,
  type CardBrand,
  centsToMoney,
  formatCnpj,
  moneyToCents,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
  percentOfCents,
  RECEIPT_NOTICE,
  REFUND_METHOD_LABELS,
  type RefundMethod,
  type Sale,
  type SaleOtherUnitList,
  type SaleOtherUnitQueryParsed,
  type SalePaymentCreateRequestSchema,
  type SaleReceipt,
  splitInstallments,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { unitToday } from '../cash/cash.service.js';
import { addDays, nextBusinessDay } from '../finance/business-days.js';
import { postFinance } from '../finance/finance-ledger.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { loadSale, personNames, type RequestItemJson, SALE_INCLUDE, type SaleRow, saleView } from './sale-views.js';

export type SalePaymentCreateInput = z.output<typeof SalePaymentCreateRequestSchema>;
type CardInput = Extract<SalePaymentCreateInput, { method: 'debit_card' | 'credit_card' }>;
type FeeMode = 'debit' | 'credit' | 'installment_merchant' | 'installment_issuer';

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });
const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);

/** O que falta receber: total − (pago − devolvido − devolução pendente), nunca negativo. */
export const openBalanceCents = (sale: SaleRow): bigint => {
  const net =
    moneyToCents(m2(sale.paidTotal)) - moneyToCents(m2(sale.refundedTotal)) - moneyToCents(m2(sale.refundPendingTotal));
  const open = moneyToCents(m2(sale.total)) - net;
  return open > 0n ? open : 0n;
};

/** Parcela do recebível de cartão (2.4.10), já com a regra do adquirente aplicada. */
export interface CardInstallment {
  readonly number: number;
  readonly amount: bigint;
  readonly fee: bigint;
  readonly dueOn: Date;
}

/**
 * Parcelas do recebível: o bruto dividido (centavos que sobram na primeira); taxa por parcela,
 * meio para cima; data prevista no próximo dia útil a partir do prazo e do intervalo da regra.
 */
export function cardInstallments(
  amountCents: bigint,
  count: number,
  rule: { feePercent: string; firstSettlementDays: number; intervalDays: number },
  businessDate: Date,
): CardInstallment[] {
  return splitInstallments(amountCents, count).map((part, i) => ({
    number: i + 1,
    amount: part,
    fee: percentOfCents(part, rule.feePercent),
    dueOn: nextBusinessDay(addDays(businessDate, rule.firstSettlementDays + i * rule.intervalDays)),
  }));
}

/**
 * Sessão de caixa ABERTA da pessoa na unidade, no dia (trava de leitura até o fim da transação):
 * pagamento e devolução no balcão só acontecem nela (2.4.6, 2.4.7).
 */
export async function counterSession(tx: TenantTransactionClient, auth: RequestAuth, unitId: string) {
  if (!hasAt(auth.grants, unitId, 'sales.cash.operate')) throw new ProblemException('cash.session_required');
  const [session] = await tx.$queryRaw<{ id: string; status: string; business_date: Date }[]>`
    SELECT id, status, business_date FROM cash_sessions
     WHERE unit_id = ${unitId}::uuid AND operator_id = ${auth.user.id}::uuid AND status <> 'closed'
     ORDER BY (status = 'open') DESC, opened_at DESC
     LIMIT 1
     FOR SHARE`;
  if (!session) throw new ProblemException('cash.session_required');
  if (session.status !== 'open') throw new ProblemException('cash.session_not_open');
  const today = await unitToday(tx, unitId);
  if (session.business_date.getTime() !== today.getTime()) throw new ProblemException('cash.session_day_over');
  return { id: session.id, today };
}

/** Pedido no balcão vem da unidade da venda (decisão 5). */
export function assertSaleUnit(auth: RequestAuth, sale: { unitId: string }): void {
  const requestUnit = auth.requestUnitId ?? auth.activeUnitId;
  if (requestUnit && requestUnit !== sale.unitId) throw new ProblemException('sale.unit_mismatch');
}

/**
 * Pagamento no balcão e recibos (Etapa 4a, 2.4.6). Só em venda confirmada a pessoa, na unidade da
 * venda, numa sessão de caixa ABERTA da própria pessoa, no dia da sessão. O dinheiro entra no caixa
 * pela `finance_post`; PIX e transferência viram título "a confirmar" na conta de recebimento da
 * unidade; cartão vira um recebível por parcela, com a regra vigente do adquirente copiada no título.
 */
@Injectable()
export class SalePaymentsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  /** Conta que vai receber o dinheiro: ativa e do CNPJ da venda (decisão 5: sem cruzar CNPJ). */
  private async expectedAccount(tx: TenantTransactionClient, sale: SaleRow, accountId: string): Promise<string> {
    const account = await tx.financeAccount.findUnique({
      where: { id: accountId },
      select: { status: true, legalEntityId: true },
    });
    if (!account || account.status !== 'active') throw new ProblemException('finance.account_inactive');
    if (account.legalEntityId !== sale.legalEntityId) throw new ProblemException('finance.entity_mismatch');
    return accountId;
  }

  /** Maquininha ativa e a regra de taxa vigente para o modo e as parcelas. */
  private async cardRule(tx: TenantTransactionClient, sale: SaleRow, input: CardInput) {
    const acquirer = await tx.cardAcquirer.findUnique({ where: { id: input.acquirerId } });
    if (!acquirer || acquirer.status !== 'active') throw fieldError('acquirerId', 'Selecione uma maquininha ativa');
    const mode: FeeMode = input.method === 'debit_card' ? 'debit' : input.cardMode;
    const count = input.method === 'credit_card' && input.cardMode === 'installment_merchant' ? input.installments : 1;
    const rule = await tx.cardFeeRule.findFirst({
      where: {
        acquirerId: acquirer.id,
        mode,
        installmentsFrom: { lte: count },
        installmentsTo: { gte: count },
        validFrom: { lte: this.clock.now() },
      },
      orderBy: { validFrom: 'desc' },
    });
    if (!rule) {
      throw fieldError(
        input.method === 'debit_card' ? 'acquirerId' : 'installments',
        'Esta maquininha não tem taxa vigente para esse modo e parcelas. Peça o cadastro ao Financeiro.',
      );
    }
    const accountId = await this.expectedAccount(tx, sale, acquirer.settlementAccountId);
    return { acquirer, rule, count, accountId, mode };
  }

  private async receivingAccount(tx: TenantTransactionClient, sale: SaleRow, unitId: string): Promise<string> {
    const settings = await tx.financeUnitSettings.findFirst({
      where: { unitId },
      select: { receivingAccountId: true },
    });
    if (!settings?.receivingAccountId) {
      throw fieldError(
        'method',
        'A unidade ainda não tem conta para receber PIX e transferência. Peça a configuração ao Financeiro.',
      );
    }
    return this.expectedAccount(tx, sale, settings.receivingAccountId);
  }

  /**
   * M10-3: a unidade do caixa que recebe, pelo `X-Unit-Id` (ou a ativa): a da venda ou outra unidade ativa do mesmo
   * CNPJ. A venda continua da unidade de origem; o pagamento, a sessão, o recibo e o título são da unidade do caixa.
   */
  private async counterUnit(tx: TenantTransactionClient, auth: RequestAuth, sale: SaleRow): Promise<string> {
    const unitId = auth.requestUnitId ?? auth.activeUnitId ?? sale.unitId;
    if (unitId === sale.unitId) return unitId;
    const unit = await tx.unit.findUnique({ where: { id: unitId }, select: { legalEntityId: true, status: true } });
    if (!unit || unit.status !== 'active' || !sale.legalEntityId || unit.legalEntityId !== sale.legalEntityId) {
      throw new ProblemException('sale.unit_mismatch');
    }
    return unitId;
  }

  /** Vê a venda quem lê a unidade dela ou opera o caixa de outra unidade do mesmo CNPJ (M10-3). */
  private async payableBy(tx: TenantTransactionClient, auth: RequestAuth): Promise<(unitId: string) => boolean> {
    const reads = (u: string) => hasAt(auth.grants, u, 'sales.read');
    const counter = auth.requestUnitId ?? auth.activeUnitId;
    if (!counter || !hasAt(auth.grants, counter, 'sales.cash.operate')) return reads;
    const units = await tx.unit.findMany({ select: { id: true, legalEntityId: true } });
    const entity = new Map(units.map((u) => [u.id, u.legalEntityId]));
    const mine = entity.get(counter);
    return (u) => reads(u) || (mine !== undefined && entity.get(u) === mine);
  }

  /** A venda depois do pagamento (também na repetição com a mesma `Idempotency-Key`), para o caixa da outra unidade. */
  async saleForCounter(auth: RequestAuth, id: string): Promise<Sale> {
    return this.db.run(async (tx) => saleView(tx, await loadSale(tx, id, await this.payableBy(tx, auth))));
  }

  /**
   * M10-3: a venda de outra unidade do mesmo CNPJ, pelo número e por quem paga, só com o resumo para receber. Cada
   * venda achada vai para a auditoria (número e unidade, sem a pessoa).
   */
  async findForCounter(
    auth: RequestAuth,
    client: ClientInfo,
    query: SaleOtherUnitQueryParsed,
  ): Promise<SaleOtherUnitList> {
    if (!hasAt(auth.grants, query.unitId, 'sales.cash.operate')) throw new ProblemException('access.forbidden');
    return this.db.run(async (tx) => {
      const unit = await tx.unit.findUnique({ where: { id: query.unitId }, select: { legalEntityId: true } });
      if (!unit) throw new ProblemException('resource.not_found');
      // A pessoa e as marcadas como duplicadas dela (como `personAliases` das vendas): os registros guardam a original.
      const duplicates = await tx.patient.findMany({ where: { duplicateOfId: query.personId }, select: { id: true } });
      const aliases = [query.personId, ...duplicates.map((d) => d.id)];
      const rows = await tx.sale.findMany({
        where: {
          number: query.number,
          legalEntityId: unit.legalEntityId,
          unitId: { not: query.unitId },
          payerPersonId: { in: aliases },
          status: 'confirmed',
          billing: 'counter',
          customerKind: 'person',
        },
        include: SALE_INCLUDE,
      });
      const names = await personNames(tx, rows);
      const units = new Map(
        (
          await tx.unit.findMany({ where: { id: { in: rows.map((r) => r.unitId) } }, select: { id: true, name: true } })
        ).map((u) => [u.id, u.name]),
      );
      const out: SaleOtherUnitList['items'] = [];
      for (const sale of rows) {
        const visible = await this.namedBeneficiaries(tx, sale);
        const net =
          moneyToCents(m2(sale.paidTotal)) -
          moneyToCents(m2(sale.refundedTotal)) -
          moneyToCents(m2(sale.refundPendingTotal));
        out.push({
          id: sale.id,
          version: sale.version,
          number: sale.number!,
          unit: { id: sale.unitId, name: units.get(sale.unitId) ?? '' },
          items: sale.items
            .filter((i) => i.quantity > i.cancelledQuantity)
            .map((item) => {
              const hidden = item.itemKind !== 'service' && !visible.has(item.beneficiaryPersonId ?? '');
              return {
                itemName: hidden
                  ? 'Vacina'
                  : (names.item.get((item.vaccineId ?? item.serviceId ?? item.packageId)!) ?? ''),
                quantity: item.quantity - item.cancelledQuantity,
                total: m2(item.total),
              };
            }),
          total: m2(sale.total),
          paid: centsToMoney(net > 0n ? net : 0n),
          openBalance: centsToMoney(openBalanceCents(sale)),
        });
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: query.unitId,
            unitName: null,
            action: 'sale.viewed_from_other_unit',
            entityType: 'sale',
            entityId: sale.id,
            changes: { number: sale.number, saleUnitId: sale.unitId },
          },
          tx,
        );
      }
      return { items: out };
    });
  }

  /** Quem o recibo pode nomear: o pagador e os dependentes dele (decisão 26). */
  private async namedBeneficiaries(tx: TenantTransactionClient, sale: SaleRow): Promise<Set<string>> {
    const beneficiaries = [...new Set(sale.items.map((i) => i.beneficiaryPersonId).filter((x): x is string => !!x))];
    const dependents = sale.payerPersonId
      ? await tx.patientGuardian.findMany({
          where: { guardianId: sale.payerPersonId, patientId: { in: beneficiaries }, endedAt: null },
          select: { patientId: true },
        })
      : [];
    return new Set([sale.payerPersonId ?? '', ...dependents.map((d) => d.patientId)]);
  }

  async receive(auth: RequestAuth, client: ClientInfo, saleId: string, input: SalePaymentCreateInput): Promise<Sale> {
    return this.db.run(async (tx) => {
      const sale = await loadSale(tx, saleId, await this.payableBy(tx, auth), true);
      // Pedido no balcão: na unidade da venda ou, no mesmo CNPJ, no caixa de outra unidade (M10-3).
      const unitId = await this.counterUnit(tx, auth, sale);
      if (!hasAt(auth.grants, unitId, 'sales.write')) throw new ProblemException('access.forbidden');
      if (sale.status !== 'confirmed') throw new ProblemException('sale.invalid_transition');
      // Vendas abertas em duas abas podem ter saldo suficiente para duas parcelas iguais.
      if (input.saleVersion !== undefined) assertVersion(sale, input.saleVersion);
      if (sale.customerKind !== 'person' || !sale.legalEntityId) {
        throw new ProblemException('sale.invalid_transition', { detail: 'Venda à empresa é paga pela fatura.' });
      }
      const cents = moneyToCents(input.amount);
      if (cents > openBalanceCents(sale)) throw new ProblemException('sale.payment_exceeds_balance');

      // Ordem das travas (ADR-0011 §6): venda → número do recibo → sessão → títulos → saldos.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:payment-receipt:${sale.tenantId}:${unitId}`}))`;
      const [last] = await tx.$queryRaw<{ n: number | null }[]>`
        SELECT max(receipt_number) AS n FROM sale_payments WHERE unit_id = ${unitId}::uuid`;
      const receiptNumber = (last?.n ?? 0) + 1;
      const session = await counterSession(tx, auth, unitId);

      const card =
        input.method === 'debit_card' || input.method === 'credit_card' ? await this.cardRule(tx, sale, input) : null;
      const bankAccountId =
        input.method === 'pix' || input.method === 'bank_transfer'
          ? await this.receivingAccount(tx, sale, unitId)
          : null;
      if (input.method === 'pix') {
        const used = await tx.salePayment.count({ where: { pixE2eId: input.pixE2eId, correctedAt: null } });
        if (used > 0) throw new ProblemException('sale.duplicate_payment_reference');
      }
      if (card) {
        const used = await tx.salePayment.count({
          where: {
            acquirerId: card.acquirer.id,
            nsu: (input as CardInput).nsu,
            businessDate: session.today,
            correctedAt: null,
          },
        });
        if (used > 0) throw new ProblemException('sale.duplicate_payment_reference');
      }

      const data: Prisma.SalePaymentUncheckedCreateInput = {
        tenantId: sale.tenantId,
        saleId: sale.id,
        unitId,
        sessionId: session.id,
        businessDate: session.today,
        method: input.method,
        amount: centsToMoney(cents),
        receiptNumber,
        receivedAt: this.clock.now(),
        receivedBy: auth.user.id,
      };
      if (input.method === 'cash') {
        const tendered = moneyToCents(input.tendered);
        data.tendered = centsToMoney(tendered);
        data.changeAmount = centsToMoney(tendered - cents);
      } else if (input.method === 'pix') {
        data.pixE2eId = input.pixE2eId;
      } else if (input.method === 'bank_transfer') {
        data.bankReference = input.bankReference;
      } else if (card) {
        data.acquirerId = card.acquirer.id;
        data.cardBrand = input.cardBrand;
        data.nsu = input.nsu;
        data.cardMode = card.mode;
        data.installments = input.method === 'credit_card' ? input.installments : 1;
      }
      let paymentId: string;
      try {
        paymentId = (await tx.salePayment.create({ data, select: { id: true } })).id;
      } catch (error) {
        if (
          isUniqueViolation(error, 'sale_payments_pix_e2e_unique') ||
          isUniqueViolation(error, 'sale_payments_nsu_unique')
        ) {
          throw new ProblemException('sale.duplicate_payment_reference');
        }
        throw error;
      }

      const title = {
        tenantId: sale.tenantId,
        direction: 'receivable',
        unitId,
        legalEntityId: sale.legalEntityId,
        saleId: sale.id,
        paymentId,
        issuedOn: session.today,
        status: 'open',
        createdBy: auth.user.id,
      } as const;
      if (input.method === 'cash') {
        await postFinance(tx, 'sale_payment', paymentId, auth.user.id);
      } else if (input.method === 'pix' || input.method === 'bank_transfer') {
        const pix = input.method === 'pix';
        await tx.financeTitle.create({
          data: {
            ...title,
            origin: pix ? 'counter_pix' : 'counter_transfer',
            counterpartyKind: 'bank',
            counterpartyName: pix ? 'PIX recebido no balcão' : 'Transferência recebida no balcão',
            documentNumber: pix ? input.pixE2eId : input.bankReference,
            description: `Venda ${String(sale.number)} · ${pix ? 'PIX' : 'transferência'} a confirmar (recibo ${String(receiptNumber)})`,
            expectedAccountId: bankAccountId,
            dueOn: session.today,
            amount: centsToMoney(cents),
          },
        });
      } else if (card) {
        // Cada parcela é um título de pelo menos R$ 0,01 (revisão da 4a, N9).
        if (cents < BigInt(card.count)) {
          throw fieldError(
            'installments',
            `Com ${String(card.count)} parcelas, o valor mínimo é ${centsToMoney(BigInt(card.count)).replace('.', ',')}.`,
          );
        }
        const parts = cardInstallments(
          cents,
          card.count,
          {
            feePercent: m2(card.rule.feePercent),
            firstSettlementDays: card.rule.firstSettlementDays,
            intervalDays: card.rule.intervalDays,
          },
          session.today,
        );
        const brand = CARD_BRAND_LABELS[input.cardBrand];
        await tx.financeTitle.createMany({
          data: parts.map((p) => ({
            ...title,
            origin: 'card',
            counterpartyKind: 'acquirer',
            acquirerId: card.acquirer.id,
            counterpartyName: card.acquirer.name,
            documentNumber: input.nsu,
            description: `Venda ${String(sale.number)} · ${brand} ${String(p.number)}/${String(parts.length)} (taxa ${m2(card.rule.feePercent)} %)`,
            expectedAccountId: card.accountId,
            dueOn: p.dueOn,
            amount: centsToMoney(p.amount),
            feeAmount: centsToMoney(p.fee),
            netAmount: centsToMoney(p.amount - p.fee),
            installmentNumber: p.number,
            installmentCount: parts.length,
          })),
        });
      }

      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId,
          unitName: null,
          action: 'sale.payment_received',
          entityType: 'sale_payment',
          entityId: paymentId,
          changes: {
            number: sale.number,
            paymentId,
            method: input.method,
            amount: centsToMoney(cents),
            installments: data.installments ?? null,
            receiptNumber,
            ...(unitId === sale.unitId ? {} : { saleUnitId: sale.unitId }),
          },
        },
        tx,
      );
      return saleView(tx, await loadSale(tx, sale.id, () => true));
    });
  }

  /** Recibo do pagamento; a partir da segunda impressão, "2ª via". */
  paymentReceipt(auth: RequestAuth, client: ClientInfo, saleId: string, paymentId: string): Promise<SaleReceipt> {
    return this.receipt(auth, client, saleId, 'payment', paymentId);
  }

  /** Comprovante da devolução feita em dinheiro (para a assinatura do cliente). */
  async refundReceipt(auth: RequestAuth, client: ClientInfo, refundId: string): Promise<SaleReceipt> {
    const head = await this.db.run((tx) =>
      tx.saleRefund.findUnique({ where: { id: refundId }, select: { saleId: true } }),
    );
    if (!head) throw new ProblemException('resource.not_found');
    return this.receipt(auth, client, head.saleId, 'refund', refundId);
  }

  private async receipt(
    auth: RequestAuth,
    client: ClientInfo,
    saleId: string,
    kind: 'payment' | 'refund',
    id: string,
  ): Promise<SaleReceipt> {
    return this.db.run(async (tx) => {
      // Imprimir conta a via e vai para a auditoria: é de quem vende (2.3), não de quem só lê. A venda é
      // travada antes da linha do recibo, na ordem da API (revisão da 4a, D1).
      // M10-3: o recibo do pagamento recebido no caixa de outra unidade é impresso por quem vende nessa unidade.
      const paidAt =
        kind === 'payment'
          ? await tx.salePayment.findUnique({ where: { id }, select: { unitId: true, saleId: true } })
          : null;
      const sale = await loadSale(
        tx,
        saleId,
        (u) =>
          hasAt(auth.grants, u, 'sales.write') ||
          (!!paidAt && paidAt.saleId === saleId && hasAt(auth.grants, paidAt.unitId, 'sales.write')),
        true,
      );
      const payment = kind === 'payment' ? sale.payments.find((p) => p.id === id) : undefined;
      const refund = kind === 'refund' ? sale.refunds.find((r) => r.id === id && r.receiptNumber !== null) : undefined;
      if ((!payment && !refund) || !sale.number || !sale.legalEntityId)
        throw new ProblemException('resource.not_found');
      if (payment?.correctedAt) {
        throw new ProblemException('sale.invalid_transition', {
          detail: 'Este pagamento foi corrigido: o recibo foi anulado e não se imprime mais.',
        });
      }
      const names = await personNames(tx, [sale]);
      // Beneficiários que o recibo pode nomear: o próprio pagador e os dependentes dele (o pagador é
      // responsável ativo no cadastro), decisão 26.
      const visible = await this.namedBeneficiaries(tx, sale);
      // O recibo é da unidade onde o dinheiro entrou (M10-3); o comprovante da devolução, da unidade da venda.
      const receiptUnitId = payment?.unitId ?? sale.unitId;
      const receiptUnit = await tx.unit.findUnique({ where: { id: receiptUnitId }, select: { name: true } });
      const entity = await tx.legalEntity.findUniqueOrThrow({
        where: { id: sale.legalEntityId },
        select: { corporateName: true, cnpj: true },
      });
      let copy: boolean;
      let base: Pick<
        SaleReceipt,
        'kind' | 'number' | 'method' | 'amount' | 'change' | 'installments' | 'issuedAt' | 'operatorName'
      >;
      if (payment) {
        copy = payment.printedCount > 0;
        await tx.salePayment.update({ where: { id: payment.id }, data: { printedCount: { increment: 1 } } });
        const method = payment.method as PaymentMethod;
        const card =
          payment.cardBrand && payment.installments
            ? ` · ${CARD_BRAND_LABELS[payment.cardBrand as CardBrand]}${payment.installments > 1 ? ` · ${String(payment.installments)}x` : ''}`
            : '';
        base = {
          kind: 'payment',
          number: payment.receiptNumber,
          method: `${PAYMENT_METHOD_LABELS[method]}${card}`,
          amount: m2(payment.amount),
          change: payment.changeAmount ? m2(payment.changeAmount) : null,
          installments: payment.installments,
          issuedAt: payment.receivedAt.toISOString(),
          operatorName: names.user.get(payment.receivedBy) ?? '',
        };
      } else {
        const r = refund!;
        copy = r.printedCount > 0;
        await tx.saleRefund.update({ where: { id: r.id }, data: { printedCount: { increment: 1 } } });
        base = {
          kind: 'refund',
          number: r.receiptNumber!,
          method: REFUND_METHOD_LABELS[r.method as RefundMethod],
          amount: m2(r.amount),
          change: null,
          installments: null,
          issuedAt: (r.executedAt ?? r.createdAt).toISOString(),
          operatorName: names.user.get(r.executedBy ?? r.createdBy) ?? '',
        };
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: receiptUnitId,
          unitName: null,
          action: 'sale.receipt_printed',
          entityType: payment ? 'sale_payment' : 'sale_refund',
          entityId: id,
          changes: { number: sale.number, kind: base.kind, receiptNumber: base.number, copy },
        },
        tx,
      );
      return {
        ...base,
        copy,
        unit: {
          name: receiptUnit?.name ?? names.unit.get(sale.unitId) ?? '',
          legalEntityName: entity.corporateName,
          cnpj: formatCnpj(entity.cnpj),
        },
        saleNumber: sale.number,
        payerName: sale.payerPersonId ? (names.person.get(sale.payerPersonId) ?? '') : '',
        // Recibo: os itens vigentes. Comprovante da devolução: o que foi cancelado no pedido que gerou a
        // devolução, com o valor de cada item (revisão da 4a, N3). A vacina e o beneficiário só aparecem
        // quando o beneficiário é o pagador ou dependente dele (decisão 26, LGPD); senão, "Vacina".
        items: (refund
          ? requestItems(sale, refund.requestId)
          : sale.items
              .filter((i) => i.quantity > i.cancelledQuantity)
              .map((item) => ({ item, quantity: item.quantity - item.cancelledQuantity, amount: m2(item.total) }))
        ).map(({ item, quantity, amount }) => {
          // M09: o pacote também revela a vacina da pessoa (dado de saúde).
          const hidden = item.itemKind !== 'service' && !visible.has(item.beneficiaryPersonId ?? '');
          return {
            itemName: hidden ? 'Vacina' : (names.item.get((item.vaccineId ?? item.serviceId ?? item.packageId)!) ?? ''),
            beneficiaryName:
              hidden || !item.beneficiaryPersonId ? null : (names.person.get(item.beneficiaryPersonId) ?? null),
            quantity,
            total: amount,
          };
        }),
        saleTotal: m2(sale.total),
        openBalance: centsToMoney(openBalanceCents(sale)),
        notice: RECEIPT_NOTICE,
      };
    });
  }
}

/** Itens cancelados pelo pedido (o JSON do pedido de cancelamento), com a linha da venda. */
function requestItems(sale: SaleRow, requestId: string) {
  const request = sale.requests.find((r) => r.id === requestId);
  const lines = (request?.items ?? []) as unknown as RequestItemJson[];
  return lines.flatMap((line) => {
    const item = sale.items.find((i) => i.id === line.itemId);
    return item ? [{ item, quantity: line.quantity, amount: line.amount }] : [];
  });
}
