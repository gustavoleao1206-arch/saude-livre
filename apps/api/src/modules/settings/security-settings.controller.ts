import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type SecuritySettings,
  SecuritySettingsSchema,
  type UpdateSecuritySettingsRequest,
  UpdateSecuritySettingsRequestSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { SecuritySettingsService } from './security-settings.service.js';

/** Configurações de segurança (M01 4.3) — `admin.settings.manage` de rede. */
@ApiTags('administração: configurações')
@ApiUnitHeader()
@Controller({ path: 'settings/security', version: '1' })
@RequirePermission('admin.settings.manage', { scope: 'network' })
export class SecuritySettingsController {
  constructor(private readonly settings: SecuritySettingsService) {}

  @Get()
  @ApiOperation({ operationId: 'getSecuritySettings', summary: 'Tempos de sessão e do dispositivo confiável' })
  @ResponseSchema(SecuritySettingsSchema, { description: 'Configurações de segurança' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  get(@CurrentAuth() auth: RequestAuth): Promise<SecuritySettings> {
    return this.settings.get(auth);
  }

  @Patch()
  @ApiOperation({
    operationId: 'updateSecuritySettings',
    summary: 'Altera os tempos de sessão e do dispositivo confiável',
    description:
      'Atualização parcial: a API mescla com os valores atuais e revalida o resultado (a inatividade não passa ' +
      'da duração máxima da sessão).',
  })
  @ResponseSchema(SecuritySettingsSchema, { description: 'Configurações gravadas' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  update(
    @Body({ schema: UpdateSecuritySettingsRequestSchema }) body: UpdateSecuritySettingsRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<SecuritySettings> {
    return this.settings.update(auth, meta.client, body);
  }
}
