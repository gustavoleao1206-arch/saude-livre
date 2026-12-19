import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type Supplier,
  type SupplierCnpjLookup,
  SupplierCnpjLookupRequestSchema,
  SupplierCnpjLookupSchema,
  SupplierCreateRequestSchema,
  type SupplierListQueryParsed,
  SupplierListQuerySchema,
  type SupplierNoteHint,
  SupplierNoteHintSchema,
  type SupplierPage,
  SupplierPageSchema,
  SupplierSchema,
  SupplierUpdateRequestSchema,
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
import { SupplierCnpjLookupService } from './supplier-cnpj-lookup.service.js';
import { type SupplierCreateInput, SuppliersService, type SupplierUpdateInput } from './suppliers.service.js';

const MANAGE = { scope: 'network' } as const;

/** Fornecedores da rede (M03 2.4.3). Ler: `suppliers.read`; gerir: `suppliers.manage` (rede). */
@ApiTags('suprimentos: fornecedores')
@ApiUnitHeader()
@Controller({ path: 'suppliers', version: '1' })
@RequirePermission('suppliers.read')
export class SuppliersController {
  constructor(
    private readonly suppliers: SuppliersService,
    private readonly idempotency: IdempotencyService,
    private readonly cnpjLookup: SupplierCnpjLookupService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listSuppliers',
    summary: 'Lista os fornecedores (busca por razão social, nome fantasia ou CNPJ; filtro pela licença)',
  })
  @ResponseSchema(SupplierPageSchema, { description: 'Página de fornecedores, em ordem de razão social' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: SupplierListQuerySchema }) query: SupplierListQueryParsed,
  ): Promise<SupplierPage> {
    return this.suppliers.list(auth, query);
  }

  @Post()
  @RequirePermission('suppliers.manage', MANAGE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createSupplier', summary: 'Cadastra um fornecedor' })
  @ResponseSchema(SupplierSchema, { status: HttpStatus.CREATED, description: 'Fornecedor cadastrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'supplier.cnpj_duplicate', 'conflict.idempotency')
  create(
    @Body({ schema: SupplierCreateRequestSchema }) body: SupplierCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Supplier> {
    // O contato é dado pessoal: a tabela de idempotência guarda só o id criado (precedente do M02).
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
      () => this.suppliers.create(auth, meta.client, body),
      { idOf: (s) => s.id, reload: (id) => this.suppliers.get(auth, id) },
    );
  }

  @Post('cnpj-lookup')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('suppliers.manage', MANAGE)
  @ApiOperation({
    operationId: 'lookupSupplierCnpj',
    summary:
      'Busca o fornecedor pelo CNPJ: o já cadastrado na rede ou os dados da Receita para preencher o cadastro (nada é gravado)',
  })
  @ResponseSchema(SupplierCnpjLookupSchema, { description: 'O fornecedor da rede ou os dados do cartão CNPJ' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'supplier.cnpj_lookup_limit_reached',
    'legal_entity.receita_unavailable',
    'legal_entity.receita_not_found',
  )
  lookupCnpj(
    @Body({ schema: SupplierCnpjLookupRequestSchema }) body: { readonly cnpj: string },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<SupplierCnpjLookup> {
    return this.cnpjLookup.lookup(auth, body.cnpj);
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getSupplier', summary: 'Detalhe de um fornecedor' })
  @ResponseSchema(SupplierSchema, { description: 'Fornecedor' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Supplier> {
    // Decisão 19: a leitura do detalhe com o contato (pessoa natural) fica na auditoria.
    return this.suppliers.get(auth, id, meta.client);
  }

  @Get(':id/note-hint')
  @RequirePermission('suppliers.manage', MANAGE)
  @ApiOperation({
    operationId: 'getSupplierNoteHint',
    summary: 'A UF, a inscrição estadual e o regime do fornecedor na última nota em XML, para o cadastro (ADR-0054)',
  })
  @ResponseSchema(SupplierNoteHintSchema, { description: 'Sugestão; nada é gravado' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  noteHint(@Param('id', { schema: UuidSchema }) id: string): Promise<SupplierNoteHint> {
    return this.suppliers.noteHint(id);
  }

  @Patch(':id')
  @RequirePermission('suppliers.manage', MANAGE)
  @ApiOperation({ operationId: 'updateSupplier', summary: 'Altera um fornecedor (o CNPJ não muda)' })
  @ResponseSchema(SupplierSchema, { description: 'Fornecedor alterado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: SupplierUpdateRequestSchema }) body: SupplierUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Supplier> {
    return this.suppliers.update(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('suppliers.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'deactivateSupplier',
    summary: 'Desativa um fornecedor',
    description: 'Sem pedido nem recebimento novo dele; o histórico continua.',
  })
  @ResponseSchema(SupplierSchema, { description: 'Fornecedor desativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Supplier> {
    return this.suppliers.setStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('suppliers.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateSupplier', summary: 'Reativa um fornecedor' })
  @ResponseSchema(SupplierSchema, { description: 'Fornecedor reativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Supplier> {
    return this.suppliers.setStatus(auth, meta.client, id, body.version, 'active');
  }
}
