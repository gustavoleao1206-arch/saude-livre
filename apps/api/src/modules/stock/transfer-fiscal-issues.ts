import type {
  StockTransferFiscalIssue,
  StockTransferFiscalIssueKind,
  StockTransferFiscalResolution,
} from '@sl/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { stampOf } from './stock-views.js';

/*
 * Pendência fiscal da transferência (ADR-0054): o que aconteceu depois da NF-e e a deixou diferente da mercadoria. Abre uma
 * vez por tipo, com o acontecimento, e encerra uma vez, quando alguém diz como a nota foi ajustada.
 */

export const FISCAL_ISSUE_SELECT = {
  id: true,
  kind: true,
  doses: true,
  consumables: true,
  openedAt: true,
  openedBy: true,
  resolvedAt: true,
  resolvedBy: true,
  resolution: true,
  resolutionKey: true,
  resolutionNote: true,
} as const satisfies Prisma.StockTransferFiscalIssueSelect;
type IssueRow = Prisma.StockTransferFiscalIssueGetPayload<{ select: typeof FISCAL_ISSUE_SELECT }>;

export const fiscalIssueView = (row: IssueRow, names: ReadonlyMap<string, string>): StockTransferFiscalIssue => {
  const resolved = stampOf(names, row.resolvedAt, row.resolvedBy);
  return {
    id: row.id,
    kind: row.kind as StockTransferFiscalIssueKind,
    doses: row.doses,
    consumables: row.consumables,
    opened: stampOf(names, row.openedAt, row.openedBy)!,
    resolved: resolved && {
      ...resolved,
      resolution: row.resolution as NonNullable<StockTransferFiscalIssue['resolved']>['resolution'],
      nfeKey: row.resolutionKey,
      note: row.resolutionNote,
    },
  };
};

/** Abre a pendência, na transação do acontecimento. Sem dose e sem insumo atingido, nada. */
export async function openFiscalIssue(
  tx: TenantTransactionClient,
  issue: {
    tenantId: string;
    transferId: string;
    kind: StockTransferFiscalIssueKind;
    doses: number;
    /** Quantos insumos diferentes. */
    consumables: number;
    now: Date;
    by: string;
  },
): Promise<void> {
  if (issue.doses + issue.consumables <= 0) return;
  await tx.stockTransferFiscalIssue.create({
    data: {
      tenantId: issue.tenantId,
      transferId: issue.transferId,
      kind: issue.kind,
      doses: issue.doses,
      consumables: issue.consumables,
      openedAt: issue.now,
      openedBy: issue.by,
    },
  });
}

/**
 * A nota de um envio cancelado segue em outro envio: a pendência do cancelamento deixa de existir. Se alguém já a ajustou
 * (cancelou, devolveu ou baixou), a nota está gasta: devolve como. SQL direto, para reler a linha depois de esperar a trava
 * de quem a estiver encerrando ao mesmo tempo.
 */
export async function reuseNote(
  tx: TenantTransactionClient,
  input: { nfeKey: string; now: Date; by: string },
): Promise<StockTransferFiscalResolution | null> {
  await tx.$executeRaw`
    UPDATE stock_transfer_fiscal_issues i
       SET resolved_at = ${input.now}, resolved_by = ${input.by}::uuid, resolution = 'reused'
      FROM stock_transfers t
     WHERE t.tenant_id = i.tenant_id AND t.id = i.transfer_id AND t.nfe_key = ${input.nfeKey} AND t.status = 'cancelled'
       AND i.kind = 'cancelled' AND i.resolved_at IS NULL`;
  const spent = await tx.stockTransferFiscalIssue.findFirst({
    where: {
      transfer: { nfeKey: input.nfeKey },
      resolution: { in: ['note_cancelled', 'return_note', 'loss_note'] satisfies StockTransferFiscalResolution[] },
    },
    select: { resolution: true },
  });
  return (spent?.resolution as StockTransferFiscalResolution | undefined) ?? null;
}
