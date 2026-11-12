import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type ConsentTerm,
  ConsentTermDraftRequestSchema,
  type ConsentTermDraftRequest,
  type ConsentTermList,
  ConsentTermListSchema,
  ConsentTermSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ConsentsService } from './consents.service.js';

/**
 * Termos de consentimento (M02 2.4.6): textos com versão por finalidade, publicados pelo
 * administrador. A publicação grava os CNPJs controladores ativos (decisão 9).
 */
@ApiTags('pacientes: termos de consentimento')
@ApiUnitHeader()
@RequireCsrfOnRead()
@Controller({ path: 'consent-terms', version: '1' })
export class ConsentTermsController {
  constructor(private readonly consents: ConsentsService) {}

  @Get()
  @RequirePermission('patients.read')
  @ApiOperation({
    operationId: 'listConsentTerms',
    summary: 'Termos publicados (rascunhos só para quem gere as configurações da rede)',
  })
  @ResponseSchema(ConsentTermListSchema, { description: 'Por finalidade, versão decrescente' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed')
  list(@CurrentAuth() auth: RequestAuth): Promise<ConsentTermList> {
    return this.consents.listTerms(auth);
  }

  @Post()
  @RequirePermission('admin.settings.manage', { scope: 'network' })
  @ApiOperation({ operationId: 'draftConsentTerm', summary: 'Cria o rascunho da próxima versão de uma finalidade' })
  @ResponseSchema(ConsentTermSchema, { status: HttpStatus.CREATED, description: 'Rascunho' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  draft(
    @Body({ schema: ConsentTermDraftRequestSchema }) body: ConsentTermDraftRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ConsentTerm> {
    return this.consents.draftTerm(auth, meta.client, body);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('admin.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'publishConsentTerm',
    summary: 'Publica o rascunho (grava os CNPJs controladores ativos)',
  })
  @ResponseSchema(ConsentTermSchema, { description: 'Termo publicado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  publish(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ConsentTerm> {
    return this.consents.publishTerm(auth, meta.client, id);
  }
}
