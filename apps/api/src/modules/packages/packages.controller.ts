import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PackageOfferBookSchema,
  type PackageOfferBook,
  type PackageTerm,
  PackageTermDraftRequestSchema,
  type PackageTermList,
  PackageTermListSchema,
  PackageTermSchema,
  UuidSchema,
  VaccinePackageCreateRequestSchema,
  type VaccinePackageDetail,
  VaccinePackageDetailSchema,
  VaccinePackageListQuerySchema,
  type VaccinePackagePage,
  VaccinePackagePageSchema,
  type VaccinePackageStatusRequest,
  VaccinePackageStatusRequestSchema,
  VaccinePackageUpdateRequestSchema,
  VaccinePackageVersionCreateRequestSchema,
  VaccinePackageDuplicateRequestSchema,
  type VaccinePackagePricing,
  VaccinePackagePricingQuerySchema,
  VaccinePackagePricingSchema,
  type PatientPackageList,
  PatientPackageListSchema,
  PatientPackagesQuerySchema,
  type PackageDemand,
  type PackageDemandQuery,
  PackageDemandQuerySchema,
  PackageDemandSchema,
  type PackageReport,
  type PackageReportQuery,
  PackageReportQuerySchema,
  PackageReportSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import {
  type PackageTermDraftInput,
  PackagesService,
  type VaccinePackageCreateInput,
  type VaccinePackageListQueryParsed,
  type VaccinePackageUpdateInput,
  type VaccinePackageVersionCreateInput,
  type VaccinePackageDuplicateInput,
} from './packages.service.js';
import { PackageReportsService } from './package-reports.service.js';
import { PackageStatementService } from './package-statement.service.js';

const NETWORK = { scope: 'network' } as const;

/**
 * Catálogo de pacotes de vacinação da rede (M09, ADR-0016). Ler: `packages.read`; gerir: `packages.manage`
 * (rede, MFA). A composição é versionada: a venda (C-19) guarda a versão vendida.
 */
@ApiTags('pacotes')
@ApiUnitHeader()
@Controller({ path: 'vaccine-packages', version: '1' })
@RequirePermission('packages.read')
export class VaccinePackagesController {
  constructor(
    private readonly packages: PackagesService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listVaccinePackages', summary: 'Lista os pacotes, com a composição atual' })
  @ResponseSchema(VaccinePackagePageSchema, { description: 'Página de pacotes, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: VaccinePackageListQuerySchema }) query: VaccinePackageListQueryParsed,
  ): Promise<VaccinePackagePage> {
    return this.packages.list(auth, query);
  }

  @Post()
  @RequirePermission('packages.manage', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createVaccinePackage', summary: 'Cadastra um pacote com a primeira composição' })
  @ResponseSchema(VaccinePackageDetailSchema, { status: HttpStatus.CREATED, description: 'Pacote cadastrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'package.name_duplicate', 'conflict.idempotency')
  create(
    @Body({ schema: VaccinePackageCreateRequestSchema }) body: VaccinePackageCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinePackageDetail> {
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
      () => this.packages.create(auth, meta.client, body),
      { idOf: (p) => p.id, reload: (id) => this.packages.get(id) },
    );
  }

  @Get('offers')
  @ApiOperation({
    operationId: 'getPackageOfferBook',
    summary: 'Preços, termo, disponibilidade e referências de custo autorizadas na unidade',
  })
  @ResponseSchema(PackageOfferBookSchema, { description: 'Posição comercial dos pacotes' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  offers(
    @Query({ schema: VaccinePackagePricingQuerySchema }) query: { unitId: string },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<PackageOfferBook> {
    return this.packages.offers(auth, query.unitId);
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getVaccinePackage', summary: 'Detalhe do pacote, com todas as versões da composição' })
  @ResponseSchema(VaccinePackageDetailSchema, { description: 'Pacote' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string): Promise<VaccinePackageDetail> {
    return this.packages.get(id);
  }

  @Patch(':id')
  @RequirePermission('packages.manage', NETWORK)
  @ApiOperation({ operationId: 'updateVaccinePackage', summary: 'Altera nome, descrição e faixa etária' })
  @ResponseSchema(VaccinePackageDetailSchema, { description: 'Pacote alterado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'package.name_duplicate')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VaccinePackageUpdateRequestSchema }) body: VaccinePackageUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinePackageDetail> {
    return this.packages.update(auth, meta.client, id, body);
  }

  @Get(':id/pricing')
  @ApiOperation({
    operationId: 'getVaccinePackagePricing',
    summary: 'Resumo comercial na unidade: avulso × doses, a soma, o preço do pacote e o desconto',
  })
  @ResponseSchema(VaccinePackagePricingSchema, { description: 'Resumo comercial pela versão atual' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  pricing(
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: VaccinePackagePricingQuerySchema }) query: { unitId: string },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<VaccinePackagePricing> {
    return this.packages.pricing(auth, id, query.unitId);
  }

  @Post(':id/duplicate')
  @RequirePermission('packages.manage', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'duplicateVaccinePackage',
    summary: 'Cria um pacote novo com a composição e as condições da versão atual de outro',
  })
  @ResponseSchema(VaccinePackageDetailSchema, { status: HttpStatus.CREATED, description: 'Pacote novo' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'package.name_duplicate', 'conflict.idempotency')
  duplicate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VaccinePackageDuplicateRequestSchema }) body: VaccinePackageDuplicateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinePackageDetail> {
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
      () => this.packages.duplicate(auth, meta.client, id, body),
      { idOf: (p) => p.id, reload: (pid) => this.packages.get(pid) },
    );
  }

  @Post(':id/versions')
  @RequirePermission('packages.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'createVaccinePackageVersion',
    summary: 'Grava uma composição nova (a próxima versão); as vendas feitas continuam com a delas',
  })
  @ResponseSchema(VaccinePackageDetailSchema, { description: 'Pacote com a versão nova' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  createVersion(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VaccinePackageVersionCreateRequestSchema }) body: VaccinePackageVersionCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinePackageDetail> {
    return this.packages.createVersion(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('packages.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'deactivateVaccinePackage', summary: 'Desativa o pacote (não entra em venda nova)' })
  @ResponseSchema(VaccinePackageDetailSchema, { description: 'Pacote desativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VaccinePackageStatusRequestSchema }) body: VaccinePackageStatusRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinePackageDetail> {
    return this.packages.setStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('packages.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateVaccinePackage', summary: 'Reativa o pacote' })
  @ResponseSchema(VaccinePackageDetailSchema, { description: 'Pacote reativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VaccinePackageStatusRequestSchema }) body: VaccinePackageStatusRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<VaccinePackageDetail> {
    return this.packages.setStatus(auth, meta.client, id, body.version, 'active');
  }
}

/**
 * Termo do pacote (P9): versões publicadas pela rede, como os termos do M02. A venda (C-19) grava a versão
 * aceita. O texto passa pelo jurídico antes da publicação.
 */
@ApiTags('pacotes')
@ApiUnitHeader()
@RequireCsrfOnRead()
@Controller({ path: 'package-terms', version: '1' })
export class PackageTermsController {
  constructor(private readonly packages: PackagesService) {}

  @Get()
  @RequirePermission('packages.read')
  @ApiOperation({
    operationId: 'listPackageTerms',
    summary: 'Termos do pacote publicados (rascunhos só para quem gere o catálogo)',
  })
  @ResponseSchema(PackageTermListSchema, { description: 'Versão decrescente' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed')
  list(@CurrentAuth() auth: RequestAuth): Promise<PackageTermList> {
    return this.packages.listTerms(auth);
  }

  @Post()
  @RequirePermission('packages.manage', NETWORK)
  @ApiOperation({ operationId: 'draftPackageTerm', summary: 'Cria o rascunho da próxima versão do termo' })
  @ResponseSchema(PackageTermSchema, { status: HttpStatus.CREATED, description: 'Rascunho' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  draft(
    @Body({ schema: PackageTermDraftRequestSchema }) body: PackageTermDraftInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PackageTerm> {
    return this.packages.draftTerm(auth, meta.client, body);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('packages.manage', NETWORK)
  @ApiOperation({ operationId: 'publishPackageTerm', summary: 'Publica o rascunho do termo do pacote' })
  @ResponseSchema(PackageTermSchema, { description: 'Termo publicado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  publish(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PackageTerm> {
    return this.packages.publishTerm(auth, meta.client, id);
  }
}

/**
 * M09, C-26 (pedido de 28/11/2026): a aba "Meus pacotes" da ficha da pessoa, para quem vende ou aplica na unidade. Os
 * pacotes vendidos na unidade e os que valem nela (Q1, mesmo CNPJ), com uma linha por dose. Leitura auditada.
 */
@ApiTags('pacotes')
@ApiUnitHeader()
@Controller({ path: 'patients', version: '1' })
export class PatientPackagesController {
  constructor(private readonly statement: PackageStatementService) {}

  @Get(':id/packages')
  @RequirePermission(['sales.read', 'applications.write'])
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'listPatientPackages',
    summary:
      '"Meus pacotes": contratadas, aplicadas, disponíveis, próximo retorno, pago e a receber (leitura auditada)',
  })
  @ResponseSchema(PatientPackageListSchema, { description: 'Pacotes da pessoa que a unidade atende' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'resource.not_found')
  list(
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: PatientPackagesQuerySchema }) query: { unitId: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<PatientPackageList> {
    return this.statement.list(auth, meta.client, id, query.unitId);
  }
}

/**
 * M09, C-27 (pedido de 28/11/2026, seção 5): o resumo dos pacotes da unidade e a demanda para as compras. Só contagens e
 * valores, sem nomes de pessoas (as pessoas a chamar estão na lista "doses compradas" do CRM).
 */
@ApiTags('pacotes')
@ApiUnitHeader()
@Controller({ path: 'package-reports', version: '1' })
export class PackageReportsController {
  constructor(private readonly reports: PackageReportsService) {}

  @Get('summary')
  @RequirePermission(['sales.read', 'reports.read'])
  @ApiOperation({
    operationId: 'getPackageReport',
    summary: 'Resumo dos pacotes da unidade no período: vendidos, recebido e a receber, doses e pessoas a chamar',
  })
  @ResponseSchema(PackageReportSchema, { description: 'Resumo dos pacotes' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  summary(
    @Query({ schema: PackageReportQuerySchema }) query: PackageReportQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<PackageReport> {
    return this.reports.summary(auth, query);
  }

  @Get('demand')
  @RequirePermission(['stock.read', 'sales.read', 'reports.read'])
  @ApiOperation({
    operationId: 'getPackageDemand',
    summary: 'Demanda para as compras: doses a entregar, agendadas no período e o estoque por unidade, por vacina',
  })
  @ResponseSchema(PackageDemandSchema, { description: 'Demanda por vacina' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  demand(
    @Query({ schema: PackageDemandQuerySchema }) query: PackageDemandQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<PackageDemand> {
    return this.reports.demand(auth, query);
  }
}
