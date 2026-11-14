import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type DoseEntitlement,
  DoseEntitlementListQuerySchema,
  type DoseEntitlementPage,
  DoseEntitlementPageSchema,
  DoseEntitlementSchema,
  EntitlementBeneficiaryRequestSchema,
  type Sale,
  SaleCancelRequestSchema,
  SalePaymentCreateRequestSchema,
  type SaleReceipt,
  SaleReceiptSchema,
  SaleCreateRequestSchema,
  SaleListQuerySchema,
  type SalePage,
  SalePageSchema,
  type SaleRequest,
  SaleRequestApproveRequestSchema,
  SaleRequestListQuerySchema,
  type SaleRequestPage,
  SaleRequestPageSchema,
  SaleRequestRejectRequestSchema,
  SaleRequestSchema,
  SaleSchema,
  SaleUpdateRequestSchema,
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
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { type SalePaymentCreateInput, SalePaymentsService } from './sale-payments.service.js';
import { SaleRequestsDispatcher } from './sale-requests.dispatcher.js';
import {
  type DoseEntitlementListQueryParsed,
  type EntitlementBeneficiaryInput,
  type SaleCancelInput,
  type SaleCreateInput,
  type SaleListQueryParsed,
  type SaleRequestApproveInput,
  type SaleRequestListQueryParsed,
  type SaleRequestRejectInput,
  SalesService,
  type SaleUpdateInput,
} from './sales.service.js';

const SALE_PROBLEMS = [
  'resource.not_found',
  'resource.version_conflict',
  'sale.invalid_transition',
  'sale.price_not_found',
  'sale.beneficiary_required',
  'sale.payer_incomplete',
] as const;

/**
 * Vendas (Etapa 4a, 2.4.2 a 2.4.5). Ler: `sales.read`; vender: `sales.write`. LGPD: a venda liga a
 * pessoa à vacina; pessoa só por id nos filtros, sem CPF nas respostas.
 */
@ApiTags('vendas')
@ApiUnitHeader()
@Controller({ path: 'sales', version: '1' })
@RequirePermission('sales.read')
export class SalesController {
  constructor(
    private readonly sales: SalesService,
    private readonly payments: SalePaymentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private run<T extends { id: string }>(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    statusCode: number,
    work: () => Promise<T>,
    reload: (id: string) => Promise<T>,
  ): Promise<T> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode,
        storeResponse: false,
        required: true,
      },
      work,
      { idOf: (r) => r.id, reload },
    );
  }

  @Get()
  @ApiOperation({ operationId: 'listSales', summary: 'Vendas da unidade (pessoa só por id)' })
  @ResponseSchema(SalePageSchema, { description: 'Vendas, da mais nova para a mais antiga' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SaleListQuerySchema }) query: SaleListQueryParsed,
  ): Promise<SalePage> {
    return this.sales.list(auth, query);
  }

  @Post()
  @RequirePermission('sales.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createSale', summary: 'Cria o rascunho (o preço vem da tabela vigente)' })
  @ResponseSchema(SaleSchema, { status: HttpStatus.CREATED, description: 'Rascunho' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...SALE_PROBLEMS, 'conflict.idempotency')
  create(
    @Body({ schema: SaleCreateRequestSchema }) body: SaleCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Sale> {
    return this.run(
      auth,
      meta,
      body,
      201,
      () => this.sales.create(auth, meta.client, body),
      (id) => this.sales.get(auth, id),
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getSale', summary: 'Detalhe da venda' })
  @ResponseSchema(SaleSchema, { description: 'Venda' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<Sale> {
    return this.sales.get(auth, id);
  }

  @Patch(':id')
  @RequirePermission('sales.write')
  @ApiOperation({ operationId: 'updateSale', summary: 'Altera o rascunho' })
  @ResponseSchema(SaleSchema, { description: 'Rascunho alterado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...SALE_PROBLEMS)
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleUpdateRequestSchema }) body: SaleUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Sale> {
    return this.sales.update(auth, meta.client, id, body);
  }

  @Post(':id/confirm')
  @RequirePermission('sales.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'confirmSale',
    summary: 'Confirma (dentro da alçada) ou pede aprovação do desconto (acima dela ou cortesia)',
  })
  @ResponseSchema(SaleSchema, { description: 'Venda confirmada ou aguardando aprovação' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...SALE_PROBLEMS, 'sale.price_changed', 'conflict.idempotency')
  confirm(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleVersionRequestSchema }) body: SaleVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Sale> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.sales.confirm(auth, meta.client, id, body.version),
      (sid) => this.sales.get(auth, sid),
    );
  }

  @Post(':id/discard')
  @RequirePermission('sales.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'discardSale', summary: 'Descarta o rascunho' })
  @ResponseSchema(SaleSchema, { description: 'Rascunho descartado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...SALE_PROBLEMS, 'conflict.idempotency')
  discard(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleVersionRequestSchema }) body: SaleVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Sale> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.sales.discard(auth, meta.client, id, body.version),
      (sid) => this.sales.get(auth, sid),
    );
  }

  @Post(':id/cancel')
  @RequirePermission('sales.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'cancelSale',
    summary: 'Cancela venda confirmada sem pagamento (doses ainda pendentes)',
  })
  @ResponseSchema(SaleSchema, { description: 'Venda cancelada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...SALE_PROBLEMS, 'sale.entitlement_not_cancellable', 'conflict.idempotency')
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleCancelRequestSchema }) body: SaleCancelInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Sale> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.sales.cancel(auth, meta.client, id, body),
      (sid) => this.sales.get(auth, sid),
    );
  }

  @Post(':id/payments')
  @RequirePermission('sales.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'receiveSalePayment',
    summary: 'Recebe um pagamento no balcão (sessão de caixa aberta da pessoa, no dia, na unidade da venda)',
  })
  @ResponseSchema(SaleSchema, { status: HttpStatus.CREATED, description: 'Venda com o pagamento' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'sale.invalid_transition',
    'sale.unit_mismatch',
    'sale.payment_exceeds_balance',
    'sale.duplicate_payment_reference',
    'cash.session_required',
    'cash.session_not_open',
    'cash.session_day_over',
    'finance.account_inactive',
    'finance.entity_mismatch',
    'conflict.idempotency',
  )
  receivePayment(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SalePaymentCreateRequestSchema }) body: SalePaymentCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Sale> {
    return this.run(
      auth,
      meta,
      body,
      201,
      () => this.payments.receive(auth, meta.client, id, body),
      (sid) => this.sales.get(auth, sid),
    );
  }

  @Get(':id/receipts/:paymentId')
  @ApiOperation({
    operationId: 'getSaleReceipt',
    summary: 'Recibo do pagamento (ou comprovante da devolução); a partir da segunda impressão, 2ª via',
  })
  @ResponseSchema(SaleReceiptSchema, { description: 'Recibo para impressão (não é nota fiscal)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  receipt(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('paymentId', { schema: UuidSchema }) paymentId: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleReceipt> {
    return this.payments.receipt(auth, meta.client, id, paymentId);
  }
}

/** Fila de aprovações da venda (desconto, correção, cancelamento): decide outra pessoa com `sales.approve`. */
@ApiTags('vendas')
@ApiUnitHeader()
@Controller({ path: 'sale-requests', version: '1' })
@RequirePermission('sales.read')
export class SaleRequestsController {
  constructor(
    private readonly sales: SalesService,
    private readonly dispatcher: SaleRequestsDispatcher,
    private readonly idempotency: IdempotencyService,
    private readonly db: TenantDb,
  ) {}

  private run(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    work: () => Promise<SaleRequest>,
  ): Promise<SaleRequest> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 200,
        storeResponse: false,
        required: true,
      },
      work,
      { idOf: (r) => r.id, reload: (id) => this.sales.getRequest(auth, id) },
    );
  }

  @Get()
  @ApiOperation({ operationId: 'listSaleRequests', summary: 'Pedidos de aprovação da unidade (`awaitingMyApproval`)' })
  @ResponseSchema(SaleRequestPageSchema, { description: 'Pedidos com tudo o que se aprova' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SaleRequestListQuerySchema }) query: SaleRequestListQueryParsed,
  ): Promise<SaleRequestPage> {
    return this.sales.requests(auth, query);
  }

  @Post(':id/approve')
  @RequirePermission('sales.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'approveSaleRequest',
    summary: 'Aprova o pedido (outra pessoa, na versão vista da venda)',
  })
  @ResponseSchema(SaleRequestSchema, { description: 'Pedido aprovado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'sale.invalid_transition',
    'sale.self_approval',
    'sale.over_discount_limit',
    'cash.session_not_open',
    'conflict.idempotency',
  )
  approve(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleRequestApproveRequestSchema }) body: SaleRequestApproveInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleRequest> {
    return this.run(auth, meta, body, async () => {
      await this.db.run((tx) => this.dispatcher.approve(tx, auth, meta.client, id, body));
      return this.sales.getRequest(auth, id);
    });
  }

  @Post(':id/reject')
  @RequirePermission('sales.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'rejectSaleRequest', summary: 'Rejeita o pedido (outra pessoa, com motivo)' })
  @ResponseSchema(SaleRequestSchema, { description: 'Pedido rejeitado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'sale.invalid_transition',
    'sale.self_approval',
    'conflict.idempotency',
  )
  reject(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleRequestRejectRequestSchema }) body: SaleRequestRejectInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleRequest> {
    return this.run(auth, meta, body, async () => {
      await this.db.run((tx) =>
        this.sales.closeDiscount(tx, auth, meta.client, id, { kind: 'reject', reason: body.reason }),
      );
      return this.sales.getRequest(auth, id);
    });
  }

  @Post(':id/withdraw')
  @RequirePermission('sales.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'withdrawSaleRequest', summary: 'O autor retira o próprio pedido' })
  @ResponseSchema(SaleRequestSchema, { description: 'Pedido retirado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'sale.invalid_transition', 'conflict.idempotency')
  withdraw(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleRequest> {
    return this.run(auth, meta, {}, async () => {
      await this.db.run((tx) => this.sales.closeDiscount(tx, auth, meta.client, id, { kind: 'withdraw' }));
      return this.sales.getRequest(auth, id);
    });
  }
}

/** Direitos de dose (2.1.4): consulta e troca do beneficiário de uma dose pendente. */
@ApiTags('vendas')
@ApiUnitHeader()
@Controller({ path: 'dose-entitlements', version: '1' })
@RequirePermission('sales.read')
export class DoseEntitlementsController {
  constructor(
    private readonly sales: SalesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listDoseEntitlements', summary: 'Direitos de dose vendidos na unidade' })
  @ResponseSchema(DoseEntitlementPageSchema, { description: 'Direitos de dose' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: DoseEntitlementListQuerySchema }) query: DoseEntitlementListQueryParsed,
  ): Promise<DoseEntitlementPage> {
    return this.sales.entitlements(auth, query);
  }

  @Post(':id/beneficiary')
  @RequirePermission('sales.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'changeEntitlementBeneficiary', summary: 'Troca o beneficiário de uma dose pendente' })
  @ResponseSchema(DoseEntitlementSchema, { description: 'Direito de dose' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'sale.entitlement_not_cancellable',
    'sale.beneficiary_required',
    'conflict.idempotency',
  )
  changeBeneficiary(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: EntitlementBeneficiaryRequestSchema }) body: EntitlementBeneficiaryInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<DoseEntitlement> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 200,
        storeResponse: false,
        required: true,
      },
      () => this.sales.changeBeneficiary(auth, meta.client, id, body),
      { idOf: (e) => e.id, reload: (eid) => this.sales.getEntitlement(auth, eid) },
    );
  }
}
