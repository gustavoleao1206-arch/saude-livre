import { Controller, Get, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  NFE_DOCUMENT_FILE_TYPE,
  type NfeDocumentDetail,
  NfeDocumentDetailSchema,
  type NfeDocumentListQueryParsed,
  NfeDocumentListQuerySchema,
  type NfeDocumentPage,
  NfeDocumentPageSchema,
  type NfeDocumentPending,
  type NfeDocumentPendingQuery,
  NfeDocumentPendingQuerySchema,
  NfeDocumentPendingSchema,
  type NfeDocumentStored,
  NfeDocumentStoredSchema,
  type NfeDocumentUploadQuery,
  NfeDocumentUploadQuerySchema,
  UuidSchema,
} from '@sl/contracts';
import type { Request, Response } from 'express';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../../core/http/request-meta.js';
import { IdempotencyService } from '../../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import { NFE_UPLOAD_PERMISSIONS, NfeDocumentsService } from './nfe-documents.service.js';

/** M13 — Notas de entrada em XML (ADR-0054): a NF-e que chega a um CNPJ da rede, com os impostos de cada item. */
@ApiTags('fiscal')
@ApiUnitHeader()
@Controller({ path: 'fiscal/nfe-documents', version: '1' })
export class NfeDocumentsController {
  constructor(
    private readonly documents: NfeDocumentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @RequirePermission('fiscal.read')
  @ApiOperation({ operationId: 'listNfeDocuments', summary: 'Notas de entrada, da emissão mais recente (cursor)' })
  @ResponseSchema(NfeDocumentPageSchema, { description: 'Notas dos CNPJs que você acompanha' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @Query({ schema: NfeDocumentListQuerySchema }) query: NfeDocumentListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<NfeDocumentPage> {
    return this.documents.list(auth, query);
  }

  @Get('pending')
  @RequirePermission('fiscal.read')
  @ApiOperation({
    operationId: 'listNfeDocumentPending',
    summary: 'Recebimentos sem o XML da nota e transferências com a nota a ajustar',
  })
  @ResponseSchema(NfeDocumentPendingSchema, { description: 'Pendências das notas de entrada' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  pending(
    @Query({ schema: NfeDocumentPendingQuerySchema }) query: NfeDocumentPendingQuery,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<NfeDocumentPending> {
    return this.documents.pending(auth, query.unitId);
  }

  @Post()
  @RequirePermission([...NFE_UPLOAD_PERMISSIONS])
  @ApiConsumes(NFE_DOCUMENT_FILE_TYPE)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ApiOperation({
    operationId: 'storeNfeDocument',
    summary: 'Guarda o XML de uma NF-e (cifrado) com os impostos de cada item; o mesmo arquivo de novo não duplica',
  })
  @ResponseSchema(NfeDocumentStoredSchema, { status: 201, description: 'Nota guardada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'fiscal.nfe_file_invalid',
    'fiscal.nfe_not_authorized',
    'fiscal.nfe_other_recipient',
    'fiscal.nfe_key_conflict',
  )
  store(
    @Query({ schema: NfeDocumentUploadQuerySchema }) query: NfeDocumentUploadQuery,
    @Req() request: Request,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<NfeDocumentStored> {
    return this.documents.store(auth, meta.client, query.unitId, request.body);
  }

  @Get(':id')
  @RequirePermission('fiscal.read')
  @ApiOperation({ operationId: 'getNfeDocument', summary: 'Nota de entrada, com os itens e os impostos' })
  @ResponseSchema(NfeDocumentDetailSchema, { description: 'Nota' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<NfeDocumentDetail> {
    return this.documents.get(auth, id);
  }

  @Post(':id/payable')
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createNfeDocumentPayables',
    summary: 'Lança as contas a pagar, a conferir, da compra que não entrou no estoque (pede também `fiscal.read`)',
  })
  @ResponseSchema(NfeDocumentDetailSchema, { status: 201, description: 'Nota, com as contas a pagar' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'fiscal.note_payable_exists',
    'fiscal.note_not_payable',
    'conflict.idempotency',
  )
  payables(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<NfeDocumentDetail> {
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
      () => this.documents.createPayables(auth, meta.client, id),
      { idOf: (note) => note.id, reload: (noteId) => this.documents.get(auth, noteId) },
    );
  }

  @Get(':id/xml')
  @RequirePermission('fiscal.read')
  @RequireCsrfOnRead()
  @ApiOperation({ operationId: 'downloadNfeDocumentXml', summary: 'O XML da nota, como foi enviado (auditado)' })
  @ApiProduces(NFE_DOCUMENT_FILE_TYPE)
  @ApiOkResponse({
    description: 'XML da NF-e (`attachment`, `no-store`)',
    content: { [NFE_DOCUMENT_FILE_TYPE]: { schema: { type: 'string' } } },
  })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'resource.not_found', 'fiscal.nfe_blind')
  async xml(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.documents.xml(auth, meta.client, id);
    res.status(200);
    res.setHeader('Content-Type', NFE_DOCUMENT_FILE_TYPE);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.xml);
  }
}
