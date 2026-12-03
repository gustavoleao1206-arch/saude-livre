import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Put, Req, Res } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type ChangeActiveUnitRequest,
  ChangeActiveUnitRequestSchema,
  type ChangePasswordRequest,
  ChangePasswordRequestSchema,
  type SessionContext,
  SessionContextSchema,
  type SessionList,
  SessionListSchema,
  type TrustedDeviceList,
  TrustedDeviceListSchema,
  UuidSchema,
} from '@sl/contracts';
import type { Request, Response } from 'express';
import { AccessDenial } from '../../core/access/access-denial.js';
import { canAccessUnit } from '../../core/access/effective-permissions.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { AuthCookies } from '../../core/auth/cookies.js';
import { AllowWhileClosing, CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { clientInfo } from '../../core/http/client-info.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { AuthRateLimit } from '../../core/throttling/auth-rate-limit.js';
import { MeService } from './me.service.js';

/** Erros comuns às rotas de sessão completa. */
const SESSION_PROBLEMS = [
  'auth.unauthenticated',
  'auth.session_expired',
  'auth.tenant_suspended',
  'auth.mfa_required',
  'auth.password_change_required',
  'auth.mfa_enrollment_required',
  'access.unit_not_allowed',
] as const;

/** Meu perfil (M01 4.2) — só sessão completa. */
@ApiTags('meu perfil')
@ApiUnitHeader()
// ADR-0034: aberta à rede em encerramento (o administrador baixa e confirma a exportação final).
@AllowWhileClosing()
@Controller({ path: 'me', version: '1' })
export class MeController {
  constructor(
    private readonly me: MeService,
    private readonly cookies: AuthCookies,
    private readonly denial: AccessDenial,
  ) {}

  @Get()
  @ApiOperation({ operationId: 'getMe', summary: 'Contexto da sessão (usuário, unidades, permissões, prazos)' })
  @ResponseSchema(SessionContextSchema, { description: 'Contexto da sessão' })
  @ApiProblems(...SESSION_PROBLEMS, 'access.forbidden')
  getMe(@CurrentAuth() auth: RequestAuth): Promise<SessionContext> {
    return this.me.context(auth);
  }

  @Put('active-unit')
  @ApiOperation({ operationId: 'changeActiveUnit', summary: 'Troca a unidade ativa' })
  @ResponseSchema(SessionContextSchema, { description: 'Contexto da sessão na nova unidade' })
  @ApiProblems('validation_failed', ...SESSION_PROBLEMS, 'auth.csrf_failed', 'access.forbidden')
  async changeActiveUnit(
    @Body({ schema: ChangeActiveUnitRequestSchema }) body: ChangeActiveUnitRequest,
    @CurrentAuth() auth: RequestAuth,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionContext> {
    if (!canAccessUnit(auth.units, body.unitId)) {
      throw await this.denial.deny(req, auth, 'access.unit_not_allowed', { requestedUnitId: body.unitId });
    }
    const result = await this.me.changeActiveUnit(auth, body.unitId, clientInfo(req));
    this.cookies.apply(res, result.cookies);
    return result.context;
  }

  @Put('password')
  @AuthRateLimit({ bySession: true })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'changePassword',
    summary: 'Troca a própria senha',
    description:
      'Encerra as outras sessões e revoga todos os dispositivos confiáveis. A senha atual errada conta nesta ' +
      'sessão (não no bloqueio do login): na 10ª falha a sessão é encerrada (`auth.session_expired`).',
  })
  @ApiNoContentResponse({ description: 'Senha trocada' })
  @ApiProblems(
    'validation_failed',
    ...SESSION_PROBLEMS,
    'auth.csrf_failed',
    'auth.current_password_invalid',
    'auth.password_too_common',
    'auth.password_reused',
    'auth.rate_limited',
  )
  async changePassword(
    @Body({ schema: ChangePasswordRequestSchema }) body: ChangePasswordRequest,
    @CurrentAuth() auth: RequestAuth,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    this.cookies.apply(res, await this.me.changePassword(auth, body, clientInfo(req)));
  }

  @Get('sessions')
  @ApiOperation({
    operationId: 'listSessions',
    summary: 'Sessões ativas do próprio usuário',
    description:
      'Inclui as sessões que aguardam um passo do login (`pendingStep`, ex.: `mfa_required`): a senha foi ' +
      'conferida, então o titular pode encerrá-las se não as reconhecer.',
  })
  @ResponseSchema(SessionListSchema, { description: 'Sessões ativas' })
  @ApiProblems(...SESSION_PROBLEMS)
  listSessions(@CurrentAuth() auth: RequestAuth): Promise<SessionList> {
    return this.me.listSessions(auth);
  }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ operationId: 'revokeSession', summary: 'Encerra uma sessão do próprio usuário' })
  @ApiNoContentResponse({ description: 'Sessão encerrada' })
  @ApiProblems('validation_failed', ...SESSION_PROBLEMS, 'auth.csrf_failed', 'resource.not_found')
  async revokeSession(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    this.cookies.apply(res, await this.me.revokeSession(auth, id, clientInfo(req)));
  }

  @Delete('sessions')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'revokeOtherSessions',
    summary: 'Encerra as outras sessões',
    description: 'Também revoga os outros dispositivos confiáveis (o deste navegador continua).',
  })
  @ApiNoContentResponse({ description: 'Outras sessões encerradas' })
  @ApiProblems(...SESSION_PROBLEMS, 'auth.csrf_failed')
  async revokeOtherSessions(@CurrentAuth() auth: RequestAuth, @Req() req: Request): Promise<void> {
    await this.me.revokeOtherSessions(auth, clientInfo(req));
  }

  @Get('trusted-devices')
  @ApiOperation({ operationId: 'listTrustedDevices', summary: 'Dispositivos confiáveis do próprio usuário' })
  @ResponseSchema(TrustedDeviceListSchema, { description: 'Dispositivos confiáveis válidos' })
  @ApiProblems(...SESSION_PROBLEMS)
  listTrustedDevices(@CurrentAuth() auth: RequestAuth): Promise<TrustedDeviceList> {
    return this.me.listTrustedDevices(auth);
  }

  @Delete('trusted-devices/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ operationId: 'revokeTrustedDevice', summary: 'Remove um dispositivo confiável' })
  @ApiNoContentResponse({ description: 'Dispositivo removido' })
  @ApiProblems('validation_failed', ...SESSION_PROBLEMS, 'auth.csrf_failed', 'resource.not_found')
  async revokeTrustedDevice(
    @Param('id', { schema: UuidSchema }) id: string,
    @CurrentAuth() auth: RequestAuth,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    this.cookies.apply(res, await this.me.revokeTrustedDevice(auth, id, clientInfo(req)));
  }

  @Delete('trusted-devices')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ operationId: 'revokeAllTrustedDevices', summary: 'Remove todos os dispositivos confiáveis' })
  @ApiNoContentResponse({ description: 'Dispositivos removidos (inclusive o atual)' })
  @ApiProblems(...SESSION_PROBLEMS, 'auth.csrf_failed')
  async revokeAllTrustedDevices(
    @CurrentAuth() auth: RequestAuth,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    this.cookies.apply(res, await this.me.revokeAllTrustedDevices(auth, clientInfo(req)));
  }
}
