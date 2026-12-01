import { nfeAccessKeyCheckDigit } from '@sl/contracts';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { TenantTransactionClient } from '../../src/core/tenancy/tenant-transaction.js';
import { cnpjFrom } from './admin.js';
import type { TenantFixture } from './fixtures.js';
import { postStock } from './stock.js';
import type { TransferFixture } from './transfers.js';

/** Linhas do M10c (ADR-0030) acrescentadas à rede de teste, para a matriz de RLS. */
export interface IntercompanyFixture {
  /** Segundo CNPJ da rede e uma unidade dele (o destino da transferência entre CNPJs). */
  otherLegalEntityId: string;
  otherUnitId: string;
  /** Transferência entre CNPJs em trânsito, com a saída e a entrada no destino ligadas. */
  crossTransferId: string;
  crossLineId: string;
  crossReceiptMovementId: string;
  /** A linha do acerto da entrada, o fechamento valendo, o par e a ligação. */
  intercompanyEntryId: string;
  intercompanyClosingId: string;
}

/** O mês de competência no fuso da unidade de destino (a do fato), como a guarda do razão do acerto confere. */
export const COMPETENCE_SQL = `date_trunc('month', now() AT TIME ZONE 'America/Maceio')::date`;

/**
 * INSERT de uma linha do acerto da transferência (custo zero: o lote não tem recebimento). Parâmetros: tenant, CNPJ e
 * unidade da origem (credor), CNPJ e unidade do destino (devedor), linha, movimento de entrada, lote e quem grava.
 */
export const entryInsert = (
  t: TenantFixture & TransferFixture & IntercompanyFixture,
  movementId = t.crossReceiptMovementId,
): [string, ...unknown[]] => [
  `INSERT INTO intercompany_entries (tenant_id, kind, creditor_legal_entity_id, debtor_legal_entity_id,
     creditor_unit_id, debtor_unit_id, transfer_line_id, stock_movement_id, lot_id, doses, unit_cost, fee_per_dose,
     amount, competence, occurred_at, recorded_by)
   VALUES ($1::uuid, 'transfer', $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8::uuid, 1, 0, 0, 0,
     ${COMPETENCE_SQL}, now(), $9::uuid)`,
  t.tenantId,
  t.legalEntityId,
  t.otherLegalEntityId,
  t.unitId,
  t.otherUnitId,
  t.crossLineId,
  movementId,
  t.transferLotId,
  t.userId,
];

/** Uma entrada nova no destino da transferência entre CNPJs ("encontrada"), com a linha do acerto dela. */
export async function newIntercompanyEntry(
  tx: TenantTransactionClient,
  t: TenantFixture & TransferFixture & IntercompanyFixture,
): Promise<string> {
  const movementId = await postStock(tx, {
    unitId: t.otherUnitId,
    lotId: t.transferLotId,
    kind: 'transfer_in',
    onHand: 1,
    reason: 'transfer',
    recordedBy: t.userId,
  });
  await tx.stockTransferMovement.create({
    data: { tenantId: t.tenantId, movementId, lineId: t.crossLineId, role: 'found' },
  });
  const [sql, ...params] = entryInsert(t, movementId);
  const [row] = await tx.$queryRawUnsafe<{ id: string }[]>(`${sql} RETURNING id`, ...params);
  return row!.id;
}

/** Um fechamento novo (valendo) de um mês livre, para os controles da matriz. */
export async function newIntercompanyClosing(
  tx: TenantTransactionClient,
  t: TenantFixture,
  number: number,
  competence: string,
): Promise<string> {
  const [row] = await tx.$queryRawUnsafe<{ id: string }[]>(
    `INSERT INTO intercompany_closings (tenant_id, number, competence, status, due_on, closed_at, closed_by)
     VALUES ($1::uuid, $2, $3::date, 'closed', current_date, now(), $4::uuid) RETURNING id`,
    t.tenantId,
    number,
    competence,
    t.userId,
  );
  return row!.id;
}

/**
 * Grava o acerto entre CNPJs como a API fará (como sl_app, com as guardas do banco valendo): a chave da rede ligada, um
 * segundo CNPJ com uma unidade, uma transferência entre CNPJs com a entrada no destino, a linha do acerto e um
 * fechamento com o par (líquido zero, sem título) e a ligação.
 */
export async function addIntercompanyRows(
  client: PrismaClient,
  f: TenantFixture & TransferFixture,
): Promise<IntercompanyFixture> {
  const tenantId = f.tenantId;
  const tag = f.label.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return runInTenantTransaction(client, { tenantId, userId: f.userId }, async (tx) => {
    await tx.intercompanySettings.create({ data: { tenantId, crossEntityEnabled: true, updatedBy: f.userId } });
    const origin = await tx.legalEntity.findUniqueOrThrow({ where: { id: f.legalEntityId }, select: { cnpj: true } });
    const other = await tx.legalEntity.create({
      data: {
        tenantId,
        cnpj: cnpjFrom(`INTERCO${tag.padEnd(5, 'X')}`.slice(0, 12)),
        corporateName: `Outro CNPJ ${f.label}`,
      },
      select: { id: true },
    });
    const unit = await tx.unit.create({
      data: {
        tenantId,
        legalEntityId: other.id,
        name: `Outro CNPJ ${f.label}`,
        code: `ICO-${tag.slice(0, 4) || 'X'}`,
        city: 'Maceió',
        uf: 'AL',
        timezone: 'America/Maceio',
      },
      select: { id: true },
    });
    const first43 = `272611${origin.cnpj}55001000000801112345678`;
    const transfer = await tx.stockTransfer.create({
      data: {
        tenantId,
        number: 3,
        fromUnitId: f.unitId,
        toUnitId: unit.id,
        fromLegalEntityId: f.legalEntityId,
        toLegalEntityId: other.id,
        status: 'in_transit',
        dispatchedAt: new Date(),
        dispatchedBy: f.userId,
        dispatchTemperature: 5,
        nfeKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
      },
      select: { id: true },
    });
    const line = await tx.stockTransferLine.create({
      data: { tenantId, transferId: transfer.id, lotId: f.transferLotId, dosesSent: 1 },
      select: { id: true },
    });
    const dispatchId = await postStock(tx, {
      unitId: f.unitId,
      lotId: f.transferLotId,
      kind: 'transfer_out',
      onHand: -1,
      reason: 'transfer',
      recordedBy: f.userId,
    });
    await tx.stockTransferMovement.create({
      data: { tenantId, movementId: dispatchId, lineId: line.id, role: 'dispatch' },
    });
    const receiptId = await postStock(tx, {
      unitId: unit.id,
      lotId: f.transferLotId,
      kind: 'transfer_in',
      onHand: 1,
      reason: 'transfer',
      recordedBy: f.userId,
    });
    await tx.stockTransferMovement.create({
      data: { tenantId, movementId: receiptId, lineId: line.id, role: 'receipt' },
    });
    const fixture: IntercompanyFixture = {
      otherLegalEntityId: other.id,
      otherUnitId: unit.id,
      crossTransferId: transfer.id,
      crossLineId: line.id,
      crossReceiptMovementId: receiptId,
      intercompanyEntryId: '',
      intercompanyClosingId: '',
    };
    const [sql, ...params] = entryInsert({ ...f, ...fixture });
    const [entry] = await tx.$queryRawUnsafe<{ id: string }[]>(`${sql} RETURNING id`, ...params);
    const [closing] = await tx.$queryRawUnsafe<{ id: string }[]>(
      `INSERT INTO intercompany_closings (tenant_id, number, competence, status, due_on, closed_at, closed_by)
       VALUES ($1::uuid, 1, ${COMPETENCE_SQL}, 'closed', current_date, now(), $2::uuid) RETURNING id`,
      tenantId,
      f.userId,
    );
    await tx.intercompanyClosingEntry.create({ data: { tenantId, closingId: closing!.id, entryId: entry!.id } });
    await tx.intercompanyClosingPair.create({
      data: {
        tenantId,
        closingId: closing!.id,
        creditorLegalEntityId: f.legalEntityId,
        debtorLegalEntityId: other.id,
        creditorUnitId: f.unitId,
        debtorUnitId: unit.id,
        creditAmount: 0,
        debitAmount: 0,
        netAmount: 0,
        entries: 1,
      },
    });
    return { ...fixture, intercompanyEntryId: entry!.id, intercompanyClosingId: closing!.id };
  });
}
