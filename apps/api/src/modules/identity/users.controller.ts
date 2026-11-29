import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateUserRequestSchema,
  type CreateUserResponse,
  CreateUserResponseSchema,
  type MembershipList,
  MembershipListSchema,
  type ReplaceMembershipsRequest,
  ReplaceMembershipsRequestSchema,
  type TemporaryPassword,
  TemporaryPasswordSchema,
  UpdateUserRequestSchema,
  type User,
  type UserListQueryParsed,
  UserListQuerySchema,
  type UserPage,
  UserPageSchema,
  UserSchema,
  UuidSchema,
  ProfessionalRegistryUpdateRequestSchema,
  type ProfessionalRegistryView,
  ProfessionalRegistryViewSchema,
} from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ApiIdempotencyKey, CurrentRequest, type RequestMeta } from '../../core/http/request-meta.js';
import { IdempotencyService } from '../../core/idempotency/idempotency.service.js';
import { ADMIN_READ_PROBLEMS, ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import {
  type CreateUserInput,
  type ProfessionalRegistryUpdateInput,
  type UpdateUserInput,
  UsersService,
} from './users.service.js';

/** Regras de escrita sobre o alvo (3.6.3–3.6.5). */
const TARGET_PROBLEMS = ['resource.not_found', 'access.cannot_manage_target'] as const;

/**
 * Usuários e vínculos (M01 4.3) — `admin.users.manage` na unidade da requisição (quem a tem só
 * em unidades gerencia os usuários dessas unidades; regras de contenção da seção 3.6).
 */
@ApiTags('administração: usuários')
@ApiUnitHeader()
@Controller({ path: 'users', version: '1' })
@RequirePermission('admin.users.manage')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  @ApiOperation({
    operationId: 'listUsers',
    summary: 'Lista os usuários que o operador gerencia (busca por nome ou e-mail)',
    description:
      'Quem gerencia usuários só em unidades vê apenas usuários com vínculo nessas unidades. O filtro `unitId` ' +
      'inclui quem tem vínculo de rede (vale para todas as unidades).',
  })
  @ResponseSchema(UserPageSchema, { description: 'Página de usuários, em ordem de nome' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed')
  list(
    @CurrentAuth() auth: RequestAuth,
    @Query({ schema: UserListQuerySchema }) query: UserListQueryParsed,
  ): Promise<UserPage> {
    return this.users.list(auth, query);
  }

  @Post()
  @ApiIdempotencyKey()
  @ApiOperation({
    operationId: 'createUser',
    summary: 'Cadastra um usuário com senha provisória',
    description:
      'A senha provisória é gerada pelo sistema e devolvida UMA única vez nesta resposta (vale 72 h; troca ' +
      'obrigatória no primeiro acesso). Com `Idempotency-Key`, a repetição responde `conflict.idempotency` em vez ' +
      'de reenviar a senha. Só concede papéis contidos nas permissões do operador em cada unidade.',
  })
  @ResponseSchema(CreateUserResponseSchema, { status: HttpStatus.CREATED, description: 'Usuário e senha provisória' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'identity.email_duplicate',
    'access.cannot_grant_permission',
    'conflict.idempotency',
  )
  create(
    @Body({ schema: CreateUserRequestSchema }) body: CreateUserInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<CreateUserResponse> {
    return this.idempotency.run(
      { auth, key: meta.idempotencyKey, method: 'POST', path: meta.path, body, statusCode: 201, storeResponse: false },
      () => this.users.create(auth, meta.client, body),
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getUser', summary: 'Detalhe de um usuário' })
  @ResponseSchema(UserSchema, { description: 'Usuário' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  get(@Param('id', { schema: UuidSchema }) id: string, @CurrentAuth() auth: RequestAuth): Promise<User> {
    return this.users.get(auth, id);
  }

  @Get(':id/professional-registry')
  @ApiOperation({
    operationId: 'getUserProfessionalRegistry',
    summary: 'Registro profissional do usuário (COREN e afins), exigido para aplicar vacina',
  })
  @ResponseSchema(ProfessionalRegistryViewSchema, { description: 'Registro, ou null' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, ...TARGET_PROBLEMS)
  professionalRegistry(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<ProfessionalRegistryView> {
    return this.users.professionalRegistry(auth, id);
  }

  @Put(':id/professional-registry')
  @ApiOperation({
    operationId: 'setUserProfessionalRegistry',
    summary: 'Cadastra, troca ou remove (null) o registro profissional do usuário',
  })
  @ResponseSchema(ProfessionalRegistryViewSchema, { description: 'Registro em vigor' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...TARGET_PROBLEMS)
  setProfessionalRegistry(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ProfessionalRegistryUpdateRequestSchema }) body: ProfessionalRegistryUpdateInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<ProfessionalRegistryView> {
    return this.users.setProfessionalRegistry(auth, meta.client, id, body);
  }

  @Patch(':id')
  @ApiOperation({
    operationId: 'updateUser',
    summary: 'Altera nome e/ou e-mail',
    description: 'Mudar o e-mail revoga todas as sessões e dispositivos confiáveis do usuário.',
  })
  @ResponseSchema(UserSchema, { description: 'Usuário alterado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...TARGET_PROBLEMS, 'identity.email_duplicate')
  update(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: UpdateUserRequestSchema }) body: UpdateUserInput,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<User> {
    return this.users.update(auth, meta.client, id, body);
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiIdempotencyKey()
  @ApiOperation({
    operationId: 'resetUserPassword',
    summary: 'Gera uma nova senha provisória',
    description:
      'Devolvida UMA única vez (72 h, troca obrigatória). Revoga todas as sessões e dispositivos confiáveis e ' +
      'libera um bloqueio por tentativas. Com `Idempotency-Key`, a repetição responde `conflict.idempotency`.',
  })
  @ResponseSchema(TemporaryPasswordSchema, { description: 'Nova senha provisória' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...TARGET_PROBLEMS, 'conflict.idempotency')
  resetPassword(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<TemporaryPassword> {
    return this.idempotency.run(
      {
        auth,
        key: meta.idempotencyKey,
        method: 'POST',
        path: meta.path,
        body: null,
        statusCode: 200,
        storeResponse: false,
      },
      () => this.users.resetPassword(auth, meta.client, id),
    );
  }

  @Post(':id/reset-mfa')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'resetUserMfa',
    summary: 'Redefine o MFA',
    description:
      'Apaga o autenticador e os códigos de recuperação e encerra todas as sessões e dispositivos confiáveis; o ' +
      'cadastro volta a ser pedido no próximo login.',
  })
  @ResponseSchema(UserSchema, { description: 'Usuário sem MFA cadastrado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...TARGET_PROBLEMS, 'access.last_admin')
  resetMfa(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<User> {
    return this.users.resetMfa(auth, meta.client, id);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'deactivateUser',
    summary: 'Desativa um usuário',
    description: 'Encerra todas as sessões e revoga os dispositivos confiáveis.',
  })
  @ResponseSchema(UserSchema, { description: 'Usuário desativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...TARGET_PROBLEMS, 'access.last_admin')
  deactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<User> {
    return this.users.setStatus(auth, meta.client, id, 'disabled');
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'reactivateUser', summary: 'Reativa um usuário' })
  @ResponseSchema(UserSchema, { description: 'Usuário reativado' })
  @ApiProblems(...ADMIN_WRITE_PROBLEMS, ...TARGET_PROBLEMS)
  reactivate(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<User> {
    return this.users.setStatus(auth, meta.client, id, 'active');
  }

  @Get(':id/memberships')
  @ApiOperation({ operationId: 'listUserMemberships', summary: 'Vínculos (papel × unidade) de um usuário' })
  @ResponseSchema(MembershipListSchema, { description: 'Vínculos' })
  @ApiProblems(...ADMIN_READ_PROBLEMS, 'validation_failed', 'resource.not_found')
  memberships(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
  ): Promise<MembershipList> {
    return this.users.memberships(auth, id);
  }

  @Put(':id/memberships')
  @ApiOperation({
    operationId: 'replaceUserMemberships',
    summary: 'Substitui todos os vínculos de um usuário',
    description:
      'Ninguém altera os próprios vínculos. Só concede papéis contidos nas permissões do operador em cada ' +
      'unidade (papéis de rede só por quem gerencia a rede), em unidades ativas.',
  })
  @ResponseSchema(MembershipListSchema, { description: 'Vínculos gravados' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    ...TARGET_PROBLEMS,
    'access.cannot_edit_own_memberships',
    'access.cannot_grant_permission',
    'access.last_admin',
  )
  replaceMemberships(
    @Param('id', { schema: UuidSchema }) id: string,
    @Body({ schema: ReplaceMembershipsRequestSchema }) body: ReplaceMembershipsRequest,
    @CurrentAuth() auth: RequestAuth,
    @CurrentRequest() meta: RequestMeta,
  ): Promise<MembershipList> {
    return this.users.replaceMemberships(auth, meta.client, id, body.memberships);
  }
}
