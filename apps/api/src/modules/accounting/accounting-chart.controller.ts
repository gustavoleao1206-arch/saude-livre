import { Body, Controller, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AccountingAccount,
  AccountingAccountCreateRequestSchema,
  type AccountingAccountList,
  AccountingAccountListSchema,
  AccountingAccountSchema,
  type AccountingAccountUpdateRequest,
  AccountingAccountUpdateRequestSchema,
  type AccountingContext,
  AccountingContextSchema,
  type AccountingCostCenter,
  type AccountingCostCenterCreateRequest,
  AccountingCostCenterCreateRequestSchema,
  type AccountingCostCenterList,
  AccountingCostCenterListSchema,
  AccountingCostCenterSchema,
  type AccountingCostCenterUpdateRequest,
  AccountingCostCenterUpdateRequestSchema,
  type AccountingMappings,
  AccountingMappingsSchema,
  type AccountingMappingsUpdateRequest,
  AccountingMappingsUpdateRequestSchema,
  type AccountingSettingsUpdateRequest,
  AccountingSettingsUpdateRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import type { z } from 'zod';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { AccountingChartService } from './accounting-chart.service.js';

/** Contábil (ADR-0056) — início, plano de contas, centros de custo e vínculos. Só de rede, com MFA. */
@ApiTags('contabil')
@ApiUnitHeader()
@Controller({ path: 'accounting', version: '1' })
export class AccountingChartController {
  constructor(private readonly chart: AccountingChartService) {}

  @Get('context')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'getAccountingContext',
    summary: 'Início do Contábil, meses aberto e fechado, empresas com os CNPJs e centros de custo',
  })
  @ResponseSchema(AccountingContextSchema, { description: 'O que as telas do Contábil precisam para abrir' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  context(@CurrentAuth() auth: RequestAuth): Promise<AccountingContext> {
    return this.chart.context(auth);
  }

  @Put('settings')
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'updateAccountingSettings',
    summary: 'Muda o mês de início do Contábil, enquanto não há mês fechado',
  })
  @ResponseSchema(AccountingContextSchema, { description: 'O contexto com o novo início' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'accounting.month_closed', 'resource.version_conflict')
  updateSettings(
    @Body({ schema: AccountingSettingsUpdateRequestSchema }) input: AccountingSettingsUpdateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingContext> {
    return this.chart.updateSettings(auth, meta.client, input);
  }

  @Get('accounts')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({ operationId: 'listAccountingAccounts', summary: 'O plano de contas inteiro, na ordem da árvore' })
  @ResponseSchema(AccountingAccountListSchema, { description: 'Grupos e contas' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  accounts(@CurrentAuth() auth: RequestAuth): Promise<AccountingAccountList> {
    return this.chart.accounts(auth);
  }

  @Post('accounts')
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'createAccountingAccount',
    summary: 'Conta nova dentro de um grupo do segundo nível, que dá a seção',
  })
  @ResponseSchema(AccountingAccountSchema, { status: 201, description: 'A conta criada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'accounting.code_taken')
  createAccount(
    @Body({ schema: AccountingAccountCreateRequestSchema })
    input: z.output<typeof AccountingAccountCreateRequestSchema>,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingAccount> {
    return this.chart.createAccount(auth, meta.client, input);
  }

  @Patch('accounts/:id')
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'updateAccountingAccount',
    summary: 'Muda código, nome, marca de dedutível ou situação; o grupo e a seção não mudam',
  })
  @ResponseSchema(AccountingAccountSchema, { description: 'A conta alterada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'accounting.code_taken',
    'accounting.account_in_use',
  )
  updateAccount(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AccountingAccountUpdateRequestSchema }) input: AccountingAccountUpdateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingAccount> {
    return this.chart.updateAccount(auth, meta.client, id, input);
  }

  @Get('cost-centers')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'listAccountingCostCenters',
    summary: 'Centros de custo: o de cada unidade e os criados pela rede',
  })
  @ResponseSchema(AccountingCostCenterListSchema, { description: 'Centros de custo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  costCenters(): Promise<AccountingCostCenterList> {
    return this.chart.costCenters();
  }

  @Post('cost-centers')
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiOperation({ operationId: 'createAccountingCostCenter', summary: 'Cria um centro de custo da rede' })
  @ResponseSchema(AccountingCostCenterSchema, { status: 201, description: 'O centro criado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'accounting.name_taken')
  createCostCenter(
    @Body({ schema: AccountingCostCenterCreateRequestSchema }) input: AccountingCostCenterCreateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingCostCenter> {
    return this.chart.createCostCenter(auth, meta.client, input);
  }

  @Patch('cost-centers/:id')
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'updateAccountingCostCenter',
    summary: 'Muda o nome ou a situação de um centro criado pela rede; o da unidade muda com ela',
  })
  @ResponseSchema(AccountingCostCenterSchema, { description: 'O centro alterado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'accounting.name_taken',
    'accounting.cost_center_in_use',
  )
  updateCostCenter(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: AccountingCostCenterUpdateRequestSchema }) input: AccountingCostCenterUpdateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingCostCenter> {
    return this.chart.updateCostCenter(auth, meta.client, id, input);
  }

  @Get('mappings')
  @RequirePermission('accounting.read', { scope: 'network' })
  @ApiOperation({
    operationId: 'getAccountingMappings',
    summary: 'A conta de cada categoria e de cada conta do Financeiro, com a sugestão para o que falta',
  })
  @ResponseSchema(AccountingMappingsSchema, { description: 'Vínculos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  mappings(@CurrentAuth() auth: RequestAuth): Promise<AccountingMappings> {
    return this.chart.mappings(auth);
  }

  @Put('mappings')
  @RequirePermission('accounting.manage', { scope: 'network' })
  @ApiOperation({
    operationId: 'updateAccountingMappings',
    summary: 'Grava os vínculos enviados, todos ou nenhum; conta nula volta ao padrão. Mês fechado não muda',
  })
  @ResponseSchema(AccountingMappingsSchema, { description: 'Vínculos atualizados' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS)
  updateMappings(
    @Body({ schema: AccountingMappingsUpdateRequestSchema }) input: AccountingMappingsUpdateRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<AccountingMappings> {
    return this.chart.updateMappings(auth, meta.client, input);
  }
}
