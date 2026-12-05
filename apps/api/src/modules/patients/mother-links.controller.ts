import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type MotherLinkApplyRequest,
  MotherLinkApplyRequestSchema,
  type MotherLinkPreview,
  MotherLinkPreviewSchema,
  type MotherLinkResult,
  MotherLinkResultSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { MotherLinksService } from './mother-links.service.js';

/**
 * Ligar as mães já cadastradas como responsáveis legais dos menores sem responsável (ADR-0040) — `admin.data.import`
 * de rede (sensível, MFA) e `patients.write` na unidade ativa, como a importação de pacientes. A prévia e a resposta
 * trazem só contagens, nenhum nome.
 */
@ApiTags('pacientes')
@ApiUnitHeader()
@RequireCsrfOnRead()
@Controller({ path: 'patients/mother-links', version: '1' })
@RequirePermission('admin.data.import', { scope: 'network' })
export class MotherLinksController {
  constructor(
    private readonly motherLinks: MotherLinksService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('preview')
  @ApiOperation({
    operationId: 'previewMotherLinks',
    summary: 'Prévia: quantos menores sem responsável legal têm a mãe cadastrada (só contagens)',
    description:
      'Para cada menor ativo sem responsável legal efetivo, procura a mãe pelo nome entre os cadastrados (ADR-0040). ' +
      'Nada é gravado.',
  })
  @ResponseSchema(MotherLinkPreviewSchema, { description: 'Contagens' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed')
  preview(@CurrentAuth() auth: RequestAuth): Promise<MotherLinkPreview> {
    return this.motherLinks.preview(auth);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'applyMotherLinks',
    summary: 'Liga as mães encontradas como mãe, responsável legal e financeira',
    description:
      '`expectedLinkable` é o número da prévia que a pessoa viu: se o de agora for outro, 409 e nada é ligado. Liga ' +
      'até 1.000 por chamada, em lotes travados; o que deixou de servir desde a prévia é pulado (`skipped`).',
  })
  @ResponseSchema(MotherLinkResultSchema, { description: 'Resultado e a prévia de depois' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'patient.mother_links_changed')
  apply(
    @Body({ schema: MotherLinkApplyRequestSchema }) body: MotherLinkApplyRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<MotherLinkResult> {
    // Só contagens na resposta: pode ficar guardada para repetir a mesma tentativa.
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 200,
        storeResponse: true,
        required: true,
      },
      () => this.motherLinks.apply(auth, meta.client, body),
    );
  }
}
