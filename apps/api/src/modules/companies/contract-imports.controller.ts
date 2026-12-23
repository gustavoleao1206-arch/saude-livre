import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CONTRACT_DOCUMENT_NAME_HEADER,
  CONTRACT_DOCUMENT_TYPE,
  type ContractImport,
  type ContractImportListQueryParsed,
  ContractImportListQuerySchema,
  type ContractImportPage,
  ContractImportPageSchema,
  ContractImportSchema,
  type ContractImportUpdateParsed,
  ContractImportUpdateRequestSchema,
  type ContractImportUploadQuery,
  ContractImportUploadQuerySchema,
  type ContractImportUploadResult,
  ContractImportUploadResultSchema,
  FinanceTitleFileNameSchema,
  UuidSchema,
  type VersionedRequest,
  VersionedRequestSchema,
} from '@sl/contracts';
import type { Request } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { ContractImportsService } from './contract-imports.service.js';

const REVIEW_PROBLEMS = [
  ...ADMIN_WRITE_PROBLEMS,
  'resource.not_found',
  'resource.version_conflict',
  'contract_import.closed',
] as const;

/** O nome do arquivo, no cabeçalho e codificado como na URL (cabeçalho só aceita ASCII). */
function fileNameOf(req: Request): string {
  const raw = req.headers[CONTRACT_DOCUMENT_NAME_HEADER];
  let decoded: unknown;
  try {
    decoded = typeof raw === 'string' ? decodeURIComponent(raw) : undefined;
  } catch {
    decoded = undefined;
  }
  const parsed = FinanceTitleFileNameSchema.safeParse(decoded);
  if (!parsed.success)
    throw new ProblemException('validation_failed', {
      errors: [{ path: CONTRACT_DOCUMENT_NAME_HEADER, message: 'Nome de arquivo inválido' }],
    });
  return parsed.data;
}

/**
 * Importação de contrato em PDF (ADR-0067). Tudo com `companies.manage` de rede: o contrato traz dados de quem assina e os
 * preços da rede inteira. A leitura corre em segundo plano; confirmar grava tudo de uma vez.
 */
@ApiTags('comercial: importação de contratos')
@ApiUnitHeader()
@Controller({ path: 'company-contract-imports', version: '1' })
@RequirePermission('companies.manage', { scope: 'network' })
export class ContractImportsController {
  constructor(
    private readonly imports: ContractImportsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post('files')
  @HttpCode(HttpStatus.OK)
  @ApiConsumes(CONTRACT_DOCUMENT_TYPE)
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  @ApiHeader({
    name: CONTRACT_DOCUMENT_NAME_HEADER,
    required: true,
    description: 'Nome do arquivo (encodeURIComponent)',
  })
  @ApiOperation({
    operationId: 'uploadContractImportFile',
    summary: 'Envia o PDF do contrato ou de um anexo e começa a leitura',
    description:
      'O corpo é o próprio PDF, até 15 MB. Sem `importId`, abre uma importação. O mesmo arquivo de novo devolve a importação que já ' +
      'existe (`duplicate`), sem criar outra.',
  })
  @ResponseSchema(ContractImportUploadResultSchema, { description: 'Arquivo recebido' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'contract.invalid_transition',
    'contract_import.file_invalid',
    'contract_import.too_many_files',
    'contract_import.closed',
  )
  upload(
    @Query({ schema: ContractImportUploadQuerySchema }) query: ContractImportUploadQuery,
    @Req() req: Request,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ContractImportUploadResult> {
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body)) throw new ProblemException('contract_import.file_invalid');
    return this.imports.upload(auth, meta.client, query, { name: fileNameOf(req), data: body });
  }

  @Get()
  @ApiOperation({ operationId: 'listContractImports', summary: 'Importações, da mais nova à mais antiga' })
  @ResponseSchema(ContractImportPageSchema, { description: 'Página de importações' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @Query({ schema: ContractImportListQuerySchema }) query: ContractImportListQueryParsed,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<ContractImportPage> {
    return this.imports.list(auth, query);
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'getContractImport',
    summary: 'A revisão da importação: cada campo com a origem, os preços e o que falta',
  })
  @ResponseSchema(ContractImportSchema, { description: 'Importação' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<ContractImport> {
    return this.imports.get(auth, id);
  }

  @Patch(':id')
  @ApiOperation({
    operationId: 'updateContractImport',
    summary: 'Salva as correções da revisão (o rascunho)',
    description: 'Só o que vem muda. `reset` e `resetPrices` devolvem o campo ou a linha ao que a leitura achou.',
  })
  @ResponseSchema(ContractImportSchema, { description: 'Importação com as correções' })
  @ApiProblems(...REVIEW_PROBLEMS, 'contract.invalid_transition')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ContractImportUpdateRequestSchema }) body: ContractImportUpdateParsed,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ContractImport> {
    return this.imports.update(auth, meta.client, id, body);
  }

  @Post(':id/reread')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'rereadContractImport',
    summary: 'Tenta ler de novo os documentos com problema',
    description: 'As correções da pessoa ficam como estão.',
  })
  @ResponseSchema(ContractImportSchema, { description: 'Importação de volta à leitura' })
  @ApiProblems(...REVIEW_PROBLEMS)
  reread(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ContractImport> {
    return this.imports.reread(auth, meta.client, id, body.version);
  }

  @Post(':id/documents/:documentId/remove')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'removeContractImportDocument', summary: 'Tira um anexo da importação' })
  @ResponseSchema(ContractImportSchema, { description: 'Importação sem o anexo' })
  @ApiProblems(...REVIEW_PROBLEMS)
  removeDocument(
    @Param('id', { schema: UuidSchema }) id: string,
    @Param('documentId', { schema: UuidSchema }) documentId: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ContractImport> {
    return this.imports.removeDocument(auth, meta.client, id, documentId, body.version);
  }

  @Post(':id/discard')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'discardContractImport', summary: 'Descarta a importação sem criar nada' })
  @ResponseSchema(ContractImportSchema, { description: 'Importação descartada' })
  @ApiProblems(...REVIEW_PROBLEMS)
  discard(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ContractImport> {
    return this.imports.discard(auth, meta.client, id, body.version);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'confirmContractImport',
    summary: 'Confirma o cadastro: empresa, contrato, preços e documentos numa transação só',
    description:
      'O contrato nasce em rascunho e o aditivo fica à espera da aprovação de outra pessoa. Não movimenta caixa, estoque, contas a ' +
      'receber nem nota.',
  })
  @ResponseSchema(ContractImportSchema, { description: 'Importação confirmada, com o contrato criado ou alterado' })
  @ApiProblems(
    ...REVIEW_PROBLEMS,
    'conflict.idempotency',
    'contract_import.still_reading',
    'contract_import.incomplete',
    'company.cnpj_duplicate',
    'company.inactive',
    'contract.amendment_pending',
    'contract.invalid_transition',
  )
  confirm(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: VersionedRequestSchema }) body: VersionedRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ContractImport> {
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
      () => this.imports.confirm(auth, meta.client, id, body.version),
      { idOf: (x) => x.id, reload: (x) => this.imports.get(auth, x) },
    );
  }
}
