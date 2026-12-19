import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type ProblemCode,
  type StockBalanceListQueryParsed,
  StockBalanceListQuerySchema,
  StockBalancePageSchema,
  type StockBlockCreateRequest,
  StockBlockCreateRequestSchema,
  type StockBlockListQueryParsed,
  StockBlockListQuerySchema,
  StockBlockPageSchema,
  StockBlockReleaseRequestSchema,
  StockBlockSchema,
  type StockLossCreateRequest,
  StockLossCreateRequestSchema,
  StockLossResultSchema,
  StockLotExpiryCorrectionRequestSchema,
  type StockMovementListQueryParsed,
  StockMovementListQuerySchema,
  StockMovementPageSchema,
  StockNetworkSummaryListSchema,
  StockOpeningRequestSchema,
  StockPendingCompletionRequestSchema,
  StockPendingItemDetailSchema,
  type StockPendingItemListQueryParsed,
  StockPendingItemListQuerySchema,
  StockPendingItemPageSchema,
  StockReceiptCreateRequestSchema,
  type StockReceiptCreateRequestParsed,
  type StockReceiptListQueryParsed,
  StockReceiptListQuerySchema,
  type StockReceiptOptionsQueryParsed,
  StockReceiptOptionsQuerySchema,
  StockReceiptOptionsSchema,
  StockReceiptPageSchema,
  StockReceiptReversalRequestSchema,
  StockReceiptSchema,
  type StockRecallCreateRequest,
  StockRecallCreateRequestSchema,
  StockRecallEndRequestSchema,
  type StockRecallListQueryParsed,
  StockRecallListQuerySchema,
  StockRecallPageSchema,
  StockRecallSchema,
  StockRequestDecisionRequestSchema,
  type StockRequestListQueryParsed,
  StockRequestListQuerySchema,
  StockRequestPageSchema,
  StockRequestRejectRequestSchema,
  StockRequestSchema,
  StockSummaryListSchema,
  StockSummaryQuerySchema,
  StockSupplierReturnRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { hasAt } from '../purchases/purchase-rules.js';
import { ReceiptsService } from './receipts.service.js';
import { StockOpsService } from './stock-ops.service.js';
import { StockPendingService } from './stock-pending.service.js';
import { requireUnit, StockReadsService } from './stock-reads.service.js';

export const LEDGER_PROBLEMS = [
  'stock.insufficient_available',
  'stock.lot_expired',
] as const satisfies readonly ProblemCode[];
const CREATE = { statusCode: 201, storeResponse: true, required: true } as const;

/**
 * Estoque de vacinas (M04, rotas 4.3; ADR-0010). As permissões valem na unidade do registro (o guard
 * confere na unidade da requisição; o serviço, na do recebimento, lote, pedido ou bloqueio).
 */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock', version: '1' })
@RequirePermission('stock.read')
export class StockController {
  constructor(
    private readonly reads: StockReadsService,
    private readonly receipts: ReceiptsService,
    private readonly ops: StockOpsService,
    private readonly idempotency: IdempotencyService,
    private readonly pending: StockPendingService,
  ) {}

  // ---------------------------------------------------------------- saldo e razão

  @Get('summary')
  @ApiOperation({ operationId: 'getStockSummary', summary: 'Resumo por vacina: saldo, próximo lote do FEFO e mínimo' })
  @ResponseSchema(StockSummaryListSchema, { description: 'Resumo por vacina' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  summary(@CurrentAuth() auth: RequestAuth, @Query({ schema: StockSummaryQuerySchema }) query: { unitId: string }) {
    return this.reads.summary(auth, query.unitId);
  }

  @Get('balances')
  @ApiOperation({ operationId: 'listStockBalances', summary: 'Saldo por lote na ordem FEFO' })
  @ResponseSchema(StockBalancePageSchema, { description: 'Página de saldos por lote' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  balances(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockBalanceListQuerySchema }) query: StockBalanceListQueryParsed,
  ) {
    return this.reads.balances(auth, query);
  }

  @Get('balances/network')
  @RequirePermission('stock.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'getStockNetworkSummary',
    summary: 'Consolidado da rede por vacina e unidade (só `stock.read` de rede)',
  })
  @ResponseSchema(StockNetworkSummaryListSchema, { description: 'Consolidado da rede' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  network(@CurrentAuth() auth: RequestAuth) {
    return this.reads.networkSummary(auth);
  }

  @Get('movements')
  @ApiOperation({ operationId: 'listStockMovements', summary: 'Livro-razão do estoque' })
  @ResponseSchema(StockMovementPageSchema, { description: 'Página de movimentos, do mais novo ao mais antigo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  movements(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockMovementListQuerySchema }) query: StockMovementListQueryParsed,
  ) {
    return this.reads.movements(auth, query);
  }

  // ---------------------------------------------------------------- recebimento

  @Get('receipts')
  @ApiOperation({ operationId: 'listStockReceipts', summary: 'Recebimentos' })
  @ResponseSchema(StockReceiptPageSchema, { description: 'Página de recebimentos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  listReceipts(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockReceiptListQuerySchema }) query: StockReceiptListQueryParsed,
  ) {
    return this.receipts.list(auth, query);
  }

  @Get('receipts/options')
  @RequirePermission('stock.receive')
  @ApiOperation({
    operationId: 'getStockReceiptOptions',
    summary: 'Fornecedor do emitente e itens de pedido a receber, para o formulário de recebimento',
  })
  @ResponseSchema(StockReceiptOptionsSchema, { description: 'Opções do recebimento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  receiptOptions(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockReceiptOptionsQuerySchema }) query: StockReceiptOptionsQueryParsed,
  ) {
    return this.receipts.options(auth, query);
  }

  @Get('receipts/:id')
  @ApiOperation({ operationId: 'getStockReceipt', summary: 'Detalhe do recebimento' })
  @ResponseSchema(StockReceiptSchema, { description: 'Recebimento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  receipt(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string) {
    return this.receipts.get(auth, id);
  }

  @Post('receipts')
  @RequirePermission('stock.receive')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createStockReceipt',
    summary: 'Recebe a NF-e: lotes, entradas (bloqueadas quando preciso) e recusas, numa transação',
  })
  @ResponseSchema(StockReceiptSchema, { status: HttpStatus.CREATED, description: 'Recebimento registrado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'supplier.inactive',
    'catalog.product_inactive',
    'purchase.over_received',
    'stock.receipt_duplicate',
    'stock.receipt_recipient_mismatch',
    'stock.receipt_issuer_mismatch',
    'stock.receipt_own_note',
    'stock.receipt_branch_reason_required',
    'stock.receipt_xml_mismatch',
    'consumable.inactive',
    'stock.invoice_total_mismatch',
    'stock.conversion_invalid',
    'stock.lot_mismatch',
    'stock.short_expiry_unconfirmed',
  )
  async createReceipt(
    @Body({ schema: StockReceiptCreateRequestSchema }) body: StockReceiptCreateRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    // A chave pode ter sido emitida antes de uma alteração nas concessões do usuário.
    requireUnit(auth, body.unitId, 'stock.receive', 'receber vacinas');
    const receipt = await this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.receipts.create(auth, meta.client, body),
    );
    return this.receipts.protect(auth, receipt);
  }

  // ---------------------------------------------------------------- pedidos com controle duplo

  @Post('receipts/:id/reversal')
  @RequirePermission('stock.receive')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'requestStockReceiptReversal',
    summary: 'Pede o estorno de um recebimento (outra pessoa aprova)',
  })
  @ResponseSchema(StockRequestSchema, { status: HttpStatus.CREATED, description: 'Pedido de estorno' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'conflict.idempotency', 'stock.receipt_not_reversible')
  reversal(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockReceiptReversalRequestSchema }) body: { reason: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.ops.requestReversal(auth, meta.client, id, body.reason),
    );
  }

  @Post('returns')
  @RequirePermission('stock.receive')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'requestStockSupplierReturn',
    summary: 'Pede a devolução ao fornecedor (outra pessoa aprova)',
  })
  @ResponseSchema(StockRequestSchema, { status: HttpStatus.CREATED, description: 'Pedido de devolução' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'stock.insufficient_available')
  returns(
    @Body({ schema: StockSupplierReturnRequestSchema }) body: z.output<typeof StockSupplierReturnRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.ops.requestReturn(auth, meta.client, body),
    );
  }

  @Post('openings')
  @RequirePermission('stock.receive')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'requestStockOpening', summary: 'Pede o saldo inicial (outra pessoa aprova)' })
  @ResponseSchema(StockRequestSchema, { status: HttpStatus.CREATED, description: 'Pedido de saldo inicial' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'stock.lot_mismatch', 'stock.opening_closed')
  openings(
    @Body({ schema: StockOpeningRequestSchema }) body: z.output<typeof StockOpeningRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.ops.requestOpening(auth, meta.client, body),
    );
  }

  // ---------------------------------------------------------------- cadastro pendente (0.57.0, ADR-0045)

  @Get('pending-items')
  @ApiOperation({
    operationId: 'listStockPendingItems',
    summary: 'Cadastro pendente do saldo inicial (doses sem apresentação, bloqueadas)',
  })
  @ResponseSchema(StockPendingItemPageSchema, { description: 'Página de cadastros pendentes' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  pendingItems(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockPendingItemListQuerySchema }) query: StockPendingItemListQueryParsed,
  ) {
    return this.pending.list(auth, query);
  }

  @Get('pending-items/:id')
  @ApiOperation({ operationId: 'getStockPendingItem', summary: 'Cadastro pendente com o livro-razão dele' })
  @ResponseSchema(StockPendingItemDetailSchema, { description: 'Cadastro pendente' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  pendingItem(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string) {
    return this.pending.get(auth, id);
  }

  @Post('pending-items/:id/completion')
  @RequirePermission('stock.receive')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'requestStockPendingCompletion',
    summary: 'Pede o lote real do cadastro pendente (outra pessoa aprova)',
  })
  @ResponseSchema(StockRequestSchema, { status: HttpStatus.CREATED, description: 'Pedido de completar o cadastro' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'conflict.idempotency',
    'stock.lot_mismatch',
    'resource.version_conflict',
    'stock.pending_item_closed',
    'stock.pending_doses_exceeded',
    'stock.pending_completion_open',
  )
  async pendingCompletion(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockPendingCompletionRequestSchema }) body: z.output<typeof StockPendingCompletionRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    const request = await this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.ops.requestPendingCompletion(auth, meta.client, id, body),
    );
    // Uma repetição pode devolver a resposta gravada antes de o perfil ou a unidade mudar.
    requireUnit(auth, request.unitId, 'stock.receive', 'receber vacinas');
    if (request.lines.some((l) => l.documentedCost) && !hasAt(auth.grants, request.unitId, 'stock.costs.read'))
      throw new ProblemException('access.forbidden');
    return request;
  }

  @Post('lots/:id/expiry-correction')
  @RequirePermission('stock.receive')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'requestStockLotExpiryCorrection', summary: 'Pede a correção da validade do lote' })
  @ResponseSchema(StockRequestSchema, { status: HttpStatus.CREATED, description: 'Pedido de correção' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'conflict.idempotency')
  expiry(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockLotExpiryCorrectionRequestSchema }) body: { expiresOn: string; reason: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.ops.requestExpiryCorrection(auth, meta.client, id, body),
    );
  }

  @Get('requests')
  @ApiOperation({ operationId: 'listStockRequests', summary: 'Pedidos do estoque (fila `awaitingMyDecision`)' })
  @ResponseSchema(StockRequestPageSchema, { description: 'Página de pedidos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  requests(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockRequestListQuerySchema }) query: StockRequestListQueryParsed,
  ) {
    return this.ops.listRequests(auth, query);
  }

  @Post('requests/:id/approve')
  @RequirePermission('stock.adjust')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'approveStockRequest', summary: 'Aprova o pedido (outra pessoa, `stock.adjust`)' })
  @ResponseSchema(StockRequestSchema, { description: 'Pedido aprovado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...LEDGER_PROBLEMS,
    'resource.not_found',
    'stock.self_approval',
    'stock.request_decided',
    'stock.receipt_not_reversible',
    'stock.lot_mismatch',
    'resource.version_conflict',
    'stock.pending_item_closed',
    'stock.pending_doses_exceeded',
  )
  approve(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockRequestDecisionRequestSchema }) body: { reason: string | null },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.ops.decide(auth, meta.client, id, 'approved', body.reason);
  }

  @Post('requests/:id/reject')
  @RequirePermission('stock.adjust')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'rejectStockRequest', summary: 'Rejeita o pedido (motivo)' })
  @ResponseSchema(StockRequestSchema, { description: 'Pedido rejeitado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...LEDGER_PROBLEMS,
    'resource.not_found',
    'stock.self_approval',
    'stock.request_decided',
  )
  reject(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockRequestRejectRequestSchema }) body: { reason: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.ops.decide(auth, meta.client, id, 'rejected', body.reason);
  }

  // ---------------------------------------------------------------- perdas, bloqueios e recolhimentos

  @Post('losses')
  @RequirePermission('stock.loss')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'recordStockLoss',
    summary: 'Registra a perda (acima de 10 doses no dia, vira pedido com as doses bloqueadas)',
  })
  @ResponseSchema(StockLossResultSchema, {
    status: HttpStatus.CREATED,
    description: 'Perda lançada ou pedido de perda',
  })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...LEDGER_PROBLEMS,
    'conflict.idempotency',
    'stock.block_origin_forbidden',
    // (ADR-0045 etapa 4) A quarentena e a temperatura se descartam pela avaliação técnica.
    'stock.evaluation_required',
  )
  losses(
    @Body({ schema: StockLossCreateRequestSchema }) body: StockLossCreateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.ops.recordLoss(auth, meta.client, body),
    );
  }

  @Get('blocks')
  @ApiOperation({ operationId: 'listStockBlocks', summary: 'Bloqueios identificados' })
  @ResponseSchema(StockBlockPageSchema, { description: 'Página de bloqueios' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  blocks(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockBlockListQuerySchema }) query: StockBlockListQueryParsed,
  ) {
    return this.ops.listBlocks(auth, query);
  }

  @Post('blocks')
  @RequirePermission(['stock.block', 'stock.quality.release'])
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createStockBlock', summary: 'Bloqueia doses (manual ou por excursão de temperatura)' })
  @ResponseSchema(StockBlockSchema, { status: HttpStatus.CREATED, description: 'Bloqueio criado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...LEDGER_PROBLEMS, 'conflict.idempotency')
  createBlock(
    @Body({ schema: StockBlockCreateRequestSchema }) body: StockBlockCreateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.ops.createBlock(auth, meta.client, body),
    );
  }

  @Post('blocks/:id/release')
  @RequirePermission(['stock.block', 'stock.quality.release', 'stock.recall.manage'])
  @HttpCode(HttpStatus.OK)
  // Liberação PARCIAL (doses) sem versão: uma repetição de rede liberaria duas vezes (revisão final).
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'releaseStockBlock', summary: 'Libera doses de um bloqueio (permissão da origem)' })
  @ResponseSchema(StockBlockSchema, { description: 'Bloqueio atualizado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...LEDGER_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'stock.block_origin_forbidden',
    'stock.lot_recalled',
    // (ADR-0045 etapa 4) A quarentena e a temperatura voltam ao uso só pela avaliação técnica.
    'stock.evaluation_required',
  )
  release(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockBlockReleaseRequestSchema }) body: { doses: number; note: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 200,
        storeResponse: true,
        required: true,
      },
      () => this.ops.releaseBlock(auth, meta.client, id, body),
    );
  }

  @Get('recalls')
  @ApiOperation({ operationId: 'listStockRecalls', summary: 'Recolhimentos' })
  @ResponseSchema(StockRecallPageSchema, { description: 'Página de recolhimentos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  recalls(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockRecallListQuerySchema }) query: StockRecallListQueryParsed,
  ) {
    return this.ops.listRecalls(auth, query);
  }

  @Post('recalls')
  @RequirePermission('stock.recall.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createStockRecall',
    summary: 'Registra o recolhimento (bloqueia saldos atuais e entradas futuras)',
  })
  @ResponseSchema(StockRecallSchema, { status: HttpStatus.CREATED, description: 'Recolhimento registrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency')
  createRecall(
    @Body({ schema: StockRecallCreateRequestSchema }) body: StockRecallCreateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.ops.createRecall(auth, meta.client, body),
    );
  }

  @Post('recalls/:id/end')
  @RequirePermission('stock.recall.manage', { scope: 'network' })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'endStockRecall', summary: 'Encerra o recolhimento (libera os lotes ainda válidos)' })
  @ResponseSchema(StockRecallSchema, { description: 'Recolhimento encerrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'stock.request_decided')
  endRecall(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockRecallEndRequestSchema }) body: { reason: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.ops.endRecall(auth, meta.client, id, body.reason);
  }
}
