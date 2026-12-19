import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CustomerAdvanceQuery,
  CustomerAdvanceQuerySchema,
  type CustomerAdvanceSalePage,
  CustomerAdvanceSalePageSchema,
  type CustomerAdvanceSaleQueryParsed,
  CustomerAdvanceSaleQuerySchema,
  type CustomerAdvanceSummary,
  CustomerAdvanceSummarySchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { CustomerAdvancesService } from './customer-advances.service.js';

/** (0.74.0, ADR-0055) Adiantamento de clientes: pago e ainda não aplicado. `finance.read`; nenhuma leitura traz pessoa. */
@ApiTags('financeiro: adiantamento de clientes')
@ApiUnitHeader()
@Controller({ path: 'finance/customer-advances', version: '1' })
@RequirePermission('finance.read')
export class CustomerAdvancesController {
  constructor(private readonly advances: CustomerAdvancesService) {}

  @Get()
  @ApiOperation({
    operationId: 'getCustomerAdvances',
    summary: 'Adiantamento de clientes no mês: saldo inicial, movimento e saldo final, por unidade',
  })
  @ResponseSchema(CustomerAdvanceSummarySchema, { description: 'Movimento do mês' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  summary(
    @Query({ schema: CustomerAdvanceQuerySchema }) query: CustomerAdvanceQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<CustomerAdvanceSummary> {
    return this.advances.summary(auth, query);
  }

  @Get('sales')
  @ApiOperation({
    operationId: 'listCustomerAdvanceSales',
    summary: 'Vendas com adiantamento, com pacote vencido ou a receber, da mais antiga (cursor)',
  })
  @ResponseSchema(CustomerAdvanceSalePageSchema, { description: 'Vendas, sem dado de pessoa' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  sales(
    @Query({ schema: CustomerAdvanceSaleQuerySchema }) query: CustomerAdvanceSaleQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<CustomerAdvanceSalePage> {
    return this.advances.sales(auth, query);
  }
}
