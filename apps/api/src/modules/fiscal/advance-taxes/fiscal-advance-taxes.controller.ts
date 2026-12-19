import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type FiscalAdvanceTaxQuery,
  FiscalAdvanceTaxQuerySchema,
  type FiscalAdvanceTaxSalePage,
  FiscalAdvanceTaxSalePageSchema,
  type FiscalAdvanceTaxSaleQueryParsed,
  FiscalAdvanceTaxSaleQuerySchema,
  type FiscalAdvanceTaxSummary,
  FiscalAdvanceTaxSummarySchema,
} from '@sl/contracts';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { ADMIN_READ_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import { FiscalAdvanceTaxesService } from './fiscal-advance-taxes.service.js';

/** (0.74.0, ADR-0055 §3) CBS e IBS do que foi pago antes da dose, por CNPJ e mês. */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal/advance-taxes', version: '1' })
@RequirePermission('fiscal.read')
export class FiscalAdvanceTaxesController {
  constructor(private readonly taxes: FiscalAdvanceTaxesService) {}

  @Get()
  @ApiOperation({
    operationId: 'getFiscalAdvanceTaxes',
    summary: 'CBS e IBS do mês por CNPJ: antecipado no pagamento, devido na dose, abatido e em aberto',
  })
  @ResponseSchema(FiscalAdvanceTaxSummarySchema, { description: 'O mês de cada CNPJ que você acompanha' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  summary(
    @Query({ schema: FiscalAdvanceTaxQuerySchema }) query: FiscalAdvanceTaxQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalAdvanceTaxSummary> {
    return this.taxes.summary(auth, query);
  }

  @Get('sales')
  @ApiOperation({ operationId: 'listFiscalAdvanceTaxSales', summary: 'A mesma conta, venda a venda (cursor)' })
  @ResponseSchema(FiscalAdvanceTaxSalePageSchema, { description: 'Vendas com movimento no mês, da mais nova' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  sales(
    @Query({ schema: FiscalAdvanceTaxSaleQuerySchema }) query: FiscalAdvanceTaxSaleQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalAdvanceTaxSalePage> {
    return this.taxes.sales(auth, query);
  }
}
