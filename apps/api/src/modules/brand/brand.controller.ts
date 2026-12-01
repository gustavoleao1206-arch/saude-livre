import { Body, Controller, Delete, Get, Patch, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  BRAND_LOGO_TYPES,
  type BrandSettings,
  BrandSettingsSchema,
  type PublicBrand,
  type PublicBrandQuery,
  PublicBrandQuerySchema,
  PublicBrandSchema,
  type RemoveBrandLogoQuery,
  RemoveBrandLogoQuerySchema,
  type UpdateBrandSettingsRequest,
  UpdateBrandSettingsRequestSchema,
} from '@sl/contracts';
import type { Request, Response } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, Public, type RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { BrandService, type LogoFile } from './brand.service.js';

/** Envia o logotipo com o resumo como ETag (o Express responde 304 quando o navegador já tem a mesma versão). */
function sendLogo(res: Response, logo: LogoFile | null, cacheControl: string): void {
  if (!logo) throw new ProblemException('resource.not_found');
  res.status(200);
  res.setHeader('Content-Type', logo.contentType);
  res.setHeader('Content-Disposition', 'inline; filename="logotipo"');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('ETag', `"${logo.sha256}"`);
  res.send(Buffer.from(logo.data));
}

const LOGO_CONTENT = Object.fromEntries(
  BRAND_LOGO_TYPES.map((type) => [type, { schema: { type: 'string', format: 'binary' } }]),
);

/** Marca da rede (M15d, ADR-0029): nome de exibição e logotipo — `admin.settings.manage` de rede. */
@ApiTags('administração: configurações')
@ApiUnitHeader()
@Controller({ path: 'settings/brand', version: '1' })
@RequirePermission('admin.settings.manage', { scope: 'network' })
export class BrandSettingsController {
  constructor(private readonly brand: BrandService) {}

  @Get()
  @ApiOperation({
    operationId: 'getBrandSettings',
    summary: 'Nome de exibição, logotipo e endereços da rede (os endereços são da plataforma)',
  })
  @ResponseSchema(BrandSettingsSchema, { description: 'Marca da rede' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  get(@CurrentAuth() auth: RequestAuth): Promise<BrandSettings> {
    return this.brand.settings(auth);
  }

  @Patch()
  @ApiOperation({
    operationId: 'updateBrandSettings',
    summary: 'Troca o nome de exibição (nulo volta ao nome da rede)',
  })
  @ResponseSchema(BrandSettingsSchema, { description: 'Marca gravada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  update(
    @Body({ schema: UpdateBrandSettingsRequestSchema }) body: UpdateBrandSettingsRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BrandSettings> {
    return this.brand.update(auth, meta.client, body);
  }

  @Put('logo')
  @ApiOperation({
    operationId: 'replaceBrandLogo',
    summary: 'Troca o logotipo: o corpo é a própria imagem (PNG, JPEG ou WebP, até 200 KB, lados de 16 a 4096 px)',
    description:
      'O `Content-Type` precisa ser o da imagem e bater com os bytes. SVG não é aceito (pode levar script). O ' +
      'logotipo é servido pela própria API, na mesma origem.',
  })
  @ApiConsumes(...BRAND_LOGO_TYPES)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ResponseSchema(BrandSettingsSchema, { description: 'Logotipo gravado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'brand.logo_invalid')
  replaceLogo(
    @Req() req: Request,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BrandSettings> {
    return this.brand.replaceLogo(auth, meta.client, req.headers['content-type'], req.body);
  }

  @Delete('logo')
  @ApiOperation({
    operationId: 'removeBrandLogo',
    summary: 'Tira o logotipo (a barra e os impressos ficam só com o nome)',
    description:
      'Só se `sha256` for o do logotipo atual (como um If-Match): uma tela desatualizada não tira um logotipo mais novo.',
  })
  @ResponseSchema(BrandSettingsSchema, { description: 'Logotipo removido' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found')
  removeLogo(
    @Query({ schema: RemoveBrandLogoQuerySchema }) query: RemoveBrandLogoQuery,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BrandSettings> {
    return this.brand.removeLogo(auth, meta.client, query.sha256);
  }
}

/** O logotipo da rede da sessão, para a barra e os impressos (qualquer sessão completa). */
@ApiTags('sessão')
@ApiUnitHeader()
@Controller({ path: 'brand', version: '1' })
export class BrandController {
  constructor(private readonly brand: BrandService) {}

  @Get('logo')
  @ApiOperation({
    operationId: 'getBrandLogo',
    summary: 'Logotipo da rede da sessão (a URL versionada vem em `SessionContext.brand.logoUrl`)',
  })
  @ApiProduces(...BRAND_LOGO_TYPES)
  @ApiOkResponse({ description: 'A imagem (cache privado, ETag)', content: LOGO_CONTENT })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  async logo(@CurrentAuth() auth: RequestAuth, @Res() res: Response): Promise<void> {
    sendLogo(res, await this.brand.sessionLogo(auth), 'private, max-age=31536000, immutable');
  }
}

/** A marca do endereço para a tela de login (sem sessão). */
@ApiTags('sistema')
@Public()
@Controller({ path: 'public/brand', version: '1' })
export class PublicBrandController {
  constructor(private readonly brand: BrandService) {}

  @Get()
  @ApiOperation({
    operationId: 'getPublicBrand',
    summary: 'A marca do endereço (nome e logotipo da rede, ou nulo para a marca do produto) e o aviso de demonstração',
    description:
      'O web passa o endereço em que a pessoa está. Só domínios cadastrados pela plataforma têm marca; a resposta ' +
      'nunca traz a rede.',
  })
  @ResponseSchema(PublicBrandSchema, { description: 'Marca do endereço' })
  @ApiProblems('validation_failed')
  get(@Query({ schema: PublicBrandQuerySchema }) query: PublicBrandQuery): Promise<PublicBrand> {
    return this.brand.ofHost(query.host);
  }

  @Get('logo')
  @ApiOperation({ operationId: 'getPublicBrandLogo', summary: 'O logotipo da marca do endereço (tela de login)' })
  @ApiProduces(...BRAND_LOGO_TYPES)
  @ApiOkResponse({ description: 'A imagem (cache público de 1 dia, ETag)', content: LOGO_CONTENT })
  @ApiProblems('validation_failed', 'resource.not_found')
  async logo(@Query({ schema: PublicBrandQuerySchema }) query: PublicBrandQuery, @Res() res: Response): Promise<void> {
    sendLogo(res, await this.brand.hostLogo(query.host), 'public, max-age=86400');
  }
}
