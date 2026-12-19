import { createHash } from 'node:crypto';
import {
  STOCK_ATTACHMENT_MAX_BYTES,
  type StockAttachment,
  type StockAttachmentDocument,
  type StockAttachmentOwner,
  type StockAttachmentType,
} from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { stampOf, userNames } from './stock-views.js';

/**
 * Arquivos do estoque (ADR-0045 etapa 4): o tipo vem da assinatura do conteúdo (os primeiros bytes), nunca do nome nem
 * do `Content-Type` enviado. Nulo para o que não é PDF, JPEG, PNG ou WebP.
 */
export function sniffAttachmentType(data: Buffer): StockAttachmentType | null {
  if (data.length >= 5 && data.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.length >= 8 && png.every((b, i) => data[i] === b)) return 'image/png';
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('latin1') === 'RIFF' &&
    data.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  return null;
}

/** O arquivo é aceito: tamanho entre 1 byte e 5 MB e um dos tipos conferidos. */
export const attachmentTypeOf = (data: Buffer): StockAttachmentType | null =>
  data.length < 1 || data.length > STOCK_ATTACHMENT_MAX_BYTES ? null : sniffAttachmentType(data);

export const sha256Of = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

const ATTACHMENT_SELECT = {
  id: true,
  ownerType: true,
  ownerId: true,
  documentType: true,
  fileName: true,
  contentType: true,
  sizeBytes: true,
  createdAt: true,
  createdBy: true,
} as const;

/** Os arquivos (sem o conteúdo) de vários registros do mesmo tipo, em ordem de envio. */
export async function attachmentsOf(
  tx: TenantTransactionClient,
  ownerType: StockAttachmentOwner,
  ownerIds: readonly string[],
): Promise<Map<string, StockAttachment[]>> {
  const out = new Map<string, StockAttachment[]>();
  if (ownerIds.length === 0) return out;
  const rows = await tx.stockAttachment.findMany({
    where: { ownerType, ownerId: { in: [...ownerIds] } },
    select: ATTACHMENT_SELECT,
    orderBy: { id: 'asc' },
  });
  const names = await userNames(
    tx,
    rows.map((r) => r.createdBy),
  );
  for (const r of rows) {
    const list = out.get(r.ownerId) ?? [];
    list.push({
      id: r.id,
      ownerType: r.ownerType as StockAttachmentOwner,
      ownerId: r.ownerId,
      document: r.documentType as StockAttachmentDocument | null,
      fileName: r.fileName,
      contentType: r.contentType as StockAttachmentType,
      sizeBytes: r.sizeBytes,
      created: stampOf(names, r.createdAt, r.createdBy)!,
    });
    out.set(r.ownerId, list);
  }
  return out;
}
