import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ApiBody, ApiNoContentResponse, ApiOperation, ApiTags, getSchemaPath } from '@nestjs/swagger';
import {
  type AuthStatusResponse,
  AuthStatusResponseSchema,
  type ForgotPasswordRequest,
  ForgotPasswordRequestSchema,
  PASSWORD_RESET_REQUESTED_MESSAGE,
  type PasswordResetRequested,
  PasswordResetRequestedSchema,
  type ResetPasswordRequest,
  ResetPasswordRequestSchema,
  type LoginRequest,
  LoginRequestSchema,
  type LoginResponse,
  LoginResponseSchema,
  type MfaEnrollConfirmResponse,
  MfaEnrollConfirmRequestSchema,
  type MfaEnrollRequest,
  MfaEnrollRequestSchema,
  MfaEnrollConfirmResponseSchema,
  type MfaEnrollResponse,
  MfaEnrollResponseSchema,
  type MfaVerifyRequestParsed,
  MfaVerifyRequestSchema,
  type RequiredPasswordChangeRequest,
  RequiredPasswordChangeRequestSchema,
  type SelectLoginTenantRequest,
  SelectLoginTenantRequestSchema,
} from '@sl/contracts';
import type { Request, Response } from 'express';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { AuthCookies } from '../../core/auth/cookies.js';
import {
  AllowAuthSteps,
  AllowWhileClosing,
  CurrentAuth,
  Public,
  type RequestAuth,
} from '../../core/auth/request-auth.js';
import { clientInfo } from '../../core/http/client-info.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { AuthRateLimit } from '../../core/throttling/auth-rate-limit.js';
import { AuthService } from './auth.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordResetService } from './password-reset.service.js';

/**
 * Autenticação (M01 4.1). Todas as rotas exigem o cabeçalho CSRF `x-sl-requested-with: fetch`
 * (e `Origin` igual ao do app, quando o navegador o envia). Os cookies de sessão e de
 * dispositivo confiável são `HttpOnly`: o token nunca aparece no corpo.
 */
@ApiTags('autenticação')
// ADR-0034: aberta à rede em encerramento (o administrador baixa e confirma a exportação final).
@AllowWhileClosing()
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
    private readonly cookies: AuthCookies,
    private readonly passwordReset: PasswordResetService,
  ) {}

  @Post('login')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'login',
    summary: 'Entra com e-mail e senha',
    description:
      'Devolve o próximo passo do login e grava o cookie de sessão (completa ou pré-autenticação). ' +
      'E-mail inexistente e senha errada respondem igual (`auth.invalid_credentials`). Bloqueio por e-mail × ' +
      'origem (IP, IPv6 pelo /64, ou o dispositivo confiável válido): 10 falhas → 15 min só daquela origem ' +
      '(`auth.account_locked`); de todas as origens, só atraso progressivo. M15b: o mesmo e-mail pode existir em ' +
      'várias redes; se a senha conferir em mais de uma, a resposta é `tenant_selection_required` com só essas ' +
      'redes, sem sessão, e a escolha vai em `POST /auth/login/tenant` (cookie da escolha, 2 minutos).',
  })
  @ResponseSchema(LoginResponseSchema, { description: 'Senha conferida; `status` é o próximo passo' })
  @ApiProblems(
    'validation_failed',
    'auth.invalid_credentials',
    'auth.temporary_password_expired',
    'auth.account_disabled',
    'auth.tenant_suspended',
    'auth.csrf_failed',
    'auth.account_locked',
    'auth.rate_limited',
  )
  async login(
    @Body({ schema: LoginRequestSchema }) body: LoginRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    const result = await this.auth.login(body, clientInfo(req), {
      sessionToken: this.cookies.readSession(req),
      deviceToken: this.cookies.readTrustedDevice(req),
    });
    this.cookies.apply(res, result);
    return result.tenants ? { status: result.status, tenants: result.tenants } : { status: result.status };
  }

  @Post('login/tenant')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'selectLoginTenant',
    summary: 'Escolhe a rede depois da senha (o mesmo e-mail em várias redes)',
    description:
      'Só com o cookie da escolha gravado pelo login (2 minutos, mesmo navegador) e só para uma das redes da ' +
      'resposta; fora disso, `auth.login_choice_expired`, sem dizer o motivo. Daí em diante é o login de sempre ' +
      'daquela conta (situação, rede suspensa, senha provisória, MFA e dispositivo confiável dela).',
  })
  @ResponseSchema(AuthStatusResponseSchema, { description: 'Rede escolhida; `status` é o próximo passo' })
  @ApiProblems(
    'validation_failed',
    'auth.login_choice_expired',
    'auth.temporary_password_expired',
    'auth.account_disabled',
    'auth.tenant_suspended',
    'auth.csrf_failed',
    'auth.rate_limited',
  )
  async selectTenant(
    @Body({ schema: SelectLoginTenantRequestSchema }) body: SelectLoginTenantRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthStatusResponse> {
    const result = await this.auth.selectTenant(body.tenantId, clientInfo(req), {
      sessionToken: this.cookies.readSession(req),
      deviceToken: this.cookies.readTrustedDevice(req),
      loginChoice: this.cookies.readLoginChoice(req),
    });
    this.cookies.apply(res, result);
    return { status: result.status };
  }

  @Post('mfa/verify')
  @AllowAuthSteps('mfa_required')
  @AuthRateLimit({ bySession: true })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'verifyMfa',
    summary: 'Confere o código do aplicativo autenticador ou um código de recuperação',
    description:
      'Com `rememberDevice` (padrão), grava o cookie de dispositivo confiável. Códigos errados SEGUIDOS: a cada ' +
      '10, bloqueio que dobra (15, 30, 60, 120 min, `auth.account_locked`); na 50ª, `auth.mfa_locked` até o ' +
      'administrador redefinir o MFA.',
  })
  @ResponseSchema(AuthStatusResponseSchema, { description: 'MFA conferido; `status` é o próximo passo' })
  @ApiProblems(
    'validation_failed',
    'auth.mfa_invalid',
    'auth.unauthenticated',
    'auth.session_expired',
    'auth.csrf_failed',
    'access.forbidden',
    'auth.password_change_required',
    'auth.mfa_enrollment_required',
    'auth.account_locked',
    'auth.mfa_locked',
    'auth.rate_limited',
  )
  async verifyMfa(
    @Body({ schema: MfaVerifyRequestSchema }) body: MfaVerifyRequestParsed,
    @CurrentAuth() auth: RequestAuth,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthStatusResponse> {
    const result = await this.mfa.verify(auth, body, clientInfo(req), this.cookies.readTrustedDevice(req));
    this.cookies.apply(res, result);
    return { status: result.status };
  }

  @Post('password/change-required')
  @AllowAuthSteps('password_change_required')
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: 'changeRequiredPassword', summary: 'Troca a senha provisória' })
  @ResponseSchema(AuthStatusResponseSchema, { description: 'Senha trocada; `status` é o próximo passo' })
  @ApiProblems(
    'validation_failed',
    'auth.temporary_password_expired',
    'auth.unauthenticated',
    'auth.session_expired',
    'auth.csrf_failed',
    'access.forbidden',
    'auth.mfa_required',
    'auth.mfa_enrollment_required',
    'auth.password_too_common',
    'auth.password_reused',
    'auth.rate_limited',
  )
  async changeRequiredPassword(
    @Body({ schema: RequiredPasswordChangeRequestSchema }) body: RequiredPasswordChangeRequest,
    @CurrentAuth() auth: RequestAuth,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthStatusResponse> {
    const result = await this.auth.changeRequiredPassword(
      auth,
      body.newPassword,
      clientInfo(req),
      this.cookies.readTrustedDevice(req),
    );
    this.cookies.apply(res, result);
    return { status: result.status };
  }

  @Post('password/forgot')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    operationId: 'requestPasswordReset',
    summary: 'Pede o link de redefinição de senha por e-mail',
    description:
      'Responde SEMPRE 202 com a mesma mensagem e no mesmo tempo, exista ou não a conta. Cada conta ativa com o ' +
      'e-mail (uma por rede) recebe um link `<origem>/redefinir-senha#token=<token>`, válido por 30 minutos e uma vez; ' +
      'o pedido novo invalida os anteriores; no máximo 3 e-mails por conta por hora (acima, o mesmo 202 sem e-mail). ' +
      'O e-mail sai depois da resposta. Com o envio de e-mail desligado no servidor, `auth.password_reset_unavailable`.',
  })
  @ResponseSchema(PasswordResetRequestedSchema, {
    status: HttpStatus.ACCEPTED,
    description: 'Pedido aceito (a mensagem não diz se o e-mail tem conta)',
  })
  @ApiProblems('validation_failed', 'auth.csrf_failed', 'auth.rate_limited', 'auth.password_reset_unavailable')
  async requestPasswordReset(
    @Body({ schema: ForgotPasswordRequestSchema }) body: ForgotPasswordRequest,
    @Req() req: Request,
  ): Promise<PasswordResetRequested> {
    await this.passwordReset.request(body.email, clientInfo(req));
    return { message: PASSWORD_RESET_REQUESTED_MESSAGE };
  }

  @Post('password/reset')
  @Public()
  @AuthRateLimit()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'resetPassword',
    summary: 'Cria a senha nova com o link do e-mail',
    description:
      'O `token` vem do fragmento do link (`#token=`). Link desconhecido, vencido, usado, substituído ou de conta ' +
      'desativada: `auth.password_reset_invalid`, sem dizer qual. A senha nova segue a política da troca. Encerra ' +
      'todas as sessões e os dispositivos confiáveis da conta e libera os bloqueios de login; o MFA continua. Não ' +
      'abre sessão: a pessoa entra de novo pelo login.',
  })
  @ApiNoContentResponse({ description: 'Senha redefinida' })
  @ApiProblems(
    'validation_failed',
    'auth.password_reset_invalid',
    'auth.password_too_common',
    'auth.password_reused',
    'auth.csrf_failed',
    'auth.rate_limited',
  )
  async resetPassword(
    @Body({ schema: ResetPasswordRequestSchema }) body: ResetPasswordRequest,
    @Req() req: Request,
  ): Promise<void> {
    await this.passwordReset.reset(body.token, body.newPassword, clientInfo(req));
  }

  @Post('mfa/enroll')
  @AllowAuthSteps('mfa_enrollment_required', 'authenticated')
  @ApiUnitHeader()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'enrollMfa',
    summary: 'Inicia o cadastro do aplicativo autenticador',
    description:
      'O segredo é exibido UMA vez; o web gera o QR a partir de `otpauthUri`. Exige `currentPassword`, exceto na ' +
      'sessão pré-autenticação do primeiro acesso com a senha conferida há até 10 minutos ' +
      '(`auth.password_confirmation_required` sem ela). Senha atual errada conta na sessão: na 10ª, a sessão é ' +
      'encerrada (`auth.session_expired`).',
  })
  @ApiBody({ required: false, schema: { $ref: getSchemaPath('MfaEnrollRequest') } })
  @ResponseSchema(MfaEnrollResponseSchema, { description: 'Segredo TOTP e URI para o QR' })
  @ApiProblems(
    'validation_failed',
    'auth.unauthenticated',
    'auth.session_expired',
    'auth.csrf_failed',
    'auth.mfa_required',
    'auth.password_change_required',
    'access.unit_not_allowed',
    'auth.password_confirmation_required',
    'auth.current_password_invalid',
    'auth.mfa_already_enrolled',
    'auth.rate_limited',
  )
  enrollMfa(
    // Corpo opcional: sem ele vale `{}` (o primeiro acesso dentro da janela não precisa da senha).
    @Body({ schema: MfaEnrollRequestSchema.optional() }) body: MfaEnrollRequest | undefined,
    @CurrentAuth() auth: RequestAuth,
    @Req() req: Request,
  ): Promise<MfaEnrollResponse> {
    return this.mfa.enroll(auth, body ?? {}, clientInfo(req));
  }

  @Post('mfa/enroll/confirm')
  @AllowAuthSteps('mfa_enrollment_required', 'authenticated')
  @ApiUnitHeader()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'confirmMfaEnrollment',
    summary: 'Confirma o cadastro do MFA com um código e gera os códigos de recuperação',
    description:
      'Os 10 códigos de recuperação são exibidos UMA vez. Só a sessão que iniciou o cadastro confirma; a ' +
      'confirmação encerra as outras sessões e revoga os dispositivos confiáveis anteriores do usuário.',
  })
  @ResponseSchema(MfaEnrollConfirmResponseSchema, { description: 'MFA ativado' })
  @ApiProblems(
    'validation_failed',
    'auth.mfa_invalid',
    'auth.unauthenticated',
    'auth.session_expired',
    'auth.csrf_failed',
    'auth.mfa_required',
    'auth.password_change_required',
    'access.unit_not_allowed',
    'auth.mfa_already_enrolled',
    'auth.rate_limited',
  )
  async confirmMfaEnrollment(
    @Body({ schema: MfaEnrollConfirmRequestSchema }) body: { code: string; rememberDevice: boolean },
    @CurrentAuth() auth: RequestAuth,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MfaEnrollConfirmResponse> {
    const result = await this.mfa.confirmEnrollment(auth, body, clientInfo(req), this.cookies.readTrustedDevice(req));
    this.cookies.apply(res, result);
    return { status: result.status, recoveryCodes: result.recoveryCodes };
  }

  @Post('logout')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    operationId: 'logout',
    summary: 'Encerra a sessão atual',
    description: 'Idempotente. O dispositivo confiável continua valendo (não é apagado no logout).',
  })
  @ApiNoContentResponse({ description: 'Sessão encerrada (ou já inexistente)' })
  @ApiProblems('auth.csrf_failed')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(this.cookies.readSession(req), clientInfo(req));
    this.cookies.clearSession(res);
  }
}
