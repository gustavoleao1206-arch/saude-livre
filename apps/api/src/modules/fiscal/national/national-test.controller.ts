import { Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { type FiscalNationalTest, FiscalNationalTestSchema, UuidSchema } from '@sl/contracts';
import { RequirePermission } from '../../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../../core/http/request-meta.js';
import { IdempotencyService } from '../../../core/idempotency/idempotency.service.js';
import { ADMIN_WRITE_PROBLEMS } from '../../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../../core/serialization/response-schema.decorator.js';
import { FiscalNationalTestService } from './national-test.service.js';

/** Teste do XML na Produção Restrita, por CNPJ (ADR-0049 §4.11). Só `fiscal.settings.manage` num vínculo de rede. */
@ApiTags('fiscal')
@Controller({ path: 'fiscal/settings/:legalEntityId/national-test', version: '1' })
export class FiscalNationalTestController {
  constructor(
    private readonly tests: FiscalNationalTestService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequirePermission('fiscal.settings.manage', { scope: 'network' })
  @ApiUnitHeader()
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'sendFiscalNationalTest',
    summary: 'Envia uma DPS de teste do CNPJ à Produção Restrita da Sefin Nacional (sem valor fiscal)',
    description:
      'A DPS sai com a configuração gravada do CNPJ e o A1 dele, sem tomador, de R$ 1,00. Não cria nota, não passa pela ' +
      'fila e não muda o ambiente nem a emissão automática. A recusa da Sefin é um resultado (`rejected`), não um erro.',
  })
  @ResponseSchema(FiscalNationalTestSchema, { description: 'O que a Sefin respondeu, com os códigos e a DPS enviada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'conflict.idempotency',
    'resource.not_found',
    'fiscal.national_test_certificate',
    'fiscal.national_test_incomplete',
  )
  send(
    @Param('legalEntityId', { schema: UuidSchema }) legalEntityId: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FiscalNationalTest> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: {},
        statusCode: 200,
        storeResponse: true,
        required: true,
      },
      () => this.tests.send(auth, meta.client, legalEntityId),
    );
  }
}
