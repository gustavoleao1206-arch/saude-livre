import { Controller, Get, HttpCode, HttpStatus, Param, Post, Req } from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  DATA_IMPORT_FILE_NAME_HEADER,
  DATA_IMPORT_FILE_TYPES,
  type DataImport,
  type DataImportKind,
  DataImportKindSchema,
  type DataImportList,
  DataImportListSchema,
  DataImportSchema,
  ProblemSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Request } from 'express';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { DataImportsService } from './data-imports.service.js';

const FILE_CONTENT = { type: 'string', format: 'binary' } as const;

/**
 * Importação de planilhas pela tela (ADR-0033) — `admin.data.import` de rede (sensível, MFA). O Administrador sobe a
 * planilha de pacientes (o relatório do SuaERPWeb) ou a de fornecedores; a API confere, mostra a prévia e cadastra
 * depois da confirmação, em segundo plano. O arquivo fica só na memória da API.
 */
@ApiTags('administração: importação de planilhas')
@ApiUnitHeader()
@Controller({ path: 'imports', version: '1' })
@RequirePermission('admin.data.import', { scope: 'network' })
export class DataImportsController {
  constructor(
    private readonly imports: DataImportsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listDataImports',
    summary: 'As importações da rede que estão na memória da API, da mais nova',
    description: 'O resumo de uma importação encerrada fica algumas horas (ou até a API reiniciar).',
  })
  @ResponseSchema(DataImportListSchema, { description: 'Importações' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(@CurrentAuth() auth: RequestAuth): DataImportList {
    return this.imports.list(auth);
  }

  @Post(':kind')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    operationId: 'createDataImport',
    summary: 'Envia a planilha (o corpo é o próprio arquivo, CSV ou XLSX, até 5 MB): confere e mostra a prévia',
    description:
      'O formato e o cabeçalho são conferidos na hora; a conferência das linhas (a simulação, sem gravar) segue em ' +
      'segundo plano (`checking` → `ready`). Uma importação aberta por rede. Pacientes: a unidade é a ativa (ou a do ' +
      '`X-Unit-Id`), com `patients.write` nela, e só com o servidor preparado para dados reais. Fornecedores: ' +
      '`suppliers.manage` de rede. Acima de 5 MB, 413.',
  })
  @ApiConsumes(...DATA_IMPORT_FILE_TYPES)
  @ApiBody({
    required: true,
    schema: FILE_CONTENT,
  })
  @ApiHeader({
    name: DATA_IMPORT_FILE_NAME_HEADER,
    required: false,
    description: 'Nome do arquivo em percent-encoding (`encodeURIComponent`), para a tela mostrar. Sem o caminho.',
  })
  @ResponseSchema(DataImportSchema, { status: HttpStatus.ACCEPTED, description: 'Importação criada, conferindo' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'data_import.file_invalid',
    'data_import.header_invalid',
    'data_import.no_rows',
    'data_import.too_many_rows',
    'data_import.unit_required',
    'data_import.real_data_not_ready',
    'data_import.already_open',
  )
  @ApiResponse({
    status: HttpStatus.PAYLOAD_TOO_LARGE,
    description: 'Problem (application/problem+json): `validation_failed` (arquivo acima de 5 MB)',
    standardSchema: ProblemSchema,
  })
  create(
    @Param('kind', { schema: DataImportKindSchema }) kind: DataImportKind,
    @Req() req: Request,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): DataImport {
    return this.imports.create(
      auth,
      meta.client,
      kind,
      req.headers['content-type'],
      req.body,
      req.headers[DATA_IMPORT_FILE_NAME_HEADER],
    );
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'getDataImport',
    summary: 'A importação: situação, progresso, prévia, linhas com problema (só linha e motivos) e resultado',
  })
  @ResponseSchema(DataImportSchema, { description: 'Importação' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): DataImport {
    return this.imports.get(auth, id);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'confirmDataImport',
    summary: 'Cadastra (só quem enviou, com a prévia pronta): a carga segue em segundo plano (`running` → `done`)',
    description:
      'Rodar de novo não duplica: os pacientes pelo código de origem (`patient_legacy_refs`) e os fornecedores pelo ' +
      'CNPJ. Uma falha inesperada para em `failed` (o que já entrou fica).',
  })
  @ResponseSchema(DataImportSchema, { description: 'Importação cadastrando' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'conflict.idempotency',
    'data_import.not_ready',
    'data_import.not_owner',
    'data_import.real_data_not_ready',
  )
  confirm(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<DataImport> {
    // A tabela de idempotência guarda só o id da importação; a repetição relê a situação de agora.
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: null,
        statusCode: 200,
        storeResponse: false,
        required: true,
      },
      () => this.imports.confirm(auth, meta.client, id),
      { idOf: (item) => item.id, reload: (importId) => Promise.resolve(this.imports.get(auth, importId)) },
    );
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancelDataImport',
    summary: 'Descarta a importação conferindo ou com a prévia pronta (as linhas saem da memória)',
  })
  @ResponseSchema(DataImportSchema, { description: 'Importação cancelada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'data_import.not_cancelable')
  cancel(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<DataImport> {
    return this.imports.cancel(auth, meta.client, id);
  }
}
