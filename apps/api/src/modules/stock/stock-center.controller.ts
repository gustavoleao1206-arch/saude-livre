import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  StockCenterLotListSchema,
  type StockCenterLotsQueryParsed,
  StockCenterLotsQuerySchema,
  type StockCenterQueryParsed,
  StockCenterQuerySchema,
  StockCenterSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { StockCenterService } from './stock-center.service.js';

/**
 * Central do estoque (ADR-0045, etapa 1): o painel com os indicadores, a situação por unidade × vacina e os lotes
 * com a validade, a origem e o risco de perda. Só leitura (`stock.read` em cada unidade consultada); custos, preços e
 * margens só com `stock.costs.read` em todas elas.
 */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock/center', version: '1' })
@RequirePermission('stock.read')
export class StockCenterController {
  constructor(private readonly center: StockCenterService) {}

  @Get()
  @ApiOperation({
    operationId: 'getStockCenter',
    summary: 'Painel do estoque: indicadores, situação por unidade × vacina, faixas de validade e comparativo',
  })
  @ResponseSchema(StockCenterSchema, { description: 'Central do estoque' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  overview(@CurrentAuth() auth: RequestAuth, @Query({ schema: StockCenterQuerySchema }) query: StockCenterQueryParsed) {
    return this.center.center(auth, query);
  }

  @Get('lots')
  @ApiOperation({
    operationId: 'listStockCenterLots',
    summary: 'Lotes com dose física em ordem de validade: situação das doses, origem, razão e risco de perda',
  })
  @ResponseSchema(StockCenterLotListSchema, { description: 'Lotes' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  lots(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockCenterLotsQuerySchema }) query: StockCenterLotsQueryParsed,
  ) {
    return this.center.lots(auth, query);
  }
}
