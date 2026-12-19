import {
  acquisitionCostCents,
  centsToMoney,
  consumableReceiptSplit,
  costPerDoseTicks,
  gtin14,
  moneyToCents,
  type StockReceipt,
  type StockReceiptCreateRequestParsed,
  type StockRefusalReason,
  ticksToUnitPrice,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { byConsumable, postConsumable } from './consumable-ledger.js';
import { CONSUMABLE_REF_SELECT, toConsumableRef } from './consumable-stock.service.js';
import { dateColumn, dateOrNull } from './stock-views.js';

type ConsumableInput = StockReceiptCreateRequestParsed['consumables'][number];

/** Uma linha de insumo da nota, com a conta feita: o valor da linha inteira e o custo do que entrou. */
export interface PlannedConsumable {
  readonly item: ConsumableInput;
  readonly accepted: number;
  readonly invoiceCents: bigint;
  /** O custo do que entrou; na bonificação, zero. */
  readonly costCents: bigint;
}

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

/** (ADR-0054 §11) Confere o cadastro e calcula o custo de cada linha de insumo da nota. */
export async function planReceiptConsumables(
  tx: TenantTransactionClient,
  consumables: readonly ConsumableInput[],
): Promise<PlannedConsumable[]> {
  if (consumables.length === 0) return [];
  const rows = await tx.consumable.findMany({
    where: { id: { in: consumables.map((c) => c.consumableId) } },
    select: { id: true, status: true },
  });
  const statusOf = new Map(rows.map((r) => [r.id, r.status]));
  return consumables.map((item, i) => {
    const path = `consumables.${String(i)}`;
    const status = statusOf.get(item.consumableId);
    if (!status) throw fieldError(`${path}.consumableId`, 'Selecione um insumo cadastrado');
    if (status !== 'active')
      throw new ProblemException('consumable.inactive', {
        errors: [{ path: `${path}.consumableId`, message: 'Este insumo está desativado.' }],
      });
    const invoiceCents = acquisitionCostCents(item.costs);
    if (invoiceCents < 0n) throw fieldError(`${path}.costs.discount`, 'O desconto passa do valor do item');
    const split = consumableReceiptSplit(item, invoiceCents);
    return {
      item,
      accepted: split.accepted,
      invoiceCents,
      costCents: item.isBonus ? 0n : split.acceptedCents,
    };
  });
}

/** Grava as linhas, dá entrada no saldo do que foi aceito e memoriza o código do fornecedor. */
export async function recordReceiptConsumables(
  tx: TenantTransactionClient,
  input: {
    tenantId: string;
    unitId: string;
    supplierId: string;
    receiptId: string;
    planned: readonly PlannedConsumable[];
    by: string;
    now: Date;
  },
): Promise<void> {
  const entries: { consumableId: string; receiptItemId: string; quantity: number }[] = [];
  for (const { item, accepted, costCents } of input.planned) {
    const row = await tx.consumableReceiptItem.create({
      data: {
        tenantId: input.tenantId,
        receiptId: input.receiptId,
        consumableId: item.consumableId,
        invoiceItemNumber: item.invoiceItemNumber,
        quantity: item.quantity,
        unitsPerPackage: item.unitsPerPackage,
        accepted,
        refused: item.refusedQuantity,
        refusalReason: item.refusedQuantity > 0 ? item.refusalReason : null,
        refusalNote: item.refusedQuantity > 0 ? item.refusalNote : null,
        isBonus: item.isBonus,
        productValue: item.costs.product,
        discount: item.costs.discount,
        freight: item.costs.freight,
        insurance: item.costs.insurance,
        otherExpenses: item.costs.other,
        ipi: item.costs.ipi,
        icmsSt: item.costs.icmsSt,
        acquisitionCost: centsToMoney(costCents),
        supplierCode: item.supplierCode,
        gtin: gtin14(item.gtin),
        ncm: item.ncm,
        cfop: item.cfop,
        lotNumber: item.lotNumber,
        expiresOn: item.expiresOn ? dateColumn(item.expiresOn) : null,
      },
      select: { id: true },
    });
    if (accepted > 0) entries.push({ consumableId: item.consumableId, receiptItemId: row.id, quantity: accepted });
  }
  for (const e of entries.sort(byConsumable)) {
    await postConsumable(tx, {
      unitId: input.unitId,
      consumableId: e.consumableId,
      kind: 'entry',
      quantity: e.quantity,
      receiptItemId: e.receiptItemId,
      recordedBy: input.by,
    });
  }
  // O mesmo código duas vezes na nota para insumos ou embalagens diferentes não ensina nada (como nas vacinas).
  const links = new Map<string, { consumableId: string; unitsPerPackage: number } | null>();
  for (const { item } of input.planned) {
    if (!item.supplierCode) continue;
    const next = { consumableId: item.consumableId, unitsPerPackage: item.unitsPerPackage };
    const seen = links.get(item.supplierCode);
    if (seen === undefined) links.set(item.supplierCode, next);
    else if (seen && (seen.consumableId !== next.consumableId || seen.unitsPerPackage !== next.unitsPerPackage))
      links.set(item.supplierCode, null);
  }
  for (const [code, link] of [...links].sort(([a], [b]) => a.localeCompare(b))) {
    if (!link) continue;
    const data = { ...link, confirmedBy: input.by, confirmedAt: input.now, lastReceiptId: input.receiptId };
    await tx.consumableSupplierCode.upsert({
      where: { tenantId_supplierId_code: { tenantId: input.tenantId, supplierId: input.supplierId, code } },
      create: { tenantId: input.tenantId, supplierId: input.supplierId, code, ...data },
      update: data,
    });
  }
}

/** O saldo da unidade ainda tem tudo o que a nota trouxe de insumo. */
export async function assertConsumablesReversible(
  tx: TenantTransactionClient,
  unitId: string,
  receiptId: string,
): Promise<void> {
  const [short] = await tx.$queryRaw<{ id: string }[]>`
    SELECT i.consumable_id::text AS id
      FROM consumable_receipt_items i
      LEFT JOIN consumable_balances b
        ON b.tenant_id = i.tenant_id AND b.unit_id = ${unitId}::uuid AND b.consumable_id = i.consumable_id
     WHERE i.receipt_id = ${receiptId}::uuid
     GROUP BY i.consumable_id, b.on_hand
    HAVING sum(i.accepted) > coalesce(b.on_hand, 0) LIMIT 1`;
  if (short) throw new ProblemException('stock.receipt_not_reversible');
}

/** O estorno aprovado do recebimento tira do saldo os insumos da nota. */
export async function reverseReceiptConsumables(
  tx: TenantTransactionClient,
  input: { receiptId: string; reason: string; by: string },
): Promise<void> {
  const entries = await tx.consumableMovement.findMany({
    where: { kind: 'entry', receiptItem: { receiptId: input.receiptId } },
    select: { id: true, unitId: true, consumableId: true, quantity: true },
  });
  for (const e of entries.sort(byConsumable)) {
    try {
      await postConsumable(tx, {
        unitId: e.unitId,
        consumableId: e.consumableId,
        kind: 'reversal',
        quantity: -e.quantity,
        reversesId: e.id,
        reason: input.reason,
        recordedBy: input.by,
      });
    } catch (error) {
      if (error instanceof ProblemException && error.code === 'consumable.insufficient')
        throw new ProblemException('stock.receipt_not_reversible');
      throw error;
    }
  }
}

export const RECEIPT_CONSUMABLE_SELECT = {
  id: true,
  supplierCode: true,
  ncm: true,
  cfop: true,
  quantity: true,
  unitsPerPackage: true,
  accepted: true,
  refused: true,
  refusalReason: true,
  refusalNote: true,
  isBonus: true,
  acquisitionCost: true,
  lotNumber: true,
  expiresOn: true,
  consumable: { select: CONSUMABLE_REF_SELECT },
} as const satisfies Prisma.ConsumableReceiptItemSelect;

export const receiptConsumableView = (
  row: Prisma.ConsumableReceiptItemGetPayload<{ select: typeof RECEIPT_CONSUMABLE_SELECT }>,
): StockReceipt['consumables'][number] => {
  const cost = row.acquisitionCost.toFixed(2);
  return {
    id: row.id,
    consumable: toConsumableRef(row.consumable),
    supplierCode: row.supplierCode,
    ncm: row.ncm,
    cfop: row.cfop,
    quantity: row.quantity,
    unitsPerPackage: row.unitsPerPackage,
    accepted: row.accepted,
    refused: row.refused,
    refusalReason: row.refusalReason as StockRefusalReason | null,
    refusalNote: row.refusalNote,
    isBonus: row.isBonus,
    acquisitionCost: cost,
    unitCost: row.accepted > 0 ? ticksToUnitPrice(costPerDoseTicks(moneyToCents(cost), row.accepted)) : null,
    lotNumber: row.lotNumber,
    expiresOn: dateOrNull(row.expiresOn),
  };
};
