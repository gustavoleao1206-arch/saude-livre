import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PurchaseSuggestionListSchema,
  type PurchaseSuggestionQueryParsed,
  PurchaseSuggestionQuerySchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { PurchaseSuggestionsService } from './purchase-suggestions.service.js';

/** Sugestão de compra (M14b, decisão M14-2): só leitura; o rascunho vai pela rota de pedidos de sempre. */
@ApiTags('suprimentos: compras')
@ApiUnitHeader()
@Controller({ path: 'purchase-suggestions', version: '1' })
@RequirePermission('purchases.write')
export class PurchaseSuggestionsController {
  constructor(private readonly suggestions: PurchaseSuggestionsService) {}

  @Get()
  @ApiOperation({
    operationId: 'listPurchaseSuggestions',
    summary: 'Sugestão de compra por vacina na unidade, com a conta à vista (sem criar pedido)',
  })
  @ResponseSchema(PurchaseSuggestionListSchema, { description: 'Sugestões' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: PurchaseSuggestionQuerySchema }) query: PurchaseSuggestionQueryParsed,
  ) {
    return this.suggestions.list(auth, query);
  }
}
