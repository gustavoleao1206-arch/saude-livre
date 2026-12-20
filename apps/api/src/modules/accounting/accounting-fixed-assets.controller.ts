import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  type FixedAsset,
  FixedAssetCreateRequestSchema,
  type FixedAssetDisposalRequest,
  FixedAssetDisposalRequestSchema,
  type FixedAssetExportQuery,
  FixedAssetExportQuerySchema,
  type FixedAssetMoveRequest,
  FixedAssetMoveRequestSchema,
  type FixedAssetOptions,
  FixedAssetOptionsSchema,
  type FixedAssetPage,
  FixedAssetPageSchema,
  type FixedAssetQueryParsed,
  FixedAssetQuerySchema,
  type FixedAssetReasonRequest,
  FixedAssetReasonRequestSchema,
  FixedAssetSchema,
  FixedAssetUpdateRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Response } from 'express';
import type { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { XLSX_MIME } from '../../core/export/xlsx-writer.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { AccountingFixedAssetsService } from './accounting-fixed-assets.service.js';

const WRITE_PROBLEMS = [...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency'] as const;
const CHANGE_PROBLEMS = [
  ...WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'accounting.asset_invalid_transition',
] as const;

/** Contábil (ADR-0058) — o imobilizado: os bens, a unidade de cada um, a baixa e o mapa do mês. */
@ApiTags('contabil')
@ApiUnitHeader()
@Controller({ path: 'accounting/fixed-assets', version: '1' })
export class AccountingFixedAssetsController {
  constructor(
    private readonly assets: AccountingFixedAssetsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'listFixedAssets',
    summary: 'Os bens no fim do mês, com a depreciação e o valor contábil (cursor)',
  })
  @ResponseSchema(FixedAssetPageSchema, { description: 'Bens pelo número, com os totais' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  list(
    @Query({ schema: FixedAssetQuerySchema }) query: FixedAssetQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FixedAssetPage> {
    return this.assets.list(auth, query);
  }

  @Get('options')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'getFixedAssetOptions',
    summary: 'As compras de imobilizado sem bem cadastrado e os equipamentos da cadeia de frio sem bem',
  })
  @ResponseSchema(FixedAssetOptionsSchema, { description: 'Compras a cadastrar e equipamentos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  options(@CurrentAuth() auth: RequestAuth): Promise<FixedAssetOptions> {
    return this.assets.options(auth);
  }

  @Get('export')
  @RequirePermission('fiscal.export', { scope: 'network' })
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadFixedAssets',
    summary: 'O mapa do imobilizado no fim do mês em CSV ou Excel (auditado, limitado por hora)',
  })
  @ApiProduces('text/csv', XLSX_MIME)
  @ApiOkResponse({
    description: 'Arquivo (`attachment`, `no-store`)',
    content: {
      'text/csv': { schema: { type: 'string', format: 'binary' } },
      [XLSX_MIME]: { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiProblems(
    ...ADMIN_READ_PROBLEMS,
    'auth.csrf_failed',
    'validation_failed',
    'resource.not_found',
    'fiscal.export_limit_reached',
  )
  async download(
    @Query({ schema: FixedAssetExportQuerySchema }) query: FixedAssetExportQuery,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.assets.export(auth, meta.client, query);
    res.status(200);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.data);
  }

  @Get(':id')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'getFixedAsset',
    summary: 'O bem com a depreciação por ano, as mudanças de unidade e a baixa',
  })
  @ResponseSchema(FixedAssetSchema, { description: 'O bem' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  detail(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<FixedAsset> {
    return this.assets.detail(auth, id);
  }

  @Post()
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createFixedAsset',
    summary: 'Cadastra um bem, de uma compra do Financeiro ou que a empresa já tinha',
  })
  @ResponseSchema(FixedAssetSchema, { status: 201, description: 'O bem cadastrado' })
  @ApiProblems(...WRITE_PROBLEMS, 'accounting.asset_purchase_exceeded', 'accounting.asset_equipment_taken')
  create(
    @Body({ schema: FixedAssetCreateRequestSchema }) input: z.output<typeof FixedAssetCreateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FixedAsset> {
    return this.once(auth, meta, input, 201, () => this.assets.create(auth, meta.client, input));
  }

  @Patch(':id')
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'updateFixedAsset',
    summary: 'Corrige o cadastro do bem; o que muda num mês fechado entra como diferença no primeiro mês aberto',
  })
  @ResponseSchema(FixedAssetSchema, { description: 'O bem alterado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'accounting.asset_invalid_transition',
    'accounting.asset_purchase_exceeded',
    'accounting.asset_equipment_taken',
  )
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FixedAssetUpdateRequestSchema }) input: z.output<typeof FixedAssetUpdateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FixedAsset> {
    return this.assets.update(auth, meta.client, id, input);
  }

  @Post(':id/moves')
  @HttpCode(200)
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'moveFixedAsset', summary: 'Muda o bem de unidade, dentro da mesma empresa' })
  @ResponseSchema(FixedAssetSchema, { description: 'O bem na nova unidade' })
  @ApiProblems(...CHANGE_PROBLEMS)
  move(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FixedAssetMoveRequestSchema }) input: FixedAssetMoveRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FixedAsset> {
    return this.once(auth, meta, input, 200, () => this.assets.move(auth, meta.client, id, input));
  }

  @Post(':id/disposal')
  @HttpCode(200)
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'disposeFixedAsset', summary: 'Baixa o bem vendido, descartado ou perdido' })
  @ResponseSchema(FixedAssetSchema, { description: 'O bem baixado' })
  @ApiProblems(...CHANGE_PROBLEMS)
  dispose(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FixedAssetDisposalRequestSchema }) input: FixedAssetDisposalRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FixedAsset> {
    return this.once(auth, meta, input, 200, () => this.assets.dispose(auth, meta.client, id, input));
  }

  @Post(':id/disposal/undo')
  @HttpCode(200)
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'undoFixedAssetDisposal', summary: 'Desfaz a baixa registrada por engano' })
  @ResponseSchema(FixedAssetSchema, { description: 'O bem de volta' })
  @ApiProblems(...CHANGE_PROBLEMS, 'accounting.asset_equipment_taken')
  undo(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FixedAssetReasonRequestSchema }) input: FixedAssetReasonRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FixedAsset> {
    return this.once(auth, meta, input, 200, () => this.assets.undoDisposal(auth, meta.client, id, input));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'cancelFixedAsset', summary: 'Exclui o cadastro errado; ele continua no histórico' })
  @ResponseSchema(FixedAssetSchema, { description: 'O cadastro excluído' })
  @ApiProblems(...CHANGE_PROBLEMS)
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FixedAssetReasonRequestSchema }) input: FixedAssetReasonRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FixedAsset> {
    return this.once(auth, meta, input, 200, () => this.assets.cancel(auth, meta.client, id, input));
  }

  /** A repetição com a mesma chave devolve o bem como está agora. */
  private once(
    auth: RequestAuth,
    meta: RequestMeta,
    body: unknown,
    statusCode: number,
    run: () => Promise<FixedAsset>,
  ): Promise<FixedAsset> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode,
        storeResponse: false,
        required: true,
      },
      run,
      { idOf: (asset) => asset.id, reload: (id) => this.assets.detail(auth, id) },
    );
  }
}
