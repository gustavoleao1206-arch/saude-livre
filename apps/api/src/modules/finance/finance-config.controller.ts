import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type CardAcquirer,
  CardAcquirerCreateRequestSchema,
  type CardAcquirerList,
  CardAcquirerListSchema,
  CardAcquirerSchema,
  CardAcquirerUpdateRequestSchema,
  CardFeeRuleCreateRequestSchema,
  type FinanceAccount,
  FinanceAccountCreateRequestSchema,
  type FinanceAccountList,
  type FinanceAccountListQuery,
  FinanceAccountListQuerySchema,
  FinanceAccountListSchema,
  FinanceAccountSchema,
  FinanceAccountUpdateRequestSchema,
  type FinanceCategory,
  FinanceCategoryCreateRequestSchema,
  type FinanceCategoryList,
  type FinanceCategoryListQuery,
  FinanceCategoryListQuerySchema,
  FinanceCategoryListSchema,
  FinanceCategorySchema,
  FinanceCategoryUpdateRequestSchema,
  type FinanceOpening,
  FinanceOpeningCreateRequestSchema,
  FinanceOpeningListQuerySchema,
  type FinanceOpeningPage,
  FinanceOpeningPageSchema,
  FinanceOpeningSchema,
  type FinanceRejectRequest,
  FinanceRejectRequestSchema,
  type FinanceUnitSettings,
  FinanceUnitSettingsSchema,
  FinanceUnitSettingsUpdateRequestSchema,
  type FinanceVersionRequest,
  FinanceVersionRequestSchema,
  UuidSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import {
  type CardAcquirerCreateInput,
  type CardAcquirerUpdateInput,
  type CardFeeRuleCreateInput,
  type FinanceAccountCreateInput,
  type FinanceAccountUpdateInput,
  type FinanceCategoryCreateInput,
  type FinanceCategoryUpdateInput,
  FinanceConfigService,
  type FinanceOpeningCreateInput,
  type FinanceOpeningListQueryParsed,
  type FinanceUnitSettingsUpdateInput,
} from './finance-config.service.js';

const NETWORK = { scope: 'network' } as const;

/**
 * Contas financeiras (Etapa 4a, 2.4.12). Ler: `finance.read` (rede vê tudo; unidade vê as próprias,
 * sem o saldo total de conta bancária). Configurar: `finance.settings.manage` (rede, MFA).
 */
@ApiTags('financeiro: configuração')
@ApiUnitHeader()
@Controller({ path: 'finance/accounts', version: '1' })
@RequirePermission('finance.read')
export class FinanceAccountsController {
  constructor(
    private readonly finance: FinanceConfigService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listFinanceAccounts', summary: 'Lista as contas (banco, caixa, cofre, trânsito)' })
  @ResponseSchema(FinanceAccountListSchema, { description: 'Contas visíveis para quem consulta' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: FinanceAccountListQuerySchema }) query: FinanceAccountListQuery,
  ): Promise<FinanceAccountList> {
    return this.finance.listAccounts(auth, query);
  }

  @Post()
  @RequirePermission('finance.settings.manage', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createFinanceAccount', summary: 'Cadastra conta bancária, caixa ou cofre' })
  @ResponseSchema(FinanceAccountSchema, { status: HttpStatus.CREATED, description: 'Conta cadastrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'finance.name_duplicate', 'conflict.idempotency')
  create(
    @Body({ schema: FinanceAccountCreateRequestSchema }) body: FinanceAccountCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceAccount> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.finance.createAccount(auth, meta.client, body),
      { idOf: (a) => a.id, reload: (id) => this.finance.getAccount(auth, id) },
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getFinanceAccount', summary: 'Detalhe de uma conta' })
  @ResponseSchema(FinanceAccountSchema, { description: 'Conta' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@CurrentAuth() auth: RequestAuth, @Param('id', { schema: UuidSchema }) id: string): Promise<FinanceAccount> {
    return this.finance.getAccount(auth, id);
  }

  @Patch(':id')
  @RequirePermission('finance.settings.manage', NETWORK)
  @ApiOperation({
    operationId: 'updateFinanceAccount',
    summary: 'Altera o nome e os dados do banco (tipo, CNPJ e unidade não mudam)',
  })
  @ResponseSchema(FinanceAccountSchema, { description: 'Conta alterada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'finance.name_duplicate')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceAccountUpdateRequestSchema }) body: FinanceAccountUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceAccount> {
    return this.finance.updateAccount(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('finance.settings.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'deactivateFinanceAccount', summary: 'Desativa uma conta sem saldo e sem caixa em uso' })
  @ResponseSchema(FinanceAccountSchema, { description: 'Conta desativada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'finance.account_has_balance',
  )
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceAccount> {
    return this.finance.setAccountStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('finance.settings.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateFinanceAccount', summary: 'Reativa uma conta' })
  @ResponseSchema(FinanceAccountSchema, { description: 'Conta reativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceAccount> {
    return this.finance.setAccountStatus(auth, meta.client, id, body.version, 'active');
  }
}

/** Saldo inicial (implantação): `finance.write` pede, outra pessoa com `finance.approve` (rede) decide. */
@ApiTags('financeiro: configuração')
@ApiUnitHeader()
@Controller({ path: 'finance/openings', version: '1' })
@RequirePermission('finance.read')
export class FinanceOpeningsController {
  constructor(
    private readonly finance: FinanceConfigService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listFinanceOpenings', summary: 'Pedidos de saldo inicial' })
  @ResponseSchema(FinanceOpeningPageSchema, { description: 'Página de pedidos, do mais novo para o mais antigo' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: FinanceOpeningListQuerySchema }) query: FinanceOpeningListQueryParsed,
  ): Promise<FinanceOpeningPage> {
    return this.finance.listOpenings(auth, query);
  }

  @Post()
  @RequirePermission('finance.write')
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'requestFinanceOpening', summary: 'Pede o saldo inicial de uma conta sem movimento' })
  @ResponseSchema(FinanceOpeningSchema, { status: HttpStatus.CREATED, description: 'Pedido registrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'finance.opening_closed', 'finance.account_inactive', 'conflict.idempotency')
  create(
    @Body({ schema: FinanceOpeningCreateRequestSchema }) body: FinanceOpeningCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceOpening> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.finance.requestOpening(auth, meta.client, body),
      { idOf: (o) => o.id, reload: (id) => this.finance.getOpening(auth, id) },
    );
  }

  @Post(':id/approve')
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'approveFinanceOpening', summary: 'Aprova e lança o saldo inicial (outra pessoa)' })
  @ResponseSchema(FinanceOpeningSchema, { description: 'Saldo inicial lançado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'finance.invalid_transition',
    'finance.self_approval',
    'finance.opening_closed',
    'conflict.idempotency',
  )
  approve(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceOpening> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: {},
        statusCode: 200,
        storeResponse: false,
        required: true,
      },
      () => this.finance.decideOpening(auth, meta.client, id, { approve: true }),
      { idOf: (o) => o.id, reload: (oid) => this.finance.getOpening(auth, oid) },
    );
  }

  @Post(':id/reject')
  @RequirePermission('finance.approve', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'rejectFinanceOpening', summary: 'Rejeita o saldo inicial (outra pessoa, com motivo)' })
  @ResponseSchema(FinanceOpeningSchema, { description: 'Pedido rejeitado' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'finance.invalid_transition',
    'finance.self_approval',
    'conflict.idempotency',
  )
  reject(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceRejectRequestSchema }) body: FinanceRejectRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceOpening> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 200,
        storeResponse: false,
        required: true,
      },
      () => this.finance.decideOpening(auth, meta.client, id, { approve: false, reason: body.reason }),
      { idOf: (o) => o.id, reload: (oid) => this.finance.getOpening(auth, oid) },
    );
  }
}

/** Configurações financeiras da unidade (conta de recebimento, tolerância, limite da despesa). */
@ApiTags('financeiro: configuração')
@ApiUnitHeader()
@Controller({ path: 'finance/unit-settings', version: '1' })
@RequirePermission('finance.read')
export class FinanceUnitSettingsController {
  constructor(private readonly finance: FinanceConfigService) {}

  @Get(':unitId')
  @ApiOperation({ operationId: 'getFinanceUnitSettings', summary: 'Configurações financeiras de uma unidade' })
  @ResponseSchema(FinanceUnitSettingsSchema, { description: 'Configurações (padrões quando nunca alteradas)' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(
    @CurrentAuth() auth: RequestAuth,
    @Param('unitId', { schema: UuidSchema }) unitId: string,
  ): Promise<FinanceUnitSettings> {
    return this.finance.getUnitSettings(auth, unitId);
  }

  @Put(':unitId')
  @RequirePermission('finance.settings.manage', NETWORK)
  @ApiOperation({ operationId: 'updateFinanceUnitSettings', summary: 'Altera as configurações financeiras da unidade' })
  @ResponseSchema(FinanceUnitSettingsSchema, { description: 'Configurações alteradas' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  update(
    @Param('unitId', { schema: UuidSchema }) unitId: string,
    @Body({ schema: FinanceUnitSettingsUpdateRequestSchema }) body: FinanceUnitSettingsUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceUnitSettings> {
    return this.finance.updateUnitSettings(auth, meta.client, unitId, body);
  }
}

/** Adquirentes (maquininhas) e regras de taxa e prazo (2.4.10). */
@ApiTags('financeiro: configuração')
@ApiUnitHeader()
@Controller({ path: 'finance/acquirers', version: '1' })
@RequirePermission('finance.read')
export class CardAcquirersController {
  constructor(
    private readonly finance: FinanceConfigService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listCardAcquirers', summary: 'Adquirentes com as regras vigentes e futuras' })
  @ResponseSchema(CardAcquirerListSchema, { description: 'Adquirentes' })
  @ApiProblems(...ADMIN_READ_PROBLEMS)
  list(): Promise<CardAcquirerList> {
    return this.finance.listAcquirers();
  }

  @Post()
  @RequirePermission('finance.settings.manage', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createCardAcquirer', summary: 'Cadastra um adquirente' })
  @ResponseSchema(CardAcquirerSchema, { status: HttpStatus.CREATED, description: 'Adquirente cadastrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'finance.name_duplicate', 'conflict.idempotency')
  create(
    @Body({ schema: CardAcquirerCreateRequestSchema }) body: CardAcquirerCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CardAcquirer> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.finance.createAcquirer(auth, meta.client, body),
      { idOf: (a) => a.id, reload: (id) => this.finance.getAcquirer(id) },
    );
  }

  @Patch(':id')
  @RequirePermission('finance.settings.manage', NETWORK)
  @ApiOperation({ operationId: 'updateCardAcquirer', summary: 'Altera nome e conta de recebimento' })
  @ResponseSchema(CardAcquirerSchema, { description: 'Adquirente alterado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'finance.name_duplicate')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CardAcquirerUpdateRequestSchema }) body: CardAcquirerUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CardAcquirer> {
    return this.finance.updateAcquirer(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('finance.settings.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'deactivateCardAcquirer', summary: 'Desativa um adquirente' })
  @ResponseSchema(CardAcquirerSchema, { description: 'Adquirente desativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CardAcquirer> {
    return this.finance.setAcquirerStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('finance.settings.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateCardAcquirer', summary: 'Reativa um adquirente' })
  @ResponseSchema(CardAcquirerSchema, { description: 'Adquirente reativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CardAcquirer> {
    return this.finance.setAcquirerStatus(auth, meta.client, id, body.version, 'active');
  }

  @Post(':id/fee-rules')
  @RequirePermission('finance.settings.manage', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({
    operationId: 'createCardFeeRule',
    summary: 'Cadastra regra de taxa e prazo (a anterior fica no histórico)',
  })
  @ResponseSchema(CardAcquirerSchema, { status: HttpStatus.CREATED, description: 'Adquirente com as regras' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'conflict.idempotency')
  createFeeRule(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: CardFeeRuleCreateRequestSchema }) body: CardFeeRuleCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CardAcquirer> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.finance.createFeeRule(auth, meta.client, id, body),
      { idOf: (a) => a.id, reload: (aid) => this.finance.getAcquirer(aid) },
    );
  }
}

/** Categorias de receita e despesa (dois níveis; as do sistema são imutáveis). */
@ApiTags('financeiro: configuração')
@ApiUnitHeader()
@Controller({ path: 'finance/categories', version: '1' })
@RequirePermission('finance.read')
export class FinanceCategoriesController {
  constructor(
    private readonly finance: FinanceConfigService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'listFinanceCategories', summary: 'Categorias de receita e despesa' })
  @ResponseSchema(FinanceCategoryListSchema, { description: 'Categorias' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @Query({ schema: FinanceCategoryListQuerySchema }) query: FinanceCategoryListQuery,
  ): Promise<FinanceCategoryList> {
    return this.finance.listCategories(query);
  }

  @Post()
  @RequirePermission('finance.settings.manage', NETWORK)
  @ApiIdempotencyKey({ required: true })
  @ApiOperation({ operationId: 'createFinanceCategory', summary: 'Cadastra uma categoria' })
  @ResponseSchema(FinanceCategorySchema, { status: HttpStatus.CREATED, description: 'Categoria cadastrada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'finance.name_duplicate', 'conflict.idempotency')
  create(
    @Body({ schema: FinanceCategoryCreateRequestSchema }) body: FinanceCategoryCreateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceCategory> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body,
        statusCode: 201,
        storeResponse: false,
        required: true,
      },
      () => this.finance.createCategory(auth, meta.client, body),
      { idOf: (c) => c.id, reload: (id) => this.finance.getCategory(id) },
    );
  }

  @Patch(':id')
  @RequirePermission('finance.settings.manage', NETWORK)
  @ApiOperation({ operationId: 'updateFinanceCategory', summary: 'Altera o nome de uma categoria' })
  @ResponseSchema(FinanceCategorySchema, { description: 'Categoria alterada' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'resource.not_found',
    'resource.version_conflict',
    'finance.name_duplicate',
    'finance.category_system',
  )
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceCategoryUpdateRequestSchema }) body: FinanceCategoryUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceCategory> {
    return this.finance.updateCategory(auth, meta.client, id, body);
  }

  @Post(':id/deactivate')
  @RequirePermission('finance.settings.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'deactivateFinanceCategory', summary: 'Desativa uma categoria' })
  @ResponseSchema(FinanceCategorySchema, { description: 'Categoria desativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'finance.category_system')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceCategory> {
    return this.finance.setCategoryStatus(auth, meta.client, id, body.version, 'inactive');
  }

  @Post(':id/reactivate')
  @RequirePermission('finance.settings.manage', NETWORK)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateFinanceCategory', summary: 'Reativa uma categoria' })
  @ResponseSchema(FinanceCategorySchema, { description: 'Categoria reativada' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, 'resource.not_found', 'resource.version_conflict', 'finance.category_system')
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: FinanceVersionRequestSchema }) body: FinanceVersionRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<FinanceCategory> {
    return this.finance.setCategoryStatus(auth, meta.client, id, body.version, 'active');
  }
}
