import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type DashboardBreakdown,
  type DashboardBreakdownQueryParsed,
  DashboardBreakdownQuerySchema,
  DashboardBreakdownSchema,
  type DashboardManagement,
  type DashboardManagementQueryParsed,
  DashboardManagementQuerySchema,
  DashboardManagementSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ADMIN_READ_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { DashboardManagementService } from './dashboard-management.service.js';

/**
 * Painel gerencial (0.29.0, C-24; decisões 38 a 40): somas, contagens e médias por unidade ou da rede, sem pessoa.
 * `dashboard.management.read` (sensível): o Administrador, o Financeiro de rede e o Gerente (as unidades do vínculo).
 */
@ApiTags('painel gerencial')
@ApiUnitHeader()
@Controller({ path: 'dashboard', version: '1' })
@RequirePermission('dashboard.management.read')
export class DashboardManagementController {
  constructor(private readonly dashboard: DashboardManagementService) {}

  @Get('management')
  @ApiOperation({
    operationId: 'getDashboardManagement',
    summary: 'Indicadores do período (competência) com a comparação, as séries, a inadimplência e o estoque de hoje',
  })
  @ResponseSchema(DashboardManagementSchema, { description: 'Painel gerencial' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  management(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: DashboardManagementQuerySchema }) query: DashboardManagementQueryParsed,
  ): Promise<DashboardManagement> {
    return this.dashboard.management(auth, query);
  }

  @Get('management/breakdown')
  @ApiOperation({
    operationId: 'getDashboardBreakdown',
    summary: 'Detalhamento de um indicador por unidade, vacina, forma de pagamento, categoria ou dia',
  })
  @ResponseSchema(DashboardBreakdownSchema, { description: 'Detalhamento do indicador' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  breakdown(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: DashboardBreakdownQuerySchema }) query: DashboardBreakdownQueryParsed,
  ): Promise<DashboardBreakdown> {
    return this.dashboard.breakdown(auth, query);
  }
}
