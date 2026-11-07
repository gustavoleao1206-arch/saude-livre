import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { type HealthResponse, HealthResponseSchema } from '@sl/contracts';
import type { Response } from 'express';
import { Public } from '../../core/auth/request-auth.js';
import { ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { HealthService } from './health.service.js';

@ApiTags('sistema')
@Public()
@SkipThrottle()
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @ApiOperation({ operationId: 'getHealth', summary: 'Verifica a saúde da API e do banco de dados' })
  @ResponseSchema(HealthResponseSchema, { description: 'API e banco operacionais' })
  @ResponseSchema(HealthResponseSchema, {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'Banco de dados indisponível',
  })
  async get(@Res({ passthrough: true }) res: Response): Promise<HealthResponse> {
    const result = await this.health.check();
    // 503 com o mesmo corpo do contrato (o filtro global de erros só trata `Problem`).
    res.status(result.status === 'ok' ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return result;
  }
}
