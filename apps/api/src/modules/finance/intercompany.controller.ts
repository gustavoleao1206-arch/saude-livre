import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  IntercompanyBalanceQuerySchema,
  IntercompanyBalanceSchema,
  IntercompanyClosingCreateSchema,
  type IntercompanyClosingListQueryParsed,
  IntercompanyClosingListQuerySchema,
  IntercompanyClosingPageSchema,
  IntercompanyClosingReverseSchema,
  IntercompanyClosingSchema,
  type IntercompanyEntryListQueryParsed,
  IntercompanyEntryListQuerySchema,
  IntercompanyEntryPageSchema,
  IntercompanyPositionSchema,
  IntercompanySettingsSchema,
  IntercompanySettingsUpdateSchema,
  type IntercompanySettlementInput,
  IntercompanySettlementRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { IntercompanyService } from './intercompany.service.js';

const NETWORK = { scope: 'network' } as const;
const CREATE = { statusCode: 201, storeResponse: true, required: true } as const;
const STEP = { statusCode: 200, storeResponse: true, required: true } as const;

/**
 * O acerto entre CNPJs da rede (M10c, ADR-0030): a chave da rede e a taxa, o extrato, a prévia, o fechamento mensal e o
 * estorno dele. Tudo de rede e sem pessoa.
 */
@ApiTags('financeiro: acerto entre CNPJs')
@ApiUnitHeader()
@Controller({ path: 'finance/intercompany', version: '1' })
@RequirePermission('finance.read', NETWORK)
export class IntercompanyController {
  constructor(
    private readonly intercompany: IntercompanyService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('settings')
  @RequirePermission(['finance.read', 'admin.settings.manage'], NETWORK)
  @ApiOperation({ operationId: 'getIntercompanySettings', summary: 'Chave da rede e taxa por dose entre CNPJs' })
  @ResponseSchema(IntercompanySettingsSchema, { description: 'Configuração do acerto entre CNPJs' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  settings() {
    return this.intercompany.settings();
  }

  @Patch('settings')
  @RequirePermission(['admin.settings.manage', 'finance.settings.manage'], NETWORK)
  @ApiOperation({
    operationId: 'updateIntercompanySettings',
    summary: 'Liga ou desliga a chave da rede (Administrador) ou muda a taxa por dose (Financeiro)',
  })
  @ResponseSchema(IntercompanySettingsSchema, { description: 'Configuração gravada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.version_conflict')
  updateSettings(
    @Body({ schema: IntercompanySettingsUpdateSchema }) body: z.output<typeof IntercompanySettingsUpdateSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.intercompany.updateSettings(auth, meta.client, body);
  }

  @Get('entries')
  @ApiOperation({ operationId: 'listIntercompanyEntries', summary: 'Extrato do acerto entre CNPJs (sem pessoa)' })
  @ResponseSchema(IntercompanyEntryPageSchema, { description: 'Página de linhas do acerto' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  entries(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: IntercompanyEntryListQuerySchema }) query: IntercompanyEntryListQueryParsed,
  ) {
    return this.intercompany.entries(auth, query);
  }

  @Get('position')
  @ApiOperation({
    operationId: 'getIntercompanyPosition',
    summary: 'Quem deve a quem hoje: o que ainda não foi fechado e o que falta pagar dos fechamentos, por par de CNPJs',
  })
  @ResponseSchema(IntercompanyPositionSchema, { description: 'Posição entre os CNPJs' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  position() {
    return this.intercompany.position();
  }

  @Get('balances')
  @ApiOperation({ operationId: 'getIntercompanyBalance', summary: 'Prévia do fechamento do mês, por par de CNPJs' })
  @ResponseSchema(IntercompanyBalanceSchema, { description: 'Saldos em aberto até o mês' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  balance(@Query({ schema: IntercompanyBalanceQuerySchema }) query: z.output<typeof IntercompanyBalanceQuerySchema>) {
    return this.intercompany.balance(query.competence);
  }

  @Get('closings')
  @ApiOperation({ operationId: 'listIntercompanyClosings', summary: 'Fechamentos mensais entre CNPJs' })
  @ResponseSchema(IntercompanyClosingPageSchema, { description: 'Página de fechamentos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  closings(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: IntercompanyClosingListQuerySchema }) query: IntercompanyClosingListQueryParsed,
  ) {
    return this.intercompany.closings(auth, query);
  }

  @Get('closings/:id')
  @ApiOperation({ operationId: 'getIntercompanyClosing', summary: 'Fechamento mensal, com os pares e os títulos' })
  @ResponseSchema(IntercompanyClosingSchema, { description: 'Fechamento' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  closing(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string) {
    return this.intercompany.closingById(auth, id);
  }

  @Post('closings')
  @RequirePermission('finance.intercompany.close', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'closeIntercompanyMonth',
    summary: 'Fecha o mês: um título a pagar no CNPJ devedor e um a receber no credor, por par',
  })
  @ResponseSchema(IntercompanyClosingSchema, { status: HttpStatus.CREATED, description: 'Fechamento criado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'intercompany.month_open',
    'intercompany.already_closed',
    'intercompany.nothing_to_close',
    'intercompany.no_unit',
  )
  close(
    @Body({ schema: IntercompanyClosingCreateSchema }) body: z.output<typeof IntercompanyClosingCreateSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.intercompany.close(auth, meta.client, body),
    );
  }

  @Post('closings/:id/settlements')
  @RequirePermission('finance.write', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'settleIntercompanyClosing',
    summary: 'Paga o acerto na conta do devedor e o recebe na do credor, numa operação só (inteiro ou em parte)',
    description: 'O CRM só registra: quem faz o pagamento é o banco. O estorno de uma das baixas desfaz as duas.',
  })
  @ResponseSchema(IntercompanyClosingSchema, { status: HttpStatus.CREATED, description: 'Fechamento depois do acerto' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'conflict.idempotency',
    'intercompany.closing_state',
    'finance.account_inactive',
    'finance.insufficient_balance',
    'finance.invalid_transition',
    'finance.settlement_exceeds_open',
    'finance.title_not_approved',
  )
  settle(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: IntercompanySettlementRequestSchema }) body: IntercompanySettlementInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...CREATE },
      () => this.intercompany.settle(auth, meta.client, id, body),
    );
  }

  @Post('closings/:id/reverse')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('finance.approve', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'reverseIntercompanyClosing',
    summary: 'Estorna o fechamento sem baixa (outra pessoa): cancela os títulos e devolve as linhas',
  })
  @ResponseSchema(IntercompanyClosingSchema, { description: 'Fechamento estornado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'resource.version_conflict',
    'intercompany.closing_state',
    'intercompany.closing_settled',
    'intercompany.self_reversal',
  )
  reverse(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: IntercompanyClosingReverseSchema }) body: z.output<typeof IntercompanyClosingReverseSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ) {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, ...STEP },
      () => this.intercompany.reverse(auth, meta.client, id, body),
    );
  }
}
