import { createHash } from 'node:crypto';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  BOLETO_DRAFT_FILE_TYPES,
  type BoletoCandidateList,
  BoletoCandidateListSchema,
  type BoletoDraft,
  BoletoDraftConfirmRequestSchema,
  BoletoDraftCreateRequestSchema,
  BoletoDraftFileRemovalQuerySchema,
  type BoletoDraftList,
  BoletoDraftListQuerySchema,
  BoletoDraftListSchema,
  BoletoDraftSchema,
  BoletoDraftUpdateRequestSchema,
  BoletoDraftVersionRequestSchema,
  BoletoTargetSearchRequestSchema,
  FINANCE_TITLE_FILE_NAME_HEADER,
  ProblemSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Request, Response } from 'express';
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
  type BoletoDraftConfirmInput,
  type BoletoDraftCreateInput,
  BoletoDraftsService,
  type BoletoDraftUpdateInput,
  type BoletoTargetSearchInput,
} from './boleto-drafts.service.js';
import { fileNameOf } from './finance-title-documents.controller.js';

const DRAFT_PROBLEMS = [
  'resource.not_found',
  'resource.version_conflict',
  'finance.boleto_draft_closed',
  'finance.boleto_draft_limit',
] as const;

/**
 * A conferência dos boletos de uma nota que já está em Contas a pagar (ADR-0071). Guardar, ler arquivo e montar a prévia não
 * mudam nenhuma conta: só `confirm` vincula. Tudo pede `finance.write` na unidade da conferência.
 */
@ApiTags('financeiro: boletos')
@ApiUnitHeader()
@Controller({ path: 'finance', version: '1' })
@RequirePermission('finance.write')
export class BoletoDraftsController {
  constructor(
    private readonly drafts: BoletoDraftsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private run(
    auth: RequestAuth,
    meta: RequestMeta,
    body: object,
    statusCode: 200 | 201,
    work: () => Promise<BoletoDraft>,
  ): Promise<BoletoDraft> {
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
      work,
      { idOf: (draft) => draft.id, reload: (id) => this.drafts.get(auth, id) },
    );
  }

  @Get('boleto-drafts')
  @ApiOperation({
    operationId: 'listBoletoDrafts',
    summary: 'As conferências de boletos abertas da unidade, das mais novas às mais antigas',
  })
  @ResponseSchema(BoletoDraftListSchema, { description: 'Conferências abertas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @Query({ schema: BoletoDraftListQuerySchema }) query: { unitId: string },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<BoletoDraftList> {
    return this.drafts.list(auth, query.unitId);
  }

  @Post('boleto-drafts')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createBoletoDraft',
    summary: 'Abre a conferência dos boletos, por um arquivo ou por uma conta',
    description: 'A conta que já tem uma conferência aberta devolve essa, com o que estava preenchido.',
  })
  @ResponseSchema(BoletoDraftSchema, { status: HttpStatus.CREATED, description: 'Conferência aberta' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'resource.not_found', 'finance.boleto_draft_limit')
  create(
    @Body({ schema: BoletoDraftCreateRequestSchema }) body: BoletoDraftCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BoletoDraft> {
    return this.run(auth, meta, body, 201, () => this.drafts.create(auth, meta.client, body));
  }

  @Get('boleto-drafts/:id')
  @ApiOperation({ operationId: 'getBoletoDraft', summary: 'A conferência, com a prévia refeita agora' })
  @ResponseSchema(BoletoDraftSchema, { description: 'Conferência' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<BoletoDraft> {
    return this.drafts.get(auth, id);
  }

  @Put('boleto-drafts/:id')
  @ApiOperation({
    operationId: 'updateBoletoDraft',
    summary: 'Guarda os boletos conferidos e devolve a prévia nova; nenhuma conta muda',
  })
  @ResponseSchema(BoletoDraftSchema, { description: 'Conferência guardada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...DRAFT_PROBLEMS)
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: BoletoDraftUpdateRequestSchema }) body: BoletoDraftUpdateInput,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<BoletoDraft> {
    return this.drafts.update(auth, id, body);
  }

  @Post('boleto-drafts/:id/files')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'addBoletoDraftFile',
    summary: 'Lê um arquivo e junta os boletos dele à conferência (o corpo é o próprio PDF ou a foto, até 5 MB)',
    description:
      'Um boleto por código, com a página e o que está impresso em volta. A leitura não usa IA. O arquivo repetido, com ' +
      'qualquer nome, não entra duas vezes; a página que não foi lida fica para o código de barras ou a digitação.',
  })
  @ApiHeader({
    name: FINANCE_TITLE_FILE_NAME_HEADER,
    required: true,
    description: 'Nome do arquivo, com `encodeURIComponent` (até 120 letras)',
  })
  @ApiConsumes(...BOLETO_DRAFT_FILE_TYPES)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ResponseSchema(BoletoDraftSchema, { description: 'Conferência com os boletos do arquivo' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...DRAFT_PROBLEMS, 'conflict.idempotency', 'finance.attachment_invalid')
  @ApiResponse({
    status: HttpStatus.PAYLOAD_TOO_LARGE,
    description: 'Problem (application/problem+json): `validation_failed` (arquivo acima de 5 MB)',
    standardSchema: ProblemSchema,
  })
  addFile(
    @Req() req: Request,
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BoletoDraft> {
    const fileName = fileNameOf(req);
    const body: unknown = req.body;
    const sha256 = Buffer.isBuffer(body) ? createHash('sha256').update(body).digest('hex') : null;
    return this.run(auth, meta, { fileName, sha256 }, 200, () => this.drafts.addFile(auth, id, fileName, body));
  }

  @Delete('boleto-drafts/:id/files/:fileId')
  @ApiOperation({
    operationId: 'removeBoletoDraftFile',
    summary: 'Tira o arquivo da conferência, com os boletos que vieram dele',
  })
  @ResponseSchema(BoletoDraftSchema, { description: 'Conferência sem o arquivo' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...DRAFT_PROBLEMS)
  removeFile(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('fileId', { schema: UuidSchema }) fileId: string,
    @Query({ schema: BoletoDraftFileRemovalQuerySchema }) query: { version: number },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<BoletoDraft> {
    return this.drafts.removeFile(auth, id, fileId, query.version);
  }

  @Get('boleto-drafts/:id/files/:fileId/file')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadBoletoDraftFile',
    summary: 'O arquivo da conferência, para ver a página ao lado dos dados (sempre como anexo, `no-store`)',
  })
  @ApiProduces(...BOLETO_DRAFT_FILE_TYPES)
  @ApiOkResponse({
    description: 'O arquivo',
    content: Object.fromEntries(
      BOLETO_DRAFT_FILE_TYPES.map((type) => [type, { schema: { type: 'string', format: 'binary' } }]),
    ),
  })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'resource.not_found')
  async file(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('fileId', { schema: UuidSchema }) fileId: string,
    @CurrentAuth() auth: RequestAuth,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.drafts.file(auth, id, fileId);
    res.status(200);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', attachmentDisposition(file.fileName));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.data);
  }

  @Post('boleto-drafts/:id/discard')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'discardBoletoDraft', summary: 'Descarta a conferência; nenhuma conta muda' })
  @ResponseSchema(BoletoDraftSchema, { description: 'Conferência descartada, sem os códigos e os arquivos' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...DRAFT_PROBLEMS, 'conflict.idempotency')
  discard(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: BoletoDraftVersionRequestSchema }) body: { version: number },
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BoletoDraft> {
    return this.run(auth, meta, body, 200, () => this.drafts.discard(auth, meta.client, id, body.version));
  }

  @Post('boleto-drafts/:id/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'confirmBoletoDraft',
    summary: 'Vincula os boletos às contas escolhidas, tudo ou nada',
    description:
      'Distribui o saldo que já existe: não lança despesa, não aprova e não paga. `planKey` é a da prévia vista; se a conta ' +
      'mudou, 409 `finance.preview_changed`. A conferência já terminada devolve o resultado que existe.',
  })
  @ResponseSchema(BoletoDraftSchema, { description: 'Conferência com o que foi vinculado em `outcomes`' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...DRAFT_PROBLEMS,
    'conflict.idempotency',
    'finance.preview_changed',
    'finance.boleto_pending',
    'finance.payment_code_in_use',
    'finance.schedule_locked',
    'finance.schedule_total',
    'finance.attachment_limit',
    'finance.invalid_transition',
  )
  confirm(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: BoletoDraftConfirmRequestSchema }) body: BoletoDraftConfirmInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<BoletoDraft> {
    return this.run(auth, meta, body, 200, () => this.drafts.confirm(auth, meta.client, id, body));
  }

  @Post('boleto-targets')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'searchBoletoTargets',
    summary: 'Procura a conta da nota pelo número, pelo fornecedor, pelo CNPJ ou pelo valor (só leitura)',
    description: '`POST` para o nome e o CNPJ não irem na URL. As contas pagas e canceladas vêm só para consulta.',
  })
  @ResponseSchema(BoletoCandidateListSchema, { description: 'Contas encontradas' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  targets(
    @Body({ schema: BoletoTargetSearchRequestSchema }) body: BoletoTargetSearchInput,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<BoletoCandidateList> {
    return this.drafts.targets(auth, body);
  }
}
