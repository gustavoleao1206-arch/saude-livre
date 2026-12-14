import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ColdEquipmentCreateRequestSchema,
  ColdEquipmentListQuerySchema,
  ColdEquipmentListSchema,
  ColdEquipmentSchema,
  ColdEquipmentUpdateRequestSchema,
  StockAlertListQuerySchema,
  StockAlertListSchema,
  StockInventoryCancelRequestSchema,
  StockInventoryCountsRequestSchema,
  StockInventoryCreateRequestSchema,
  type StockInventoryListQueryParsed,
  StockInventoryListQuerySchema,
  StockInventoryPageSchema,
  StockInventorySchema,
  type StockOpenVialListQueryParsed,
  StockOpenVialListQuerySchema,
  StockOpenVialPageSchema,
  StockMinimumListSchema,
  StockMinimumsUpdateRequestSchema,
  StockSummaryQuerySchema,
  TemperatureReadingCorrectionRequestSchema,
  TemperatureReadingCreateRequestSchema,
  type TemperatureReadingListQueryParsed,
  TemperatureReadingListQuerySchema,
  TemperatureReadingPageSchema,
  TemperatureReadingSchema,
  UuidSchema,
  VersionedRequestSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ColdChainService } from './cold-chain.service.js';
import { InventoriesService } from './inventories.service.js';
import { StockAlertsService } from './stock-alerts.service.js';

const CREATE = { statusCode: 201, storeResponse: true, required: true } as const;
const VERSIONED = [...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict'] as const;

/** Inventário cego, estoque mínimo e alertas (M04 2.4.10, decisões 12 e 15, 2.1.13). */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock', version: '1' })
@RequirePermission('stock.read')
export class StockInventoriesController {
  constructor(
    private readonly inventories: InventoriesService,
    private readonly alerts: StockAlertsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('alerts')
  @ApiOperation({ operationId: 'listStockAlerts', summary: 'Alertas do estoque (filtrados pelas permissões)' })
  @ResponseSchema(StockAlertListSchema, { description: 'Alertas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  listAlerts(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockAlertListQuerySchema }) query: { unitId?: string },
  ) {
    return this.alerts.list(auth, query.unitId);
  }

  @Get('open-vials')
  @ApiOperation({
    operationId: 'listStockOpenVials',
    summary: 'Frascos multidose abertos (ou de outra situação), com as doses que restam e o vencimento',
  })
  @ResponseSchema(StockOpenVialPageSchema, { description: 'Página de frascos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  listOpenVials(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockOpenVialListQuerySchema }) query: StockOpenVialListQueryParsed,
  ) {
    return this.inventories.openVials(auth, query);
  }

  @Get('inventories')
  @ApiOperation({ operationId: 'listStockInventories', summary: 'Inventários' })
  @ResponseSchema(StockInventoryPageSchema, { description: 'Página de inventários' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockInventoryListQuerySchema }) query: StockInventoryListQueryParsed,
  ) {
    return this.inventories.list(auth, query);
  }

  @Get('inventories/:id')
  @ApiOperation({
    operationId: 'getStockInventory',
    summary: 'Inventário (esperado e diferença nulos enquanto aberto)',
  })
  @ResponseSchema(StockInventorySchema, { description: 'Inventário' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string) {
    return this.inventories.get(auth, id);
  }

  @Post('inventories')
  @RequirePermission('stock.count')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'openStockInventory',
    summary: 'Abre um inventário completo ou a conferência do dia (um em andamento por unidade)',
  })
  @ResponseSchema(StockInventorySchema, { status: HttpStatus.CREATED, description: 'Inventário aberto' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'stock.inventory_open')
  open(
    @Body({ schema: StockInventoryCreateRequestSchema }) body: z.output<typeof StockInventoryCreateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.inventories.open(auth, meta.client, body.unitId, body.scope),
    );
  }

  @Put('inventories/:id/counts')
  @RequirePermission('stock.count')
  @ApiOperation({
    operationId: 'saveStockInventoryCounts',
    summary: 'Grava contagens (contagem cega; esperado no instante)',
  })
  @ResponseSchema(StockInventorySchema, { description: 'Inventário' })
  @ApiProblems(...VERSIONED, 'stock.lot_mismatch', 'stock.request_decided', 'stock.pending_item_closed')
  counts(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockInventoryCountsRequestSchema }) body: z.output<typeof StockInventoryCountsRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.inventories.saveCounts(auth, meta.client, id, body);
  }

  @Post('inventories/:id/submit')
  @RequirePermission('stock.count')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'submitStockInventory',
    summary: 'Submete o inventário para aprovação (a conferência do dia sem diferença fecha sozinha)',
  })
  @ResponseSchema(StockInventorySchema, { description: 'Inventário submetido ou conferido sem diferença' })
  @ApiProblems(...VERSIONED, 'stock.request_decided', 'stock.daily_check_incomplete')
  submit(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: { version: number },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.inventories.transition(auth, meta.client, id, 'submitted', body);
  }

  @Post('inventories/:id/approve')
  @RequirePermission('stock.adjust')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'approveStockInventory', summary: 'Aprova e gera os ajustes (quem não contou)' })
  @ResponseSchema(StockInventorySchema, { description: 'Inventário aprovado' })
  @ApiProblems(
    ...VERSIONED,
    'stock.request_decided',
    'stock.self_approval',
    'stock.insufficient_available',
    'stock.pending_doses_exceeded',
  )
  approve(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: { version: number },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.inventories.transition(auth, meta.client, id, 'approved', body);
  }

  @Post('inventories/:id/cancel')
  @RequirePermission(['stock.count', 'stock.adjust'])
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancelStockInventory',
    summary: 'Cancela o inventário (motivo); o já enviado, só quem aprova e não contou',
  })
  @ResponseSchema(StockInventorySchema, { description: 'Inventário cancelado' })
  @ApiProblems(...VERSIONED, 'stock.request_decided', 'stock.self_approval')
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: StockInventoryCancelRequestSchema }) body: { version: number; reason: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.inventories.transition(auth, meta.client, id, 'cancelled', body);
  }

  @Get('minimums')
  @ApiOperation({ operationId: 'getStockMinimums', summary: 'Estoque mínimo por vacina na unidade' })
  @ResponseSchema(StockMinimumListSchema, { description: 'Mínimos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  minimums(@CurrentAuth() auth: RequestAuth, @Query({ schema: StockSummaryQuerySchema }) query: { unitId: string }) {
    return this.inventories.minimums(auth, query.unitId);
  }

  @Put('minimums')
  @RequirePermission('stock.settings.manage')
  @ApiOperation({ operationId: 'updateStockMinimums', summary: 'Substitui o estoque mínimo da unidade' })
  @ResponseSchema(StockMinimumListSchema, { description: 'Mínimos' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  updateMinimums(
    @Body({ schema: StockMinimumsUpdateRequestSchema }) body: z.output<typeof StockMinimumsUpdateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.inventories.updateMinimums(auth, meta.client, body);
  }
}

/** Cadeia de frio (M04 2.4.13, decisão 3). */
@ApiTags('suprimentos: cadeia de frio')
@ApiUnitHeader()
@Controller({ path: 'cold-equipments', version: '1' })
@RequirePermission('stock.read')
export class ColdEquipmentsController {
  constructor(
    private readonly cold: ColdChainService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listColdEquipments', summary: 'Equipamentos de refrigeração da unidade' })
  @ResponseSchema(ColdEquipmentListSchema, { description: 'Equipamentos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: ColdEquipmentListQuerySchema }) query: { unitId: string; status?: 'active' | 'inactive' },
  ) {
    return this.cold.equipments(auth, query.unitId, query.status);
  }

  @Post()
  @RequirePermission('stock.settings.manage')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createColdEquipment', summary: 'Cadastra um equipamento' })
  @ResponseSchema(ColdEquipmentSchema, { status: HttpStatus.CREATED, description: 'Equipamento cadastrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency')
  create(
    @Body({ schema: ColdEquipmentCreateRequestSchema }) body: z.output<typeof ColdEquipmentCreateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.cold.createEquipment(auth, meta.client, body),
    );
  }

  @Patch(':id')
  @RequirePermission('stock.settings.manage')
  @ApiOperation({
    operationId: 'updateColdEquipment',
    summary: 'Altera o equipamento (a faixa trava na primeira leitura)',
  })
  @ResponseSchema(ColdEquipmentSchema, { description: 'Equipamento alterado' })
  @ApiProblems(...VERSIONED, 'stock.equipment_locked')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ColdEquipmentUpdateRequestSchema }) body: z.output<typeof ColdEquipmentUpdateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.cold.updateEquipment(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('stock.settings.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'deactivateColdEquipment', summary: 'Desativa o equipamento' })
  @ResponseSchema(ColdEquipmentSchema, { description: 'Equipamento desativado' })
  @ApiProblems(...VERSIONED)
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: { version: number },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.cold.setEquipmentStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('stock.settings.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateColdEquipment', summary: 'Reativa o equipamento' })
  @ResponseSchema(ColdEquipmentSchema, { description: 'Equipamento reativado' })
  @ApiProblems(...VERSIONED)
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: { version: number },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.cold.setEquipmentStatus(auth, meta.client, id, body.version, 'active');
  }

  @Get(':id/readings')
  @ApiOperation({ operationId: 'listTemperatureReadings', summary: 'Leituras de temperatura do equipamento' })
  @ResponseSchema(TemperatureReadingPageSchema, { description: 'Página de leituras' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  readings(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: TemperatureReadingListQuerySchema }) query: TemperatureReadingListQueryParsed,
  ) {
    return this.cold.readings(auth, id, query);
  }

  @Post(':id/readings')
  @RequirePermission('stock.temperature.record')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'recordTemperatureReading',
    summary: 'Registra uma leitura (até 24 h depois da medição)',
  })
  @ResponseSchema(TemperatureReadingSchema, { status: HttpStatus.CREATED, description: 'Leitura registrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'conflict.idempotency', 'stock.reading_out_of_window')
  record(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: TemperatureReadingCreateRequestSchema })
    body: z.output<typeof TemperatureReadingCreateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.cold.recordReading(auth, meta.client, id, body),
    );
  }

  @Post(':id/readings/:readingId/correction')
  @RequirePermission('stock.temperature.record')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'correctTemperatureReading',
    summary: 'Corrige uma leitura (leitura nova que aponta a errada)',
  })
  @ResponseSchema(TemperatureReadingSchema, { status: HttpStatus.CREATED, description: 'Correção registrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'conflict.idempotency', 'stock.reading_out_of_window')
  correct(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('readingId', { schema: UuidSchema }) readingId: string,
    @Body({ schema: TemperatureReadingCorrectionRequestSchema })
    body: z.output<typeof TemperatureReadingCorrectionRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.cold.correctReading(auth, meta.client, id, readingId, body),
    );
  }

  @Post(':id/readings/:readingId/confirm')
  @RequirePermission('stock.quality.release')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'confirmTemperatureCorrection',
    summary: 'Confirma a correção de uma leitura fora da faixa (outra pessoa, decisão 18)',
  })
  @ResponseSchema(TemperatureReadingSchema, { description: 'Correção confirmada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'stock.request_decided', 'stock.self_approval')
  confirm(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('readingId', { schema: UuidSchema }) readingId: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.cold.confirmCorrection(auth, meta.client, id, readingId);
  }
}
