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
  type SaleAgreementList,
  SaleAgreementListSchema,
  type SaleAgreementQuery,
  SaleAgreementQuerySchema,
  SaleCancelRequestSchema,
  type SaleContext,
  SaleContextSchema,
  type SaleContextRequest,
  SaleContextRequestSchema,
  SaleExchangeRequestSchema,
  type SaleRefund,
  SaleRefundExecuteRequestSchema,
  SaleRefundListQuerySchema,
  type SaleRefundPage,
  SaleRefundPageSchema,
  SaleRefundRerouteRequestSchema,
  SaleRefundSchema,
  SaleRequestCreateRequestSchema,
  SalePackageSwapRequestSchema,
  type PackageSwapOptions,
  PackageSwapOptionsSchema,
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
  type SalesAlertList,
  SalesAlertListSchema,
  type SalesAlertQuery,
  SalesAlertQuerySchema,
  type SalesSummary,
  SalesSummaryQuerySchema,
  SalesSummarySchema,
  type SaleVersionRequest,
  SaleVersionRequestSchema,
  UuidSchema,
  SaleOtherUnitListSchema,
  type SaleOtherUnitList,
  type SaleOtherUnitQueryParsed,
  SaleOtherUnitQuerySchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import {
  SaleAdjustmentsService,
  type SaleRefundExecuteInput,
  type SaleRefundListQueryParsed,
  type SaleRefundRerouteInput,
  type SaleRequestCreateInput,
  type SalePackageSwapInput,
} from './sale-adjustments.service.js';
import { type SalePaymentCreateInput, SalePaymentsService } from './sale-payments.service.js';
import { SaleRequestsDispatcher } from './sale-requests.dispatcher.js';
import { SalesReportsService, type SalesSummaryQueryParsed } from './sales-reports.service.js';
import {
  type DoseEntitlementListQueryParsed,
  type EntitlementBeneficiaryInput,
  type SaleCancelInput,
  type SaleCreateInput,
  type SaleExchangeInput,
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
  // Venda à empresa (4b): contrato da unidade, ativo e na vigência, com a empresa ativa e o item no contrato.
  'contract.inactive',
  'contract.item_not_covered',
  'company.inactive',
  // M09 (ADR-0016): o pacote ativo, com termo publicado e o preço avulso de cada vacina.
  'package.inactive',
  'package.term_missing',
  'package.vaccine_without_price',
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
    private readonly adjustments: SaleAdjustmentsService,
    private readonly reports: SalesReportsService,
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

  @Post('context')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('sales.write')
  @ApiOperation({
    operationId: 'getSaleContext',
    summary: 'Disponibilidade na unidade, direitos, agenda e rascunhos para uma nova venda',
    description: 'Consulta sem efeito comercial. A pessoa é opcional e vai no corpo. Sem custos ou dados fiscais.',
  })
  @ResponseSchema(SaleContextSchema, { description: 'Posição para a venda. O servidor confere de novo ao confirmar.' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  context(
    @CurrentAuth() auth: RequestAuth,
    @Body({ schema: SaleContextRequestSchema }) body: SaleContextRequest,
  ): Promise<SaleContext> {
    return this.sales.context(auth, body);
  }

  @Get('other-units')
  @RequirePermission('sales.cash.operate')
  @ApiOperation({
    operationId: 'findSaleFromOtherUnit',
    summary: 'O caixa acha a venda de outra unidade do mesmo CNPJ pelo número e por quem paga (só o resumo, auditado)',
  })
  @ResponseSchema(SaleOtherUnitListSchema, { description: 'Vendas achadas (zero ou mais)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  findFromOtherUnit(
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Query({ schema: SaleOtherUnitQuerySchema }) query: SaleOtherUnitQueryParsed,
  ): Promise<SaleOtherUnitList> {
    return this.payments.findForCounter(auth, meta.client, query);
  }

  @Post()
  @RequirePermission('sales.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createSale',
    summary: 'Cria o rascunho (o preço vem da tabela vigente ou, na venda à empresa, do contrato)',
    description:
      'Venda à empresa (`customerKind` `company`): exige também `companies.read` na unidade e um contrato ativo e ' +
      'na vigência desta unidade; o beneficiário da vacina é opcional e a venda é paga pela fatura.',
  })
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

  @Get('agreements')
  @RequirePermission('sales.write')
  @ApiOperation({
    operationId: 'listSaleAgreements',
    summary: 'Os convênios que valem hoje na unidade para a venda à pessoa, com os preços',
    description: 'Só contrato ativo, na vigência, pago pelo beneficiário e com tabela aprovada.',
  })
  @ResponseSchema(SaleAgreementListSchema, { description: 'Convênios, pelo número do contrato' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  agreements(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SaleAgreementQuerySchema }) query: SaleAgreementQuery,
  ): Promise<SaleAgreementList> {
    return this.sales.agreements(auth, query.unitId);
  }

  @Get('summary')
  @ApiOperation({
    operationId: 'getSalesSummary',
    summary: 'Resumo do vendido (dia, item) e do recebido (operador e forma, só `sales.approve`)',
  })
  @ResponseSchema(SalesSummarySchema, { description: 'Linhas do agrupamento e o total' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  summary(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SalesSummaryQuerySchema }) query: SalesSummaryQueryParsed,
  ): Promise<SalesSummary> {
    return this.reports.summary(auth, query);
  }

  @Get('alerts')
  @ApiOperation({
    operationId: 'getSalesAlerts',
    summary: 'Alertas de vendas e caixa da unidade, para quem age sobre eles',
  })
  @ResponseSchema(SalesAlertListSchema, { description: 'Alertas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  alerts(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SalesAlertQuerySchema }) query: SalesAlertQuery,
  ): Promise<SalesAlertList> {
    return this.reports.alerts(auth, query.unitId);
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
    summary:
      'Recebe um pagamento no balcão (sessão de caixa aberta da pessoa, no dia, na unidade da venda ou noutra do mesmo CNPJ)',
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
      (sid) => this.payments.saleForCounter(auth, sid),
    );
  }

  @Post(':id/exchanges')
  @RequirePermission('sales.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'exchangeSaleItems',
    summary: 'Troca de itens sem devolução (o novo total cobre o pago; desconto na alçada)',
  })
  @ResponseSchema(SaleSchema, { description: 'Venda com a troca' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...SALE_PROBLEMS,
    'sale.request_pending',
    'sale.entitlement_not_cancellable',
    'sale.exchange_requires_refund',
    'sale.over_discount_limit',
    'conflict.idempotency',
  )
  exchange(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleExchangeRequestSchema }) body: SaleExchangeInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Sale> {
    return this.run(
      auth,
      meta,
      body,
      200,
      () => this.sales.exchange(auth, meta.client, id, body),
      (sid) => this.sales.get(auth, sid),
    );
  }

  @Post(':id/requests')
  @RequirePermission('sales.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createSaleRequest',
    summary: 'Pede a correção de um pagamento ou o cancelamento com devolução (aprova outra pessoa)',
  })
  @ResponseSchema(SaleRequestSchema, { status: HttpStatus.CREATED, description: 'Pedido pendente' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...SALE_PROBLEMS,
    'sale.request_pending',
    'sale.entitlement_not_cancellable',
    'sale.refund_plan_mismatch',
    'cash.session_not_open',
    'conflict.idempotency',
  )
  createRequest(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleRequestCreateRequestSchema }) body: SaleRequestCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleRequest> {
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
      () => this.adjustments.createRequest(auth, meta.client, id, body),
      { idOf: (r) => r.id, reload: (rid) => this.sales.getRequest(auth, rid) },
    );
  }

  @Post(':id/package-swap')
  @RequirePermission('sales.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createSalePackageSwap',
    summary:
      'Pede a troca da vacina de uma dose pendente do pacote por outra da mesma linha do cartão (aprovação de outra pessoa)',
  })
  @ResponseSchema(SaleRequestSchema, { status: HttpStatus.CREATED, description: 'Pedido pendente' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...SALE_PROBLEMS,
    'sale.request_pending',
    'sale.entitlement_not_cancellable',
    'package.swap_other_line',
    'conflict.idempotency',
  )
  createPackageSwap(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SalePackageSwapRequestSchema }) body: SalePackageSwapInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleRequest> {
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
      () => this.adjustments.createRequest(auth, meta.client, id, { kind: 'package_swap', ...body }),
      { idOf: (r) => r.id, reload: (rid) => this.sales.getRequest(auth, rid) },
    );
  }

  @Post(':id/receipts/:paymentId/print')
  @RequirePermission('sales.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'printSalePaymentReceipt',
    summary: 'Recibo do pagamento para impressão; a partir da segunda impressão, 2ª via',
  })
  @ResponseSchema(SaleReceiptSchema, { description: 'Recibo (não é nota fiscal)' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'sale.invalid_transition')
  printReceipt(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('paymentId', { schema: UuidSchema }) paymentId: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleReceipt> {
    return this.payments.paymentReceipt(auth, meta.client, id, paymentId);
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
    'sale.price_changed',
    'sale.payer_incomplete',
    'sale.beneficiary_required',
    'sale.entitlement_not_cancellable',
    'package.swap_other_line',
    'cash.session_not_open',
    'contract.inactive',
    'company.inactive',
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

/** Direitos de dose (2.1.4): consulta (também pela fila de aplicação) e troca do beneficiário de uma dose pendente. */
@ApiTags('vendas')
@ApiUnitHeader()
@Controller({ path: 'dose-entitlements', version: '1' })
@RequirePermission('sales.read')
export class DoseEntitlementsController {
  constructor(
    private readonly sales: SalesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /** A fila da sala de vacina (M08, ADR-0013) também lê: quem aplica (`applications.write`) não vê vendas. */
  @Get()
  @RequirePermission(['sales.read', 'applications.write'])
  @ApiOperation({ operationId: 'listDoseEntitlements', summary: 'Direitos de dose vendidos na unidade' })
  @ResponseSchema(DoseEntitlementPageSchema, { description: 'Direitos de dose' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: DoseEntitlementListQuerySchema }) query: DoseEntitlementListQueryParsed,
  ): Promise<DoseEntitlementPage> {
    return this.sales.entitlements(auth, query);
  }

  /** M09 (P6): as vacinas da mesma linha do cartão para a troca da dose do pacote, sem ler o catálogo do estoque. */
  @Get(':id/package-swap-options')
  @RequirePermission('sales.write')
  @ApiOperation({
    operationId: 'listPackageSwapOptions',
    summary: 'Vacinas ativas da mesma linha do cartão para trocar a dose do pacote',
  })
  @ResponseSchema(PackageSwapOptionsSchema, { description: 'Vacinas da mesma linha, menos a atual' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  packageSwapOptions(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<PackageSwapOptions> {
    return this.sales.packageSwapOptions(auth, id);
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

/** Devoluções (2.4.8): executar no balcão (`sales.write`) e trocar a forma (`sales.approve`, outra pessoa). */
@ApiTags('vendas')
@ApiUnitHeader()
@Controller({ path: 'sale-refunds', version: '1' })
@RequirePermission('sales.read')
export class SaleRefundsController {
  constructor(
    private readonly adjustments: SaleAdjustmentsService,
    private readonly payments: SalePaymentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private run(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    work: () => Promise<SaleRefund>,
  ): Promise<SaleRefund> {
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
      { idOf: (r) => r.id, reload: (id) => this.adjustments.getRefund(auth, id) },
    );
  }

  @Get()
  @ApiOperation({ operationId: 'listSaleRefunds', summary: 'Devoluções da unidade (situação)' })
  @ResponseSchema(SaleRefundPageSchema, { description: 'Devoluções, da mais nova para a mais antiga' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SaleRefundListQuerySchema }) query: SaleRefundListQueryParsed,
  ): Promise<SaleRefundPage> {
    return this.adjustments.refunds(auth, query);
  }

  @Post(':id/execute')
  @RequirePermission('sales.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'executeSaleRefund',
    summary: 'Executa a devolução: dinheiro do caixa, estorno no cartão (NSU) ou conta a pagar por PIX',
  })
  @ResponseSchema(SaleRefundSchema, { description: 'Devolução feita ou com o Financeiro' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'sale.invalid_transition',
    'sale.unit_mismatch',
    'sale.payment_unconfirmed',
    'cash.session_required',
    'cash.session_not_open',
    'cash.session_day_over',
    'cash.insufficient_balance',
    'conflict.idempotency',
  )
  execute(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleRefundExecuteRequestSchema }) body: SaleRefundExecuteInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleRefund> {
    return this.run(auth, meta, body, () => this.adjustments.execute(auth, meta.client, id, body));
  }

  @Post(':id/reroute')
  @RequirePermission('sales.approve')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'rerouteSaleRefund', summary: 'Troca a forma de uma devolução pendente (outra pessoa)' })
  @ResponseSchema(SaleRefundSchema, { description: 'A nova devolução pendente' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'sale.invalid_transition',
    'sale.self_approval',
    'conflict.idempotency',
  )
  reroute(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SaleRefundRerouteRequestSchema }) body: SaleRefundRerouteInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleRefund> {
    return this.run(auth, meta, body, () => this.adjustments.reroute(auth, meta.client, id, body));
  }

  @Post(':id/receipt/print')
  @RequirePermission('sales.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'printSaleRefundReceipt',
    summary: 'Comprovante da devolução em dinheiro, para a assinatura do cliente (2ª via marcada)',
  })
  @ResponseSchema(SaleReceiptSchema, { description: 'Comprovante (não é nota fiscal)' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  printReceipt(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SaleReceipt> {
    return this.payments.refundReceipt(auth, meta.client, id);
  }
}
