import { Injectable } from '@nestjs/common';
import {
  type NfeDraft,
  receiptDraftHeader,
  STOCK_RECEIPT_DRAFTS_PER_UNIT,
  type StockReceiptDraft,
  type StockReceiptDraftCreateRequestParsed,
  type StockReceiptDraftForm,
  type StockReceiptDraftList,
  type StockReceiptDraftSummary,
  type StockReceiptDraftUpdateRequestParsed,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { requireUnit } from './stock-reads.service.js';
import { dateColumn, dateOrNull, stampOf, unitOf, userNames } from './stock-views.js';

const SUMMARY_SELECT = {
  id: true,
  unitId: true,
  invoiceKey: true,
  invoiceNumber: true,
  issuerCnpj: true,
  issuerName: true,
  issuedOn: true,
  invoiceTotal: true,
  itemCount: true,
  pendingCount: true,
  version: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
  updatedBy: true,
} as const satisfies Prisma.StockReceiptDraftSelect;
type SummaryRow = Prisma.StockReceiptDraftGetPayload<{ select: typeof SUMMARY_SELECT }>;

/**
 * A conferência da nota guardada até a entrada (ADR-0061). Quem lê o estoque da unidade vê que a nota está em
 * conferência e quantos itens faltam; quem abre é só quem recebe nela e começou a conferência ou vê os custos, porque os
 * valores da nota fazem parte do formulário. Nada aqui escreve no livro do estoque.
 */
@Injectable()
export class ReceiptDraftsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async list(auth: RequestAuth, unitId: string): Promise<StockReceiptDraftList> {
    const unit = requireUnit(auth, unitId, 'stock.read');
    return this.db.run(async (tx) => {
      const rows = await tx.stockReceiptDraft.findMany({
        where: { unitId: unit.id },
        select: SUMMARY_SELECT,
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: STOCK_RECEIPT_DRAFTS_PER_UNIT,
      });
      // A nota que já entrou por outro caminho (outra tela, outra unidade) não está mais em conferência.
      const keys = rows.flatMap((r) => (r.invoiceKey === null ? [] : [r.invoiceKey]));
      const received = keys.length
        ? await tx.stockReceipt.findMany({
            where: { invoiceKey: { in: keys }, reversedAt: null },
            select: { invoiceKey: true },
          })
        : [];
      const done = new Set(received.map((r) => r.invoiceKey));
      const open = rows.filter((r) => r.invoiceKey === null || !done.has(r.invoiceKey));
      return { items: await this.summaries(tx, auth, open) };
    });
  }

  async get(auth: RequestAuth, id: string): Promise<StockReceiptDraft> {
    return this.db.run((tx) => this.view(tx, auth, id));
  }

  async create(
    auth: RequestAuth,
    client: ClientInfo,
    input: StockReceiptDraftCreateRequestParsed,
  ): Promise<StockReceiptDraft> {
    const unit = requireUnit(auth, input.unitId, 'stock.receive', 'receber vacinas');
    const { tenantId } = auth.session;
    const header = receiptDraftHeader(input.form);
    try {
      return await this.db.run(async (tx) => {
        if (header.invoiceKey !== null) {
          await this.assertNotReceived(tx, auth, header.invoiceKey);
          await this.assertNotOpen(tx, auth, unit.id, header.invoiceKey);
        }
        await this.sweepReceived(tx, unit.id);
        const open = await tx.stockReceiptDraft.count({ where: { unitId: unit.id } });
        if (open >= STOCK_RECEIPT_DRAFTS_PER_UNIT) throw new ProblemException('stock.receipt_draft_limit');
        const now = this.clock.now();
        const { id } = await tx.stockReceiptDraft.create({
          data: {
            tenantId,
            unitId: unit.id,
            ...this.headerColumns(header, input.pendingCount),
            issuerName: input.source?.issuerName ?? '',
            fromXml: input.fromXml,
            ...(input.source ? { source: input.source } : {}),
            form: input.form,
            createdAt: now,
            createdBy: auth.user.id,
            updatedAt: now,
            updatedBy: auth.user.id,
          },
          select: { id: true },
        });
        await this.record(tx, auth, client, 'stock.receipt_draft_started', {
          id,
          unitId: unit.id,
          invoiceNumber: header.invoiceNumber,
          itemCount: header.itemCount,
        });
        return this.view(tx, auth, id);
      });
    } catch (error) {
      // Duas pessoas enviaram a mesma nota ao mesmo tempo: a segunda encontra a conferência da primeira.
      if (!isUniqueViolation(error) || header.invoiceKey === null) throw error;
      return this.db.run(async (tx) => {
        await this.assertNotOpen(tx, auth, unit.id, header.invoiceKey!);
        throw error;
      });
    }
  }

  async update(auth: RequestAuth, id: string, input: StockReceiptDraftUpdateRequestParsed): Promise<StockReceiptDraft> {
    const header = receiptDraftHeader(input.form);
    try {
      return await this.db.run(async (tx) => {
        await this.resumable(tx, auth, id);
        // A chave digitada pode ser a de uma nota que já entrou: a pessoa descobre agora, e não na confirmação.
        if (header.invoiceKey !== null) await this.assertNotReceived(tx, auth, header.invoiceKey);
        const { count } = await tx.stockReceiptDraft.updateMany({
          where: { id, version: input.version },
          data: {
            ...this.headerColumns(header, input.pendingCount),
            form: input.form,
            version: { increment: 1 },
            updatedAt: this.clock.now(),
            updatedBy: auth.user.id,
          },
        });
        if (count === 0) await this.throwStale(tx, id);
        return this.view(tx, auth, id);
      });
    } catch (error) {
      if (!isUniqueViolation(error) || header.invoiceKey === null) throw error;
      return this.db.run(async (tx) => {
        const { unitId } = await this.resumable(tx, auth, id);
        await this.assertNotOpen(tx, auth, unitId, header.invoiceKey!);
        throw error;
      });
    }
  }

  /** `version` é a que a pessoa está vendo: ninguém descarta o que outra acabou de preencher. */
  async discard(auth: RequestAuth, client: ClientInfo, id: string, version: number): Promise<void> {
    await this.db.run(async (tx) => {
      const row = await this.resumable(tx, auth, id);
      const { count } = await tx.stockReceiptDraft.deleteMany({ where: { id, version } });
      if (count === 0) await this.throwStale(tx, id);
      await this.record(tx, auth, client, 'stock.receipt_draft_discarded', row);
    });
  }

  // ================================================================ regras

  /** Os valores da nota só abrem para quem a começou ou vê custos na unidade. */
  private canResume(auth: RequestAuth, row: { unitId: string; createdBy: string }): boolean {
    return (
      hasAt(auth.grants, row.unitId, 'stock.receive') &&
      (row.createdBy === auth.user.id || hasAt(auth.grants, row.unitId, 'stock.costs.read'))
    );
  }

  private async resumable(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<SummaryRow> {
    const row = await tx.stockReceiptDraft.findUnique({ where: { id }, select: SUMMARY_SELECT });
    if (!row || !unitOf(auth, row.unitId) || !hasAt(auth.grants, row.unitId, 'stock.read'))
      throw new ProblemException('resource.not_found');
    if (!this.canResume(auth, row)) throw new ProblemException('access.forbidden');
    return row;
  }

  /** Nada mudou: a conferência andou em outra tela, ou já não existe. */
  private async throwStale(tx: TenantTransactionClient, id: string): Promise<never> {
    if (!(await tx.stockReceiptDraft.count({ where: { id } }))) throw new ProblemException('resource.not_found');
    throw new ProblemException('resource.version_conflict', {
      detail: 'Esta conferência foi alterada em outra tela. Abra de novo para continuar do ponto mais recente.',
    });
  }

  /**
   * A conferência de uma nota que já entrou não aparece na lista: se sobrou alguma (guardada no mesmo instante em que a
   * entrada era confirmada), ela sai antes de contar o limite, que a pessoa não teria como liberar.
   */
  private async sweepReceived(tx: TenantTransactionClient, unitId: string): Promise<void> {
    const open = await tx.stockReceiptDraft.findMany({
      where: { unitId, invoiceKey: { not: null } },
      select: { invoiceKey: true },
    });
    const received = await tx.stockReceipt.findMany({
      where: { invoiceKey: { in: open.map((d) => d.invoiceKey!) }, reversedAt: null },
      select: { invoiceKey: true },
    });
    if (received.length)
      await tx.stockReceiptDraft.deleteMany({
        where: { unitId, invoiceKey: { in: received.map((r) => r.invoiceKey) } },
      });
  }

  private async assertNotReceived(tx: TenantTransactionClient, auth: RequestAuth, key: string): Promise<void> {
    const receipt = await tx.stockReceipt.findFirst({
      where: { invoiceKey: key, reversedAt: null },
      select: { id: true, unitId: true },
    });
    if (!receipt) return;
    throw new ProblemException('stock.receipt_duplicate', {
      ...(hasAt(auth.grants, receipt.unitId, 'stock.read') ? { existingId: receipt.id } : {}),
    });
  }

  private async assertNotOpen(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId: string,
    key: string,
  ): Promise<void> {
    const draft = await tx.stockReceiptDraft.findFirst({
      where: { unitId, invoiceKey: key },
      select: { id: true, unitId: true, createdBy: true },
    });
    if (!draft) return;
    throw new ProblemException('stock.receipt_draft_exists', {
      ...(this.canResume(auth, draft) ? { existingId: draft.id } : {}),
    });
  }

  private headerColumns(header: ReturnType<typeof receiptDraftHeader>, pendingCount: number) {
    return {
      invoiceKey: header.invoiceKey,
      invoiceNumber: header.invoiceNumber,
      issuerCnpj: header.issuerCnpj,
      issuedOn: header.issuedOn === null ? null : dateColumn(header.issuedOn),
      invoiceTotal: header.total,
      itemCount: header.itemCount,
      pendingCount: Math.min(pendingCount, header.itemCount),
    };
  }

  // ================================================================ leitura

  private async view(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<StockReceiptDraft> {
    const row = await this.resumable(tx, auth, id);
    const content = await tx.stockReceiptDraft.findUniqueOrThrow({
      where: { id },
      select: { source: true, form: true, fromXml: true },
    });
    const [summary] = await this.summaries(tx, auth, [row]);
    return {
      ...summary!,
      fromXml: content.fromXml,
      source: content.source as unknown as NfeDraft | null,
      form: content.form as unknown as StockReceiptDraftForm,
    };
  }

  private async summaries(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    rows: readonly SummaryRow[],
  ): Promise<StockReceiptDraftSummary[]> {
    if (rows.length === 0) return [];
    const cnpjs = [...new Set(rows.flatMap((r) => (r.issuerCnpj === null ? [] : [r.issuerCnpj])))];
    const suppliers = cnpjs.length
      ? await tx.supplier.findMany({
          where: { cnpj: { in: cnpjs } },
          select: { cnpj: true, corporateName: true, tradeName: true },
        })
      : [];
    const supplierOf = new Map(suppliers.map((s) => [s.cnpj, s.tradeName ?? s.corporateName]));
    const names = await userNames(
      tx,
      rows.flatMap((r) => [r.createdBy, r.updatedBy]),
    );
    return rows.map((r) => {
      const seesTotal = r.createdBy === auth.user.id || hasAt(auth.grants, r.unitId, 'stock.costs.read');
      return {
        id: r.id,
        unitId: r.unitId,
        invoiceNumber: r.invoiceNumber,
        supplierName: (r.issuerCnpj === null ? undefined : supplierOf.get(r.issuerCnpj)) ?? r.issuerName,
        issuerCnpj: r.issuerCnpj,
        issuedOn: dateOrNull(r.issuedOn),
        total: seesTotal ? (r.invoiceTotal?.toFixed(2) ?? null) : null,
        itemCount: r.itemCount,
        pendingCount: r.pendingCount,
        canResume: this.canResume(auth, r),
        started: stampOf(names, r.createdAt, r.createdBy)!,
        updated: stampOf(names, r.updatedAt, r.updatedBy)!,
        version: r.version,
      };
    });
  }

  private record(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    action: 'stock.receipt_draft_started' | 'stock.receipt_draft_discarded',
    draft: { id: string; unitId: string; invoiceNumber: number | null; itemCount: number },
  ): Promise<void> {
    return this.audit.record(
      {
        ...actorOf(auth, client),
        unitId: draft.unitId,
        unitName: unitOf(auth, draft.unitId)?.name ?? '',
        action,
        entityType: 'stock_receipt_draft',
        entityId: draft.id,
        entityLabel: draft.invoiceNumber === null ? 'Nota sem número' : `NF ${String(draft.invoiceNumber)}`,
        changes: { invoiceNumber: draft.invoiceNumber, itemCount: draft.itemCount },
      },
      tx,
    );
  }
}
