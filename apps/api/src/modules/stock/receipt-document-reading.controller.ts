import { Controller, Get, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  DOCUMENT_READING_FILE_TYPES,
  type DocumentReadingStatus,
  DocumentReadingStatusSchema,
  ProblemSchema,
  type StockReceiptDocumentDraft,
  StockReceiptDocumentDraftSchema,
} from '@sl/contracts';
import type { Request } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ReceiptDocumentReadingService } from './receipt-document-reading.service.js';

/**
 * Leitura da DANFE pela foto ou pelo PDF no recebimento de estoque (ADR-0037, etapa 2) — `stock.receive` na unidade
 * ativa (ou a do `X-Unit-Id`). Devolve um RASCUNHO do recebimento (o mesmo da leitura do XML): nada é gravado aqui; a
 * pessoa confere e salva pela rota de sempre. O arquivo fica só na memória desta requisição (nunca em log, auditoria
 * ou disco).
 */
@ApiTags('suprimentos: estoque')
@ApiUnitHeader()
@Controller({ path: 'stock/receipts/read-document', version: '1' })
@RequirePermission('stock.receive')
export class ReceiptDocumentReadingController {
  constructor(private readonly reading: ReceiptDocumentReadingService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'readStockReceiptDocument',
    summary: 'Lê a DANFE (o corpo é o próprio PDF ou a foto, até 5 MB) e devolve o rascunho do recebimento',
    description:
      'A chave de acesso vem de graça do texto do PDF (conferida pelos dígitos verificadores); os itens, os lotes e ' +
      'as validades, da leitura por IA, dentro do limite do mês da rede e de 30 por hora por pessoa. Tudo é conferido ' +
      'pelas regras locais (chave, CNPJ, lote, datas, valores). A IA desligada, no limite ou fora do ar não é erro: o ' +
      'rascunho volta com o que a leitura grátis achou e o aviso. Acima de 5 MB, 413.',
  })
  @ApiConsumes(...DOCUMENT_READING_FILE_TYPES)
  @ApiBody({ required: true, schema: { type: 'string', format: 'binary' } })
  @ResponseSchema(StockReceiptDocumentDraftSchema, { description: 'Rascunho do recebimento' })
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
  ): Promise<StockReceiptDocumentDraft> {
    return this.reading.read(auth, meta.client, req.headers['content-type'], req.body);
  }

  @Get('status')
  @ApiOperation({
    operationId: 'getStockReceiptDocumentReadingStatus',
    summary: 'Se a leitura por IA está ligada, o limite do mês da rede, o uso e o custo estimado (no recebimento)',
  })
  @ResponseSchema(DocumentReadingStatusSchema, { description: 'Uso da leitura por IA no mês' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  status(@CurrentAuth() auth: RequestAuth): Promise<DocumentReadingStatus> {
    return this.reading.status(auth);
  }
}
