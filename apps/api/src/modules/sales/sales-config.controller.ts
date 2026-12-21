import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type SaleCurrentPriceList,
  SaleCurrentPriceListSchema,
  type SaleCurrentPriceQuery,
  SaleCurrentPriceQuerySchema,
  type SaleDiscountLimitList,
  SaleDiscountLimitListSchema,
  SaleDiscountLimitsUpdateRequestSchema,
  SalePriceCreateRequestSchema,
  type SalePriceEntry,
  SalePriceEntrySchema,
  type SalePriceHistoryPage,
  SalePriceHistoryPageSchema,
  SalePriceHistoryQuerySchema,
  type SalePriceTable,
  type SalePriceTableQuery,
  SalePriceTableQuerySchema,
  SalePriceTableSchema,
  type SaleService,
  SaleServiceCreateRequestSchema,
  SaleServiceListQuerySchema,
  type SaleServicePage,
  SaleServicePageSchema,
  SaleServiceSchema,
  SaleServiceUpdateRequestSchema,
  type SaleVersionRequest,
  SaleVersionRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import {
  type SaleDiscountLimitsInput,
  type SalePriceCreateInput,
  type SalePriceHistoryQueryParsed,
  SalesConfigService,
  type SaleServiceCreateInput,
  type SaleServiceListQueryParsed,
  type SaleServiceUpdateInput,
} from './sales-config.service.js';

const NETWORK = { scope: 'network' } as const;

/** Serviços vendáveis da rede (2.1.1). Ler: `sales.read`; gerir: `sales.prices.manage` (rede, MFA). */
@ApiTags('vendas: configuração')
@ApiUnitHeader()
@Controller({ path: 'sale-services', version: '1' })
@RequirePermission('sales.read')
export class SaleServicesController {
  constructor(
    private readonly sales: SalesConfigService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  // (0.6.1) Quem gere os contratos das empresas monta a tabela de preços com os serviços, sem ler vendas.
  @RequirePermission(['sales.read', 'companies.manage'])
  @ApiOperation({ operationId: 'listSaleServices', summary: 'Lista os serviços vendáveis' })
  @ResponseSchema(SaleServicePageSchema, { description: 'Página de serviços, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SaleServiceListQuerySchema }) query: SaleServiceListQueryParsed,
  ): Promise<SaleServicePage> {
    return this.sales.listServices(auth, query);
  }

  @Post()
  @RequirePermission('sales.prices.manage', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createSaleService', summary: 'Cadastra um serviço vendável' })
  @ResponseSchema(SaleServiceSchema, { status: HttpStatus.CREATED, description: 'Serviço cadastrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'finance.name_duplicate', 'conflict.idempotency')
  create(
    @Body({ schema: SaleServiceCreateRequestSchema }) body: SaleServiceCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleService> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.sales.createService(auth, meta.client, body),
      { idOf: (s) => s.id, reload: (id) => this.sales.getService(id) },
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getSaleService', summary: 'Detalhe de um serviço vendável' })
  @ResponseSchema(SaleServiceSchema, { description: 'Serviço' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string): Promise<SaleService> {
    return this.sales.getService(id);
  }

  @Patch(':id')
  @RequirePermission('sales.prices.manage', NETWORK)
  @ApiOperation({ operationId: 'updateSaleService', summary: 'Altera nome e descrição' })
  @ResponseSchema(SaleServiceSchema, { description: 'Serviço alterado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'finance.name_duplicate')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleServiceUpdateRequestSchema }) body: SaleServiceUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleService> {
    return this.sales.updateService(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('sales.prices.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'deactivateSaleService', summary: 'Desativa um serviço (não entra em venda nova)' })
  @ResponseSchema(SaleServiceSchema, { description: 'Serviço desativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleVersionRequestSchema }) body: SaleVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleService> {
    return this.sales.setServiceStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('sales.prices.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateSaleService', summary: 'Reativa um serviço' })
  @ResponseSchema(SaleServiceSchema, { description: 'Serviço reativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleVersionRequestSchema }) body: SaleVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleService> {
    return this.sales.setServiceStatus(auth, meta.client, id, body.version, 'active');
  }
}

/** Tabela de preços (2.4.2, decisão 1): ler com `sales.read`; preço novo com `sales.prices.manage` (rede). */
@ApiTags('vendas: configuração')
@ApiUnitHeader()
@Controller({ path: 'sale-prices', version: '1' })
@RequirePermission('sales.read')
export class SalePricesController {
  constructor(
    private readonly sales: SalesConfigService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('current')
  @ApiOperation({
    operationId: 'listCurrentSalePrices',
    summary: 'Preços vigentes na unidade (o da unidade, se houver; senão, o da rede)',
  })
  @ResponseSchema(SaleCurrentPriceListSchema, { description: 'Itens com preço vigente' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  current(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SaleCurrentPriceQuerySchema }) query: SaleCurrentPriceQuery,
  ): Promise<SaleCurrentPriceList> {
    return this.sales.currentPriceList(auth, query.unitId);
  }

  @Get('history')
  @ApiOperation({ operationId: 'listSalePriceHistory', summary: 'Histórico de preços de um item' })
  @ResponseSchema(SalePriceHistoryPageSchema, { description: 'Preços, do mais novo para o mais antigo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  history(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SalePriceHistoryQuerySchema }) query: SalePriceHistoryQueryParsed,
  ): Promise<SalePriceHistoryPage> {
    return this.sales.priceHistory(auth, query);
  }

  // (0.83.0, ADR-0062) Antes de qualquer rota com `:id`.
  @Get('table')
  @ApiOperation({
    operationId: 'getSalePriceTable',
    summary: 'Tabela da tela de preços: o vigente (mesma regra da venda), a próxima troca agendada e a busca',
  })
  @ResponseSchema(SalePriceTableSchema, { description: 'Itens com preço vigente ou agendado, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  table(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SalePriceTableQuerySchema }) query: SalePriceTableQuery,
  ): Promise<SalePriceTable> {
    return this.sales.priceTable(auth, query.unitId);
  }

  @Post()
  @RequirePermission('sales.prices.manage', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createSalePrice',
    summary: 'Cadastra preço novo (rede ou unidade), sem vigência retroativa',
  })
  @ResponseSchema(SalePriceEntrySchema, { status: HttpStatus.CREATED, description: 'Preço cadastrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency')
  create(
    @Body({ schema: SalePriceCreateRequestSchema }) body: SalePriceCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SalePriceEntry> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.sales.createPrice(auth, meta.client, body),
      { idOf: (p) => p.id, reload: (id) => this.sales.getPrice(id) },
    );
  }

  @Post(':id/cancel')
  @RequirePermission('sales.prices.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancelSalePrice',
    summary: 'Cancela o preço agendado, antes da vigência (a linha fica no histórico, com a marca)',
  })
  @ResponseSchema(SalePriceEntrySchema, { description: 'Preço cancelado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'sale.price_in_effect')
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SalePriceEntry> {
    return this.sales.cancelPrice(auth, meta.client, id);
  }
}

/** Alçadas de desconto por papel (decisão 2): `admin.settings.manage` de rede. */
@ApiTags('vendas: configuração')
@ApiUnitHeader()
@Controller({ path: 'settings/sale-discount-limits', version: '1' })
@RequirePermission('admin.settings.manage', NETWORK)
export class SaleDiscountLimitsController {
  constructor(private readonly sales: SalesConfigService) {}

  @Get()
  @ApiOperation({
    operationId: 'getSaleDiscountLimits',
    summary: 'Papéis que vendem e a alçada de desconto de cada um',
  })
  @ResponseSchema(SaleDiscountLimitListSchema, { description: 'Alçadas por papel' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(): Promise<SaleDiscountLimitList> {
    return this.sales.discountLimits();
  }

  @Put()
  @ApiOperation({
    operationId: 'updateSaleDiscountLimits',
    summary: 'Substitui as alçadas de desconto (papel fora da lista fica com 0 %)',
  })
  @ResponseSchema(SaleDiscountLimitListSchema, { description: 'Alçadas por papel' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  update(
    @Body({ schema: SaleDiscountLimitsUpdateRequestSchema }) body: SaleDiscountLimitsInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleDiscountLimitList> {
    return this.sales.updateDiscountLimits(auth, meta.client, body);
  }
}
