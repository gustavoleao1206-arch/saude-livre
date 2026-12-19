import { randomUUIDv7 } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  isEvaluatedBlockOrigin,
  ticksToUnitPrice,
  unitPriceToTicks,
  type StockBlock,
  type StockBlockCreateRequest,
  type StockBlockListQueryParsed,
  type StockBlockOrigin,
  type StockBlockPage,
  STOCK_BLOCK_RELEASE_PERMISSION,
  STOCK_LOSS_AUTO_LIMIT_DOSES,
  type StockLossCreateRequest,
  type StockLossReason,
  type StockQuarantineReason,
  type StockLossResult,
  type StockRecall,
  type StockRecallCreateRequest,
  type StockRecallListQueryParsed,
  type StockRecallPage,
  type StockRequest,
  type StockRequestKind,
  type StockRequestListQueryParsed,
  type StockRequestPage,
  type StockRequestStatus,
} from '@sl/contracts';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import type {
  StockOpeningRequestSchema,
  StockPendingCompletionRequestSchema,
  StockSupplierReturnRequestSchema,
  StockBlockReleaseRequestSchema,
} from '@sl/contracts';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { isUniqueViolation } from '../../core/db/db-errors.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { CursorCodec, pageFrom } from '../../core/pagination/cursor.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { cancelReceiptPayables, flagSupplierReturn } from '../finance/receipt-payables.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { hasAt, unitsWith } from '../purchases/purchase-rules.js';
import { releaseForBlock, reReserve } from '../appointments/reservations.js';
import { closeVialByLoss, vialForLoss } from './open-vials.js';
import { CONSUMABLE_REF_SELECT, toConsumableRef } from './consumable-stock.service.js';
import { assertConsumablesReversible, reverseReceiptConsumables } from './receipt-consumables.js';
import { ReceiptsService } from './receipts.service.js';
import {
  activeRecallOf,
  byLotThenUnit,
  holdForRecall,
  lockBlockCommitted,
  lockLotNumber,
  lockStockCosts,
  moveToNewBlock,
  postStock,
} from './stock-ledger.js';
import { mayDecideOwnRequest, ONBOARDING_SELF_DECISION_KINDS, soleApproverUnits } from './stock-onboarding.js';
import { lockPendingItem } from './stock-pending-rules.js';
import { requireUnit } from './stock-reads.service.js';
import { dateColumn, dateOf, LOT_SELECT, stampOf, todayIn, toLotRef, unitOf, userNames } from './stock-views.js';

type OpeningInput = z.output<typeof StockOpeningRequestSchema>;
type CompletionInput = z.output<typeof StockPendingCompletionRequestSchema>;
type ReturnInput = z.output<typeof StockSupplierReturnRequestSchema>;
type ReleaseInput = z.output<typeof StockBlockReleaseRequestSchema>;

/** Linha guardada em `stock_requests.lines` (validada aqui; o banco só confere que é uma lista). */
interface RequestLine {
  lotId: string | null;
  productId: string;
  lotNumber: string;
  expiresOn: string;
  manufacturedOn?: string | null;
  doses: number;
  blockId: string | null;
  unitCostPerDose?: string | null;
  // Cadastro pendente. O valor documentado pertence apenas às doses desta linha.
  costReference?: string;
  expectedDosesRemaining?: number;
  expectedMovementCount?: number;
}

/**
 * (0.57.0, ADR-0045) Linha com cadastro pendente guardada em `stock_requests.pending_lines` (saldo inicial): a vacina
 * (com o nome do momento), a descrição de origem e o código antigo; lote e validade só quando se sabem.
 */
interface PendingRequestLine {
  vaccineId: string;
  vaccineName: string;
  sourceDescription: string;
  legacyCode: string | null;
  lotNumber: string | null;
  expiresOn: string | null;
  doses: number;
  unitCostPerDose: string | null;
}

/** O pedido como `execute` e `requestView` o leem (a linha inteira do banco serve). */
interface RequestRow {
  id: string;
  kind: string;
  status: string;
  unitId: string;
  reason: string;
  lossReason: string | null;
  receiptId: string | null;
  supplierId?: string | null;
  returnInvoiceKey: string | null;
  lotId: string | null;
  newExpiresOn: Date | null;
  lines: unknown;
  pendingLines: unknown;
  pendingItemId: string | null;
  requestedAt: Date;
  requestedBy: string;
  decidedAt: Date | null;
  decidedBy: string | null;
  decisionReason: string | null;
}

/** O bloqueio de quem completa um cadastro pendente com validade que já passou (a mesma regra da rotina do vencido). */
const PENDING_EXPIRED_REASON =
  'Validade vencida ao completar o cadastro pendente: bloqueado até o registro da perda e do descarte';

const pendingLinesOf = (value: unknown): PendingRequestLine[] =>
  Array.isArray(value) ? (value as PendingRequestLine[]) : [];

const fieldError = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

/**
 * Operações do estoque com controle duplo e as saídas sem aplicação (M04 2.4.6, 2.4.8, 2.4.9, 2.4.14):
 * pedidos de estorno, devolução, saldo inicial, correção de validade e perda acima do limite (decide
 * outra pessoa com `stock.adjust`); perdas; bloqueios identificados; recolhimentos de rede.
 */
@Injectable()
export class StockOpsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly cursors: CursorCodec,
    private readonly clock: ClockService,
    private readonly receipts: ReceiptsService,
  ) {}

  // ================================================================ pedidos (controle duplo)

  async requestReversal(
    auth: RequestAuth,
    client: ClientInfo,
    receiptId: string,
    reason: string,
  ): Promise<StockRequest> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM stock_receipts WHERE id = ${receiptId}::uuid FOR UPDATE`;
      const receipt = await tx.stockReceipt.findUnique({
        where: { id: receiptId },
        select: {
          id: true,
          unitId: true,
          reversedAt: true,
          items: {
            select: { productId: true, lots: { select: { lotId: true, doses: true, lot: { select: LOT_SELECT } } } },
          },
        },
      });
      if (!receipt || !hasAt(auth.grants, receipt.unitId, 'stock.read'))
        throw new ProblemException('resource.not_found');
      if (!hasAt(auth.grants, receipt.unitId, 'stock.receive')) throw new ProblemException('access.forbidden');
      if (receipt.reversedAt)
        throw new ProblemException('stock.receipt_not_reversible', { detail: 'O recebimento já foi estornado.' });
      const lines: RequestLine[] = receipt.items.flatMap((item) =>
        item.lots.map((l) => ({
          lotId: l.lotId,
          productId: item.productId,
          lotNumber: l.lot.lotNumber,
          expiresOn: dateOf(l.lot.expiresOn),
          doses: l.doses,
          blockId: null,
        })),
      );
      await this.assertReversible(tx, auth, receipt.unitId, receipt.id, lines);
      try {
        return await this.createRequest(tx, auth, client, receipt.unitId, 'receipt_reversal', lines, reason, {
          receiptId: receipt.id,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ProblemException('stock.receipt_not_reversible', {
            detail: 'Já há um pedido de estorno pendente.',
          });
        }
        throw error;
      }
    });
  }

  async requestReturn(auth: RequestAuth, client: ClientInfo, input: ReturnInput): Promise<StockRequest> {
    const unit = requireUnit(auth, input.unitId, 'stock.receive', 'devolver ao fornecedor');
    return this.db.run(async (tx) => {
      const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true } });
      if (!supplier) throw fieldError('supplierId', 'Selecione um fornecedor cadastrado');
      if (input.receiptId) {
        const r = await tx.stockReceipt.findUnique({
          where: { id: input.receiptId },
          select: { unitId: true, supplierId: true },
        });
        if (!r || r.unitId !== unit.id || r.supplierId !== supplier.id) {
          throw fieldError('receiptId', 'Escolha um recebimento deste fornecedor nesta unidade');
        }
      }
      const lines = await this.linesFromLots(tx, auth.session.tenantId, unit.id, input.lines, 'lines');
      return this.createRequest(tx, auth, client, unit.id, 'supplier_return', lines, input.reason, {
        supplierId: supplier.id,
        receiptId: input.receiptId,
        returnInvoiceKey: input.returnInvoiceKey,
      });
    });
  }

  async requestOpening(auth: RequestAuth, client: ClientInfo, input: OpeningInput): Promise<StockRequest> {
    const unit = requireUnit(auth, input.unitId, 'stock.receive', 'lançar saldo inicial');
    return this.db.run(async (tx) => {
      const products = await tx.vaccineProduct.findMany({
        where: { id: { in: input.lines.map((l) => l.productId) } },
        select: { id: true },
      });
      const known = new Set(products.map((p) => p.id));
      const lines: RequestLine[] = [];
      for (const [i, l] of input.lines.entries()) {
        if (!known.has(l.productId))
          throw fieldError(`lines.${String(i)}.productId`, 'Selecione uma apresentação cadastrada');
        const lot = await this.existingLot(tx, auth.session.tenantId, l, `lines.${String(i)}.expiresOn`);
        lines.push({
          lotId: lot?.id ?? null,
          productId: l.productId,
          lotNumber: l.lotNumber,
          expiresOn: l.expiresOn,
          manufacturedOn: l.manufacturedOn,
          doses: l.doses,
          blockId: null,
          unitCostPerDose: l.unitCostPerDose,
        });
      }
      const pendingLines = await this.pendingOpeningLines(tx, input.pendingLines);
      // Os dados primeiro, a situação da unidade depois (decisão 17).
      await this.assertOpeningAllowed(tx, unit.id);
      return this.createRequest(tx, auth, client, unit.id, 'opening', lines, input.reason, { pendingLines });
    });
  }

  /**
   * (0.57.0, ADR-0045) Pede o lote real de parte ou de todas as doses de um cadastro pendente; outra pessoa com
   * `stock.adjust` aprova (como o saldo inicial). A apresentação é da mesma vacina; o que sobrar continua pendente.
   */
  async requestPendingCompletion(
    auth: RequestAuth,
    client: ClientInfo,
    itemId: string,
    input: CompletionInput,
  ): Promise<StockRequest> {
    return this.db.run(async (tx) => {
      await lockPendingItem(tx, auth.session.tenantId, itemId);
      const item = await tx.stockPendingItem.findUnique({
        where: { id: itemId },
        select: { id: true, unitId: true, vaccineId: true, dosesRemaining: true, unitCostPerDose: true },
      });
      if (!item || !hasAt(auth.grants, item.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      if (!hasAt(auth.grants, item.unitId, 'stock.receive')) throw new ProblemException('access.forbidden');
      if (item.dosesRemaining === 0) throw new ProblemException('stock.pending_item_closed');
      const open = await tx.stockRequest.findFirst({
        where: { kind: 'pending_completion', status: 'pending', pendingItemId: item.id },
        select: { id: true },
      });
      if (open) throw new ProblemException('stock.pending_completion_open');
      const total = input.lines.reduce((sum, l) => sum + l.doses, 0);
      if (total > item.dosesRemaining) {
        throw new ProblemException('stock.pending_doses_exceeded', {
          errors: [{ path: 'lines', message: `Restam ${String(item.dosesRemaining)} doses com cadastro pendente.` }],
        });
      }
      const movementCount = await tx.stockPendingMovement.count({ where: { pendingItemId: item.id } });
      if (
        (input.expectedDosesRemaining !== undefined && input.expectedDosesRemaining !== item.dosesRemaining) ||
        (input.expectedMovementCount !== undefined && input.expectedMovementCount !== movementCount)
      )
        throw new ProblemException('resource.version_conflict');
      if (input.lines.some((l) => l.documentedCost) && !hasAt(auth.grants, item.unitId, 'stock.costs.read'))
        throw new ProblemException('access.forbidden');
      const lots = await tx.stockLot.findMany({
        where: { OR: input.lines.map(({ productId, lotNumber }) => ({ productId, lotNumber })) },
        select: { id: true, productId: true, lotNumber: true, expiresOn: true },
      });
      const products = await tx.vaccineProduct.findMany({
        where: { id: { in: input.lines.map((l) => l.productId) } },
        select: { id: true, vaccineId: true },
      });
      const vaccineOf = new Map(products.map((p) => [p.id, p.vaccineId]));
      const cost = item.unitCostPerDose ? item.unitCostPerDose.toFixed(4) : null;
      const lines: RequestLine[] = [];
      for (const [i, l] of input.lines.entries()) {
        const vaccineId = vaccineOf.get(l.productId);
        if (!vaccineId) throw fieldError(`lines.${String(i)}.productId`, 'Selecione uma apresentação cadastrada');
        if (vaccineId !== item.vaccineId)
          throw fieldError(
            `lines.${String(i)}.productId`,
            'Escolha uma apresentação da mesma vacina do cadastro pendente',
          );
        const lot = lots.find((v) => v.productId === l.productId && v.lotNumber === l.lotNumber);
        if (lot && dateOf(lot.expiresOn) !== l.expiresOn)
          throw new ProblemException('stock.lot_mismatch', {
            errors: [
              {
                path: `lines.${String(i)}.expiresOn`,
                message: `Este lote já existe com validade ${dateOf(lot.expiresOn)}.`,
              },
            ],
          });
        // A apuração oficial é por lote em toda a rede. Um novo custo nunca deve reprecificar as outras unidades.
        if (l.documentedCost && (cost !== null || lot))
          throw fieldError(
            `lines.${String(i)}.documentedCost.unitCostPerDose`,
            cost !== null
              ? 'O custo da origem já está registrado.'
              : 'O lote já existe e segue a apuração da rede. Retire o custo e o documento desta linha.',
          );
        lines.push({
          lotId: lot?.id ?? null,
          productId: l.productId,
          lotNumber: l.lotNumber,
          expiresOn: l.expiresOn,
          manufacturedOn: l.manufacturedOn,
          doses: l.doses,
          blockId: null,
          // O custo do pendente entra na média do CNPJ com as doses dele (o mesmo caminho do saldo inicial, ADR-0053).
          unitCostPerDose: l.documentedCost
            ? ticksToUnitPrice(unitPriceToTicks(l.documentedCost.unitCostPerDose))
            : cost,
          ...(l.documentedCost ? { costReference: l.documentedCost.reference } : {}),
          expectedDosesRemaining: item.dosesRemaining,
          expectedMovementCount: movementCount,
        });
      }
      try {
        return await this.createRequest(tx, auth, client, item.unitId, 'pending_completion', lines, input.reason, {
          pendingItemId: item.id,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ProblemException('stock.pending_completion_open');
        throw error;
      }
    });
  }

  async requestExpiryCorrection(
    auth: RequestAuth,
    client: ClientInfo,
    lotId: string,
    input: { expiresOn: string; reason: string },
  ): Promise<StockRequest> {
    return this.db.run(async (tx) => {
      const lot = await tx.stockLot.findUnique({ where: { id: lotId }, select: LOT_SELECT });
      const unitIds = unitsWith(auth.grants, auth.units, 'stock.receive');
      if (!lot) throw new ProblemException('resource.not_found');
      const balance = await tx.stockBalance.findFirst({
        where: { lotId, unitId: { in: unitIds } },
        select: { unitId: true },
        orderBy: { onHand: 'desc' },
      });
      if (!balance) throw new ProblemException('resource.not_found');
      if (dateOf(lot.expiresOn) === input.expiresOn) throw fieldError('expiresOn', 'A validade informada é a atual');
      try {
        return await this.createRequest(
          tx,
          auth,
          client,
          balance.unitId,
          'lot_expiry_correction',
          [
            {
              lotId,
              productId: lot.product.id,
              lotNumber: lot.lotNumber,
              expiresOn: dateOf(lot.expiresOn),
              doses: 1,
              blockId: null,
            },
          ],
          input.reason,
          { lotId, newExpiresOn: input.expiresOn },
        );
      } catch (error) {
        if (isUniqueViolation(error))
          throw fieldError('expiresOn', 'Já há um pedido de correção pendente para este lote');
        throw error;
      }
    });
  }

  async listRequests(auth: RequestAuth, query: StockRequestListQueryParsed): Promise<StockRequestPage> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_requests', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.StockRequestWhereInput[] = [{ unitId: { in: readable } }];
      if (query.unitId) filters.push({ unitId: query.unitId });
      if (query.kind) filters.push({ kind: query.kind });
      if (query.status) filters.push({ status: query.status });
      if (query.awaitingMyDecision === 'true') {
        const adjustable = unitsWith(auth.grants, auth.units, 'stock.adjust');
        // Implantação (ADR-0045, adendo de 15/12): o administrador da rede, sozinho, decide o próprio saldo inicial.
        const alone = await soleApproverUnits(tx, auth, adjustable);
        filters.push({
          status: 'pending',
          unitId: { in: adjustable },
          OR: [
            { requestedBy: { not: auth.user.id } },
            ...(alone.length > 0 ? [{ kind: { in: [...ONBOARDING_SELF_DECISION_KINDS] }, unitId: { in: alone } }] : []),
          ],
        });
      }
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.stockRequest.findMany({
        where: { AND: filters },
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_requests', owner, { name: '', id: last.id }),
      );
      const items: StockRequest[] = [];
      for (const row of page.items) items.push(await this.requestView(tx, auth, row));
      return { items, nextCursor: page.nextCursor };
    });
  }

  async decide(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    decision: 'approved' | 'rejected',
    reason: string | null,
  ): Promise<StockRequest> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM stock_requests WHERE id = ${id}::uuid FOR UPDATE`;
      const req = await tx.stockRequest.findUnique({ where: { id } });
      if (!req || !hasAt(auth.grants, req.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      if (!hasAt(auth.grants, req.unitId, 'stock.adjust')) throw new ProblemException('access.forbidden');
      // Quem pediu não decide, salvo o saldo inicial na implantação (ADR-0045, adendo de 15/12; `stock-onboarding.ts`).
      const ownRequest = req.requestedBy === auth.user.id;
      if (ownRequest && !(await mayDecideOwnRequest(tx, auth, req))) throw new ProblemException('stock.self_approval');
      if (req.status !== 'pending') throw new ProblemException('stock.request_decided');
      const lines = req.lines as unknown as RequestLine[];
      const kind = req.kind as StockRequestKind;
      if (
        kind === 'pending_completion' &&
        lines.some((l) => l.costReference) &&
        !hasAt(auth.grants, req.unitId, 'stock.costs.read')
      )
        throw new ProblemException('access.forbidden');
      const expiry =
        kind === 'lot_expiry_correction' && req.lotId
          ? await tx.stockLot.findUnique({ where: { id: req.lotId }, select: { expiresOn: true } })
          : null;
      let expiredHold = false;
      if (decision === 'approved') await lockStockCosts(tx, [req.unitId]);
      if (decision === 'approved') await this.execute(tx, auth, req, kind, lines);
      else if (kind === 'loss') expiredHold = await this.releasePendingLoss(tx, auth, req.unitId, req.id, lines);
      await tx.stockRequest.update({
        where: { id },
        data: { status: decision, decidedAt: this.clock.now(), decidedBy: auth.user.id, decisionReason: reason },
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, req.unitId),
          action: decision === 'approved' ? 'stock.request_approved' : 'stock.request_rejected',
          entityType: 'stock_request',
          entityId: id,
          entityLabel: kind,
          changes: {
            kind,
            doses: lines.reduce((s, l) => s + l.doses, 0),
            reason,
            ...(ownRequest ? { selfApproval: 'implantacao' } : {}),
            ...(expiredHold ? { expiredHold } : {}),
            ...(pendingLinesOf(req.pendingLines).length > 0
              ? { pendingDoses: pendingLinesOf(req.pendingLines).reduce((s, l) => s + l.doses, 0) }
              : {}),
            ...(req.pendingItemId ? { pendingItemId: req.pendingItemId } : {}),
            // Correção de validade: o lote e a validade antes e depois (a mudança vale para a rede).
            ...(expiry && req.newExpiresOn
              ? {
                  lotId: req.lotId,
                  expiresOnBefore: dateOf(expiry.expiresOn),
                  expiresOnAfter: dateOf(req.newExpiresOn),
                }
              : {}),
          },
        },
        tx,
      );
      const fresh = await tx.stockRequest.findUniqueOrThrow({ where: { id } });
      return this.requestView(tx, auth, fresh);
    });
  }

  // ================================================================ perdas (2.4.8)

  async recordLoss(auth: RequestAuth, client: ClientInfo, input: StockLossCreateRequest): Promise<StockLossResult> {
    const unit = requireUnit(auth, input.unitId, 'stock.loss', 'registrar perdas');
    return this.db.run(async (tx) => {
      await lockStockCosts(tx, [unit.id]);
      return this.lossInTransaction(tx, auth, client, unit, input, { evaluation: false });
    });
  }

  /**
   * A perda dentro de uma transação aberta, que já tem a trava do custo do CNPJ (`lockStockCosts`): pela tela de perdas
   * ou (ADR-0045 etapa 4) pelo descarte da avaliação técnica, que já conferiu `stock.quality.release` e grava a avaliação
   * na mesma transação. O bloqueio de qualidade só se descarta pela avaliação.
   */
  async lossInTransaction(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unit: { id: string; name: string; timezone: string },
    input: StockLossCreateRequest,
    options: { evaluation: boolean },
  ): Promise<StockLossResult> {
    const reason = input.reason;
    {
      const lot = await tx.stockLot.findUnique({ where: { id: input.lotId }, select: LOT_SELECT });
      if (!lot) throw fieldError('lotId', 'Selecione um lote desta unidade');
      let block: { id: string; origin: string; dosesRemaining: number } | null = null;
      if (input.blockId) {
        block = await tx.stockBlock.findUnique({
          where: { id: input.blockId },
          select: { id: true, origin: true, dosesRemaining: true, unitId: true, lotId: true, endedAt: true },
        });
        const b = block as (typeof block & { unitId: string; lotId: string; endedAt: Date | null }) | null;
        if (!b || b.unitId !== unit.id || b.lotId !== lot.id || b.endedAt)
          throw fieldError('blockId', 'Escolha um bloqueio ativo deste lote');
        const origin = b.origin as StockBlockOrigin;
        // (ADR-0045 etapa 4) A quarentena e os bloqueios de temperatura terminam só pela avaliação técnica.
        if (isEvaluatedBlockOrigin(origin) && !options.evaluation)
          throw new ProblemException('stock.evaluation_required');
        // (ADR-0045 etapa 2) O vencido não se libera; descarta quem registra perdas (`stock.loss`, já conferida).
        if (origin !== 'expired') this.assertBlockPermission(auth, unit.id, origin);
        // As doses de um pedido pendente (perda ou devolução) sobre o mesmo bloqueio não entram em outra perda.
        const committed = await lockBlockCommitted(tx, auth.session.tenantId, b.id);
        if (input.doses > b.dosesRemaining - committed) throw new ProblemException('stock.insufficient_available');
      }
      const doses = input.doses;
      const now = this.clock.now();
      const today = todayIn(unit.timezone, now);
      const since = startOfDayIn(unit.timezone, today);
      // Duas perdas simultâneas do mesmo lote na unidade não leem a mesma soma do dia (cada uma
      // passaria no limite sozinha): a soma e o lançamento ficam sob uma trava por unidade × lote.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:stock-loss:${auth.session.tenantId}:${unit.id}:${lot.id}`}))`;
      // ADR-0038: o frasco multidose aberto que esta perda fecha (o informado ou, pelo motivo, o vencido mais antigo).
      const vialId = await vialForLoss(tx, {
        unitId: unit.id,
        lotId: lot.id,
        openVialId: input.openVialId ?? null,
        reason,
        now,
      });
      const [out] = await tx.$queryRaw<{ n: number }[]>`
        SELECT coalesce(-sum(on_hand_delta), 0)::int AS n FROM stock_movements
         WHERE unit_id = ${unit.id}::uuid AND lot_id = ${lot.id}::uuid AND recorded_at >= ${since}
           AND kind IN ('loss', 'reversal', 'return_to_supplier')`;
      const note = input.note ?? null;
      if ((out?.n ?? 0) + doses <= STOCK_LOSS_AUTO_LIMIT_DOSES) {
        const movementId = await postStock(tx, {
          unitId: unit.id,
          lotId: lot.id,
          kind: 'loss',
          onHand: -doses,
          blocked: block ? -doses : 0,
          blockId: block?.id ?? null,
          reason,
          note,
          recordedBy: auth.user.id,
        });
        if (vialId) {
          await closeVialByLoss(tx, { openVialId: vialId, movementId, requestId: null, userId: auth.user.id, now });
        }
        await this.audit.record(
          {
            ...actorOf(auth, client),
            unitId: unit.id,
            unitName: unit.name,
            action: block ? 'stock.block_discarded' : 'stock.loss_posted',
            entityType: 'stock_lot',
            entityId: lot.id,
            entityLabel: lot.lotNumber,
            changes: { lotId: lot.id, doses, reason, blockId: block?.id ?? null, openVialId: vialId },
          },
          tx,
        );
        return { outcome: 'posted', movementId, request: null };
      }
      // Acima do limite: pedido de perda com as doses bloqueadas até a decisão (2.4.8).
      // Ids gerados aqui: o pedido nasce com as linhas completas (o gatilho não deixa mudá-las depois) e o
      // bloqueio de perda pendente aponta o pedido (CHECK).
      const requestId = randomUUIDv7();
      const pendingBlockId = block ? null : randomUUIDv7();
      const line: RequestLine = {
        lotId: lot.id,
        productId: lot.product.id,
        lotNumber: lot.lotNumber,
        expiresOn: dateOf(lot.expiresOn),
        doses,
        blockId: block?.id ?? pendingBlockId,
      };
      const request = await tx.stockRequest.create({
        data: {
          id: requestId,
          tenantId: auth.session.tenantId,
          kind: 'loss',
          unitId: unit.id,
          reason: note ?? reason,
          lossReason: reason,
          lines: [line] as unknown as Prisma.InputJsonValue,
          requestedBy: auth.user.id,
        },
      });
      if (pendingBlockId) {
        const pending = await tx.stockBlock.create({
          data: {
            id: pendingBlockId,
            tenantId: auth.session.tenantId,
            scope: 'unit',
            unitId: unit.id,
            lotId: lot.id,
            origin: 'pending_loss',
            reason: 'Perda acima do limite aguardando aprovação',
            dosesInitial: doses,
            requestId: request.id,
            createdBy: auth.user.id,
          },
          select: { id: true },
        });
        await postStock(tx, {
          unitId: unit.id,
          lotId: lot.id,
          kind: 'block',
          blocked: doses,
          blockId: pending.id,
          reason: 'pending_loss',
          recordedBy: auth.user.id,
        });
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'stock.request_created',
          entityType: 'stock_request',
          entityId: request.id,
          entityLabel: 'loss',
          changes: { kind: 'loss', doses, lossReason: reason, reason: note, openVialId: vialId },
        },
        tx,
      );
      if (vialId) {
        await closeVialByLoss(tx, {
          openVialId: vialId,
          movementId: null,
          requestId: request.id,
          userId: auth.user.id,
          now,
        });
      }
      const fresh = await tx.stockRequest.findUniqueOrThrow({ where: { id: request.id } });
      return { outcome: 'pending_approval', movementId: null, request: await this.requestView(tx, auth, fresh) };
    }
  }

  // ================================================================ bloqueios (2.4.9)

  async listBlocks(auth: RequestAuth, query: StockBlockListQueryParsed): Promise<StockBlockPage> {
    const readable = unitsWith(auth.grants, auth.units, 'stock.read');
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_blocks', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.StockBlockWhereInput[] = [{ unitId: { in: readable } }];
      if (query.unitId) filters.push({ unitId: query.unitId });
      if (query.lotId) filters.push({ lotId: query.lotId });
      if (query.origin) filters.push({ origin: query.origin });
      if (query.active) filters.push(query.active === 'true' ? { endedAt: null } : { endedAt: { not: null } });
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.stockBlock.findMany({
        where: { AND: filters },
        select: BLOCK_SELECT,
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_blocks', owner, { name: '', id: last.id }),
      );
      const names = await userNames(
        tx,
        page.items.flatMap((b) => [b.createdBy, b.endedBy]),
      );
      const affected = await affectedCounts(
        tx,
        page.items.map((b) => b.id),
      );
      return {
        items: page.items.map((b) => this.blockView(auth, b, names, affected.get(b.id) ?? 0)),
        nextCursor: page.nextCursor,
      };
    });
  }

  async createBlock(auth: RequestAuth, client: ClientInfo, input: StockBlockCreateRequest): Promise<StockBlock> {
    const origin = input.origin ?? 'manual';
    // (ADR-0045 etapa 4) Bloquear é fácil: quem bloqueia (`stock.block`) põe em quarentena na hora; quem libera pela
    // qualidade também bloqueia. Liberar a quarentena e a excursão é só pela avaliação técnica.
    const unit =
      origin === 'manual' || !hasAt(auth.grants, input.unitId, 'stock.quality.release')
        ? requireUnit(auth, input.unitId, 'stock.block', 'bloquear doses')
        : requireUnit(auth, input.unitId, 'stock.quality.release', 'bloquear doses');
    const quarantineReason: StockQuarantineReason | null = origin === 'quarantine' ? input.quarantineReason! : null;
    return this.db.run(async (tx) => {
      const lot = await tx.stockLot.findUnique({ where: { id: input.lotId }, select: { id: true, lotNumber: true } });
      if (!lot) throw fieldError('lotId', 'Selecione um lote desta unidade');
      const equipmentId = input.equipmentId ?? null;
      const readingId = input.readingId ?? null;
      if (equipmentId) {
        const equipment = await tx.coldEquipment.findUnique({ where: { id: equipmentId }, select: { unitId: true } });
        if (!equipment || equipment.unitId !== unit.id)
          throw fieldError('equipmentId', 'Selecione um equipamento desta unidade');
      }
      if (readingId) {
        const reading = await tx.temperatureReading.findUnique({
          where: { id: readingId },
          select: { equipmentId: true },
        });
        if (!reading || reading.equipmentId !== equipmentId)
          throw fieldError('readingId', 'Selecione uma leitura deste equipamento');
      }
      // M07a (regra 7): o bloqueio prevalece sobre a reserva da agenda: libera as reservas que faltam para caber (a
      // `stock_post` confere de novo, sob a trava do saldo).
      const [balance] = await tx.$queryRaw<{ free: number; reserved: number }[]>`
        SELECT (on_hand - reserved - blocked)::int AS free, reserved FROM stock_balances
         WHERE unit_id = ${unit.id}::uuid AND lot_id = ${lot.id}::uuid`;
      const short = balance ? Math.min(balance.reserved, input.doses - balance.free) : 0;
      const releasedItems =
        short > 0
          ? await releaseForBlock(tx, {
              unitId: unit.id,
              lotId: lot.id,
              doses: short,
              recordedBy: auth.user.id,
              now: this.clock.now(),
            })
          : [];
      const block = await tx.stockBlock.create({
        data: {
          tenantId: auth.session.tenantId,
          scope: 'unit',
          unitId: unit.id,
          lotId: lot.id,
          origin,
          reason: input.reason,
          dosesInitial: input.doses,
          quarantineReason,
          equipmentId,
          readingId,
          createdBy: auth.user.id,
        },
        select: { id: true },
      });
      await postStock(tx, {
        unitId: unit.id,
        lotId: lot.id,
        kind: 'block',
        blocked: input.doses,
        blockId: block.id,
        reason: origin,
        note: input.reason,
        recordedBy: auth.user.id,
      });
      await recordAffectedItems(tx, auth.session.tenantId, block.id, releasedItems);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'stock.block_created',
          entityType: 'stock_block',
          entityId: block.id,
          entityLabel: lot.lotNumber,
          changes: { lotId: lot.id, doses: input.doses, origin, reason: input.reason },
        },
        tx,
      );
      await this.reReserveAfterBlock(tx, auth, client, unit.id, releasedItems, [lot.id]);
      return this.blockById(tx, auth, block.id);
    });
  }

  async releaseBlock(auth: RequestAuth, client: ClientInfo, id: string, input: ReleaseInput): Promise<StockBlock> {
    return this.db.run(async (tx) => {
      const block = await tx.stockBlock.findUnique({ where: { id }, select: BLOCK_SELECT });
      if (!block || !hasAt(auth.grants, block.unitId, 'stock.read')) throw new ProblemException('resource.not_found');
      this.assertBlockPermission(auth, block.unitId, block.origin as StockBlockOrigin);
      // (ADR-0045 etapa 4, seção 38) A quarentena e os bloqueios de temperatura voltam ao uso só pela avaliação técnica.
      if (isEvaluatedBlockOrigin(block.origin as StockBlockOrigin))
        throw new ProblemException('stock.evaluation_required');
      // As doses de um pedido pendente (perda ou devolução) sobre o bloqueio ficam nele até a decisão.
      const committed = await lockBlockCommitted(tx, auth.session.tenantId, block.id);
      if (block.endedAt || input.doses > block.dosesRemaining - committed)
        throw new ProblemException('stock.insufficient_available');
      // Lote em recolhimento ativo: nenhuma dose volta ao disponível (nem as do próprio recolhimento,
      // que saem quando ele termina); o descarte continua pela perda.
      // A trava do número do lote serializa com o registro de um recolhimento (ADR-0010).
      await lockLotNumber(tx, auth.session.tenantId, block.lot.lotNumber);
      if (await activeRecallOf(tx, block.lotId)) throw new ProblemException('stock.lot_recalled');
      await postStock(tx, {
        unitId: block.unitId,
        lotId: block.lotId,
        kind: 'unblock',
        blocked: -input.doses,
        blockId: block.id,
        reason: block.origin,
        note: input.note,
        recordedBy: auth.user.id,
      });
      await this.audit.record(
        {
          ...this.actorAt(auth, client, block.unitId),
          action: 'stock.block_released',
          entityType: 'stock_block',
          entityId: block.id,
          entityLabel: block.lot.lotNumber,
          changes: { lotId: block.lotId, doses: input.doses, origin: block.origin, reason: input.note },
        },
        tx,
      );
      return this.blockById(tx, auth, id);
    });
  }

  // ================================================================ recolhimentos (2.4.9, decisão 7)

  async listRecalls(auth: RequestAuth, query: StockRecallListQueryParsed): Promise<StockRecallPage> {
    const owner = { tenantId: auth.session.tenantId, userId: auth.user.id };
    const after = query.cursor ? this.cursors.decodeName('stock_recalls', owner, query.cursor) : null;
    return this.db.run(async (tx) => {
      const filters: Prisma.StockRecallWhereInput[] = [];
      if (query.active) filters.push({ active: query.active === 'true' });
      if (after) filters.push({ id: { lt: after.id } });
      const rows = await tx.stockRecall.findMany({
        where: { AND: filters },
        select: RECALL_SELECT,
        orderBy: [{ id: 'desc' }],
        take: query.limit + 1,
      });
      const page = pageFrom(rows, query.limit, (last) =>
        this.cursors.encodeName('stock_recalls', owner, { name: '', id: last.id }),
      );
      const names = await userNames(
        tx,
        page.items.flatMap((r) => [r.createdBy, r.endedBy]),
      );
      return { items: page.items.map((r) => recallView(r, names)), nextCursor: page.nextCursor };
    });
  }

  async createRecall(auth: RequestAuth, client: ClientInfo, input: StockRecallCreateRequest): Promise<StockRecall> {
    return this.db.run(async (tx) => {
      const vaccineId = input.vaccineId ?? null;
      const manufacturer = input.manufacturer ?? null;
      if (vaccineId) {
        const v = await tx.vaccine.findUnique({ where: { id: vaccineId }, select: { id: true } });
        if (!v) throw fieldError('vaccineId', 'Selecione uma vacina cadastrada');
      }
      await lockLotNumber(tx, auth.session.tenantId, input.lotNumber);
      let recall: { id: string };
      try {
        recall = await tx.stockRecall.create({
          data: {
            tenantId: auth.session.tenantId,
            vaccineId,
            manufacturer,
            lotNumber: input.lotNumber,
            reason: input.reason,
            createdBy: auth.user.id,
          },
          select: { id: true },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw fieldError('lotNumber', 'Já há um recolhimento ativo deste lote');
        throw error;
      }
      // Lotes atingidos: mesmo número, da vacina ou do fabricante (trava os lotes: lote → recolhimento → saldo).
      const lots = await tx.stockLot.findMany({
        where: {
          lotNumber: input.lotNumber,
          product: {
            OR: [
              ...(vaccineId ? [{ vaccineId }] : []),
              ...(manufacturer ? [{ manufacturer: { equals: manufacturer, mode: 'insensitive' as const } }] : []),
            ],
          },
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      for (const lot of lots) await tx.$queryRaw`SELECT id FROM stock_lots WHERE id = ${lot.id}::uuid FOR UPDATE`;
      const balances = await tx.stockBalance.findMany({
        where: { lotId: { in: lots.map((l) => l.id) } },
        select: { unitId: true, lotId: true, onHand: true, reserved: true, blocked: true },
      });
      let affected = 0;
      // M07a (regra 7): o recolhimento leva também as doses reservadas pela agenda (a reserva é liberada e a agenda
      // tenta outro lote depois de todos os bloqueios).
      const releasedItems: string[] = [];
      for (const b of [...balances].sort(byLotThenUnit)) {
        let reserved = b.reserved;
        let balanceItems: string[] = [];
        if (reserved > 0) {
          balanceItems = await releaseForBlock(tx, {
            unitId: b.unitId,
            lotId: b.lotId,
            doses: 'all',
            recordedBy: auth.user.id,
            now: this.clock.now(),
          });
          releasedItems.push(...balanceItems);
          reserved -= balanceItems.length;
        }
        const free = b.onHand - reserved - b.blocked;
        if (free <= 0) continue;
        const block = await tx.stockBlock.create({
          data: {
            tenantId: auth.session.tenantId,
            scope: 'network',
            unitId: b.unitId,
            lotId: b.lotId,
            origin: 'recall',
            reason: input.reason,
            dosesInitial: free,
            recallId: recall.id,
            createdBy: auth.user.id,
          },
          select: { id: true },
        });
        await postStock(tx, {
          unitId: b.unitId,
          lotId: b.lotId,
          kind: 'block',
          blocked: free,
          blockId: block.id,
          reason: 'recall',
          note: input.reason,
          recordedBy: auth.user.id,
        });
        // (ADR-0045 etapa 4) Os agendamentos que perderam a reserva, para o relatório do recolhimento.
        await recordAffectedItems(tx, auth.session.tenantId, block.id, balanceItems);
        affected += 1;
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'stock.recall_created',
          entityType: 'stock_recall',
          entityId: recall.id,
          entityLabel: input.lotNumber,
          changes: {
            vaccineId,
            manufacturer,
            lotNumber: input.lotNumber,
            reason: input.reason,
            affectedBalances: affected,
          },
        },
        tx,
      );
      await this.reReserveAfterBlock(
        tx,
        auth,
        client,
        null,
        releasedItems,
        lots.map((l) => l.id),
      );
      return this.recallById(tx, recall.id);
    });
  }

  async endRecall(auth: RequestAuth, client: ClientInfo, id: string, reason: string): Promise<StockRecall> {
    return this.db.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM stock_recalls WHERE id = ${id}::uuid FOR UPDATE`;
      const recall = await tx.stockRecall.findUnique({
        where: { id },
        select: { id: true, active: true, lotNumber: true },
      });
      if (!recall) throw new ProblemException('resource.not_found');
      if (!recall.active)
        throw new ProblemException('stock.request_decided', { detail: 'O recolhimento já foi encerrado.' });
      await tx.stockRecall.update({
        where: { id },
        data: { active: false, endedAt: this.clock.now(), endedBy: auth.user.id, endReason: reason },
      });
      // Libera as doses dos lotes ainda válidos; os vencidos continuam bloqueados para o descarte.
      const blocks = await tx.stockBlock.findMany({
        where: { recallId: id, endedAt: null },
        select: {
          id: true,
          unitId: true,
          lotId: true,
          receiptId: true,
          dosesRemaining: true,
          lot: { select: { expiresOn: true } },
        },
      });
      for (const b of [...blocks].sort(byLotThenUnit)) {
        const unit = unitOf(auth, b.unitId);
        const today = todayIn(unit?.timezone ?? 'America/Sao_Paulo', this.clock.now());
        if (dateOf(b.lot.expiresOn) < today) continue;
        await postStock(tx, {
          unitId: b.unitId,
          lotId: b.lotId,
          kind: 'unblock',
          blocked: -b.dosesRemaining,
          blockId: b.id,
          reason: 'recall',
          note: reason,
          recordedBy: auth.user.id,
        });
        // As doses só voltam ao disponível se nada mais as segura:
        // - outro recolhimento ativo do mesmo lote (por vacina e por fabricante) fica com elas;
        // - a entrada também chegou fora da faixa ou de fornecedor em quarentena: voltam a esse
        //   bloqueio de qualidade (quem libera é `stock.quality.release`).
        const other = await activeRecallOf(tx, b.lotId);
        const hold = { tenantId: auth.session.tenantId, unitId: b.unitId, lotId: b.lotId, doses: b.dosesRemaining };
        if (other) {
          // O vínculo com o recebimento segue junto: ao encerrar o outro, a qualidade ainda é conferida.
          await holdForRecall(tx, { ...hold, recall: other, recordedBy: auth.user.id, receiptId: b.receiptId });
          continue;
        }
        const receipt = b.receiptId
          ? await tx.stockReceipt.findUnique({
              where: { id: b.receiptId },
              select: { quarantine: true, arrivalOutOfRange: true },
            })
          : null;
        const quality = receipt?.arrivalOutOfRange ? 'arrival_temperature' : receipt?.quarantine ? 'quarantine' : null;
        if (quality) {
          const block = await tx.stockBlock.create({
            data: {
              tenantId: auth.session.tenantId,
              scope: 'unit',
              unitId: b.unitId,
              lotId: b.lotId,
              origin: quality,
              reason:
                quality === 'arrival_temperature'
                  ? 'Chegou fora da faixa de conservação'
                  : 'Fornecedor com licença sanitária vencida ou sem validade (quarentena)',
              dosesInitial: b.dosesRemaining,
              receiptId: b.receiptId,
              createdBy: auth.user.id,
            },
            select: { id: true },
          });
          await postStock(tx, {
            unitId: b.unitId,
            lotId: b.lotId,
            kind: 'block',
            blocked: b.dosesRemaining,
            blockId: block.id,
            reason: quality,
            note: reason,
            recordedBy: auth.user.id,
          });
        }
      }
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'stock.recall_ended',
          entityType: 'stock_recall',
          entityId: id,
          entityLabel: recall.lotNumber,
          changes: { lotNumber: recall.lotNumber, reason },
        },
        tx,
      );
      return this.recallById(tx, id);
    });
  }

  // ================================================================ execução dos pedidos aprovados

  /**
   * M07a (regra 7): depois do bloqueio ou do recolhimento, as doses da agenda que perderam a reserva tentam outro lote
   * pelo FEFO (que valha na data); as que não acham ficam sem reserva e entram no alerta da unidade.
   */
  private async reReserveAfterBlock(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string | null,
    itemIds: readonly string[],
    excludeLotIds: readonly string[],
  ): Promise<void> {
    if (itemIds.length === 0) return;
    const without = await reReserve(tx, {
      tenantId: auth.session.tenantId,
      itemIds,
      excludeLotIds,
      recordedBy: auth.user.id,
    });
    await this.audit.record(
      {
        ...actorOf(auth, client),
        ...(unitId ? { unitId } : {}),
        action: 'appointment.reservations_released',
        entityType: null,
        entityId: null,
        changes: { released: itemIds.length, reReserved: itemIds.length - without, withoutStock: without },
      },
      tx,
    );
  }

  private async execute(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    req: RequestRow,
    kind: StockRequestKind,
    lines: RequestLine[],
  ): Promise<void> {
    const me = auth.user.id;
    switch (kind) {
      case 'receipt_reversal': {
        await tx.$queryRaw`SELECT id FROM stock_receipts WHERE id = ${req.receiptId}::uuid FOR UPDATE`;
        const receipt = await tx.stockReceipt.findUniqueOrThrow({
          where: { id: req.receiptId! },
          select: { reversedAt: true },
        });
        if (receipt.reversedAt)
          throw new ProblemException('stock.receipt_not_reversible', { detail: 'O recebimento já foi estornado.' });
        const entries = await tx.stockMovement.findMany({
          where: { receiptId: req.receiptId!, kind: 'entry' },
          select: { id: true, unitId: true, lotId: true, onHandDelta: true },
        });
        const blocks = await tx.stockBlock.findMany({
          where: { receiptId: req.receiptId!, endedAt: null },
          select: { id: true, lotId: true, dosesRemaining: true },
        });
        for (const e of [...entries].sort(byLotThenUnit)) {
          const block = blocks.find((b) => b.lotId === e.lotId);
          const fromBlock = Math.min(block?.dosesRemaining ?? 0, e.onHandDelta);
          try {
            await postStock(tx, {
              unitId: e.unitId,
              lotId: e.lotId,
              kind: 'reversal',
              onHand: -e.onHandDelta,
              blocked: -fromBlock,
              blockId: fromBlock > 0 ? block!.id : null,
              receiptId: req.receiptId,
              requestId: req.id,
              reversesId: e.id,
              reason: req.reason,
              recordedBy: me,
            });
          } catch (error) {
            if (error instanceof ProblemException && error.code === 'stock.insufficient_available') {
              throw new ProblemException('stock.receipt_not_reversible');
            }
            throw error;
          }
          if (block && fromBlock > 0) block.dosesRemaining -= fromBlock;
        }
        // (ADR-0054 §11) Os insumos da nota saem junto, pelo custo que a entrada deixou na média.
        await reverseReceiptConsumables(tx, { receiptId: req.receiptId!, reason: req.reason, by: me });
        await tx.stockReceipt.update({
          where: { id: req.receiptId! },
          data: { reversedAt: this.clock.now(), reversedBy: me, reversalReason: req.reason, reversalRequestId: req.id },
        });
        // (4b) As contas a pagar da nota: as não pagas se cancelam; a paga ganha a marca (cobrar o fornecedor).
        await cancelReceiptPayables(tx, req.receiptId!, me, req.reason, this.clock.now());
        const orderIds = await tx.purchaseOrderItem.findMany({
          where: { receiptItems: { some: { receiptId: req.receiptId! } } },
          select: { orderId: true },
        });
        await this.receipts.refreshOrders(tx, [...new Set(orderIds.map((o) => o.orderId))].sort());
        return;
      }
      case 'supplier_return':
        for (const l of [...lines].sort((a, b) => (a.lotId ?? '').localeCompare(b.lotId ?? ''))) {
          await postStock(tx, {
            unitId: req.unitId,
            lotId: l.lotId!,
            kind: 'return_to_supplier',
            onHand: -l.doses,
            blocked: l.blockId ? -l.doses : 0,
            blockId: l.blockId,
            requestId: req.id,
            reason: req.reason,
            recordedBy: me,
          });
        }
        // (4b) Marca as contas a pagar das notas dos lotes devolvidos para o Financeiro (N8).
        await flagSupplierReturn(
          tx,
          lines.flatMap((l) => (l.lotId ? [l.lotId] : [])),
        );
        return;
      case 'loss':
        for (const l of lines) {
          await postStock(tx, {
            unitId: req.unitId,
            lotId: l.lotId!,
            kind: 'loss',
            onHand: -l.doses,
            blocked: l.blockId ? -l.doses : 0,
            blockId: l.blockId,
            requestId: req.id,
            reason: req.lossReason ?? 'other',
            note: req.reason,
            recordedBy: me,
          });
        }
        return;
      case 'opening': {
        // Um movimento pode ter entrado entre o pedido e a aprovação (decisão 17).
        await this.assertOpeningAllowed(tx, req.unitId);
        for (const l of lines) await this.postOpeningLine(tx, auth, req, l, null);
        // (0.57.0) As linhas com cadastro pendente: um registro por linha, com as doses pelo razão do pendente (não são
        // lote; não fecham a implantação, que só olha `stock_movements`).
        for (const p of pendingLinesOf(req.pendingLines)) {
          const item = await tx.stockPendingItem.create({
            data: {
              tenantId: auth.session.tenantId,
              unitId: req.unitId,
              vaccineId: p.vaccineId,
              sourceDescription: p.sourceDescription,
              legacyCode: p.legacyCode,
              lotNumber: p.lotNumber,
              expiresOn: p.expiresOn ? dateColumn(p.expiresOn) : null,
              unitCostPerDose: p.unitCostPerDose,
              dosesInitial: p.doses,
              openingRequestId: req.id,
              createdBy: me,
            },
            select: { id: true },
          });
          await tx.stockPendingMovement.create({
            data: {
              tenantId: auth.session.tenantId,
              pendingItemId: item.id,
              unitId: req.unitId,
              kind: 'opening',
              dosesDelta: p.doses,
              requestId: req.id,
              recordedBy: me,
            },
          });
        }
        return;
      }
      case 'pending_completion': {
        // (0.57.0) As doses passam do cadastro pendente para o lote real: entrada `opening` no razão do estoque (com o
        // pedido) e saída `completion` no razão do pendente, na mesma transação.
        const itemId = req.pendingItemId!;
        await lockPendingItem(tx, auth.session.tenantId, itemId);
        const item = await tx.stockPendingItem.findUnique({
          where: { id: itemId },
          select: { unitId: true, vaccineId: true, dosesRemaining: true },
        });
        if (!item || item.unitId !== req.unitId) throw new ProblemException('resource.not_found');
        if (item.dosesRemaining === 0) throw new ProblemException('stock.pending_item_closed');
        if (lines.reduce((sum, l) => sum + l.doses, 0) > item.dosesRemaining)
          throw new ProblemException('stock.pending_doses_exceeded');
        // Pedidos anteriores a esta versão não trazem a fotografia do razão.
        const snapshot = lines[0]!;
        if (
          (snapshot.expectedDosesRemaining !== undefined && snapshot.expectedDosesRemaining !== item.dosesRemaining) ||
          (snapshot.expectedMovementCount !== undefined &&
            snapshot.expectedMovementCount !==
              (await tx.stockPendingMovement.count({ where: { pendingItemId: itemId } })))
        )
          throw new ProblemException('resource.version_conflict');
        const productIds = [...new Set(lines.map((l) => l.productId))];
        const validProducts = await tx.vaccineProduct.count({
          where: { id: { in: productIds }, vaccineId: item.vaccineId },
        });
        if (validProducts !== productIds.length) throw new ProblemException('stock.lot_mismatch');
        const unit = await tx.unit.findUniqueOrThrow({ where: { id: req.unitId }, select: { timezone: true } });
        const today = todayIn(unit.timezone, this.clock.now());
        // Ordem estável das travas quando duas origens usam os mesmos lotes em ordem inversa.
        for (const l of [...lines].sort((a, b) => a.lotNumber.localeCompare(b.lotNumber))) {
          const lotId = await this.postOpeningLine(tx, auth, req, l, today);
          await tx.stockPendingMovement.create({
            data: {
              tenantId: auth.session.tenantId,
              pendingItemId: itemId,
              unitId: req.unitId,
              kind: 'completion',
              dosesDelta: -l.doses,
              requestId: req.id,
              lotId,
              recordedBy: me,
            },
          });
        }
        return;
      }
      case 'lot_expiry_correction': {
        await tx.$queryRaw`SELECT id FROM stock_lots WHERE id = ${req.lotId}::uuid FOR UPDATE`;
        // A validade é do LOTE, que vale para a rede inteira: lote em recolhimento não muda, e quem
        // aprova precisa poder aprovar ajustes em todas as unidades que têm saldo dele.
        if (await activeRecallOf(tx, req.lotId!)) throw new ProblemException('stock.lot_recalled');
        const holders = await tx.stockBalance.findMany({
          where: { lotId: req.lotId!, onHand: { gt: 0 } },
          select: { unitId: true },
        });
        if (holders.some((h) => !hasAt(auth.grants, h.unitId, 'stock.adjust'))) {
          throw new ProblemException('access.forbidden', {
            detail: 'O lote tem saldo em unidades em que você não aprova ajustes: a correção vale para a rede inteira.',
          });
        }
        await tx.stockLot.update({ where: { id: req.lotId! }, data: { expiresOn: req.newExpiresOn! } });
        return;
      }
    }
  }

  /**
   * Uma linha do saldo inicial (ou do cadastro pendente completado) entra no lote: o lote é achado ou criado sob a trava
   * do número; lote em recolhimento ativo entra bloqueado (2.4.9). Com `expiredOn` (o dia da unidade), a validade que
   * já passou entra bloqueada como vencida (0.57.0: só ao completar o pendente). Devolve o lote.
   */
  private async postOpeningLine(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    req: { id: string; unitId: string; reason: string },
    l: RequestLine,
    expiredOn: string | null,
  ): Promise<string> {
    const me = auth.user.id;
    await lockLotNumber(tx, auth.session.tenantId, l.lotNumber);
    let lotId = l.lotId;
    if (!lotId) {
      const existing = await tx.stockLot.findUnique({
        where: {
          tenantId_productId_lotNumber: {
            tenantId: auth.session.tenantId,
            productId: l.productId,
            lotNumber: l.lotNumber,
          },
        },
        select: { id: true, expiresOn: true },
      });
      if (existing && dateOf(existing.expiresOn) !== l.expiresOn) throw new ProblemException('stock.lot_mismatch');
      if (existing && l.costReference) throw new ProblemException('resource.version_conflict');
      lotId =
        existing?.id ??
        (
          await tx.stockLot.create({
            data: {
              tenantId: auth.session.tenantId,
              productId: l.productId,
              lotNumber: l.lotNumber,
              expiresOn: dateColumn(l.expiresOn),
              manufacturedOn: l.manufacturedOn ? dateColumn(l.manufacturedOn) : null,
              createdBy: me,
            },
            select: { id: true },
          })
        ).id;
    }
    const product = await tx.vaccineProduct.findUniqueOrThrow({
      where: { id: l.productId },
      select: { vaccineId: true, manufacturer: true },
    });
    const recall = await tx.stockRecall.findFirst({
      where: {
        active: true,
        lotNumber: l.lotNumber,
        OR: [{ vaccineId: product.vaccineId }, { manufacturer: { equals: product.manufacturer, mode: 'insensitive' } }],
      },
      select: { id: true, reason: true },
    });
    // O lote pode ter outra validade gravada (correção aprovada depois do pedido): vale a do lote.
    const lot = await tx.stockLot.findUniqueOrThrow({ where: { id: lotId }, select: { expiresOn: true } });
    const expired = expiredOn !== null && dateOf(lot.expiresOn) < expiredOn;
    const block =
      recall || expired
        ? await tx.stockBlock.create({
            data: {
              tenantId: auth.session.tenantId,
              scope: recall ? 'network' : 'unit',
              unitId: req.unitId,
              lotId,
              origin: recall ? 'recall' : 'expired',
              reason: recall ? recall.reason : PENDING_EXPIRED_REASON,
              dosesInitial: l.doses,
              recallId: recall?.id ?? null,
              createdBy: me,
            },
            select: { id: true },
          })
        : null;
    await postStock(tx, {
      unitId: req.unitId,
      lotId,
      kind: 'opening',
      onHand: l.doses,
      blocked: block ? l.doses : 0,
      blockId: block?.id ?? null,
      requestId: req.id,
      reason: req.reason,
      unitCost: l.unitCostPerDose || null,
      recordedBy: me,
    });
    return lotId;
  }

  /** O lote que já existe com a apresentação e o número; com outra validade, recusa (o lote é da rede). */
  private async existingLot(
    tx: TenantTransactionClient,
    tenantId: string,
    l: { productId: string; lotNumber: string; expiresOn: string },
    path: string,
  ): Promise<{ id: string } | null> {
    const lot = await tx.stockLot.findUnique({
      where: { tenantId_productId_lotNumber: { tenantId, productId: l.productId, lotNumber: l.lotNumber } },
      select: { id: true, expiresOn: true },
    });
    if (lot && dateOf(lot.expiresOn) !== l.expiresOn) {
      throw new ProblemException('stock.lot_mismatch', {
        errors: [{ path, message: `Este lote já existe com validade ${dateOf(lot.expiresOn)}.` }],
      });
    }
    return lot ? { id: lot.id } : null;
  }

  /**
   * (0.57.0) As linhas com cadastro pendente do saldo inicial: vacina ativa do catálogo, sem a mesma linha duas vezes
   * (vacina, descrição, código antigo e lote).
   */
  private async pendingOpeningLines(
    tx: TenantTransactionClient,
    input: OpeningInput['pendingLines'],
  ): Promise<PendingRequestLine[]> {
    if (input.length === 0) return [];
    const vaccines = await tx.vaccine.findMany({
      where: { id: { in: [...new Set(input.map((l) => l.vaccineId))] }, status: 'active' },
      select: { id: true, name: true },
    });
    const nameOf = new Map(vaccines.map((v) => [v.id, v.name]));
    const seen = new Set<string>();
    return input.map((l, i) => {
      const name = nameOf.get(l.vaccineId);
      if (!name) throw fieldError(`pendingLines.${String(i)}.vaccineId`, 'Selecione uma vacina ativa do catálogo');
      const key = [l.vaccineId, l.sourceDescription.toLowerCase(), l.legacyCode ?? '', l.lotNumber ?? ''].join('|');
      if (seen.has(key))
        throw fieldError(`pendingLines.${String(i)}.sourceDescription`, 'Esta linha pendente aparece duas vezes');
      seen.add(key);
      return {
        vaccineId: l.vaccineId,
        vaccineName: name,
        sourceDescription: l.sourceDescription,
        legacyCode: l.legacyCode,
        lotNumber: l.lotNumber,
        expiresOn: l.expiresOn,
        doses: l.doses,
        unitCostPerDose: l.unitCostPerDose,
      };
    });
  }

  /**
   * Decisão 17 (13/11/2026): o saldo inicial só vale na implantação, enquanto a unidade não tiver
   * movimento que não seja o próprio saldo inicial. Depois, as diferenças se corrigem pelo inventário.
   */
  private async assertOpeningAllowed(tx: TenantTransactionClient, unitId: string): Promise<void> {
    const moved = await tx.stockMovement.findFirst({
      where: { unitId, kind: { not: 'opening' } },
      select: { id: true },
    });
    if (moved) throw new ProblemException('stock.opening_closed');
  }

  /**
   * Rejeição de perda: as doses voltam ao disponível (o bloqueio de perda pendente termina). Erro 6 (ADR-0045 etapa 2):
   * lote vencido no dia da unidade (a mesma conta da `stock_post`) nunca volta ao disponível — as doses passam ao
   * bloqueio "vencido, aguardando descarte" (ou ao do recolhimento ativo) pela `stock_block_move`. Devolve se isso
   * aconteceu (vai para a auditoria).
   */
  private async releasePendingLoss(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId: string,
    requestId: string,
    lines: RequestLine[],
  ): Promise<boolean> {
    let expiredHold = false;
    for (const l of lines) {
      if (!l.blockId || !l.lotId) continue;
      const block = await tx.stockBlock.findUnique({
        where: { id: l.blockId },
        select: { origin: true, dosesRemaining: true },
      });
      if (!block || block.origin !== 'pending_loss' || block.dosesRemaining === 0) continue;
      const [lot] = await tx.$queryRaw<{ expired: boolean }[]>`
        SELECT l.expires_on < (now() AT TIME ZONE u.timezone)::date AS expired
          FROM stock_lots l, units u WHERE l.id = ${l.lotId}::uuid AND u.id = ${unitId}::uuid`;
      if (lot?.expired) {
        const recall = await activeRecallOf(tx, l.lotId);
        await moveToNewBlock(tx, {
          tenantId: auth.session.tenantId,
          unitId,
          lotId: l.lotId,
          fromBlockId: l.blockId,
          doses: block.dosesRemaining,
          origin: recall ? 'recall' : 'expired',
          reason: recall ? recall.reason : 'Lote vencido: a perda foi recusada; as doses aguardam o descarte',
          recallId: recall?.id ?? null,
          requestId,
          recordedBy: auth.user.id,
        });
        expiredHold = true;
        continue;
      }
      await postStock(tx, {
        unitId,
        lotId: l.lotId,
        kind: 'unblock',
        blocked: -block.dosesRemaining,
        blockId: l.blockId,
        reason: 'pending_loss',
        recordedBy: auth.user.id,
      });
      // Lote em recolhimento: as doses passam ao bloqueio do recolhimento, não ao disponível.
      const recall = await activeRecallOf(tx, l.lotId);
      if (recall) {
        await holdForRecall(tx, {
          tenantId: auth.session.tenantId,
          unitId,
          lotId: l.lotId,
          doses: block.dosesRemaining,
          recall,
          recordedBy: auth.user.id,
        });
      }
    }
    return expiredHold;
  }

  // ================================================================ apoio

  private async createRequest(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    kind: StockRequestKind,
    lines: RequestLine[],
    reason: string,
    extra: {
      receiptId?: string | null;
      supplierId?: string;
      returnInvoiceKey?: string;
      lotId?: string;
      newExpiresOn?: string;
      pendingLines?: PendingRequestLine[];
      pendingItemId?: string;
    },
  ): Promise<StockRequest> {
    const pendingLines = extra.pendingLines ?? [];
    const created = await tx.stockRequest.create({
      data: {
        tenantId: auth.session.tenantId,
        kind,
        unitId,
        reason,
        receiptId: extra.receiptId ?? null,
        supplierId: extra.supplierId ?? null,
        returnInvoiceKey: extra.returnInvoiceKey ?? null,
        lotId: extra.lotId ?? null,
        newExpiresOn: extra.newExpiresOn ? dateColumn(extra.newExpiresOn) : null,
        lines: lines as unknown as Prisma.InputJsonValue,
        pendingLines: pendingLines as unknown as Prisma.InputJsonValue,
        pendingItemId: extra.pendingItemId ?? null,
        requestedBy: auth.user.id,
      },
    });
    await this.audit.record(
      {
        ...this.actorAt(auth, client, unitId),
        action: 'stock.request_created',
        entityType: 'stock_request',
        entityId: created.id,
        entityLabel: kind,
        changes: {
          kind,
          doses: lines.reduce((s, l) => s + l.doses, 0),
          receiptId: extra.receiptId ?? null,
          reason,
          ...(pendingLines.length > 0
            ? { pendingLines: pendingLines.length, pendingDoses: pendingLines.reduce((s, l) => s + l.doses, 0) }
            : {}),
          ...(extra.pendingItemId ? { pendingItemId: extra.pendingItemId } : {}),
        },
      },
      tx,
    );
    return this.requestView(tx, auth, created);
  }

  /** Cada lote do recebimento ainda tem as doses que entraram (disponível + os bloqueios dele), e cada insumo, o saldo. */
  private async assertReversible(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unitId: string,
    receiptId: string,
    lines: RequestLine[],
  ) {
    for (const l of lines) {
      const balance = await tx.stockBalance.findUnique({
        where: { tenantId_unitId_lotId: { tenantId: auth.session.tenantId, unitId, lotId: l.lotId! } },
        select: { onHand: true, reserved: true, blocked: true },
      });
      const own = await tx.stockBlock.aggregate({
        _sum: { dosesRemaining: true },
        where: { receiptId, lotId: l.lotId!, endedAt: null },
      });
      const free = balance ? balance.onHand - balance.reserved - balance.blocked : 0;
      if (free + (own._sum.dosesRemaining ?? 0) < l.doses) throw new ProblemException('stock.receipt_not_reversible');
    }
    await assertConsumablesReversible(tx, unitId, receiptId);
  }

  /** Linhas de devolução: lote com saldo na unidade; do bloqueio indicado, ele precisa ser do lote. */
  private async linesFromLots(
    tx: TenantTransactionClient,
    tenantId: string,
    unitId: string,
    input: { lotId: string; doses: number; blockId?: string | null }[],
    path: string,
  ): Promise<RequestLine[]> {
    const out: RequestLine[] = [];
    for (const [i, l] of input.entries()) {
      const lot = await tx.stockLot.findUnique({ where: { id: l.lotId }, select: LOT_SELECT });
      if (!lot) throw fieldError(`${path}.${String(i)}.lotId`, 'Selecione um lote desta unidade');
      const blockId = l.blockId ?? null;
      if (blockId) {
        const b = await tx.stockBlock.findUnique({
          where: { id: blockId },
          select: { unitId: true, lotId: true, endedAt: true, dosesRemaining: true },
        });
        if (!b || b.unitId !== unitId || b.lotId !== lot.id || b.endedAt) {
          throw fieldError(`${path}.${String(i)}.blockId`, 'Escolha um bloqueio ativo deste lote');
        }
        // (ADR-0045 etapa 4) As doses já comprometidas com outro pedido pendente sobre o bloqueio não entram de novo.
        const committed = await lockBlockCommitted(tx, tenantId, blockId);
        if (l.doses > b.dosesRemaining - committed) throw new ProblemException('stock.insufficient_available');
      }
      out.push({
        lotId: lot.id,
        productId: lot.product.id,
        lotNumber: lot.lotNumber,
        expiresOn: dateOf(lot.expiresOn),
        doses: l.doses,
        blockId,
      });
    }
    return out;
  }

  private assertBlockPermission(auth: RequestAuth, unitId: string, origin: StockBlockOrigin): void {
    const code = STOCK_BLOCK_RELEASE_PERMISSION[origin];
    const ok =
      code !== null &&
      (code === 'stock.recall.manage'
        ? auth.grants.some((g) => g.unitId === null && g.permissions.includes(code))
        : hasAt(auth.grants, unitId, code));
    if (!ok) throw new ProblemException('stock.block_origin_forbidden');
  }

  private canRelease(auth: RequestAuth, unitId: string, origin: StockBlockOrigin): boolean {
    // (ADR-0045 etapa 2) O vencido só se descarta: pode quem registra perdas na unidade.
    if (origin === 'expired') return hasAt(auth.grants, unitId, 'stock.loss');
    try {
      this.assertBlockPermission(auth, unitId, origin);
      return true;
    } catch {
      return false;
    }
  }

  private blockView(
    auth: RequestAuth,
    b: Prisma.StockBlockGetPayload<{ select: typeof BLOCK_SELECT }>,
    names: ReadonlyMap<string, string>,
    affectedAppointments: number,
  ): StockBlock {
    const origin = b.origin as StockBlockOrigin;
    return {
      id: b.id,
      scope: b.scope as 'unit' | 'network',
      unitId: b.unitId,
      unitName: unitOf(auth, b.unitId)?.name ?? '',
      lot: toLotRef(b.lot),
      origin: b.origin as StockBlockOrigin,
      reason: b.reason,
      dosesInitial: b.dosesInitial,
      dosesRemaining: b.dosesRemaining,
      recallId: b.recallId,
      receiptId: b.receiptId,
      quarantineReason: (b.quarantineReason as StockQuarantineReason | null) ?? null,
      equipmentId: b.equipmentId,
      readingId: b.readingId,
      awaitingEvaluation: b.endedAt === null && b.dosesRemaining > 0 && isEvaluatedBlockOrigin(origin),
      affectedAppointments,
      created: stampOf(names, b.createdAt, b.createdBy)!,
      ended: stampOf(names, b.endedAt, b.endedBy),
      canRelease: b.endedAt === null && this.canRelease(auth, b.unitId, origin),
    };
  }

  private async blockById(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<StockBlock> {
    const b = await tx.stockBlock.findUniqueOrThrow({ where: { id }, select: BLOCK_SELECT });
    const affected = await affectedCounts(tx, [id]);
    return this.blockView(auth, b, await userNames(tx, [b.createdBy, b.endedBy]), affected.get(id) ?? 0);
  }

  /** O bloqueio na forma da API (o detalhe do ADR-0045 etapa 4 parte daqui). */
  async blockInTransaction(tx: TenantTransactionClient, auth: RequestAuth, id: string): Promise<StockBlock> {
    return this.blockById(tx, auth, id);
  }

  private async recallById(tx: TenantTransactionClient, id: string): Promise<StockRecall> {
    const r = await tx.stockRecall.findUniqueOrThrow({ where: { id }, select: RECALL_SELECT });
    return recallView(r, await userNames(tx, [r.createdBy, r.endedBy]));
  }

  private async requestView(tx: TenantTransactionClient, auth: RequestAuth, r: RequestRow): Promise<StockRequest> {
    const lines = r.lines as RequestLine[];
    const costVisible = hasAt(auth.grants, r.unitId, 'stock.costs.read');
    const lotIds = lines.map((l) => l.lotId).filter((v): v is string => v !== null);
    const lots = lotIds.length ? await tx.stockLot.findMany({ where: { id: { in: lotIds } }, select: LOT_SELECT }) : [];
    const lotOf = new Map(lots.map((l) => [l.id, l]));
    const names = await userNames(tx, [r.requestedBy, r.decidedBy]);
    const supplier = r.supplierId
      ? await tx.supplier.findUnique({
          where: { id: r.supplierId },
          select: { id: true, corporateName: true, tradeName: true, cnpj: true },
        })
      : null;
    // (0.57.0) As linhas pendentes do saldo inicial, com o registro criado na aprovação (na ordem das linhas: o id é
    // uuidv7, crescente na mesma transação), e o registro do pedido de completar.
    const pending = pendingLinesOf(r.pendingLines);
    const created =
      pending.length > 0 && r.status === 'approved'
        ? await tx.stockPendingItem.findMany({
            where: { openingRequestId: r.id },
            select: { id: true },
            orderBy: { id: 'asc' },
          })
        : [];
    // (ADR-0054 §11) Os insumos que saem junto com o estorno do recebimento.
    const consumables =
      r.kind === 'receipt_reversal' && r.receiptId
        ? await tx.consumableReceiptItem.findMany({
            where: { receiptId: r.receiptId, accepted: { gt: 0 } },
            select: { accepted: true, consumable: { select: CONSUMABLE_REF_SELECT } },
            orderBy: { id: 'asc' },
          })
        : [];
    const pendingItem = r.pendingItemId
      ? await tx.stockPendingItem.findUnique({
          where: { id: r.pendingItemId },
          select: { id: true, vaccineId: true, sourceDescription: true, legacyCode: true, dosesRemaining: true },
        })
      : null;
    const vaccine = pendingItem
      ? await tx.vaccine.findUnique({ where: { id: pendingItem.vaccineId }, select: { name: true } })
      : null;
    return {
      id: r.id,
      kind: r.kind as StockRequestKind,
      status: r.status as StockRequestStatus,
      unitId: r.unitId,
      unitName: unitOf(auth, r.unitId)?.name ?? '',
      lines: lines.map((l) => ({
        lot: l.lotId && lotOf.has(l.lotId) ? toLotRef(lotOf.get(l.lotId)!) : null,
        productId: l.productId,
        lotNumber: l.lotNumber,
        expiresOn: l.expiresOn,
        doses: l.doses,
        blockId: l.blockId,
        ...(costVisible && l.costReference && l.unitCostPerDose
          ? { documentedCost: { unitCostPerDose: l.unitCostPerDose, reference: l.costReference } }
          : {}),
      })),
      consumables: consumables.map((c) => ({ consumable: toConsumableRef(c.consumable), quantity: c.accepted })),
      reason: r.reason,
      lossReason: (r.lossReason as StockLossReason | null) ?? null,
      receiptId: r.receiptId,
      supplier: supplier
        ? { id: supplier.id, name: supplier.tradeName ?? supplier.corporateName, cnpj: supplier.cnpj }
        : null,
      returnInvoiceKey: r.returnInvoiceKey,
      newExpiresOn: r.newExpiresOn ? dateOf(r.newExpiresOn) : null,
      pendingLines: pending.map((p, i) => ({
        vaccine: { id: p.vaccineId, name: p.vaccineName },
        sourceDescription: p.sourceDescription,
        legacyCode: p.legacyCode,
        lotNumber: p.lotNumber,
        expiresOn: p.expiresOn,
        doses: p.doses,
        pendingItemId: created[i]?.id ?? null,
      })),
      pendingItem: pendingItem
        ? {
            id: pendingItem.id,
            vaccineName: vaccine?.name ?? '',
            sourceDescription: pendingItem.sourceDescription,
            legacyCode: pendingItem.legacyCode,
            dosesRemaining: pendingItem.dosesRemaining,
          }
        : null,
      requested: stampOf(names, r.requestedAt, r.requestedBy)!,
      decided: r.decidedAt ? { ...stampOf(names, r.decidedAt, r.decidedBy)!, reason: r.decisionReason ?? '' } : null,
      canDecide:
        r.status === 'pending' &&
        hasAt(auth.grants, r.unitId, 'stock.adjust') &&
        (costVisible || !lines.some((l) => l.costReference)) &&
        (r.requestedBy !== auth.user.id || (await mayDecideOwnRequest(tx, auth, r))),
    };
  }

  private actorAt(auth: RequestAuth, client: ClientInfo, unitId: string) {
    return { ...actorOf(auth, client), unitId, unitName: unitOf(auth, unitId)?.name ?? null };
  }
}

const BLOCK_SELECT = {
  id: true,
  scope: true,
  unitId: true,
  lotId: true,
  origin: true,
  reason: true,
  dosesInitial: true,
  dosesRemaining: true,
  recallId: true,
  receiptId: true,
  quarantineReason: true,
  equipmentId: true,
  readingId: true,
  createdAt: true,
  createdBy: true,
  endedAt: true,
  endedBy: true,
  lot: { select: LOT_SELECT },
} as const satisfies Prisma.StockBlockSelect;

/** (ADR-0045 etapa 4) Guarda os itens de agendamento cujas reservas o bloqueio liberou. */
export async function recordAffectedItems(
  tx: TenantTransactionClient,
  tenantId: string,
  blockId: string,
  itemIds: readonly string[],
): Promise<void> {
  if (itemIds.length === 0) return;
  await tx.stockBlockAppointmentItem.createMany({
    data: itemIds.map((itemId) => ({ tenantId, blockId, itemId })),
    skipDuplicates: true,
  });
}

/** Quantos agendamentos (distintos) cada bloqueio afetou. */
async function affectedCounts(tx: TenantTransactionClient, blockIds: readonly string[]): Promise<Map<string, number>> {
  if (blockIds.length === 0) return new Map();
  const rows = await tx.$queryRaw<{ blockId: string; n: number }[]>`
    SELECT b.block_id AS "blockId", count(DISTINCT i.appointment_id)::int AS n
      FROM stock_block_appointment_items b
      JOIN appointment_items i ON i.tenant_id = b.tenant_id AND i.id = b.item_id
     WHERE b.block_id = ANY(${[...blockIds]}::uuid[])
     GROUP BY b.block_id`;
  return new Map(rows.map((r) => [r.blockId, r.n]));
}

const RECALL_SELECT = {
  id: true,
  vaccineId: true,
  manufacturer: true,
  lotNumber: true,
  reason: true,
  active: true,
  createdAt: true,
  createdBy: true,
  endedAt: true,
  endedBy: true,
  endReason: true,
  vaccine: { select: { name: true } },
  _count: { select: { blocks: true } },
} as const satisfies Prisma.StockRecallSelect;

const recallView = (
  r: Prisma.StockRecallGetPayload<{ select: typeof RECALL_SELECT }>,
  names: ReadonlyMap<string, string>,
): StockRecall => ({
  id: r.id,
  vaccineId: r.vaccineId,
  vaccineName: r.vaccine?.name ?? null,
  manufacturer: r.manufacturer,
  lotNumber: r.lotNumber,
  reason: r.reason,
  active: r.active,
  affectedBalances: r._count.blocks,
  created: stampOf(names, r.createdAt, r.createdBy)!,
  ended: r.endedAt ? { ...stampOf(names, r.endedAt, r.endedBy)!, reason: r.endReason ?? '' } : null,
});

/** Início do dia (AAAA-MM-DD) no fuso, como instante UTC. */
function startOfDayIn(timezone: string, date: string): Date {
  const utc = new Date(`${date}T00:00:00Z`);
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longOffset' })
    .formatToParts(utc)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(offset ?? '');
  if (!m) return utc;
  return new Date(utc.getTime() - (Number(m[2]) * 60 + Number(m[3])) * (m[1] === '-' ? -1 : 1) * 60_000);
}
