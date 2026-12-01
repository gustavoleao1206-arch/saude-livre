import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { type TenantLimits, TenantLimitsSchema } from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { tenantLimits } from '../../core/limits/tenant-limits.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';

/**
 * Limites operacionais da rede (M15e, ADR-0031): o uso, o limite e o aviso ao chegar perto, para quem gere usuários,
 * unidades ou as configurações. Só leitura: os limites são da plataforma.
 */
@ApiTags('administração: configurações')
@ApiUnitHeader()
@Controller({ path: 'settings/limits', version: '1' })
@RequirePermission(['admin.users.manage', 'admin.units.manage', 'admin.settings.manage'])
export class TenantLimitsController {
  constructor(private readonly db: TenantDb) {}

  @Get()
  @ApiOperation({
    operationId: 'getTenantLimits',
    summary: 'Unidades e usuários ativos da rede: o uso, o limite (gravado pela plataforma) e o aviso ao chegar perto',
  })
  @ResponseSchema(TenantLimitsSchema, { description: 'Limites da rede' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  get(@CurrentAuth() auth: RequestAuth): Promise<TenantLimits> {
    return this.db.run((tx) => tenantLimits(tx, auth.session.tenantId));
  }
}
