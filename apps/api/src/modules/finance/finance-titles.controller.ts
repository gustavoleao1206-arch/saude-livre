import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type FinanceTitle,
  type FinanceTitleCancelRequest,
  FinanceTitleCancelRequestSchema,
  type FinanceTitleChargesAuthorizationRequest,
  FinanceTitleChargesAuthorizationRequestSchema,
  type FinanceTitleWriteOffRequest,
  FinanceTitleWriteOffRequestSchema,
  FinanceTitleCreateRequestSchema,
  type FinanceTitleList,
  type FinanceTitleNotReceivedRequest,
  FinanceTitleNotReceivedRequestSchema,
  type FinanceTitleListQueryParsed,
  FinanceTitleListQuerySchema,
  FinanceTitleListSchema,
  type FinanceTitlePage,
  FinanceTitlePageSchema,
  type FinanceTitlePaymentKey,
  FinanceTitlePaymentKeySchema,
  FinanceTitleSchema,
  type FinanceTitleSearchInput,
  FinanceTitleSearchRequestSchema,
  FinanceTitleSettledCreateRequestSchema,
  type FinanceTitleSummary,
  type FinanceTitleSummaryQuery,
  FinanceTitleSummaryQuerySchema,
  FinanceTitleSummarySchema,
  FinanceTitleUpdateRequestSchema,
  type FinanceVersionRequest,
  FinanceVersionRequestSchema,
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
  type FinanceTitleCreateInput,
  type FinanceTitleSettledCreateInput,
  FinanceTitlesService,
  type FinanceTitleUpdateInput,
} from './finance-titles.service.js';

const NETWORK = { scope: 'network' } as const;
const TITLE_PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'finance.invalid_transition',
] as const;

/**
 * Títulos a receber e a pagar (M06 2.4.10 e 2.4.11, Etapa 4b). Ler: `finance.read` nas unidades do título;
 * lançar, editar, conferir e ver a chave da devolução: `finance.write`; aprovar e cancelar: `finance.approve`
 * (rede), sempre outra pessoa.
 */
@ApiTags('financeiro: títulos')
@ApiUnitHeader()
@Controller({ path: 'finance/titles', version: '1' })
@RequirePermission('finance.read')
export class FinanceTitlesController {
  constructor(
    private readonly titles: FinanceTitlesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listFinanceTitles',
    summary: 'Títulos a receber e a pagar das unidades com `finance.read` (por vencimento)',
    description: 'Contraparte só por id (empresa, fornecedor, adquirente); nada pessoal na URL.',
  })
  @ResponseSchema(FinanceTitlePageSchema, { description: 'Página de títulos, do vencimento mais próximo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: FinanceTitleListQuerySchema }) query: FinanceTitleListQueryParsed,
  ): Promise<FinanceTitlePage> {
    return this.titles.list(auth, query);
  }

  @Get('summary')
  @ApiOperation({
    operationId: 'getFinanceTitleSummary',
    summary: 'Saldo em aberto por janela de vencimento (vencidas, hoje, próximos 7 dias, mais adiante, sem vencimento)',
  })
  @ResponseSchema(FinanceTitleSummarySchema, { description: 'Quantidade e saldo em aberto por janela' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  summary(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: FinanceTitleSummaryQuerySchema }) query: FinanceTitleSummaryQuery,
  ): Promise<FinanceTitleSummary> {
    return this.titles.summary(auth, query);
  }

  @Post('search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'searchFinanceTitles',
    summary: 'Lista de títulos com busca por texto e filtros (cursor)',
    description: 'O texto vai no corpo porque pode ser o nome de uma pessoa.',
  })
  @ResponseSchema(FinanceTitlePageSchema, { description: 'Página de títulos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed')
  search(
    @Body({ schema: FinanceTitleSearchRequestSchema }) body: FinanceTitleSearchInput,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FinanceTitlePage> {
    return this.titles.search(auth, body);
  }

  @Post()
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createFinanceTitle',
    summary: 'Lançamento manual a receber ou a pagar (com parcelas)',
    description: 'A pagar precisa da aprovação de outra pessoa (`finance.approve`) antes da baixa.',
  })
  @ResponseSchema(FinanceTitleListSchema, { status: HttpStatus.CREATED, description: 'Títulos lançados' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency')
  create(
    @Body({ schema: FinanceTitleCreateRequestSchema }) body: FinanceTitleCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitleList> {
    // A contraparte em texto pode ser uma pessoa: a idempotência guarda só o id criado.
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
      () => this.titles.create(auth, meta.client, body),
      { idOf: (list) => list.items[0]!.id, reload: (id) => this.titles.getGroup(auth, id) },
    );
  }

  @Post('received')
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createReceivedFinanceTitle',
    summary: 'Receita recebida: lança o título a receber e a baixa num passo só (decisão 36)',
  })
  @ResponseSchema(FinanceTitleSchema, { status: HttpStatus.CREATED, description: 'Título lançado e baixado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'finance.invalid_transition',
    'finance.settlement_exceeds_open',
    'finance.insufficient_balance',
    'conflict.idempotency',
  )
  received(
    @Body({ schema: FinanceTitleSettledCreateRequestSchema }) body: FinanceTitleSettledCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
    return this.settled(auth, meta, body, 'receivable');
  }

  @Post('paid')
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createPaidFinanceTitle',
    summary: 'Despesa já paga: lança o título a pagar e a baixa num passo só, com conferência posterior (decisão 37)',
  })
  @ResponseSchema(FinanceTitleSchema, { status: HttpStatus.CREATED, description: 'Título lançado e baixado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'finance.invalid_transition',
    'finance.settlement_exceeds_open',
    'finance.insufficient_balance',
    'conflict.idempotency',
  )
  paid(
    @Body({ schema: FinanceTitleSettledCreateRequestSchema }) body: FinanceTitleSettledCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
    return this.settled(auth, meta, body, 'payable');
  }

  private settled(
    auth: RequestAuth,
    meta: RequestMeta,
    body: FinanceTitleSettledCreateInput,
    direction: 'receivable' | 'payable',
  ): Promise<FinanceTitle> {
    // A contraparte em texto pode ser uma pessoa: a idempotência guarda só o id criado.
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
      () => this.titles.createSettled(auth, meta.client, direction, body),
      { idOf: (x) => x.id, reload: (id) => this.titles.get(auth, id) },
    );
  }

  @Post(':id/post-review')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'postReviewFinanceTitle',
    summary: 'Confere, por outra pessoa, a despesa lançada já paga (decisão 37)',
  })
  @ResponseSchema(FinanceTitleSchema, { description: 'Despesa conferida' })
  @ApiProblems(...TITLE_PROBLEMS, 'finance.self_approval')
  postReview(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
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
      () => this.titles.postReview(auth, meta.client, id, body.version),
      { idOf: (x) => x.id, reload: (x) => this.titles.get(auth, x) },
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getFinanceTitle', summary: 'Detalhe de um título' })
  @ResponseSchema(FinanceTitleSchema, { description: 'Título' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<FinanceTitle> {
    return this.titles.get(auth, id);
  }

  @Patch(':id')
  @RequirePermission('finance.write')
  @ApiOperation({
    operationId: 'updateFinanceTitle',
    summary: 'Altera um título do Financeiro (manual, nota, sistema anterior); o valor só "a conferir"',
  })
  @ResponseSchema(FinanceTitleSchema, { description: 'Título alterado' })
  @ApiProblems(...TITLE_PROBLEMS, 'accounting.month_closed')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceTitleUpdateRequestSchema }) body: FinanceTitleUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
    return this.titles.update(auth, meta.client, id, body);
  }

  @Post(':id/review')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reviewFinanceTitle', summary: 'Confere o título ("a conferir" → "em aberto")' })
  @ResponseSchema(FinanceTitleSchema, { description: 'Título conferido' })
  @ApiProblems(...TITLE_PROBLEMS, 'finance.category_required')
  review(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
    // Revisão da 4b (S6): a chave da intenção devolve o resultado da primeira execução ao reenvio.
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
      () => this.titles.review(auth, meta.client, id, body.version),
      { idOf: (x) => x.id, reload: (x) => this.titles.get(auth, x) },
    );
  }

  @Post(':id/approve')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'approveFinanceTitle',
    summary: 'Aprova a conta a pagar (outra pessoa, que não lançou nem conferiu)',
  })
  @ResponseSchema(FinanceTitleSchema, { description: 'Título aprovado para pagamento' })
  @ApiProblems(...TITLE_PROBLEMS, 'finance.self_approval')
  approve(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
    // Revisão da 4b (S6): a chave da intenção devolve o resultado da primeira execução ao reenvio.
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
      () => this.titles.approve(auth, meta.client, id, body.version),
      { idOf: (x) => x.id, reload: (x) => this.titles.get(auth, x) },
    );
  }

  @Post(':id/cancel')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancelFinanceTitle',
    summary: 'Cancela um título manual sem baixa (outra pessoa, com motivo)',
    description: 'Título de venda, devolução, cartão ou nota se cancela pela origem.',
  })
  @ResponseSchema(FinanceTitleSchema, { description: 'Título cancelado' })
  @ApiProblems(...TITLE_PROBLEMS, 'finance.self_approval')
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceTitleCancelRequestSchema }) body: FinanceTitleCancelRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
    // Revisão da 4b (S6): a chave da intenção devolve o resultado da primeira execução ao reenvio.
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
      () => this.titles.cancel(auth, meta.client, id, body.version, body.reason),
      { idOf: (x) => x.id, reload: (x) => this.titles.get(auth, x) },
    );
  }

  @Post(':id/write-off')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'writeOffFinanceTitle',
    summary: 'Abate o saldo que sobrou de um título pago em parte (decisão 31)',
    description:
      'Sem dinheiro, com motivo. Outra pessoa, que não lançou o título nem registrou as baixas dele; só nos títulos do Financeiro.',
  })
  @ResponseSchema(FinanceTitleSchema, { description: 'Título baixado com o abatimento' })
  @ApiProblems(...TITLE_PROBLEMS, 'finance.self_approval')
  writeOff(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceTitleWriteOffRequestSchema }) body: FinanceTitleWriteOffRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
    // Revisão da 4b (S6): a chave da intenção devolve o resultado da primeira execução ao reenvio.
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
      () => this.titles.writeOff(auth, meta.client, id, body.version, body.reason),
      { idOf: (x) => x.id, reload: (x) => this.titles.get(auth, x) },
    );
  }

  @Post(':id/charges-authorization')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'authorizeFinanceTitleCharges',
    summary: 'Autoriza a baixa a passar do teto de encargos ou descontos (decisão 29)',
    description:
      'A pagar: o máximo de juros + multa. A receber: o máximo de desconto + retenções (acima de 5 % do principal). Quem registra a baixa não pode ser quem autorizou.',
  })
  @ResponseSchema(FinanceTitleSchema, { description: 'Título com a autorização' })
  @ApiProblems(...TITLE_PROBLEMS)
  authorizeCharges(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceTitleChargesAuthorizationRequestSchema }) body: FinanceTitleChargesAuthorizationRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
    // Revisão da 4b (S6): a chave da intenção devolve o resultado da primeira execução ao reenvio.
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
      () => this.titles.authorizeCharges(auth, meta.client, id, body),
      { idOf: (x) => x.id, reload: (x) => this.titles.get(auth, x) },
    );
  }

  @Post(':id/not-received')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'markFinanceTitleNotReceived',
    summary: 'Marca o PIX ou a transferência do balcão como não recebido (decisão 28)',
    description:
      'Outra pessoa, que não recebeu o pagamento: o título é cancelado, o pagamento é anulado e a devolução pendente sobre ele é cancelada.',
  })
  @ResponseSchema(FinanceTitleSchema, { description: 'Título cancelado como não recebido' })
  @ApiProblems(...TITLE_PROBLEMS, 'finance.self_approval')
  notReceived(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceTitleNotReceivedRequestSchema }) body: FinanceTitleNotReceivedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitle> {
    // Revisão da 4b (S6): a chave da intenção devolve o resultado da primeira execução ao reenvio.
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
      () => this.titles.notReceived(auth, meta.client, id, body.version, body.reason),
      { idOf: (x) => x.id, reload: (x) => this.titles.get(auth, x) },
    );
  }

  @Post(':id/payment-key')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'revealFinanceTitlePaymentKey',
    summary: 'Mostra a chave PIX da devolução e o nome de quem deve recebê-la (auditado)',
  })
  @ResponseSchema(FinanceTitlePaymentKeySchema, { description: 'Chave PIX da devolução' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'finance.invalid_transition')
  paymentKey(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitlePaymentKey> {
    return this.titles.paymentKey(auth, meta.client, id);
  }
}
