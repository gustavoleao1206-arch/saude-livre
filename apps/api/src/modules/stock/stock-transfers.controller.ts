import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  StockTransferApproveSchema,
  StockTransferDispatchCreateSchema,
  StockTransferDispatchSchema,
  type StockTransferFiscalIssueResolveParsed,
  StockTransferFiscalIssueResolveSchema,
  type StockTransferListQueryParsed,
  StockTransferListQuerySchema,
  StockTransferPageSchema,
  StockTransferReasonRequestSchema,
  StockTransferReceiveSchema,
  StockTransferRequestCreateSchema,
  StockTransferResolveSchema,
  StockTransferSchema,
  StockTransferUnitOptionListSchema,
  UuidSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { StockTransfersService } from './stock-transfers.service.js';

const CREATE = { statusCode: 201, storeResponse: true, required: true } as const;
const STEP = { statusCode: 200, storeResponse: true, required: true } as const;
const VERSIONED = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'stock.transfer_state',
  'access.forbidden',
] as const;
const DISPATCH_PROBLEMS = [
  'stock.transfer_same_unit',
  'stock.transfer_temperature',
  'stock.transfer_nfe_required',
  'stock.transfer_nfe_issuer_mismatch',
  'stock.transfer_nfe_duplicate',
  'stock.transfer_nfe_xml_required',
  'stock.transfer_nfe_mismatch',
  'stock.transfer_other_entity',
  'stock.transfer_lot_short_expiry',
  'stock.insufficient_available',
  'stock.lot_expired',
  'stock.lot_recalled',
] as const;

/** Transferência de estoque entre unidades (M10a, ADR-0024): pedido, envio, recebimento cego e diferença. */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock/transfers', version: '1' })
@RequirePermission('stock.read')
export class StockTransfersController {
  constructor(
    private readonly transfers: StockTransfersService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listStockTransfers', summary: 'Transferências que saem ou chegam nas suas unidades' })
  @ResponseSchema(StockTransferPageSchema, { description: 'Página de transferências' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockTransferListQuerySchema }) query: StockTransferListQueryParsed,
  ) {
    return this.transfers.list(auth, query);
  }

  @Get('units')
  @RequirePermission(['stock.transfer', 'stock.transfer.request'])
  @ApiOperation({ operationId: 'listStockTransferUnits', summary: 'Unidades ativas da rede para a transferência' })
  @ResponseSchema(StockTransferUnitOptionListSchema, { description: 'Unidades (nome, código e CNPJ)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  units() {
    return this.transfers.units();
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getStockTransfer', summary: 'Transferência (sem o enviado para quem confere)' })
  @ResponseSchema(StockTransferSchema, { description: 'Transferência' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string) {
    return this.transfers.get(auth, id);
  }

  @Post('requests')
  @RequirePermission('stock.transfer.request')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'requestStockTransfer', summary: 'O destino pede vacinas a outra unidade' })
  @ResponseSchema(StockTransferSchema, { status: HttpStatus.CREATED, description: 'Transferência pedida' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'stock.transfer_same_unit',
    'stock.transfer_other_entity',
  )
  request(
    @Body({ schema: StockTransferRequestCreateSchema }) body: z.output<typeof StockTransferRequestCreateSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.transfers.createRequest(auth, meta.client, body),
    );
  }

  @Post()
  @RequirePermission('stock.transfer')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'dispatchStockTransfer', summary: 'Envia vacinas a outra unidade, sem pedido' })
  @ResponseSchema(StockTransferSchema, { status: HttpStatus.CREATED, description: 'Transferência em trânsito' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', ...DISPATCH_PROBLEMS)
  dispatchDirect(
    @Body({ schema: StockTransferDispatchCreateSchema }) body: z.output<typeof StockTransferDispatchCreateSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.transfers.dispatchDirect(auth, meta.client, body),
    );
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.transfer.request')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'approveStockTransfer', summary: 'A origem aprova o pedido sem movimentar o estoque' })
  @ResponseSchema(StockTransferSchema, { description: 'Pedido aprovado' })
  @ApiProblems(...VERSIONED, 'conflict.idempotency')
  approve(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockTransferApproveSchema }) body: z.output<typeof StockTransferApproveSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...STEP },
      () => this.transfers.approve(auth, meta.client, id, body),
    );
  }

  @Post(':id/dispatch')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.transfer')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'dispatchRequestedStockTransfer', summary: 'Envia o que foi pedido (pode ajustar)' })
  @ResponseSchema(StockTransferSchema, { description: 'Transferência em trânsito' })
  @ApiProblems(...VERSIONED, 'conflict.idempotency', ...DISPATCH_PROBLEMS)
  dispatch(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockTransferDispatchSchema }) body: z.output<typeof StockTransferDispatchSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...STEP },
      () => this.transfers.dispatchRequested(auth, meta.client, id, body),
    );
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.transfer.request')
  @ApiOperation({ operationId: 'rejectStockTransfer', summary: 'A origem recusa o pedido, com o motivo' })
  @ResponseSchema(StockTransferSchema, { description: 'Pedido recusado' })
  @ApiProblems(...VERSIONED)
  reject(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockTransferReasonRequestSchema }) body: z.output<typeof StockTransferReasonRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.transfers.reject(auth, meta.client, id, body);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(['stock.transfer', 'stock.transfer.request'])
  @ApiOperation({
    operationId: 'cancelStockTransfer',
    summary: 'Cancela o pedido (destino) ou o envio ainda em trânsito (origem, as doses voltam)',
  })
  @ResponseSchema(StockTransferSchema, { description: 'Transferência cancelada' })
  @ApiProblems(...VERSIONED, 'stock.lot_expired')
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockTransferReasonRequestSchema }) body: z.output<typeof StockTransferReasonRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.transfers.cancel(auth, meta.client, id, body);
  }

  @Post(':id/receive')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.transfer')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'receiveStockTransfer',
    summary: 'Recebe com a contagem cega de cada lote e a temperatura da caixa',
  })
  @ResponseSchema(StockTransferSchema, { description: 'Transferência recebida em parte, concluída ou com diferença' })
  @ApiProblems(
    ...VERSIONED,
    'conflict.idempotency',
    'stock.transfer_self',
    'stock.transfer_counts_incomplete',
    'stock.transfer_count_above_sent',
  )
  receive(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockTransferReceiveSchema }) body: z.output<typeof StockTransferReceiveSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...STEP },
      () => this.transfers.receive(auth, meta.client, id, body),
    );
  }

  @Post(':id/resolve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.transfer.resolve')
  @ApiOperation({
    operationId: 'resolveStockTransfer',
    summary: 'Outra pessoa resolve a diferença: perda em trânsito, encontrada no destino ou ficou na origem',
  })
  @ResponseSchema(StockTransferSchema, { description: 'Diferença resolvida' })
  @ApiProblems(...VERSIONED, 'stock.transfer_self', 'stock.transfer_resolution_invalid', 'stock.lot_expired')
  resolve(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockTransferResolveSchema }) body: z.output<typeof StockTransferResolveSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.transfers.resolve(auth, meta.client, id, body);
  }

  @Post(':id/fiscal-issues/:issueId/resolve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.write')
  @ApiOperation({
    operationId: 'resolveStockTransferFiscalIssue',
    summary: 'Diz como a NF-e da transferência foi ajustada depois de cancelamento, retorno ou perda (ADR-0054)',
  })
  @ResponseSchema(StockTransferSchema, { description: 'Transferência com a pendência encerrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'stock.transfer_issue_resolved')
  resolveFiscalIssue(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('issueId', { schema: UuidSchema }) issueId: string,
    @Body({ schema: StockTransferFiscalIssueResolveSchema }) body: StockTransferFiscalIssueResolveParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.transfers.resolveFiscalIssue(auth, meta.client, id, issueId, body);
  }
}
