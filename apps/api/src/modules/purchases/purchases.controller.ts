import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type ProblemCode,
  type PurchaseApprovalLimitList,
  PurchaseApprovalLimitListSchema,
  PurchaseApprovalLimitsUpdateRequestSchema,
  type PurchaseOrder,
  PurchaseOrderCreateRequestSchema,
  type PurchaseOrderListQueryParsed,
  PurchaseOrderListQuerySchema,
  type PurchaseOrderPage,
  PurchaseOrderPageSchema,
  type PurchaseOrderReasonRequest,
  PurchaseOrderReasonRequestSchema,
  PurchaseOrderSchema,
  type PurchaseOrderTransitionRequest,
  PurchaseOrderTransitionRequestSchema,
  PurchaseOrderUpdateRequestSchema,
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
  type ApprovalLimitsInput,
  type PurchaseOrderCreateInput,
  PurchasesService,
  type PurchaseOrderUpdateInput,
} from './purchases.service.js';

const TRANSITION_PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'purchase.invalid_transition',
] as const satisfies readonly ProblemCode[];
const SUPPLIER_PROBLEMS = ['supplier.inactive', 'supplier.license_expired'] as const satisfies readonly ProblemCode[];

/**
 * Pedidos de compra (M03 2.4.4, rotas 4.2). As permissões são conferidas também na unidade DO PEDIDO
 * (o guard confere na unidade da requisição): ler `purchases.read`, escrever `purchases.write`,
 * aprovar e rejeitar `purchases.approve`.
 */
@ApiTags('suprimentos: compras')
@ApiUnitHeader()
@Controller({ path: 'purchase-orders', version: '1' })
@RequirePermission('purchases.read')
export class PurchaseOrdersController {
  constructor(
    private readonly purchases: PurchasesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listPurchaseOrders',
    summary: 'Lista os pedidos (situação, fornecedor, unidade, período e fila "aguardando minha aprovação")',
  })
  @ResponseSchema(PurchaseOrderPageSchema, { description: 'Página de pedidos, do mais novo ao mais antigo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: PurchaseOrderListQuerySchema }) query: PurchaseOrderListQueryParsed,
  ): Promise<PurchaseOrderPage> {
    return this.purchases.list(auth, query);
  }

  @Post()
  @RequirePermission('purchases.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createPurchaseOrder', summary: 'Cria um pedido em rascunho' })
  @ResponseSchema(PurchaseOrderSchema, { status: HttpStatus.CREATED, description: 'Pedido em rascunho' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...SUPPLIER_PROBLEMS, 'catalog.product_inactive', 'conflict.idempotency')
  create(
    @Body({ schema: PurchaseOrderCreateRequestSchema }) body: PurchaseOrderCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseOrder> {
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
      () => this.purchases.create(auth, meta.client, body),
      { idOf: (o) => o.id, reload: (id) => this.purchases.get(auth, id) },
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getPurchaseOrder', summary: 'Detalhe do pedido, com as ações do usuário atual' })
  @ResponseSchema(PurchaseOrderSchema, { description: 'Pedido' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<PurchaseOrder> {
    return this.purchases.get(auth, id);
  }

  @Patch(':id')
  @RequirePermission('purchases.write')
  @ApiOperation({ operationId: 'updatePurchaseOrder', summary: 'Altera o rascunho (itens substituem a lista)' })
  @ResponseSchema(PurchaseOrderSchema, { description: 'Pedido alterado' })
  @ApiProblems(...TRANSITION_PROBLEMS, ...SUPPLIER_PROBLEMS, 'catalog.product_inactive')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PurchaseOrderUpdateRequestSchema }) body: PurchaseOrderUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseOrder> {
    return this.purchases.update(auth, meta.client, id, body);
  }

  @Post(':id/submit')
  @RequirePermission('purchases.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'submitPurchaseOrder', summary: 'Submete o rascunho para aprovação' })
  @ResponseSchema(PurchaseOrderSchema, { description: 'Pedido submetido' })
  @ApiProblems(...TRANSITION_PROBLEMS, ...SUPPLIER_PROBLEMS)
  submit(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PurchaseOrderTransitionRequestSchema }) body: PurchaseOrderTransitionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseOrder> {
    return this.purchases.transition(auth, meta.client, id, 'submit', body);
  }

  @Post(':id/approve')
  @RequirePermission('purchases.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'approvePurchaseOrder',
    summary: 'Aprova o pedido submetido',
    description: 'Nunca por quem criou, editou ou submeteu; o total precisa caber na alçada do papel (o maior limite).',
  })
  @ResponseSchema(PurchaseOrderSchema, { description: 'Pedido aprovado' })
  @ApiProblems(
    ...TRANSITION_PROBLEMS,
    ...SUPPLIER_PROBLEMS,
    'purchase.self_approval',
    'purchase.over_limit',
    'purchase.no_limit_configured',
  )
  approve(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PurchaseOrderTransitionRequestSchema }) body: PurchaseOrderTransitionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseOrder> {
    return this.purchases.transition(auth, meta.client, id, 'approve', body);
  }

  @Post(':id/reject')
  @RequirePermission('purchases.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'rejectPurchaseOrder', summary: 'Rejeita o pedido submetido (volta a rascunho)' })
  @ResponseSchema(PurchaseOrderSchema, { description: 'Pedido rejeitado' })
  @ApiProblems(...TRANSITION_PROBLEMS, 'purchase.self_approval')
  reject(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PurchaseOrderReasonRequestSchema }) body: PurchaseOrderReasonRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseOrder> {
    return this.purchases.transition(auth, meta.client, id, 'reject', body);
  }

  @Post(':id/send')
  @RequirePermission('purchases.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'sendPurchaseOrder', summary: 'Marca o pedido aprovado como enviado ao fornecedor' })
  @ResponseSchema(PurchaseOrderSchema, { description: 'Pedido enviado' })
  @ApiProblems(...TRANSITION_PROBLEMS)
  send(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PurchaseOrderTransitionRequestSchema }) body: PurchaseOrderTransitionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseOrder> {
    return this.purchases.transition(auth, meta.client, id, 'send', body);
  }

  @Post(':id/cancel')
  @RequirePermission('purchases.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'cancelPurchaseOrder', summary: 'Cancela o pedido (antes do primeiro recebimento)' })
  @ResponseSchema(PurchaseOrderSchema, { description: 'Pedido cancelado' })
  @ApiProblems(...TRANSITION_PROBLEMS)
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PurchaseOrderReasonRequestSchema }) body: PurchaseOrderReasonRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseOrder> {
    return this.purchases.transition(auth, meta.client, id, 'cancel', body);
  }

  @Post(':id/close')
  @RequirePermission('purchases.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'closePurchaseOrder',
    summary: 'Encerra o saldo pendente de um pedido recebido em parte',
  })
  @ResponseSchema(PurchaseOrderSchema, { description: 'Pedido encerrado' })
  @ApiProblems(...TRANSITION_PROBLEMS)
  close(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: PurchaseOrderReasonRequestSchema }) body: PurchaseOrderReasonRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseOrder> {
    return this.purchases.transition(auth, meta.client, id, 'close', body);
  }
}

/** Alçadas de aprovação de compras (decisão 4): `admin.settings.manage` de rede. */
@ApiTags('suprimentos: compras')
@ApiUnitHeader()
@Controller({ path: 'settings/purchase-approval-limits', version: '1' })
@RequirePermission('admin.settings.manage', { scope: 'network' })
export class PurchaseApprovalLimitsController {
  constructor(private readonly purchases: PurchasesService) {}

  @Get()
  @ApiOperation({
    operationId: 'getPurchaseApprovalLimits',
    summary: 'Papéis que aprovam compras e a alçada de cada um',
  })
  @ResponseSchema(PurchaseApprovalLimitListSchema, { description: 'Alçadas por papel' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(): Promise<PurchaseApprovalLimitList> {
    return this.purchases.approvalLimits();
  }

  @Put()
  @ApiOperation({
    operationId: 'updatePurchaseApprovalLimits',
    summary: 'Substitui as alçadas (papel fora da lista fica sem alçada e não aprova)',
  })
  @ResponseSchema(PurchaseApprovalLimitListSchema, { description: 'Alçadas por papel' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  update(
    @Body({ schema: PurchaseApprovalLimitsUpdateRequestSchema }) body: ApprovalLimitsInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PurchaseApprovalLimitList> {
    return this.purchases.updateApprovalLimits(auth, meta.client, body);
  }
}
