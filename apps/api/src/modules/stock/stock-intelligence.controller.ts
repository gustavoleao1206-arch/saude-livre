import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  StockAbcQuerySchema,
  type StockAbcQueryParsed,
  StockAbcSchema,
  StockMarginSettingsListSchema,
  StockMarginSettingsSchema,
  type StockMarginSettingsUpdateInput,
  StockMarginSettingsUpdateRequestSchema,
  StockMinimumSuggestionListSchema,
  type StockMinimumSuggestionQueryParsed,
  StockMinimumSuggestionQuerySchema,
  StockProfitabilityQuerySchema,
  type StockProfitabilityQueryParsed,
  StockProfitabilitySchema,
  StockSupplierComparisonQuerySchema,
  type StockSupplierComparisonQueryParsed,
  StockSupplierComparisonSchema,
  StockTransferSuggestionListSchema,
  type StockTransferSuggestionQueryParsed,
  StockTransferSuggestionQuerySchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { StockIntelligenceService } from './stock-intelligence.service.js';

const NETWORK = { scope: 'network' } as const;

/**
 * Inteligência comercial e financeira do estoque (ADR-0045, etapa 3): mínimo sugerido, sugestão de transferência,
 * comparativo de fornecedores, parâmetros de rentabilidade do CNPJ, rentabilidade e curva ABC. Só leitura, menos os
 * parâmetros (gestor de preços da rede). Nada aqui compra, transfere, muda mínimo ou preço.
 */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock', version: '1' })
@RequirePermission('stock.read')
export class StockIntelligenceController {
  constructor(private readonly intelligence: StockIntelligenceService) {}

  @Get('minimums/suggestions')
  @ApiOperation({
    operationId: 'listStockMinimumSuggestions',
    summary: 'Mínimo, ideal e máximo sugeridos por vacina, com a conta (não altera o mínimo)',
  })
  @ResponseSchema(StockMinimumSuggestionListSchema, { description: 'Sugestões' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  minimumSuggestions(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockMinimumSuggestionQuerySchema }) query: StockMinimumSuggestionQueryParsed,
  ) {
    return this.intelligence.minimumSuggestions(auth, query);
  }

  @Get('transfer-suggestions')
  @ApiOperation({
    operationId: 'listStockTransferSuggestions',
    summary: 'Transferências sugeridas entre as unidades (falta × sobra, FEFO); nada é solicitado',
  })
  @ResponseSchema(StockTransferSuggestionListSchema, { description: 'Sugestões' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  transferSuggestions(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockTransferSuggestionQuerySchema }) query: StockTransferSuggestionQueryParsed,
  ) {
    return this.intelligence.transferSuggestions(auth, query);
  }

  @Get('supplier-comparison')
  @RequirePermission('stock.costs.read')
  @ApiOperation({
    operationId: 'getStockSupplierComparison',
    summary: 'Comparativo de fornecedores por vacina nos recebimentos (custo, prazo, validade, ocorrências)',
  })
  @ResponseSchema(StockSupplierComparisonSchema, { description: 'Comparativo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  supplierComparison(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockSupplierComparisonQuerySchema }) query: StockSupplierComparisonQueryParsed,
  ) {
    return this.intelligence.supplierComparison(auth, query);
  }

  @Get('margin-settings')
  @RequirePermission(['stock.costs.read', 'sales.prices.manage'])
  @ApiOperation({
    operationId: 'listStockMarginSettings',
    summary: 'Tributos, custos variáveis e metas de margem de cada CNPJ (informados pelo gestor)',
  })
  @ResponseSchema(StockMarginSettingsListSchema, { description: 'Parâmetros por CNPJ' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  marginSettings(@CurrentAuth() auth: RequestAuth) {
    return this.intelligence.marginSettings(auth);
  }

  @Put('margin-settings/:legalEntityId')
  @RequirePermission('sales.prices.manage', NETWORK)
  @ApiOperation({
    operationId: 'updateStockMarginSettings',
    summary: 'Grava os tributos, custos variáveis e metas de margem do CNPJ (não muda preço)',
  })
  @ResponseSchema(StockMarginSettingsSchema, { description: 'Parâmetros gravados' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  updateMarginSettings(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Body({ schema: StockMarginSettingsUpdateRequestSchema }) body: StockMarginSettingsUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.intelligence.updateMarginSettings(auth, meta.client, legalEntityId, body);
  }

  @Get('profitability')
  @RequirePermission('stock.costs.read')
  @ApiOperation({
    operationId: 'getStockProfitability',
    summary: 'Rentabilidade por vacina: margem do estoque e realizada nas vendas confirmadas do período',
  })
  @ResponseSchema(StockProfitabilitySchema, { description: 'Rentabilidade' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  profitability(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockProfitabilityQuerySchema }) query: StockProfitabilityQueryParsed,
  ) {
    return this.intelligence.profitability(auth, query);
  }

  @Get('abc')
  @ApiOperation({
    operationId: 'getStockAbc',
    summary: 'Curva ABC das vacinas pelo critério escolhido (os critérios em dinheiro pedem a leitura de custos)',
  })
  @ResponseSchema(StockAbcSchema, { description: 'Curva ABC' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  abc(@CurrentAuth() auth: RequestAuth, @Query({ schema: StockAbcQuerySchema }) query: StockAbcQueryParsed) {
    return this.intelligence.abc(auth, query);
  }
}
