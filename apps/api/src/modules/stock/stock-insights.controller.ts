import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  StockAssistantAnswerSchema,
  type StockAssistantQueryParsed,
  StockAssistantQuerySchema,
  type StockAssistantQuestion,
  StockAssistantQuestionSchema,
  type StockInsightsQueryParsed,
  StockInsightsQuerySchema,
  StockInsightsSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { StockInsightsService } from './stock-insights.service.js';

/**
 * Gráficos gerenciais e assistente sem IA do estoque (ADR-0045 etapa 5, seções 44 e 45). Só leitura, só com o que o
 * sistema já tem; nada sai do servidor e nada vai a um provedor. Custo e margem só com `stock.costs.read`.
 */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock', version: '1' })
@RequirePermission('stock.read')
export class StockInsightsController {
  constructor(private readonly insights: StockInsightsService) {}

  @Get('insights')
  @ApiOperation({
    operationId: 'getStockInsights',
    summary:
      'Gráficos do estoque: entradas e saídas, valor e custo médio, preço de aquisição, vendas por mês e previsão (estimativa)',
  })
  @ResponseSchema(StockInsightsSchema, { description: 'Séries mensais e previsão' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  getInsights(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockInsightsQuerySchema }) query: StockInsightsQueryParsed,
  ) {
    return this.insights.insights(auth, query);
  }

  @Get('assistant/:question')
  @ApiOperation({
    operationId: 'answerStockAssistantQuestion',
    summary: 'Assistente do estoque: a resposta de uma pergunta da lista fechada, com a fonte, o período e a unidade',
  })
  @ResponseSchema(StockAssistantAnswerSchema, { description: 'Resposta' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  answer(
    @Param('question', { schema: StockAssistantQuestionSchema }) question: StockAssistantQuestion,
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: StockAssistantQuerySchema }) query: StockAssistantQueryParsed,
  ) {
    return this.insights.answer(auth, question, query);
  }
}
