import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction, type TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import { postConsumable } from '../../src/modules/stock/consumable-ledger.js';
import type { TestBrowser } from './auth-app.js';
import type { TenantFixture } from './fixtures.js';
import { chave } from './patients.js';
import type { TransferFixture } from './transfers.js';

/** Um insumo da rede de teste, como a API grava. */
export async function criarInsumo(
  tx: TenantTransactionClient,
  f: { tenantId: string; userId: string },
  name: string,
  unit = 'unit',
): Promise<string> {
  const row = await tx.consumable.create({
    data: {
      tenantId: f.tenantId,
      name,
      nameKey: name.toLowerCase(),
      category: 'application',
      unit,
      createdBy: f.userId,
      updatedBy: f.userId,
    },
    select: { id: true },
  });
  return row.id;
}

export interface ConsumableFixture {
  consumableId: string;
  consumableReceiptItemId: string;
  /** ADR-0054 §12: o insumo na transferência em trânsito do M10a. */
  transferConsumableId: string;
}

/** ADR-0054 §11 e §12: um insumo da nota da rede de teste, com a entrada no saldo, o código do fornecedor e um envio. */
export async function addConsumableRows(
  client: PrismaClient,
  f: TenantFixture & Pick<TransferFixture, 'transferId'>,
): Promise<ConsumableFixture> {
  return runInTenantTransaction(client, { tenantId: f.tenantId, userId: f.userId }, async (tx) => {
    const consumableId = await criarInsumo(tx, f, 'Seringa de teste');
    const item = await tx.consumableReceiptItem.create({
      data: {
        tenantId: f.tenantId,
        receiptId: f.receiptId,
        consumableId,
        quantity: 1,
        unitsPerPackage: 100,
        accepted: 100,
        productValue: '50.00',
        acquisitionCost: '50.00',
      },
      select: { id: true },
    });
    await postConsumable(tx, {
      unitId: f.unitId,
      consumableId,
      kind: 'entry',
      quantity: 100,
      receiptItemId: item.id,
      recordedBy: f.userId,
    });
    await tx.consumableSupplierCode.create({
      data: {
        tenantId: f.tenantId,
        supplierId: f.supplierId,
        code: 'SER-1',
        consumableId,
        unitsPerPackage: 100,
        confirmedBy: f.userId,
        lastReceiptId: f.receiptId,
      },
    });
    const line = await tx.stockTransferConsumable.create({
      data: { tenantId: f.tenantId, transferId: f.transferId, consumableId, quantitySent: 10 },
      select: { id: true },
    });
    await postConsumable(tx, {
      unitId: f.unitId,
      consumableId,
      kind: 'transfer_out',
      quantity: -10,
      recordedBy: f.userId,
      transfer: { lineId: line.id, role: 'dispatch' },
    });
    return { consumableId, consumableReceiptItemId: item.id, transferConsumableId: line.id };
  });
}

export interface InsumosSemeados {
  readonly insumoId: string;
  readonly insumoNome: string;
  readonly movimentoId: string;
}

/** Um insumo com saldo inicial na unidade, pela API. Devolve o id. */
export async function semearInsumo(
  nav: TestBrowser,
  unitId: string,
  name: string,
  quantity: number,
  unitCost: string,
): Promise<string> {
  return (await abrirInsumo(nav, unitId, name, quantity, unitCost)).insumoId;
}

async function abrirInsumo(
  nav: TestBrowser,
  unitId: string,
  insumoNome: string,
  quantity: number,
  unitCost: string,
): Promise<InsumosSemeados> {
  const insumo = await nav.post('/consumables', { name: insumoNome, category: 'application', unit: 'unit' }, chave());
  if (insumo.status !== 201) throw new Error(`insumo: ${String(insumo.status)} ${JSON.stringify(insumo.body)}`);
  const insumoId = (insumo.body as { id: string }).id;
  const saldo = await nav.post(
    '/stock/consumables/openings',
    { unitId, reason: 'Saldo da semeadura', lines: [{ consumableId: insumoId, quantity, unitCost }] },
    chave(),
  );
  if (saldo.status !== 201) throw new Error(`saldo do insumo: ${String(saldo.status)} ${JSON.stringify(saldo.body)}`);
  return { insumoId, insumoNome, movimentoId: (saldo.body as { items: { id: string }[] }).items[0]!.id };
}

/** O insumo do isolamento entre redes, com saldo na unidade. */
export const semearInsumos = (nav: TestBrowser, rotulo: 'A' | 'B', unitId: string): Promise<InsumosSemeados> =>
  abrirInsumo(nav, unitId, `Seringa ${rotulo}`, 10, '0.50');
