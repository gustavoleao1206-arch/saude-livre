import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  StockOutflowPageSchema,
  type StockOutflowsQueryParsed,
  StockOutflowsQuerySchema,
  StockReceiptMatchRequestSchema,
  type StockReceiptMatchRequestParsed,
  StockReceiptMatchSchema,
  StockReservationListSchema,
  type StockReservationsQueryParsed,
  StockReservationsQuerySchema,
  StockScanRequestSchema,
  type StockScanRequestParsed,
  StockScanResultSchema,
  StockSupplierCodeListSchema,
  type StockSupplierCodeListQueryParsed,
  StockSupplierCodeListQuerySchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { StockAutomationService } from './stock-automation.service.js';

const MANAGE = { scope: 'network' } as const;

/**
 * Automação operacional do estoque (ADR-0045, etapa 2). A leitura do código e o casamento da nota só consultam (POST
 * porque o código pode trazer o separador GS e não vai na URL); as centrais de reservas e de saídas leem o razão; o
 * vínculo do código do fornecedor nasce no recebimento e só é desfeito aqui, por quem gere o catálogo.
 */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock', version: '1' })
@RequirePermission('stock.read')
export class StockAutomationController {
  constructor(private readonly automation: StockAutomationService) {}

  @Post('scan')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.read')
  @ApiOperation({
    operationId: 'scanStockCode',
    summary: 'Lê o código do frasco ou da caixa (GS1, GTIN ou o lote digitado) e confere com o cadastro e a unidade',
  })
  @ResponseSchema(StockScanResultSchema, { description: 'O que o código diz e o que confere na unidade' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed')
  scan(@CurrentAuth() auth: RequestAuth, @Body({ schema: StockScanRequestSchema }) body: StockScanRequestParsed) {
    return this.automation.scan(auth, body);
  }

  @Post('receipts/match')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.receive')
  @ApiOperation({
    operationId: 'matchStockReceiptItems',
    summary:
      'Sugere a apresentação de cada item da nota: código do fornecedor, GTIN, registro ANVISA; o nome só sugere',
  })
  @ResponseSchema(StockReceiptMatchSchema, { description: 'A apresentação de cada item (ou as sugestões)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed')
  match(
    @CurrentAuth() auth: RequestAuth,
    @Body({ schema: StockReceiptMatchRequestSchema }) body: StockReceiptMatchRequestParsed,
  ) {
    return this.automation.match(auth, body);
  }

  @Get('supplier-codes')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiOperation({
    operationId: 'listStockSupplierCodes',
    summary: 'Códigos do produto no fornecedor vinculados às apresentações (até 500)',
  })
  @ResponseSchema(StockSupplierCodeListSchema, { description: 'Vínculos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  supplierCodes(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockSupplierCodeListQuerySchema }) query: StockSupplierCodeListQueryParsed,
  ) {
    return this.automation.supplierCodes(auth, query);
  }

  @Delete('supplier-codes/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiOperation({
    operationId: 'deleteStockSupplierCode',
    summary: 'Desfaz o vínculo do código do fornecedor (o próximo recebimento pede a apresentação de novo)',
  })
  @ApiNoContentResponse({ description: 'Vínculo desfeito' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'resource.not_found')
  async removeSupplierCode(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<void> {
    await this.automation.removeSupplierCode(auth, meta.client, id);
  }

  @Get('reservations')
  @RequirePermission('stock.read')
  @ApiOperation({
    operationId: 'listStockReservations',
    summary: 'Central de reservas: doses reservadas pela agenda, avisos e o reservado sem dono',
  })
  @ResponseSchema(StockReservationListSchema, { description: 'Reservas ativas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  reservations(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockReservationsQuerySchema }) query: StockReservationsQueryParsed,
  ) {
    return this.automation.reservations(auth, query);
  }

  @Get('outflows')
  @RequirePermission('stock.read')
  @ApiOperation({
    operationId: 'listStockOutflows',
    summary: 'Saídas num lugar só: aplicações, perdas, ajustes, devoluções, estornos e transferências, com os totais',
  })
  @ResponseSchema(StockOutflowPageSchema, { description: 'Página de saídas, as mais recentes primeiro' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  outflows(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockOutflowsQuerySchema }) query: StockOutflowsQueryParsed,
  ) {
    return this.automation.outflows(auth, query);
  }
}
