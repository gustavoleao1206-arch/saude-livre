import { randomUUID } from 'node:crypto';
import {
  centsToMoney,
  type FinanceTitleFlag,
  INVOICE_TOTAL_TOLERANCE_CENTS,
  moneyToCents,
  type StockReceiptInstallment,
} from '@sl/contracts';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { joinNotePayables } from './note-payables.js';

const dateColumn = (v: string): Date => new Date(`${v}T00:00:00Z`);
const cents = (v: { toFixed(d: number): string }): bigint => moneyToCents(v.toFixed(2));

export interface ReceiptPayablesInput {
  readonly tenantId: string;
  readonly unitId: string;
  readonly legalEntityId: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly receiptId: string;
  /** Chave da NF-e: a nota que já virou conta a pagar sozinha (ADR-0054 §13) não vira outra aqui. */
  readonly invoiceKey: string;
  readonly invoiceNumber: number;
  readonly invoiceSeries: number;
  readonly invoiceTotal: string;
  readonly issuedOn: Date;
  readonly installments: readonly StockReceiptInstallment[];
  /** Soma dos itens aceitos que não são bonificação (centavos). */
  readonly acceptedCents: bigint;
  /** Valor dos itens pelo preço do pedido (centavos), quando todos os itens pagos têm pedido aprovado. */
  readonly approvedCents: bigint | null;
  readonly flags: readonly FinanceTitleFlag[];
  readonly by: string;
}

/**
 * Contas a pagar da nota de vacina (M06 2.4.11), na transação do recebimento, "a conferir":
 * - com duplicatas (`cobr/dup`): um título por duplicata; a soma não passa do total da nota (tolerância de
 *   R$ 0,05; senão `finance.installments_mismatch`) e, diferente dele, ganha a marca `duplicates_mismatch`;
 * - sem duplicatas: um título com o total dos itens aceitos e sem vencimento;
 * - só bonificação (custo zero): nenhum título.
 * Aprovação dispensada (decisão 12) quando todos os itens pagos têm pedido aprovado e o total não passa do
 * preço do pedido mais 5 %: marca `approval_waived` (a conferência leva direto a "aprovado").
 * A nota lançada antes pela tela dela (ADR-0054 §13) fica com as contas que já tem.
 * A resposta do recebimento não traz os títulos (S20).
 */
export async function issueReceiptPayables(tx: TenantTransactionClient, input: ReceiptPayablesInput): Promise<number> {
  if (input.acceptedCents === 0n && input.installments.length === 0) return 0;
  const parts = input.installments.length
    ? input.installments.map((d) => ({ number: d.number, dueOn: dateColumn(d.dueOn), cents: moneyToCents(d.amount) }))
    : [{ number: null, dueOn: null, cents: input.acceptedCents }];
  const sum = parts.reduce((a, p) => a + p.cents, 0n);
  const total = moneyToCents(input.invoiceTotal);
  if (input.installments.length && sum > total + INVOICE_TOTAL_TOLERANCE_CENTS) {
    throw new ProblemException('finance.installments_mismatch', {
      detail: `A soma das duplicatas é R$ ${centsToMoney(sum).replace('.', ',')}.`,
    });
  }
  const flags = new Set<FinanceTitleFlag>(input.flags);
  const diff = sum - total;
  if (input.installments.length && (diff > INVOICE_TOTAL_TOLERANCE_CENTS || diff < -INVOICE_TOTAL_TOLERANCE_CENTS)) {
    flags.add('duplicates_mismatch');
  }
  if (input.approvedCents !== null && sum * 100n <= input.approvedCents * 105n) flags.add('approval_waived');
  if (
    await joinNotePayables(
      tx,
      input.tenantId,
      input.invoiceKey,
      [...flags].filter((f) => f !== 'approval_waived'),
    )
  )
    return 0;
  const groupId = parts.length > 1 ? randomUUID() : null;
  await tx.financeTitle.createMany({
    data: parts.map((p, i) => ({
      tenantId: input.tenantId,
      direction: 'payable',
      unitId: input.unitId,
      legalEntityId: input.legalEntityId,
      origin: 'stock_receipt',
      stockReceiptId: input.receiptId,
      counterpartyKind: 'supplier',
      supplierId: input.supplierId,
      counterpartyName: input.supplierName,
      documentNumber: p.number ? `${String(input.invoiceNumber)}/${p.number}` : String(input.invoiceNumber),
      description:
        `Nota fiscal nº ${String(input.invoiceNumber)} (série ${String(input.invoiceSeries)})` +
        (parts.length > 1 ? ` · duplicata ${String(i + 1)}/${String(parts.length)}` : ''),
      issuedOn: input.issuedOn,
      dueOn: p.dueOn,
      amount: centsToMoney(p.cents),
      installmentNumber: i + 1,
      installmentCount: parts.length,
      groupId,
      flags: [...flags],
      status: 'to_review',
      createdBy: input.by,
    })),
  });
  return parts.length;
}

/**
 * Estorno aprovado do recebimento (2.4.11): trava os títulos da nota em ordem e cancela os não pagos; o já
 * pago (inteiro ou em parte) ganha a marca `receipt_reversed_paid` (cobrar o fornecedor, com conta a
 * receber manual) e aparece nos alertas de `finance.approve`.
 */
export async function cancelReceiptPayables(
  tx: TenantTransactionClient,
  receiptId: string,
  by: string,
  reason: string,
  now: Date,
): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM finance_titles WHERE stock_receipt_id = ${receiptId}::uuid AND status <> 'cancelled'
     ORDER BY id FOR UPDATE`;
  const titles = await tx.financeTitle.findMany({
    where: { stockReceiptId: receiptId, status: { not: 'cancelled' } },
    orderBy: { id: 'asc' },
  });
  for (const t of titles) {
    if (cents(t.settledAmount) === 0n && ['to_review', 'open', 'approved'].includes(t.status)) {
      await tx.financeTitle.update({
        where: { id: t.id },
        data: {
          status: 'cancelled',
          cancelledAt: now,
          cancelledBy: by,
          cancelReason: `Recebimento estornado: ${reason}`.slice(0, 300),
          version: { increment: 1 },
        },
      });
    } else if (!t.flags.includes('receipt_reversed_paid')) {
      await tx.financeTitle.update({
        where: { id: t.id },
        data: { flags: [...t.flags, 'receipt_reversed_paid'], version: { increment: 1 } },
      });
    }
  }
}

/** Devolução ao fornecedor aprovada: marca as contas a pagar das notas dos lotes devolvidos (N8). */
export async function flagSupplierReturn(tx: TenantTransactionClient, lotIds: readonly string[]): Promise<void> {
  if (lotIds.length === 0) return;
  const receipts = await tx.stockReceiptItemLot.findMany({
    where: { lotId: { in: [...lotIds] } },
    select: { receiptItem: { select: { receiptId: true } } },
  });
  const receiptIds = [...new Set(receipts.map((r) => r.receiptItem.receiptId))];
  if (receiptIds.length === 0) return;
  await tx.$queryRaw`
    SELECT id FROM finance_titles WHERE stock_receipt_id = ANY(${receiptIds}::uuid[]) AND status <> 'cancelled'
     ORDER BY id FOR UPDATE`;
  const titles = await tx.financeTitle.findMany({
    where: { stockReceiptId: { in: receiptIds }, status: { not: 'cancelled' } },
    select: { id: true, flags: true },
  });
  for (const t of titles) {
    if (t.flags.includes('supplier_return')) continue;
    await tx.financeTitle.update({
      where: { id: t.id },
      data: { flags: [...t.flags, 'supplier_return'], version: { increment: 1 } },
    });
  }
}
