import { Controller, Get, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  DOCUMENT_READING_FILE_TYPES,
  type DocumentReadingStatus,
  DocumentReadingStatusSchema,
  type FinanceTitleDocumentDraft,
  FinanceTitleDocumentDraftSchema,
  ProblemSchema,
} from '@sl/contracts';
import type { Request } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { FinanceDocumentReadingService } from './finance-document-reading.service.js';

/**
 * Leitura de conta a pagar pelo PDF ou pela foto (ADR-0037) — `finance.write` na unidade ativa (ou a do `X-Unit-Id`).
 * Devolve um RASCUNHO do lançamento manual: nada é cadastrado aqui; a pessoa confere e salva pela rota de sempre.
 * O arquivo fica só na memória desta requisição (nunca em log, auditoria ou disco).
 */
@ApiTags('financeiro: títulos')
@ApiUnitHeader()
@Controller({ path: 'finance/titles/read-document', version: '1' })
@RequirePermission('finance.write')
export class FinanceDocumentReadingController {
  constructor(private readonly reading: FinanceDocumentReadingService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'readFinanceTitleDocument',
    summary: 'Lê a conta a pagar (o corpo é o próprio PDF ou a foto, até 5 MB) e devolve o rascunho do lançamento',
    description:
      'Primeiro a leitura grátis (o código do boleto ou da conta e a chave da nota no texto do PDF, conferidos pelos ' +
      'dígitos verificadores). Quando falta o valor, o vencimento ou quem recebe, a leitura por IA, dentro do limite ' +
      'do mês da rede e de 30 por hora por pessoa. A IA desligada, no limite ou fora do ar não é erro: o rascunho ' +
      'volta com o que a leitura grátis achou e o aviso. Acima de 5 MB, 413.',
  })
  @ApiConsumes(...DOCUMENT_READING_FILE_TYPES)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ResponseSchema(FinanceTitleDocumentDraftSchema, { description: 'Rascunho da conta a pagar' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'document.file_invalid')
  @ApiResponse({
    status: HttpStatus.PAYLOAD_TOO_LARGE,
    description: 'Problem (application/problem+json): `validation_failed` (arquivo acima de 5 MB)',
    standardSchema: ProblemSchema,
  })
  read(
    @Req() req: Request,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceTitleDocumentDraft> {
    return this.reading.read(auth, meta.client, req.headers['content-type'], req.body);
  }

  @Get('status')
  @ApiOperation({
    operationId: 'getDocumentReadingStatus',
    summary: 'Se a leitura por IA está ligada, o limite do mês da rede, o uso e o custo estimado',
  })
  @ResponseSchema(DocumentReadingStatusSchema, { description: 'Uso da leitura por IA no mês' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  status(@CurrentAuth() auth: RequestAuth): Promise<DocumentReadingStatus> {
    return this.reading.status(auth);
  }
}
