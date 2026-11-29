import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CrmContact,
  CrmContactCreateRequestSchema,
  CrmContactHistoryQuerySchema,
  type CrmContactHistoryQueryParsed,
  CrmContactListPageSchema,
  type CrmContactListPage,
  CrmContactListQuerySchema,
  type CrmContactListQueryParsed,
  type CrmContactPage,
  CrmContactPageSchema,
  CrmContactSchema,
  type CrmContactVoidRequest,
  CrmContactVoidRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { type CrmContactCreateInput, CrmService } from './crm.service.js';

/** M11 — CRM comercial, modo A (ADR-0017): a lista de contatos da recepção. Dado de saúde e de contato. */
@ApiTags('crm')
@ApiUnitHeader()
@Controller({ path: 'crm', version: '1' })
export class CrmController {
  constructor(
    private readonly crm: CrmService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('contact-list')
  @RequirePermission('crm.read')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'getCrmContactList',
    summary:
      'Lista de contatos da unidade: doses compradas ou oportunidades, pelo cartão de vacinas e pelo consentimento (leitura auditada)',
  })
  @ResponseSchema(CrmContactListPageSchema, { description: 'Pessoas a contatar' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed')
  contactList(
    @Query({ schema: CrmContactListQuerySchema }) query: CrmContactListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CrmContactListPage> {
    return this.crm.contactList(auth, meta.client, query);
  }

  @Post('contacts')
  @RequirePermission('crm.contact')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createCrmContact',
    summary:
      'Registra o contato com uma pessoa da lista (sem texto livre); "não quer mais receber" revoga a finalidade',
  })
  @ResponseSchema(CrmContactSchema, { status: HttpStatus.CREATED, description: 'Contato registrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'crm.not_in_list', 'crm.channel_not_allowed')
  register(
    @Body({ schema: CrmContactCreateRequestSchema }) body: CrmContactCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CrmContact> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: true,
        required: true,
      },
      () => this.crm.register(auth, meta.client, body),
    );
  }

  @Post('contacts/:id/void')
  @RequirePermission('crm.contact')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'voidCrmContact',
    summary: 'Anula o registro do contato (motivo de lista fechada; fica no histórico, marcado)',
  })
  @ResponseSchema(CrmContactSchema, { description: 'Contato anulado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'crm.void_not_allowed')
  voidContact(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CrmContactVoidRequestSchema }) body: CrmContactVoidRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CrmContact> {
    return this.crm.voidContact(auth, meta.client, id, body.reason);
  }

  @Get('contacts')
  @RequirePermission('crm.read')
  @ApiOperation({ operationId: 'listCrmContacts', summary: 'Contatos registrados na unidade (cursor)' })
  @ResponseSchema(CrmContactPageSchema, { description: 'Contatos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  history(
    @Query({ schema: CrmContactHistoryQuerySchema }) query: CrmContactHistoryQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<CrmContactPage> {
    return this.crm.history(auth, query);
  }
}
