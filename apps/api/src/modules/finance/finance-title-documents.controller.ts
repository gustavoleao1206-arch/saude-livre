import { createHash } from 'node:crypto';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req, Res } from '@nestjs/common';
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
  FINANCE_TITLE_FILE_NAME_HEADER,
  FINANCE_TITLE_FILE_TYPES,
  type FinanceDocumentMatchList,
  FinanceDocumentMatchListSchema,
  FinanceDocumentMatchRequestSchema,
  type FinanceTitleAttachment,
  type FinanceTitleAttachmentList,
  FinanceTitleAttachmentListSchema,
  FinanceTitleAttachmentSchema,
  FinanceTitleFileNameSchema,
  FinanceTitleLinkDocumentRequestSchema,
  type FinanceTitleList,
  FinanceTitleListSchema,
  ProblemSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Request, Response } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { attachmentDisposition } from '../stock/stock-sanitary.controller.js';
import {
  type DocumentMatchInput,
  FinanceTitleDocumentsService,
  type LinkDocumentInput,
} from './finance-title-documents.service.js';

/** O nome do arquivo, no cabeçalho e codificado como na URL (cabeçalho só aceita ASCII). */
export function fileNameOf(req: Request): string {
  const raw = req.headers[FINANCE_TITLE_FILE_NAME_HEADER.toLowerCase()];
  let decoded: unknown = raw;
  try {
    if (typeof raw === 'string') decoded = decodeURIComponent(raw);
  } catch {
    decoded = undefined;
  }
  const parsed = FinanceTitleFileNameSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new ProblemException('validation_failed', {
      errors: [{ path: FINANCE_TITLE_FILE_NAME_HEADER, message: 'Nome de arquivo inválido' }],
    });
  }
  return parsed.data;
}

/**
 * O documento da conta a pagar (ADR-0064): a busca da conta que já existe, o vínculo do boleto a ela e o arquivo original.
 * Ler: `finance.read` na unidade da conta; o resto: `finance.write` nela.
 */
@ApiTags('financeiro: títulos')
@ApiUnitHeader()
@Controller({ path: 'finance/titles', version: '1' })
@RequirePermission('finance.read')
export class FinanceTitleDocumentsController {
  constructor(
    private readonly documents: FinanceTitleDocumentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post('document-matches')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'findFinanceDocumentMatches',
    summary: 'As contas a pagar que podem ser as do documento lido (só leitura)',
    description:
      'Procura pelo código de pagamento, pelo arquivo, pelo número e pelo fornecedor. Fornecedor e valor iguais, sozinhos, ' +
      'vêm como possíveis: quem decide é a pessoa. `POST` para o CNPJ e o código não irem na URL.',
  })
  @ResponseSchema(FinanceDocumentMatchListSchema, { description: 'Contas encontradas, das mais parecidas' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  matches(
    @Body({ schema: FinanceDocumentMatchRequestSchema }) body: DocumentMatchInput,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FinanceDocumentMatchList> {
    return this.documents.matches(auth, body);
  }

  @Post('link-document')
  @RequirePermission('finance.write')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'linkFinanceTitleDocument',
    summary: 'Liga o documento às contas que já existem: completa o vencimento e o código, ou divide em parcelas',
    description:
      'Nada é lançado de novo e o total de cada conta não muda. Dividir vale só na conta única e a conferir, e faz cair a ' +
      'dispensa da aprovação. O documento que já está na conta não muda nada.',
  })
  @ResponseSchema(FinanceTitleListSchema, { description: 'Contas completadas' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'resource.version_conflict',
    'finance.invalid_transition',
    'finance.installments_mismatch',
    'finance.payment_code_in_use',
  )
  link(
    @Body({ schema: FinanceTitleLinkDocumentRequestSchema }) body: LinkDocumentInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitleList> {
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
      () => this.documents.link(auth, meta.client, body),
      {
        idOf: (list) => list.items[0]!.id,
        reload: () =>
          this.documents.reload(
            auth,
            body.titles.map((t) => t.titleId),
          ),
      },
    );
  }

  @Get('attachments/:id/file')
  @RequireCsrfOnRead()
  @ApiOperation({
    operationId: 'downloadFinanceTitleAttachment',
    summary: 'Baixa o arquivo original da conta (sempre como anexo, `no-store`)',
  })
  @ApiProduces(...FINANCE_TITLE_FILE_TYPES)
  @ApiOkResponse({
    description: 'O arquivo',
    content: Object.fromEntries(
      FINANCE_TITLE_FILE_TYPES.map((type) => [type, { schema: { type: 'string', format: 'binary' } }]),
    ),
  })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed', 'validation_failed', 'resource.not_found')
  async download(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.documents.download(auth, id);
    res.status(200);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', attachmentDisposition(file.fileName));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.data);
  }

  @Get(':id/attachments')
  @ApiOperation({
    operationId: 'listFinanceTitleAttachments',
    summary: 'Os arquivos da conta e os das outras parcelas do mesmo lançamento',
  })
  @ResponseSchema(FinanceTitleAttachmentListSchema, { description: 'Arquivos, do mais antigo ao mais novo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  attachments(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<FinanceTitleAttachmentList> {
    return this.documents.attachments(auth, id);
  }

  @Post(':id/attachments')
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'uploadFinanceTitleAttachment',
    summary: 'Guarda o arquivo original na conta (o corpo é o próprio PDF, foto ou XML, até 5 MB)',
    description:
      'O tipo é conferido pelo conteúdo. O nome vai no cabeçalho `X-File-Name`, codificado, para não ficar na URL. O ' +
      'mesmo arquivo na mesma conta devolve o que já estava. Até 10 por conta; só inclusão. Acima de 5 MB, 413.',
  })
  @ApiHeader({
    name: FINANCE_TITLE_FILE_NAME_HEADER,
    required: true,
    description: 'Nome do arquivo, com `encodeURIComponent` (até 120 letras)',
  })
  @ApiConsumes(...FINANCE_TITLE_FILE_TYPES)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ResponseSchema(FinanceTitleAttachmentSchema, { status: HttpStatus.CREATED, description: 'Arquivo guardado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'finance.invalid_transition',
    'finance.attachment_invalid',
    'finance.attachment_limit',
  )
  @ApiResponse({
    status: HttpStatus.PAYLOAD_TOO_LARGE,
    description: 'Problem (application/problem+json): `validation_failed` (arquivo acima de 5 MB)',
    standardSchema: ProblemSchema,
  })
  upload(
    @Req() req: Request,
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitleAttachment> {
    const fileName = fileNameOf(req);
    const body: unknown = req.body;
    // A repetição de rede devolve o mesmo arquivo: a chave vale para a conta e o conteúdo (pelo resumo).
    const sha256 = Buffer.isBuffer(body) ? createHash('sha256').update(body).digest('hex') : null;
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: { fileName, sha256 },
        statusCode: 201,
        storeResponse: true,
        required: true,
      },
      () => this.documents.addAttachment(auth, meta.client, id, fileName, req.headers['content-type'], body),
    );
  }
}
