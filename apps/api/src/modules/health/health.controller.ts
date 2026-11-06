import { Controller, Get, HttpCode, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { type HealthResponse, HealthResponseSchema } from '@sl/contracts';
import { HealthService } from './health.service.js';

@ApiTags('sistema')
@SkipThrottle()
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'getHealth', summary: 'Verifica a saúde da API e do banco de dados' })
  @ApiOkResponse({ description: 'API e banco operacionais', standardSchema: HealthResponseSchema })
  @ApiServiceUnavailableResponse({ description: 'Banco de dados indisponível', standardSchema: HealthResponseSchema })
  async get(): Promise<HealthResponse> {
    const result = await this.health.check();
    if (result.status !== 'ok') {
      throw new ServiceUnavailableException(result);
    }
    return result;
  }
}
