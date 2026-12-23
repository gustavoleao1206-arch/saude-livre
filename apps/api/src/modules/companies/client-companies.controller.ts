import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type ClientCompany,
  ClientCompanyCreateRequestSchema,
  type ClientCompanyListQueryParsed,
  ClientCompanyListQuerySchema,
  type ClientCompanySearchRequestParsed,
  ClientCompanySearchRequestSchema,
  type ClientCompanyPage,
  ClientCompanyPageSchema,
  ClientCompanySchema,
  ClientCompanyUpdateRequestSchema,
  type CompanyHistory,
  CompanyHistorySchema,
  type ContractDocumentList,
  ContractDocumentListSchema,
  UuidSchema,
  type VersionedRequest,
  VersionedRequestSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import {
  type ClientCompanyCreateInput,
  ClientCompaniesService,
  type ClientCompanyUpdateInput,
} from './client-companies.service.js';
import { CompanyRecordsService } from './company-records.service.js';

const MANAGE = { scope: 'network' } as const;

/**
 * Empresas clientes (M05 2.4.9, Etapa 4b). Ler: `companies.read` (lista mínima); gerir e ver o contato:
 * `companies.manage` (rede).
 */
@ApiTags('comercial: empresas clientes')
@ApiUnitHeader()
@Controller({ path: 'client-companies', version: '1' })
@RequirePermission('companies.read')
export class ClientCompaniesController {
  constructor(
    private readonly companies: ClientCompaniesService,
    private readonly records: CompanyRecordsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listClientCompanies',
    summary: 'Lista as empresas clientes (CNPJ, razão social, nome fantasia e situação)',
    description: 'Busca por razão social, nome fantasia ou CNPJ (dados da empresa, não pessoais).',
  })
  @ResponseSchema(ClientCompanyPageSchema, { description: 'Página de empresas, em ordem de razão social' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: ClientCompanyListQuerySchema }) query: ClientCompanyListQueryParsed,
  ): Promise<ClientCompanyPage> {
    return this.companies.list(auth, query);
  }

  @Post('search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'searchClientCompanies',
    summary: 'Busca empresas clientes por razão social, nome fantasia ou CNPJ',
    description: 'Decisão 32: o texto vai no corpo, fora da URL (a razão social de MEI costuma trazer nome e CPF).',
  })
  @ResponseSchema(ClientCompanyPageSchema, { description: 'Página de empresas, em ordem de razão social' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed')
  search(
    @CurrentAuth() auth: RequestAuth,
    @Body({ schema: ClientCompanySearchRequestSchema }) body: ClientCompanySearchRequestParsed,
  ): Promise<ClientCompanyPage> {
    return this.companies.list(auth, body);
  }

  @Post()
  @RequirePermission('companies.manage', MANAGE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createClientCompany', summary: 'Cadastra uma empresa cliente' })
  @ResponseSchema(ClientCompanySchema, { status: HttpStatus.CREATED, description: 'Empresa cadastrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'company.cnpj_duplicate', 'conflict.idempotency')
  create(
    @Body({ schema: ClientCompanyCreateRequestSchema }) body: ClientCompanyCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ClientCompany> {
    // O contato é dado pessoal: a tabela de idempotência guarda só o id criado.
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
      () => this.companies.create(auth, meta.client, body),
      { idOf: (c) => c.id, reload: (id) => this.companies.get(auth, id) },
    );
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'getClientCompany',
    summary: 'Detalhe de uma empresa cliente',
    description: 'O contato só para `companies.manage`, e essa leitura fica na auditoria.',
  })
  @ResponseSchema(ClientCompanySchema, { description: 'Empresa' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ClientCompany> {
    return this.companies.get(auth, id, meta.client);
  }

  @Get(':id/history')
  @RequirePermission('companies.manage', MANAGE)
  @ApiOperation({
    operationId: 'getClientCompanyHistory',
    summary: 'O que mudou no cadastro da empresa e nos contratos dela, do mais novo ao mais antigo',
  })
  @ResponseSchema(CompanyHistorySchema, { description: 'Histórico' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  history(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<CompanyHistory> {
    return this.records.companyHistory(auth, id);
  }

  @Get(':id/documents')
  @RequirePermission('companies.manage', MANAGE)
  @ApiOperation({
    operationId: 'listClientCompanyDocuments',
    summary: 'Os documentos dos contratos da empresa, sem o conteúdo',
  })
  @ResponseSchema(ContractDocumentListSchema, { description: 'Documentos, do mais novo ao mais antigo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  documents(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
  ): Promise<ContractDocumentList> {
    return this.records.companyDocuments(auth, id);
  }

  @Patch(':id')
  @RequirePermission('companies.manage', MANAGE)
  @ApiOperation({ operationId: 'updateClientCompany', summary: 'Altera uma empresa cliente (o CNPJ não muda)' })
  @ResponseSchema(ClientCompanySchema, { description: 'Empresa alterada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ClientCompanyUpdateRequestSchema }) body: ClientCompanyUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ClientCompany> {
    return this.companies.update(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('companies.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'deactivateClientCompany',
    summary: 'Desativa uma empresa cliente',
    description:
      'Sem contrato ativado nem venda nova para ela; os contratos ativos não se encerram e as doses vendidas continuam valendo.',
  })
  @ResponseSchema(ClientCompanySchema, { description: 'Empresa desativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ClientCompany> {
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
      () => this.companies.setStatus(auth, meta.client, id, body.version, 'inactive'),
      { idOf: (x) => x.id, reload: (x) => this.companies.get(auth, x) },
    );
  }

  @Post(':id/reactivate')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('companies.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateClientCompany', summary: 'Reativa uma empresa cliente' })
  @ResponseSchema(ClientCompanySchema, { description: 'Empresa reativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ClientCompany> {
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
      () => this.companies.setStatus(auth, meta.client, id, body.version, 'active'),
      { idOf: (x) => x.id, reload: (x) => this.companies.get(auth, x) },
    );
  }
}
