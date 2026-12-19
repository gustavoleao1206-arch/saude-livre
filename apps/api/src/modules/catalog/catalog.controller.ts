import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  UuidSchema,
  type Vaccine,
  VaccineCreateRequestSchema,
  type VaccineListQueryParsed,
  VaccineListQuerySchema,
  type VaccinePage,
  VaccinePageSchema,
  type ItemNoteHint,
  ItemNoteHintSchema,
  type VaccineProduct,
  VaccineProductCreateRequestSchema,
  type VaccineProductListQueryParsed,
  VaccineProductListQuerySchema,
  type VaccineProductPage,
  VaccineProductPageSchema,
  VaccineProductSchema,
  VaccineProductUpdateRequestSchema,
  VaccineSchema,
  VaccineUpdateRequestSchema,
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
  CatalogService,
  type VaccineCreateInput,
  type VaccineProductCreateInput,
  type VaccineProductUpdateInput,
  type VaccineUpdateInput,
} from './catalog.service.js';

const MANAGE = { scope: 'network' } as const;

/** Vacinas da rede (M04 2.4.2). Ler: `stock.read`; gerir: `stock.catalog.manage` (rede, MFA). */
@ApiTags('suprimentos: catálogo')
@ApiUnitHeader()
@Controller({ path: 'vaccines', version: '1' })
@RequirePermission('stock.read')
export class VaccinesController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listVaccines', summary: 'Lista as vacinas (busca por nome ou sigla)' })
  @ResponseSchema(VaccinePageSchema, { description: 'Página de vacinas, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: VaccineListQuerySchema }) query: VaccineListQueryParsed,
  ): Promise<VaccinePage> {
    return this.catalog.listVaccines(auth, query);
  }

  @Post()
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createVaccine', summary: 'Cadastra uma vacina' })
  @ResponseSchema(VaccineSchema, { status: HttpStatus.CREATED, description: 'Vacina cadastrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'catalog.name_duplicate', 'conflict.idempotency')
  create(
    @Body({ schema: VaccineCreateRequestSchema }) body: VaccineCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Vaccine> {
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
      () => this.catalog.createVaccine(auth, meta.client, body),
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getVaccine', summary: 'Detalhe de uma vacina' })
  @ResponseSchema(VaccineSchema, { description: 'Vacina' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string): Promise<Vaccine> {
    return this.catalog.getVaccine(id);
  }

  @Patch(':id')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiOperation({ operationId: 'updateVaccine', summary: 'Altera nome, sigla ou via' })
  @ResponseSchema(VaccineSchema, { description: 'Vacina alterada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'catalog.name_duplicate')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VaccineUpdateRequestSchema }) body: VaccineUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Vaccine> {
    return this.catalog.updateVaccine(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'deactivateVaccine',
    summary: 'Desativa uma vacina',
    description: 'As apresentações continuam como estão; nenhuma apresentação nova entra nela.',
  })
  @ResponseSchema(VaccineSchema, { description: 'Vacina desativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Vaccine> {
    return this.catalog.setVaccineStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateVaccine', summary: 'Reativa uma vacina' })
  @ResponseSchema(VaccineSchema, { description: 'Vacina reativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Vaccine> {
    return this.catalog.setVaccineStatus(auth, meta.client, id, body.version, 'active');
  }
}

/** Apresentações comerciais (M04 2.4.2). Ler: `stock.read`; gerir: `stock.catalog.manage` (rede, MFA). */
@ApiTags('suprimentos: catálogo')
@ApiUnitHeader()
@Controller({ path: 'vaccine-products', version: '1' })
@RequirePermission('stock.read')
export class VaccineProductsController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listVaccineProducts',
    summary: 'Lista as apresentações (busca por nome comercial, fabricante, GTIN ou registro ANVISA)',
  })
  @ResponseSchema(VaccineProductPageSchema, { description: 'Página de apresentações, em ordem de nome comercial' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: VaccineProductListQuerySchema }) query: VaccineProductListQueryParsed,
  ): Promise<VaccineProductPage> {
    return this.catalog.listProducts(auth, query);
  }

  @Post()
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createVaccineProduct', summary: 'Cadastra uma apresentação' })
  @ResponseSchema(VaccineProductSchema, { status: HttpStatus.CREATED, description: 'Apresentação cadastrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'catalog.gtin_duplicate', 'catalog.product_inactive', 'conflict.idempotency')
  create(
    @Body({ schema: VaccineProductCreateRequestSchema }) body: VaccineProductCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccineProduct> {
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
      () => this.catalog.createProduct(auth, meta.client, body),
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getVaccineProduct', summary: 'Detalhe de uma apresentação' })
  @ResponseSchema(VaccineProductSchema, { description: 'Apresentação' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string): Promise<VaccineProduct> {
    return this.catalog.getProduct(id);
  }

  @Get(':id/note-hint')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiOperation({
    operationId: 'getVaccineProductNoteHint',
    summary:
      'O NCM, o CEST e a classificação da apresentação na última nota em XML, para preencher o cadastro (ADR-0054)',
  })
  @ResponseSchema(ItemNoteHintSchema, { description: 'Sugestão; nada é gravado' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  noteHint(@Param('id', { schema: UuidSchema }) id: string): Promise<ItemNoteHint> {
    return this.catalog.productNoteHint(id);
  }

  @Patch(':id')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @ApiOperation({
    operationId: 'updateVaccineProduct',
    summary: 'Altera uma apresentação',
    description: 'Depois do primeiro uso (`locked`), fatores, faixa e validade depois de aberto não mudam.',
  })
  @ResponseSchema(VaccineProductSchema, { description: 'Apresentação alterada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'catalog.gtin_duplicate',
    'catalog.locked_after_use',
  )
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VaccineProductUpdateRequestSchema }) body: VaccineProductUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccineProduct> {
    return this.catalog.updateProduct(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'deactivateVaccineProduct',
    summary: 'Desativa uma apresentação',
    description: 'Não entra em pedido novo; o saldo dos lotes continua.',
  })
  @ResponseSchema(VaccineProductSchema, { description: 'Apresentação desativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccineProduct> {
    return this.catalog.setProductStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('stock.catalog.manage', MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateVaccineProduct', summary: 'Reativa uma apresentação' })
  @ResponseSchema(VaccineProductSchema, { description: 'Apresentação reativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'catalog.product_inactive')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccineProduct> {
    return this.catalog.setProductStatus(auth, meta.client, id, body.version, 'active');
  }
}
