import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CompanyContract,
  CompanyContractCreateRequestSchema,
  type CompanyContractListQueryParsed,
  CompanyContractListQuerySchema,
  type CompanyContractPage,
  CompanyContractPageSchema,
  type CompanyContractReasonRequest,
  CompanyContractReasonRequestSchema,
  CompanyContractSchema,
  CompanyContractUpdateRequestSchema,
  ContractWithholdingUpdateRequestSchema,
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
  type CompanyContractCreateInput,
  CompanyContractsService,
  type CompanyContractUpdateInput,
  type ContractWithholdingUpdateInput,
} from './company-contracts.service.js';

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

  @Post()
  @RequirePermission('companies.manage', MANAGE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createCompanyContract',
    summary: 'Cria um contrato de empresa (rascunho)',
    description: 'Ativar exige ao menos um preço e a empresa ativa.',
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
  @ApiOperation({ operationId: 'activateCompanyContract', summary: 'Ativa o contrato (rascunho → ativo)' })
  @ResponseSchema(CompanyContractSchema, { description: 'Contrato ativado' })
  @ApiProblems(...TRANSITION_PROBLEMS, 'contract.prices_required', 'company.inactive')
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
