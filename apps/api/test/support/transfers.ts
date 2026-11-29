import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantFixture } from './fixtures.js';
import { postStock } from './stock.js';

/** Linhas do M10a (ADR-0024) acrescentadas à rede de teste, para a matriz de RLS. */
export interface TransferFixture {
  /** Segunda unidade, no mesmo CNPJ: o destino das transferências. */
  transferUnitId: string;
  /** Lote próprio do M10a (3 doses de saldo inicial na unidade da rede; uma viaja). */
  transferLotId: string;
  /** Transferência em trânsito, com uma linha e o movimento de saída ligado. */
  transferId: string;
  transferLineId: string;
  transferMovementId: string;
  /** Pedido do destino, com um item (ainda sem envio). */
  requestedTransferId: string;
}

/**
 * Grava uma transferência como a API fará (como sl_app, com as guardas do banco valendo): o envio de 1 dose de um
 * lote próprio e um pedido em aberto. Num lote separado, para não mudar o saldo do lote da rede de teste.
 */
export async function addTransferRows(client: PrismaClient, f: TenantFixture): Promise<TransferFixture> {
  const tenantId = f.tenantId;
  return runInTenantTransaction(client, { tenantId, userId: f.userId }, async (tx) => {
    const unit = await tx.unit.create({
      data: {
        tenantId,
        legalEntityId: f.legalEntityId,
        name: `Destino ${f.label}`,
        code: `TRF-${
          f.label
            .toUpperCase()
            .replace(/[^0-9A-Z]/g, '')
            .slice(0, 4) || 'X'
        }`,
        city: 'Maceió',
        uf: 'AL',
        timezone: 'America/Maceio',
      },
      select: { id: true },
    });
    const lot = await tx.stockLot.create({
      data: {
        tenantId,
        productId: f.productId,
        lotNumber: `TRF${f.label.toUpperCase().replace(/[^0-9A-Z]/g, '')}`,
        expiresOn: new Date('2099-06-30'),
        createdBy: f.userId,
      },
      select: { id: true },
    });
    await postStock(tx, {
      unitId: f.unitId,
      lotId: lot.id,
      kind: 'opening',
      onHand: 3,
      requestId: f.stockRequestId,
      recordedBy: f.userId,
    });
    const now = new Date();
    const transfer = await tx.stockTransfer.create({
      data: {
        tenantId,
        number: 1,
        fromUnitId: f.unitId,
        toUnitId: unit.id,
        fromLegalEntityId: f.legalEntityId,
        toLegalEntityId: f.legalEntityId,
        status: 'in_transit',
        dispatchedAt: now,
        dispatchedBy: f.userId,
        dispatchTemperature: 5,
      },
      select: { id: true },
    });
    const line = await tx.stockTransferLine.create({
      data: { tenantId, transferId: transfer.id, lotId: lot.id, dosesSent: 1 },
      select: { id: true },
    });
    const movementId = await postStock(tx, {
      unitId: f.unitId,
      lotId: lot.id,
      kind: 'transfer_out',
      onHand: -1,
      reason: 'transfer',
      recordedBy: f.userId,
    });
    await tx.stockTransferMovement.create({ data: { tenantId, movementId, lineId: line.id, role: 'dispatch' } });
    const requested = await tx.stockTransfer.create({
      data: {
        tenantId,
        number: 2,
        fromUnitId: f.unitId,
        toUnitId: unit.id,
        fromLegalEntityId: f.legalEntityId,
        toLegalEntityId: f.legalEntityId,
        status: 'requested',
        requestedAt: now,
        requestedBy: f.userId,
      },
      select: { id: true },
    });
    await tx.stockTransferItem.create({
      data: { tenantId, transferId: requested.id, productId: f.productId, doses: 2 },
    });
    return {
      transferUnitId: unit.id,
      transferLotId: lot.id,
      transferId: transfer.id,
      transferLineId: line.id,
      transferMovementId: movementId,
      requestedTransferId: requested.id,
    };
  });
}
