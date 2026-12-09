import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  ColdEquipmentEventCreateRequestSchema,
  type ColdEquipmentEventListQueryParsed,
  ColdEquipmentEventListQuerySchema,
  ColdEquipmentEventPageSchema,
  ColdEquipmentEventSchema,
  ColdEquipmentLotListSchema,
  STOCK_ATTACHMENT_TYPES,
  StockAttachmentListQuerySchema,
  StockAttachmentListSchema,
  StockAttachmentSchema,
  StockAttachmentUploadQuerySchema,
  StockBlockDetailSchema,
  StockBlockEvaluationRequestSchema,
  StockBlockEvaluationResultSchema,
  StockDisposalCancelRequestSchema,
  StockDisposalCreateRequestSchema,
  type StockDisposalListQueryParsed,
  StockDisposalListQuerySchema,
  StockDisposalPageSchema,
  StockDisposalSchema,
  StockLossSummaryQuerySchema,
  StockLossSummarySchema,
  StockLotLocationRequestSchema,
  StockLotLocationSchema,
  StockLotTraceSchema,
  StockPendingDisposalListSchema,
  StockPendingDisposalQuerySchema,
  StockRecallReportSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ColdChainService } from './cold-chain.service.js';
import { LEDGER_PROBLEMS } from './stock.controller.js';
import { sha256Of } from './stock-attachments.js';
import { StockSanitaryService } from './stock-sanitary.service.js';
import { StockTraceService } from './stock-trace.service.js';

const CREATE = { statusCode: 201, storeResponse: true, required: true } as const;
const OK = { statusCode: 200, storeResponse: true, required: true } as const;

/** `Content-Disposition` de download com o nome dado pela pessoa (sem aspas nem quebra; o nome completo em UTF-8). */
export function attachmentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\w. -]/g, '_').slice(0, 120) || 'arquivo';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * Gestão sanitária do estoque (ADR-0045 etapa 4): avaliação técnica e impacto do bloqueio, descartes, central de
 * perdas, rastreabilidade do lote, relatório do recolhimento e arquivos. As permissões valem na unidade do registro (o
 * guard confere na unidade da requisição; o serviço, na do bloqueio, do descarte ou do arquivo).
 */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock', version: '1' })
@RequirePermission('stock.read')
export class StockSanitaryController {
  constructor(
    private readonly sanitary: StockSanitaryService,
    private readonly trace: StockTraceService,
    private readonly cold: ColdChainService,
    private readonly idempotency: IdempotencyService,
  ) {}

  // ---------------------------------------------------------------- bloqueio: detalhe e avaliação técnica

  @Get('blocks/:id')
  @ApiOperation({
    operationId: 'getStockBlock',
    summary: 'Bloqueio com as avaliações técnicas e os agendamentos que perderam a reserva',
  })
  @ResponseSchema(StockBlockDetailSchema, { description: 'Bloqueio' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  block(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string) {
    return this.sanitary.blockDetail(auth, id);
  }

  @Post('blocks/:id/evaluations')
  @RequirePermission('stock.quality.release')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'evaluateStockBlock',
    summary: 'Avaliação técnica da quarentena ou da temperatura: liberar (com documento) ou descartar',
    description:
      'Só quem tem `stock.quality.release` na unidade do bloqueio. O sistema nunca decide sozinho que a dose continua ' +
      'boa: liberar exige a justificativa e a referência do documento; lote vencido ou em recolhimento não se libera. ' +
      'Descartar registra a perda com o bloqueio (acima de 10 doses no dia, vira o pedido que outra pessoa aprova).',
  })
  @ResponseSchema(StockBlockEvaluationResultSchema, { status: HttpStatus.CREATED, description: 'Avaliação registrada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...LEDGER_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'stock.block_origin_forbidden',
    'stock.lot_recalled',
  )
  evaluate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockBlockEvaluationRequestSchema }) body: z.output<typeof StockBlockEvaluationRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.sanitary.evaluate(auth, meta.client, id, body),
    );
  }

  // ---------------------------------------------------------------- lote no equipamento

  @Put('lot-locations')
  @RequirePermission('stock.temperature.record')
  @ApiOperation({
    operationId: 'setStockLotLocation',
    summary: 'Marca o equipamento em que o lote fica guardado na unidade (auditado)',
  })
  @ResponseSchema(StockLotLocationSchema, { description: 'Lote no equipamento' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  setLotLocation(
    @Body({ schema: StockLotLocationRequestSchema }) body: z.output<typeof StockLotLocationRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.cold.setLotLocation(auth, meta.client, body);
  }

  // ---------------------------------------------------------------- perdas e descartes

  @Get('losses/summary')
  @ApiOperation({
    operationId: 'getStockLossSummary',
    summary: 'Central de perdas do período (mês, ano, vacina, unidade, motivo e fornecedor)',
  })
  @ResponseSchema(StockLossSummarySchema, { description: 'Central de perdas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  lossSummary(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockLossSummaryQuerySchema }) query: z.output<typeof StockLossSummaryQuerySchema>,
  ) {
    return this.trace.lossSummary(auth, query);
  }

  @Get('disposals/pending')
  @ApiOperation({
    operationId: 'listStockPendingDisposals',
    summary: 'Perdas físicas da unidade ainda sem descarte registrado (o extravio não entra)',
  })
  @ResponseSchema(StockPendingDisposalListSchema, { description: 'Perdas aguardando destinação' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  pendingDisposals(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockPendingDisposalQuerySchema }) query: z.output<typeof StockPendingDisposalQuerySchema>,
  ) {
    return this.sanitary.pendingDisposals(auth, query);
  }

  @Get('disposals')
  @ApiOperation({ operationId: 'listStockDisposals', summary: 'Descartes registrados' })
  @ResponseSchema(StockDisposalPageSchema, { description: 'Página de descartes' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  disposals(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockDisposalListQuerySchema }) query: StockDisposalListQueryParsed,
  ) {
    return this.sanitary.listDisposals(auth, query);
  }

  @Post('disposals')
  @RequirePermission('stock.loss')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'registerStockDisposal',
    summary: 'Registra o descarte (destino, empresa, manifesto, data) das perdas físicas escolhidas',
  })
  @ResponseSchema(StockDisposalSchema, { status: HttpStatus.CREATED, description: 'Descarte registrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'stock.disposal_invalid')
  createDisposal(
    @Body({ schema: StockDisposalCreateRequestSchema }) body: z.output<typeof StockDisposalCreateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.sanitary.createDisposal(auth, meta.client, body),
    );
  }

  @Post('disposals/:id/cancel')
  @RequirePermission('stock.adjust')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'cancelStockDisposal',
    summary: 'Cancela o descarte (o registro fica; as perdas voltam a aguardar destinação)',
  })
  @ResponseSchema(StockDisposalSchema, { description: 'Descarte cancelado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found', 'stock.disposal_cancelled')
  cancelDisposal(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockDisposalCancelRequestSchema }) body: z.output<typeof StockDisposalCancelRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run({ auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...OK }, () =>
      this.sanitary.cancelDisposal(auth, meta.client, id, body.reason),
    );
  }

  // ---------------------------------------------------------------- rastreabilidade e recolhimento

  @Get('lots/:id/trace')
  @ApiOperation({
    operationId: 'traceStockLot',
    summary: 'Rastreabilidade do lote: da compra ao destino (as pessoas só com `applications.read`, auditado)',
  })
  @ResponseSchema(StockLotTraceSchema, { description: 'Rastreabilidade do lote' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  traceLot(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.trace.lotTrace(auth, meta.client, id);
  }

  @Get('recalls/:id/report')
  @ApiOperation({
    operationId: 'getStockRecallReport',
    summary:
      'Relatório do recolhimento para o responsável técnico (as pessoas só com `applications.read` e ' +
      '`patients.read`, auditado; sem aviso automático)',
  })
  @ResponseSchema(StockRecallReportSchema, { description: 'Relatório do recolhimento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  recallReport(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.trace.recallReport(auth, meta.client, id);
  }

  // ---------------------------------------------------------------- arquivos

  @Get('attachments')
  @ApiOperation({ operationId: 'listStockAttachments', summary: 'Arquivos de um descarte, avaliação ou ocorrência' })
  @ResponseSchema(StockAttachmentListSchema, { description: 'Arquivos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  attachments(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockAttachmentListQuerySchema }) query: z.output<typeof StockAttachmentListQuerySchema>,
  ) {
    return this.sanitary.listAttachments(auth, query);
  }

  @Post('attachments')
  @RequirePermission(['stock.loss', 'stock.quality.release', 'stock.temperature.record'])
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'uploadStockAttachment',
    summary: 'Envia um arquivo (o corpo é o próprio PDF ou imagem, até 5 MB) para um registro sanitário',
    description:
      'O tipo é conferido pelo conteúdo, não pelo nome. Quem envia precisa da permissão de criar o registro: ' +
      'descarte (`stock.loss`), avaliação técnica (`stock.quality.release`) ou ocorrência do equipamento ' +
      '(`stock.temperature.record`). Até 5 por registro; só inclusão. Acima de 5 MB, 413.',
  })
  @ApiConsumes(...STOCK_ATTACHMENT_TYPES)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ResponseSchema(StockAttachmentSchema, { status: HttpStatus.CREATED, description: 'Arquivo guardado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'stock.attachment_invalid',
    'stock.attachment_limit',
    'stock.disposal_cancelled',
  )
  upload(
    @Req() req: Request,
    @Query({ schema: StockAttachmentUploadQuerySchema }) query: z.output<typeof StockAttachmentUploadQuerySchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    // A repetição de rede devolve o mesmo arquivo: a chave vale para o registro e o conteúdo (pelo resumo).
    const body: unknown = req.body;
    const sha256 = Buffer.isBuffer(body) ? sha256Of(body) : null;
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: { ...query, sha256 },
        ...CREATE,
      },
      () => this.sanitary.uploadAttachment(auth, meta.client, query, req.headers['content-type'], body),
    );
  }

  @Get('attachments/:id/file')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadStockAttachment',
    summary: 'Baixa o arquivo (sempre como anexo, `no-store`)',
  })
  @ApiProduces(...STOCK_ATTACHMENT_TYPES)
  @ApiOkResponse({
    description: 'O arquivo',
    content: Object.fromEntries(
      STOCK_ATTACHMENT_TYPES.map((type) => [type, { schema: { type: 'string', format: 'binary' } }]),
    ),
  })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'resource.not_found')
  async download(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.sanitary.downloadAttachment(auth, id);
    res.status(200);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', attachmentDisposition(file.fileName));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.data);
  }
}

/** Ocorrências do equipamento e os lotes guardados nele (seção 37). */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'cold-equipments', version: '1' })
@RequirePermission('stock.read')
export class ColdEquipmentEventsController {
  constructor(
    private readonly cold: ColdChainService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get(':id/events')
  @ApiOperation({ operationId: 'listColdEquipmentEvents', summary: 'Ocorrências do equipamento (mais recentes antes)' })
  @ResponseSchema(ColdEquipmentEventPageSchema, { description: 'Página de ocorrências' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  events(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: ColdEquipmentEventListQuerySchema }) query: ColdEquipmentEventListQueryParsed,
  ) {
    return this.cold.events(auth, id, query);
  }

  @Post(':id/events')
  @RequirePermission('stock.temperature.record')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'recordColdEquipmentEvent',
    summary: 'Registra uma ocorrência (manutenção, calibração, falha de energia…; até 30 dias depois do início)',
  })
  @ResponseSchema(ColdEquipmentEventSchema, { status: HttpStatus.CREATED, description: 'Ocorrência registrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'conflict.idempotency', 'stock.event_out_of_window')
  recordEvent(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ColdEquipmentEventCreateRequestSchema })
    body: z.output<typeof ColdEquipmentEventCreateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.cold.recordEvent(auth, meta.client, id, body),
    );
  }

  @Get(':id/lots')
  @ApiOperation({
    operationId: 'listColdEquipmentLots',
    summary: 'Lotes com doses guardados no equipamento (o marcado ou o do recebimento)',
  })
  @ResponseSchema(ColdEquipmentLotListSchema, { description: 'Lotes no equipamento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  lots(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string) {
    return this.cold.equipmentLots(auth, id);
  }
}
