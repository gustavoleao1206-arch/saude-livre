import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type SexBackfillApplyRequest,
  SexBackfillApplyRequestSchema,
  type SexBackfillPreview,
  SexBackfillPreviewSchema,
  type SexBackfillResult,
  SexBackfillResultSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { RequireCsrfOnRead } from '../../core/auth/csrf.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { SexBackfillService } from './sex-backfill.service.js';

/**
 * Preencher pelo primeiro nome o sexo dos pacientes que estão sem ele (ADR-0052) — `admin.data.import` de rede
 * (sensível, MFA) e `patients.write` na unidade ativa, como a importação de pacientes e as mães (ADR-0040). A prévia
 * e a resposta trazem só contagens, nenhum nome.
 */
@ApiTags('pacientes')
@ApiUnitHeader()
@RequireCsrfOnRead()
@Controller({ path: 'patients/sex-backfill', version: '1' })
@RequirePermission('admin.data.import', { scope: 'network' })
export class SexBackfillController {
  constructor(
    private readonly sexBackfill: SexBackfillService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('preview')
  @ApiOperation({
    operationId: 'previewSexBackfill',
    summary: 'Prévia: quantos pacientes sem sexo o primeiro nome resolve (só contagens)',
    description:
      'Para cada paciente ativo com o sexo em branco, deduz o sexo do primeiro nome pelo dicionário do ADR-0052. ' +
      'Nome ambíguo ou fora do dicionário fica de fora. "Não informado" não entra: é escolha de quem cadastra. ' +
      'Nada é gravado.',
  })
  @ResponseSchema(SexBackfillPreviewSchema, { description: 'Contagens' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'auth.csrf_failed')
  preview(@CurrentAuth() auth: RequestAuth): Promise<SexBackfillPreview> {
    return this.sexBackfill.preview(auth);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'applySexBackfill',
    summary: 'Grava o sexo deduzido nos cadastros que estão em branco',
    description:
      '`expectedFillable` é o número da prévia que a pessoa viu: se o de agora for outro, 409 e nada é gravado. ' +
      'Preenche até 1.000 por chamada, em lotes travados; o cadastro que deixou de estar em branco desde a prévia é ' +
      'pulado (`skipped`), nunca sobrescrito.',
  })
  @ResponseSchema(SexBackfillResultSchema, { description: 'Resultado e a prévia de depois' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'conflict.idempotency', 'patient.sex_backfill_changed')
  apply(
    @Body({ schema: SexBackfillApplyRequestSchema }) body: SexBackfillApplyRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SexBackfillResult> {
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
      () => this.sexBackfill.apply(auth, meta.client, body),
    );
  }
}
