import { randomUUID } from 'node:crypto';
import { centsToMoney, moneyToCents, type SaleInvoiceInstallment, splitInstallments } from '@sl/contracts';
import type { FinanceTitleStatus } from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { unitToday } from '../cash/cash.service.js';
import { saleContract } from '../companies/contract-state.js';

const m2 = (v: { toFixed(d: number): string }): string => v.toFixed(2);
const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(m2(v));
const DAY_MS = 86_400_000;

/** Dia + n meses (no último dia do mês quando ele for mais curto). Datas em UTC, sem hora. */
export function addMonthsClamped(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(date.getUTCDate(), last)));
}

/** Conta prevista da fatura: a de recebimento da unidade, se ativa e do CNPJ da venda (senão, nenhuma). */
async function invoiceAccount(
  tx: TenantTransactionClient,
  unitId: string,
  legalEntityId: string,
): Promise<string | null> {
  const settings = await tx.financeUnitSettings.findFirst({ where: { unitId }, select: { receivingAccountId: true } });
  if (!settings?.receivingAccountId) return null;
  const account = await tx.financeAccount.findUnique({
    where: { id: settings.receivingAccountId },
    select: { status: true, legalEntityId: true },
  });
  return account?.status === 'active' && account.legalEntityId === legalEntityId ? settings.receivingAccountId : null;
}

/**
 * Fatura da venda à empresa (2.4.9, decisão 8): títulos `sale_invoice` a receber, o total dividido nas
 * parcelas do contrato (os centavos que sobram na primeira), vencendo no dia da confirmação (na unidade) mais
 * o prazo e, as seguintes, de mês em mês. Cortesia (total zero) não tem fatura. Devolve quantos títulos.
 */
export async function issueInvoice(
  tx: TenantTransactionClient,
  sale: { id: string; tenantId: string; unitId: string; companyId: string; contractId: string; total: string },
  legalEntityId: string,
  number: number,
  by: string,
): Promise<number> {
  const total = moneyToCents(sale.total);
  if (total === 0n) return 0;
  const today = await unitToday(tx, sale.unitId);
  // As condições do dia da venda (ADR-0067): o aditivo que só vale depois não muda esta fatura.
  const [{ state }, company] = await Promise.all([
    saleContract(tx, sale.contractId, today.toISOString().slice(0, 10)).then((c) => c!),
    tx.clientCompany.findUniqueOrThrow({ where: { id: sale.companyId }, select: { corporateName: true } }),
  ]);
  const installments = BigInt(state.values.installments!);
  // Total menor que um centavo por parcela: menos parcelas (cada título tem ao menos R$ 0,01).
  const count = Number(total < installments ? total : installments);
  const parts = splitInstallments(total, count);
  const firstDue = new Date(today.getTime() + Number(state.values.paymentTermDays) * DAY_MS);
  const expectedAccountId = await invoiceAccount(tx, sale.unitId, legalEntityId);
  const groupId = randomUUID();
  await tx.financeTitle.createMany({
    data: parts.map((amount, i) => ({
      tenantId: sale.tenantId,
      direction: 'receivable',
      unitId: sale.unitId,
      legalEntityId,
      origin: 'sale_invoice',
      saleId: sale.id,
      contractId: sale.contractId,
      counterpartyKind: 'company',
      companyId: sale.companyId,
      counterpartyName: company.corporateName,
      description: `Fatura da venda nº ${String(number)} · parcela ${String(i + 1)}/${String(count)}`,
      expectedAccountId,
      issuedOn: today,
      dueOn: addMonthsClamped(firstDue, i),
      amount: centsToMoney(amount),
      installmentNumber: i + 1,
      installmentCount: count,
      groupId,
      status: 'open',
      createdBy: by,
    })),
  });
  return count;
}

/**
 * Reduz a fatura ao novo total vigente da venda, a partir da ÚLTIMA parcela (2.4.9): o título que some é
 * cancelado; o que fica menor é cancelado e substituído por outro com o valor que sobra (o valor do título
 * não muda depois de lançado). Parcela com baixa não se mexe: o que passar do novo total depois das parcelas
 * em aberto vira crédito a pagar à empresa (`sale_credit`), que o Financeiro paga ou compensa.
 */
/**
 * Revisão da 4b (N1/D4): a redução corta as parcelas sem baixa, da última para a primeira, e passa por cima das
 * quitadas (o que já entrou vira crédito). A parcela baixada só em parte não se reduz: o valor do título não
 * muda depois de lançado e ele não se cancela com baixa. O pedido é recusado com a orientação.
 */
const ADJUSTED = ' (ajustada pelo cancelamento)';

export function planInvoiceReduction(
  titles: readonly {
    amount: { toFixed(d: number): string };
    settledAmount: { toFixed(d: number): string };
    installmentNumber: number;
  }[],
  creditsCents: bigint,
  newTotalCents: bigint,
): void {
  let excess = titles.reduce((sum, t) => sum + cents(t.amount), 0n) - creditsCents - newTotalCents;
  for (const title of titles) {
    if (excess <= 0n) return;
    const amount = cents(title.amount);
    const settled = cents(title.settledAmount);
    if (settled >= amount) continue;
    if (settled > 0n) {
      throw new ProblemException('sale.invalid_transition', {
        detail: `A parcela ${String(title.installmentNumber)} da fatura está paga em parte: conclua ou estorne a baixa dela antes de cancelar.`,
      });
    }
    excess -= excess < amount ? excess : amount;
  }
}

/** Confere, antes de gravar o pedido, se a fatura pode descer para o novo total (`planInvoiceReduction`). */
export async function assertInvoiceReducible(
  tx: TenantTransactionClient,
  saleId: string,
  newTotalCents: bigint,
): Promise<void> {
  const [titles, credits] = await Promise.all([
    tx.financeTitle.findMany({
      where: { saleId, origin: 'sale_invoice', status: { not: 'cancelled' } },
      orderBy: [{ installmentNumber: 'desc' }, { createdAt: 'desc' }],
      select: { amount: true, settledAmount: true, installmentNumber: true },
    }),
    tx.financeTitle.findMany({
      where: { saleId, origin: 'sale_credit', status: { not: 'cancelled' } },
      select: { amount: true },
    }),
  ]);
  planInvoiceReduction(
    titles,
    credits.reduce((sum, c) => sum + cents(c.amount), 0n),
    newTotalCents,
  );
}

export async function reduceInvoice(
  tx: TenantTransactionClient,
  saleId: string,
  newTotalCents: bigint,
  by: string,
  reason: string,
  now: Date,
): Promise<void> {
  // Títulos travados em ordem de id (revisão da 4a, D12).
  await tx.$queryRaw`
    SELECT id FROM finance_titles
     WHERE sale_id = ${saleId}::uuid AND origin = 'sale_invoice' AND status <> 'cancelled'
     ORDER BY id FOR UPDATE`;
  const titles = await tx.financeTitle.findMany({
    where: { saleId, origin: 'sale_invoice', status: { not: 'cancelled' } },
    orderBy: [{ installmentNumber: 'desc' }, { createdAt: 'desc' }],
  });
  const credits = await tx.financeTitle.findMany({
    where: { saleId, origin: 'sale_credit', status: { not: 'cancelled' } },
    select: { amount: true },
  });
  const creditCents = credits.reduce((sum, c) => sum + cents(c.amount), 0n);
  planInvoiceReduction(titles, creditCents, newTotalCents);
  let excess = titles.reduce((sum, t) => sum + cents(t.amount), 0n) - creditCents - newTotalCents;
  for (const title of titles) {
    if (excess <= 0n) break;
    // Parcela com baixa fica como está (o que já entrou não se desfaz aqui).
    if (cents(title.settledAmount) > 0n) continue;
    const amount = cents(title.amount);
    const cut = excess < amount ? excess : amount;
    await tx.financeTitle.update({
      where: { id: title.id },
      data: {
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: by,
        cancelReason: reason,
        version: { increment: 1 },
      },
    });
    if (cut < amount) {
      const {
        id: _id,
        version: _v,
        createdAt: _c,
        cancelledAt: _ca,
        cancelledBy: _cb,
        cancelReason: _cr,
        ...rest
      } = title;
      await tx.financeTitle.create({
        data: {
          ...(rest as Prisma.FinanceTitleUncheckedCreateInput),
          amount: centsToMoney(amount - cut),
          settledAmount: 0,
          status: 'open',
          // Revisão da 4b (N15): o sufixo não se repete a cada corte.
          description: title.description.endsWith(ADJUSTED) ? title.description : `${title.description}${ADJUSTED}`,
          createdBy: by,
        },
      });
    }
    excess -= cut;
  }
  if (excess > 0n) {
    // O que já foi pago e passa do novo total: crédito a pagar à empresa.
    const model = titles[0]!;
    const today = await unitToday(tx, model.unitId);
    await tx.financeTitle.create({
      data: {
        tenantId: model.tenantId,
        direction: 'payable',
        unitId: model.unitId,
        legalEntityId: model.legalEntityId,
        origin: 'sale_credit',
        saleId,
        contractId: model.contractId,
        counterpartyKind: 'company',
        companyId: model.companyId,
        counterpartyName: model.counterpartyName,
        description: model.description
          .replace(/ · parcela .*$/, '')
          .replace(/^Fatura da /, 'Crédito do cancelamento da '),
        expectedAccountId: model.expectedAccountId,
        issuedOn: today,
        dueOn: today,
        amount: centsToMoney(excess),
        status: 'open',
        createdBy: by,
      },
    });
  }
}

/** Parcelas vivas da fatura, para a visão da venda. */
export async function invoiceOf(tx: TenantTransactionClient, saleId: string): Promise<SaleInvoiceInstallment[]> {
  const titles = await tx.financeTitle.findMany({
    where: { saleId, origin: 'sale_invoice', status: { not: 'cancelled' } },
    orderBy: [{ installmentNumber: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      installmentNumber: true,
      installmentCount: true,
      dueOn: true,
      amount: true,
      settledAmount: true,
      status: true,
    },
  });
  return titles.map((t) => ({
    titleId: t.id,
    installment: t.installmentNumber,
    installments: t.installmentCount,
    dueOn: t.dueOn!.toISOString().slice(0, 10),
    amount: m2(t.amount),
    settledAmount: m2(t.settledAmount),
    status: t.status as FinanceTitleStatus,
  }));
}
