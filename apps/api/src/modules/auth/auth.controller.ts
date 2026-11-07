import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  type AuthStatusResponse,
  AuthStatusResponseSchema,
  type LoginRequest,
  LoginRequestSchema,
  type MfaEnrollConfirmResponse,
  MfaEnrollConfirmRequestSchema,
  MfaEnrollConfirmResponseSchema,
  type MfaEnrollResponse,
  MfaEnrollResponseSchema,
  type MfaVerifyRequestParsed,
  MfaVerifyRequestSchema,
  type RequiredPasswordChangeRequest,
  RequiredPasswordChangeRequestSchema,
} from '@sl/contracts';
import type { Request, Response } from 'express';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { AuthCookies } from '../../core/auth/cookies.js';
import { AllowAuthSteps, CurrentAuth, Public, type RequestAuth } from '../../core/auth/request-auth.js';
import { clientInfo } from '../../core/http/client-info.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { AuthRateLimit } from '../../core/throttling/auth-rate-limit.js';
import { AuthService } from './auth.service.js';
import { MfaService } from './mfa.service.js';

/**
 * Autenticação (M01 4.1). Todas as rotas exigem o cabeçalho CSRF `x-sl-requested-with: fetch`
 * (e `Origin` igual ao do app, quando o navegador o envia). Os cookies de sessão e de
 * dispositivo confiável são `HttpOnly`: o token nunca aparece no corpo.
 */
@ApiTags('autenticação')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
    private readonly cookies: AuthCookies,
  ) {}

  @Post('login')
  @Public()
  @AuthRateLimit({ byEmail: true })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'login',
    summary: 'Entra com e-mail e senha',
    description:
      'Devolve o próximo passo do login e grava o cookie de sessão (completa ou pré-autenticação). ' +
      'E-mail inexistente e senha errada respondem igual (`auth.invalid_credentials`).',
  })
  @ResponseSchema(AuthStatusResponseSchema, { description: 'Senha conferida; `status` é o próximo passo' })
  @ApiProblems(
    'validation_failed',
    'auth.invalid_credentials',
    'auth.temporary_password_expired',
    'auth.account_disabled',
    'auth.csrf_failed',
    'auth.account_locked',
    'auth.rate_limited',
  )
  async login(
    @Body({ schema: LoginRequestSchema }) body: LoginRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthStatusResponse> {
    const result = await this.auth.login(body, clientInfo(req), {
      sessionToken: this.cookies.readSession(req),
      deviceToken: this.cookies.readTrustedDevice(req),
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
    description: 'Com `rememberDevice` (padrão), grava o cookie de dispositivo confiável.',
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

  @Post('mfa/enroll')
  @AllowAuthSteps('mfa_enrollment_required', 'authenticated')
  @ApiUnitHeader()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'enrollMfa',
    summary: 'Inicia o cadastro do aplicativo autenticador',
    description: 'O segredo é exibido UMA vez; o web gera o QR a partir de `otpauthUri`.',
  })
  @ResponseSchema(MfaEnrollResponseSchema, { description: 'Segredo TOTP e URI para o QR' })
  @ApiProblems(
    'auth.unauthenticated',
    'auth.session_expired',
    'auth.csrf_failed',
    'auth.mfa_required',
    'auth.password_change_required',
    'access.unit_not_allowed',
    'auth.mfa_already_enrolled',
    'auth.rate_limited',
  )
  enrollMfa(@CurrentAuth() auth: RequestAuth): Promise<MfaEnrollResponse> {
    return this.mfa.enroll(auth);
  }

  @Post('mfa/enroll/confirm')
  @AllowAuthSteps('mfa_enrollment_required', 'authenticated')
  @ApiUnitHeader()
  @AuthRateLimit()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'confirmMfaEnrollment',
    summary: 'Confirma o cadastro do MFA com um código e gera os códigos de recuperação',
    description: 'Os 10 códigos de recuperação são exibidos UMA vez.',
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
