import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  CATALOG_IMAGE_TYPES,
  CatalogAliasesUpdateRequestSchema,
  type CatalogClinical,
  CatalogClinicalCreateRequestSchema,
  CatalogClinicalReturnRequestSchema,
  CatalogClinicalSchema,
  type CatalogClinicalSheet,
  CatalogClinicalSheetSchema,
  CatalogClinicalUpdateRequestSchema,
  type CatalogCommercial,
  CatalogCommercialSchema,
  type CatalogCompare,
  type CatalogCompareQueryParsed,
  CatalogCompareQuerySchema,
  CatalogCompareSchema,
  type CatalogContextQueryParsed,
  CatalogContextQuerySchema,
  type CatalogHistoryPage,
  CatalogHistoryPageSchema,
  CatalogHistoryQuerySchema,
  type CatalogImage,
  type CatalogImageFileQuery,
  CatalogImageFileQuerySchema,
  type CatalogImageQuery,
  CatalogImageQuerySchema,
  CatalogImageSchema,
  type CatalogIndicators,
  type CatalogIndicatorsQueryParsed,
  CatalogIndicatorsQuerySchema,
  CatalogIndicatorsSchema,
  type CatalogIntegrations,
  CatalogIntegrationsSchema,
  type CatalogLeaflet,
  CatalogLeafletRequestSchema,
  CatalogLeafletSchema,
  type CatalogListQueryParsed,
  CatalogListQuerySchema,
  type CatalogSeenQuery,
  CatalogSeenQuerySchema,
  type CatalogProductPage,
  CatalogProductPageSchema,
  type CatalogSimilar,
  type CatalogSimilarQueryParsed,
  CatalogSimilarQuerySchema,
  CatalogSimilarSchema,
  type CatalogStock,
  CatalogStockSchema,
  type CatalogVaccineDetail,
  CatalogVaccineDetailSchema,
  type CatalogVaccinePage,
  CatalogVaccinePageSchema,
  type CursorQueryParsed,
  UuidSchema,
  type Vaccine,
  VaccineSchema,
  type VersionedRequest,
  VersionedRequestSchema,
} from '@sl/contracts';
import type { Request, Response } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import {
  type AliasesInput,
  CatalogRecordsService,
  type LeafletInput,
  type SheetCreateInput,
  type SheetUpdateInput,
} from './catalog-records.service.js';
import { imageVersion } from './catalog-facts.service.js';
import { CatalogWorkspaceService } from './catalog-workspace.service.js';

const NETWORK = { scope: 'network' } as const;
const READ = [...ADMIN_READ_PROBLEMS, 'validation_failed'] as const;
const SHEET = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'catalog.sheet_transition',
] as const;
const IMAGE_CONTENT = Object.fromEntries(
  CATALOG_IMAGE_TYPES.map((type) => [type, { schema: { type: 'string', format: 'binary' } }]),
);

/**
 * O catálogo de vacinas (ADR-0060, contratos 0.79.0). Ler, no modo Atendimento: `stock.read` ou `sales.read` na unidade
 * da consulta. A Gestão pede `stock.read`. Cadastro: `stock.catalog.manage`; publicar a informação clínica:
 * `stock.clinical.publish`, as duas de rede e com MFA. Nada aqui envia ao DataSUS, reserva ou movimenta estoque.
 */
@ApiTags('suprimentos: catálogo')
@ApiUnitHeader()
@Controller({ path: 'catalog', version: '1' })
@RequirePermission(['stock.read', 'sales.read'])
export class CatalogWorkspaceController {
  constructor(
    private readonly workspace: CatalogWorkspaceService,
    private readonly records: CatalogRecordsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  // ---------------------------------------------------------------- leituras

  @Get('vaccines')
  @ApiOperation({
    operationId: 'listCatalogVaccines',
    summary: 'O catálogo por vacina: busca, filtros, disponibilidade e preço na unidade',
    description:
      'A busca olha o conjunto inteiro, sem acento, e diz por que cada vacina apareceu. `mode` `management` pede ' +
      '`stock.read` e traz as pendências. Cada fonte diz como está em `sources`; com um filtro que depende de fonte ' +
      'fora do ar, a lista vem vazia, `total` nulo e o motivo em `blockedBy`.',
  })
  @ResponseSchema(CatalogVaccinePageSchema, { description: 'Página do catálogo por vacina' })
  @ApiProblems(...READ)
  vaccines(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CatalogListQuerySchema }) query: CatalogListQueryParsed,
  ): Promise<CatalogVaccinePage> {
    return this.workspace.vaccines(auth, query);
  }

  @Get('products')
  @ApiOperation({
    operationId: 'listCatalogProducts',
    summary: 'O catálogo por apresentação, com a mesma busca e os mesmos filtros',
    description: 'O preço é o da vacina: não muda de uma apresentação para outra. `presentation` não vale aqui.',
  })
  @ResponseSchema(CatalogProductPageSchema, { description: 'Página do catálogo por apresentação' })
  @ApiProblems(...READ)
  products(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CatalogListQuerySchema }) query: CatalogListQueryParsed,
  ): Promise<CatalogProductPage> {
    return this.workspace.products(auth, query);
  }

  @Get('indicators')
  @RequirePermission('stock.read')
  @ApiOperation({
    operationId: 'getCatalogIndicators',
    summary: 'Os seis indicadores da Gestão, pela mesma regra da lista que cada um abre',
  })
  @ResponseSchema(CatalogIndicatorsSchema, { description: 'Indicadores da unidade' })
  @ApiProblems(...READ)
  indicators(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CatalogIndicatorsQuerySchema }) query: CatalogIndicatorsQueryParsed,
  ): Promise<CatalogIndicators> {
    return this.workspace.indicators(auth, query);
  }

  @Get('compare')
  @ApiOperation({
    operationId: 'compareCatalog',
    summary: 'Lado a lado, de 2 a 4 apresentações ou vacinas, por unidade autorizada',
    description: 'Só o que se mostra ao cliente: sem custo, margem ou pendência, para qualquer perfil.',
  })
  @ResponseSchema(CatalogCompareSchema, { description: 'Comparação' })
  @ApiProblems(...READ)
  compare(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: CatalogCompareQuerySchema }) query: CatalogCompareQueryParsed,
  ): Promise<CatalogCompare> {
    return this.workspace.compare(auth, query);
  }

  @Get('similar')
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiOperation({
    operationId: 'listSimilarCatalogRecords',
    summary: 'Cadastros parecidos, para conferir antes de salvar',
    description: 'É só um aviso: semelhança não prova duplicidade, e nada é unido nem bloqueado.',
  })
  @ResponseSchema(CatalogSimilarSchema, { description: 'Até 10 cadastros' })
  @ApiProblems(...READ)
  similar(@Query({ schema: CatalogSimilarQuerySchema }) query: CatalogSimilarQueryParsed): Promise<CatalogSimilar> {
    return this.workspace.similar(query);
  }

  @Get('vaccines/:id')
  @ApiOperation({
    operationId: 'getCatalogVaccine',
    summary: 'A ficha da vacina: o topo e a aba Geral',
    description: 'No Atendimento, a vacina desativada responde como inexistente.',
  })
  @ResponseSchema(CatalogVaccineDetailSchema, { description: 'Ficha da vacina' })
  @ApiProblems(...READ, 'resource.not_found')
  detail(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogContextQuerySchema }) query: CatalogContextQueryParsed,
  ): Promise<CatalogVaccineDetail> {
    return this.workspace.detail(auth, id, query);
  }

  @Get('vaccines/:id/stock')
  @ApiOperation({
    operationId: 'getCatalogVaccineStock',
    summary: 'As doses por unidade e apresentação; os lotes, só na Gestão e com `stock.read`',
  })
  @ResponseSchema(CatalogStockSchema, { description: 'Estoque da vacina' })
  @ApiProblems(...READ, 'resource.not_found')
  stock(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogContextQuerySchema }) query: CatalogContextQueryParsed,
  ): Promise<CatalogStock> {
    return this.workspace.stock(auth, id, query);
  }

  @Get('vaccines/:id/commercial')
  @ApiOperation({
    operationId: 'getCatalogVaccineCommercial',
    summary: 'Preços por unidade, pacotes e contratos; custo e margem, só na Gestão e com `stock.costs.read`',
  })
  @ResponseSchema(CatalogCommercialSchema, { description: 'Comercial da vacina' })
  @ApiProblems(...READ, 'resource.not_found')
  commercial(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogContextQuerySchema }) query: CatalogContextQueryParsed,
  ): Promise<CatalogCommercial> {
    return this.workspace.commercial(auth, id, query);
  }

  @Get('vaccines/:id/integrations')
  @RequirePermission('stock.read')
  @ApiOperation({
    operationId: 'getCatalogVaccineIntegrations',
    summary: 'Códigos do SI-PNI e da RNDS, pendências e o resumo dos envios',
    description:
      'Os envios vêm só em números, com `applications.read`: sem paciente e sem a mensagem do erro. Ler ou alterar o ' +
      'catálogo não envia nada.',
  })
  @ResponseSchema(CatalogIntegrationsSchema, { description: 'Integrações da vacina' })
  @ApiProblems(...READ, 'resource.not_found')
  integrations(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogContextQuerySchema }) query: CatalogContextQueryParsed,
  ): Promise<CatalogIntegrations> {
    return this.workspace.integrations(auth, id, query.unitId);
  }

  @Get('vaccines/:id/clinical')
  @ApiOperation({
    operationId: 'getCatalogVaccineClinical',
    summary: 'A informação clínica publicada; rascunhos e revisões anteriores, só para quem escreve ou publica',
  })
  @ResponseSchema(CatalogClinicalSchema, { description: 'Informação clínica da vacina' })
  @ApiProblems(...READ, 'resource.not_found')
  clinical(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogContextQuerySchema }) query: CatalogContextQueryParsed,
  ): Promise<CatalogClinical> {
    return this.workspace.clinical(auth, id, query);
  }

  @Get('vaccines/:id/history')
  @RequirePermission(['stock.catalog.manage', 'admin.audit.read'], NETWORK)
  @ApiOperation({
    operationId: 'listCatalogVaccineHistory',
    summary: 'O histórico do cadastro, pela auditoria: vacina, apresentações, ficha clínica e preços',
  })
  @ResponseSchema(CatalogHistoryPageSchema, { description: 'Página do histórico, do mais novo ao mais antigo' })
  @ApiProblems(...READ, 'resource.not_found')
  history(
    @CurrentAuth() auth: RequestAuth,
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogHistoryQuerySchema }) query: CursorQueryParsed,
  ): Promise<CatalogHistoryPage> {
    return this.workspace.history(auth, id, query);
  }

  // ---------------------------------------------------------------- nomes alternativos, foto e bula

  @Put('vaccines/:id/aliases')
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiOperation({
    operationId: 'updateCatalogVaccineAliases',
    summary: 'Troca a lista de nomes alternativos usada pela busca (o nome oficial não muda)',
  })
  @ResponseSchema(VaccineSchema, { description: 'A vacina, com a versão nova' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  aliases(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CatalogAliasesUpdateRequestSchema }) body: AliasesInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<Vaccine> {
    return this.records.updateAliases(auth, meta.client, id, body);
  }

  @Get('products/:id/image')
  @ApiOperation({
    operationId: 'getCatalogProductImage',
    summary: 'A foto da apresentação (o endereço versionado vem nas outras leituras)',
  })
  @ApiProduces(...CATALOG_IMAGE_TYPES)
  @ApiOkResponse({ description: 'A imagem (cache privado, ETag)', content: IMAGE_CONTENT })
  @ApiProblems(...READ, 'resource.not_found')
  async image(
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogImageFileQuerySchema }) { v }: CatalogImageFileQuery,
    @Res() res: Response,
  ): Promise<void> {
    const image = await this.records.image(id);
    if (!image) throw new ProblemException('resource.not_found');
    res.status(200);
    res.setHeader('Content-Type', image.contentType);
    res.setHeader('Content-Disposition', 'inline; filename="apresentacao"');
    // Só o endereço com o resumo desta foto pode ficar guardado: com outro, o navegador prenderia a foto errada.
    const current = v === imageVersion(image.sha256);
    res.setHeader('Cache-Control', current ? 'private, max-age=31536000, immutable' : 'private, no-store');
    res.setHeader('ETag', `"${image.sha256}"`);
    res.send(Buffer.from(image.data));
  }

  @Put('products/:id/image')
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiOperation({
    operationId: 'replaceCatalogProductImage',
    summary: 'Troca a foto: o corpo é a própria imagem (PNG, JPEG ou WebP, até 500 KB, lados de 64 a 4096 px)',
    description:
      '`rights` declara de onde vem a autorização de uso, e `seen` é o `updated.at` da foto que estava na tela ' +
      '(ausente quando não havia). O `Content-Type` precisa bater com os bytes. SVG não é aceito (pode levar ' +
      'script). O lugar, a hora e o aparelho gravados no arquivo são retirados.',
  })
  @ApiConsumes(...CATALOG_IMAGE_TYPES)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ResponseSchema(CatalogImageSchema, { description: 'Foto gravada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'catalog.image_invalid')
  replaceImage(
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogImageQuerySchema }) query: CatalogImageQuery,
    @Req() req: Request,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CatalogImage> {
    return this.records.replaceImage(auth, meta.client, id, query, req.headers['content-type'], req.body);
  }

  @Delete('products/:id/image')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiOperation({ operationId: 'removeCatalogProductImage', summary: 'Tira a foto da apresentação' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  async removeImage(
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogSeenQuerySchema }) { seen }: CatalogSeenQuery,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<void> {
    await this.records.removeImage(auth, meta.client, id, seen);
  }

  @Put('products/:id/leaflet')
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiOperation({
    operationId: 'saveCatalogProductLeaflet',
    summary: 'Registra o link da bula, com quem conferiu e quando',
  })
  @ResponseSchema(CatalogLeafletSchema, { description: 'Bula registrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  leaflet(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CatalogLeafletRequestSchema }) body: LeafletInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CatalogLeaflet> {
    return this.records.saveLeaflet(auth, meta.client, id, body);
  }

  @Delete('products/:id/leaflet')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiOperation({ operationId: 'removeCatalogProductLeaflet', summary: 'Tira o link da bula' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  async removeLeaflet(
    @Param('id', { schema: UuidSchema }) id: string,
    @Query({ schema: CatalogSeenQuerySchema }) { seen }: CatalogSeenQuery,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<void> {
    await this.records.removeLeaflet(auth, meta.client, id, seen);
  }

  // ---------------------------------------------------------------- ficha clínica

  @Post('vaccines/:id/clinical-sheets')
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createCatalogClinicalSheet',
    summary: 'Começa uma revisão da ficha clínica, da vacina ou de uma apresentação, como rascunho',
  })
  @ResponseSchema(CatalogClinicalSheetSchema, { status: HttpStatus.CREATED, description: 'Rascunho criado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'catalog.sheet_open', 'conflict.idempotency')
  createSheet(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CatalogClinicalCreateRequestSchema }) body: SheetCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CatalogClinicalSheet> {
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
      () => this.records.createSheet(auth, meta.client, id, body),
    );
  }

  @Patch('clinical-sheets/:id')
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiOperation({ operationId: 'updateCatalogClinicalSheet', summary: 'Grava o rascunho inteiro da ficha clínica' })
  @ResponseSchema(CatalogClinicalSheetSchema, { description: 'Rascunho gravado' })
  @ApiProblems(...SHEET)
  updateSheet(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CatalogClinicalUpdateRequestSchema }) body: SheetUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CatalogClinicalSheet> {
    return this.records.updateSheet(auth, meta.client, id, body);
  }

  @Post('clinical-sheets/:id/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiOperation({
    operationId: 'submitCatalogClinicalSheet',
    summary: 'Envia o rascunho ao responsável técnico (pede conteúdo, fonte e data da fonte)',
  })
  @ResponseSchema(CatalogClinicalSheetSchema, { description: 'Ficha em revisão' })
  @ApiProblems(...SHEET, 'catalog.sheet_incomplete')
  submitSheet(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CatalogClinicalSheet> {
    return this.records.submitSheet(auth, meta.client, id, body.version);
  }

  @Post('clinical-sheets/:id/return')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.clinical.publish', NETWORK)
  @ApiOperation({ operationId: 'returnCatalogClinicalSheet', summary: 'Devolve a ficha para ajuste, com o motivo' })
  @ResponseSchema(CatalogClinicalSheetSchema, { description: 'Ficha de volta ao rascunho' })
  @ApiProblems(...SHEET)
  returnSheet(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CatalogClinicalReturnRequestSchema }) body: { version: number; reason: string },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CatalogClinicalSheet> {
    return this.records.returnSheet(auth, meta.client, id, body);
  }

  @Post('clinical-sheets/:id/publish')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.clinical.publish', NETWORK)
  @ApiOperation({
    operationId: 'publishCatalogClinicalSheet',
    summary: 'Publica a ficha com o registro profissional de quem publica; a anterior vira "substituída"',
  })
  @ResponseSchema(CatalogClinicalSheetSchema, { description: 'Ficha publicada' })
  @ApiProblems(...SHEET, 'catalog.registry_required')
  publishSheet(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CatalogClinicalSheet> {
    return this.records.publishSheet(auth, meta.client, id, body.version);
  }

  @Post('clinical-sheets/:id/discard')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('stock.catalog.manage', NETWORK)
  @ApiOperation({
    operationId: 'discardCatalogClinicalSheet',
    summary: 'Descarta a revisão em andamento (a publicada continua valendo)',
  })
  @ResponseSchema(CatalogClinicalSheetSchema, { description: 'Ficha descartada' })
  @ApiProblems(...SHEET)
  discardSheet(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CatalogClinicalSheet> {
    return this.records.discardSheet(auth, meta.client, id, body.version);
  }
}
