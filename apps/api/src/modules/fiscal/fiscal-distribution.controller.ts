import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  type FiscalDistributionNoteDetail,
  FiscalDistributionNoteDetailSchema,
  FiscalDistributionNoteListQuerySchema,
  type FiscalDistributionNoteListQueryParsed,
  type FiscalDistributionNotePage,
  FiscalDistributionNotePageSchema,
  type FiscalDistributionSummary,
  type FiscalDistributionSummaryQuery,
  FiscalDistributionSummaryQuerySchema,
  FiscalDistributionSummarySchema,
  type FiscalDistributionSync,
  type FiscalDistributionSyncList,
  FiscalDistributionSyncListSchema,
  FiscalDistributionSyncSchema,
  FiscalDistributionUpdateRequestSchema,
  UuidSchema,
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
import { FiscalDistributionService } from './fiscal-distribution.service.js';

/**
 * M13 — Notas emitidas e recebidas no Ambiente Nacional (ADR-0050): só leitura no ADN. A nota é do CNPJ, não da unidade:
 * ver e buscar exigem `fiscal.read` num vínculo de REDE; ligar a busca, `fiscal.settings.manage`.
 */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal/distribution', version: '1' })
export class FiscalDistributionController {
  constructor(
    private readonly distribution: FiscalDistributionService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('fiscal.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'listFiscalDistribution',
    summary: 'A busca das notas no Ambiente Nacional, por CNPJ da rede',
  })
  @ResponseSchema(FiscalDistributionSyncListSchema, { description: 'CNPJs com a situação da busca' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(): Promise<FiscalDistributionSyncList> {
    return this.distribution.list();
  }

  @Get('summary')
  @RequirePermission('fiscal.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'getFiscalDistributionSummary',
    summary: 'Totais das notas emitidas e recebidas de um CNPJ no período',
  })
  @ResponseSchema(FiscalDistributionSummarySchema, { description: 'Contagens e valores' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  summary(
    @Query({ schema: FiscalDistributionSummaryQuerySchema }) query: FiscalDistributionSummaryQuery,
  ): Promise<FiscalDistributionSummary> {
    return this.distribution.summary(query);
  }

  @Get('notes')
  @RequirePermission('fiscal.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'listFiscalDistributionNotes',
    summary: 'Notas emitidas e recebidas de um CNPJ, da mais recente para a mais antiga (cursor)',
  })
  @ResponseSchema(FiscalDistributionNotePageSchema, { description: 'Notas (o CPF só mascarado)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  notes(
    @Query({ schema: FiscalDistributionNoteListQuerySchema }) query: FiscalDistributionNoteListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalDistributionNotePage> {
    return this.distribution.notes(auth, query);
  }

  @Get('notes/:id')
  @RequirePermission('fiscal.read', { scope: 'network' })
  @ApiOperation({ operationId: 'getFiscalDistributionNote', summary: 'Nota do Ambiente Nacional, com os eventos' })
  @ResponseSchema(FiscalDistributionNoteDetailSchema, { description: 'Nota' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  note(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FiscalDistributionNoteDetail> {
    return this.distribution.note(auth, id);
  }

  @Post('notes/:id/payable')
  @RequirePermission('finance.write', { scope: 'network' })
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createFiscalDistributionNotePayable',
    summary: 'Lança a conta a pagar, a conferir, de uma nota recebida (pede também `fiscal.read` na rede)',
  })
  @ResponseSchema(FiscalDistributionNoteDetailSchema, {
    status: HttpStatus.CREATED,
    description: 'Nota, com a conta a pagar',
  })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'fiscal.note_payable_exists',
    'fiscal.note_not_payable',
    'conflict.idempotency',
  )
  payable(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalDistributionNoteDetail> {
    // A nota pode trazer nomes: a idempotência guarda só o id.
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: {},
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.distribution.createPayable(auth, meta.client, id),
      { idOf: (note) => note.id, reload: (noteId) => this.distribution.note(auth, noteId) },
    );
  }

  @Get('notes/:id/xml')
  @RequirePermission('fiscal.read', { scope: 'network' })
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadFiscalDistributionNoteXml',
    summary: 'XML da nota, como o Ambiente Nacional a entregou (guardado cifrado; auditado)',
  })
  @ApiProduces('application/xml')
  @ApiOkResponse({
    description: 'XML da NFS-e (`attachment`, `no-store`)',
    content: { 'application/xml': { schema: { type: 'string' } } },
  })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'resource.not_found')
  async xml(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.distribution.xml(auth, meta.client, id);
    res.status(200);
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(Buffer.from(file.xml, 'utf8'));
  }

  @Put(':legalEntityId')
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'updateFiscalDistribution',
    summary: 'Liga ou desliga a busca das notas de um CNPJ (ligar exige certificado A1 válido)',
  })
  @ResponseSchema(FiscalDistributionSyncSchema, { description: 'Situação da busca' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'fiscal.distribution_certificate_required',
  )
  update(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @Body({ schema: FiscalDistributionUpdateRequestSchema }) body: { enabled: boolean; version: number },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalDistributionSync> {
    return this.distribution.update(auth, meta.client, legalEntityId, body);
  }

  @Post(':legalEntityId/run')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('fiscal.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'requestFiscalDistribution',
    summary: 'Busca as notas de um CNPJ agora (a busca roda em segundo plano)',
  })
  @ResponseSchema(FiscalDistributionSyncSchema, { status: HttpStatus.ACCEPTED, description: 'Busca marcada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'fiscal.distribution_disabled')
  run(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalDistributionSync> {
    return this.distribution.request(auth, meta.client, legalEntityId);
  }
}
