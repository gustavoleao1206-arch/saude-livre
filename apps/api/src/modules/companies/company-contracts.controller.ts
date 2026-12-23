import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  type CompaniesSummary,
  type CompaniesSummaryQuery,
  CompaniesSummaryQuerySchema,
  CompaniesSummarySchema,
  type CompanyContract,
  CompanyContractCreateRequestSchema,
  type CompanyContractListQueryParsed,
  CompanyContractListQuerySchema,
  type CompanyContractPage,
  CompanyContractPageSchema,
  type CompanyContractReasonRequest,
  CompanyContractReasonRequestSchema,
  CompanyContractSchema,
  type CompanyContractSearchRequestParsed,
  CompanyContractSearchRequestSchema,
  CompanyContractUpdateRequestSchema,
  type CompanyHistory,
  CompanyHistorySchema,
  CONTRACT_DOCUMENT_TYPE,
  type ContractAmendmentApproveRequest,
  ContractAmendmentApproveRequestSchema,
  type ContractAmendmentRejectRequest,
  ContractAmendmentRejectRequestSchema,
  type ContractDocumentList,
  ContractDocumentListSchema,
  type ContractResponsibleList,
  ContractResponsibleListSchema,
  type ContractResponsibleRequest,
  ContractResponsibleRequestSchema,
  ContractWithholdingUpdateRequestSchema,
  UuidSchema,
  type VersionedRequest,
  VersionedRequestSchema,
} from '@sl/contracts';
import type { Response } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { attachmentDisposition } from '../stock/stock-sanitary.controller.js';
import {
  type CompanyContractCreateInput,
  CompanyContractsService,
  type CompanyContractUpdateInput,
  type ContractWithholdingUpdateInput,
} from './company-contracts.service.js';
import { CompanyRecordsService } from './company-records.service.js';
import { ContractAmendmentsService } from './contract-amendments.service.js';

const MANAGE = { scope: 'network' } as const;
const TRANSITION_PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'contract.invalid_transition',
] as const;

/**
 * Contratos de empresa (M05 2.4.9, Etapa 4b). Ler: `companies.read` nas unidades do contrato (ou de rede);
 * gerir: `companies.manage` (rede). Rascunho → ativo → encerrado; rascunho/ativo → cancelado só sem venda.
 */
@ApiTags('comercial: contratos de empresa')
@ApiUnitHeader()
@Controller({ path: 'company-contracts', version: '1' })
@RequirePermission('companies.read')
export class CompanyContractsController {
  constructor(
    private readonly contracts: CompanyContractsService,
    private readonly records: CompanyRecordsService,
    private readonly amendments: ContractAmendmentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listCompanyContracts',
    summary: 'Lista os contratos das unidades em que a pessoa tem `companies.read` (do mais novo ao mais antigo)',
  })
  @ResponseSchema(CompanyContractPageSchema, { description: 'Página de contratos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CompanyContractListQuerySchema }) query: CompanyContractListQueryParsed,
  ): Promise<CompanyContractPage> {
    return this.contracts.list(auth, query);
  }

  @Post('search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'searchCompanyContracts',
    summary: 'Busca contratos por empresa, CNPJ ou número, com os filtros da lista e a vigência',
    description: 'O texto vai no corpo, fora da URL.',
  })
  @ResponseSchema(CompanyContractPageSchema, { description: 'Página de contratos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed')
  search(
    @CurrentAuth() auth: RequestAuth,
    @Body({ schema: CompanyContractSearchRequestSchema }) body: CompanyContractSearchRequestParsed,
  ): Promise<CompanyContractPage> {
    return this.contracts.list(auth, body);
  }

  @Get('summary')
  @ApiOperation({
    operationId: 'getCompaniesSummary',
    summary: 'Empresas ativas, contratos vigentes, os que vencem em 30 dias e as importações a revisar',
    description: 'Dentro das unidades que a pessoa vê; com `unitId`, só o que a unidade atende.',
  })
  @ResponseSchema(CompaniesSummarySchema, { description: 'Números do topo da tela' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  summary(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CompaniesSummaryQuerySchema }) query: CompaniesSummaryQuery,
  ): Promise<CompaniesSummary> {
    return this.records.summary(auth, query.unitId);
  }

  @Get('responsibles')
  @RequirePermission('companies.manage', MANAGE)
  @ApiOperation({ operationId: 'listContractResponsibles', summary: 'Quem pode receber os avisos de um contrato' })
  @ResponseSchema(ContractResponsibleListSchema, { description: 'Pessoas ativas que leem empresas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  responsibles(): Promise<ContractResponsibleList> {
    return this.records.responsibles();
  }

  @Get('documents/:documentId/file')
  @RequirePermission('companies.manage', MANAGE)
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadContractDocument',
    summary: 'O PDF original do contrato ou do anexo (sempre como anexo, `no-store`)',
    description: 'A leitura fica na auditoria.',
  })
  @ApiProduces(CONTRACT_DOCUMENT_TYPE)
  @ApiOkResponse({
    description: 'O arquivo',
    content: { [CONTRACT_DOCUMENT_TYPE]: { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'resource.not_found')
  async download(
    @Param('documentId', { schema: UuidSchema }) documentId: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.records.download(auth, meta.client, documentId);
    res.status(200);
    res.setHeader('Content-Type', CONTRACT_DOCUMENT_TYPE);
    res.setHeader('Content-Disposition', attachmentDisposition(file.fileName));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(Buffer.from(file.data));
  }

  @Post()
  @RequirePermission('companies.manage', MANAGE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createCompanyContract',
    summary: 'Cria um contrato de empresa (rascunho)',
    description: 'Ativar exige ao menos um preço, a empresa ativa e outra pessoa.',
  })
  @ResponseSchema(CompanyContractSchema, { status: HttpStatus.CREATED, description: 'Contrato criado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'company.inactive', 'conflict.idempotency')
  create(
    @Body({ schema: CompanyContractCreateRequestSchema }) body: CompanyContractCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CompanyContract> {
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
      () => this.contracts.create(auth, meta.client, body),
      { idOf: (c) => c.id, reload: (id) => this.contracts.get(auth, id) },
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getCompanyContract', summary: 'Detalhe de um contrato, com os preços' })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<CompanyContract> {
    return this.contracts.get(auth, id);
  }

  @Get(':id/history')
  @RequirePermission('companies.manage', MANAGE)
  @ApiOperation({
    operationId: 'getCompanyContractHistory',
    summary: 'O que mudou no contrato, do mais novo ao mais antigo',
  })
  @ResponseSchema(CompanyHistorySchema, { description: 'Histórico' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  history(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<CompanyHistory> {
    return this.records.contractHistory(auth, id);
  }

  @Get(':id/documents')
  @RequirePermission('companies.manage', MANAGE)
  @ApiOperation({ operationId: 'listCompanyContractDocuments', summary: 'Os documentos do contrato, sem o conteúdo' })
  @ResponseSchema(ContractDocumentListSchema, { description: 'Documentos, do mais novo ao mais antigo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  documents(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
  ): Promise<ContractDocumentList> {
    return this.records.contractDocuments(auth, id);
  }

  @Put(':id/responsible')
  @RequirePermission('companies.manage', MANAGE)
  @ApiOperation({ operationId: 'setCompanyContractResponsible', summary: 'Troca quem recebe os avisos do contrato' })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato com a pessoa responsável' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  setResponsible(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ContractResponsibleRequestSchema }) body: ContractResponsibleRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CompanyContract> {
    return this.records.setResponsible(auth, meta.client, id, body.responsibleUserId);
  }

  @Post(':id/amendments/:amendmentId/approve')
  @RequirePermission('companies.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'approveContractAmendment',
    summary: 'Aprova o aditivo: as condições e a tabela nova passam a valer na data dele',
    description: 'Quem lançou o aditivo não aprova. As vendas anteriores não mudam.',
  })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato com o aditivo aprovado' })
  @ApiProblems(...TRANSITION_PROBLEMS, 'contract.self_approval')
  approveAmendment(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('amendmentId', { schema: UuidSchema }) amendmentId: string,
    @Body({ schema: ContractAmendmentApproveRequestSchema }) body: ContractAmendmentApproveRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CompanyContract> {
    return this.amendments.approve(auth, meta.client, id, amendmentId, body.version);
  }

  @Post(':id/amendments/:amendmentId/reject')
  @RequirePermission('companies.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'rejectContractAmendment',
    summary: 'Recusa o aditivo, com o motivo: o contrato continua como está',
  })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato sem a mudança' })
  @ApiProblems(...TRANSITION_PROBLEMS)
  rejectAmendment(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('amendmentId', { schema: UuidSchema }) amendmentId: string,
    @Body({ schema: ContractAmendmentRejectRequestSchema }) body: ContractAmendmentRejectRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CompanyContract> {
    return this.amendments.reject(auth, meta.client, id, amendmentId, body.version, body.reason);
  }

  @Patch(':id')
  @RequirePermission('companies.manage', MANAGE)
  @ApiOperation({
    operationId: 'updateCompanyContract',
    summary: 'Altera o rascunho do contrato (os preços, quando vêm, substituem a lista)',
  })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato alterado' })
  @ApiProblems(...TRANSITION_PROBLEMS)
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CompanyContractUpdateRequestSchema }) body: CompanyContractUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CompanyContract> {
    return this.contracts.update(auth, meta.client, id, body);
  }

  @Put(':id/withholding')
  @RequirePermission('companies.manage', MANAGE)
  @ApiOperation({
    operationId: 'updateCompanyContractWithholding',
    summary: 'Informa quem contrata e o que o cliente retém na fonte (rascunho ou ativo)',
    description: 'ADR-0057 §4. Percentual maior que zero pede o motivo. Vale para as próximas baixas.',
  })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato com a retenção' })
  @ApiProblems(...TRANSITION_PROBLEMS)
  updateWithholding(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ContractWithholdingUpdateRequestSchema }) body: ContractWithholdingUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CompanyContract> {
    return this.contracts.updateWithholding(auth, meta.client, id, body);
  }

  @Post(':id/activate')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('companies.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'activateCompanyContract',
    summary: 'Ativa o contrato (rascunho → ativo)',
    description: 'Quem lançou ou alterou o rascunho não ativa.',
  })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato ativado' })
  @ApiProblems(...TRANSITION_PROBLEMS, 'contract.prices_required', 'company.inactive', 'contract.self_approval')
  activate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CompanyContract> {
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
      () => this.contracts.activate(auth, meta.client, id, body.version),
      { idOf: (x) => x.id, reload: (x) => this.contracts.get(auth, x) },
    );
  }

  @Post(':id/end')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('companies.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'endCompanyContract',
    summary: 'Encerra o contrato (ativo → encerrado)',
    description: 'Sem venda nova; as doses já vendidas continuam valendo até o fim da vigência.',
  })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato encerrado' })
  @ApiProblems(...TRANSITION_PROBLEMS)
  end(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CompanyContractReasonRequestSchema }) body: CompanyContractReasonRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CompanyContract> {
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
      () => this.contracts.end(auth, meta.client, id, body.version, body.reason),
      { idOf: (x) => x.id, reload: (x) => this.contracts.get(auth, x) },
    );
  }

  @Post(':id/cancel')
  @ApiIdempotencyKey({ required: true })
  @RequirePermission('companies.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancelCompanyContract',
    summary: 'Cancela o contrato (rascunho ou ativo), só sem venda',
  })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato cancelado' })
  @ApiProblems(...TRANSITION_PROBLEMS, 'contract.has_sales')
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CompanyContractReasonRequestSchema }) body: CompanyContractReasonRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CompanyContract> {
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
      () => this.contracts.cancel(auth, meta.client, id, body.version, body.reason),
      { idOf: (x) => x.id, reload: (x) => this.contracts.get(auth, x) },
    );
  }
}
