import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CustomerAdvanceCustomerPage,
  CustomerAdvanceCustomerPageSchema,
  CustomerAdvanceCustomerRefSchema,
  type CustomerAdvanceCustomerSearchParsed,
  CustomerAdvanceCustomerSearchSchema,
  type CustomerAdvanceQuery,
  CustomerAdvanceQuerySchema,
  type CustomerAdvanceSalePage,
  CustomerAdvanceSalePageSchema,
  type CustomerAdvanceSaleQueryParsed,
  CustomerAdvanceSaleQuerySchema,
  type CustomerAdvanceStatement,
  type CustomerAdvanceStatementQuery,
  CustomerAdvanceStatementQuerySchema,
  CustomerAdvanceStatementSchema,
  type CustomerAdvanceSummary,
  CustomerAdvanceSummarySchema,
  type CustomerCreditOffset,
  CustomerCreditOffsetRequestSchema,
  CustomerCreditOffsetSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { CustomerAdvancesService, type CustomerCreditOffsetInput } from './customer-advances.service.js';

/**
 * (0.74.0, ADR-0055) Adiantamento de clientes: pago e ainda não aplicado. `finance.read`. O movimento do mês e a lista por venda não
 * trazem pessoa; a lista por cliente (0.86.0, ADR-0064) traz o nome só a quem também lê as vendas da unidade.
 */
@ApiTags('financeiro: adiantamento de clientes')
@ApiUnitHeader()
@Controller({ path: 'finance/customer-advances', version: '1' })
@RequirePermission('finance.read')
export class CustomerAdvancesController {
  constructor(
    private readonly advances: CustomerAdvancesService,
    private readonly idempotency: IdempotencyService,
  ) {}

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

  @Post('customers/search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'searchCustomerAdvanceCustomers',
    summary: 'Crédito disponível (ou o que falta receber) por cliente, do maior para o menor (cursor)',
    description: 'O texto vai no corpo porque pode ser o nome de uma pessoa.',
  })
  @ResponseSchema(CustomerAdvanceCustomerPageSchema, { description: 'Página de clientes' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed')
  customers(
    @Body({ schema: CustomerAdvanceCustomerSearchSchema }) body: CustomerAdvanceCustomerSearchParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<CustomerAdvanceCustomerPage> {
    return this.advances.customers(auth, body);
  }

  @Get('customers/:kind/:id')
  @ApiOperation({
    operationId: 'getCustomerAdvanceStatement',
    summary: 'Extrato do cliente: entradas, usos, devoluções e estornos, com o saldo depois de cada um',
  })
  @ResponseSchema(CustomerAdvanceStatementSchema, { description: 'Extrato do cliente' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  statement(
    @Param('kind', { schema: CustomerAdvanceCustomerRefSchema.shape.kind }) kind: 'person' | 'company',
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CustomerAdvanceStatementQuerySchema }) query: CustomerAdvanceStatementQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<CustomerAdvanceStatement> {
    return this.advances.statement(auth, kind, id, query.unitId);
  }

  @Post('offsets')
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createCustomerCreditOffset',
    summary: 'Encontro de contas: o crédito de uma empresa abate uma fatura dela, sem dinheiro',
  })
  @ResponseSchema(CustomerCreditOffsetSchema, {
    status: HttpStatus.CREATED,
    description: 'Crédito e fatura depois da baixa',
  })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'finance.account_inactive',
    'finance.invalid_transition',
    'finance.settlement_exceeds_open',
  )
  offset(
    @Body({ schema: CustomerCreditOffsetRequestSchema }) body: CustomerCreditOffsetInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CustomerCreditOffset> {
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
      () => this.advances.offset(auth, meta.client, body),
      { idOf: (o) => o.batchId, reload: (id) => this.advances.getOffset(auth, id) },
    );
  }
}
